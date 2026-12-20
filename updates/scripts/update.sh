#!/usr/bin/env bash
# 小满热更新（两段式）：download 只下载校验并暂存，apply 才停服覆盖重启。
# 前端「关于」页调用：下载 → 客户自己点重启 → 才执行 apply。
# 用法：bash update.sh check | check-fast | download [url] | download-async [url] | progress | apply | status | cancel | run-all [--force]
#   check    只检查有没有新版，输出 UPDATE_AVAILABLE <old> <new> / NO_UPDATE
#            （会逐个探测 manifest 里 21 个文件，慢源上要几分钟）
#   check-fast  只拉 VERSION 比版本号，几十秒出结果（「关于」页用这个）
#   download [url]  前台下载新版、逐个 SHA256 校验、备份当前程序、暂存；不重启（url 可覆盖更新源）
#   download-async [url]  后台下载，立即返回；进度写 download-progress.json 供前端轮询显示进度条
#   progress 输出下载进度 JSON（供网关/前端读取）
#   apply    用已暂存的新版停服覆盖重启；失败自动回滚
#   status   输出当前版本与待应用版本（JSON，供网关读取）
#   cancel   丢弃暂存，不重启
#   run-all  老式一条龙（下载+应用），供命令行 xiaoman-update 使用
set -euo pipefail

DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"
APP_DIR="${XIAOMAN_APP_DIR:-$DATA_ROOT/app}"
CONF="$DATA_ROOT/update.conf"
STAGE="$DATA_ROOT/update-staged"
STATE="$DATA_ROOT/update-state.json"
PROGRESS="$DATA_ROOT/download-progress.json"
ACTION="${1:-check}"; shift || true
ARG_URL="${1:-}"

log() { echo "[xiaoman-update] $*"; }
die() { echo "[xiaoman-update] 错误：$*" >&2; exit 1; }

# 进度文件：后台下载时前端轮询它显示进度条。原子写（先写临时再 mv），
# 避免前端读到写了一半的 JSON。
DL_TOTAL=0
DL_DONE=0
DL_PREV_DONE=0
DL_FILE=""
DL_SPEED=0
# 只有真下载（download）才写进度。check / check-fast 也走 fetch_url，若让它们的
# watchdog 写进度，会把 download-progress.json 写成 "downloading / 正在下载 文件"
# （total=0）且从不清理：下一回 download-async 撞上假锁报 409，前端接管后轮询这份
# 永不变化的状态，进度条永远停在 0%（.52 根因）。
DL_WRITE_PROGRESS=0
write_progress() {
  local status="${1:-downloading}" msg="${2:-}"
  [ -z "$PROGRESS" ] && return 0
  PROGRESS_FILE="$PROGRESS" PROGRESS_STATUS="$status" PROGRESS_MSG="$msg" \
  PROGRESS_TOTAL="$DL_TOTAL" PROGRESS_DONE="$DL_DONE" PROGRESS_CUR="$DL_FILE" \
  PROGRESS_SPEED="$DL_SPEED" node -e '
    const fs=require("fs");
    const total=Number(process.env.PROGRESS_TOTAL)||0;
    const done=Number(process.env.PROGRESS_DONE)||0;
    const pct=total>0?Math.min(100,Math.round(done*100/total)):0;
    const o={status:process.env.PROGRESS_STATUS,message:process.env.PROGRESS_MSG||"",
      total,done,pct,speed:Number(process.env.PROGRESS_SPEED)||0,
      file:process.env.PROGRESS_CUR||"",updated_at:new Date().toISOString()};
    const tmp=process.env.PROGRESS_FILE+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(o));
    fs.renameSync(tmp,process.env.PROGRESS_FILE);
  ' 2>/dev/null || true
}
[ -f "$CONF" ] && source "$CONF" || true
# 下载失败时依次尝试的镜像前缀（可被 update.conf 的 XIAOMAN_MIRRORS 覆盖，空格分隔）。
# 用 ${VAR-default} 而非 :-：显式设成空串表示强制直连，不能回退到默认镜像（镜像缓存旧 manifest 的坑）。
# 镜像时不时抽风，所以池子里放多个，下载前测速重排、下载中慢速自动换下一个。
# ghfast.top 已于 2026-12-18 停止解析（DNS 无记录，curl rc=6），从池子里去掉，
# 换成 gh-proxy.net 作备胎。池子里的每个都在当天实测过：能传满 256KB 的才算活。
XM_DEFAULT_MIRRORS="https://gh-proxy.com/ https://ghproxy.net/ https://ghproxy.cfd/ https://gh-proxy.net/"
XM_MIRRORS="${XIAOMAN_MIRRORS-$XM_DEFAULT_MIRRORS}"
# 已确认下线的镜像前缀（DNS 已无记录）。老机器的 update.conf 里还留着它们，
# 热更不会覆盖 update.conf（配置归客户），所以这里每次启动都从池子里剔掉，
# 再把当前默认池子补进末尾——老机器不用重装也能用上新镜像。
# 池子为空（客户显式设 XIAOMAN_MIRRORS="" 表示强制直连）时整段跳过，
# 否则补位会把默认镜像加回来，把「强制直连」这个逃生口堵死。
if [ -n "$XM_MIRRORS" ]; then
  XM_MIRROR_OFFLINE="https://ghfast.top/"
  for _dead in $XM_MIRROR_OFFLINE; do
    case " $XM_MIRRORS " in
      *" $_dead "*)
        XM_MIRRORS="$(printf '%s' "$XM_MIRRORS" | sed "s|${_dead}||g" | tr -s ' ')"
        ;;
    esac
  done
  for _live in $XM_DEFAULT_MIRRORS; do
    case " $XM_MIRRORS " in
      *" $_live "*) ;;
      *) XM_MIRRORS="${XM_MIRRORS}${XM_MIRRORS:+ }${_live}" ;;
    esac
  done
fi
# 本轮已确认不通的镜像前缀（空格分隔），避免每个文件都白等一次超时
XM_MIRROR_DEAD=""
# 测速后的候选顺序（含 direct）。空值表示沿用 XM_MIRRORS 原序。
XM_CANDS=""
[ -d "$APP_DIR" ] || die "程序目录不存在：$APP_DIR"
command -v sha256sum >/dev/null || die "缺少 sha256sum"
command -v node >/dev/null || die "缺少 node（网关已依赖）"

OLD_VER="$(cat "$APP_DIR/VERSION" 2>/dev/null || echo unknown)"
write_state() {
  # $1=pending|idle  $2=new_version  $3=message  $4=可选当前版本（apply 成功后写新版本，缺省用 OLD_VER）
  XM_STATE="$STATE" XM_OLD_VER="$OLD_VER" XM_STATUS="$1" XM_PENDING="$2" XM_MSG="$3" XM_CURRENT="${4:-$OLD_VER}" node -e '
    const fs=require("fs");
    const o={current:process.env.XM_CURRENT,status:process.env.XM_STATUS,pending:process.env.XM_PENDING||"",message:process.env.XM_MSG||"",updated_at:new Date().toISOString()};
    fs.writeFileSync(process.env.XM_STATE,JSON.stringify(o,null,2));
  ' 2>/dev/null || true
}

fetch_url() {
  local u="$1" dst="$2"
  if [[ "$u" =~ ^https?:// ]]; then
    # 不限总下载时长：慢镜像下 120MB 可能要几十分钟，让用户看进度条自己决定等不等。
    # 只保留两个保护：连不上 20 秒换源；连上后连续 10 分钟一个字节都不传才换源
    # （纯 hang 兜底，不影响任何正常慢速）。-C - 支持断点续传，中断重跑能接着下。
    # 下载期间起 watchdog 每 2 秒把已下字节写进进度文件，前端据此画进度条。
    curl -fsSL --retry 1 --connect-timeout 20 --speed-limit 1024 --speed-time 600 -C - -o "$dst" "$u" &
    local curl_pid=$!
    local wd_pid=""
    if [ "$DL_WRITE_PROGRESS" = "1" ] && [ -n "${PROGRESS:-}" ]; then
      (
        local last_bytes=0 last_ts="" speed=0 now_ts cur
        # 断点续传时目标文件已有 DL_BASE 字节，第一次采样从它起算，速度不会虚高。
        last_bytes="${DL_BASE:-0}"
        while kill -0 "$curl_pid" 2>/dev/null; do
          cur="$last_bytes"
          [ -f "$dst" ] && cur="$(stat -c %s "$dst" 2>/dev/null || echo "$last_bytes")"
          case "$cur" in ''|*[!0-9]*) cur="$last_bytes";; esac
          now_ts="$(date +%s%N)"
          if [ -n "$last_ts" ] && [ "$now_ts" -gt "$last_ts" ]; then
            # 速度 = 两次采样字节差 / 秒数。跨采样点算平均，平滑掉单秒抖动。
            speed=$(awk -v d="$((cur - last_bytes))" -v ns="$((now_ts - last_ts))" \
              'BEGIN{ if (ns>0 && d>=0) printf "%d", d*1000000000/ns; else printf "0" }')
          fi
          last_bytes="$cur"; last_ts="$now_ts"
          DL_DONE=$(( ${DL_PREV_DONE:-0} + cur )) DL_SPEED="$speed" DL_FILE="${DL_CUR_NAME:-}" \
            write_progress downloading "正在下载 ${DL_CUR_NAME:-更新清单}"
          sleep 2
        done
      ) &
      wd_pid=$!
    fi
    set +e
    wait "$curl_pid"; local rc=$?
    set -e
    [ -n "$wd_pid" ] && { kill "$wd_pid" 2>/dev/null || true; wait "$wd_pid" 2>/dev/null || true; }
    return $rc
  else
    [ -f "$u" ] || return 1
    cp -f "$u" "$dst"
  fi
}

# 测速单个候选：取目标前 256KB，输出 "<耗时秒> <拿到的字节>"。
# $3 = 目标文件总字节数（manifest 里的 size），用来定「拿到多少才算传完」的阈值。
#   小文件（<256KB）阈值就是它本身的大小，所以不会被误判成半死。
#
# 存活判定分三档，靠 curl 退出码 + 实际字节数区分：
#   传满或传够一半且 rc=0  → 健康（秒数进排序）
#   超时但拿到了字节        → 慢，不是死（排后面当兜底）
#   一个字节都没拿到        → 真死（DNS 挂了 / 服务下线），直接踢掉
# 「连上就断」的半死镜像落在第一档判定之外，按「传了但没传够」处理——排末尾。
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
  [ "$bytes" -gt 0 ] || { echo "9999 0"; return 0; }
  if [ "$rc" = "28" ]; then
    awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "%.2f %d\n",(b-a)/1000000000,n}'
    return 0
  fi
  if [ "$rc" != "0" ] || [ "$bytes" -lt "$half" ]; then
    awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "9000 %d\n",(b-a)/1000000000,n}'
    return 0
  fi
  awk -v a="$t0" -v b="$t1" -v n="$bytes" 'BEGIN{printf "%.2f %d\n",(b-a)/1000000000,n}'
}

# 并行测速重排候选池。镜像抽风是常态，先花几秒测一遍，
# 把能用的按实测速度排前面，死的直接踢掉——比每个文件挨个试错快得多。
rank_cands() {
  local target="$1" expect="${2:-0}" tmp i n t secs bytes out
  local -a pool=(${XM_MIRRORS:-} direct)
  [ ${#pool[@]} -le 1 ] && return 0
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
  out="$(awk -F'\t' '$1+0 < 9999 {print $2}' "$tmp/table" | tr '\n' ' ')"
  rm -rf "$tmp"
  [ -n "${out// /}" ] || return 0
  XM_CANDS="$out"
  log "镜像测速完成（快→慢）：$XM_CANDS"
}

# 手动切首选镜像：XIAOMAN_INTERACTIVE=1 且有终端时列出候选让客户输入序号。
interactive_pick() {
  [ "${XIAOMAN_INTERACTIVE:-0}" = "1" ] || return 0
  [ -r /dev/tty ] && [ -w /dev/tty ] || return 0
  local -a pool=(${XM_CANDS:-${XM_MIRRORS:-} direct})
  local i=1 m pick chosen j
  echo "==> 可切换首选镜像：" > /dev/tty
  for m in "${pool[@]}"; do echo "  $i) $m" > /dev/tty; i=$((i+1)); done
  printf '==> 输入序号换首选（直接回车继续）：' > /dev/tty
  pick=""
  read -r pick < /dev/tty || return 0
  [ -n "$pick" ] || return 0
  case "$pick" in *[!0-9]*) return 0;; esac
  [ "$pick" -ge 1 ] 2>/dev/null && [ "$pick" -le $((i - 1)) ] 2>/dev/null || return 0
  chosen=""; j=1
  for m in "${pool[@]}"; do
    if [ "$j" -eq "$pick" ]; then chosen="$m $chosen"; else chosen="$chosen $m"; fi
    j=$((j + 1))
  done
  XM_CANDS="$(printf '%s' "$chosen" | tr -s ' ' | sed 's/^ //;s/ $//')"
  echo "==> 首选镜像已切换：${XM_CANDS%% *}" > /dev/tty
}

# 依次尝试候选地址：镜像前缀 + 目标 URL，任一成功即返回。
# filter_test=1 时用 --filter-test 探一个字节，命中即返回，不下载大文件。
# 返回 0=下载成功 1=测试失败（全部 404） 2=没有更新源配置
#
# 镜像前缀可能整个挂掉（域名解析失败/服务下线）。若每个文件都去试一遍死镜像，
# 18 个文件就要白等 18×connect-timeout。所以某个镜像一旦真的下载失败，
# 就把它的前缀记进 XM_MIRROR_DEAD，后续文件直接跳过它——零额外探测开销。
#
# 候选里 "direct" 表示直连 GitHub（不加前缀），其余是镜像前缀。
fetch() {
  local rel="$1" dst="$2" src="${XIAOMAN_UPDATE_URL:-}" u code base
  local filter_test="${3:-0}"
  [ -n "$ARG_URL" ] && src="$ARG_URL"
  mkdir -p "$(dirname "$dst")"
  # 先把 rel 归一成完整目标 URL（相对路径按 src 拼接）
  local target
  if [[ "$rel" =~ ^https?:// ]]; then
    target="$rel"
  else
    [ -n "$src" ] && [ "$src" != "https://UPDATE_HOST/xiaoman-updates/" ] || return 2
    target="${src%/}/$rel"
  fi
  local -a cands=()
  if [[ ! "$target" =~ github ]]; then
    # 自建静态站目录源：直连即可，不必等镜像超时
    cands=("$target")
  else
    for u in ${XM_CANDS:-${XM_MIRRORS:-} direct}; do
      if [ "$u" = "direct" ]; then cands+=("|$target"); continue; fi
      [[ "$u" =~ ^https?:// ]] || continue
      base="${u%/}"
      case " $XM_MIRROR_DEAD " in *" $base "*) continue;; esac
      cands+=("$base|$target")
    done
  fi
  local entry prefix plain url
  for entry in "${cands[@]}"; do
    # 候选格式 "<镜像前缀>|<完整URL>"；无 | 的是自建源整串。前缀必须拼到 URL 上，
    # 否则镜像候选退化成直连（2026-12-19 实测推理机 23KB/s 直连 123MB 内核的根因）。
    if [ "${entry#*|}" != "$entry" ]; then
      prefix="${entry%%|*}"; plain="${entry#*|}"
      if [ -n "$prefix" ]; then url="${prefix%/}/$plain"; else url="$plain"; fi
    else
      prefix=""; plain="$entry"; url="$entry"
    fi
    if [ "$filter_test" = 1 ]; then
      # 必须带 -L：Gitee raw 会 302 重定向到带签名的 raw.giteeusercontent.com 地址，
      # 不跟随重定向拿到的是 302，会被误判成「文件不存在」。
      code="$(curl -sSL --range 0-0 -o /dev/null -w '%{http_code}' --connect-timeout 10 --max-time 60 "$url" 2>/dev/null || true)"
      case "$code" in 200|206) return 0;; esac
    elif fetch_url "$url" "$dst"; then
      return 0
    fi
    # 这个镜像前缀刚试过且不通 → 本轮后续文件不再试它
    [ -n "$prefix" ] && XM_MIRROR_DEAD="$XM_MIRROR_DEAD $prefix"
    [ -s "$dst" ] && rm -f "$dst"
  done
  return 1
}

# setsid 会立刻 fork 并让原进程退出，`$!` 记下的是 setsid 的进程号，不是真正的
# daemon。按 pid 文件 kill 会 kill 不到真进程 → 旧 daemon 不死 → 新 daemon 报
# "another ZeroClaw process owns the config state" 起不来（热更后网页打不开根因之一）。
# 这里直接扫 /proc/<pid>/cmdline，按固定子串精确匹配真进程号。
#
# 关键：必须排除 shell 包装进程（cmdline 以 bash/sh/dash -c 开头）。否则调用方
# 的命令行里只要出现同样的字符串（比如脚本正文里写着 "magpie web"），
# 扫描会匹配到调用方自己，把自己 kill 掉——这在 stop_service 里尤其致命。
# 用法：capture_pid <pid_file> <cmdline 必须包含的固定子串>
_proc_matches() {
  local pid="$1" needle="$2" first
  first="$(tr '\0' '\n' < "/proc/$pid/cmdline" 2>/dev/null | head -1)"
  case "$first" in
    bash|sh|dash|zsh|ash|setsid|nohup|env|timeout|"") return 1;;
  esac
  tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -qF -- "$needle"
}

capture_pid() {
  local pid_file="$1" needle="$2" pid="" p
  for _ in $(seq 1 30); do
    for p in /proc/[0-9]*; do
      [ -r "$p/cmdline" ] || continue
      if _proc_matches "${p#/proc/}" "$needle"; then
        pid="${p#/proc/}"; break
      fi
    done
    [ -n "$pid" ] && break
    sleep 0.5
  done
  if [ -n "$pid" ]; then
    echo "$pid" > "$pid_file"
    echo "[xiaoman-update] 真进程 pid=$pid 已写入 $pid_file"
  else
    echo "[xiaoman-update] 警告：未匹配到真进程（$needle），$pid_file 保持原值" >&2
  fi
}

# 停服：systemd 服务优先，否则按 pid 文件
stop_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet xiaoman.service 2>/dev/null; then
    systemctl stop xiaoman.service >/dev/null 2>&1 || true
  else
    for p in daemon magpie gateway; do
      [ -f "$DATA_ROOT/$p.pid" ] && kill "$(cat "$DATA_ROOT/$p.pid")" 2>/dev/null || true
    done
    # pid 文件可能记的是已退出的 setsid 包装进程号，杀不掉真进程。
    # 兜底按命令行固定片段清残留，确保新进程能拿到 config state 锁。
    local p pid needle
    for needle in "daemon --port" "magpie web" "auth-gateway.js"; do
      for pid in /proc/[0-9]*; do
        [ -r "$pid/cmdline" ] || continue
        _proc_matches "${pid#/proc/}" "$needle" && kill "${pid#/proc/}" 2>/dev/null || true
      done
    done
  fi
  sleep 1
}
start_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-enabled --quiet xiaoman.service 2>/dev/null; then
    systemctl start xiaoman.service >/dev/null 2>&1 || true
  else
    bash "$DATA_ROOT/start.sh" >/dev/null 2>&1 || true
  fi
}
health_ok() {
  source "$DATA_ROOT/.env" 2>/dev/null || true
  local p="${AUTH_GATEWAY_PORT:-42717}" code
  for _ in $(seq 1 10); do
    code="$(curl -s -m 3 --noproxy '*' -o /dev/null -w '%{http_code}' "http://127.0.0.1:$p/health" 2>/dev/null || true)"
    [ "$code" = "200" ] && return 0
    sleep 1
  done
  return 1
}
# 归一化本机架构：x86_64→x86，aarch64/arm64→arm64（与 manifest alts[].arch 对齐）
arch_token() {
  case "$(uname -m)" in
    x86_64|amd64) echo x86 ;;
    aarch64|arm64) echo arm64 ;;
    *) echo x86 ;;
  esac
}
# 输出：path \t sha256 \t size \t url \t mirrors
# bin 条目带 alts 且命中本机架构时，用 alts 覆盖 sha/size/url（arm64 装机热更走这里）
filelist() {
  XM_MANIFEST="$1" XM_ARCH="${XM_ARCH:-$(arch_token)}" node -e '
    const fs=require("fs");
    const m=JSON.parse(fs.readFileSync(process.env.XM_MANIFEST,"utf8"));
    const arch=process.env.XM_ARCH||"x86";
    for (const f of (m.files||[])) {
      let sha=f.sha256, size=f.size, url=f.url||"";
      if (Array.isArray(f.alts)) {
        const alt=f.alts.find(a=>a && a.arch===arch);
        if (alt) {
          if (alt.sha256) sha=alt.sha256;
          if (alt.size!=null) size=alt.size;
          if (alt.url) url=alt.url;
        }
      }
      console.log(`${f.path}\t${sha}\t${size}\t${url}\t${(f.mirrors||[]).join(",")}`);
    }
  '
}
BACKUP=""
rollback() {
  log "更新失败，回滚到 $OLD_VER"
  stop_service
  [ -n "$BACKUP" ] && [ -d "$BACKUP" ] && { rm -rf "$APP_DIR"; cp -a "$BACKUP" "$APP_DIR"; }
  start_service
  health_ok && log "回滚完成，服务已恢复" || log "回滚后健康检查未过，请人工检查：$BACKUP"
  write_state idle "" "更新失败已回滚"
}

case "$ACTION" in
  status)
    if [ -f "$STATE" ]; then cat "$STATE"; else
      XM_STATE="$STATE" XM_OLD_VER="$OLD_VER" node -e 'const fs=require("fs");fs.writeFileSync(process.env.XM_STATE,JSON.stringify({current:process.env.XM_OLD_VER,status:"idle",pending:"",message:"",updated_at:new Date().toISOString()},null,2))'
      cat "$STATE"
    fi
    ;;
  check)
    TMP="$(mktemp -d /tmp/xm-chk.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
    fetch VERSION "$TMP/VERSION" || die "拉取 VERSION 失败"
    NEW_VER="$(tr -d '\r\n' < "$TMP/VERSION")"
    if [ "$NEW_VER" = "$OLD_VER" ]; then echo "NO_UPDATE"; else echo "UPDATE_AVAILABLE $OLD_VER $NEW_VER"; fi
    # 探测 manifest 里的大文件是否有新版可下（都不存在就不提示）
    fetch manifest.json "$TMP/manifest.json" >/dev/null 2>&1 || true
    if [ -s "$TMP/manifest.json" ] && filelist "$TMP/manifest.json" > "$TMP/filelist" 2>/dev/null; then
      MISSING=0
      while IFS=$'\t' read -r rel sum size furl mirrors; do
        [ -n "$rel" ] || continue
        SAVED_MIRRORS="$XM_MIRRORS"
        SAVED_CANDS="$XM_CANDS"
        if [ -n "$mirrors" ]; then
          XM_MIRRORS="$SAVED_MIRRORS $mirrors"
          XM_CANDS="${SAVED_CANDS:-$SAVED_MIRRORS direct} $mirrors"
        fi
        if [ -n "$furl" ]; then fetch "$furl" /dev/null 1 || MISSING=$((MISSING+1))
        else fetch "$rel" /dev/null 1 || MISSING=$((MISSING+1)); fi
        XM_MIRRORS="$SAVED_MIRRORS"
        XM_CANDS="$SAVED_CANDS"
      done < "$TMP/filelist"
      [ "$MISSING" -eq 0 ] && echo "FILES_AVAILABLE"
    fi
    ;;
  check-fast)
    # 只拉 VERSION 判有没有新版，不逐个探测 21 个文件。
    # check 会去试每个文件（含 50MB/70MB 的 bin，还要走镜像池重试），
    # 慢源上能拖到几分钟——「关于」页就一直转圈。这里只取一个小文件，
    # 几十秒内必有结论；要逐文件确认用 check。
    TMP="$(mktemp -d /tmp/xm-chkf.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
    fetch VERSION "$TMP/VERSION" || die "拉取 VERSION 失败"
    NEW_VER="$(tr -d '\r\n' < "$TMP/VERSION")"
    if [ "$NEW_VER" = "$OLD_VER" ]; then echo "NO_UPDATE"; else echo "UPDATE_AVAILABLE $OLD_VER $NEW_VER"; fi
    ;;
  download)
    DL_WRITE_PROGRESS=1
    TMP="$(mktemp -d /tmp/xm-dl.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
    DL_CUR_NAME="manifest.json"; DL_FILE="manifest.json"
    write_progress downloading "正在拉取更新清单"
    fetch manifest.json "$TMP/manifest.json" || die "拉取 manifest 失败"
    DL_CUR_NAME="VERSION"; DL_FILE="VERSION"
    fetch VERSION "$TMP/VERSION" || die "拉取 VERSION 失败"
    DL_CUR_NAME=""
    NEW_VER="$(tr -d '\r\n' < "$TMP/VERSION")"
    [ -s "$TMP/manifest.json" ] || die "manifest 为空"
    filelist "$TMP/manifest.json" > "$TMP/filelist"
    [ -s "$TMP/filelist" ] || die "manifest 里没有文件"
    log "下载版本 $OLD_VER -> $NEW_VER"
    # 进度条分母：所有需要下载的文件 size 之和（本地已有同 sha 的不算）。
    DL_TOTAL=0; DL_DONE=0
    while IFS=$'\t' read -r rel sum size furl mirrors; do
      [ -n "$rel" ] || continue
      if [ -s "$APP_DIR/$rel" ] && [ "$(sha256sum "$APP_DIR/$rel" | cut -d' ' -f1)" = "$sum" ]; then continue; fi
      case "$size" in ''|*[!0-9]*) size=0;; esac
      DL_TOTAL=$((DL_TOTAL + size))
    done < "$TMP/filelist"
    DL_FILE=""
    write_progress downloading "准备下载"
    # 下载前先测速镜像池：抽风的镜像直接踢掉，能用的按速度排序。
    # 拿清单里第一个 GitHub 大文件当探测目标（真实测速，避免拿小文件测出假速度）。
    PROBE_TARGET="$(awk -F'\t' '$4 ~ /^https?:\/\// && $4 ~ /github/ {print $4; exit}' "$TMP/filelist")"
    PROBE_SIZE="$(awk -F'\t' '$4 ~ /^https?:\/\// && $4 ~ /github/ {print $3; exit}' "$TMP/filelist")"
    if [ -n "$PROBE_TARGET" ]; then
      rank_cands "$PROBE_TARGET" "$PROBE_SIZE"
      interactive_pick
    fi
    while IFS=$'\t' read -r rel sum size furl mirrors; do
      [ -n "$rel" ] || continue
      case "$rel" in /*|*..*) die "非法路径：$rel";; esac
      # 本地已有同内容文件时直接复用，避免每次热更新重下 52MB 内核。
      # 判定只认 sha256：与清单一致才跳过，不一致照常下载覆盖。
      if [ -s "$APP_DIR/$rel" ] && [ "$(sha256sum "$APP_DIR/$rel" | cut -d' ' -f1)" = "$sum" ]; then
        log "跳过未变文件：$rel"
        mkdir -p "$TMP/new/$(dirname "$rel")"
        cp -f "$APP_DIR/$rel" "$TMP/new/$rel"
        case "$size" in ''|*[!0-9]*) size=0;; esac
        DL_PREV_DONE=$((DL_PREV_DONE + size))
        DL_DONE=$DL_PREV_DONE
        write_progress downloading "已跳过未变文件 $rel"
        continue
      fi
      # 断点续传：若上次中断留下半成品，从已有字节接着下。
      DL_BASE=0
      mkdir -p "$TMP/new/$(dirname "$rel")"
      [ -f "$TMP/new/$rel" ] && DL_BASE="$(stat -c %s "$TMP/new/$rel" 2>/dev/null || echo 0)"
      DL_CUR_NAME="$rel"
      write_progress downloading "正在下载 $rel"
      # 候选顺序：manifest 的 url/mirrors → 更新源目录 → 全局镜像前缀
      # 条目自带 mirrors（如 GitHub Releases 的镜像前缀）时优先插到候选最前
      SAVED_MIRRORS="$XM_MIRRORS"
      SAVED_CANDS="$XM_CANDS"
      # 条目自带 mirrors 时追加到候选尾部，不插到最前——插前面会盖掉测速排好的顺序
      if [ -n "$mirrors" ]; then
        XM_MIRRORS="$SAVED_MIRRORS $mirrors"
        XM_CANDS="${SAVED_CANDS:-$SAVED_MIRRORS direct} $mirrors"
      fi
      if [ -n "$furl" ]; then fetch "$furl" "$TMP/new/$rel" || die "下载失败：$rel"
      else fetch "$rel" "$TMP/new/$rel" || die "下载失败：$rel"; fi
      XM_MIRRORS="$SAVED_MIRRORS"
      XM_CANDS="$SAVED_CANDS"
      got="$(sha256sum "$TMP/new/$rel" | cut -d' ' -f1)"
      [ "$got" = "$sum" ] || die "校验失败：$rel"
      case "$size" in ''|*[!0-9]*) size=0;; esac
      DL_PREV_DONE=$((DL_PREV_DONE + size))
      DL_DONE=$DL_PREV_DONE
      write_progress downloading "已完成 $rel"
    done < "$TMP/filelist"
    # 备份当前程序（apply 失败时回滚用）
    rm -rf "$STAGE"
    mkdir -p "$DATA_ROOT/backups"
    BACKUP="$DATA_ROOT/backups/app-$OLD_VER-$(date +%Y%m%d-%H%M%S)"
    cp -a "$APP_DIR" "$BACKUP"
    mkdir -p "$STAGE"
    cp -a "$TMP/new/." "$STAGE/"
    cp -f "$TMP/VERSION" "$STAGE/VERSION"
    XM_BACKUP_PATH="$STAGE/.backup-path" XM_BACKUP="$BACKUP" node -e 'const fs=require("fs");fs.writeFileSync(process.env.XM_BACKUP_PATH,process.env.XM_BACKUP)'
    write_state pending "$NEW_VER" "新版 $NEW_VER 已下载校验，等待重启生效"
    write_progress done "新版 $NEW_VER 已下载校验，点击重启生效"
    log "已暂存到 $STAGE，未重启。备份 $BACKUP"
    ;;
  download-async)
    # 后台下载：立即返回，真正的下载丢到独立进程，进度写 PROGRESS 文件供前端轮询。
    # 用 setsid 脱离网关进程的 cgroup，避免网关重启把下载一起杀掉。
    # 先清掉旧进度与上一次的半成品，防止残留状态误导前端。
    # 锁判定必须带新鲜度：setsid 进程被 SIGHUP/断电杀死后进度文件会永远停在
    # downloading，只看状态会把后续所有重试挡成 409「已有更新正在下载中」，
    # 热更通道就此堵死（.45 用户实测）。updated_at 超过 10 分钟没动 = 下载已死，
    # 自动接管重新下载；真在下载时 write_progress 每个文件都会刷新 updated_at，
    # 10 分钟远大于单个文件的重试周期，不会误判活进程。
    if [ -f "$PROGRESS" ]; then
      lock_check="$(PROGRESS_FILE="$PROGRESS" node -e '
        const fs=require("fs");
        const verdict=()=>{
          try{
            const o=JSON.parse(fs.readFileSync(process.env.PROGRESS_FILE,"utf8"));
            if(o.status!=="downloading") return "free";
            const age=Date.now()-new Date(o.updated_at||0).getTime();
            return age>10*60*1000?"stale":"running";
          }catch{return "free";}
        };
        process.stdout.write(verdict());
      ' 2>/dev/null || echo free)"
      # 进度文件写着 downloading 还不够：必须真有下载进程在跑。旧版 check-fast 会
      # 写出「正在下载 文件 / total=0」的假进度（.52 根因），进程早没了但 10 分钟内
      # 看着像活的，会把重试挡成 409、前端接管后卡在 0%。无存活进程一律当残留接管。
      # 不依赖 pgrep（精简系统可能没有），直接扫 /proc。
      if [ "$lock_check" = "running" ]; then
        _dl_alive=0
        for _p in /proc/[0-9]*; do
          [ -r "$_p/cmdline" ] || continue
          # 按 argv 精确比较动作名：download-async（就是本进程自己）不算下载进程，
          # 否则永远判「有进程在跑」，残留锁永远接管不了。
          _has=0
          while IFS= read -r _a; do
            case "$_a" in
              _download-bg|download) _has=1; break;;
            esac
          done < <(tr '\0' '\n' < "$_p/cmdline" 2>/dev/null || true)
          [ "$_has" = "1" ] || continue
          if tr '\0' ' ' < "$_p/cmdline" 2>/dev/null | grep -q "update\.sh"; then
            _dl_alive=1; break
          fi
        done
        if [ "$_dl_alive" != "1" ]; then
          lock_check="stale"
          log "进度文件显示下载中但已无下载进程（残留进度），自动接管重新下载"
        fi
      fi
      case "$lock_check" in
        running) die "已有更新正在下载中（若确认卡死可执行：bash $0 cancel 后重试）" ;;
        stale)   log "上次下载已停滞超过 10 分钟或进程已退出，自动接管重新下载" ;;
      esac
    fi
    write_progress downloading "准备下载"
    LOGF="$DATA_ROOT/download.log"
    : > "$LOGF"
    setsid env XIAOMAN_DATA_ROOT="$DATA_ROOT" XIAOMAN_APP_DIR="$APP_DIR" \
      XIAOMAN_UPDATE_URL="${XIAOMAN_UPDATE_URL:-}" HOME="${HOME:-/root}" \
      bash "$0" _download-bg "${ARG_URL:-}" >"$LOGF" 2>&1 < /dev/null &
    log "下载已在后台启动，日志 $LOGF"
    ;;
  _download-bg)
    # 内部动作：跑真正的下载，成功/失败都写进度状态。前端只认这里的终态。
    if bash "$0" download "${ARG_URL:-}"; then
      : # download 内部已写 done
    else
      write_progress error "下载失败，详情见 $DATA_ROOT/download.log"
    fi
    ;;
  apply)
    # 两个坑必须一起处理：
    # 1) 网关子进程调起 apply 时本进程在 xiaoman.service 的 cgroup 里，stop_service
    #    会把自己一起杀掉，永远走不到 start_service（「热更新后网页打不开」根因）。
    # 2) 覆盖程序目录时本脚本自身也在被覆盖，bash 边读边执行会错乱。
    # 解法：先把脚本复制到 /tmp 再执行副本；systemd 托管时副本交给独立 transient unit。
    if [ -z "${XIAOMAN_APPLY_REEXEC:-}" ]; then
      [ -d "$STAGE" ] || die "没有待应用的新版，请先下载"
      SELF_COPY="$(mktemp /tmp/xiaoman-apply.XXXXXX.sh)"
      # 本次 apply 必须执行「新版」脚本：覆盖后 $0 会被换成新版，若从 $0 复制
      # 拿到的是旧脚本，update.sh 自身的修复永远滞后一版（写 state.current 等）。
      # 暂存区里的 scripts/update.sh 才是这次要装的新逻辑，优先用它。
      if [ -f "$STAGE/scripts/update.sh" ]; then
        cp -f "$STAGE/scripts/update.sh" "$SELF_COPY"
      else
        cp -f "$0" "$SELF_COPY"
      fi
      export XIAOMAN_APPLY_REEXEC=1
      if command -v systemd-run >/dev/null 2>&1 && systemctl is-active --quiet xiaoman.service 2>/dev/null; then
        log "检测到 systemd 托管，apply 交给独立单元执行"
        if systemd-run --unit="xiaoman-apply-$$" --collect --quiet --no-block \
          --setenv=XIAOMAN_APPLY_REEXEC=1 \
          --setenv=XIAOMAN_DATA_ROOT="$DATA_ROOT" \
          --setenv=XIAOMAN_APP_DIR="$APP_DIR" \
          --setenv=HOME="${HOME:-/root}" \
          --setenv=PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
          bash "$SELF_COPY" apply; then
          log "已交由 systemd 单元 xiaoman-apply-$$ 执行，可用 journalctl -u 查看进度"
          exit 0
        fi
        log "systemd-run 启动失败，回退到进程内执行"
      fi
      # 非 systemd 托管（如推理机的 pid 文件方式）：脱离当前进程组执行副本。
      setsid bash "$SELF_COPY" apply >/tmp/xiaoman-apply-$$.log 2>&1 < /dev/null &
      log "apply 已在后台执行，日志 /tmp/xiaoman-apply-$$.log"
      exit 0
    fi
    [ -d "$STAGE" ] || die "没有待应用的新版，请先下载"
    NEW_VER="$(cat "$STAGE/VERSION" 2>/dev/null || echo unknown)"
    BACKUP="$(cat "$STAGE/.backup-path" 2>/dev/null || true)"
    # 容器模式不能走 stop→copy→start：网关一死 PID1(entrypoint) 的 wait -n 返回、
    # 整个容器退出，apply 自己会被连带杀掉，永远走不到写状态——网页横幅永远停在
    # 「已下载未生效」，且 stop 发生在拷贝前，文件也换不上。
    # 顺序必须是：先删后拷铺文件（运行中二进制 unlink 后不再报 Text file busy）
    # → 状态收尾 → 最后才杀网关让容器退出，靠 docker restart 策略拉起新版。
    if [ -f /.dockerenv ] || [ "${XIAOMAN_CONTAINER:-}" = "1" ]; then
      log "容器模式：铺放新版 $OLD_VER -> $NEW_VER"
      (cd "$STAGE" && find . -type f ! -name '.backup-path' -print0) | while IFS= read -r -d '' rel; do
        rel="${rel#./}"
        mkdir -p "$APP_DIR/$(dirname "$rel")"
        rm -f "$APP_DIR/$rel"
        cp -f "$STAGE/$rel" "$APP_DIR/$rel"
      done
      if [ -f "$STAGE/scripts/stream_proxy.py" ]; then
        cp -f "$STAGE/scripts/stream_proxy.py" "$DATA_ROOT/stream_proxy.py"
        chmod 755 "$DATA_ROOT/stream_proxy.py"
      fi
      rm -rf "$STAGE"
      write_state idle "" "已更新到 $NEW_VER" "$NEW_VER"
      log "新版文件已就绪，重启容器加载新版"
      # 杀网关触发容器退出；有 restart 策略会自动拉起（README 安装命令带 --restart）
      for pid in /proc/[0-9]*; do
        [ -r "$pid/cmdline" ] || continue
        _proc_matches "${pid#/proc/}" "auth-gateway.js" && kill "${pid#/proc/}" 2>/dev/null || true
      done
      exit 0
    fi
    log "应用新版 $OLD_VER -> $NEW_VER"
    stop_service
    # 只覆盖暂存里的程序文件，不碰 config/.env/data
    (cd "$STAGE" && find . -type f ! -name '.backup-path' -print0) | while IFS= read -r -d '' rel; do
      rel="${rel#./}"
      mkdir -p "$APP_DIR/$(dirname "$rel")"
      cp -f "$STAGE/$rel" "$APP_DIR/$rel"
    done
    # 流式代理放在 DATA_ROOT（不在 APP_DIR），热更时要单独同步并重启，否则客户拿到的还是旧版代理
    if [ -f "$STAGE/scripts/stream_proxy.py" ]; then
      cp -f "$STAGE/scripts/stream_proxy.py" "$DATA_ROOT/stream_proxy.py"
      chmod 755 "$DATA_ROOT/stream_proxy.py"
      if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 'xiaoman-stream-proxy.service' >/dev/null 2>&1; then
        systemctl restart xiaoman-stream-proxy >/dev/null 2>&1 || true
      fi
    fi
    start_service
    if health_ok; then
      rm -rf "$STAGE"
      write_state idle "" "已更新到 $NEW_VER" "$NEW_VER"
      log "更新成功：$OLD_VER -> $NEW_VER"
    else
      rollback
      die "更新后健康检查失败，已回滚"
    fi
    ;;
  cancel)
    # 必须杀整棵下载进程树：只杀 _download-bg 父进程会留下孤儿 download 子进程
    # （连同它的 curl/watchdog），孤儿继续把进度写回 downloading，锁几秒内就回来
    # ——用户实测「清锁后还是 409」的根因（.48）。
    # 模式里的 [.] 是防自杀：pkill -f 会匹配到执行本命令的 shell 自身命令行。
    pkill -f "update[.]sh _download-bg" 2>/dev/null || true
    pkill -f "update[.]sh download" 2>/dev/null || true
    pkill -f "/tmp/xm-d[l]" 2>/dev/null || true
    # 等 watchdog 走完最后一个周期再删进度文件，防止它把文件写回来
    sleep 1
    rm -rf "$STAGE"; rm -f "$PROGRESS"; write_state idle "" "已取消更新"; log "已取消待应用更新"
    ;;
  progress)
    if [ -f "$PROGRESS" ]; then cat "$PROGRESS"
    else echo '{"status":"idle","total":0,"done":0,"pct":0,"message":""}'; fi
    ;;
  run-all)
    FORCE="${1:-}"
    TMP="$(mktemp -d /tmp/xm-ra.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
    fetch manifest.json "$TMP/manifest.json" || die "拉取 manifest 失败"
    fetch VERSION "$TMP/VERSION" || die "拉取 VERSION 失败"
    NEW_VER="$(tr -d '\r\n' < "$TMP/VERSION")"
    if [ "$NEW_VER" = "$OLD_VER" ] && [ "$FORCE" != "--force" ]; then log "已是最新 $OLD_VER"; exit 0; fi
    bash "$0" download "${ARG_URL:-}" || die "下载阶段失败"
    bash "$0" apply || die "应用阶段失败"
    ;;
  *) die "未知操作：$ACTION（check|check-fast|download|download-async|progress|apply|status|cancel|run-all）" ;;
esac
