#!/usr/bin/env bash
# 小满安装后自检脚本
#
# 用法：
#   bash xiaoman-doctor.sh            # 只检查，不改任何东西
#   bash xiaoman-doctor.sh --fix-pid  # 检查并修正错位的 pid 文件
#
# 覆盖：进程、端口、pid 文件、网关登录页、配对状态、模型 API 状态、
#       流式代理、start.sh 已知缺陷、热更新源。
# 退出码：0 全部通过；1 有失败项。

set -u

DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"
APP_DIR="${XIAOMAN_APP_DIR:-$DATA_ROOT/app}"
ZC_HOME="${XIAOMAN_ZC_HOME:-$DATA_ROOT/.zeroclaw}"
# 端口以安装时写下的 .env 为准（安装脚本会自动顺延端口），环境变量优先
[ -f "$DATA_ROOT/.env" ] && . "$DATA_ROOT/.env"
AUTH_GATEWAY_PORT="${AUTH_GATEWAY_PORT:-42717}"
ZEROCLAW_PORT="${ZEROCLAW_PORT:-42617}"
MAGPIE_PORT="${MAGPIE_PORT:-4430}"
SP_PORT="${STREAM_PROXY_PORT:-9801}"
FIX_PID=0

[ "${1:-}" = "--fix-pid" ] && FIX_PID=1

PASS=0
FAIL=0
WARN=0
FAILED_ITEMS=()

ok()   { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); FAILED_ITEMS+=("$1"); printf '  \033[31m✗\033[0m %s\n' "$1"; }
warn() { WARN=$((WARN+1)); printf '  \033[33m!\033[0m %s\n' "$1"; }
info() { printf '  → %s\n' "$1"; }
head_() { printf '\n\033[1m%s\033[0m\n' "$1"; }

printf '\033[1m小满安装自检\033[0m  数据目录 %s\n' "$DATA_ROOT"

# ---------- 1. 进程 ----------
head_ "1. 进程"
for name in daemon magpie gateway; do
  case $name in
    daemon)  pat="zeroclaw"; label="内核 zeroclaw" ;;
    magpie)  pat="bin/magpie"; label="magpie" ;;
    gateway) pat="auth-gateway"; label="登录网关" ;;
  esac
  if pgrep -f "$pat" >/dev/null 2>&1; then
    ok "$label 在运行"
  else
    bad "$label 没在运行"
  fi
done

# ---------- 2. 端口 ----------
head_ "2. 端口"
check_port() {
  local port="$1" label="$2"
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -E "[:.]${port}\$" >/dev/null; then
    ok "$label 监听 $port"
  else
    bad "$label 未监听 $port"
  fi
}
check_port "$ZEROCLAW_PORT" "内核"
check_port "$AUTH_GATEWAY_PORT" "登录网关"
check_port "$MAGPIE_PORT" "magpie"

# ---------- 3. pid 文件 ----------
head_ "3. pid 文件"
for name in daemon magpie gateway; do
  f="$DATA_ROOT/$name.pid"
  if [ ! -f "$f" ]; then
    bad "$name.pid 不存在"
    continue
  fi
  pid=$(cat "$f" 2>/dev/null | tr -d '[:space:]')
  if [ -z "$pid" ]; then
    bad "$name.pid 是空的"
  elif [ ! -d "/proc/$pid" ]; then
    bad "$name.pid 指向 $pid，但该进程不存在（pid 文件错位）"
    if [ "$FIX_PID" = "1" ]; then
      case $name in
        daemon)  pat="zeroclaw --config-dir" ;;
        magpie)  pat="bin/magpie web" ;;
        gateway) pat="auth-gateway.js" ;;
      esac
      real=$(pgrep -f "$pat" | head -1)
      if [ -n "$real" ]; then
        echo "$real" > "$f"
        ok "$name.pid 已修正为 $real"
      else
        warn "$name.pid 修正失败：找不到真实进程，请重启服务"
      fi
    else
      info "加 --fix-pid 可自动修正"
    fi
  else
    ok "$name.pid = $pid（进程存在）"
  fi
done

# ---------- 4. 网关可访问 ----------
head_ "4. 登录网关"
gw_status=$(curl -s --max-time 10 "http://127.0.0.1:${AUTH_GATEWAY_PORT}/auth/status" 2>/dev/null)
if [ -n "$gw_status" ]; then
  ok "网关 /auth/status 可访问"
  case "$gw_status" in
    *'"configured":true'*)  ok "已设置登录密码" ;;
    *'"configured":false'*)
      warn "还没设置登录密码（控制台会要求填安装码 + 设密码）"
      ;;
    *) warn "网关返回异常：$gw_status" ;;
  esac
else
  bad "网关 /auth/status 无法访问"
fi

# 安装码：首次进控制台设密码要填它。没生成的话客户手里没码可用。
SETUP_CODE_FILE="$DATA_ROOT/auth-gateway/setup-code.json"
if [ -f "$SETUP_CODE_FILE" ]; then
  setup_code=$(grep -oE '"code"[[:space:]]*:[[:space:]]*"[A-Za-z0-9]+"' "$SETUP_CODE_FILE" 2>/dev/null | head -1 | sed 's/.*"\([A-Za-z0-9]\{6,\}\)".*/\1/')
  if [ -n "$setup_code" ]; then
    ok "安装码已生成：$setup_code"
  else
    warn "setup-code.json 内容异常，无法读出安装码"
  fi
else
  warn "还没有安装码（网关启动后会生成）——首次进控制台需要它"
fi

if curl -s --max-time 10 "http://127.0.0.1:${AUTH_GATEWAY_PORT}/" 2>/dev/null | grep -q "小满控制台"; then
  ok "控制台页面正常"
else
  bad "控制台页面打不开"
fi

# ---------- 5. 模型 API 状态 ----------
head_ "5. 模型 API"
CFG="$ZC_HOME/config.toml"
if [ -f "$CFG" ]; then
  total=$(grep -c '^\[providers\.models\.' "$CFG" 2>/dev/null || echo 0)
  # 数已填 api_key 的 provider 段：每个 [providers.models.X] 段里找非空 api_key
  # 用 awk 逐段扫描，客户机不一定有 python3
  withkey=$(awk '
    /^\[providers\.models\./ { inblk=1; has=0 }
    inblk && /api_key[[:space:]]*=[[:space:]]*"[^"]+/ { has=1 }
    inblk && /^\[/ && !/^\[providers\.models\./ { if (has) n++; inblk=0; has=0 }
    END { if (inblk && has) n++; print n+0 }
  ' "$CFG" 2>/dev/null || echo 0)
  ok "config.toml 存在，共 $total 个 provider 段"
  if [ "${withkey:-0}" -gt 0 ] 2>/dev/null; then
    ok "$withkey 个 provider 已填 api_key"
  else
    warn "还没有任何 provider 填 api_key —— 去控制台「模型」页填写，否则对话会报 credentials_missing"
  fi
else
  bad "找不到 $CFG"
fi

# ---------- 5b. 通道编译情况 ----------
head_ "6. 通道（仅编译进内核的才能用）"
if [ -x "$APP_DIR/bin/zeroclaw" ]; then
  compiled=$(strings "$APP_DIR/bin/zeroclaw" 2>/dev/null | grep -oE 'channel-(qq|wechat|telegram|lark|dingtalk|wecom|slack|discord|matrix|signal|imessage|mattermost|whatsapp|email|mqtt)' | sort -u | sed 's/channel-//' | tr '\n' ' ')
  if [ -n "$compiled" ]; then
    ok "已编译通道: $compiled"
  fi
  for ch in qq wechat telegram lark dingtalk wecom slack discord; do
    if echo "$compiled" | grep -qw "$ch"; then
      :
    else
      case $ch in
        qq) warn "QQ 未编译进内核 —— 需在控制台「插件」页安装 QQ 插件后使用" ;;
        *) warn "$ch 未编译进内核（可选，需要时用 --preset full 重编译）" ;;
      esac
    fi
  done
fi

# ---------- 7. 流式代理 ----------
head_ "7. 流式代理（openminds 类上游必需）"
if [ -f "$DATA_ROOT/stream_proxy.py" ]; then
  ok "stream_proxy.py 存在"
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -E "[:.]${SP_PORT}\$" >/dev/null; then
    ok "流式代理监听 127.0.0.1:$SP_PORT"
  else
    # 没监听可能是因为服务默认 disabled（只填官方 API 的客户用不上）
    if systemctl is-enabled --quiet xiaoman-stream-proxy 2>/dev/null; then
      bad "流式代理已启用但没监听 $SP_PORT —— 用只收流式的上游（openminds）会报 stream_required"
      info "可执行：systemctl restart xiaoman-stream-proxy"
    else
      warn "流式代理未启用（默认关闭）—— 若模型上游是 openminds 这类只收流式的，执行 systemctl enable --now xiaoman-stream-proxy"
    fi
  fi
  if grep -q "127.0.0.1:${SP_PORT}" "$CFG" 2>/dev/null; then
    ok "provider 已指向流式代理"
  else
    warn "provider 没指向 127.0.0.1:$SP_PORT —— 用只收流式的上游时必须指过去"
  fi
else
  warn "没有 stream_proxy.py（用只收流式的上游才需要）"
fi

# ---------- 8. start.sh 已知缺陷 ----------
head_ "8. start.sh 语法"
SH="$DATA_ROOT/start.sh"
if [ -f "$SH" ]; then
  if grep -q "tr '\\\\\\\\0'" "$SH" 2>/dev/null; then
    bad "start.sh 里 tr 的 null 转义写错了（\\\\0）—— 会刷 'ignored null byte' 警告"
    info "正确写法：tr '\\0' '\\n'"
  else
    ok "start.sh 的 tr 转义正确"
  fi
  if bash -n "$SH" 2>/dev/null; then
    ok "start.sh 语法正确"
  else
    bad "start.sh 有语法错误"
  fi
else
  bad "找不到 $SH"
fi

# ---------- 9. 热更新源 ----------
head_ "9. 热更新源"
if [ -f "$DATA_ROOT/update.conf" ]; then
  url=$(grep -oE 'XIAOMAN_UPDATE_URL="[^"]*"' "$DATA_ROOT/update.conf" | head -1 | cut -d'"' -f2)
  if [ -n "$url" ]; then
    ok "更新源 $url"
    if curl -fsSL --max-time 20 "$url/VERSION" >/dev/null 2>&1; then
      ok "更新源可访问"
    else
      warn "更新源暂时探不通（网络或源站问题，不影响本地使用）"
    fi
  else
    warn "update.conf 里没有 XIAOMAN_UPDATE_URL"
  fi
else
  warn "没有 update.conf"
fi

# ---------- 10. 磁盘 ----------
head_ "10. 磁盘"
used=$(df -h "$DATA_ROOT" 2>/dev/null | awk 'NR==2{print $5}' | tr -d '%')
if [ -n "$used" ] && [ "$used" -lt 85 ] 2>/dev/null; then
  ok "磁盘占用 ${used}%"
elif [ -n "$used" ]; then
  warn "磁盘占用 ${used}%，接近写满"
else
  warn "读不到磁盘占用"
fi

# ---------- 11. systemd 托管状态 ----------
head_ "11. systemd"
if command -v systemctl >/dev/null 2>&1; then
  if systemctl list-unit-files 'xiaoman.service' >/dev/null 2>&1; then
    if systemctl is-enabled --quiet xiaoman.service 2>/dev/null; then
      ok "xiaoman.service 已设开机自启"
    else
      warn "xiaoman.service 没设开机自启 —— 执行 systemctl enable xiaoman.service"
    fi
    if systemctl is-active --quiet xiaoman.service 2>/dev/null; then
      ok "xiaoman.service 在运行（systemd 托管中）"
    else
      # 老版本安装时 install.sh 直接 bash start.sh 起进程，绕过了 systemd，
      # 于是 status 显示 inactive (dead) 但进程其实活着——客户看 status 会以为服务坏了。
      # 这里要说清到底是「服务真没跑」还是「活着但 systemd 不知情」。
      if pgrep -f "auth-gateway.js" >/dev/null 2>&1 && pgrep -f "zeroclaw" >/dev/null 2>&1; then
        warn "xiaoman.service 显示 inactive，但进程都在跑（旧版安装方式，systemd 不知情）"
        info "不影响使用。要让 systemd 接管（崩溃自动重启、status 如实显示），执行：systemctl enable --now xiaoman.service"
      else
        bad "xiaoman.service 没在运行 —— 执行 systemctl restart xiaoman.service"
      fi
    fi
  else
    warn "没有 xiaoman.service 单元 —— 执行 systemctl enable --now xiaoman.service 让 systemd 接管"
  fi
  if systemctl list-unit-files 'xiaoman-stream-proxy.service' >/dev/null 2>&1; then
    if systemctl is-enabled --quiet xiaoman-stream-proxy 2>/dev/null; then
      ok "xiaoman-stream-proxy.service 已启用"
    else
      ok "xiaoman-stream-proxy.service 已注册（默认未启用，用 openminds 类上游时再启用）"
    fi
  else
    info "没有 xiaoman-stream-proxy.service（正常，只有 openminds 类上游才需要）"
  fi
else
  info "这台机器没有 systemd（用 cron 开机自启）"
fi

# ---------- 汇总 ----------
printf '\n\033[1m汇总\033[0m  通过 %d  警告 %d  失败 %d\n' "$PASS" "$WARN" "$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '\033[31m失败项：\033[0m\n'
  for it in "${FAILED_ITEMS[@]}"; do printf '  - %s\n' "$it"; done
  printf '\n排查顺序建议：先 systemctl status xiaoman.service 看日志，再看 %s/logs/ 下的 daemon.out / gateway.out。\n' "$DATA_ROOT"
  exit 1
fi
if [ "$WARN" -gt 0 ]; then
  printf '\n有 %d 项提醒，不影响运行。\n' "$WARN"
fi
exit 0
