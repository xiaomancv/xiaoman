#!/usr/bin/env bash
# Docker 容器入口：起内核 + magpie + 网关，前台等待。
# 端口可在 docker run/compose 用 env 覆盖；容器内 ss 检测占用自动顺延。
set -euo pipefail

BASE="/opt/xiaoman"
DATA="/opt/xiaoman-data"
mkdir -p "$DATA/.zeroclaw" "$DATA/auth-gateway" "$DATA/logs"
chmod 700 "$DATA/auth-gateway"

ZC_PORT_BASE="${ZEROCLAW_PORT:-42617}"
GW_PORT_BASE="${AUTH_GATEWAY_PORT:-42717}"
MAGPIE_PORT_BASE="${MAGPIE_PORT:-4430}"
BIND="${XIAOMAN_BIND_HOST:-0.0.0.0}"

pick_port() {
  local base=$1 used=$2 p
  for i in $(seq 0 100); do
    p=$((base + i))
    if ! echo "$used" | grep -qw "$p" && ! (command -v ss >/dev/null && ss -ltn 2>/dev/null | awk '{print $4}' | grep -q ":$p\$"); then
      echo "$p"; return 0
    fi
  done
  echo "端口 $base 起连续 100 个都被占用" >&2; exit 1
}
USED=""
ZC_PORT="$(pick_port "$ZC_PORT_BASE" "$USED")"; USED="$USED $ZC_PORT"
MAGPIE_PORT="$(pick_port "$MAGPIE_PORT_BASE" "$USED")"; USED="$USED $MAGPIE_PORT"
GW_PORT="$(pick_port "$GW_PORT_BASE" "$USED")"; USED="$USED $GW_PORT"
echo "[xiaoman] ports kernel=$ZC_PORT magpie=$MAGPIE_PORT gateway=$GW_PORT"

# od 读定长字节，不用 tr|head（pipefail 下 head 提前关管道会让 tr 收 SIGPIPE 退 141 带崩容器）
# MAGPIE_WEB_KEY 持久化到数据卷 .env：首次生成写入，之后重启/重建容器都复用同一个 key，
# 用户浏览器登录一次即可，不用每次容器重建都重新登录 magpie。
# 显式传入 -e MAGPIE_WEB_KEY=xxx 时以传入值为准并同步回写 .env。
MAGPIE_ENV_FILE="$DATA/.env"
MAGPIE_KEY="${MAGPIE_WEB_KEY:-}"
if [ -z "$MAGPIE_KEY" ] && [ -f "$MAGPIE_ENV_FILE" ]; then
  MAGPIE_KEY="$(sed -n 's/^export MAGPIE_WEB_KEY="\?\([0-9a-f]\{24,\}\)"\?$/\1/p' "$MAGPIE_ENV_FILE" | head -1)"
fi
if [ -z "$MAGPIE_KEY" ]; then
  MAGPIE_KEY="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"
fi
if [ -f "$MAGPIE_ENV_FILE" ]; then
  if grep -q '^export MAGPIE_WEB_KEY=' "$MAGPIE_ENV_FILE"; then
    sed -i "s#^export MAGPIE_WEB_KEY=.*#export MAGPIE_WEB_KEY=\"$MAGPIE_KEY\"#" "$MAGPIE_ENV_FILE"
  else
    printf 'export MAGPIE_WEB_KEY="%s"\n' "$MAGPIE_KEY" >> "$MAGPIE_ENV_FILE"
  fi
else
  printf 'export MAGPIE_WEB_KEY="%s"\n' "$MAGPIE_KEY" > "$MAGPIE_ENV_FILE"
  chmod 600 "$MAGPIE_ENV_FILE"
fi
ZC_HOME_DIR="$DATA/.zeroclaw"
export HOME="$ZC_HOME_DIR"
export MAGPIE_WEB_KEY="$MAGPIE_KEY"

WEB_DEST="$ZC_HOME_DIR/web-custom"
mkdir -p "$WEB_DEST"
cp -f "$BASE/web/"* "$WEB_DEST/" 2>/dev/null || true
cp -rf "$BASE/web/assets" "$WEB_DEST/" 2>/dev/null || true
CFG="$ZC_HOME_DIR/config.toml"
if [ ! -f "$CFG" ]; then
  sed "s#__WEB_DIST_DIR__#$WEB_DEST#" "$BASE/config.toml.example" > "$CFG"
  sed -i "s/^port = 42617$/port = $ZC_PORT/" "$CFG"
  chmod 600 "$CFG"
fi

cd "$BASE"
KERNEL_RESTART_FLAG="$DATA/kernel-restart.flag"
start_daemon() {
  HOME="$HOME" ./bin/zeroclaw --config-dir "$ZC_HOME_DIR" daemon --port "$ZC_PORT" --host 127.0.0.1 > "$DATA/logs/daemon.out" 2>&1 &
  DAEMON_PID=$!
  echo "$DAEMON_PID" > "$DATA/daemon.pid"
}
start_daemon
HOME="$HOME" MAGPIE_WEB_KEY="$MAGPIE_WEB_KEY" ./bin/magpie web --no-open --addr "127.0.0.1:$MAGPIE_PORT" > "$DATA/logs/magpie.out" 2>&1 < /dev/null &
HOME="$HOME" MAGPIE_HOST=127.0.0.1 MAGPIE_PORT="$MAGPIE_PORT" MAGPIE_PASSTHROUGH=1 \
  AUTH_GATEWAY_PORT="$GW_PORT" ZEROCLAW_HOST=127.0.0.1 ZEROCLAW_PORT="$ZC_PORT" \
  AUTH_GATEWAY_DATA="$DATA/auth-gateway" ZC_HOME="$ZC_HOME_DIR" \
  XIAOMAN_APP_DIR="$BASE" XIAOMAN_DATA_ROOT="$DATA" XIAOMAN_CONTAINER=1 \
  XIAOMAN_KERNEL_RESTART_FLAG="$KERNEL_RESTART_FLAG" \
  MAGPIE_CLI="$BASE/bin/magpie" MAGPIE_CONFIG_DIR="$HOME/.config/magpie" \
  node gateway/auth-gateway.js > "$DATA/logs/gateway.out" 2>&1 < /dev/null &

echo "[xiaoman] gateway http://0.0.0.0:$GW_PORT  magpie web 已就绪"

# 首次启动把「安装码」打到容器日志——它不过期，是首次设密码的主凭据。
# 裸机 install.sh 在装完时打印它；容器模式装完只看得到 docker logs，所以这里补上。
# 旧版打的是 10 分钟过期的一次性配对码，客户来不及抄就失效，改成安装码为主。
SETUPCODE_FLAG="$DATA/auth-gateway/.setupcode_printed"
if [ ! -f "$SETUPCODE_FLAG" ]; then
  for _ in $(seq 1 45); do
    [ -s "$DATA/auth-gateway/setup-code.json" ] && break
    sleep 2
  done
  if [ -s "$DATA/auth-gateway/setup-code.json" ]; then
    SC_OUT="$(grep -oE '"code"[[:space:]]*:[[:space:]]*"[A-Za-z0-9]+"' "$DATA/auth-gateway/setup-code.json" | head -1 | sed 's/.*"\([A-Za-z0-9]\{6,\}\)".*/\1/')"
    PC_OUT=""
    PC_JSON="$(HOME="$ZC_HOME_DIR" ./bin/zeroclaw --config-dir "$ZC_HOME_DIR" gateway get-paircode --new --json 2>/dev/null || true)"
    PC_OUT="$(printf '%s' "$PC_JSON" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).pairing_code||"")}catch{console.log("")}})' 2>/dev/null || true)"
    echo "=============================================="
    echo "  小满控制台安装码（首次设密码用，不会过期）："
    echo ""
    echo "          $SC_OUT"
    echo ""
    if [ -n "$PC_OUT" ]; then
      echo "  一次性配对码（重置密码等场景用，10 分钟内有效）：$PC_OUT"
    fi
    echo "  打开 http://<主机IP>:$GW_PORT 填入上面安装码并设置密码。"
    echo "  忘了可在服务器执行：docker exec xiaoman cat $DATA/auth-gateway/setup-code.json"
    echo "=============================================="
    : > "$SETUPCODE_FLAG"
  else
    echo "[xiaoman] 安装码还没生成（网关未就绪），稍后执行：docker exec xiaoman cat $DATA/auth-gateway/setup-code.json"
  fi
fi

# 内核被 setup 触发重启（restart-kernel.sh 容器模式写 flag 并停 daemon）时由这里监督拉起。
# 其余情况保持原语义：任一子进程退出即结束容器。
while true; do
  rc=0
  wait -n || rc=$?
  if [ -f "$KERNEL_RESTART_FLAG" ]; then
    rm -f "$KERNEL_RESTART_FLAG"
    if ! kill -0 "$DAEMON_PID" 2>/dev/null; then
      echo "[xiaoman] 检测到内核重启标志，重新拉起 daemon"
      start_daemon
      continue
    fi
  fi
  exit "$rc"
done
