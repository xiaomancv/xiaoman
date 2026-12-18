#!/usr/bin/env bash
# 小满热更新（两段式）：download 只下载校验并暂存，apply 才停服覆盖重启。
# 前端「关于」页调用：下载 → 客户自己点重启 → 才执行 apply。
# 用法：bash update.sh check | download [url] | apply | status | cancel | run-all [--force]
#   check    只检查有没有新版，输出 UPDATE_AVAILABLE <old> <new> / NO_UPDATE
#   download [url]  下载新版、逐个 SHA256 校验、备份当前程序、暂存；不重启（url 可覆盖更新源）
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
ACTION="${1:-check}"; shift || true
ARG_URL="${1:-}"

log() { echo "[xiaoman-update] $*"; }
die() { echo "[xiaoman-update] 错误：$*" >&2; exit 1; }
[ -f "$CONF" ] && source "$CONF" || true
# 下载失败时依次尝试的镜像前缀（可被 update.conf 的 XIAOMAN_MIRRORS 覆盖，空格分隔）。
# 用 ${VAR-default} 而非 :-：显式设成空串表示强制直连，不能回退到默认镜像（镜像缓存旧 manifest 的坑）。
XM_MIRRORS="${XIAOMAN_MIRRORS-https://ghfast.top/ https://gh-proxy.com/}"
# 本轮已确认不通的镜像前缀（空格分隔），避免每个文件都白等一次超时
XM_MIRROR_DEAD=""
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
    # 停滞检测：连上但不传数据时（raw.githubusercontent 偶发卡死）20 秒无 1KB/s 就放弃，
    # 否则 --max-time 1800 会让整轮下载挂 30 分钟。
    curl -fsSL --retry 1 --connect-timeout 15 --speed-limit 1024 --speed-time 20 --max-time 600 -o "$dst" "$u"
  else
    [ -f "$u" ] || return 1
    cp -f "$u" "$dst"
  fi
}

# 依次尝试候选地址：镜像前缀 + 目标 URL，任一成功即返回。
# filter_test=1 时用 --filter-test 探一个字节，命中即返回，不下载大文件。
# 返回 0=下载成功 1=测试失败（全部 404） 2=没有更新源配置
#
# 镜像前缀可能整个挂掉（域名解析失败/服务下线）。若每个文件都去试一遍死镜像，
# 18 个文件就要白等 18×connect-timeout。所以某个镜像一旦真的下载失败，
# 就把它的前缀记进 XM_MIRROR_DEAD，后续文件直接跳过它——零额外探测开销。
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
    # GitHub 源：镜像前缀要套在完整 URL 前面（https://ghfast.top/<完整url>），不是套在相对路径前
    for u in ${XM_MIRRORS:-}; do
      [[ "$u" =~ ^https?:// ]] || continue
      base="${u%/}"
      case " $XM_MIRROR_DEAD " in *" $base "*) continue;; esac
      cands+=("$base|$target")
    done
    cands+=("|$target")
  fi
  local entry prefix plain
  for entry in "${cands[@]}"; do
    prefix="${entry%%|*}"; plain="${entry#*|}"
    if [ "$filter_test" = 1 ]; then
      code="$(curl -sS --range 0-0 -o /dev/null -w '%{http_code}' --connect-timeout 10 --max-time 60 "$plain" 2>/dev/null || true)"
      case "$code" in 200|206) return 0;; esac
    elif fetch_url "$plain" "$dst"; then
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
        [ -n "$mirrors" ] && XM_MIRRORS="$mirrors $SAVED_MIRRORS"
        if [ -n "$furl" ]; then fetch "$furl" /dev/null 1 || MISSING=$((MISSING+1))
        else fetch "$rel" /dev/null 1 || MISSING=$((MISSING+1)); fi
        XM_MIRRORS="$SAVED_MIRRORS"
      done < "$TMP/filelist"
      [ "$MISSING" -eq 0 ] && echo "FILES_AVAILABLE"
    fi
    ;;
  download)
    TMP="$(mktemp -d /tmp/xm-dl.XXXXXX)"; trap 'rm -rf "$TMP"' EXIT
    fetch manifest.json "$TMP/manifest.json" || die "拉取 manifest 失败"
    fetch VERSION "$TMP/VERSION" || die "拉取 VERSION 失败"
    NEW_VER="$(tr -d '\r\n' < "$TMP/VERSION")"
    [ -s "$TMP/manifest.json" ] || die "manifest 为空"
    filelist "$TMP/manifest.json" > "$TMP/filelist"
    [ -s "$TMP/filelist" ] || die "manifest 里没有文件"
    log "下载版本 $OLD_VER -> $NEW_VER"
    while IFS=$'\t' read -r rel sum size furl mirrors; do
      [ -n "$rel" ] || continue
      case "$rel" in /*|*..*) die "非法路径：$rel";; esac
      # 本地已有同内容文件时直接复用，避免每次热更新重下 52MB 内核。
      # 判定只认 sha256：与清单一致才跳过，不一致照常下载覆盖。
      if [ -s "$APP_DIR/$rel" ] && [ "$(sha256sum "$APP_DIR/$rel" | cut -d' ' -f1)" = "$sum" ]; then
        log "跳过未变文件：$rel"
        mkdir -p "$TMP/new/$(dirname "$rel")"
        cp -f "$APP_DIR/$rel" "$TMP/new/$rel"
        continue
      fi
      # 候选顺序：manifest 的 url/mirrors → 更新源目录 → 全局镜像前缀
      # 条目自带 mirrors（如 GitHub Releases 的镜像前缀）时优先插到候选最前
      SAVED_MIRRORS="$XM_MIRRORS"
      [ -n "$mirrors" ] && XM_MIRRORS="$mirrors $SAVED_MIRRORS"
      if [ -n "$furl" ]; then fetch "$furl" "$TMP/new/$rel" || die "下载失败：$rel"
      else fetch "$rel" "$TMP/new/$rel" || die "下载失败：$rel"; fi
      XM_MIRRORS="$SAVED_MIRRORS"
      got="$(sha256sum "$TMP/new/$rel" | cut -d' ' -f1)"
      [ "$got" = "$sum" ] || die "校验失败：$rel"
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
    log "已暂存到 $STAGE，未重启。备份 $BACKUP"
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
      if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q xiaoman-stream-proxy; then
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
    rm -rf "$STAGE"; write_state idle "" "已取消更新"; log "已取消待应用更新"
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
  *) die "未知操作：$ACTION（check|download|apply|status|cancel|run-all）" ;;
esac
