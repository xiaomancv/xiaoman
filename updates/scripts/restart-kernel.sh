#!/usr/bin/env bash
# 重启内核 daemon（配置里通道注册表变化后，reload 不重建，必须完整重启）。
# 裸机：按 daemon.pid 精确停止，复用 start.sh 里的启动命令重新拉起并等健康检查。
# 容器：写 restart flag 后精确停止，由 entrypoint 监督拉起（脚本立即返回）。
# 环境变量默认值对齐当前部署：
#   XIAOMAN_APP_DIR           程序目录（含 bin/、scripts/）
#   XIAOMAN_DATA_ROOT         数据目录（含 .env、daemon.pid、logs/）
#   XIAOMAN_CONTAINER         1 = 容器模式
#   XIAOMAN_KERNEL_RESTART_FLAG 容器模式的重启标志文件
set -uo pipefail

APP_DIR="${XIAOMAN_APP_DIR:-/opt/xiaoman/app}"
DATA_ROOT="${XIAOMAN_DATA_ROOT:-/opt/xiaoman}"
CONTAINER="${XIAOMAN_CONTAINER:-0}"
FLAG="${XIAOMAN_KERNEL_RESTART_FLAG:-$DATA_ROOT/kernel-restart.flag}"
PID_FILE="$DATA_ROOT/daemon.pid"
LOG="$DATA_ROOT/logs"
mkdir -p "$LOG"

stop_daemon() {
  local pid=""
  [ -f "$PID_FILE" ] && pid="$(tr -dc '0-9' < "$PID_FILE")"
  if [ -z "$pid" ]; then
    echo "[restart-kernel] 没有 daemon.pid，无法精确停止" >&2
    return 1
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "[restart-kernel] daemon.pid=$pid 进程已不在"
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 30); do
    kill -0 "$pid" 2>/dev/null || { echo "[restart-kernel] daemon $pid 已停止"; return 0; }
    sleep 0.3
  done
  echo "[restart-kernel] daemon $pid 未在 9 秒内退出，强制停止" >&2
  kill -KILL "$pid" 2>/dev/null || true
  sleep 0.5
  kill -0 "$pid" 2>/dev/null && { echo "[restart-kernel] daemon $pid 仍在，放弃" >&2; return 1; }
  return 0
}

if [ "$CONTAINER" = "1" ]; then
  : > "$FLAG"
  stop_daemon || exit 1
  echo "[restart-kernel] 容器模式：已置重启标志，等待 entrypoint 拉起 daemon"
  exit 0
fi

# 裸机：停止后按 start.sh 相同命令重启 daemon
stop_daemon || exit 1
[ -f "$DATA_ROOT/.env" ] && . "$DATA_ROOT/.env"
ZC_HOME="${XIAOMAN_ZC_HOME:-$DATA_ROOT/.zeroclaw}"
ZC_PORT="${ZEROCLAW_PORT:-42617}"
cd "$APP_DIR" || exit 1
HOME="${HOME:-$DATA_ROOT}" setsid nohup ./bin/zeroclaw --config-dir "$ZC_HOME" daemon --port "$ZC_PORT" --host 127.0.0.1 \
  > "$LOG/daemon.out" 2>&1 < /dev/null &
echo $! > "$PID_FILE"
echo "[restart-kernel] daemon 已重启 pid=$(cat "$PID_FILE") port=$ZC_PORT"

# 等内核重新监听，最多 30 秒
for _ in $(seq 1 30); do
  if curl -s -m 2 --noproxy '*' -o /dev/null -w '%{http_code}' "http://127.0.0.1:$ZC_PORT/health" 2>/dev/null | grep -qE '^(200|401|403)$'; then
    echo "[restart-kernel] 内核已就绪 http://127.0.0.1:$ZC_PORT"
    exit 0
  fi
  sleep 1
done
echo "[restart-kernel] 内核重启后 30 秒内未就绪，请查看 $LOG/daemon.out" >&2
exit 1
