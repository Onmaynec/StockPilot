"""Read-only workspace projections. Search and recents always recheck server RBAC."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from .auth import current_user
from .catalog import dashboard
from .common import clean
from .db import all_rows, error, one, pool

router = APIRouter(prefix="/workspace", tags=["Рабочее пространство"])

# Static query fragments only; document IDs, search terms and grants are parameters.
DOCS = {
    "orders": {
        "roles": {"admin", "manager", "picker", "supervisor"},
        "prefix": "OR",
        "from": "orders d",
        "label": "d.customer",
        "extra": "d.created_at AS created_at, d.version AS version",
        "scope": """(%(admin)s OR (
          EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id=d.id)
          AND NOT EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id=d.id
                          AND NOT l.warehouse_id=ANY(%(warehouses)s::uuid[]))))""",
    },
    "receipts": {
        "roles": {"admin", "manager", "picker", "supervisor"},
        "prefix": "RC",
        "from": "receipts d LEFT JOIN suppliers s ON s.id=d.supplier_id",
        "label": "coalesce(s.name,'Приёмка')",
        "extra": "d.created_at AS created_at, d.posted_at AS posted_at",
        "scope": """(%(admin)s OR (
          EXISTS (SELECT 1 FROM receipt_lines l WHERE l.receipt_id=d.id)
          AND NOT EXISTS (SELECT 1 FROM receipt_lines l JOIN bins b ON b.id=l.bin_id
                          WHERE l.receipt_id=d.id AND NOT b.warehouse_id=ANY(%(warehouses)s::uuid[]))))""",
    },
    "shipments": {
        "roles": {"admin", "manager", "picker", "supervisor"},
        "prefix": "SH",
        "from": "shipments d JOIN orders o ON o.id=d.order_id JOIN warehouses w ON w.id=d.warehouse_id",
        "label": "o.customer",
        "extra": "w.name AS warehouse, d.posted_at AS posted_at",
        "scope": "(%(admin)s OR d.warehouse_id=ANY(%(warehouses)s::uuid[]))",
    },
    "transfers": {
        "roles": {"admin", "picker", "supervisor"},
        "prefix": "TR",
        "from": "transfers d JOIN products p ON p.id=d.product_id JOIN bins a ON a.id=d.from_bin_id JOIN bins b ON b.id=d.to_bin_id",
        "label": "p.sku || ' · ' || p.name",
        "extra": "a.code AS source, b.code AS target, d.qty AS qty, d.posted_at AS posted_at",
        "scope": "(%(admin)s OR (a.warehouse_id=ANY(%(warehouses)s::uuid[]) AND b.warehouse_id=ANY(%(warehouses)s::uuid[])))",
    },
    "inventory": {
        "roles": {"admin", "picker", "supervisor", "director"},
        "prefix": "IC",
        "from": "inventory_counts d JOIN zones z ON z.id=d.zone_id JOIN warehouses w ON w.id=d.warehouse_id",
        "label": "z.code || ' · ' || z.name",
        "extra": "w.name AS warehouse, d.created_at AS created_at, d.approved_at AS approved_at",
        "scope": "(%(unlimited)s OR d.warehouse_id=ANY(%(warehouses)s::uuid[]))",
    },
    "picks": {
        "roles": {"admin", "manager", "picker", "supervisor"},
        "prefix": "PK",
        "from": "pick_tasks d JOIN reservations r ON r.id=d.reservation_id JOIN products p ON p.id=r.product_id JOIN bins b ON b.id=r.bin_id",
        "label": "p.sku || ' · ' || p.name",
        "extra": "b.code AS bin, d.expected_qty AS expected_qty, d.actual_qty AS actual_qty, r.expires_at AS expires_at",
        "scope": "(%(admin)s OR d.warehouse_id=ANY(%(warehouses)s::uuid[]))",
    },
}
DocKind = Literal[
    "orders", "receipts", "shipments", "transfers", "inventory", "picks", "products"
]


def escaped_like(term):
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def scope(user):
    return {
        "admin": user["role"] == "admin",
        "unlimited": user["role"] in {"admin", "director"},
        "warehouses": user["warehouses"],
    }


def doc_rows(c, kind, user, term=None, row_id=None):
    item = DOCS[kind]
    if user["role"] not in item["roles"]:
        return []
    params = scope(user)
    if row_id is not None:
        params["id"] = row_id
        condition = "d.id=%(id)s"
    else:
        # ID prefixes match the compact document numbers shown in the UI.
        normalized = term
        if term.upper().startswith(item["prefix"] + "-"):
            normalized = term[len(item["prefix"]) + 1 :]
        params["prefix"] = escaped_like(normalized) + "%"
        params["term"] = "%" + escaped_like(term) + "%"
        condition = f"(d.id::text ILIKE %(prefix)s OR ({item['label']}) ILIKE %(term)s)"
    return all_rows(
        c,
        f"""
      SELECT '{kind}' AS kind, d.id, '{item["prefix"]}-' || left(d.id::text,8) AS code,
             {item["label"]} AS label, d.status, {item["extra"]}
      FROM {item["from"]}
      WHERE {item["scope"]} AND {condition}
      ORDER BY d.id DESC LIMIT 5
    """,
        params,
    )


def product_rows(c, term=None, row_id=None):
    params = {"id": row_id}
    if row_id is None:
        params.update({"term": "%" + escaped_like(term) + "%", "exact": term})
        condition = """(p.sku ILIKE %(term)s OR p.name ILIKE %(term)s
            OR p.barcode=%(exact)s OR p.id IN (
               SELECT product_id FROM product_aliases WHERE active AND barcode=%(exact)s))"""
    else:
        condition = "p.id=%(id)s"
    return all_rows(
        c,
        f"""
      SELECT 'products' AS kind,p.id,p.sku AS code,p.name AS label,
          CASE WHEN p.active THEN 'active' ELSE 'archived' END AS status,
          p.unit,p.barcode,coalesce((SELECT name FROM master_entries WHERE id=p.category_id),p.category) AS category,
          p.pick_policy,p.min_stock,p.max_stock
      FROM products p WHERE {condition} ORDER BY p.sku LIMIT 8
    """,
        params,
    )


@router.get("/search")
def search(q: str = Query(min_length=2, max_length=120), user=Depends(current_user)):
    term = q.strip()
    if len(term) < 2:
        return {"items": []}
    with pool.connection() as c:
        rows = product_rows(c, term=term)
        for kind in DOCS:
            rows.extend(doc_rows(c, kind, user, term=term))
    return {"items": clean(rows)}


@router.get("/documents/{kind}/{row_id}")
def document(kind: DocKind, row_id: UUID, user=Depends(current_user)):
    with pool.connection() as c:
        rows = (
            product_rows(c, row_id=row_id)
            if kind == "products"
            else doc_rows(c, kind, user, row_id=row_id)
        )
        if not rows:
            error("NOT_FOUND", "Документ не найден или недоступен", 404)
        return clean(rows[0])


@router.get("/overview")
def overview(user=Depends(current_user)):
    if user["role"] != "picker":
        return dashboard(user=user)
    # The picker has no access to warehouse-wide analytics. Only assigned active work.
    with pool.connection() as c:
        row = one(
            c,
            """
          SELECT count(DISTINCT t.order_id) FILTER (WHERE t.status IN ('pending','shortage_pending'))::int AS orders,
                 count(*) FILTER (WHERE t.status IN ('pending','shortage_pending'))::int AS picks,
                 count(*) FILTER (WHERE r.status='active' AND r.expires_at<now())::int AS overdue,
                 count(*) FILTER (WHERE t.actual_qty<t.expected_qty)::int AS shortages,
                 coalesce(avg(extract(epoch FROM (t.completed_at-r.created_at))/60)
                          FILTER (WHERE t.completed_at IS NOT NULL),0)::float AS minutes
          FROM pick_tasks t JOIN reservations r ON r.id=t.reservation_id
          WHERE t.assigned_to=%s AND t.warehouse_id=ANY(%s::uuid[])
        """,
            (user["id"], user["warehouses"]),
        )
        return {
            "openOrders": row["orders"],
            "pendingPicks": row["picks"],
            "overdueReservations": row["overdue"],
            "shortages": row["shortages"],
            "averagePickMinutes": row["minutes"],
        }
