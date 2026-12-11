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
# 下载失败时依次尝试的镜像前缀（可被 update.conf 的 XIAOMAN_MIRRORS 覆盖，空格分隔）
XM_MIRRORS="${XIAOMAN_MIRRORS:-https://ghfast.top/ https://gh-proxy.com/}"
read -r -a XM_MIRROR_PREFIXES <<< "$XM_MIRRORS"
[ -d "$APP_DIR" ] || die "程序目录不存在：$APP_DIR"
command -v sha256sum >/dev/null || die "缺少 sha256sum"
command -v node >/dev/null || die "缺少 node（网关已依赖）"

OLD_VER="$(cat "$APP_DIR/VERSION" 2>/dev/null || echo unknown)"
write_state() {
  # $1=pending|idle  $2=new_version  $3=message
  XM_STATE="$STATE" XM_OLD_VER="$OLD_VER" XM_STATUS="$1" XM_PENDING="$2" XM_MSG="$3" node -e '
    const fs=require("fs");
    const o={current:process.env.XM_OLD_VER,status:process.env.XM_STATUS,pending:process.env.XM_PENDING||"",message:process.env.XM_MSG||"",updated_at:new Date().toISOString()};
    fs.writeFileSync(process.env.XM_STATE,JSON.stringify(o,null,2));
  ' 2>/dev/null || true
}

fetch_url() {
  local u="$1" dst="$2"
  if [[ "$u" =~ ^https?:// ]]; then
    curl -fsSL --retry 2 --connect-timeout 15 --max-time 1800 -o "$dst" "$u"
  else
    [ -f "$u" ] || return 1
    cp -f "$u" "$dst"
  fi
}

# 依次尝试候选地址（官方优先，失败换镜像），任一成功即返回
fetch() {
  local rel="$1" dst="$2" src="${XIAOMAN_UPDATE_URL:-}" u
  [ -n "$ARG_URL" ] && src="$ARG_URL"
  mkdir -p "$(dirname "$dst")"
  local -a cands=()
  if [[ "$rel" =~ ^https?:// ]]; then
    # 绝对 URL（如 GitHub Releases 附件）先走镜像，直连兜底
    for u in "${XM_MIRROR_PREFIXES[@]}"; do
      [[ "$u" =~ ^https?:// ]] && cands+=("${u%/}/$rel")
    done
    cands+=("$rel")
  else
    [ -n "$src" ] && [ "$src" != "https://UPDATE_HOST/xiaoman-updates/" ] || return 2
    for u in "${XM_MIRROR_PREFIXES[@]}"; do
      [[ "$u" =~ ^https?:// ]] && cands+=("${u%/}/$rel")
    done
    cands+=("${src%/}/$rel")
  fi
  # 非 GitHub 的目录源（自建静态站）直连即可，不必等镜像失败
  if [[ "$rel" != http* ]] && [[ ! "$src" =~ github ]]; then cands=("${src%/}/$rel"); fi
  for u in "${cands[@]}"; do
    if fetch_url "$u" "$dst"; then return 0; fi
    [ -s "$dst" ] && rm -f "$dst"
  done
  [[ "$rel" != http* ]] && [[ "$src" =~ github ]] && fetch_url "${src%/}/$rel" "$dst"
  return 1
}

# 停服：systemd 服务优先，否则按 pid 文件
stop_service() {
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet xiaoman.service 2>/dev/null; then
    systemctl stop xiaoman.service >/dev/null 2>&1 || true
  else
    for p in daemon magpie gateway; do
      [ -f "$DATA_ROOT/$p.pid" ] && kill "$(cat "$DATA_ROOT/$p.pid")" 2>/dev/null || true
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
filelist() {
  XM_MANIFEST="$1" node -e '
    const fs=require("fs");
    const m=JSON.parse(fs.readFileSync(process.env.XM_MANIFEST,"utf8"));
    for (const f of (m.files||[])) console.log(`${f.path}\t${f.sha256}\t${f.size}\t${f.url||""}\t${(f.mirrors||[]).join(",")}`);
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
      # 候选顺序：manifest 的 url/mirrors → 更新源目录 → 全局镜像前缀
      # 条目自带 mirrors（如 GitHub Releases 的镜像前缀）时优先插到候选最前
      SAVED_MIRRORS=("${XM_MIRROR_PREFIXES[@]}")
      [ -n "$mirrors" ] && XM_MIRROR_PREFIXES=(${mirrors//,/ } "${SAVED_MIRRORS[@]}")
      if [ -n "$furl" ]; then fetch "$furl" "$TMP/new/$rel" || die "下载失败：$rel"
      else fetch "$rel" "$TMP/new/$rel" || die "下载失败：$rel"; fi
      XM_MIRROR_PREFIXES=("${SAVED_MIRRORS[@]}")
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
    start_service
    if health_ok; then
      rm -rf "$STAGE"
      write_state idle "" "已更新到 $NEW_VER"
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
