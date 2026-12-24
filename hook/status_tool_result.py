# -*- coding: utf-8 -*-
"""输出最近一条 cowork tool-result 的安全摘要（供 status-hook.ps1 调用）。"""
import json
import os
import sys


def parse_payload(rec):
    parsed = rec.get("parsed")
    if isinstance(parsed, dict):
        return parsed
    result = rec.get("result")
    if isinstance(result, dict):
        message = result.get("message")
        if isinstance(message, str):
            try:
                value = json.loads(message)
                return value if isinstance(value, dict) else {}
            except Exception:
                return {}
    return {}


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else ""
    if not path or not os.path.isfile(path):
        print(json.dumps({"found": False, "reason": "missing"}))
        return
    last = None
    last_meaningful = None
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if '"dir":"tool-result"' not in line:
                continue
            try:
                rec = json.loads(line)
            except Exception:
                continue
            if rec.get("dir") == "tool-result":
                last = rec
                parsed = parse_payload(rec)
                if any(key in parsed for key in ("orderOk", "newOnly", "protFinal", "finalize", "len0", "len2")):
                    last_meaningful = rec
    if last_meaningful is not None:
        last = last_meaningful
    if last is None:
        print(json.dumps({"found": False, "reason": "none"}))
        return
    parsed = parse_payload(last)
    tail = str(parsed.get("tail") or "").replace("\r", " ").replace("\n", " ")[:80]
    print(json.dumps({
        "found": True,
        "at": last.get("at"),
        "sessionId": last.get("sessionId"),
        "toolName": last.get("toolName"),
        "ok": parsed.get("ok"),
        "len0": parsed.get("len0"),
        "len1": parsed.get("len1"),
        "len2": parsed.get("len2"),
        "orderOk": parsed.get("orderOk"),
        "newOnly": parsed.get("newOnly"),
        "protFinal": parsed.get("protFinal"),
        "method": parsed.get("method"),
        "tail": tail,
    }, ensure_ascii=True))


if __name__ == "__main__":
    main()
