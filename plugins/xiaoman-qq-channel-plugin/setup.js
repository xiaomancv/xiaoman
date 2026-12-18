#!/usr/bin/env node
// QQ 渠道插件 setup：stdin 一行 {action, params} → stdout 一行 {ok,data}|{ok,error}
// 扫码协议与腾讯 q.qq.com lite 接口对齐；状态落盘，进程每次都是新的。
"use strict";

const https = require("node:https");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PACKAGE = "xiaoman-qq-channel-plugin";
const CHANNEL_ALIAS = "qq";
const QQ_BIND_HOST = process.env.QQ_BIND_HOST || "q.qq.com";
const QQ_BIND_SOURCE = process.env.QQ_BIND_SOURCE || "xiaoman";
const QQ_QR_TTL_MS = 10 * 60 * 1000;
const QQ_BIND_POLL_MS = 2000;
const STATE_FILE = path.join(__dirname, "sessions.json");

function readState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
  } catch {}
}

// success 会话只保留一段重试窗口，够网关重发 configOps 即可；过窗后清掉，
// 避免 state 文件长期挂着绑定 key。
const QQ_SUCCESS_RETENTION_MS = 30 * 60 * 1000;

function purgeExpired(state) {
  const now = Date.now();
  let changed = false;
  for (const key of Object.keys(state)) {
    const s = state[key];
    if (!s) {
      delete state[key];
      changed = true;
      continue;
    }
    const ttl = s.status === "success" ? QQ_SUCCESS_RETENTION_MS : QQ_QR_TTL_MS;
    if (now - (s.startedAt || 0) > ttl) {
      delete state[key];
      changed = true;
    }
  }
  return changed;
}

function qqPostJson(host, endpoint, payload, timeoutMs = 10000) {
  const raw = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: host,
        path: endpoint,
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": Buffer.byteLength(raw),
        },
      },
      (resp) => {
        if (resp.statusCode !== 200) {
          resp.resume();
          reject(new Error(`QQ 绑定服务返回 HTTP ${resp.statusCode}`));
          return;
        }
        let body = "";
        resp.on("data", (chunk) => {
          body += chunk;
        });
        resp.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error("QQ 绑定服务返回了非 JSON 数据"));
          }
        });
      },
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("请求 QQ 绑定服务超时"));
    });
    req.end(raw);
  });
}

function qqDecryptSecret(encryptedBase64, keyBase64) {
  const payload = Buffer.from(encryptedBase64, "base64");
  const key = Buffer.from(keyBase64, "base64");
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(payload.length - 16);
  const cipherText = payload.subarray(12, payload.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(cipherText), decipher.final()]).toString("utf8");
}

function qqBuildVerifyUrl(taskId, source) {
  return `https://${QQ_BIND_HOST}/qqbot/openclaw/connect.html?task_id=${encodeURIComponent(taskId)}&source=${encodeURIComponent(source || QQ_BIND_SOURCE)}&_wv=2`;
}

// QQ 走内核原生 channel（[channels.qq.default]），不是 wasm 插件通道。
// 凭据写原生配置段，由内核在落盘时加密成 enc2；不再写 plugins.entries.*。
// 旧机器若曾装过 wasm 通道，顺带把 plugin.qq 从 agent 渠道列表里摘掉、关掉插件系统。
function credentialsOps(appId, appSecret, allowedOpenid) {
  const openid = String(allowedOpenid || "").trim();
  const ops = [
    ["channels.qq.default.app_id", String(appId).trim()],
    ["channels.qq.default.app_secret", String(appSecret)],
    ["channels.qq.default.enabled", true],
    // 内核 schema 不支持 agents.<agent>.channels 子路径写，网关把
    // 「<列表路径>.remove/.append」翻译成读改写整表。先摘旧 wasm 通道，再加原生通道。
    ["agents.complex_agent.channels.remove", `plugin.${CHANNEL_ALIAS}`],
    ["agents.complex_agent.channels.append", `qq.default`],
    // 关掉 wasm 插件系统，避免旧 plugin.qq 与原生 qq.default 双开抢同一机器人。
    ["plugins.enabled", false],
    // peer group 必须显式绑到渠道，否则内核不知道这份白名单归哪个渠道管——
    // 表现是消息能收到却被判「未授权用户」直接丢弃（external_peers 写对了也一样）。
    ["peer_groups.qq_default.channel", "qq.default"],
  ];
  if (openid) {
    // 用 append 而不是整表覆盖：保留机器上已有的其他 openid 白名单条目。
    ops.push(["peer_groups.qq_default.external_peers.append", openid]);
  }
  return ops;
}

async function handle(action, params) {
  const state = readState();
  purgeExpired(state);

  if (action === "start") {
    const bindKey = crypto.randomBytes(32).toString("base64");
    const created = await qqPostJson(QQ_BIND_HOST, "/lite/create_bind_task", { key: bindKey });
    if (created.retcode !== 0) throw new Error(created.msg || "创建绑定任务失败");
    const taskId = created.data && created.data.task_id;
    if (!taskId) throw new Error("QQ 绑定服务没有返回 task_id");
    for (const key of Object.keys(state)) delete state[key];
    const sessionKey = crypto.randomBytes(16).toString("hex");
    state[sessionKey] = {
      taskId,
      bindKey,
      startedAt: Date.now(),
      status: "waiting",
      failure: "",
    };
    writeState(state);
    return {
      sessionKey,
      verificationUrl: qqBuildVerifyUrl(taskId, QQ_BIND_SOURCE),
      pollIntervalMs: QQ_BIND_POLL_MS,
      message: "请使用手机 QQ 扫描二维码，创建并授权机器人。",
    };
  }

  if (action === "poll") {
    const sessionKey = String((params && params.sessionKey) || "");
    const bind = state[sessionKey];
    if (!bind) {
      return {
        status: "not_started",
        message: "当前没有进行中的扫码绑定，请重新生成二维码。",
      };
    }
    // 成功后不删会话：网关写 config 可能失败或响应丢失，可凭它重发 configOps。
    // state 里只存 QQ 给的加密凭据与绑定 key，明文 secret 不落盘。
    if (bind.status === "success") {
      let appSecret;
      try {
        appSecret = qqDecryptSecret(bind.encryptedSecret || "", bind.bindKey);
      } catch {
        delete state[sessionKey];
        writeState(state);
        return {
          status: "failed",
          message: "凭据解密失败，请重新扫码。",
        };
      }
      return {
        status: "success",
        message: "扫码成功，已保存配置",
        configOps: credentialsOps(bind.appId, appSecret, bind.userOpenid),
        activateKernel: true,
      };
    }
    if (bind.status === "expired" || bind.status === "failed") {
      const message = bind.failure || "扫码绑定失败，请重试。";
      delete state[sessionKey];
      writeState(state);
      return { status: bind.status, message };
    }
    let result;
    try {
      result = await qqPostJson(QQ_BIND_HOST, "/lite/poll_bind_result", { task_id: bind.taskId });
    } catch {
      return { status: "waiting", message: "等待 QQ 扫码确认…" };
    }
    if (result.retcode !== 0) {
      return { status: "waiting", message: "等待 QQ 扫码确认…" };
    }
    const data = result.data || {};
    // status: 0 NONE / 1 PENDING / 2 COMPLETED / 3 EXPIRED
    if (data.status === 2) {
      const encryptedSecret = String(data.bot_encrypt_secret || "");
      let appSecret;
      try {
        appSecret = qqDecryptSecret(encryptedSecret, bind.bindKey);
      } catch {
        bind.status = "failed";
        bind.failure = "凭据解密失败，请重新扫码。";
        writeState(state);
        return { status: "failed", message: bind.failure };
      }
      const appId = String(data.bot_appid || "");
      if (!appId || !appSecret) {
        bind.status = "failed";
        bind.failure = "QQ 返回的机器人凭据不完整，请重新扫码。";
        writeState(state);
        return { status: "failed", message: bind.failure };
      }
      // 插件比对 allowed_openid 与裸 openid（C2C=user_openid，群=member_openid）。
      // 扫码拿到的 user_openid 直接写入，限定仅本人私聊；拿不到则留空放行所有人。
      const userOpenid = String(data.user_openid || "").trim();
      bind.status = "success";
      bind.appId = appId;
      // 只留 QQ 下发的密文和本地 bind key，明文 secret 用完即弃，不写 sessions.json。
      bind.encryptedSecret = encryptedSecret;
      bind.userOpenid = userOpenid;
      writeState(state);
      return {
        status: "success",
        message: "扫码成功，已保存配置",
        configOps: credentialsOps(appId, appSecret, userOpenid),
        activateKernel: true,
      };
    }
    if (data.status === 3) {
      bind.status = "expired";
      bind.failure = "二维码已过期，请重新生成。";
      writeState(state);
      return { status: "expired", message: bind.failure };
    }
    writeState(state);
    return { status: "waiting", message: "等待 QQ 扫码确认…" };
  }

  if (action === "cancel") {
    const sessionKey = String((params && params.sessionKey) || "");
    if (sessionKey) delete state[sessionKey];
    writeState(state);
    return { ok: true };
  }

  if (action === "save") {
    const appId = String((params && params.appId) || "").trim();
    const appSecret = String((params && params.appSecret) || "").trim();
    const allowedOpenid = String((params && params.allowedOpenid) || "").trim();
    if (!/^\d{5,20}$/.test(appId) || !appSecret) {
      throw new Error("机器人凭据不完整：需要 AppID 与 AppSecret");
    }
    return {
      message: "已保存配置",
      configOps: credentialsOps(appId, appSecret, allowedOpenid),
      activateKernel: true,
    };
  }

  throw new Error(`未知 setup 动作：${action}`);
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const line = raw.split("\n").map((s) => s.trim()).filter(Boolean).pop() || "{}";
  let input;
  try {
    input = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ ok: false, error: "输入不是 JSON" }) + "\n");
    return;
  }
  try {
    const data = await handle(String(input.action || ""), input.params || {});
    process.stdout.write(JSON.stringify({ ok: true, data }) + "\n");
  } catch (error) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: String((error && error.message) || error).slice(0, 300) }) + "\n",
    );
  }
}

main();
