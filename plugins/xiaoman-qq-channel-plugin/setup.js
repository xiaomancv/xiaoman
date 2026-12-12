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

function entryKey() {
  const payload = JSON.stringify([PACKAGE, "channel", CHANNEL_ALIAS]);
  return "zpi1_" + Buffer.from(payload, "utf8").toString("base64url");
}

function configPath(name) {
  return `plugins.entries.${entryKey()}.config.${name}`;
}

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

function purgeExpired(state) {
  const now = Date.now();
  let changed = false;
  for (const key of Object.keys(state)) {
    const s = state[key];
    // TTL 只管「等扫码」的会话；success 会话要留着，网关写配置失败后可凭它重试 configOps。
    if (!s || (s.status !== "success" && now - (s.startedAt || 0) > QQ_QR_TTL_MS)) {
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

function credentialsOps(appId, appSecret, allowedOpenid) {
  const openid = String(allowedOpenid || "").trim();
  return [
    // 插件系统未启用时 channel 不会 activate；安装后首次保存一并打开。
    ["plugins.enabled", true],
    [configPath("app_id"), String(appId).trim()],
    [configPath("app_secret"), String(appSecret)],
    [configPath("allowed_openid"), openid],
    // 渠道实例必须出现在启用 agent 的 channels 列表里，守护进程才会启动它；
    // 缺了这条扫码成功后 QQ 仍不在线（plugin info 提示「不会激活」）。
    // 内核 schema 不支持 agents.<agent>.channels 的子路径写，网关把
    // 「<列表路径>.append」翻译成读改写整表并去重。
    ["agents.complex_agent.channels.append", `plugin.${CHANNEL_ALIAS}`],
  ];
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
    // 成功后不删会话：网关写 config 可能失败或响应丢失，凭据留在 state 里可重试。
    if (bind.status === "success") {
      return {
        status: "success",
        message: "扫码成功，已保存配置",
        configOps: credentialsOps(bind.appId, bind.appSecret, bind.userOpenid),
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
      let appSecret;
      try {
        appSecret = qqDecryptSecret(data.bot_encrypt_secret || "", bind.bindKey);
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
      bind.appSecret = appSecret;
      bind.userOpenid = userOpenid;
      writeState(state);
      return {
        status: "success",
        message: "扫码成功，已保存配置",
        configOps: credentialsOps(appId, appSecret, userOpenid),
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
