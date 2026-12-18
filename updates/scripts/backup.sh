#!/bin/sh
# 小满数据备份 / 恢复。
#
# 由网关调用（auth-gateway.js 的 runBackup），也可手动执行：
#   sh backup.sh            做一次快照
#   sh backup.sh restore    恢复（恢复哪个包由 ZC_RESTORE_FILE 指定）
#
# 环境变量（网关会带）：
#   ZC_HOME           数据根目录（默认 /opt/xiaoman）
#   ZC_INCLUDE        要打包的项，逗号分隔：config,memory,sessions,logs,knowledge
#   ZC_RETAIN         保留多少份旧快照（默认 7）
#   ZC_PASSWORD       备份包加密口令（给了就加密）
#   ZC_MAGPIE=1       一并备份 magpie 配置
#   ZC_MAGPIE_DIR     magpie 配置目录
#   ZC_MODELS_DIR     模型目录
#   ZC_PUSH=1         打包后推送到 git 仓库
#   GIT_REPO/GIT_TOKEN 推送目标
#   ZC_RESTORE_FILE   restore 时要恢复的包名
#
# 输出约定：成功时 stdout 打印 "PUSH ok"（仅推送场景需要），其余信息也走 stdout；
# 出错信息走 stderr，退出码非 0 表示失败。
set -eu

ZC_HOME="${ZC_HOME:-/opt/xiaoman}"
ZC_INCLUDE="${ZC_INCLUDE:-config,memory,sessions}"
ZC_RETAIN="${ZC_RETAIN:-7}"

# 数据根目录有两种布局：
#   标准部署   $ZC_HOME/.zeroclaw/{config.toml,data/{memory,sessions}}
#   扁平部署   $ZC_HOME/{config.toml,data/{memory,sessions}}
# 挨个试，优先选真正装了数据的那个：只靠 config.toml 认根会踩坑——
# 插件安装时内核可能用默认 config-dir 建出一个空壳 .zeroclaw（只有 config.toml），
# 那样备份会落进空目录，恢复也写错地方。
pick_root() {
  best=""
  for c in "$ZC_HOME/.zeroclaw" "$ZC_HOME"; do
    [ -d "$c" ] || continue
    if [ -f "$c/config.toml" ] && { [ -d "$c/data/memory" ] || [ -d "$c/data/sessions" ]; }; then
      echo "$c"
      return 0
    fi
    [ -n "$best" ] || best="$c"
  done
  # 没有带数据的候选，就退而求其次选存在过的那个
  if [ -n "$best" ]; then
    echo "$best"
    return 0
  fi
  # 都没有就退回标准布局
  echo "$ZC_HOME/.zeroclaw"
}
ROOT_DIR="$(pick_root)"

# 备份包放网关能看见的地方（网关读 $ZC_HOME/state/backups）
BACKUP_DIR="$ROOT_DIR/state/backups"
WORK_DIR="$ROOT_DIR/state/backup-work"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
SNAP_NAME="snap-${STAMP}.tar.gz"

log() { echo "$*"; }
err() { echo "$*" >&2; }

have() { command -v "$1" >/dev/null 2>&1; }

# 某个分类项的实际目录：存在才用
dir_for() {
  case "$1" in
    memory)   for d in "$ROOT_DIR/data/memory" "$ROOT_DIR/memory"; do [ -d "$d" ] && { echo "$d"; return; }; done ;;
    sessions) for d in "$ROOT_DIR/data/sessions" "$ROOT_DIR/data/data/sessions" "$ROOT_DIR/sessions"; do [ -d "$d" ] && { echo "$d"; return; }; done ;;
    logs)     for d in "$ROOT_DIR/logs" "$ZC_HOME/logs"; do [ -d "$d" ] && { echo "$d"; return; }; done ;;
    knowledge) for d in "$ROOT_DIR/data/knowledge" "$ROOT_DIR/knowledge"; do [ -d "$d" ] && { echo "$d"; return; }; done ;;
  esac
  return 1
}

# ---------- 恢复 ----------
if [ "${1:-}" = "restore" ]; then
  RESTORE_FILE="${ZC_RESTORE_FILE:-}"
  if [ -z "$RESTORE_FILE" ]; then
    err "restore 需要 ZC_RESTORE_FILE"
    exit 2
  fi
  # 只允许备份目录下的文件，防目录穿越
  case "$RESTORE_FILE" in
    */*|*..*) err "非法的备份文件名"; exit 2 ;;
  esac
  SRC="$BACKUP_DIR/$RESTORE_FILE"
  [ -f "$SRC" ] || { err "备份包不存在：$SRC"; exit 2; }

  rm -rf "$WORK_DIR"
  mkdir -p "$WORK_DIR"
  if [ "${RESTORE_FILE%.enc}" != "$RESTORE_FILE" ]; then
    [ -n "${ZC_PASSWORD:-}" ] || { err "加密备份需要 ZC_PASSWORD"; exit 2; }
    have openssl || { err "缺少 openssl，无法解密"; exit 2; }
    log "解密 $RESTORE_FILE ..."
    if ! openssl enc -d -aes-256-cbc -pbkdf2 -pass "pass:$ZC_PASSWORD" \
      -in "$SRC" -out "$WORK_DIR/snap.tar.gz" 2>/dev/null; then
      err "解密失败：口令不对或包已损坏"
      exit 1
    fi
  else
    cp "$SRC" "$WORK_DIR/snap.tar.gz"
  fi

  log "解包 ..."
  tar -xzf "$WORK_DIR/snap.tar.gz" -C "$WORK_DIR" || { err "解包失败"; exit 1; }

  # 包内结构：<项目>/<分类>/...
  PROJ_NAME="$(basename "$(find "$WORK_DIR" -mindepth 1 -maxdepth 1 -type d | head -1)")"
  [ -n "$PROJ_NAME" ] || { err "备份包结构异常"; exit 1; }

  # ZC_INCLUDE 是逗号分隔的，转成空格分隔才好逐项匹配
  INCLUDE_SET=" $(echo "$ZC_INCLUDE" | tr ',' ' ') "

  RESTORED=0
  for item in config memory sessions logs knowledge config-agents; do
    SRC_DIR="$WORK_DIR/$PROJ_NAME/$item"
    [ -d "$SRC_DIR" ] || continue
    # config-agents 是 config 的附属，跟着 config 一起恢复
    if [ "$item" = "config-agents" ]; then
      case "$INCLUDE_SET" in
        *" config-agents "*|*" config "*) ;;
        *) continue ;;
      esac
    else
      case "$INCLUDE_SET" in
        *" $item "*) ;;
        *) continue ;;
      esac
    fi
    case "$item" in
      config)   DST="$ROOT_DIR" ;;
      config-agents) DST="$ROOT_DIR/agents" ;;
      memory)   DST="$ROOT_DIR/data/memory" ;;
      sessions) DST="$ROOT_DIR/data/sessions" ;;
      logs)     DST="$ROOT_DIR/logs" ;;
      knowledge) DST="$ROOT_DIR/data/knowledge" ;;
      *) continue ;;
    esac
    mkdir -p "$DST"
    # 覆盖式恢复：把该分类的内容拷回目标，不删目标里已有的其他文件
    cp -a "$SRC_DIR/." "$DST/"
    log "已恢复 $item -> $DST"
    RESTORED=$((RESTORED + 1))
  done

  if [ "$RESTORED" -eq 0 ]; then
    err "包里没有可恢复的内容"
    exit 1
  fi
  rm -rf "$WORK_DIR"
  log "恢复完成"
  exit 0
fi

# ---------- 打包 ----------
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
PROJ="xiaoman-backup"
DEST="$WORK_DIR/$PROJ"
mkdir -p "$DEST"

# 把要打的项收进同一个根目录，保留分类层级
add_item() {
  src="$1"; name="$2"
  [ -e "$src" ] || return 0
  mkdir -p "$DEST/$name"
  if [ -d "$src" ]; then
    (cd "$src" && tar -cf - .) | (cd "$DEST/$name" && tar -xf -) 2>/dev/null || return 1
  else
    cp -a "$src" "$DEST/$name/" 2>/dev/null || return 1
  fi
  return 0
}

for item in $(echo "$ZC_INCLUDE" | tr ',' ' '); do
  case "$item" in
    config)
      [ -f "$ROOT_DIR/config.toml" ] && add_item "$ROOT_DIR/config.toml" config
      [ -d "$ROOT_DIR/agents" ] && add_item "$ROOT_DIR/agents" config-agents
      ;;
    memory)   d="$(dir_for memory)" && add_item "$d" memory ;;
    sessions) d="$(dir_for sessions)" && add_item "$d" sessions ;;
    logs)     d="$(dir_for logs)" && add_item "$d" logs ;;
    knowledge) d="$(dir_for knowledge)" && add_item "$d" knowledge ;;
  esac
done

if [ "${ZC_MAGPIE:-0}" = "1" ]; then
  add_item "${ZC_MAGPIE_DIR:-}" magpie
fi

if [ -n "${ZC_MODELS_DIR:-}" ] && [ -d "${ZC_MODELS_DIR:-}" ]; then
  add_item "$ZC_MODELS_DIR" models
fi

# 一份清单，方便人工看包里有什么
{
  echo "created_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "include=$ZC_INCLUDE"
  echo "items=$(ls "$DEST" 2>/dev/null | tr '\n' ' ')"
} > "$DEST/MANIFEST.txt"

if [ ! -d "$DEST" ] || [ -z "$(ls -A "$DEST" 2>/dev/null)" ]; then
  err "没有可备份的内容"
  rm -rf "$WORK_DIR"
  exit 1
fi

log "打包到 $BACKUP_DIR/$SNAP_NAME ..."
OUT="$BACKUP_DIR/$SNAP_NAME"
if ! tar -czf "$WORK_DIR/snap.tar.gz" -C "$WORK_DIR" "$PROJ"; then
  err "打包失败"
  rm -rf "$WORK_DIR"
  exit 1
fi

# 加密（可选）
if [ -n "${ZC_PASSWORD:-}" ]; then
  have openssl || { err "缺少 openssl，无法加密"; rm -rf "$WORK_DIR"; exit 1; }
  if ! openssl enc -aes-256-cbc -pbkdf2 -pass "pass:$ZC_PASSWORD" \
    -in "$WORK_DIR/snap.tar.gz" -out "$WORK_DIR/snap.enc" 2>/dev/null; then
    err "加密失败"
    rm -rf "$WORK_DIR"
    exit 1
  fi
  mv "$WORK_DIR/snap.enc" "$BACKUP_DIR/$SNAP_NAME.enc"
  OUT="$BACKUP_DIR/$SNAP_NAME.enc"
  log "已加密"
else
  mv "$WORK_DIR/snap.tar.gz" "$OUT"
fi
chmod 600 "$OUT" 2>/dev/null || true
log "备份完成：$OUT ($(wc -c < "$OUT" | tr -d ' ') 字节)"

# ---------- 清理旧快照 ----------
# 按修改时间排序，保留最近 ZC_RETAIN 份
keep="$((ZC_RETAIN))"
[ "$keep" -ge 1 ] 2>/dev/null || keep=7
OLD_LIST="$(ls -1t "$BACKUP_DIR"/snap-*.tar.gz "$BACKUP_DIR"/snap-*.tar.gz.enc 2>/dev/null || true)"
i=0
for f in $OLD_LIST; do
  i=$((i + 1))
  if [ "$i" -gt "$keep" ]; then
    rm -f "$f" && log "已删除旧备份 $(basename "$f")"
  fi
done

rm -rf "$WORK_DIR"

# ---------- 推送 ----------
if [ "${ZC_PUSH:-0}" = "1" ] && [ -n "${GIT_REPO:-}" ]; then
  if ! have git; then
    err "缺少 git，无法推送"
    exit 1
  fi
  PUSH_DIR="$ZC_HOME/state/backup-push"
  rm -rf "$PUSH_DIR"
  mkdir -p "$PUSH_DIR"
  cp "$OUT" "$PUSH_DIR/$(basename "$OUT")"

  cd "$PUSH_DIR"
  git init -q 2>/dev/null || true
  git config user.email "backup@xiaoman.local"
  git config user.name "xiaoman backup"
  git checkout -q -B main 2>/dev/null || git checkout -q main 2>/dev/null || true
  git add -A 2>/dev/null || true
  git commit -q -m "backup $(date -u +%Y-%m-%dT%H:%M:%SZ)" 2>/dev/null || true

  if [ -n "${GIT_TOKEN:-}" ]; then
    REPO_URL="https://${GIT_TOKEN}@${GIT_REPO#https://}"
  else
    REPO_URL="$GIT_REPO"
  fi

  if git push -q "$REPO_URL" HEAD:main 2>/tmp/backup-push.err; then
    echo "PUSH ok"
    rm -f /tmp/backup-push.err
  else
    err "推送失败：$(cat /tmp/backup-push.err 2>/dev/null)"
    rm -f /tmp/backup-push.err
    exit 1
  fi
  cd /
  rm -rf "$PUSH_DIR"
fi

exit 0
