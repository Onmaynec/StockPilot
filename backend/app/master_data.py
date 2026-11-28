"""Master data editing. All mutations are server-authorized, transactional and audited."""

import base64
import binascii
import re
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, ConfigDict, field_validator, model_validator
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb

from .auth import current_user, require
from .common import clean
from .db import all_rows, audit, error, one, pool

router = APIRouter(prefix="/master", tags=["Справочники"])
Kind = Literal["category", "manufacturer", "brand", "unit", "zone_type", "bin_type"]


class Model(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")


class Entry(Model):
    kind: Kind
    name: str = Field(min_length=1, max_length=100)
    parentId: UUID | None = None
    id: UUID | None = None


class Packaging(Model):
    unit: str = Field(min_length=1, max_length=30)
    factor: int = Field(ge=1, le=1_000_000)


class Product(Model):
    name: str = Field(min_length=1, max_length=250)
    sku: str = Field(min_length=1, max_length=64)
    unit: str = Field(min_length=1, max_length=30, default="шт")
    barcode: str | None = Field(default=None, max_length=100)
    category: str = Field(default="Общее", min_length=1, max_length=100)
    pickPolicy: Literal["FIFO", "FEFO"] = "FIFO"
    supplierId: UUID | None = None
    categoryId: UUID | None = None
    manufacturerId: UUID | None = None
    brandId: UUID | None = None
    weightG: int | None = Field(default=None, ge=0, le=2_000_000_000)
    lengthMm: int | None = Field(default=None, ge=0, le=2_000_000_000)
    widthMm: int | None = Field(default=None, ge=0, le=2_000_000_000)
    heightMm: int | None = Field(default=None, ge=0, le=2_000_000_000)
    minStock: int | None = Field(default=None, ge=0, le=2_000_000_000)
    maxStock: int | None = Field(default=None, ge=0, le=2_000_000_000)
    packUnits: list[Packaging] = Field(default_factory=list, max_length=20)
    aliases: list[str] = Field(default_factory=list, max_length=50)
    photoData: str | None = Field(default=None, max_length=350_000)
    revision: int | None = Field(default=None, ge=1)

    @field_validator("aliases")
    @classmethod
    def validate_aliases(cls, values):
        values = [v.strip() for v in values]
        if any(
            not v or len(v) > 100 or any(ord(x) < 32 for x in v) for v in values
        ) or len(set(values)) != len(values):
            raise ValueError("Некорректные или повторяющиеся штрихкоды")
        return values

    @field_validator("photoData")
    @classmethod
    def validate_photo(cls, value):
        if not value:
            return None
        match = re.fullmatch(
            r"data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)", value
        )
        if not match:
            raise ValueError("Разрешены только PNG, JPEG, WebP")
        try:
            data = base64.b64decode(match[2], validate=True)
        except binascii.Error:
            raise ValueError("Некорректное изображение") from None
        valid = {
            "png": data.startswith(b"\x89PNG\r\n\x1a\n"),
            "jpeg": data.startswith(b"\xff\xd8\xff"),
            "webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
        }
        if len(data) > 256_000 or not valid[match[1]]:
            raise ValueError("Неверный формат или размер фото свыше 256 КБ")
        return value

    @model_validator(mode="after")
    def validate_fields(self):
        if (
            self.minStock is not None
            and self.maxStock is not None
            and self.minStock > self.maxStock
        ):
            raise ValueError("Минимум не может превышать максимум")
        if len({x.unit.casefold() for x in self.packUnits}) != len(self.packUnits):
            raise ValueError("Единицы упаковки должны быть уникальны")
        if any("|" in x for x in self.aliases):
            raise ValueError("Символ | зарезервирован для обмена файлами")
        if self.sku in self.aliases or self.barcode in self.aliases:
            raise ValueError("Дополнительный код повторяет основной код")
        return self


class Status(Model):
    active: bool
    revision: int = Field(ge=1)


class Bulk(Model):
    products: list[tuple[UUID, int]] = Field(min_length=1, max_length=100)
    pickPolicy: Literal["FIFO", "FEFO"] | None = None
    brandId: UUID | None = None
    categoryId: UUID | None = None
    active: bool | None = None


class Party(Model):
    name: str = Field(min_length=1, max_length=250)
    contact: str | None = Field(default=None, max_length=250)
    email: str | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=80)
    address: str | None = Field(default=None, max_length=1000)
    id: UUID | None = None


class Location(Model):
    typeId: UUID | None = None
    capacity: int | None = Field(default=None, ge=0, le=2_000_000_000)


def checked_entry(c, row_id, kind):
    if row_id is None:
        return None
    entry = one(
        c,
        "SELECT * FROM master_entries WHERE id=%s AND active AND kind=%s",
        (row_id, kind),
    )
    if not entry:
        error(
            "INVALID_REFERENCE",
            "Справочник не содержит активной записи нужного типа",
            409,
        )
    return entry


def product_details(c, product_id, lock=False):
    row = one(
        c,
        "SELECT * FROM products WHERE id=%s" + (" FOR UPDATE" if lock else ""),
        (product_id,),
    )
    if not row:
        error("NOT_FOUND", "Товар не найден", 404)
    row["aliases"] = [
        x["barcode"]
        for x in all_rows(
            c,
            "SELECT barcode FROM product_aliases WHERE product_id=%s AND active ORDER BY barcode",
            (product_id,),
        )
    ]
    return row


def snapshot(row):
    return clean(
        {k: v for k, v in row.items() if k != "photo_data"}
        | {"has_photo": bool(row.get("photo_data"))}
    )


@router.get("/entries")
def entries(user=Depends(current_user)):
    with pool.connection() as c:
        return clean(
            all_rows(
                c,
                """WITH RECURSIVE tree AS (
          SELECT *,name AS path FROM master_entries WHERE parent_id IS NULL
          UNION ALL SELECT e.*,t.path||' / '||e.name FROM master_entries e JOIN tree t ON t.id=e.parent_id
        ) SELECT * FROM tree ORDER BY kind,path,id""",
            )
        )


@router.post("/entries")
def save_entry(data: Entry, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            if data.parentId and data.kind != "category":
                error("INVALID_REFERENCE", "Родитель допустим только для категории")
            checked_entry(c, data.parentId, "category")
            if data.id:
                previous = one(
                    c, "SELECT * FROM master_entries WHERE id=%s FOR UPDATE", (data.id,)
                )
                if (
                    not previous
                    or previous["kind"] != data.kind
                    or previous["parent_id"] != data.parentId
                ):
                    error(
                        "INVALID_REFERENCE",
                        "Тип и родитель созданной записи неизменяемы",
                        409,
                    )
                row = one(
                    c,
                    "UPDATE master_entries SET name=%s WHERE id=%s RETURNING *",
                    (data.name, data.id),
                )
            else:
                previous = None
                row = one(
                    c,
                    "INSERT INTO master_entries(kind,name,parent_id) VALUES(%s,%s,%s) RETURNING *",
                    (data.kind, data.name, data.parentId),
                )
            audit(
                c,
                user["id"],
                "master.entry.save",
                "master_entry",
                row["id"],
                before=clean(previous),
                after=clean(row),
            )
            return clean(row)
    except UniqueViolation:
        error("DUPLICATE", "Название уже существует в этом справочнике", 409)


@router.get("/products/{product_id}")
def detail(product_id: UUID, user=Depends(current_user)):
    with pool.connection() as c:
        return clean(product_details(c, product_id))


def save_product(c, data, actor, product_id=None):
    # This same lock is taken by both code-table triggers. Acquire it before row locks.
    c.execute("SELECT pg_advisory_xact_lock(731901101)")
    before = product_details(c, product_id, True) if product_id else None
    if before:
        if data.revision != before["mdm_revision"]:
            error("STALE_REVISION", "Карточка уже изменена. Откройте её заново", 409)
        if data.sku != before["sku"]:
            error("IMMUTABLE_SKU", "Артикул существующего товара неизменяем", 409)
        if data.unit != before["unit"]:
            error(
                "UNIT_IN_USE", "Базовая единица существующего товара неизменяема", 409
            )
    category = checked_entry(c, data.categoryId, "category")
    checked_entry(c, data.manufacturerId, "manufacturer")
    checked_entry(c, data.brandId, "brand")
    if data.supplierId and not one(
        c, "SELECT 1 FROM suppliers WHERE id=%s", (data.supplierId,)
    ):
        error("INVALID_REFERENCE", "Поставщик не найден", 409)
    if category and len(category["name"]) > 100:
        error("VALIDATION_ERROR", "Название категории товара не более 100 символов")
    values = (
        data.sku,
        data.name,
        data.unit,
        data.barcode or None,
        category["name"] if category else data.category,
        data.pickPolicy,
        data.supplierId,
        data.categoryId,
        data.manufacturerId,
        data.brandId,
        data.weightG,
        data.lengthMm,
        data.widthMm,
        data.heightMm,
        data.minStock,
        data.maxStock,
        Jsonb([x.model_dump() for x in data.packUnits]),
        data.photoData,
    )
    fields = "sku,name,unit,barcode,category,pick_policy,supplier_id,category_id,manufacturer_id,brand_id,weight_g,length_mm,width_mm,height_mm,min_stock,max_stock,pack_units,photo_data"
    if before:
        c.execute(
            "UPDATE products SET ("
            + fields
            + ")=("
            + ",".join(["%s"] * len(values))
            + ") WHERE id=%s",
            (*values, product_id),
        )
    else:
        product_id = one(
            c,
            "INSERT INTO products("
            + fields
            + ") VALUES("
            + ",".join(["%s"] * len(values))
            + ") RETURNING id",
            values,
        )["id"]
    c.execute(
        "UPDATE product_aliases SET active=false WHERE product_id=%s AND active AND NOT(barcode=ANY(%s::text[]))",
        (product_id, data.aliases),
    )
    for barcode in data.aliases:
        saved = one(
            c,
            """INSERT INTO product_aliases(barcode,product_id) VALUES(%s,%s)
          ON CONFLICT(barcode) DO UPDATE SET active=true WHERE product_aliases.product_id=excluded.product_id RETURNING barcode""",
            (barcode, product_id),
        )
        if not saved:
            error("DUPLICATE", "Штрихкод закреплён за другим товаром", 409)
    row = product_details(c, product_id)
    audit(
        c,
        actor,
        "master.product.save",
        "product",
        product_id,
        before=snapshot(before) if before else None,
        after=snapshot(row),
    )
    return clean(row)


@router.post("/products", status_code=201)
def create(data: Product, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            return save_product(c, data, user["id"])
    except UniqueViolation:
        error("DUPLICATE", "SKU или штрихкод уже заняты", 409)


@router.post("/products/{product_id}")
def update(product_id: UUID, data: Product, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            return save_product(c, data, user["id"], product_id)
    except UniqueViolation:
        error("DUPLICATE", "SKU или штрихкод уже заняты", 409)


@router.post("/products/{product_id}/status")
def status(product_id: UUID, data: Status, user=Depends(require("admin"))):
    with pool.connection() as c, c.transaction():
        row = product_details(c, product_id, True)
        if row["mdm_revision"] != data.revision:
            error("STALE_REVISION", "Карточка уже изменена", 409)
        c.execute(
            "UPDATE products SET active=%s WHERE id=%s", (data.active, product_id)
        )
        audit(
            c,
            user["id"],
            "master.product.status",
            "product",
            product_id,
            before={"active": row["active"]},
            after={"active": data.active},
        )
        return clean(product_details(c, product_id))


@router.post("/bulk")
def bulk(data: Bulk, user=Depends(require("admin"))):
    ids = {x[0] for x in data.products}
    if len(ids) != len(data.products):
        error("DUPLICATE", "Товар указан несколько раз")
    if not (data.model_fields_set & {"pickPolicy", "brandId", "categoryId", "active"}):
        error("EMPTY_CHANGE", "Укажите изменяемые поля")
    with pool.connection() as c, c.transaction():
        category = checked_entry(c, data.categoryId, "category")
        checked_entry(c, data.brandId, "brand")
        for product_id, revision in sorted(data.products, key=lambda x: str(x[0])):
            row = product_details(c, product_id, True)
            if row["mdm_revision"] != revision:
                error(
                    "STALE_REVISION",
                    "Одна из карточек изменена; ничего не сохранено",
                    409,
                )
            fields = {}
            if data.pickPolicy is not None:
                fields["pick_policy"] = data.pickPolicy
            if "brandId" in data.model_fields_set:
                fields["brand_id"] = data.brandId
            if "categoryId" in data.model_fields_set:
                fields["category_id"] = data.categoryId
                if category:
                    fields["category"] = category["name"]
            if data.active is not None:
                fields["active"] = data.active
            if not fields:
                error("EMPTY_CHANGE", "Нет изменений")
            c.execute(
                "UPDATE products SET "
                + ",".join(k + "=%s" for k in fields)
                + " WHERE id=%s",
                (*fields.values(), product_id),
            )
            audit(
                c,
                user["id"],
                "master.product.bulk",
                "product",
                product_id,
                before=snapshot(row),
                after=snapshot(product_details(c, product_id)),
            )
        return {"updated": len(ids)}


@router.get("/parties/{kind}")
def parties(
    kind: Literal["suppliers", "customers"],
    q: str = "",
    page: int = 1,
    user=Depends(require("admin")),
):
    with pool.connection() as c:
        return clean(
            all_rows(
                c,
                f"SELECT * FROM {kind} WHERE name ILIKE %s ORDER BY name,id LIMIT 100 OFFSET %s",
                ("%" + q[:250] + "%", max(0, min(page - 1, 10000)) * 100),
            )
        )


@router.post("/parties/{kind}")
def save_party(
    kind: Literal["suppliers", "customers"], data: Party, user=Depends(require("admin"))
):
    values = (data.name, data.contact, data.email, data.phone, data.address)
    try:
        with pool.connection() as c, c.transaction():
            if data.id:
                before = one(
                    c, f"SELECT * FROM {kind} WHERE id=%s FOR UPDATE", (data.id,)
                )
                if not before:
                    error("NOT_FOUND", "Контрагент не найден", 404)
                row = one(
                    c,
                    f"UPDATE {kind} SET (name,contact,email,phone,address)=(%s,%s,%s,%s,%s) WHERE id=%s RETURNING *",
                    (*values, data.id),
                )
            else:
                before = None
                row = one(
                    c,
                    f"INSERT INTO {kind}(name,contact,email,phone,address) VALUES(%s,%s,%s,%s,%s) RETURNING *",
                    values,
                )
            audit(
                c,
                user["id"],
                "master.party.save",
                kind,
                row["id"],
                before=clean(before),
                after=clean(row),
            )
            return clean(row)
    except UniqueViolation:
        error("DUPLICATE", "Название контрагента уже занято", 409)


@router.post("/locations/{kind}/{row_id}")
def save_location(
    kind: Literal["zones", "bins"],
    row_id: UUID,
    data: Location,
    user=Depends(require("admin")),
):
    with pool.connection() as c, c.transaction():
        before = one(c, f"SELECT * FROM {kind} WHERE id=%s FOR UPDATE", (row_id,))
        if not before:
            error("NOT_FOUND", "Место хранения не найдено", 404)
        checked_entry(c, data.typeId, "bin_type" if kind == "bins" else "zone_type")
        if kind == "bins":
            row = one(
                c,
                "UPDATE bins SET type_id=%s,capacity=%s WHERE id=%s RETURNING *",
                (data.typeId, data.capacity, row_id),
            )
        else:
            row = one(
                c,
                "UPDATE zones SET type_id=%s WHERE id=%s RETURNING *",
                (data.typeId, row_id),
            )
        audit(
            c,
            user["id"],
            "master.location.save",
            kind,
            row_id,
            before=clean(before),
            after=clean(row),
            warehouse=row["warehouse_id"],
        )
        return clean(row)


@router.get("/history/{entity_id}")
def history(entity_id: UUID, user=Depends(require("admin"))):
    with pool.connection() as c:
        return clean(
            all_rows(
                c,
                """
          SELECT a.id,a.action,a.before,a.after,a.created_at,u.full_name AS actor
          FROM audit_events a LEFT JOIN users u ON a.actor_id=u.id
          WHERE a.entity_id=%s AND a.action LIKE 'master.%%'
          ORDER BY a.id DESC LIMIT 100
        """,
                (str(entity_id),),
            )
        )
