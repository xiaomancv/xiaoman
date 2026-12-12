#!/usr/bin/env bash
# 发布端：为一个版本目录生成热更新 manifest.json
# 用法：bash make-manifest.sh <版本目录>
# 版本目录里放：VERSION、bin/、gateway/、web/、config.toml.example
# 生成的 manifest.json 写在版本目录里，和客户机 update.conf 指向的 URL 配套。
# 可选环境变量：
#   XIAOMAN_RELEASE_TAG   如 20261211.1，给 bin/ 下大文件生成 Releases 绝对 url
#   XIAOMAN_RELEASE_BASE  默认 https://github.com/xiaomancv/xiaoman/releases/download
#   XIAOMAN_MIRRORS       空格分隔的镜像前缀，写进 mirrors 字段供客户端回退
#   XIAOMAN_KERNEL_URL    bin/zeroclaw 不在版本目录时用的绝对地址，默认指向原生 QQ 内核
#   XIAOMAN_KERNEL_SHA256 对应 sha256（默认固定为已验证的原生 QQ 内核）
#   XIAOMAN_KERNEL_SIZE   对应字节数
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
    extra=""
    if [[ "$rel" == bin/* ]]; then
      asset="$(basename "$rel")"
      if [ -n "${XIAOMAN_RELEASE_TAG:-}" ]; then
        extra=",\"url\":\"${XIAOMAN_RELEASE_BASE:-https://github.com/xiaomancv/xiaoman/releases/download}/${XIAOMAN_RELEASE_TAG}/${asset}\""
      fi
      mirrors_json=""
      for m in ${XIAOMAN_MIRRORS:-}; do mirrors_json="${mirrors_json:+$mirrors_json,}\"${m%/}/\""; done
      [ -n "$mirrors_json" ] && extra="$extra,\"mirrors\":[${mirrors_json%,}]"
    fi
    printf '    {"path":"%s","sha256":"%s","size":%s%s}' "$rel" "$sum" "$size" "$extra"
    first=0
  done < <(find . -type f | sort)
  # bin/zeroclaw 是大二进制，通常不进版本目录；用固定原生内核条目补上，
  # 保证全新安装/热更新都拿到带原生 QQ 通道的内核（不再依赖旧 Release 的裸内核）。
  KERNEL_URL="${XIAOMAN_KERNEL_URL:-https://github.com/xiaomancv/xiaoman/releases/download/native-qq-kernel-20261212/zeroclaw-qq-native-musl}"
  KERNEL_SHA="${XIAOMAN_KERNEL_SHA256:-e7b428ae707f95134f9683fc151d41de5f44e7ea375cfec34041daaf8df1cb24}"
  KERNEL_SIZE="${XIAOMAN_KERNEL_SIZE:-52936944}"
  if [ ! -f bin/zeroclaw ] && [ -n "$KERNEL_URL" ]; then
    [ "$first" -eq 1 ] || printf ',\n'
    mirrors_json=""
    for m in ${XIAOMAN_MIRRORS:-}; do mirrors_json="${mirrors_json:+$mirrors_json,}\"${m%/}/\""; done
    extra=",\"url\":\"${KERNEL_URL}\""
    [ -n "$mirrors_json" ] && extra="$extra,\"mirrors\":[${mirrors_json%,}]"
    printf '    {"path":"bin/zeroclaw","sha256":"%s","size":%s%s}' "$KERNEL_SHA" "$KERNEL_SIZE" "$extra"
    first=0
  fi
  printf '\n  ]\n}\n'
} > manifest.json
echo "生成 $VER_DIR/manifest.json  version=$VERSION  文件数=$(grep -c '"path"' manifest.json)"
