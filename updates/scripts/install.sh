#!/usr/bin/env bash
# 小满一键安装脚本（傻瓜式）
# 用法：tar xzf xiaoman-installer.tar.gz && cd xiaoman-installer && sudo bash scripts/install.sh
# 幂等：可重复运行；已有配置不覆盖；端口占用自动顺延；开机自启 systemd/cron 二选一。
# 程序装到固定 APP_DIR（默认 /opt/xiaoman/app），数据留在 DATA_ROOT，热更新只动程序目录。
# 搬家兼容：所有路径/端口可 env 覆盖，默认值等于标准部署。
set -euo pipefail

SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"
APP_DIR="${XIAOMAN_APP_DIR:-$DATA_ROOT/app}"
ZC_HOME="${XIAOMAN_ZC_HOME:-$DATA_ROOT/.zeroclaw}"
ZC_PORT_BASE="${ZEROCLAW_PORT:-42617}"
GW_PORT_BASE="${AUTH_GATEWAY_PORT:-42717}"
MAGPIE_PORT_BASE="${MAGPIE_PORT:-4430}"
SP_PORT_BASE="${STREAM_PROXY_PORT:-9801}"
SP_UPSTREAM="${PROXY_UPSTREAM:-https://openminds.one}"
BIND_HOST="${XIAOMAN_BIND_HOST:-0.0.0.0}"
SERVICE_USER="${XIAOMAN_USER:-root}"
AUTO_START="${XIAOMAN_AUTOSTART:-1}"
# 双源：优先用调用方传入的 XIAOMAN_UPDATE_URL；否则探测 gitee/github，从哪边通就写哪边
DEFAULT_UPDATE_URL="https://gitee.com/ikyz/xiaoman/raw/main/updates"
GITEE_UPDATE_URL="https://gitee.com/ikyz/xiaoman/raw/main/updates"
GITHUB_UPDATE_URL="https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates"
detect_update_url() {
  local cand
  case "${XM_SOURCE:-auto}" in
    gitee) echo "$GITEE_UPDATE_URL"; return 0 ;;
    github) echo "$GITHUB_UPDATE_URL"; return 0 ;;
  esac
  for cand in "$GITEE_UPDATE_URL" "$GITHUB_UPDATE_URL"; do
    if curl -fsSL --noproxy '*' --connect-timeout 6 --max-time 15 -o /dev/null "${cand}/VERSION" 2>/dev/null; then
      echo "$cand"; return 0
    fi
  done
  echo "$DEFAULT_UPDATE_URL"
}
if [ -n "${XIAOMAN_UPDATE_URL:-}" ] && [ "${XIAOMAN_UPDATE_URL}" != "https://UPDATE_HOST/xiaoman-updates/" ]; then
  UPDATE_URL="${XIAOMAN_UPDATE_URL}"
else
  UPDATE_URL="$(detect_update_url)"
fi

log() { echo "[xiaoman] $*"; }
die() { echo "[xiaoman] 错误：$*" >&2; exit 1; }

detect_server_ip() {
  local ip=""
  for u in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
    ip="$(curl -fsSL --noproxy '*' --connect-timeout 3 --max-time 6 "$u" 2>/dev/null | tr -d '[:space:]')" || continue
    [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] && { echo "$ip"; return 0; }
  done
  ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] && { echo "$ip"; return 0; }
  ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '/src/{print $NF; exit}')"
  [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] && echo "$ip"
}

[ "$(id -u)" -eq 0 ] || die "请用 root 运行（sudo bash scripts/install.sh）"
[ -x "$SOURCE_DIR/bin/zeroclaw" ] || die "缺少 bin/zeroclaw，安装包不完整"
[ -x "$SOURCE_DIR/bin/magpie" ] || die "缺少 bin/magpie，安装包不完整"
command -v sha256sum >/dev/null || die "缺少 sha256sum"

mkdir -p "$DATA_ROOT" "$ZC_HOME" "$DATA_ROOT/auth-gateway" "$DATA_ROOT/logs"
chmod 700 "$DATA_ROOT/auth-gateway" "$ZC_HOME"

# ---------- 1. 安装依赖（Node >= 18、magpie 运行库） ----------
install_deps() {
  local need_apt=0
  if command -v node >/dev/null 2>&1; then
    local v; v="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
    if [ "$v" -ge 18 ] 2>/dev/null; then
      log "Node 已就绪：$(node --version)"
    else
      log "Node 版本过低（$v），将安装 Node 20"; need_apt=1
    fi
  else
    log "未检测到 Node，将安装 Node 20"; need_apt=1
  fi
  local missing=""
  # 用 grep -F 不用 grep -q：-q 匹配到就提前关管道，ldconfig 输出超过管道缓冲时收 SIGPIPE 退 141，
  # pipefail 下判定恒为假 → 明明装了库也报「缺少运行库」，白跑一轮 apt。
  for lib in libwayland-client.so.0 libgtk-3.so.0 libgdk-3.so.0 libwebkit2gtk-4.1.so.0 \
             libjavascriptcoregtk-4.1.so.0 libsoup-3.0.so.0 libX11.so.6; do
    ldconfig -p 2>/dev/null | grep -F "$lib" >/dev/null || missing="$missing $lib"
  done
  if [ -n "$missing" ]; then log "缺少 magpie 运行库：$missing"; need_apt=1
  else log "magpie 运行库齐全"; fi

  [ "$need_apt" -eq 1 ] || return 0
  command -v apt-get >/dev/null || die "当前系统无 apt-get，请手动安装 Node>=18 与 GTK/WebKit 运行库后重试"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  local pkgs=""
  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 18 ] 2>/dev/null; then
    pkgs="$pkgs nodejs npm"
  fi
  local gtk_pkg="libgtk-3-0"
  local cand; cand="$(apt-cache policy libgtk-3-0t64 2>/dev/null | awk '/Candidate:/{print $2}')"
  [ -n "$cand" ] && [ "$cand" != "(none)" ] && gtk_pkg="libgtk-3-0t64"
  pkgs="$pkgs $gtk_pkg libwebkit2gtk-4.1-0 libwayland-client0 libx11-6"
  log "apt 安装：$pkgs"
  apt-get install -y -qq $pkgs
  if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -lt 18 ] 2>/dev/null; then
    log "仓库 Node 过低，改用 NodeSource Node 20"
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y -qq nodejs
  fi
  command -v node >/dev/null || die "Node 安装失败"
  log "Node 就绪：$(node --version)"
}
install_deps

# ---------- 2. 停掉旧实例（幂等重装：覆盖二进制前必须先停进程，否则 Text file busy） ----------
stop_running() {
  command -v pkill >/dev/null 2>&1 || return 0
  # 判定单元存在要靠 systemctl 自己的退出码，不能用「list-unit-files | grep -q」：
  # grep -q 一匹配就提前关管道，systemctl 收到 SIGPIPE 退 141，pipefail 下判定恒为假，
  # 于是 stop/restart 分支永远进不去，服务只能靠裸跑 start.sh 撑着（status 显示 inactive）。
  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 'xiaoman.service' >/dev/null 2>&1; then
    log "停止旧服务 xiaoman.service…"
    systemctl stop xiaoman.service >/dev/null 2>&1 || true
  fi
  for pf in daemon magpie gateway; do
    [ -f "$DATA_ROOT/$pf.pid" ] && kill "$(cat "$DATA_ROOT/$pf.pid")" 2>/dev/null || true
  done
  pkill -f '[b]in/zeroclaw' 2>/dev/null || true
  pkill -f '[b]in/magpie' 2>/dev/null || true
  pkill -f '[g]ateway/auth-gateway.js' 2>/dev/null || true
  pkill -f '[s]tart.sh --serve' 2>/dev/null || true
  sleep 2
}
stop_running

# ---------- 3. 端口自动分配 ----------
pick_port() {
  local base=$1 used=$2 p
  for i in $(seq 0 100); do
    p=$((base + i))
    if ! echo "$used" | grep -qw "$p" && ! (ss -ltn 2>/dev/null | awk '{print $4}' | grep ":$p\$" >/dev/null); then
      echo "$p"; return 0
    fi
  done
  die "端口 $base 起连续 100 个都被占用"
}
USED=""
ZC_PORT="$(pick_port "$ZC_PORT_BASE" "$USED")"; USED="$USED $ZC_PORT"
MAGPIE_PORT="$(pick_port "$MAGPIE_PORT_BASE" "$USED")"; USED="$USED $MAGPIE_PORT"
GW_PORT="$(pick_port "$GW_PORT_BASE" "$USED")"; USED="$USED $GW_PORT"
SP_PORT="$(pick_port "$SP_PORT_BASE" "$USED")"; USED="$USED $SP_PORT"
log "端口分配：内核=$ZC_PORT magpie=$MAGPIE_PORT 网关=$GW_PORT 流式代理=$SP_PORT"

if [ ! -s "$DATA_ROOT/.env" ]; then
  MAGPIE_KEY="$(openssl rand -hex 24 2>/dev/null || tr -dc 'a-f0-9' </dev/urandom | head -c 48)"
  cat > "$DATA_ROOT/.env" <<EOF
export XIAOMAN_DATA_ROOT="$DATA_ROOT"
export XIAOMAN_APP_DIR="$APP_DIR"
export XIAOMAN_ZC_HOME="$ZC_HOME"
export ZEROCLAW_PORT="$ZC_PORT"
export MAGPIE_PORT="$MAGPIE_PORT"
export AUTH_GATEWAY_PORT="$GW_PORT"
export XIAOMAN_BIND_HOST="$BIND_HOST"
export MAGPIE_WEB_KEY="$MAGPIE_KEY"
export STREAM_PROXY_PORT="$SP_PORT"
export HOME="$DATA_ROOT"
EOF
  chmod 600 "$DATA_ROOT/.env"
else
  log "已保留现有 .env（端口/密钥不覆盖）"
  # 旧版本安装的机器没有 STREAM_PROXY_PORT，补上（不改其他端口）
  if ! grep -q '^export STREAM_PROXY_PORT=' "$DATA_ROOT/.env"; then
    printf 'export STREAM_PROXY_PORT="%s"\n' "$SP_PORT" >> "$DATA_ROOT/.env"
    log "已补写 STREAM_PROXY_PORT=$SP_PORT"
  fi
fi

# ---------- 3. 程序目录（固定位置，热更新只动这里） ----------
if [ -d "$APP_DIR" ] && [ ! -f "$APP_DIR/.xiaoman-installed" ]; then
  BACKUP="$DATA_ROOT/app-preinstall-$(date +%Y%m%d-%H%M%S)"
  mv "$APP_DIR" "$BACKUP"
  log "原目录非小满程序，已备份到 $BACKUP"
fi
mkdir -p "$APP_DIR"
# 原地重跑安装时 SOURCE_DIR 就是 APP_DIR，此时 cp 自己拷给自己会报
# "are the same file"，set -e 会把脚本在这里中断——后面的 systemd 启动段
# 根本执行不到，装完服务状态显示 inactive (dead) 而进程却活着。
# 所以源目标同一个目录时跳过复制。
copy_tree() {
  local rel="$1"
  [ "$SOURCE_DIR" = "$APP_DIR" ] && return 0
  [ -d "$SOURCE_DIR/$rel" ] || return 0
  mkdir -p "$APP_DIR/$rel"
  cp -a "$SOURCE_DIR/$rel/." "$APP_DIR/$rel/"
}
copy_tree bin
copy_tree gateway
copy_tree web
copy_tree scripts
[ "$SOURCE_DIR" = "$APP_DIR" ] || cp -f "$SOURCE_DIR/config.toml.example" "$APP_DIR"/ 2>/dev/null || true
[ "$SOURCE_DIR" = "$APP_DIR" ] || { [ -f "$SOURCE_DIR/VERSION" ] && cp -f "$SOURCE_DIR/VERSION" "$APP_DIR"/; } || true
touch "$APP_DIR/.xiaoman-installed"

# 流式代理：只收流式的上游（openminds 类）必需。放到 DATA_ROOT 而非 APP_DIR，
# 因为热更新会整体替换 APP_DIR，放在里面会被覆盖掉。
if [ -f "$SOURCE_DIR/scripts/stream_proxy.py" ]; then
  cp -f "$SOURCE_DIR/scripts/stream_proxy.py" "$DATA_ROOT/stream_proxy.py"
  chmod 755 "$DATA_ROOT/stream_proxy.py"
fi

# 更新源配置（客户可改；默认随包里的 UPDATE_URL 决定，从哪边装就写哪边）
if [ ! -s "$DATA_ROOT/update.conf" ]; then
  cat > "$DATA_ROOT/update.conf" <<EOF
# 小满热更新源：一个目录 URL，里面放 manifest.json 和增量包
# GitHub: https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates/
# Gitee:  https://gitee.com/ikyz/xiaoman/raw/main/updates/
XIAOMAN_UPDATE_URL="${UPDATE_URL%/}/"
# 大文件（内核/magpie）从 GitHub Releases 下载慢时，按顺序尝试这些镜像前缀（空格分隔）
# 镜像会时不时抽风：热更新时脚本会先测速重排这批前缀，慢的自动踢掉。
# ghfast.top 已停止解析（2026-12-18），换成 gh-proxy.net。
XIAOMAN_MIRRORS="https://gh-proxy.com/ https://ghproxy.net/ https://ghproxy.cfd/ https://gh-proxy.net/"
EOF
  chmod 600 "$DATA_ROOT/update.conf"
  log "热更新源：${UPDATE_URL%/}/"
fi

# ---------- 4. 配置（首次生成，不覆盖已有） ----------
WEB_DEST="$APP_DIR/web"
CFG="$ZC_HOME/config.toml"
if [ ! -f "$CFG" ]; then
  sed "s#__WEB_DIST_DIR__#$WEB_DEST#" "$APP_DIR/config.toml.example" > "$CFG"
  sed -i "s/^port = 42617$/port = $ZC_PORT/" "$CFG"
  chmod 600 "$CFG"
  log "已生成配置 $CFG（模型 API 留空，装完去设置页填）"
else
  log "配置已存在，保留：$CFG"
fi

# ---------- 5. 启动脚本（供 start/restart/update 复用） ----------
# 两种模式：
#   start.sh           一次性后台启动，起完就退出（给无 systemd 的环境用）
#   start.sh --serve   常驻守护，三个进程任一挂掉自动拉起，自身不退出
#                      （systemd 用 Type=simple 托管这个模式，
#                        systemctl status 才能显示 active (running)）
# 之前是 Type=forking + RemainAfterExit=yes：systemd 只等 start.sh 跑完就认为
# 服务结束了，于是 status 显示 inactive (dead)，客户以为服务坏了，其实进程活着。
START="$DATA_ROOT/start.sh"
cat > "$START" <<EOF
#!/usr/bin/env bash
set -u
source "$DATA_ROOT/.env"
LOG="$DATA_ROOT/logs"; mkdir -p "\$LOG"
APP="$APP_DIR"
cd "\$APP"

# setsid 会立刻 fork 并让原进程退出，\$! 记下的是 setsid 的进程号，不是真进程。
# pid 文件记错会让热更 apply 的 stop_service 杀不掉旧进程，新进程因抢不到
# config state 锁起不来（"another ZeroClaw process owns the config state"）。
# 所以按 /proc/<pid>/cmdline 精确抓真进程号。
# 必须排除 shell 包装进程（cmdline 首段是 bash/sh/dash/zsh/ash）：否则调用方
# 的命令行里只要出现同样的字符串，就会匹配到自己，把自己 kill 掉。
_proc_matches() {
  local pid="\$1" needle="\$2" first
  first="\$(tr '\\0' '\\n' < "/proc/\$pid/cmdline" 2>/dev/null | head -1)"
  case "\$first" in
    bash|sh|dash|zsh|ash|setsid|nohup|env|timeout|"") return 1;;
  esac
  tr '\\0' ' ' < "/proc/\$pid/cmdline" 2>/dev/null | grep -qF -- "\$needle"
}

capture_pid() {
  local pid_file="\$1" needle="\$2" pid="" p
  for _ in \$(seq 1 30); do
    for p in /proc/[0-9]*; do
      [ -r "\$p/cmdline" ] || continue
      if _proc_matches "\${p#/proc/}" "\$needle"; then
        pid="\${p#/proc/}"; break
      fi
    done
    [ -n "\$pid" ] && break
    sleep 0.5
  done
  if [ -n "\$pid" ]; then
    echo "\$pid" > "\$pid_file"
  else
    echo "[xiaoman] 警告：未匹配到真进程（\$needle）" >&2
  fi
}

# 进程是否还活着：pid 文件 + 命令行双重判断。
# 只看 /proc/<pid> 存在会被 pid 复用骗过去（pid 分配器会回收旧号）。
alive() {
  local pid_file="\$1" needle="\$2" pid
  pid="\$(tr -d '[:space:]' < "\$pid_file" 2>/dev/null || true)"
  [ -n "\$pid" ] && [ -d "/proc/\$pid" ] || return 1
  _proc_matches "\$pid" "\$needle"
}

start_daemon() {
  HOME="\$HOME" setsid nohup ./bin/zeroclaw --config-dir "$ZC_HOME" daemon --port "\$ZEROCLAW_PORT" --host 127.0.0.1 > "\$LOG/daemon.out" 2>&1 < /dev/null &
  capture_pid "$DATA_ROOT/daemon.pid" "daemon --port"
}

start_magpie() {
  HOME="\$HOME" MAGPIE_WEB_KEY="\$MAGPIE_WEB_KEY" nohup ./bin/magpie web --no-open --addr "127.0.0.1:\$MAGPIE_PORT" > "\$LOG/magpie.out" 2>&1 < /dev/null &
  capture_pid "$DATA_ROOT/magpie.pid" "magpie web"
}

start_gateway() {
  HOME="\$HOME" MAGPIE_HOST=127.0.0.1 MAGPIE_PORT="\$MAGPIE_PORT" MAGPIE_PASSTHROUGH=1 \\
    AUTH_GATEWAY_PORT="\$AUTH_GATEWAY_PORT" ZEROCLAW_HOST=127.0.0.1 ZEROCLAW_PORT="\$ZEROCLAW_PORT" \\
    AUTH_GATEWAY_DATA="$DATA_ROOT/auth-gateway" ZC_HOME="$ZC_HOME" \\
    MAGPIE_CLI="\$APP/bin/magpie" MAGPIE_CONFIG_DIR="\$HOME/.config/magpie" \\
    setsid nohup node gateway/auth-gateway.js > "\$LOG/gateway.out" 2>&1 < /dev/null &
  capture_pid "$DATA_ROOT/gateway.pid" "auth-gateway.js"
}

if [ "\${1:-}" = "--serve" ]; then
  # 常驻守护：三个进程任一挂掉就拉起来，自身不退出。
  # restart-kernel.sh 会自己重起内核并留下标记，这时不要抢着再拉一个，
  # 否则两个内核抢 config state 锁，谁都起不来。
  trap 'kill "\$(cat "$DATA_ROOT/daemon.pid" 2>/dev/null)" 2>/dev/null; kill "\$(cat "$DATA_ROOT/magpie.pid" 2>/dev/null)" 2>/dev/null; kill "\$(cat "$DATA_ROOT/gateway.pid" 2>/dev/null)" 2>/dev/null; exit 0' TERM INT
  start_daemon
  sleep 3
  start_magpie
  sleep 2
  start_gateway
  while true; do
    sleep 3
    if [ -f "$DATA_ROOT/.kernel-manual-restart" ]; then
      rm -f "$DATA_ROOT/.kernel-manual-restart"
      sleep 2
    elif ! alive "$DATA_ROOT/daemon.pid" "daemon --port"; then
      echo "[xiaoman] 内核进程不在了，重新拉起" >> "\$LOG/supervise.log"
      start_daemon
      sleep 3
    fi
    if ! alive "$DATA_ROOT/magpie.pid" "magpie web"; then
      echo "[xiaoman] magpie 进程不在了，重新拉起" >> "\$LOG/supervise.log"
      start_magpie
      sleep 2
    fi
    if ! alive "$DATA_ROOT/gateway.pid" "auth-gateway.js"; then
      echo "[xiaoman] 登录网关不在了，重新拉起" >> "\$LOG/supervise.log"
      start_gateway
    fi
  done
else
  start_daemon
  sleep 3
  start_magpie
  sleep 2
  start_gateway
  echo "[xiaoman] started: kernel=\$ZEROCLAW_PORT magpie=\$MAGPIE_PORT gateway=\$AUTH_GATEWAY_PORT"
fi
EOF
chmod +x "$START"
chmod +x "$APP_DIR/scripts/update.sh" "$APP_DIR/scripts/make-manifest.sh" "$APP_DIR/scripts/restart-kernel.sh" 2>/dev/null || true
# 全局热更新命令入口
cat > /usr/local/bin/xiaoman-update <<EOF
#!/usr/bin/env bash
exec bash "$APP_DIR/scripts/update.sh" "\$@"
EOF
chmod +x /usr/local/bin/xiaoman-update

# ---------- 5b. 安装后自检脚本 ----------
# 客户独自装完最常见的问题：进程没起、端口没监听、pid 文件错位、模型密钥没填。
# 给一条命令让客户自己判断装好没有，不用回头找开发者。
if [ -f "$APP_DIR/scripts/xiaoman-doctor.sh" ]; then
  chmod +x "$APP_DIR/scripts/xiaoman-doctor.sh" 2>/dev/null || true
  cat > /usr/local/bin/xiaoman-doctor <<EOF
#!/usr/bin/env bash
exec bash "$APP_DIR/scripts/xiaoman-doctor.sh" "\$@"
EOF
  chmod +x /usr/local/bin/xiaoman-doctor
fi

# ---------- 5c. 流式代理 systemd 单元（默认不启用） ----------
# 只收流式的上游（openminds 类）需要它；用官方 OpenAI/DeepSeek 兼容接口的客户用不上，
# 装了也只占一个空闲端口，所以单元装好但默认 disabled，客户填了这类上游再 enable。
if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ] && [ -f "$DATA_ROOT/stream_proxy.py" ]; then
  # 记录重装前的启用/运行状态：重装不能把客户正在用的代理停掉，
  # 但全新安装（之前没这服务）就该保持未启用。
  SP_WAS_ENABLED=0; SP_WAS_ACTIVE=0
  if systemctl list-unit-files 'xiaoman-stream-proxy.service' >/dev/null 2>&1; then
    systemctl is-enabled --quiet xiaoman-stream-proxy 2>/dev/null && SP_WAS_ENABLED=1
    systemctl is-active --quiet xiaoman-stream-proxy 2>/dev/null && SP_WAS_ACTIVE=1
  fi
  PY_BIN="$(command -v python3 || echo /usr/bin/python3)"
  cat > /etc/systemd/system/xiaoman-stream-proxy.service <<EOF
[Unit]
Description=XiaoMan Stream Proxy (openminds 类上游需要)
After=network-online.target
[Service]
Type=simple
User=$SERVICE_USER
Environment=PROXY_PORT=$SP_PORT
Environment=PROXY_UPSTREAM=$SP_UPSTREAM
WorkingDirectory=$DATA_ROOT
ExecStart=$PY_BIN $DATA_ROOT/stream_proxy.py
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload >/dev/null 2>&1 || true
  if [ "$SP_WAS_ACTIVE" = "1" ]; then
    # 之前在跑：单元路径变了要重启才生效，启用状态保持不变
    systemctl restart xiaoman-stream-proxy >/dev/null 2>&1 || true
    [ "$SP_WAS_ENABLED" = "1" ] && systemctl enable xiaoman-stream-proxy >/dev/null 2>&1 || true
    log "xiaoman-stream-proxy.service 沿用之前的启用状态，已重启加载新配置"
  else
    # 全新安装或之前没在跑：只注册不启动，客户填了 openminds 类上游再 enable
    systemctl disable xiaoman-stream-proxy >/dev/null 2>&1 || true
    log "已注册 xiaoman-stream-proxy.service（默认未启用；填 openminds 类上游后执行 systemctl enable --now xiaoman-stream-proxy）"
  fi
fi

# ---------- 6. 开机自启 ----------
if [ "$AUTO_START" = "1" ]; then
  if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
    # Type=simple + 常驻守护（start.sh --serve）。
    # 之前用 Type=forking + RemainAfterExit=yes：systemd 等 start.sh 跑完就认为
    # 服务结束了，status 显示 inactive (dead)，客户以为服务坏了，其实进程活着。
    # 现在 start.sh --serve 自身不退出，systemd 能真实反映服务状态，挂了会自动重启。
    cat > /etc/systemd/system/xiaoman.service <<EOF
[Unit]
Description=XiaoMan Agent
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=$SERVICE_USER
WorkingDirectory=$APP_DIR
ExecStart=$START --serve
Restart=always
RestartSec=5
TimeoutStopSec=20
KillMode=mixed
[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload >/dev/null 2>&1 || true
    systemctl enable xiaoman.service >/dev/null 2>&1 || true
    log "已注册 systemd 服务 xiaoman.service（开机自启，崩溃自动拉起）"
  elif command -v crontab >/dev/null 2>&1; then
    (crontab -l 2>/dev/null | grep -v "$START"; echo "@reboot sleep 10 && $START") | crontab - || true
    log "已写 crontab @reboot 自启"
  else
    log "无 systemd/crontab，请手动设置开机运行 $START"
  fi
fi

# ---------- 7. 立即启动 ----------
if [ "${XIAOMAN_NO_START:-0}" != "1" ]; then
  log "启动小满…"
  if command -v systemctl >/dev/null 2>&1 && [ -d /etc/systemd/system ] && \
     systemctl list-unit-files 'xiaoman.service' >/dev/null 2>&1; then
    # 交给 systemd 托管：status 能显示 active，挂了 systemd 自己拉起。
    # restart 的输出先落临时文件再判退出码——直接 `systemctl restart | sed` 的话，
    # 管道退出码取自 sed（恒 0），失败会被静默吞掉。
    SYSLOG_TMP="$(mktemp)"
    systemctl restart xiaoman.service >"$SYSLOG_TMP" 2>&1
    SYSRC=$?
    [ -s "$SYSLOG_TMP" ] && sed 's/^/[xiaoman] systemd: /' "$SYSLOG_TMP"
    rm -f "$SYSLOG_TMP"
    if [ "$SYSRC" -ne 0 ]; then
      log "systemd 启动失败（rc=$SYSRC），回退到直接跑 start.sh（开机自启仍由 systemd 负责）"
      bash "$START"
    fi
    # 确认 systemd 真的接管了：显示 active 才算托管成功，
    # 否则把状态打出来，别让客户对着 inactive 猜。
    sleep 2
    if systemctl is-active --quiet xiaoman.service; then
      log "systemd 已接管（active (running)），崩溃会自动拉起"
    else
      log "注意：xiaoman.service 状态为 $(systemctl is-active xiaoman.service 2>/dev/null)，进程可能由 start.sh 直接拉起。"
      log "想交给 systemd 托管就执行：systemctl enable --now xiaoman.service && systemctl status xiaoman.service"
    fi
  else
    bash "$START"
  fi
  # 等网关起来（网关起来后会自己跟内核配对并生成安装码）
  for _ in $(seq 1 40); do
    if curl -s -m 2 --noproxy '*' -o /dev/null "http://127.0.0.1:$GW_PORT/auth/status" 2>/dev/null; then break; fi
    sleep 1
  done
  # 再等等安装码落盘
  for _ in $(seq 1 20); do
    [ -s "$DATA_ROOT/auth-gateway/setup-code.json" ] && break
    sleep 1
  done
  sleep 1
fi
echo
source "$DATA_ROOT/.env" 2>/dev/null || true
SERVER_IP="$(detect_server_ip || true)"
[ -n "$SERVER_IP" ] || SERVER_IP="<服务器IP>"
log "安装完成。控制台：http://$SERVER_IP:$GW_PORT"

# 安装码：首次进控制台设密码时填这个。
# 网关启动时会自动跟本机内核完成配对，客户的浏览器不需要碰内核的一次性配对码
# （那东西 10 分钟就过期，服务没起还根本取不出来）。
SETUP_CODE_FILE="$DATA_ROOT/auth-gateway/setup-code.json"
SETUP_CODE=""
if [ -f "$SETUP_CODE_FILE" ]; then
  SETUP_CODE="$(grep -oE '"code"[[:space:]]*:[[:space:]]*"[A-Za-z0-9]+"' "$SETUP_CODE_FILE" 2>/dev/null | head -1 | sed 's/.*"\([A-Za-z0-9]\{6,\}\)".*/\1/')"
fi
if [ -n "$SETUP_CODE" ]; then
  printf '\n\033[1m  控制台安装码：\033[0m\033[36m%s\033[0m\n' "$SETUP_CODE"
  log "首次打开控制台，把上面这串安装码填进「安装码」框，再设一个至少 8 位的密码。"
  log "这个码不会过期；忘了可以在服务器执行：cat $SETUP_CODE_FILE"
else
  log "安装码还没生成（网关可能刚起来），在服务器执行：cat $SETUP_CODE_FILE"
fi

# 一次性配对码：reset-password 等找回流程要用它，10 分钟过期。
# 没有安装码时（网关刚起来还没落盘）它就是首次设密码的兜底凭据。
PAIR_CODE=""
if command -v node >/dev/null 2>&1 && [ -x "$APP_DIR/bin/zeroclaw" ]; then
  PAIR_JSON="$(cd "$APP_DIR" && HOME="$DATA_ROOT" ./bin/zeroclaw gateway get-paircode --new --json 2>/dev/null || true)"
  PAIR_CODE="$(printf '%s' "$PAIR_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).pairing_code||"")}catch{console.log("")}})' 2>/dev/null || true)"
fi
if [ -n "$PAIR_CODE" ]; then
  printf '\033[1m  一次性配对码：\033[0m\033[36m%s\033[0m\033[2m（10 分钟内有效）\033[0m\n' "$PAIR_CODE"
  log "首次设置密码填安装码即可；重置密码等场景用上面这串配对码，过期了在服务器执行："
  log "  cd $APP_DIR && HOME=$DATA_ROOT ./bin/zeroclaw gateway get-paircode --new"
else
  log "一次性配对码（找回密码用，10 分钟有效）：cd $APP_DIR && HOME=$DATA_ROOT ./bin/zeroclaw gateway get-paircode --new"
fi
echo
log "模型 API 在「设置 → 模型」里自己填（DeepSeek 等 OpenAI 兼容）。"
log "装完自检：xiaoman-doctor"
log "热更新：bash $APP_DIR/scripts/update.sh  或  xiaoman-update"
log "数据与日志：$DATA_ROOT"
