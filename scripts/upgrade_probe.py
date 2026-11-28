"""Exercise a pre-upgrade order, then read that same order and session after upgrade."""
import json
import os
import sys
import urllib.request
import uuid
from pathlib import Path

BASE = "http://127.0.0.1:8080/api/v1"
STATE = Path(".upgrade-probe.json")


def request(path, token=None, data=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if data is not None:
        headers["Idempotency-Key"] = str(uuid.uuid4())
    req = urllib.request.Request(BASE + path, headers=headers,
                                 data=json.dumps(data).encode() if data is not None else None)
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


if sys.argv[1] == "create":
    token = request("/auth/login", data={"email": "manager@stockpilot.local", "password": "DemoStock2026!"})["accessToken"]
    product = request("/products?q=SKU-00001", token)["items"][0]
    admin = request("/auth/login", data={"email": "admin@stockpilot.local", "password": "DemoStock2026!"})["accessToken"]
    master = request("/master/products/" + product["id"], admin)
    alias = "UPGRADE-" + uuid.uuid4().hex
    master = request("/master/products/" + product["id"], admin, {
        "sku": master["sku"], "name": master["name"], "unit": master["unit"],
        "barcode": master["barcode"], "revision": master["mdm_revision"],
        "aliases": [alias], "minStock": 2, "maxStock": 40,
        "packUnits": [{"unit": "коробка", "factor": 12}],
    })
    warehouse = next(x for x in request("/warehouses", token) if x["code"] == "W1")
    order = request("/orders", token, {"customer": "Upgrade test", "items": [
        {"productId": product["id"], "warehouseId": warehouse["id"], "qty": 1}]})
    request("/orders/" + order["id"] + "/reserve", token, {"ttlMinutes": 60})
    detail = request("/orders/" + order["id"], token)
    with os.fdopen(os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
        json.dump({"token": token, "id": order["id"], "order": detail, "admin": admin, "master": master, "alias": alias}, file)
else:
    state = json.loads(STATE.read_text())
    try:
        assert request("/orders/" + state["id"], state["token"]) == state["order"]
        assert request("/master/products/" + state["master"]["id"], state["admin"]) == state["master"]
        found = request("/workspace/search?q=" + state["alias"], state["token"])["items"]
        assert any(x["id"] == state["master"]["id"] for x in found)
    finally:
        STATE.unlink()
