# -*- coding: utf-8 -*-
"""stage42_probe_extract.py — 只读提取 WPS 前端 bundle 内嵌的 function_list 默认模板（零改动安装目录）。"""
import json
import os
import re
import sys

FILES = [
    r"D:\Users\WPS Office\12.1.0.30323\office6\addons\kwpsaigc\mui\default\distv2\common.js",
    r"D:\Users\WPS Office\12.1.0.30323\office6\addons\kpdfaigcbox\res\dist\entry.js",
    r"D:\Users\WPS Office\12.1.0.30323\office6\addons\kwebaipdfinsight\entry.js",
    r"D:\Users\WPS Office\12.1.0.30323\office6\addons\ketaitoolbox\toolbox-common.js",
    r"D:\Users\WPS Office\12.1.0.30323\office6\addons\ketaiformula\webview\entry.js",
]
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "gateway", ".cache", "stage42")
ANCHOR = "list_view_rule_configs"


def extract_single_quoted_json(text, idx):
    """从 idx 位置向前找最近的 JSON.parse(' 起点，向后找闭合 '）。返回解码后的 JSON 文本或 None。"""
    left = text.rfind("JSON.parse('", max(0, idx - 30000), idx)
    if left < 0:
        return None
    start = left + len("JSON.parse('")
    i = start
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "'":
            return text[start:i]
        i += 1
    return None


def unescape_js_single(s):
    # bundle 内 JSON.parse('...') 的字符串只对 \' 与 \\ 转义；其余保持原样
    return s.replace("\\'", "'").replace("\\\\", "\\")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    summary = []
    for f in FILES:
        if not os.path.isfile(f):
            summary.append({"file": f, "exists": False})
            continue
        with open(f, "r", encoding="utf-8", errors="replace") as fh:
            text = fh.read()
        positions = [m.start() for m in re.finditer(re.escape(ANCHOR), text)]
        entry = {"file": os.path.basename(f), "dir": os.path.basename(os.path.dirname(f)), "anchors": len(positions), "configs": []}
        seen_starts = set()
        for idx in positions[:4]:
            raw = extract_single_quoted_json(text, idx)
            if not raw:
                entry["configs"].append({"anchor_at": idx, "extracted": False})
                continue
            if raw[:80] in seen_starts:
                continue
            seen_starts.add(raw[:80])
            decoded = unescape_js_single(raw)
            try:
                obj = json.loads(decoded)
                keys = list(obj.keys()) if isinstance(obj, dict) else None
                conf_key = None
                if isinstance(obj, dict):
                    lst = obj.get("list") or []
                    if isinstance(lst, list):
                        for it in lst:
                            if isinstance(it, dict):
                                conf_key = it.get("key") or it.get("condition_key")
                                break
            except Exception as e:
                obj = None
                keys = None
                entry["configs"].append({"anchor_at": idx, "extracted": True, "json_len": len(decoded), "error": str(e)[:120]})
                continue
            out_name = "%s_%s_%d.json" % (os.path.basename(f).replace(".js", ""), (conf_key or "cfg"), idx)
            out_path = os.path.join(OUT_DIR, out_name)
            with open(out_path, "w", encoding="utf-8") as of:
                json.dump(obj, of, ensure_ascii=False, indent=2)
            entry["configs"].append({
                "anchor_at": idx,
                "extracted": True,
                "json_len": len(decoded),
                "top_keys": keys,
                "first_list_key": conf_key,
                "saved": out_path,
            })
        summary.append(entry)
    out_summary = os.path.join(OUT_DIR, "_summary.json")
    with open(out_summary, "w", encoding="utf-8") as sf:
        json.dump(summary, sf, ensure_ascii=False, indent=2)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
