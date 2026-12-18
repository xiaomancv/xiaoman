#!/usr/bin/env python3
"""从 manifest.json 生成「路径\tsha256\turl」清单，供 Dockerfile 逐个下载校验。

容器架构通过 XM_ARCH 传入（x86 / arm64）。manifest 里 bin 条目带 alts[],
按架构取对应的 sha256 与 url。

用法：XM_ARCH=x86 python3 manifest-list.py <manifest.json>
输出到 stdout，每行一条：<path>\t<sha256>\t<url>
"""
import json
import os
import sys

arch = os.environ.get("XM_ARCH", "x86")
manifest_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/u/manifest.json"

with open(manifest_path, "r", encoding="utf-8") as fh:
    data = json.load(fh)

for entry in data.get("files", []):
    sha = entry["sha256"]
    url = entry.get("url", "")
    for alt in entry.get("alts") or []:
        if isinstance(alt, dict) and alt.get("arch") == arch:
            sha = alt.get("sha256", sha)
            url = alt.get("url", url)
            break
    print("{}\t{}\t{}".format(entry["path"], sha, url))
