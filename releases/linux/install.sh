#!/usr/bin/env bash
# 小满 Linux 一键安装（GitHub / Gitee 双源，x86-64 + arm64/armbian）
# 用法：
#   curl -fsSL <本文件 raw 地址> | sudo bash
#   sudo bash install.sh [-u 更新源URL] [-d 数据目录] [-s gitee|github|auto]
# 从哪边拉到 VERSION，热更新源就写哪边（也可用 -u / XIAOMAN_UPDATE_URL / XM_SOURCE 覆盖）。
# 可覆盖的环境变量：XM_SOURCE、XM_REPO_RAW、XIAOMAN_UPDATE_URL、XIAOMAN_DATA_ROOT、
#   ZEROCLAW_PORT、AUTH_GATEWAY_PORT、MAGPIE_PORT、XIAOMAN_AUTOSTART
set -euo pipefail

GITEE_RAW="${XM_GITEE_RAW:-https://gitee.com/ikyz/xiaoman/raw/main}"
GH_RAW="${XM_GITHUB_RAW:-https://raw.githubusercontent.com/xiaomancv/xiaoman/main}"
GITHUB_BASE="https://github.com/xiaomancv/xiaoman/releases/download"
SRC="${XIAOMAN_UPDATE_URL:-}"
DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"
XM_SOURCE_OPT="${XM_SOURCE:-auto}"

while getopts "u:d:s:" opt; do
  case "$opt" in
    u) SRC="$OPTARG" ;;
    d) DATA_ROOT="$OPTARG" ;;
    s) XM_SOURCE_OPT="$OPTARG" ;;
    *) echo "用法: install.sh [-u 更新源URL] [-d 数据目录] [-s gitee|github|auto]" >&2; exit 2 ;;
  esac
done
SRC="${SRC%/}"

[ "$(id -u)" -eq 0 ] || { echo "请用 root 运行" >&2; exit 1; }
for c in curl tar sha256sum; do command -v "$c" >/dev/null 2>&1 || { echo "缺少 $c，请先安装" >&2; exit 1; }; done

# 检测架构
ARCH=$(uname -m)
case "$ARCH" in
  x86_64|amd64) ARCH_TOKEN="x86" ;;
  aarch64|arm64) ARCH_TOKEN="arm64" ;;
  *) ARCH_TOKEN="x86" ;;  # fallback
esac

# 双源探测：选定的更新源同时也是本次安装的下载源（从哪边装就从哪边更）
# 优先级：显式 -u/XIAOMAN_UPDATE_URL > XM_SOURCE=gitee|github > auto（gitee 先、github 后）
pick_source() {
  local cand ok
  if [ -n "$SRC" ]; then
    echo "$SRC"; return 0
  fi
  case "$XM_SOURCE_OPT" in
    gitee) cand="${GITEE_RAW}/updates/" ;;
    github) cand="${GH_RAW}/updates/" ;;
    auto|*)
      for cand in "${GITEE_RAW}/updates/" "${GH_RAW}/updates/"; do
        if curl -fsSL --noproxy '*' --connect-timeout 8 --max-time 20 -o /dev/null "${cand}VERSION" 2>/dev/null; then
          echo "$cand"; return 0
        fi
      done
      # 都不通时退回 gitee（国内更稳），下载阶段再走镜像
      echo "${GITEE_RAW}/updates/"; return 0
      ;;
  esac
  # 显式 gitee/github 时也探一次，失败给警告但仍用该源
  if curl -fsSL --noproxy '*' --connect-timeout 8 --max-time 20 -o /dev/null "${cand}VERSION" 2>/dev/null; then
    echo "$cand"
  else
    echo "警告：${cand} 暂时探不通，仍按指定源继续" >&2
    echo "$cand"
  fi
}

WORK="$(mktemp -d /tmp/xiaoman-net-install.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
SRC="$(pick_source)"
SRC="${SRC%/}"
echo "==> 更新源：$SRC"
echo "==> 数据目录：$DATA_ROOT"
echo "==> 检测架构：$ARCH_TOKEN"

# 镜像前缀池（与 update.sh 一致）。镜像时不时抽风是常态，所以：
#   1) 下载前并行测速，按实测速度重排，快的就是先用的
#   2) 下载中速度掉到 20KB/s 以下持续 30 秒，自动断开换下一个
#   3) 直连（direct）也参与测速，直连快就用直连
# 池子里的每个都实测过（2026-12-18）：gh-proxy.com 健康，ghproxy.net 慢但活；
# 后面几个是备胎，测速时拿不到 256KB 就被判死踢掉，不会拖慢下载。
# ghfast.top 已停止解析（curl rc=6），换成 gh-proxy.net。
MIRRORS="${XIAOMAN_MIRRORS:-https://gh-proxy.com/ https://ghproxy.net/ https://ghproxy.cfd/ https://gh-proxy.net/}"
CANDS="$MIRRORS direct"
fetch_one() { curl -fsSL --retry 1 --connect-timeout 8 --max-time 1800 --speed-limit 20480 --speed-time 30 -o "$2" "$1"; }

# 测速单个候选：取目标文件前 256KB，输出 "<耗时秒> <拿到的字节>"。
# $3 = 目标文件总字节数（manifest 里的 size），用来定「拿到多少才算传完」的阈值。
#   小文件（<256KB）阈值就是它本身的大小，所以不会被误判成半死。
#
# 存活判定分三档，靠 curl 退出码 + 实际字节数区分：
#   传满或传够一半且 rc=0  → 健康（秒数进排序）
#   超时但拿到了字节        → 慢，不是死（字节数进排序，排后面当兜底）
#   一个字节都没拿到        → 真死（DNS 挂了 / 服务下线），直接踢掉
# 「连上就断」的半死镜像（实测 ghproxy.cfd 只回 76KB）落在第一档判定之外，
# 按「传了但没传够」处理——保留但排到末尾，不让它占首选位置。
probe_cand() {
  local cand="$1" target="$2" expect="${3:-0}" url t0 t1 bytes rc tmpf need half
  if [ "$cand" = "direct" ]; then url="$target"; else url="${cand%/}/$target"; fi
  need=262144
  case "$expect" in ''|*[!0-9]*) expect=0;; esac
  [ "$expect" -gt 0 ] && [ "$expect" -lt "$need" ] && need="$expect"
  tmpf="$(mktemp)"
  t0="$(date +%s%N)"
  set +e
  curl -sL -r 0-262143 --connect-timeout 5 --max-time 30 --max-filesize 4194304 -o "$tmpf" "$url" 2>/dev/null
  rc=$?
  set -e
  t1="$(date +%s%N)"
  bytes="$(head -c 262144 "$tmpf" 2>/dev/null | wc -c | tr -d '[:space:]')"
  rm -f "$tmpf"
  case "$bytes" in ''|*[!0-9]*) bytes=0;; esac
  half=$((need / 2))
  # 一个字节都没拿到 → 彻底死了
  [ "$bytes" -gt 0 ] || { echo "9999 0"; return 0; }
  # 超时但有字节 → 慢但活
  if [ "$rc" = "28" ]; then
    awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "%.2f %d\n",(b-a)/1000000000,n}'
    return 0
  fi
  # rc=0 但字节不足一半 → 半死（连上就断），排末尾
  if [ "$rc" != "0" ] || [ "$bytes" -lt "$half" ]; then
    awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "9000 %d\n",(b-a)/1000000000,n}'
    return 0
  fi
  awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "%.2f %d\n",(b-a)/1000000000,n}'
}

# 并行测速重排候选：能用的按耗时升序，全部抽风则保持默认顺序（宁可慢也别不试）。
rank_cands() {
  local target="$1" expect="${2:-0}" tmp i n t secs bytes out
  local -a pool=(${CANDS})
  tmp="$(mktemp -d)" || return 0
  i=0
  for n in "${pool[@]}"; do
    i=$((i+1))
    printf '%s' "$n" > "$tmp/u$i"
    ( probe_cand "$n" "$target" "$expect" > "$tmp/t$i" 2>/dev/null || echo "9999 0" > "$tmp/t$i" ) &
  done
  wait || true
  : > "$tmp/table"
  for n in $(seq 1 "$i"); do
    t="$(cat "$tmp/t$n" 2>/dev/null || echo '9999 0')"
    secs="${t%% *}"; bytes="${t##* }"
    case "$secs" in ''|*[!0-9.]*) secs=9999;; esac
    case "$bytes" in ''|*[!0-9]*) bytes=0;; esac
    printf '%s\t%s\n' "$secs" "$(cat "$tmp/u$n")" >> "$tmp/table"
  done
  # 只留真拿到字节的；耗时大的排后面（慢但活也留，9000 档是半死，排末尾）
  out="$(awk -F'\t' '$1+0 < 9999 {print $2}' "$tmp/table" | tr '\n' ' ')"
  rm -rf "$tmp"
  [ -n "${out// /}" ] || { echo "==> 镜像测速全部失败，保持默认顺序"; CANDS="$MIRRORS direct"; return 0; }
  CANDS="$out"
  echo "==> 镜像测速完成（快→慢）：$CANDS"
}

# 手动切首选镜像：XIAOMAN_INTERACTIVE=1 且有终端时，测速后列出来让客户输入序号。
# 默认关闭——curl 管道安装时 stdin 不是终端，不能打断无人值守流程。
interactive_pick() {
  [ "${XIAOMAN_INTERACTIVE:-0}" = "1" ] || return 0
  [ -r /dev/tty ] && [ -w /dev/tty ] || return 0
  local i=1 m pick chosen j
  echo "==> 可切换首选镜像：" > /dev/tty
  for m in $CANDS; do echo "  $i) $m" > /dev/tty; i=$((i+1)); done
  printf '==> 输入序号换首选（直接回车继续）：' > /dev/tty
  pick=""
  read -r pick < /dev/tty || return 0
  [ -n "$pick" ] || return 0
  case "$pick" in *[!0-9]*) return 0;; esac
  [ "$pick" -ge 1 ] 2>/dev/null && [ "$pick" -le $((i - 1)) ] 2>/dev/null || return 0
  chosen=""; j=1
  for m in $CANDS; do
    if [ "$j" -eq "$pick" ]; then chosen="$m $chosen"; else chosen="$chosen $m"; fi
    j=$((j + 1))
  done
  CANDS="$(printf '%s' "$chosen" | tr -s ' ' | sed 's/^ //;s/ $//')"
  echo "==> 首选镜像已切换：${CANDS%% *}" > /dev/tty
}

# 先把相对路径拼成完整目标 URL，再把镜像前缀套在完整 URL 前面（https://gh-proxy.com/<完整url>）
fetch() {
  local path="$1" dst="$2" u target
  if [[ "$path" =~ ^https?:// ]]; then target="$path"; else target="${SRC%/}/$path"; fi
  if [[ ! "$target" =~ github ]]; then fetch_one "$target" "$dst" && return 0; return 1; fi
  for u in ${CANDS}; do
    if [ "$u" = "direct" ]; then
      fetch_one "$target" "$dst" && return 0
    else
      fetch_one "${u%/}/$target" "$dst" && return 0
    fi
    rm -f "$dst"
  done
  echo "下载失败：$path" >&2; return 1
}
echo "==> 拉取 VERSION 与 manifest.json"
# VERSION 和 manifest 分两次请求拉取，发版推送与 CDN 缓存刷新之间会拿到
# 「旧 manifest + 新文件」，逐文件 sha 必然对不上（安装中途撞上发版就炸）。
# 两边 version 字段一致才继续，不一致就整对重拉。
fetch_meta() {
  local n v mver
  for n in 1 2 3 4 5 6; do
    fetch VERSION "$WORK/VERSION" || { echo "拉取 VERSION 失败" >&2; return 1; }
    fetch manifest.json "$WORK/manifest.json" || { echo "拉取 manifest.json 失败" >&2; return 1; }
    v="$(tr -d '\r\n' < "$WORK/VERSION")"
    mver="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$WORK/manifest.json" | head -1)"
    [ -n "$v" ] && [ "$v" = "$mver" ] && return 0
    echo "  VERSION($v) 与 manifest($mver) 不一致，重拉 ($n/6)" >&2
    sleep 2
  done
  echo "VERSION 与 manifest 始终不一致" >&2
  return 1
}
fetch_meta || exit 1

command -v python3 >/dev/null 2>&1 || { echo "缺少 python3，请先安装" >&2; exit 1; }
gen_files() {
python3 - "$WORK/manifest.json" "$ARCH_TOKEN" > "$WORK/files.txt" <<'PY'
import json, sys
arch = sys.argv[2] if len(sys.argv) > 2 else "x86"
d = json.load(open(sys.argv[1], encoding="utf-8"))
for f in d["files"]:
    sha, size, url = f["sha256"], str(f["size"]), f.get("url", "")
    mirrors = ",".join(f.get("mirrors", []))
    for alt in f.get("alts") or []:
        if isinstance(alt, dict) and alt.get("arch") == arch:
            sha = alt.get("sha256", sha)
            size = str(alt.get("size", size))
            url = alt.get("url", url)
            break
    print("\t".join([f["path"], sha, size, url, mirrors]))
PY
  [ -s "$WORK/files.txt" ] || { echo "manifest 文件列表为空" >&2; return 1; }
}
gen_files || exit 1

# 测速镜像池：抽风的镜像直接踢掉，能用的按实测速度排前面。
# 拿清单里第一个 GitHub 大文件当探测目标（真实测速，避免拿小文件测出假速度）。
PROBE_TARGET="$(awk -F'\t' '$4 ~ /^https?:\/\// && $4 ~ /github/ {print $4; exit}' "$WORK/files.txt")"
PROBE_SIZE="$(awk -F'\t' '$4 ~ /^https?:\/\// && $4 ~ /github/ {print $3; exit}' "$WORK/files.txt")"
if [ -n "$PROBE_TARGET" ]; then
  rank_cands "$PROBE_TARGET" "$PROBE_SIZE"
  interactive_pick
fi

mkdir -p "$WORK/pkg"
# 单个文件连续 3 次校验不符 → 多半是安装中途撞上发版（manifest 旧、文件新），
# 重拉一对 VERSION+manifest 后整轮重来（最多 2 次），已校验过的文件不重下。
RESTARTS=0
DL_DONE=0
while [ "$DL_DONE" -eq 0 ]; do
N="$(wc -l < "$WORK/files.txt")"
echo "==> 版本 $(cat "$WORK/VERSION")，共 $N 个文件，开始下载并校验（含大文件，慢速网络请耐心）"
NEED_RESTART=0
i=0
while IFS=$'\t' read -r rel sha size furl mirrors; do
  i=$((i+1))
  mkdir -p "$WORK/pkg/$(dirname "$rel")"
  if [ -f "$WORK/pkg/$rel" ] && [ "$(sha256sum "$WORK/pkg/$rel" | cut -d' ' -f1)" = "$sha" ]; then
    printf '  [%d/%d] %s ok\n' "$i" "$N" "$rel"
    continue
  fi
  attempt=0
  while :; do
    attempt=$((attempt+1))
    if [ -n "$furl" ]; then get_url="$furl"; else get_url="$rel"; fi
    saved_mirrors="$MIRRORS"
    saved_cands="$CANDS"
    if [ -n "$mirrors" ]; then
      # 条目自带 mirrors 追加到候选尾部，不插最前——插前面会盖掉测速排好的顺序
      MIRRORS="$saved_mirrors ${mirrors//,/ }"
      CANDS="${saved_cands:-$saved_mirrors direct} ${mirrors//,/ }"
    fi
    ok=0
    if fetch "$get_url" "$WORK/pkg/$rel"; then ok=1; fi
    MIRRORS="$saved_mirrors"
    CANDS="$saved_cands"
    if [ "$ok" -eq 1 ]; then
      act="$(sha256sum "$WORK/pkg/$rel" | cut -d' ' -f1)"
      if [ "$act" = "$sha" ]; then printf '  [%d/%d] %s ok\n' "$i" "$N" "$rel"; break; fi
      echo "  校验不符 $rel（期望 ${sha:0:12} 实际 ${act:0:12}），重下" >&2
    fi
    if [ "$attempt" -ge 3 ]; then
      if [ "$RESTARTS" -lt 2 ]; then
        RESTARTS=$((RESTARTS+1))
        echo "  $rel 连续校验失败，重拉 VERSION+manifest 后整轮重来 ($RESTARTS/2)" >&2
        NEED_RESTART=1
        break
      fi
      echo "下载或校验失败：$rel" >&2; exit 1
    fi
    sleep 2
  done
  if [ "$NEED_RESTART" -eq 1 ]; then break; fi
done < "$WORK/files.txt"
if [ "$NEED_RESTART" -eq 1 ]; then
  fetch_meta || exit 1
  gen_files || exit 1
  continue
fi
DL_DONE=1
done

# 下载得到的二进制/脚本默认是 644，内部 install.sh 要求可执行
chmod +x "$WORK/pkg/bin/zeroclaw" "$WORK/pkg/bin/magpie" 2>/dev/null || true
chmod +x "$WORK/pkg/scripts/"*.sh 2>/dev/null || true

# 架构兜底：manifest alts 未生效或包内仍是 x86 时，按 ARCH_TOKEN 强制换 bin
if [ "$ARCH_TOKEN" = "arm64" ]; then
  KERNEL_ARM_URL="${XIAOMAN_KERNEL_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/kernel-arm64-15/zeroclaw-aarch64-musl}"
  KERNEL_ARM_SHA="${XIAOMAN_KERNEL_ARM64_SHA256:-66e1b4aeac81a5bf8026b2192464d1917f04567ab909c078408075ba82713fcd}"
  MAGPIE_ARM_URL="${XIAOMAN_MAGPIE_ARM64_URL:-https://github.com/xiaomancv/xiaoman/releases/download/magpie-20261218.35/magpie-linux-arm64}"
  MAGPIE_ARM_SHA="${XIAOMAN_MAGPIE_ARM64_SHA256:-4068f32d0499849acfd5b1af01f1a6cd2501ac6c3fd3271a9713f98309ed5972}"
  ensure_arm() {
    local rel="$1" url="$2" want="$3" act=""
    [ -f "$WORK/pkg/$rel" ] && act="$(sha256sum "$WORK/pkg/$rel" | cut -d' ' -f1)"
    if [ "$act" = "$want" ]; then return 0; fi
    echo "==> arm64 覆盖 $rel"
    fetch "$url" "$WORK/pkg/$rel"
    act="$(sha256sum "$WORK/pkg/$rel" | cut -d' ' -f1)"
    [ "$act" = "$want" ] || { echo "arm64 $rel 校验失败" >&2; exit 1; }
    chmod +x "$WORK/pkg/$rel"
  }
  ensure_arm bin/zeroclaw "$KERNEL_ARM_URL" "$KERNEL_ARM_SHA"
  ensure_arm bin/magpie "$MAGPIE_ARM_URL" "$MAGPIE_ARM_SHA"
fi

echo "==> 执行安装"
XIAOMAN_UPDATE_URL="$SRC/" XIAOMAN_DATA_ROOT="$DATA_ROOT" \
  bash "$WORK/pkg/scripts/install.sh"
