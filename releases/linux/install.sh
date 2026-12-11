#!/usr/bin/env bash
# 小满 Linux 一键安装（从 GitHub 仓库 updates/ 热更新源拉取）
# 用法：curl -fsSL <本文件 raw 地址> | sudo bash
#      或：sudo bash install.sh [-u 更新源URL] [-d 数据目录]
# 可覆盖的环境变量：XM_REPO_RAW、XIAOMAN_UPDATE_URL、XIAOMAN_DATA_ROOT、
#   ZEROCLAW_PORT、AUTH_GATEWAY_PORT、MAGPIE_PORT、XIAOMAN_AUTOSTART
set -euo pipefail

REPO_RAW="${XM_REPO_RAW:-https://raw.githubusercontent.com/xiaomancv/xiaoman/main}"
GITHUB_BASE="https://github.com/xiaomancv/xiaoman/releases/download"
SRC="${XIAOMAN_UPDATE_URL:-${REPO_RAW}/updates/}"
DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"

while getopts "u:d:" opt; do
  case "$opt" in
    u) SRC="$OPTARG" ;;
    d) DATA_ROOT="$OPTARG" ;;
    *) echo "用法: install.sh [-u 更新源URL] [-d 数据目录]" >&2; exit 2 ;;
  esac
done
SRC="${SRC%/}"

[ "$(id -u)" -eq 0 ] || { echo "请用 root 运行" >&2; exit 1; }
for c in curl tar sha256sum python3; do command -v "$c" >/dev/null 2>&1 || { echo "缺少 $c，请先安装" >&2; exit 1; }; done

WORK="$(mktemp -d /tmp/xiaoman-net-install.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
echo "==> 更新源：$SRC"
echo "==> 数据目录：$DATA_ROOT"

# 镜像前缀：官方地址下载失败时依次尝试（可用 XIAOMAN_MIRRORS 覆盖）
MIRRORS="${XIAOMAN_MIRRORS:-https://ghfast.top/ https://gh-proxy.com/}"
fetch_one() { curl -fsSL --retry 2 --connect-timeout 15 --max-time 1800 -o "$2" "$1"; }
fetch() {
  local u
  for u in "$1" ${MIRRORS}; do
    if fetch_one "$u" "$2"; then return 0; fi
    rm -f "$2"
  done
  echo "下载失败：$1" >&2; exit 1
}
fetch_mirrorable() {
  local path="$1" dst="$2" u
  if fetch_one "$SRC/$path" "$dst"; then return 0; fi
  rm -f "$dst"
  case "$path" in
    bin/*)
      for u in ${MIRRORS}; do
        fetch_one "$u$GITHUB_BASE/$(basename "$path")" "$dst" && return 0
        rm -f "$dst"
      done ;;
  esac
  echo "下载失败：$path" >&2; exit 1
}
echo "==> 拉取 VERSION 与 manifest.json"
fetch "$SRC/VERSION" "$WORK/VERSION"
fetch "$SRC/manifest.json" "$WORK/manifest.json"

python3 - "$WORK/manifest.json" > "$WORK/files.txt" <<'PY'
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
for f in d["files"]:
    print(f["path"], f["sha256"], f["size"])
PY
[ -s "$WORK/files.txt" ] || { echo "manifest 文件列表为空" >&2; exit 1; }
N="$(wc -l < "$WORK/files.txt")"
echo "==> 版本 $(cat "$WORK/VERSION")，共 $N 个文件，开始下载并校验（含大文件，慢速网络请耐心）"

mkdir -p "$WORK/pkg"
i=0
while read -r rel sha size; do
  i=$((i+1))
  mkdir -p "$WORK/pkg/$(dirname "$rel")"
  attempt=0
  while :; do
    attempt=$((attempt+1))
    if fetch_mirrorable "$rel" "$WORK/pkg/$rel"; then
      act="$(sha256sum "$WORK/pkg/$rel" | cut -d' ' -f1)"
      if [ "$act" = "$sha" ]; then printf '  [%d/%d] %s ok\n' "$i" "$N" "$rel"; break; fi
      echo "  校验不符 $rel（期望 ${sha:0:12} 实际 ${act:0:12}），重下" >&2
    fi
    if [ "$attempt" -ge 3 ]; then echo "下载或校验失败：$rel" >&2; exit 1; fi
    sleep 2
  done
done < "$WORK/files.txt"

echo "==> 执行安装"
XIAOMAN_UPDATE_URL="$SRC/" XIAOMAN_DATA_ROOT="$DATA_ROOT" \
  bash "$WORK/pkg/scripts/install.sh"
