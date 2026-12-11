#!/usr/bin/env bash
# 发布端：为一个版本目录生成热更新 manifest.json
# 用法：bash make-manifest.sh <版本目录>
# 版本目录里放：VERSION、bin/、gateway/、web/、config.toml.example
# 生成的 manifest.json 写在版本目录里，和客户机 update.conf 指向的 URL 配套。
set -euo pipefail
VER_DIR="${1:?用法：bash make-manifest.sh <版本目录>}"
[ -d "$VER_DIR" ] || { echo "目录不存在：$VER_DIR" >&2; exit 1; }
[ -f "$VER_DIR/VERSION" ] || { echo "缺少 VERSION 文件" >&2; exit 1; }
command -v sha256sum >/dev/null || { echo "需要 sha256sum" >&2; exit 1; }
VERSION="$(tr -d '\r\n' < "$VER_DIR/VERSION")"

cd "$VER_DIR"
{
  printf '{\n'
  printf '  "version": "%s",\n' "$VERSION"
  printf '  "generated": "%s",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '  "files": [\n'
  first=1
  # 只列程序文件，不列配置/数据（客户配置不能覆盖）
  while IFS= read -r f; do
    rel="${f#./}"
    case "$rel" in
      VERSION|bin/*|gateway/*|web/*|scripts/*|config.toml.example) ;;
      *) continue ;;
    esac
    [ -f "$rel" ] || continue
    sum="$(sha256sum "$rel" | cut -d' ' -f1)"
    size="$(wc -c < "$rel" | tr -d ' ')"
    [ "$first" -eq 1 ] || printf ',\n'
    printf '    {"path":"%s","sha256":"%s","size":%s}' "$rel" "$sum" "$size"
    first=0
  done < <(find . -type f | sort)
  printf '\n  ]\n}\n'
} > manifest.json
echo "生成 $VER_DIR/manifest.json  version=$VERSION  文件数=$(grep -c '"path"' manifest.json)"
