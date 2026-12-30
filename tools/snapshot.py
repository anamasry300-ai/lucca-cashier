#!/usr/bin/env python3
"""Read the live D1 record and write a timestamped snapshot + a summary.

Usage: CF_TOKEN_FILE=... python3 tools/snapshot.py out_dir
Writes out_dir/d1_snapshot_<ts>.json and out_dir/d1_summary_<ts>.json
"""
import json, os, sys, urllib.request, hashlib
from collections import Counter, defaultdict
from datetime import datetime, timezone

ACC = "2e537e147aedd350be7f98344c3ef240"
DB = "45335423-77ef-478e-92d6-eac64a9e62a4"
REST = "r-4c4af6dcda5fb0ed"   # TYQD-DHFF (live)
OLD = "r-adbb07e0f1180fb6"    # GHS9-EBKU (duplicate record, not migrated)


def tok():
    p = os.environ.get("CF_TOKEN_FILE")
    if p:
        return open(p).read().strip()
    return os.environ["CF_TOKEN"].strip()


def q(sql, params=None):
    body = {"sql": sql}
    if params:
        body["params"] = params
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACC}/d1/database/{DB}/query",
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + tok(), "content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=90) as f:
        j = json.load(f)
    if not j.get("success"):
        raise SystemExit(str(j)[:500])
    return j["result"][0]["results"]


def main(outdir):
    os.makedirs(outdir, exist_ok=True)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    rows, last = [], 0
    while True:
        b = q("SELECT seq,entity,entity_id,payload,device_id,updated_at,op FROM changes WHERE restaurant_id=? AND seq>? ORDER BY seq LIMIT 300", [REST, last])
        if not b:
            break
        rows += b
        last = b[-1]["seq"]
        if len(b) < 300:
            break
    snap = {
        "taken_at": ts,
        "source": "cloudflare-d1 lucca-sync",
        "restaurant": q("SELECT * FROM restaurants WHERE id=?", [REST])[0],
        "devices": q("SELECT * FROM devices WHERE restaurant_id=?", [REST]),
        "users": q("SELECT * FROM users WHERE restaurant_id=?", [REST]),
        "changes": rows,
    }
    json.dump(snap, open(f"{outdir}/d1_snapshot_{ts}.json", "w"), ensure_ascii=False)

    latest = {}
    for r in rows:
        latest[(r["entity"], r["entity_id"])] = r
    per_entity = Counter(k[0] for k in latest)
    pay = [json.loads(r["payload"]) for r in latest.values() if r["entity"] == "payments"]
    orders = [json.loads(r["payload"]) for r in latest.values() if r["entity"] == "orders"]
    by_day = defaultdict(lambda: {"orders": 0, "payments": 0.0, "order_total": 0.0})
    for o in orders:
        d = by_day[str(o.get("day") or "")[:10]]
        d["orders"] += 1
        d["order_total"] = round(d["order_total"] + float(o.get("total") or 0), 2)
    for p in pay:
        d = by_day[str(p.get("day") or "")[:10]]
        d["payments"] = round(d["payments"] + float(p.get("amount") or 0), 2)
    summary = {
        "taken_at": ts,
        "rows_total": len(rows),
        "max_seq": rows[-1]["seq"] if rows else 0,
        "latest_rows_per_entity": dict(per_entity),
        "payments_count": len(pay),
        "payments_sum": round(sum(float(p.get("amount") or 0) for p in pay), 2),
        "orders_count": len(orders),
        "orders_total_sum": round(sum(float(o.get("total") or 0) for o in orders), 2),
        "orders_by_status": dict(Counter(o.get("status") for o in orders)),
        "per_day": dict(sorted(by_day.items())),
        "fingerprint": hashlib.sha256(
            json.dumps([[r["entity"], r["entity_id"], json.dumps(json.loads(r["payload"]), sort_keys=True)] for r in sorted(latest.values(), key=lambda x: x["seq"])], ensure_ascii=False).encode()
        ).hexdigest(),
    }
    json.dump(summary, open(f"{outdir}/d1_summary_{ts}.json", "w"), ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return ts


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "snapshots")
