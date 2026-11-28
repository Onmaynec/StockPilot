"""Bounded CSV/XLSX parsing, explicit mappings and transactional imports."""

import base64
import binascii
import csv
import io
import zipfile
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from openpyxl import Workbook, load_workbook
from defusedxml.common import DefusedXmlException
from xml.etree.ElementTree import ParseError
from openpyxl.utils.exceptions import InvalidFileException
from pydantic import Field, ValidationError
from psycopg.errors import UniqueViolation

from .auth import require, current_user
from .catalog import csv_response
from .db import all_rows, error, pool
from .master_data import Model, Product, save_product

router = APIRouter(prefix="/master/files", tags=["Импорт и экспорт"])
FIELDS = (
    "sku",
    "name",
    "unit",
    "barcode",
    "category",
    "pickPolicy",
    "weightG",
    "lengthMm",
    "widthMm",
    "heightMm",
    "minStock",
    "maxStock",
    "aliases",
)


class FileInput(Model):
    format: Literal["csv", "xlsx"] = "csv"
    content: str = Field(max_length=2_000_000)
    mapping: dict[str, str] = Field(default_factory=dict, max_length=20)


def read_rows(data):
    if data.format == "csv":
        try:
            sample = data.content.lstrip("\ufeff")
            dialect = csv.Sniffer().sniff(sample[:4096], delimiters=",;\t")
            reader = csv.reader(io.StringIO(sample), dialect, strict=True)
            rows = []
            for row in reader:
                if len(rows) >= 5001 or len(row) > 64:
                    error("FILE_LIMIT", "Не более 5000 строк и 64 столбцов")
                rows.append(row)
            return rows
        except (csv.Error, UnicodeError):
            error("FILE_INVALID", "Повреждённый CSV или не определён разделитель")
    try:
        binary = base64.b64decode(data.content, validate=True)
        with zipfile.ZipFile(io.BytesIO(binary)) as archive:
            infos = archive.infolist()
            if len(infos) > 200 or sum(i.file_size for i in infos) > 20_000_000:
                error("FILE_LIMIT", "Слишком большой распакованный XLSX")
            if any(
                "vbaproject" in i.filename.lower()
                or "externallinks/" in i.filename.lower()
                for i in infos
            ):
                error("FILE_INVALID", "Макросы и внешние ссылки запрещены")
        book = load_workbook(
            io.BytesIO(binary), read_only=True, data_only=False, keep_links=False
        )
        try:
            sheet = book.worksheets[0]
            # Do not trust the declared dimension in external workbooks.
            if (sheet.max_row or 0) > 5001 or (sheet.max_column or 0) > 64:
                error("FILE_LIMIT", "Не более 5000 строк и 64 столбцов")
            sheet.reset_dimensions()
            rows = []
            for cells in sheet.iter_rows():
                if len(rows) >= 5001 or len(cells) > 64:
                    error("FILE_LIMIT", "Не более 5000 строк и 64 столбцов")
                row = []
                for cell in cells:
                    if cell.data_type in ("f", "e"):
                        error("FILE_INVALID", "Формулы и ошибки в XLSX запрещены")
                    row.append("" if cell.value is None else str(cell.value))
                rows.append(row)
            return rows
        finally:
            book.close()
    except (
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        OSError,
        zipfile.BadZipFile,
        InvalidFileException,
        binascii.Error,
        DefusedXmlException,
        ParseError,
    ):
        error("FILE_INVALID", "Не удалось прочитать XLSX")


@router.post("/columns")
def columns(data: FileInput, user=Depends(require("admin"))):
    rows = read_rows(data)
    headers = validate_headers(rows)
    return {"columns": headers, "sample": rows[1:6], "fields": FIELDS}


def validate_headers(rows):
    if not rows:
        error("FILE_INVALID", "Файл пуст")
    headers = [x.strip() for x in rows[0]]
    if not all(headers) or len(set(headers)) != len(headers):
        error("FILE_HEADERS", "Названия столбцов должны быть заполнены и уникальны")
    return headers


def prepare(c, data):
    rows = read_rows(data)
    headers = validate_headers(rows)
    mapping = data.mapping or {f: f for f in FIELDS if f in headers}
    if (
        not {"sku", "name"}.issubset(mapping)
        or not set(mapping).issubset(FIELDS)
        or not set(mapping.values()).issubset(headers)
        or len(set(mapping.values())) != len(mapping)
    ):
        error("FILE_MAPPING", "Сопоставьте уникальные столбцы SKU и названия")
    indices = {k: headers.index(v) for k, v in mapping.items()}
    items = []
    errors = []
    seen = set()
    seen_codes = set()
    for number, row in enumerate(rows[1:], 2):
        if not any(value.strip() for value in row):
            continue
        if len(row) > len(headers):
            errors.append({"row": number, "message": "Лишние столбцы"})
            continue
        raw = {k: row[i].strip() if i < len(row) else "" for k, i in indices.items()}
        values = {k: v for k, v in raw.items() if v}
        if "aliases" in values:
            values["aliases"] = [x.strip() for x in values["aliases"].split("|")]
        try:
            item = Product.model_validate(values)
        except ValidationError as exc:
            errors.append(
                {
                    "row": number,
                    "message": "; ".join(
                        ".".join(map(str, e["loc"])) + ": " + e["msg"]
                        for e in exc.errors(include_input=False, include_context=False)
                    ),
                }
            )
            continue
        codes = {item.sku, *item.aliases}
        if item.barcode:
            codes.add(item.barcode)
        if item.sku in seen or codes & seen_codes:
            errors.append(
                {"row": number, "message": "Повторяющийся SKU или код в файле"}
            )
        seen.add(item.sku)
        seen_codes.update(codes)
        items.append((number, item, codes))
    existing = set()
    for row in all_rows(
        c,
        "SELECT sku AS code FROM products WHERE sku=ANY(%s::text[]) UNION SELECT barcode FROM products WHERE barcode=ANY(%s::text[]) UNION SELECT barcode FROM product_aliases WHERE barcode=ANY(%s::text[])",
        (list(seen_codes),) * 3,
    ):
        existing.add(row["code"])
    for number, item, codes in items:
        if codes & existing:
            errors.append({"row": number, "message": "SKU или штрихкод уже занят"})
    if not items and not errors:
        errors.append({"row": 1, "message": "Нет строк для импорта"})
    return items, errors


@router.post("/preview")
def preview(data: FileInput, user=Depends(require("admin"))):
    with pool.connection() as c:
        items, errors = prepare(c, data)
        return {
            "valid": not errors,
            "count": len(items),
            "errors": errors,
            "preview": [
                dict(row=n, **item.model_dump(mode="json")) for n, item, _ in items[:20]
            ],
        }


@router.post("/commit")
def commit(data: FileInput, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            c.execute("SELECT pg_advisory_xact_lock(731901101)")
            items, errors = prepare(c, data)
            if errors:
                error("FILE_INVALID", "Исправьте ошибки перед импортом", 409, errors)
            for number, item, _ in items:
                save_product(c, item, user["id"])
            return {"created": len(items)}
    except UniqueViolation:
        error(
            "DUPLICATE",
            "Данные изменились после предпросмотра, повторите проверку",
            409,
        )


@router.get("/export/{format}")
def export(format: Literal["csv", "xlsx"], user=Depends(current_user)):
    with pool.connection() as c:
        rows = all_rows(
            c,
            """SELECT p.sku,p.name,p.unit,p.barcode,p.category,p.pick_policy AS "pickPolicy",
          weight_g AS "weightG",length_mm AS "lengthMm",width_mm AS "widthMm",height_mm AS "heightMm",
          min_stock AS "minStock",max_stock AS "maxStock",
          coalesce((SELECT string_agg(barcode,'|' ORDER BY barcode) FROM product_aliases WHERE product_id=p.id AND active),'') AS aliases
          FROM products p ORDER BY sku LIMIT 50001""",
        )
    if len(rows) > 50000:
        error("FILE_LIMIT", "Экспорт ограничен 50 000 товарами")
    if format == "csv":
        return csv_response(rows, FIELDS, "stockpilot-master.csv")
    book = Workbook(write_only=True)
    sheet = book.create_sheet("Номенклатура")
    sheet.append(FIELDS)
    from openpyxl.cell import WriteOnlyCell

    for row in rows:
        cells = []
        for field in FIELDS:
            cell = WriteOnlyCell(sheet, value=row[field])
            if isinstance(row[field], str):
                cell.data_type = "s"  # Never emit executable formulas.
            cells.append(cell)
        sheet.append(cells)
    output = io.BytesIO()
    book.save(output)
    book.close()
    return Response(
        output.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": 'attachment; filename="stockpilot-master.xlsx"',
            "Cache-Control": "no-store",
        },
    )
