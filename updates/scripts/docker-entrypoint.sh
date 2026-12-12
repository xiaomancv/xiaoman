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
MAGPIE_KEY="${MAGPIE_WEB_KEY:-$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')}"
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

# 首次启动把配对码直接打到容器日志，行为对齐裸机 install.sh；码过期可用 README 手动重生成。
PAIRCODE_FLAG="$DATA/auth-gateway/.paircode_printed"
if [ ! -f "$PAIRCODE_FLAG" ]; then
  for _ in $(seq 1 30); do
    if [ -f "$ZC_HOME_DIR/data/gateway-admin.token" ]; then
      break
    fi
    sleep 1
  done
  if [ -f "$ZC_HOME_DIR/data/gateway-admin.token" ]; then
    PAIRCODE_OUT="$(cd "$BASE" && HOME="$ZC_HOME_DIR" ./bin/zeroclaw --config-dir "$ZC_HOME_DIR" gateway get-paircode --new --port "$ZC_PORT" 2>&1 || true)"
    case "$PAIRCODE_OUT" in
      *X-Pairing-Code:*)
        echo "===== 小满首次登录配对码（10 分钟内有效）====="
        echo "$PAIRCODE_OUT"
        echo "=============================================="
        : > "$PAIRCODE_FLAG"
        ;;
      *)
        echo "[xiaoman] 配对码生成失败，请用 README 的手动命令重试" >&2
        echo "$PAIRCODE_OUT" >&2
        ;;
    esac
  else
    echo "[xiaoman] 等待内核管理令牌超时，配对码请用 README 的手动命令获取" >&2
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
