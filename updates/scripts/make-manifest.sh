#!/usr/bin/env bash
# 发布端：为一个版本目录生成热更新 manifest.json
# 用法：bash make-manifest.sh <版本目录>
# 版本目录里放：VERSION、bin/、gateway/、web/、config.toml.example
# 生成的 manifest.json 写在版本目录里，和客户机 update.conf 指向的 URL 配套。
# 可选环境变量：
#   XIAOMAN_RELEASE_TAG   如 20261211.1，给 bin/ 下大文件生成 Releases 绝对 url
#   XIAOMAN_RELEASE_BASE  默认 https://github.com/xiaomancv/xiaoman/releases/download
#   XIAOMAN_MIRRORS       空格分隔的镜像前缀，写进 mirrors 字段供客户端回退
#   XIAOMAN_KERNEL_URL / SHA256 / SIZE           x86-64 内核（默认 vision 内核）
#   XIAOMAN_KERNEL_ARM64_URL / SHA256 / SIZE     arm64 内核
#   XIAOMAN_MAGPIE_URL / SHA256 / SIZE           x86-64 magpie
#   XIAOMAN_MAGPIE_ARM64_URL / SHA256 / SIZE     arm64 magpie
# bin 条目可带 alts[]，update.sh 按 uname -m 选择对应架构的 url/sha。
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
    mirrors_json=""
    for m in ${XIAOMAN_MIRRORS:-}; do mirrors_json="${mirrors_json:+$mirrors_json,}\"${m%/}/\""; done
    if [[ "$rel" == bin/* ]]; then
      asset="$(basename "$rel")"
      if [ -n "${XIAOMAN_RELEASE_TAG:-}" ]; then
        extra=",\"url\":\"${XIAOMAN_RELEASE_BASE:-https://github.com/xiaomancv/xiaoman/releases/download}/${XIAOMAN_RELEASE_TAG}/${asset}\""
      fi
      # mirrors 只加在 bin 条目上：小文件走更新源目录，不该绕镜像
      [ -n "$mirrors_json" ] && extra="$extra,\"mirrors\":[${mirrors_json%,}]"
      # 架构 alts：x86 条目为主，arm64 写进 alts，update.sh 按机器架构选用
      if [ "$rel" = "bin/zeroclaw" ]; then
        a_url="${XIAOMAN_KERNEL_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/arm64-kernel-15/zeroclaw-aarch64-musl}"
        a_sha="${XIAOMAN_KERNEL_ARM64_SHA256:-66e1b4aeac81a5bf8026b2192464d1917f04567ab909c078408075ba82713fcd}"
        a_size="${XIAOMAN_KERNEL_ARM64_SIZE:-86340312}"
        if [ -n "$a_url" ]; then
          extra="$extra,\"alts\":[{\"arch\":\"arm64\",\"sha256\":\"$a_sha\",\"size\":$a_size,\"url\":\"$a_url\"}]"
        fi
      elif [ "$rel" = "bin/magpie" ]; then
        a_url="${XIAOMAN_MAGPIE_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/magpie-20261218.20/magpie-linux-arm64}"
        a_sha="${XIAOMAN_MAGPIE_ARM64_SHA256:-dd8f6b6e0786f0daa267a5f27486483c903aa102efd00bc0134b6d70b3c5bde1}"
        a_size="${XIAOMAN_MAGPIE_ARM64_SIZE:-109453312}"
        if [ -n "$a_url" ]; then
          extra="$extra,\"alts\":[{\"arch\":\"arm64\",\"sha256\":\"$a_sha\",\"size\":$a_size,\"url\":\"$a_url\"}]"
        fi
      fi
    else
      # 非 bin 条目不加 mirrors：走更新源目录直连即可
      :
    fi
    printf '    {"path":"%s","sha256":"%s","size":%s%s}' "$rel" "$sum" "$size" "$extra"
    first=0
  done < <(find . -type f | sort)
  # bin/zeroclaw 是大二进制，通常不进版本目录；用固定条目补上（x86 主 + arm64 alts）
  KERNEL_URL="${XIAOMAN_KERNEL_URL:-https://github.com/xiaomancv/xiaoman/releases/download/native-stream-kernel-15/zeroclaw-native-stream-musl}"
  KERNEL_SHA="${XIAOMAN_KERNEL_SHA256:-e1817758bd3ad837cd1ce94947f0d7dea5d8c5b063c21f291d9494a9f3fc57c4}"
  KERNEL_SIZE="${XIAOMAN_KERNEL_SIZE:-123197136}"
  K_ARM_URL="${XIAOMAN_KERNEL_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/arm64-kernel-15/zeroclaw-aarch64-musl}"
  K_ARM_SHA="${XIAOMAN_KERNEL_ARM64_SHA256:-66e1b4aeac81a5bf8026b2192464d1917f04567ab909c078408075ba82713fcd}"
  K_ARM_SIZE="${XIAOMAN_KERNEL_ARM64_SIZE:-86340312}"
  if [ ! -f bin/zeroclaw ] && [ -n "$KERNEL_URL" ]; then
    [ "$first" -eq 1 ] || printf ',\n'
    mirrors_json=""
    for m in ${XIAOMAN_MIRRORS:-}; do mirrors_json="${mirrors_json:+$mirrors_json,}\"${m%/}/\""; done
    extra=",\"url\":\"${KERNEL_URL}\""
    [ -n "$mirrors_json" ] && extra="$extra,\"mirrors\":[${mirrors_json%,}]"
    [ -n "$K_ARM_URL" ] && extra="$extra,\"alts\":[{\"arch\":\"arm64\",\"sha256\":\"$K_ARM_SHA\",\"size\":$K_ARM_SIZE,\"url\":\"$K_ARM_URL\"}]"
    printf '    {"path":"bin/zeroclaw","sha256":"%s","size":%s%s}' "$KERNEL_SHA" "$KERNEL_SIZE" "$extra"
    first=0
  fi
  # bin/magpie：大二进制从 Release 下载
  MAGPIE_URL="${XIAOMAN_MAGPIE_URL:-https://github.com/xiaomancv/xiaoman/releases/download/magpie-20261218.20/magpie-linux-amd64}"
  MAGPIE_SHA="${XIAOMAN_MAGPIE_SHA256:-448c437902ddea45b6ee431f385d685b4a10bcc5cb135b87524878f26ad7ab6e}"
  MAGPIE_SIZE="${XIAOMAN_MAGPIE_SIZE:-118877272}"
  M_ARM_URL="${XIAOMAN_MAGPIE_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/magpie-20261218.20/magpie-linux-arm64}"
  M_ARM_SHA="${XIAOMAN_MAGPIE_ARM64_SHA256:-dd8f6b6e0786f0daa267a5f27486483c903aa102efd00bc0134b6d70b3c5bde1}"
  M_ARM_SIZE="${XIAOMAN_MAGPIE_ARM64_SIZE:-109453312}"
  if [ ! -f bin/magpie ] && [ -n "$MAGPIE_URL" ]; then
    [ "$first" -eq 1 ] || printf ',\n'
    mirrors_json=""
    for m in ${XIAOMAN_MIRRORS:-}; do mirrors_json="${mirrors_json:+$mirrors_json,}\"${m%/}/\""; done
    extra=",\"url\":\"${MAGPIE_URL}\""
    [ -n "$mirrors_json" ] && extra="$extra,\"mirrors\":[${mirrors_json%,}]"
    [ -n "$M_ARM_URL" ] && extra="$extra,\"alts\":[{\"arch\":\"arm64\",\"sha256\":\"$M_ARM_SHA\",\"size\":$M_ARM_SIZE,\"url\":\"$M_ARM_URL\"}]"
    printf '    {"path":"bin/magpie","sha256":"%s","size":%s%s}' "$MAGPIE_SHA" "$MAGPIE_SIZE" "$extra"
    first=0
  fi
  printf '\n  ]\n}\n'
} > manifest.json
echo "生成 $VER_DIR/manifest.json  version=$VERSION  文件数=$(grep -c '"path"' manifest.json)"
