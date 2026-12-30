#!/usr/bin/env python3
"""Compare a D1 snapshot with what is actually in Supabase. Prints PASS/FAIL per check.

Usage: SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 tools/verify.py snapshots/d1_snapshot_<ts>.json
"""
import json, os, sys, urllib.request, hashlib
from collections import Counter, defaultdict

URL = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_KEY"]


def rest(path):
    req = urllib.request.Request(URL + "/rest/v1" + path, headers={"apikey": KEY, "Authorization": "Bearer " + KEY})
    with urllib.request.urlopen(req, timeout=120) as f:
        return json.loads(f.read().decode() or "null")


def summarize(rows):
    latest = {}
    for r in rows:
        latest[(r["entity"], r["entity_id"])] = r
    pay = [r["payload"] for r in latest.values() if r["entity"] == "payments"]
    orders = [r["payload"] for r in latest.values() if r["entity"] == "orders"]
    by_day = defaultdict(lambda: {"orders": 0, "payments": 0.0, "order_total": 0.0})
    for o in orders:
        d = by_day[str(o.get("day") or "")[:10]]
        d["orders"] += 1
        d["order_total"] = round(d["order_total"] + float(o.get("total") or 0), 2)
    for p in pay:
        d = by_day[str(p.get("day") or "")[:10]]
        d["payments"] = round(d["payments"] + float(p.get("amount") or 0), 2)
    fp = hashlib.sha256(
        json.dumps([[r["entity"], r["entity_id"], json.dumps(r["payload"], sort_keys=True)] for r in sorted(latest.values(), key=lambda x: x["seq"])], ensure_ascii=False).encode()
    ).hexdigest()
    return {
        "rows_total": len(rows),
        "latest_rows_per_entity": dict(Counter(k[0] for k in latest)),
        "payments_count": len(pay),
        "payments_sum": round(sum(float(p.get("amount") or 0) for p in pay), 2),
        "orders_count": len(orders),
        "orders_total_sum": round(sum(float(o.get("total") or 0) for o in orders), 2),
        "orders_by_status": dict(Counter(o.get("status") for o in orders)),
        "per_day": dict(sorted(by_day.items())),
        "fingerprint": fp,
    }


def main(path):
    snap = json.load(open(path))
    rid = snap["restaurant"]["id"]
    want_rows = snap["changes"]
    got_rows, last = [], 0
    while True:
        b = rest(f"/changes?restaurant_id=eq.{rid}&seq=gt.{last}&select=seq,entity,entity_id,payload,device_id,updated_at,op&order=seq.asc&limit=500")
        if not b:
            break
        got_rows += b
        last = b[-1]["seq"]
        if len(b) < 500:
            break
    want = summarize([{**r, "payload": json.loads(r["payload"]) if isinstance(r["payload"], str) else r["payload"]} for r in want_rows])
    got = summarize(got_rows)
    checks = []
    for k in ("rows_total", "payments_count", "payments_sum", "orders_count", "orders_total_sum", "fingerprint"):
        checks.append((k, want[k], got[k], want[k] == got[k]))
    checks.append(("orders_by_status", want["orders_by_status"], got["orders_by_status"], want["orders_by_status"] == got["orders_by_status"]))
    checks.append(("latest_rows_per_entity", want["latest_rows_per_entity"], got["latest_rows_per_entity"], want["latest_rows_per_entity"] == got["latest_rows_per_entity"]))
    ok = all(c[3] for c in checks)
    for name, w, g, good in checks:
        print(("PASS " if good else "FAIL ") + name + ": " + json.dumps(w, ensure_ascii=False) + ("" if good else "  !=  " + json.dumps(g, ensure_ascii=False)))
    day_diff = {d: (want["per_day"].get(d), got["per_day"].get(d)) for d in set(want["per_day"]) | set(got["per_day"]) if want["per_day"].get(d) != got["per_day"].get(d)}
    print(("PASS " if not day_diff else "FAIL ") + "per_day" + ("" if not day_diff else ": " + json.dumps(day_diff, ensure_ascii=False)))
    print("RESULT " + ("PASS" if ok and not day_diff else "FAIL"))
    return 0 if ok and not day_diff else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
