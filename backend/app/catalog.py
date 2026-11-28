"""Catalog, warehouses, authentication, reporting, CSV and audit APIs."""
import csv
import io
import os
import re
from collections import Counter
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, Header
from fastapi.responses import Response
from pydantic import BaseModel, Field
from psycopg.errors import UniqueViolation

from .auth import current_user, hash_password, issue_token, require, verify_password, warehouse_access
from .common import check_bin, check_lot, clean, require_row
from .db import all_rows, audit, error, locations, lock_stock, one, pool, stock_total

router = APIRouter()
EMAIL_PATTERN = re.compile(
    r"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$"
)


def normalize_email(value):
    email = value.strip().lower()
    if not EMAIL_PATTERN.fullmatch(email):
        error("INVALID_EMAIL", "Укажите корректный адрес электронной почты")
    return email


class Login(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=128)


class ProductIn(BaseModel):
    sku: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=250)
    unit: str = Field(default="шт", max_length=30)
    barcode: str | None = Field(default=None, max_length=100)
    category: str = Field(default="Общее", max_length=100)
    pickPolicy: str = "FIFO"
    supplierId: str | None = None


class WarehouseIn(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=150)


class ZoneIn(BaseModel):
    warehouseId: str
    code: str
    name: str


class BinIn(BaseModel):
    zoneId: str
    code: str


class LotIn(BaseModel):
    productId: str
    code: str
    expiresAt: str | None = None


class UserIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    fullName: str = Field(min_length=1, max_length=120)
    role: str
    password: str = Field(min_length=12, max_length=128)
    warehouseIds: list[UUID] = Field(default_factory=list)


class UserWarehouseAccess(BaseModel):
    warehouseIds: list[UUID] = Field(default_factory=list, max_length=100)


class UserStatus(BaseModel):
    active: bool


class CsvPayload(BaseModel):
    content: str = Field(max_length=2_000_000)


@router.post("/auth/login", tags=["Auth"])
def login(data: Login):
    email = data.email.strip().lower()
    with pool.connection() as c:
        user = one(c, "SELECT * FROM users WHERE email=%s", (email,))
        if not user or not user["active"] or not verify_password(data.password, user["password_hash"]):
            error("BAD_CREDENTIALS", "Неверная почта или пароль", 401)
        return {"accessToken": issue_token(user), "tokenType": "bearer"}


@router.get("/auth/me", tags=["Auth"])
def me(user=Depends(current_user)):
    return clean(user)


@router.post("/users", tags=["Admin"], status_code=201)
def add_user(data: UserIn, user=Depends(require("admin"))):
    if data.role not in {"admin", "manager", "picker", "supervisor", "director"}:
        error("INVALID_ROLE", "Недопустимая роль")
    email = normalize_email(data.email)
    full_name = data.fullName.strip()
    if not full_name:
        error("VALIDATION_ERROR", "Укажите имя сотрудника")
    try:
        with pool.connection() as c, c.transaction():
            row = one(c, """
              INSERT INTO users(email,password_hash,role,full_name)
              VALUES(%s,%s,%s,%s) RETURNING id,email,role,full_name
            """, (email, hash_password(data.password), data.role, full_name))
            for warehouse in set(data.warehouseIds):
                require_row(c, "warehouses", warehouse)
                c.execute("INSERT INTO user_warehouses VALUES(%s,%s)", (row["id"], warehouse))
            audit(c, user["id"], "user.create", "user", row["id"], after={"role": data.role})
            return clean(row)
    except UniqueViolation:
        error("DUPLICATE", "Пользователь уже существует", 409)


@router.get("/users", tags=["Admin"])
def users(user=Depends(require("admin"))):
    with pool.connection() as c:
        return clean(all_rows(c, """
          SELECT u.id,u.email,u.full_name,u.role,u.active,
                 ARRAY(SELECT uw.warehouse_id FROM user_warehouses uw
                       WHERE uw.user_id=u.id ORDER BY uw.warehouse_id) AS warehouse_ids
          FROM users u ORDER BY u.full_name,u.id
        """))


@router.post("/users/{user_id}/access", tags=["Admin"])
def update_user_access(user_id: UUID, data: UserWarehouseAccess,
                       admin=Depends(require("admin"))):
    """Replace warehouse grants atomically; revoke all old JWTs on changes."""
    selected = sorted(set(data.warehouseIds), key=str)
    with pool.connection() as c, c.transaction():
        employee = one(c, """
          SELECT id,role,active FROM users WHERE id=%s FOR UPDATE
        """, (user_id,))
        if not employee:
            error("NOT_FOUND", "Сотрудник не найден", 404)
        valid = all_rows(c, """
          SELECT id FROM warehouses WHERE active AND id=ANY(%s::uuid[])
        """, (selected,))
        if len(valid) != len(selected):
            error("WAREHOUSE_INVALID", "Можно назначить только существующие активные склады", 409)
        previous = [
            row["warehouse_id"] for row in all_rows(c,
                "SELECT warehouse_id FROM user_warehouses WHERE user_id=%s",
                (user_id,))
        ]
        if set(previous) == set(selected):
            return {"id": str(user_id), "warehouseIds": [str(x) for x in selected],
                    "changed": False, "sessionsRevoked": False}
        c.execute("DELETE FROM user_warehouses WHERE user_id=%s", (user_id,))
        for warehouse in selected:
            c.execute("""
              INSERT INTO user_warehouses(user_id,warehouse_id) VALUES(%s,%s)
            """, (user_id, warehouse))
        c.execute("UPDATE users SET token_version=token_version+1 WHERE id=%s",
                  (user_id,))
        audit(c, admin["id"], "user.warehouses_change", "user", user_id,
              before={"warehouseIds": [str(x) for x in previous]},
              after={"warehouseIds": [str(x) for x in selected],
                     "sessionsRevoked": True})
        return {"id": str(user_id), "warehouseIds": [str(x) for x in selected],
                "changed": True, "sessionsRevoked": True}


@router.post("/users/{user_id}/status", tags=["Admin"])
def update_user_status(user_id: UUID, data: UserStatus,
                       admin=Depends(require("admin"))):
    """Deactivation revokes all JWTs and must not lock the actor out."""
    with pool.connection() as c, c.transaction():
        employee = one(c, """
          SELECT id,active,role FROM users WHERE id=%s FOR UPDATE
        """, (user_id,))
        if not employee:
            error("NOT_FOUND", "Сотрудник не найден", 404)
        if str(user_id) == str(admin["id"]) and not data.active:
            error("SELF_DISABLE", "Нельзя заблокировать собственную учётную запись", 409)
        if employee["active"] == data.active:
            return {"id": str(user_id), "active": data.active,
                    "changed": False, "sessionsRevoked": False}
        c.execute("""
          UPDATE users SET active=%s,token_version=token_version+1 WHERE id=%s
        """, (data.active, user_id))
        audit(c, admin["id"], "user.status_change", "user", user_id,
              before={"active": employee["active"]},
              after={"active": data.active, "sessionsRevoked": True})
        return {"id": str(user_id), "active": data.active,
                "changed": True, "sessionsRevoked": True}


@router.post("/products", status_code=201, tags=["Catalog"])
def add_product(data: ProductIn, user=Depends(require("admin"))):
    if data.pickPolicy not in {"FIFO", "FEFO"}:
        error("PICK_POLICY", "Допустимы FIFO или FEFO")
    try:
        with pool.connection() as c, c.transaction():
            row = one(c, """
              INSERT INTO products(sku,name,unit,barcode,category,pick_policy,supplier_id)
              VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING *
            """, (data.sku.strip(), data.name.strip(), data.unit, data.barcode,
                  data.category, data.pickPolicy, data.supplierId))
            audit(c, user["id"], "product.create", "product", row["id"],
                  after={"sku": row["sku"]})
            return clean(row)
    except UniqueViolation:
        error("DUPLICATE", "SKU или штрихкод уже существует", 409)


@router.get("/products", tags=["Catalog"])
def products(q: str = "", active: bool | None = None, page: int = 1,
             limit: int = 30, user=Depends(current_user)):
    page, limit = max(1, page), max(1, min(100, limit))
    search = q.strip()
    with pool.connection() as c:
        # Exact SKU/barcode scans are common in warehouse workflows. Resolve
        # those through the existing unique B-tree indexes before substring search.
        # Keep the trigram path below for partial SKU, name and barcode queries.
        if search and page == 1:
            exact = all_rows(c, """
              SELECT p.id,p.sku,p.name,p.unit,p.barcode,coalesce((SELECT name FROM master_entries WHERE id=p.category_id),p.category) AS category,p.pick_policy,p.active,p.mdm_revision,
                     count(*) OVER()::int AS total
              FROM products p
              WHERE (p.sku=%s OR p.sku=%s OR p.barcode=%s OR p.id IN
                      (SELECT product_id FROM product_aliases WHERE active AND barcode=%s))
                AND (%s::boolean IS NULL OR p.active=%s::boolean)
              ORDER BY p.sku LIMIT %s
            """, (search, search.upper(), search, search, active, active, limit))
            if exact:
                return {"items": clean(exact), "total": exact[0]["total"],
                        "page": page, "limit": limit}
        rows = all_rows(c, """
          SELECT p.id,p.sku,p.name,p.unit,p.barcode,coalesce((SELECT name FROM master_entries WHERE id=p.category_id),p.category) AS category,p.pick_policy,p.active,p.mdm_revision,
                 count(*) OVER()::int AS total
          FROM products p
          WHERE (%s='' OR p.sku ILIKE %s OR p.name ILIKE %s OR p.barcode ILIKE %s)
            AND (%s::boolean IS NULL OR p.active=%s::boolean)
          ORDER BY p.sku LIMIT %s OFFSET %s
        """, (search, f"%{search}%", f"%{search}%", f"%{search}%",
              active, active, limit, (page - 1) * limit))
        return {"items": clean(rows), "total": rows[0]["total"] if rows else 0,
                "page": page, "limit": limit}


@router.post("/products/{product_id}/archive", tags=["Catalog"])
def archive_product(product_id: str, user=Depends(require("admin"))):
    with pool.connection() as c, c.transaction():
        row = require_row(c, "products", product_id)
        c.execute("UPDATE products SET active=false WHERE id=%s", (product_id,))
        audit(c, user["id"], "product.archive", "product", product_id,
              before={"active": row["active"]}, after={"active": False})
        return {"id": product_id, "active": False}


@router.post("/warehouses", status_code=201, tags=["Catalog"])
def add_warehouse(data: WarehouseIn, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            row = one(c, "INSERT INTO warehouses(code,name) VALUES(%s,%s) RETURNING *",
                      (data.code, data.name))
            audit(c, user["id"], "warehouse.create", "warehouse", row["id"],
                  after={"code": data.code})
            return clean(row)
    except UniqueViolation:
        error("DUPLICATE", "Код склада занят", 409)


@router.get("/warehouses", tags=["Catalog"])
def warehouses(user=Depends(current_user)):
    with pool.connection() as c:
        rows = all_rows(c, """
          SELECT id,code,name,active FROM warehouses
          WHERE %s OR id=ANY(%s::uuid[]) ORDER BY code
        """, (user["role"] in ("admin", "director"), user["warehouses"]))
        return clean(rows)



@router.get("/zones", tags=["Catalog"])
def zones(warehouseId: str, user=Depends(current_user)):
    warehouse_access(user, warehouseId)
    with pool.connection() as c:
        return clean(all_rows(c, """
          SELECT id,warehouse_id,code,name,active,type_id FROM zones
          WHERE warehouse_id=%s ORDER BY code
        """, (warehouseId,)))


@router.get("/suppliers", tags=["Catalog"])
def suppliers(user=Depends(require("admin", "manager", "supervisor", "director"))):
    with pool.connection() as c:
        return clean(all_rows(c, "SELECT id,name,contact FROM suppliers ORDER BY name LIMIT 500"))


@router.post("/suppliers", status_code=201, tags=["Catalog"])
def create_supplier(data: dict, user=Depends(require("admin"))):
    name = str(data.get("name", "")).strip()
    if not name or len(name) > 250:
        error("VALIDATION_ERROR", "Укажите название поставщика")
    with pool.connection() as c, c.transaction():
        row = one(c, "INSERT INTO suppliers(name,contact) VALUES(%s,%s) RETURNING *",
                  (name, data.get("contact")))
        audit(c, user["id"], "supplier.create", "supplier", row["id"],
              after={"name": name})
        return clean(row)


@router.get("/customers", tags=["Catalog"])
def customers(user=Depends(require("admin", "manager", "supervisor"))):
    with pool.connection() as c:
        return clean(all_rows(c, "SELECT id,name FROM customers ORDER BY name LIMIT 500"))


@router.post("/customers", status_code=201, tags=["Catalog"])
def create_customer(data: dict, user=Depends(require("admin", "manager"))):
    name = str(data.get("name", "")).strip()
    if not name or len(name) > 250:
        error("VALIDATION_ERROR", "Укажите название клиента")
    with pool.connection() as c, c.transaction():
        row = one(c, "INSERT INTO customers(name) VALUES(%s) RETURNING *", (name,))
        audit(c, user["id"], "customer.create", "customer", row["id"],
              after={"name": name})
        return clean(row)


@router.post("/zones", status_code=201, tags=["Catalog"])
def add_zone(data: ZoneIn, user=Depends(require("admin"))):
    with pool.connection() as c, c.transaction():
        require_row(c, "warehouses", data.warehouseId)
        row = one(c, "INSERT INTO zones(warehouse_id,code,name) VALUES(%s,%s,%s) RETURNING *",
                  (data.warehouseId, data.code, data.name))
        audit(c, user["id"], "zone.create", "zone", row["id"], warehouse=data.warehouseId)
        return clean(row)


@router.post("/bins", status_code=201, tags=["Catalog"])
def add_bin(data: BinIn, user=Depends(require("admin"))):
    with pool.connection() as c, c.transaction():
        zone = require_row(c, "zones", data.zoneId)
        row = one(c, """
          INSERT INTO bins(warehouse_id,zone_id,code) VALUES(%s,%s,%s) RETURNING *
        """, (zone["warehouse_id"], data.zoneId, data.code))
        audit(c, user["id"], "bin.create", "bin", row["id"], warehouse=zone["warehouse_id"])
        return clean(row)


@router.get("/bins", tags=["Catalog"])
def bins(warehouseId: str, user=Depends(current_user)):
    warehouse_access(user, warehouseId)
    with pool.connection() as c:
        return clean(all_rows(c, """
          SELECT b.id,b.code,b.zone_id,b.warehouse_id,b.active,b.type_id,b.capacity,z.code AS zone_code
          FROM bins b JOIN zones z ON z.id=b.zone_id
          WHERE b.warehouse_id=%s ORDER BY z.code,b.code
        """, (warehouseId,)))


@router.post("/lots", status_code=201, tags=["Catalog"])
def add_lot(data: LotIn, user=Depends(require("admin", "supervisor"))):
    with pool.connection() as c, c.transaction():
        require_row(c, "products", data.productId)
        row = one(c, """
          INSERT INTO lots(product_id,code,expires_at) VALUES(%s,%s,%s)
          ON CONFLICT(product_id,code) DO UPDATE SET code=excluded.code
          RETURNING *
        """, (data.productId, data.code, data.expiresAt))
        audit(c, user["id"], "lot.ensure", "lot", row["id"],
              after={"code": data.code})
        return clean(row)


@router.get("/lots", tags=["Catalog"])
def lots(productId: str, user=Depends(current_user)):
    with pool.connection() as c:
        return clean(all_rows(c, """
          SELECT * FROM lots WHERE product_id=%s ORDER BY created_at
        """, (productId,)))


@router.get("/stocks", tags=["Stocks"])
def stocks(sku: str = "", warehouseId: str | None = None,
           page: int = 1, limit: int = 50, user=Depends(current_user)):
    if warehouseId:
        warehouse_access(user, warehouseId)
    page, limit = max(1, page), max(1, min(100, limit))
    with pool.connection() as c:
        # Keep pagination and RBAC in SQL, then aggregate only the selected page.
        # Previously each row executed an extra stock_total() query (N+1).
        rows = all_rows(c, """
          WITH selected AS MATERIALIZED (
            SELECT sg.product_id,sg.warehouse_id,p.sku,p.name,
                   w.name AS warehouse,w.code AS warehouse_code,
                   count(*) OVER()::int AS total
            FROM stock_guards sg
            JOIN products p ON p.id=sg.product_id
            JOIN warehouses w ON w.id=sg.warehouse_id
            WHERE (%s='' OR p.sku ILIKE %s OR p.name ILIKE %s)
              AND (%s::uuid IS NULL OR sg.warehouse_id=%s::uuid)
              AND (%s OR sg.warehouse_id=ANY(%s::uuid[]))
            ORDER BY p.sku,w.code LIMIT %s OFFSET %s
          )
          SELECT s.product_id,s.warehouse_id,s.sku,s.name,s.warehouse,s.total,
                 COALESCE(m.physical,0)::int AS physical,
                 COALESCE(r.reserved,0)::int AS reserved,
                 COALESCE(b.blocked,0)::int AS blocked,
                 (COALESCE(m.physical,0)-COALESCE(r.reserved,0)-
                  COALESCE(b.blocked,0))::int AS available
          FROM selected s
          LEFT JOIN LATERAL (
            SELECT SUM(qty) AS physical FROM stock_movements
            WHERE product_id=s.product_id AND warehouse_id=s.warehouse_id
          ) m ON TRUE
          LEFT JOIN LATERAL (
            SELECT SUM(qty-shipped_qty) AS reserved FROM reservations
            WHERE product_id=s.product_id AND warehouse_id=s.warehouse_id
              AND status='active'
          ) r ON TRUE
          LEFT JOIN LATERAL (
            SELECT SUM(qty) AS blocked FROM stock_blocks
            WHERE product_id=s.product_id AND warehouse_id=s.warehouse_id
              AND active
          ) b ON TRUE
          ORDER BY s.sku,s.warehouse_code
        """, (sku, f"%{sku}%", f"%{sku}%", warehouseId, warehouseId,
              user["role"] in ("admin", "director"), user["warehouses"], limit, (page - 1) * limit))
        return {"items": clean(rows), "total": rows[0]["total"] if rows else 0,
                "page": page, "limit": limit}


@router.get("/stocks/locations", tags=["Stocks"])
def stock_locations(productId: str, warehouseId: str, user=Depends(current_user)):
    warehouse_access(user, warehouseId)
    with pool.connection() as c:
        product = require_row(c, "products", productId)
        return clean(locations(c, productId, warehouseId, product["pick_policy"]))


@router.get("/audit", tags=["Audit"])
def audit_events(after: int = 0, limit: int = 50, entityId: str | None = None,
                 user=Depends(require("admin", "supervisor", "director"))):
    limit = max(1, min(100, limit))
    with pool.connection() as c:
        rows = all_rows(c, """
          SELECT a.id,a.actor_id,u.full_name AS actor,a.action,a.entity_type,
                 a.entity_id,a.warehouse_id,a.before,a.after,a.request_id,a.created_at
          FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id
          WHERE a.id>%s AND (%s::text IS NULL OR a.entity_id=%s)
          AND (%s OR a.warehouse_id=ANY(%s::uuid[]))
          ORDER BY a.id ASC LIMIT %s
        """, (after, entityId, entityId,
              user["role"] in ("admin", "director"), user["warehouses"], limit))
        return {"items": clean(rows), "nextCursor": rows[-1]["id"] if rows else None}


@router.get("/dashboard", tags=["Reports"])
def dashboard(user=Depends(require("admin", "manager", "supervisor", "director"))):
    with pool.connection() as c:
        accessible = user["warehouses"]
        unlimited = user["role"] in ("admin", "director")
        orders = one(c, """
          SELECT count(DISTINCT o.id)::int AS count FROM orders o
          JOIN order_lines l ON l.order_id=o.id
          WHERE o.status NOT IN ('shipped','cancelled')
            AND (%s OR l.warehouse_id=ANY(%s::uuid[]))
        """, (unlimited, accessible))["count"]
        pending = one(c, """
          SELECT count(*)::int AS count FROM pick_tasks
          WHERE status IN ('pending','shortage_pending')
          AND (%s OR warehouse_id=ANY(%s::uuid[]))
        """, (unlimited, accessible))["count"]
        overdue = one(c, """
          SELECT count(*)::int AS count FROM reservations
          WHERE status='active' AND expires_at<now()
          AND (%s OR warehouse_id=ANY(%s::uuid[]))
        """, (unlimited, accessible))["count"]
        shortages = one(c, """
          SELECT count(*)::int AS count FROM pick_tasks
          WHERE actual_qty<expected_qty AND actual_qty IS NOT NULL
          AND (%s OR warehouse_id=ANY(%s::uuid[]))
        """, (unlimited, accessible))["count"]
        average = one(c, """
          SELECT ROUND(avg(extract(epoch FROM (completed_at-r.created_at))/60)::numeric,1)
                 AS minutes FROM pick_tasks t JOIN reservations r ON r.id=t.reservation_id
          WHERE t.completed_at IS NOT NULL
          AND (%s OR t.warehouse_id=ANY(%s::uuid[]))
        """, (unlimited, accessible))["minutes"]
        return {"openOrders": orders, "pendingPicks": pending, "overdueReservations": overdue,
                "shortages": shortages, "averagePickMinutes": float(average or 0)}


def parse_csv(c, content):
    reader = csv.DictReader(io.StringIO(content.lstrip("\ufeff")))
    expected = {"sku", "name", "unit", "barcode", "category", "pick_policy"}
    if not reader.fieldnames or not {"sku", "name"}.issubset(set(reader.fieldnames)):
        error("CSV_HEADERS", "Обязательные столбцы: sku, name")
    items = []
    errors = []
    seen = set()
    seen_barcodes = set()
    for number, row in enumerate(reader, start=2):
        if number > 12002:
            error("CSV_LIMIT", "Не более 12 000 строк за импорт")
        sku, name = (row.get("sku") or "").strip(), (row.get("name") or "").strip()
        if not sku or not name or len(sku) > 64 or len(name) > 250:
            errors.append({"row": number, "message": "Некорректные SKU/название"})
            continue
        if sku in seen:
            errors.append({"row": number, "message": "Дублирующийся SKU в файле"})
        seen.add(sku)
        policy = (row.get("pick_policy") or "FIFO").strip()
        if policy not in ("FIFO", "FEFO"):
            errors.append({"row": number, "message": "Неизвестная политика отбора"})
        barcode = (row.get("barcode") or "").strip() or None
        if barcode:
            if barcode in seen_barcodes:
                errors.append({"row": number, "message": "Дублирующийся штрихкод в файле"})
            seen_barcodes.add(barcode)
        unit = (row.get("unit") or "шт").strip()
        if not unit or len(unit) > 30 or len(barcode or "") > 100:
            errors.append({"row": number, "message": "Некорректная единица или штрихкод"})
        items.append({"row": number, "sku": sku, "name": name,
                      "unit": unit, "barcode": barcode,
                      "category": (row.get("category") or "Общее").strip(),
                      "pick_policy": policy})
    if items:
        db_rows = all_rows(c, "SELECT sku FROM products WHERE sku=ANY(%s::text[])",
                           ([item["sku"] for item in items],))
        existing = {r["sku"] for r in db_rows}
        errors.extend({"row": item["row"], "message": "SKU уже существует"}
                      for item in items if item["sku"] in existing)
        barcodes = [item["barcode"] for item in items if item["barcode"]]
        if barcodes:
            existing_codes = {r["barcode"] for r in all_rows(
                c, "SELECT barcode FROM products WHERE barcode=ANY(%s::text[]) UNION SELECT barcode FROM product_aliases WHERE barcode=ANY(%s::text[])",
                (barcodes, barcodes)
            )}
            errors.extend({"row": item["row"], "message": "Штрихкод уже существует"}
                          for item in items if item["barcode"] in existing_codes)
    return {"items": items, "errors": errors, "valid": not errors,
            "columns": list(reader.fieldnames or [])}


@router.post("/import/products/preview", tags=["CSV"])
def preview(data: CsvPayload, user=Depends(require("admin"))):
    with pool.connection() as c:
        result = parse_csv(c, data.content)
        return {"count": len(result["items"]), "preview": result["items"][:20],
                "errors": result["errors"], "valid": result["valid"]}


@router.post("/import/products/commit", tags=["CSV"])
def import_products(data: CsvPayload, user=Depends(require("admin"))):
    try:
        with pool.connection() as c, c.transaction():
            result = parse_csv(c, data.content)
            if not result["valid"]:
                error("CSV_INVALID", "Исправьте ошибки перед импортом", 409, result["errors"])
            for item in result["items"]:
                c.execute("""
                  INSERT INTO products(sku,name,unit,barcode,category,pick_policy)
                  VALUES(%s,%s,%s,%s,%s,%s)
                """, (item["sku"], item["name"], item["unit"], item["barcode"],
                      item["category"], item["pick_policy"]))
            audit(c, user["id"], "products.import", "import", "csv",
                  after={"count": len(result["items"])})
            return {"created": len(result["items"])}
    except UniqueViolation:
        error("DUPLICATE", "SKU или штрихкод уже существует", 409)


@router.get("/movements", tags=["Stocks"])
def movements(sku: str = "", warehouseId: str | None = None,
              lotId: str | None = None, documentId: str | None = None,
              page: int = 1, limit: int = 50, user=Depends(current_user)):
    """Search posted movements by SKU, warehouse, lot and source document."""
    if warehouseId:
        warehouse_access(user, warehouseId)
    page, limit = max(1, page), max(1, min(limit, 100))
    with pool.connection() as c:
        rows = all_rows(c, """
          SELECT m.id,m.created_at,m.qty,m.doc_type,m.doc_id,
                 m.actor_id,p.sku,p.name,w.code AS warehouse,
                 b.code AS bin,lot.code AS lot,m.warehouse_id,
                 count(*) OVER()::int AS total
          FROM stock_movements m
          JOIN products p ON p.id=m.product_id
          JOIN warehouses w ON w.id=m.warehouse_id
          JOIN bins b ON b.id=m.bin_id
          JOIN lots lot ON lot.id=m.lot_id
          WHERE (%s='' OR p.sku ILIKE %s)
            AND (%s::uuid IS NULL OR m.warehouse_id=%s::uuid)
            AND (%s::uuid IS NULL OR m.lot_id=%s::uuid)
            AND (%s::uuid IS NULL OR m.doc_id=%s::uuid)
            AND (%s OR m.warehouse_id=ANY(%s::uuid[]))
          ORDER BY m.id DESC LIMIT %s OFFSET %s
        """, (sku, f"%{sku}%", warehouseId, warehouseId,
              lotId, lotId, documentId, documentId, user["role"] in ("admin", "director"),
              user["warehouses"], limit, (page - 1) * limit))
        return {"items": clean(rows), "total": rows[0]["total"] if rows else 0,
                "page": page, "limit": limit}


def csv_response(rows, fields, filename):
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(fields)
    for row in rows:
        values = []
        for key in fields:
            value = row.get(key, "")
            if isinstance(value, str) and (value[:1] in {"\t", "\r", "\n"} or value.lstrip()[:1] in {"=", "+", "-", "@", "＝", "＋", "－", "＠"}):
                value = "'" + value
            values.append(value)
        writer.writerow(values)
    return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"',
                             "Cache-Control": "no-store"})


@router.get("/export/products.csv", tags=["CSV"])
def export_products(user=Depends(current_user)):
    with pool.connection() as c:
        rows = all_rows(c, """
          SELECT sku,name,unit,barcode,category,pick_policy,active
          FROM products ORDER BY sku LIMIT 50000
        """)
    return csv_response(rows,
                        ["sku", "name", "unit", "barcode", "category", "pick_policy", "active"],
                        "stockpilot-products.csv")


@router.get("/export/stocks.csv", tags=["CSV"])
def export_stocks(warehouseId: str | None = None, user=Depends(current_user)):
    if warehouseId:
        warehouse_access(user, warehouseId)
    with pool.connection() as c:
        rows = all_rows(c, """
          WITH physical AS (
            SELECT product_id,warehouse_id,sum(qty)::int AS physical
            FROM stock_movements GROUP BY product_id,warehouse_id
          ), held AS (
            SELECT product_id,warehouse_id,sum(qty-shipped_qty)::int AS reserved
            FROM reservations WHERE status='active'
            GROUP BY product_id,warehouse_id
          ), blocked AS (
            SELECT product_id,warehouse_id,sum(qty)::int AS blocked
            FROM stock_blocks WHERE active GROUP BY product_id,warehouse_id
          )
          SELECT p.sku,w.code AS warehouse,
                 COALESCE(m.physical,0)::int AS physical,
                 COALESCE(r.reserved,0)::int AS reserved,
                 COALESCE(b.blocked,0)::int AS blocked,
                 (COALESCE(m.physical,0)-COALESCE(r.reserved,0)
                  -COALESCE(b.blocked,0))::int AS available
          FROM stock_guards g
          JOIN products p ON p.id=g.product_id
          JOIN warehouses w ON w.id=g.warehouse_id
          LEFT JOIN physical m ON m.product_id=g.product_id AND m.warehouse_id=g.warehouse_id
          LEFT JOIN held r ON r.product_id=g.product_id AND r.warehouse_id=g.warehouse_id
          LEFT JOIN blocked b ON b.product_id=g.product_id AND b.warehouse_id=g.warehouse_id
          WHERE (%s::uuid IS NULL OR g.warehouse_id=%s::uuid)
            AND (%s OR g.warehouse_id=ANY(%s::uuid[]))
          ORDER BY p.sku,w.code LIMIT 50000
        """, (warehouseId, warehouseId, user["role"] in ("admin", "director"), user["warehouses"]))
    return csv_response(rows, ["sku","warehouse","physical","reserved","blocked","available"],
                        "stockpilot-stocks.csv")


@router.get("/stocks/anomalies", tags=["Stocks"])
def stock_anomalies(warehouseId: str | None = None, limit: int = 100,
                    user=Depends(require("admin", "supervisor", "director"))):
    """Report negative inventory and overallocated positions (no auto-correction)."""
    if warehouseId:
        warehouse_access(user, warehouseId)
    limit = max(1, min(limit, 200))
    with pool.connection() as c:
        rows = all_rows(c, """
          WITH quantities AS (
            SELECT product_id,warehouse_id,bin_id,lot_id,
                   SUM(qty)::bigint AS physical, 0::bigint AS reserved,0::bigint AS blocked
            FROM stock_movements GROUP BY product_id,warehouse_id,bin_id,lot_id
            UNION ALL
            SELECT product_id,warehouse_id,bin_id,lot_id,0::bigint,
                   SUM(qty-shipped_qty)::bigint,0::bigint
            FROM reservations WHERE status='active'
            GROUP BY product_id,warehouse_id,bin_id,lot_id
            UNION ALL
            SELECT product_id,warehouse_id,bin_id,lot_id,0::bigint,0::bigint,
                   SUM(qty)::bigint FROM stock_blocks WHERE active
            GROUP BY product_id,warehouse_id,bin_id,lot_id
          ),
          totals AS (
            SELECT product_id,warehouse_id,bin_id,lot_id,
                   SUM(physical)::bigint AS physical,
                   SUM(reserved)::bigint AS reserved,
                   SUM(blocked)::bigint AS blocked
            FROM quantities
            WHERE (%s::uuid IS NULL OR warehouse_id=%s::uuid)
              AND (%s OR warehouse_id=ANY(%s::uuid[]))
            GROUP BY product_id,warehouse_id,bin_id,lot_id
          )
          SELECT p.sku,w.code AS warehouse,b.code AS bin,l.code AS lot,
                 t.physical,t.reserved,t.blocked,
                 (t.physical-t.reserved-t.blocked) AS available,
                 CASE WHEN t.physical < 0 THEN 'NEGATIVE_PHYSICAL'
                      ELSE 'OVERALLOCATED' END AS issue,
                 COUNT(*) OVER()::int AS total
          FROM totals t JOIN products p ON p.id=t.product_id
          JOIN warehouses w ON w.id=t.warehouse_id
          JOIN bins b ON b.id=t.bin_id JOIN lots l ON l.id=t.lot_id
          WHERE t.physical < 0 OR t.physical < t.reserved+t.blocked
          ORDER BY p.sku,w.code,b.code,l.code LIMIT %s
        """, (warehouseId, warehouseId, user["role"] in ("admin", "director"),
              user["warehouses"], limit))
        return {"total": rows[0]["total"] if rows else 0, "items": clean(rows)}
