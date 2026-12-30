#!/usr/bin/env python3
"""Copy a D1 snapshot into Supabase, keeping ids, secrets and seq numbers.

Usage: SUPABASE_URL=... SUPABASE_SERVICE_KEY=... python3 tools/migrate.py snapshots/d1_snapshot_<ts>.json
Nothing is printed except counts. Re-running with --replace wipes the restaurant first.
"""
import json, os, sys, urllib.request

URL = os.environ["SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_KEY"]


def rest(path, method="GET", body=None, prefer=None):
    h = {"apikey": KEY, "Authorization": "Bearer " + KEY, "content-type": "application/json"}
    if prefer:
        h["Prefer"] = prefer
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(URL + "/rest/v1" + path, data=data, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=120) as f:
        t = f.read().decode()
    return json.loads(t) if t else None


def rpc(name, body):
    return rest("/rpc/" + name, "POST", body)


def main(path, replace=False):
    snap = json.load(open(path))
    r = snap["restaurant"]
    rid = r["id"]
    if replace:
        rpc("wipe_restaurant", {"p_restaurant_id": rid})
    rest("/restaurants", "POST", [r], "resolution=merge-duplicates")
    if snap["users"]:
        rest("/users", "POST", snap["users"], "resolution=merge-duplicates")
    if snap["devices"]:
        rest("/devices", "POST", snap["devices"], "resolution=merge-duplicates")
    rows = snap["changes"]
    for i in range(0, len(rows), 200):
        batch = [{
            "seq": x["seq"], "restaurant_id": x["restaurant_id"] if "restaurant_id" in x else rid,
            "entity": x["entity"], "entity_id": x["entity_id"],
            "payload": json.loads(x["payload"]) if isinstance(x["payload"], str) else x["payload"],
            "device_id": x["device_id"], "updated_at": x["updated_at"], "op": x["op"],
        } for x in rows[i:i + 200]]
        rest("/changes", "POST", batch, "return=minimal")
    out = rpc("reset_changes_seq", {})
    print(json.dumps({"restaurant": rid, "changes": len(rows), "seq": out.get("seq")}, ensure_ascii=False))


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    main(args[0], "--replace" in sys.argv)
