const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const runFile = promisify(execFile);

const LISTEN_PORT = Number(process.env.AUTH_GATEWAY_PORT || 42717);
const UPSTREAM_HOST = process.env.ZEROCLAW_HOST || "127.0.0.1";
const UPSTREAM_PORT = Number(process.env.ZEROCLAW_PORT || 42617);
const MAGPIE_HOST = process.env.MAGPIE_HOST || "127.0.0.1";
const MAGPIE_PORT = Number(process.env.MAGPIE_PORT || 4430);
const MAGPIE_PREFIX = "/magpie-web";
const magpieCookieName = `magpie_web_${MAGPIE_PORT}`;
// magpie 自带的前端在不支持 :is() 的老 WebView 上会抛
// "querySelectorAll ':is(#providers, …) > .row.provider' is not a valid selector"，
// 页面底部弹一条红色报错。这段垫片随 magpie 的 HTML 一起下发：把带 :is() 的查询
// 拆成若干条等价查询取并集，原查询本来能过就原样返回，一行行为都不改。
const MAGPIE_SHIM = `<script>(function(){
var qsa=Element.prototype.querySelectorAll,qS=Element.prototype.querySelector;
var dqsa=document.querySelectorAll,dqS=document.querySelector;
function splitTop(s){var o=[],d=0,c="",i,ch;for(i=0;i<s.length;i++){ch=s[i];
if(ch==="(")d++;else if(ch===")")d--;if(ch===","&&d===0){o.push(c);c="";}else c+=ch;}
o.push(c);return o.map(function(x){return x.replace(/^\s+|\s+$/g,"");}).filter(Boolean);}
function expand(sel){var i=sel.indexOf(":is(");if(i<0)return [sel];
var d=1,j;for(j=i+4;j<sel.length;j++){if(sel[j]==="(")d++;else if(sel[j]===")"){d--;if(!d)break;}}
if(j>=sel.length)return [sel];
var pre=sel.slice(0,i),inner=sel.slice(i+4,j),post=sel.slice(j+1);
var opts=splitTop(inner),out=[],k,sub,m;
for(k=0;k<opts.length;k++){sub=expand(pre+opts[k]+post);for(m=0;m<sub.length;m++)out.push(sub[m]);}
return out;}
function wrap(fn,all){return function(sel){
try{return fn.call(this,sel);}catch(e){
if(typeof sel!=="string"||sel.indexOf(":is(")<0)throw e;
var list=expand(sel),acc=[],seen=[],i,r,arr,k;
for(i=0;i<list.length;i++){try{r=fn.call(this,list[i]);}catch(e2){continue;}
if(!r)continue;arr=r.nodeType===1?[r]:Array.prototype.slice.call(r);
for(k=0;k<arr.length;k++){if(seen.indexOf(arr[k])<0){seen.push(arr[k]);acc.push(arr[k]);}}}
return all?acc:(acc[0]||null);}};}
Element.prototype.querySelectorAll=wrap(qsa,true);
Element.prototype.querySelector=wrap(qS,false);
Document.prototype.querySelectorAll=wrap(dqsa,true);
Document.prototype.querySelector=wrap(dqS,false);
})();</script>`;
function withMagpieShim(html) {
  if (html.indexOf("Element.prototype.querySelectorAll=wrap") >= 0) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head([^>]*)>/i, `<head$1>${MAGPIE_SHIM}`);
  if (/<body[^>]*>/i.test(html)) return html.replace(/<body([^>]*)>/i, `<body$1>${MAGPIE_SHIM}`);
  return MAGPIE_SHIM + html;
}
const magpieCookieHas = (req) => new RegExp(`(?:^|;\\s*)${magpieCookieName}=`).test(String(req.headers.cookie || ""));
// 把 magpie 的 key cookie 补进请求头（浏览器侧只能看到网关这一层，magpie 的登录 cookie
// 由网关代为持有；浏览器 cookie 丢失时才会走到这里，值从 magpie 运行时取）。
function seedMagpieCookie(req) {
  const key = readMagpieWebKey();
  const existing = String(req.headers.cookie || "");
  const seeded = key ? `${magpieCookieName}=${key}` : "";
  if (!existing) return seeded;
  return seeded ? `${existing}; ${seeded}` : existing;
}
const NATIVE_PASSTHROUGH = /^\/(healthz|metrics|plugin-[a-z0-9-]+|static[\/]|favicon[a-z.]*|assets[\/])/i;
function readMagpieWebKey() {
  if (process.env.MAGPIE_WEB_KEY) return process.env.MAGPIE_WEB_KEY;
  try {
    const procDirs = fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name));
    for (const pid of procDirs) {
      let cmdline = "";
      try { cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8"); } catch { continue; }
      // magpie 官方二进制进程名是 "magpie"，旧的 magpie-cli 也兼容
      if (!/(?:^|\/)magpie(?:-cli)?\0/.test(cmdline)) continue;
      let environ = "";
      try { environ = fs.readFileSync(`/proc/${pid}/environ`, "utf8"); } catch { continue; }
      const match = environ.split("\0").find((line) => line.startsWith("MAGPIE_WEB_KEY="));
      if (match && match.length > "MAGPIE_WEB_KEY=".length) return match.slice("MAGPIE_WEB_KEY=".length);
    }
  } catch {}
  // 兜底：magpie 数据目录里的 web key 文件（HOME=/data/home 或盒子默认）
  const keyFiles = [
    ...(process.env.MAGPIE_CONFIG_DIR ? [path.join(process.env.MAGPIE_CONFIG_DIR, "web-key")] : []),
    path.join(process.env.HOME || "/data/home", ".config/magpie/web-key"),
    "/data/php/magpie/.config/magpie/web-key",
    path.join(require("node:os").homedir(), ".config/magpie/web-key"),
  ];
  for (const file of keyFiles) {
    try {
      const val = fs.readFileSync(file, "utf8").trim();
      if (/^[A-Za-z0-9_-]{16,}$/.test(val)) return val;
    } catch {}
  }
  return "";
}
const DATA_DIR = process.env.AUTH_GATEWAY_DATA || "/data/zeroclaw/auth-gateway";
// 插件 setup 资产目录：每个插件包自带的 setup.js（协议逻辑）与 setup.json（UI 声明）
// 落在这里，与内核插件目录分离——内核目录只归内核管，扫码这类平台逻辑跟插件走。
const PLUGIN_SETUP_DIR = process.env.XIAOMAN_PLUGIN_SETUP_DIR || path.join(DATA_DIR, "plugin-setups");
// 小满的 HOME 决定数据/脚本位置（沙盒/推理机都是 /data/home，别处部署可用 ZC_HOME 覆盖）
const ZC_HOME_DIR = process.env.ZC_HOME || path.join(process.env.HOME || "/data/home", ".zeroclaw");
const MAGPIE_CONFIG_DIR = process.env.ZC_MAGPIE_DIR ||
  path.join(process.env.HOME || "/data/home", ".config/magpie");
const CREDENTIAL_FILE = path.join(DATA_DIR, "credential.json");
// 本机内核的长期 bearer token（网关自己配对拿到，不经过客户的配对码）
const KERNEL_TOKEN_FILE = path.join(DATA_DIR, "kernel-token.json");
// 安装码：首次设密码时的本机授权凭据。装完时由安装脚本/网关生成并显示给客户，
// 客户在浏览器输入它即可完成首次绑定，不需要 SSH、不需要 10 分钟就过期的配对码。
const SETUP_CODE_FILE = path.join(DATA_DIR, "setup-code.json");
const BACKUP_SETTINGS_FILE = path.join(ZC_HOME_DIR, "state/backup-settings.json");
const BACKUP_SECRETS_FILE = path.join(DATA_DIR, "backup-secrets.json");
const BACKUP_MASTER_KEY_FILE = path.join(DATA_DIR, "backup-master.key");
const BACKUP_DIR = path.join(ZC_HOME_DIR, "state/backups");
// 备份脚本跟程序走：热更新会把 APP_DIR 整体替换，脚本必须放在程序目录里；
// 老版本装在 ZC_HOME/scripts 下的，这里也留着回退。
const BACKUP_SCRIPT = [
  path.join(process.env.XIAOMAN_APP_DIR || path.join(process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman", "app"), "scripts/backup.sh"),
  path.join(ZC_HOME_DIR, "scripts/backup.sh"),
].find((p) => fs.existsSync(p)) || path.join(ZC_HOME_DIR, "scripts/backup.sh");
// 流式代理：只收流式的上游（openminds 类）必需。代理脚本装在 DATA_DIR 上一级
// （小满标准部署是 /opt/xiaoman/stream_proxy.py），systemd 单元默认 disabled。
// 客户在控制台保存这类模型时，网关自动探测出 stream_required 并启用代理、把
// provider 的 uri 指向它，不需要客户敲 systemctl。
const XIAOMAN_DATA_ROOT = process.env.XIAOMAN_DATA_ROOT || path.dirname(DATA_DIR);
const STREAM_PROXY_SCRIPT = path.join(XIAOMAN_DATA_ROOT, "stream_proxy.py");
const STREAM_PROXY_UNIT = "xiaoman-stream-proxy.service";
const STREAM_PROXY_PORT = Number(process.env.STREAM_PROXY_PORT || 9801);
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SESSION_COOKIE = "zc_auth_session";
const MAX_BODY = 64 * 1024;
// 附件上传上限：20MB，跟前端提示一致。
const UPLOAD_MAX_BODY = 20 * 1024 * 1024;
const MAX_FAILS = 10;
const LOCKOUT_MS = 15 * 60 * 1000;

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const sessions = new Map();
const failures = new Map();

function sendJson(res, status, value, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// 二进制请求体（附件上传用）。跟 readBody 一样限流，但返回 Buffer 不转字符串。
function readBodyBuffer(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("JSON 格式错误");
  }
}

function clientKey(req) {
  return req.socket.remoteAddress || "unknown";
}

function rateLimited(key) {
  const item = failures.get(key);
  if (!item) return false;
  if (Date.now() >= item.until) {
    failures.delete(key);
    return false;
  }
  return item.count >= MAX_FAILS;
}

function recordFailure(key) {
  const item = failures.get(key) || { count: 0, until: Date.now() + LOCKOUT_MS };
  item.count += 1;
  failures.set(key, item);
}

function clearFailures(key) {
  failures.delete(key);
}

function deriveKey(password, salt) {
  return crypto.scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function encryptToken(token, password) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(password, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    version: 1,
    kdf: "scrypt",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

function decryptToken(config, password) {
  const salt = Buffer.from(config.salt, "base64");
  const iv = Buffer.from(config.iv, "base64");
  const tag = Buffer.from(config.tag, "base64");
  const ciphertext = Buffer.from(config.ciphertext, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(password, salt), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function loadCredential() {
  try {
    return JSON.parse(fs.readFileSync(CREDENTIAL_FILE, "utf8"));
  } catch {
    return null;
  }
}

// ---------- 本机自动配对 ----------
// 内核的「一次性配对码」10 分钟就过期，而且必须在网关进程活着时才取得到。
// 让客户为了设个密码去 SSH 找码，等于把安装流程变成一道会随机失败的关卡：
// 服务没起就取不到码，码取晚一步就失效。
//
// 正确做法是网关自己配对：网关和内核跑在同一台机器上，网关有本机权限，
// 可以直接向内核要一个新码并当场兑换成长期 bearer token，客户完全不参与。
// 客户这边只需要一个「安装码」——那是网关生成的、用来授权「首次设密码」这个动作的短码，
// 由安装脚本打印出来，不随时间失效。

function loadKernelToken() {
  try {
    const value = JSON.parse(fs.readFileSync(KERNEL_TOKEN_FILE, "utf8"));
    return typeof value?.token === "string" && value.token ? value.token : "";
  } catch {
    return "";
  }
}

function saveKernelToken(token) {
  fs.writeFileSync(KERNEL_TOKEN_FILE, JSON.stringify({ token, saved_at: new Date().toISOString() }), { mode: 0o600 });
  try { fs.chmodSync(KERNEL_TOKEN_FILE, 0o600); } catch {}
}

// 安装码：8 位大写字母数字（去掉易混字符），够短好抄、又不易猜中。
const SETUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateSetupCode() {
  const bytes = crypto.randomBytes(8);
  let code = "";
  for (const byte of bytes) code += SETUP_CODE_ALPHABET[byte % SETUP_CODE_ALPHABET.length];
  return code;
}

function loadSetupCode() {
  try {
    const value = JSON.parse(fs.readFileSync(SETUP_CODE_FILE, "utf8"));
    return typeof value?.code === "string" && value.code ? value.code : "";
  } catch {
    return "";
  }
}

function saveSetupCode(code) {
  fs.writeFileSync(SETUP_CODE_FILE, JSON.stringify({ code, created_at: new Date().toISOString() }), { mode: 0o600 });
  try { fs.chmodSync(SETUP_CODE_FILE, 0o600); } catch {}
}

// 内核活着没有：打 /health（不需要鉴权的健康检查）。
async function kernelAlive() {
  try {
    const response = await postUpstreamOnce("/health", {}, "", "GET");
    return response.status >= 200 && response.status < 500;
  } catch {
    return false;
  }
}

// 内核没起时自己把它拉起来。
// 直接拉内核进程，不走 start.sh --serve：start.sh 可能还是旧版（没有守护模式），
// 而且守护器已经在跑时再起一个会抢 config state 锁。
// 客户来设密码时不该遇到「服务没起 → 设不了密码」——那是安装顺序问题，不该转嫁给客户。
async function ensureKernelRunning() {
  if (await kernelAlive()) return true;
  // 守护器在跑的话，等它自己拉（它每 3 秒检查一次）
  if (supervisorAlive()) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (await kernelAlive()) return true;
    }
    return false;
  }
  // 内核进程已经在了（systemd 正在拉起，只是还没监听完），等它，别重复拉
  if (kernelProcessAlive()) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (await kernelAlive()) return true;
    }
    return false;
  }
  const appDir = process.env.XIAOMAN_APP_DIR || path.join(XIAOMAN_DATA_ROOT, "app");
  const bin = path.join(appDir, "bin", "zeroclaw");
  const zcHome = process.env.XIAOMAN_ZC_HOME || path.join(XIAOMAN_DATA_ROOT, ".zeroclaw");
  const port = Number(process.env.ZEROCLAW_PORT || 42617);
  const logDir = path.join(XIAOMAN_DATA_ROOT, "logs");
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  const out = fs.openSync(path.join(logDir, "daemon.out"), "a");
  const child = spawn(bin, ["--config-dir", zcHome, "daemon", "--port", String(port), "--host", "127.0.0.1"], {
    cwd: appDir,
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, HOME: process.env.HOME || XIAOMAN_DATA_ROOT },
  });
  child.unref();
  // 等内核起来，最多 30 秒
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (await kernelAlive()) return true;
  }
  return false;
}

// 守护进程（start.sh --serve）是否已经在跑。
// start.sh 本身就是 bash 脚本，所以这里要匹配完整命令行形态
// 「bash <…>/start.sh --serve」，而不是按进程名排除 bash。
function supervisorAlive() {
  try {
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let cmdline = "";
      try { cmdline = fs.readFileSync(`/proc/${name}/cmdline`, "utf8"); } catch { continue; }
      const parts = cmdline.split("\0").filter(Boolean);
      if (parts.length < 3) continue;
      if (!parts.some((part) => part === "--serve")) continue;
      if (!parts.some((part) => /(^|\/)start\.sh$/.test(part))) continue;
      return true;
    }
  } catch {}
  return false;
}

// 内核进程是否已经存在（不管它是否在监听端口）。
// systemd 单元正在拉起内核时，这里能避免网关重复拉一个——
// 两个内核抢 config state 锁，结果谁都起不来。
function kernelProcessAlive() {
  try {
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      let cmdline = "";
      try { cmdline = fs.readFileSync(`/proc/${name}/cmdline`, "utf8"); } catch { continue; }
      const parts = cmdline.split("\0").filter(Boolean);
      if (!parts.length) continue;
      const exe = path.basename(parts[0]);
      if (exe !== "zeroclaw") continue;
      if (parts.some((part) => part === "daemon")) return true;
    }
  } catch {}
  return false;
}

// 内核的 admin token：内核自己生成放在数据目录里，取码接口要它做鉴权。
function readKernelAdminToken() {
  const zcHome = process.env.XIAOMAN_ZC_HOME || path.join(XIAOMAN_DATA_ROOT, ".zeroclaw");
  try {
    const value = fs.readFileSync(path.join(zcHome, "data", "gateway-admin.token"), "utf8").trim();
    return value || "";
  } catch {
    return "";
  }
}

// 取码 + 兑换，一步做完。
// 走内核自带的 HTTP 管理接口（POST /admin/paircode/new）而不是 CLI：
// CLI 要另起一个进程去连网关，多一道依赖；HTTP 接口直接用内核的 admin token，
// 网关和内核都在本机，拿到这个 token 没有任何额外风险。
async function pairWithLocalKernel() {
  // 内核没起就自己拉起来。取码必须内核活着。
  if (!(await kernelAlive())) await ensureKernelRunning();
  const adminToken = readKernelAdminToken();
  let code = "";
  if (adminToken) {
    const response = await postUpstream("/admin/paircode/new", {
      "x-zeroclaw-admin-token": adminToken,
      "Content-Type": "application/json",
    }, "", "POST");
    if (response.status >= 200 && response.status < 300) {
      code = String(response.data?.pairing_code || "");
    }
  }
  if (!code) {
    // 内核没提供 admin token（或接口不可用）时退回 CLI。
    const bin = path.join(process.env.XIAOMAN_APP_DIR || path.join(XIAOMAN_DATA_ROOT, "app"), "bin", "zeroclaw");
    const zcHome = process.env.XIAOMAN_ZC_HOME || path.join(XIAOMAN_DATA_ROOT, ".zeroclaw");
    const result = await runFile(bin, ["--config-dir", zcHome, "gateway", "get-paircode", "--new", "--json"], {
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: process.env.HOME || XIAOMAN_DATA_ROOT },
    }).catch((error) => {
      throw new Error(`取配对码失败：${String(error.stderr || error.message || error).slice(0, 300)}`);
    });
    try {
      code = String(JSON.parse(String(result.stdout || "").trim()).pairing_code || "");
    } catch {}
    if (!code) {
      const match = String(result.stdout || "").match(/X-Pairing-Code:\s*([A-Za-z0-9]+)/);
      if (match) code = match[1];
    }
  }
  if (!code) throw new Error("内核没有返回配对码");
  const paired = await postUpstream("/pair", {
    "X-Pairing-Code": code,
    "Content-Type": "application/json",
  }, JSON.stringify({ device_name: "小满控制台", device_type: "browser" }));
  const token = String(paired.data?.token || "");
  if (paired.status < 200 || paired.status >= 300 || !token) {
    throw new Error(String(paired.data?.error || `配对失败（内核返回 ${paired.status}）`));
  }
  saveKernelToken(token);
  return token;
}

// 网关启动时确保两样东西就位：安装码、内核 token。
// 安装码跟内核无关，先无条件生成——客户装完就必须有一个能用的码，
// 不能因为内核还没起来就让客户手里空空。
async function ensureLocalPairing() {
  if (!loadSetupCode()) saveSetupCode(generateSetupCode());
  if (loadCredential() && loadKernelToken()) return;   // 都齐了，不用再动
  if (!loadKernelToken()) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await pairWithLocalKernel();
        return;
      } catch (error) {
        if (attempt === 5) {
          console.warn(`[xiaoman] 本机自动配对暂未成功：${String(error.message || error)}`);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
      }
    }
  }
}

// 网关启动时跑一次配置自愈：修正 agent.model_provider 指向没有 model 名的
// provider 这类坏配置。不这么做，客户打开控制台就撞「Failed to initialise
// agent: model_provider entry with no 'model' set」，而他什么都不用改。
// 用网关自己的内核 token 调内核 API，不需要用户已登录。
async function healConfigOnBoot() {
  const token = loadKernelToken();
  if (!token) return;
  const headers = { authorization: `Bearer ${token}` };
  try {
    const changed = await sanitizeConfigForReload(headers);
    if (changed) {
      // 改了配置必须 reload 内核才生效，否则客户照样撞初始化失败。
      await applyConfigOrRecover(headers);
      console.log("[xiaoman] 启动自愈已修正配置并重载内核");
    }
  } catch (error) {
    console.warn(`[xiaoman] 启动自愈失败：${String(error && error.message || error)}`);
  }
}

function saveCredential(config) {
  fs.writeFileSync(CREDENTIAL_FILE, JSON.stringify(config), { mode: 0o600 });
  try { fs.chmodSync(CREDENTIAL_FILE, 0o600); } catch {}
}

function parseCookies(req) {
  const result = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    result[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return result;
}

function getSession(req) {
  const id = parseCookies(req)[SESSION_COOKIE];
  if (!id) return null;
  const session = sessions.get(id);
  if (!session) return null;
  if (Date.now() >= session.expires) {
    sessions.delete(id);
    return null;
  }
  return { id, ...session };
}

function isSecureReq(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "https") return true;
  if (proto === "http") return false;
  return Boolean(req.socket && req.socket.encrypted);
}

function setSession(res, token, req) {
  const id = crypto.randomBytes(32).toString("hex");
  sessions.set(id, { token, expires: Date.now() + SESSION_TTL_MS });
  const secure = req && isSecureReq(req) ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${id}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
}

function clearSession(req, res) {
  const session = getSession(req);
  if (session) sessions.delete(session.id);
  const secure = isSecureReq(req) ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=0`);
}

function postUpstreamOnce(requestPath, headers, body, method) {
  return new Promise((resolve, reject) => {
    const requestHeaders = { ...headers };
    if (body && !Object.keys(requestHeaders).some((name) => name.toLowerCase() === "content-type")) {
      requestHeaders["content-type"] = "application/json";
    }
    // 显式声明长度：不设的话 Node 走 chunked 编码，部分上游实现读不到请求体，
    // 写配置类请求会静默丢 body（返回 2xx 但什么都没写）。
    if (body) requestHeaders["content-length"] = String(Buffer.byteLength(body));
    const upstream = http.request({
      hostname: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: requestPath,
      method,
      headers: requestHeaders,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch {}
        resolve({ status: response.statusCode || 500, data, raw });
      });
    });
    upstream.on("error", reject);
    if (body) upstream.write(body);
    upstream.end();
  });
}

async function postUpstream(requestPath, headers, body, method = "POST") {
  // 内核 reload 时会短暂停止监听（约 0.5-1 秒），这里对连接被拒做退避重试。
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      return await postUpstreamOnce(requestPath, headers, body, method);
    } catch (error) {
      if (error.code !== "ECONNREFUSED" && error.code !== "ECONNRESET") throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

// 从内核 /api/config/list 的响应里取 entries 列表。
// 内核返回的是顶层 {"entries":[...]}，没有 data 包装层；之前各处写 list.data.entries
// 永远拿到 undefined → 空数组，于是：
//   - probe 拿不到 wire_api，responses 协议的模型（OpenMinds 的 sol/astra）被判成
//     「打 /chat/completions 失败」→ 测试红点，但模型其实完全可用；
//   - sanitizeConfigForReload 读不到任何配置项，历史遗留（空凭据通道、悬空 peer_group）
//     从来没被清理过。
// 内核以后若改成 {"data":{"entries":[...]}} 也能兼容，两种结构都认。
function configEntries(list) {
  if (!list || typeof list !== "object") return [];
  if (Array.isArray(list.entries)) return list.entries;
  if (list.data && typeof list.data === "object") {
    if (Array.isArray(list.data.entries)) return list.data.entries;
    if (Array.isArray(list.data)) return list.data;
  }
  return [];
}

// 保存类操作后的「让配置生效」统一入口。
// 内核 /admin/reload 会做整份配置校验，任何一处历史遗留（通道凭据空、peer_group 悬空、
// 旧内核对新增字段更严）都会整份拒掉并返回 4xx/5xx。配置此时已经写进 config.toml，
// 丢的是「通知内核重读」这一步，不是保存本身——把保存判成失败会让客户以为模型没加上，
// 实际磁盘上已经有了，下次重启就生效。
// 所以：reload 失败不再算错误，改用 restart-kernel.sh 让内核完整重启重读磁盘（裸机与容器
// 都有监督拉起），仍然不行也返回成功并注明「下次重启后生效」。
async function applyConfigOrRecover(headers) {
  let reload = null;
  try {
    reload = await postUpstream("/admin/reload", headers, "");
  } catch (error) {
    reload = { status: 599, data: { error: String(error.message || error) } };
  }
  if (reload && reload.status >= 200 && reload.status < 300) return { ok: true, via: "reload" };
  const kernelError = String((reload && reload.data && (reload.data.error || reload.data.message)) || "").slice(0, 300);
  try {
    await activateKernelConfig();
    return { ok: true, via: "restart", reload_error: kernelError };
  } catch (error) {
    return { ok: true, via: "disk", reload_error: kernelError, restart_error: String(error.message || error).slice(0, 300) };
  }
}

// 模板遗留会让内核拒绝 reload：①通道 enabled=true 但 token/secret 全空（reload 校验
// 报 value is required）；②peer_group 指向被禁用/不存在的通道（报 invalid setting in
// peer_groups）。写配置触发 reload 前先清这两类残留，新机器开箱即用。
async function sanitizeConfigForReload(headers) {
  const list = await postUpstream("/api/config/list", headers, "", "GET").catch(() => null);
  const entries = configEntries(list);
  const get = (path) => {
    const e = entries.find((x) => x && x.path === path);
    return e && e.populated ? String(e.value ?? "") : undefined;
  };
  const enabledInstances = [];
  for (const e of entries) {
    if (!e || !e.path || !e.path.startsWith("channels.")) continue;
    const parts = e.path.split(".");
    if (parts.length === 4 && parts[3] === "enabled" && String(e.value) === "true") {
      enabledInstances.push(parts.slice(0, 3).join("."));
    }
  }
  const writes = [];
  for (const base of enabledInstances) {
    // 该通道实例下任何必填凭据（最后一段是 *_token/*_secret/*_key/*_password）为空就禁用。
    // 注意：内核对已存密钥（is_secret）不回显 value 字段，populated=true 但 value 是 undefined，
    // 不能用 `e.value ?? ""` 判空——只有 value 字段存在且为空串才是真没填。
    const credEmpty = entries.some((e) => {
      if (!e || !e.path || !e.path.startsWith(`${base}.`)) return false;
      const key = e.path.split(".").pop();
      if (!/^\w*(token|secret|key|password)\w*$/.test(key)) return false;
      return e.populated && "value" in e && String(e.value) === "";
    });
    if (credEmpty) writes.push({ path: `${base}.enabled`, value: "false" });
  }
  // peer_groups.<name>.channel 不指向任何启用通道实例的组直接删掉
  const groupNames = new Set(
    entries
      .filter((e) => e && e.path && e.path.startsWith("peer_groups."))
      .map((e) => e.path.split(".")[1]),
  );
  for (const name of groupNames) {
    const channel = get(`peer_groups.${name}.channel`);
    // channel 值可以是通道类型（qq）或实例名（qq.default），按前缀匹配实例
    const alive = channel && enabledInstances.some((inst) =>
      inst === `channels.${channel}` || inst.startsWith(`channels.${channel}.`));
    if (alive) continue;
    if (!channel) continue; // 读不到 channel 的组不动，免误删
    writes.push({ path: `peer_groups.${name}`, delKey: name });
  }
  // 模型别名去重：同一 family+model+uri+wire_api 的重复登记（历史 save-multi
  // 幂等修复前的遗留）只留一个，其他自动删掉——任何机器自愈，不需要手工清配置。
  // 不动 default / agent_* / magpie_*（路由组入口）/ 没填模型的供应商占位条目。
  const providerRefs = new Map(); // ref -> { fam, alias, model, uri, wireApi }
  for (const e of entries) {
    const m = e && e.populated && e.path.match(/^providers\.models\.([^.]+)\.([^.]+)\.model$/);
    if (!m) continue;
    const [, fam, alias] = m;
    if (alias === "default" || alias.startsWith("agent_") || alias.startsWith("magpie_")) continue;
    const field = (suffix) => {
      const x = entries.find((y) => y && y.path === `providers.models.${fam}.${alias}.${suffix}`);
      return x && x.populated ? String(x.value ?? "") : "";
    };
    const model = String(e.value ?? "");
    const uri = field("uri");
    if (!model || !uri) continue; // 占位供应商条目不动
    providerRefs.set(`${fam}.${alias}`, { fam, alias, model, uri, wireApi: field("wire_api") });
  }
  const currentRefs = new Set(
    entries
      .filter((e) => e && e.populated && /^agents\.[^.]+\.model_provider$/.test(e.path))
      .map((e) => String(e.value ?? "")),
  );
  const dupGroups = new Map(); // key -> refs[]
  for (const [ref, info] of providerRefs) {
    const k = `${info.fam}|${info.model}|${info.uri}|${info.wireApi || ""}`;
    if (!dupGroups.has(k)) dupGroups.set(k, []);
    dupGroups.get(k).push(ref);
  }
  let dupDeleted = 0;
  for (const refs of dupGroups.values()) {
    if (refs.length < 2) continue;
    // 保留当前对话正在用的别名，避免打断；没在用的留字典序最小的
    const keeper = refs.find((r) => currentRefs.has(r)) || [...refs].sort()[0];
    let changed = false;
    for (const dup of refs) {
      if (dup === keeper) continue;
      const info = providerRefs.get(dup);
      await postUpstream(`/api/config/map-key?path=${encodeURIComponent(`providers.models.${info.fam}`)}&key=${encodeURIComponent(info.alias)}`, headers, "", "DELETE").catch(() => {});
      dupDeleted += 1;
      changed = true;
      // 密钥与勾选清单跟着迁到保留的别名，保证它功能等价
      if (!getModelKey(keeper) && getModelKey(dup)) setModelKey(keeper, getModelKey(dup));
      setModelKey(dup, "");

      // 指向被删别名的 agent 切到保留的别名
      for (const e of entries) {
        if (e && e.populated && /^agents\.[^.]+\.model_provider$/.test(e.path) && String(e.value ?? "") === dup) {
          await postUpstream("/api/config/prop", headers, JSON.stringify({ path: e.path, value: keeper }), "PUT").catch(() => {});
        }
      }
    }
    if (changed) {
      const prefs = loadModelPrefs();
      for (const agentName of Object.keys(prefs)) {
        if (!Array.isArray(prefs[agentName])) continue;
        prefs[agentName] = [...new Set(prefs[agentName].map((ref) => (refs.includes(ref) && ref !== keeper ? keeper : ref)))];
      }
      saveModelPrefs(prefs);
    }
  }
  // 自愈：agent.model_provider 指向的 provider 没有 model 名时内核起不来
  // （"model_provider entry with no 'model' set"）。这里把它改指向一个真正
  // 可用的模型（有 model + uri + Key），没有可用模型就退回 openai.default。
  // 触发场景：只填了地址就选中了供应商（没在「模型」弹窗里勾选具体模型）、
  // 以及历史版本留下的坏配置。
  let healed = 0;
  const usable = [...providerRefs.keys()].filter((ref) => {
    const info = providerRefs.get(ref);
    if (!info || !info.model || !info.uri) return false;
    if (getModelKey(ref)) return true;
    const enc = entries.find((y) => y && y.path === `providers.models.${info.fam}.${info.alias}.api_key`);
    if (enc && enc.populated) return true;
    return /^(https?:\/\/)(127\.0\.0\.1|localhost|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(info.uri);
  });
  for (const e of entries) {
    if (!e || !e.populated || !/^agents\.[^.]+\.model_provider$/.test(e.path)) continue;
    const ref = String(e.value ?? "");
    if (!ref) continue;
    const m = ref.match(/^([a-z]+)\.([A-Za-z0-9_-]+)$/);
    if (!m) continue;
    const [, fam, alias] = m;
    if (alias === "default" || alias.startsWith("agent_")) continue;
    const modelEntry = entries.find((y) => y && y.path === `providers.models.${fam}.${alias}.model`);
    const model = modelEntry && modelEntry.populated ? String(modelEntry.value ?? "").trim() : "";
    if (model) continue; // 有 model 名，不用动
    const fallback = usable.find((r) => r !== ref) || "openai.default";
    const put = await postUpstream("/api/config/prop", headers, JSON.stringify({ path: e.path, value: fallback }), "PUT").catch(() => null);
    if (put && put.status >= 200 && put.status < 300) {
      healed += 1;
      console.warn(`[config-guard] ${e.path} 指向的 ${ref} 没有 model 名，已改指向 ${fallback}`);
    }
  }
  if (!writes.length && !dupDeleted && !healed) return 0;
  for (const w of writes) {
    if (w.delKey) {
      await postUpstream(`/api/config/map-key?path=${encodeURIComponent("peer_groups")}&key=${encodeURIComponent(w.delKey)}`, headers, "", "DELETE").catch(() => {});
    } else {
      await postUpstream("/api/config/prop", headers, JSON.stringify({ path: w.path, value: w.value }), "PUT").catch(() => {});
    }
  }
  return writes.length + dupDeleted + healed;
}

// 设置页兜底自愈：不依赖写配置动作，打开设置页也会触发一次守卫清理（60 秒节流）。
// 这样用户正常使用就能触发自动修复，不依赖手工干预。
let lastGuardRunAt = 0;
function maybeRunConfigGuard(headers) {
  const now = Date.now();
  if (now - lastGuardRunAt < 60_000) return;
  lastGuardRunAt = now;
  sanitizeConfigForReload(headers).catch(() => {});
}

function proxyHttp(req, res) {
  const isMagpie = req.url === MAGPIE_PREFIX || req.url.startsWith(`${MAGPIE_PREFIX}/`) ||
    req.url.startsWith(`${MAGPIE_PREFIX}-api/`) ||
    (Boolean(process.env.MAGPIE_PASSTHROUGH) && NATIVE_PASSTHROUGH.test(req.url));
  const headers = { ...req.headers };
  delete headers.host;
  if (isMagpie) {
    // magpie 按 accept-encoding 决定回压缩还是明文；网关要改写正文（HTML/JS），
    // 先解压再压回去不值当，干脆只要明文，让 magpie 直接给未压缩内容。
    delete headers["accept-encoding"];
    const url = new URL(req.url, "http://localhost");
    const session = getSession(req);
    if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
    // 页面在 /magpie-web/ 下写接口为 "/magpie-web/api/…"，路由表里也是带前缀的整路径
    const magpieApi = url.pathname.startsWith(`${MAGPIE_PREFIX}-api/`) ||
      url.pathname.startsWith(`${MAGPIE_PREFIX}/api/`);
    const magpiePath = url.pathname.startsWith(`${MAGPIE_PREFIX}-api/`)
      ? `/${url.pathname.slice(`${MAGPIE_PREFIX}-api/`.length)}`
      : (url.pathname.slice(MAGPIE_PREFIX.length).replace(/^\/api(?=\/)/, "") || "/");
    const magpieSearch = new URLSearchParams(url.searchParams);
    // 原样透传浏览器请求，不再自己拼 k / 塞 cookie。magpie 只在「登录起点」
    // （不带网关种下的 key cookie 又带 ?k=）时回 303 种 cookie，其它时刻都给 200；
    // 网关若每请求都塞好 cookie 会让它永远 303 重定向。
    // 浏览器没带 key cookie 时，网关替它走一次 magpie 的登录起点（?k=），
    // 把 magpie 303 种下的 Set-Cookie 转发给浏览器，然后再服务真正的请求。
    // 原来只在 magpie 自己带 loc= 时才跟跳，可 magpie 只在「带 k」时才走那条链，
    // 于是手机浏览器一直卡在 401。
    const chainedAuthorizer = /^(https?:|\/\/)/.test(url.searchParams.get("loc") || "");
    if (chainedAuthorizer) {
      // 手机浏览器同主机多端口下 cookie 可能被别的端口吃掉。顺着 magpie 的授权链
      // （内层页发现没 cookie 会带 loc= 再跳一次）取下一跳，把 Set-Cookie 连到浏览器。
      const key = readMagpieWebKey();
      const loc = url.searchParams.get("loc");
      const nextPath = `/${loc.replace(/^\//, "")}`;
      const nextSearch = new URLSearchParams(loc.includes("?") ? loc.slice(loc.indexOf("?") + 1) : "");
      if (key) nextSearch.set("k", key);
      const upstreamPath2 = `${nextPath}${nextSearch.size ? `?${nextSearch}` : ""}`;
      const authRequest = http.request({
        hostname: MAGPIE_HOST, port: MAGPIE_PORT, path: upstreamPath2, method: "GET",
        headers: { accept: "text/html", "user-agent": req.headers["user-agent"] || "" },
      }, (authResponse) => {
        const out = { ...authResponse.headers };
        delete out["content-security-policy"];
        delete out["x-frame-options"];
        delete out["content-length"];
            if (authResponse.statusCode === 200) {
          // 下一跳直接吐页面：网关补上 magpie 应当种下的 key cookie（Path=/ 覆盖整站），
          // 并把 HTML 资源路径补成 /magpie-web/ 前缀，浏览器不必再跳一次。
          const generated = `magpie_web_${MAGPIE_PORT}=${key || ""}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax`;
          out["set-cookie"] = out["set-cookie"] ? [...[out["set-cookie"]].flat(), generated] : [generated];
          const chunks = [];
          authResponse.on("data", (chunk) => chunks.push(chunk));
          authResponse.on("end", () => {
            let body = Buffer.concat(chunks).toString("utf8");
            body = body.replace(/(href|src)="(?!https?:|\/|#)([^"]+)"/g, `$1="${MAGPIE_PREFIX}/$2"`);
            body = body.replace(/<base\b[^>]*>/gi, "");
            // 前缀只加一次：别人二次处理时不会再叠成 /magpie-web/api/magpie-web/api/
            body = body.replace(/\/api\//g, `${MAGPIE_PREFIX}/api/`);
            body = body.replace(/\.get\("([a-z][\w-]*)"\)/g, `.get("${MAGPIE_PREFIX}/api/$1")`);
            body = withMagpieShim(body);
            res.writeHead(200, out);
            res.end(body);
          });
          return;
        }
        authResponse.resume();
        res.writeHead(authResponse.statusCode || 303, out);
        res.end();
      });
      authRequest.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      authRequest.end();
      return;
    }
    // magpie web 的路由：静态资源在 / 下，接口在 /api/ 下。页面按 "/magpie-web/…"
    // 写静态、按 "/magpie-web/api/…" 写接口，网关分别翻回 / 和 /api/；旧的
    // "/magpie-web-api/" 写法也继续认。
    const magpieApiPath = magpieApi ? `/api${magpiePath}` : magpiePath;
    // magpie 的三条规矩：带 k 一定 303 种 cookie、有 cookie 不带 k 才 200。
    // 浏览器只认网关自己的 cookie（magpie 的 key cookie 由网关代为持有），
    // 所以这里先把 key cookie 补进转发头，绝不往浏览器能看到的地方塞 k。
    if (!magpieCookieHas(req)) {
      const webKey = readMagpieWebKey();
      // 从 magpie 打印的登录链接点进来（带 k）时不补 cookie，交给它正常 303 种 cookie
      if (webKey && !magpieSearch.has("k")) headers.cookie = seedMagpieCookie(req);
    }
    const upstreamPath = `${magpieApiPath}${magpieSearch.size ? `?${magpieSearch}` : ""}`;
    const upstream = http.request({
      hostname: MAGPIE_HOST,
      port: MAGPIE_PORT,
      path: upstreamPath,
      method: req.method,
      headers,
    }, (response) => forwardMagpie(req, res, response));
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("magpie 服务不可用");
    });
    req.pipe(upstream);
    return;
  }
  function forwardMagpie(req2, res2, response) {
      const responseHeaders = { ...response.headers };
      // 网关会改写正文（HTML 化相对路径、JS 改 /api 前缀），上游若压缩过就不对了。
      // 这里对静态与页面只让上游给明文；接口（JSON）无论压缩与否都原样转发。
      const isText = /text\/html|javascript|text\/css/.test(String(responseHeaders["content-type"] || ""));
      if (isText) delete responseHeaders["content-encoding"];
      delete responseHeaders["content-security-policy"];
      delete responseHeaders["content-security-policy-report-only"];
      delete responseHeaders["x-frame-options"];
      delete responseHeaders["content-length"];
      if ((response.statusCode === 303 || response.statusCode === 302) &&
          typeof responseHeaders.location === "string") {
        // magpie 在没收到 key cookie 时对任何路径都回 303 Location: /，浏览器跟到网关根
        // 就进了小满控制台，magpie 停在白屏。这里统一改成留在前缀内、带 k 重新种 cookie。
        let location = responseHeaders.location;
        if (location === "/" || location === `${MAGPIE_PREFIX}/`) location = `${MAGPIE_PREFIX}/`;
        else if (!/^(https?:|\/\/)/.test(location)) {
          location = `${MAGPIE_PREFIX}/${location.replace(/^\/|^\/magpie-web\//, "")}`;
        }
        const key = readMagpieWebKey();
        if (key) {
          const generated = `${magpieCookieName}=${key}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax`;
          responseHeaders["set-cookie"] = responseHeaders["set-cookie"]
            ? [...[].concat(responseHeaders["set-cookie"]), generated] : [generated];
        }
        // magpie 种 cookie 的 303 只在「浏览器还没有这块 cookie」时出现。顺带说明：
        // 浏览器按 host 存 cookie（不分端口），别的服务清站点数据会把它带走，所以这里
        // 每次都把 Set-Cookie 转给浏览器，根路径再带上 k 让 magpie 重新认领一次。
        // 但普通资源（boot.js、静态脚本）绝不加 k——否则每次都被 303 打断，
        // 页面永远停在「重新载入中」。它们一旦 303，直接跳到根门路径即可。
        const isRoot = location === "/" || location === `${MAGPIE_PREFIX}/` ||
          location === `${MAGPIE_PREFIX}` || /^\/?\?/.test(location);
        if (isRoot) {
          location = `${MAGPIE_PREFIX}/`;
          if (key && !/[?&]k=/.test(location)) location += `?k=${encodeURIComponent(key)}`;
        } else if (key && !/[?&]k=/.test(location)) {
          location += `${location.includes("?") ? "&" : "?"}k=${encodeURIComponent(key)}`;
        }
        responseHeaders.location = location;
        response.resume();
        res2.writeHead(response.statusCode || 303, responseHeaders);
        res2.end();
        return;
      }
      const contentType = String(responseHeaders["content-type"] || "");
      if (/text\/html|javascript/.test(contentType)) {
        const isHtml = /text\/html/.test(contentType);
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          let body = Buffer.concat(chunks).toString("utf8");
          if (isHtml) {
            body = body.replace(/(href|src)="(?!https?:|\/|#)([^"]+)"/g, `$1="${MAGPIE_PREFIX}/$2"`);
            body = body.replace(/<base\b[^>]*>/gi, "");
          }
          body = body.replace(/\/api\//g, `${MAGPIE_PREFIX}/api/`);
          body = body.replace(/\.get\("([a-z][\w-]*)"\)/g, `.get("${MAGPIE_PREFIX}/api/$1")`);
          if (isHtml) body = withMagpieShim(body);
          res2.writeHead(response.statusCode || 502, responseHeaders);
          res2.end(body);
        });
        return;
      }
      res2.writeHead(response.statusCode || 502, responseHeaders);
      response.pipe(res2);
  }
  const session = getSession(req);
  if (req.url.startsWith("/admin/")) {
    if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
    headers.authorization = `Bearer ${session.token}`;
  } else if (session && req.url.startsWith("/api/")) {
    headers.authorization = `Bearer ${session.token}`;
  }
  const upstream = http.request({
    hostname: UPSTREAM_HOST,
    port: UPSTREAM_PORT,
    path: req.url,
    method: req.method,
    headers,
  }, (response) => {
    res.writeHead(response.statusCode || 502, response.headers);
    response.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("上游服务不可用");
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, clientSocket, head) {
  let targetPath = req.url;
  const url = new URL(req.url, "http://localhost");
  const session = getSession(req);
  if (url.pathname === "/ws/chat" && session) {
    url.searchParams.set("token", session.token);
    targetPath = `${url.pathname}${url.search}`;
  }
  const rawHeaders = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    const value = req.rawHeaders[i + 1];
    if (name.toLowerCase() === "host") continue;
    if (url.pathname === "/ws/chat" && name.toLowerCase() === "sec-websocket-protocol" && value.includes("bearer.")) continue;
    rawHeaders.push(`${name}: ${value}`);
  }
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
    upstream.write(`${req.method} ${targetPath} HTTP/1.1\r\nHost: ${UPSTREAM_HOST}:${UPSTREAM_PORT}\r\n${rawHeaders.join("\r\n")}\r\n\r\n`);
    if (head && head.length) upstream.write(head);
    clientSocket.pipe(upgrade);
    if (url.pathname === "/ws/chat" && session) {
      // 审批中继：上游→浏览器方向不再裸 pipe，改为按 WS 帧切分转发并 tap
      // approval_request（见下方 attachWsApprovalTap）；浏览器→上游仍走 pipe。
      attachWsApprovalTap(upstream, clientSocket, session);
    } else {
      upgrade.pipe(clientSocket);
    }
  });
  const upgrade = upstream;
  const close = () => {
    try { upgrade.destroy(); } catch {}
    try { clientSocket.destroy(); } catch {}
  };
  upgrade.on("error", close);
  clientSocket.on("error", close);
}

// ===== 审批中继：内核 approval_request → QQ 推送 → QQ 回复 1/2/3 → 回写审批 =====
// 网页 WS 是内核审批的唯一通道（WsApprovalChannel）。这里在网关侧 tap 上游→浏览器
// 的 WS 帧：看到 approval_request 就记 pending 并推 QQ；轮询 QQ 会话里白名单用户
// 新回的 1/2/3（1=允许 2=拒绝 3=永久允许），把 approval_response 注入上游 socket。
// 已知限制：QQ 里的「1」同时会进会话让 agent 跑一轮（内核 qq.rs 原生拦截是后续方案）。

const pendingApprovals = new Map(); // request_id -> entry
let qqApprovalPollTimer = null;

const APPROVAL_TOOL_LABELS = {
  shell: "执行命令", file_write: "写入文件", file_edit: "编辑文件", file_read: "读取文件",
  memory_write: "写记忆", spawn_subagent: "启动子代理", delegate: "委派任务",
  web_fetch: "抓取网页", web_search: "联网搜索", browser: "操作浏览器",
  code_execution: "执行代码", image: "生成图片", git_operations: "执行 git",
};

// 组一条「user:<openid>」收件人的 channel send 文本消息。白名单空或 CLI 失败返回 false。
async function sendQqTextViaChannel(text, headers) {
  const bin = resolveZcBin();
  if (!bin) return false;
  const zcHome = process.env.XIAOMAN_ZC_HOME || path.join(XIAOMAN_DATA_ROOT, ".zeroclaw");
  let peers;
  try { peers = await readConfigList(QQ_PEERS_PATH, headers); } catch { return false; }
  const pick = peers.map((p) => String(p || "").trim()).find(Boolean);
  if (!pick) return false;
  const recipient = pick.startsWith("group:") || pick.startsWith("user:") ? pick : `user:${pick}`;
  try {
    await runFile(bin, [
      "--config-dir", zcHome, "channel", "send",
      "--channel-id", "qq", "--recipient", recipient, "--", text,
    ], { timeout: 60000, maxBuffer: 1024 * 1024, env: { ...process.env, HOME: process.env.HOME || XIAOMAN_DATA_ROOT } });
    return true;
  } catch { return false; }
}

// 生成带掩码的客户端 WS 文本帧（网关注入 approval_response 用）。
function encodeWsClientFrame(payload) {
  const len = payload.length;
  const mask = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.from([0x81, 0x80 | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

// 读 QQ 会话最后一条 user 消息的指纹（不存在会话返回 ""）。
// 内核侧会话 key 派生（orchestrator conversation_history_key，Sender 范围）：
// channel_scope="qq.default"（alias 固定 default）+ "_" + reply_target(chat_id=user:<openid>)
// + "_" + sender(user_openid)，再过 sanitize（非 [A-Za-z0-9_-] 全替成 _）。
// 即私聊会话 key = qq.default_user_<openid>_<openid>。
async function fetchQqSessionLastUserFp(headers, openid) {
  const bare = String(openid || "").replace(/^user:/, "").replace(/[^A-Za-z0-9_-]/g, "_");
  const sk = `qq.default_user_${bare}_${bare}`;
  try {
    const r = await postUpstream(`/api/sessions/${encodeURIComponent(sk)}/messages`, headers, "", "GET");
    if (r.status < 200 || r.status >= 300) return { fp: "", text: "", created: "" };
    const list = Array.isArray(r.data) ? r.data : (r.data && r.data.messages) || [];
    const last = list.filter((m) => String(m.role || "") === "user").pop();
    if (!last) return { fp: "", text: "", created: "" };
    const text = String(last.content || "").trim();
    const created = String(last.created_at || "");
    return { fp: `${created}|${text}`, text, created };
  } catch { return { fp: "", text: "", created: "" }; }
}

// 上游→浏览器方向的 WS tap：101 响应头原样转发；之后的字节按帧切开，
// 每帧原样转发给浏览器，FIN 文本帧尝试解析 JSON 找 approval_request。
// 异常大帧/分片文本帧只转发不解析（内核发的 approval_request 是完整单帧）。
function attachWsApprovalTap(upstream, clientSocket, session) {
  let buf = Buffer.alloc(0);
  let handshakeDone = false;
  upstream.on("data", (chunk) => {
    if (!handshakeDone) {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx < 0) {
        // 握手头没收全：攒着（防分片时被当 WS 帧切坏），过大就先透传。
        if (buf.length > 16384) { clientSocket.write(buf); buf = Buffer.alloc(0); }
        return;
      }
      handshakeDone = true;
      clientSocket.write(buf.subarray(0, idx + 4));
      buf = buf.subarray(idx + 4);
    } else {
      buf = Buffer.concat([buf, chunk]);
    }
    for (;;) {
      if (buf.length < 2) return;
      const b1 = buf[1];
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > 64n * 1024n * 1024n) { clientSocket.write(buf); buf = Buffer.alloc(0); return; }
        len = Number(big); off = 10;
      }
      if (buf.length < off + len) return;
      const frame = buf.subarray(0, off + len);
      buf = buf.subarray(off + len);
      clientSocket.write(frame);
      const opcode = frame[0] & 0x0f;
      const fin = (frame[0] & 0x80) !== 0;
      const masked = (b1 & 0x80) !== 0;
      if (fin && opcode === 0x1 && !masked) {
        let msg = null;
        try { msg = JSON.parse(frame.subarray(off).toString("utf8")); } catch { /* 非 JSON 文本帧 */ }
        if (msg && msg.type === "approval_request" && msg.request_id) {
          onKernelApprovalRequest(msg, session, upstream).catch(() => {});
        }
      }
    }
  });
}

async function onKernelApprovalRequest(msg, session, upstream) {
  const id = String(msg.request_id);
  const entry = {
    requestId: id,
    tool: String(msg.tool || msg.tool_name || ""),
    summary: String(msg.arguments_summary || ""),
    timeoutSecs: Number(msg.timeout_secs) > 0 ? Number(msg.timeout_secs) : 120,
    receivedAt: Date.now(),
    token: session && session.token ? String(session.token) : "",
    ws: upstream,
    baseline: "",
    baselineSet: false,
  };
  pendingApprovals.set(id, entry);
  const label = APPROVAL_TOOL_LABELS[entry.tool] || entry.tool || "操作";
  const text = [
    `[小满审批] 请求${label}`,
    entry.summary ? `详情：${entry.summary.slice(0, 300)}` : "",
    `回复 1=允许 2=拒绝 3=永久允许（${entry.timeoutSecs}秒内）`,
  ].filter(Boolean).join("\n");
  const headers = { authorization: `Bearer ${entry.token}` };
  // baseline 与推送异步做，不阻塞 WS 帧转发。
  (async () => {
    try {
      const peers = await readConfigList(QQ_PEERS_PATH, headers);
      const pick = peers.map((p) => String(p || "").trim()).find(Boolean);
      if (pick) {
        const bare = pick.replace(/^(user|group):/, "");
        const last = await fetchQqSessionLastUserFp(headers, bare);
        entry.baseline = last.fp;
      }
    } catch { /* 查不到 baseline 就留空，轮询按 created_at 兜底 */ }
    entry.baselineSet = true;
    await sendQqTextViaChannel(text, headers);
  })().catch(() => {});
  ensureQqApprovalPoll();
}

async function applyQqApprovalDecision(entry, digit) {
  const decision = digit === "1" ? "approve" : digit === "2" ? "deny" : "always";
  const label = digit === "1" ? "已允许" : digit === "2" ? "已拒绝" : "已永久允许该操作";
  const headers = { authorization: `Bearer ${entry.token}` };
  // 1) 注入 approval_response 到上游 socket（掩码客户端帧，与浏览器帧互不干扰）。
  try {
    entry.ws.write(encodeWsClientFrame(Buffer.from(
      JSON.stringify({ type: "approval_response", request_id: entry.requestId, decision }), "utf8")));
  } catch { /* socket 已断，内核侧会走超时 Deny */ }
  pendingApprovals.delete(entry.requestId);
  // 2) 永久允许：把工具追加进 auto_approve（同前端 persistAlwaysAllow）。
  if (decision === "always" && entry.tool) {
    try {
      const propPath = (p) => `/api/config/prop?path=${encodeURIComponent(p)}`;
      const rpRes = await postUpstream(propPath(`agents.${DEFAULT_AGENT}.risk_profile`), headers, "", "GET");
      const rp = String((rpRes.data && (rpRes.data.value ?? rpRes.data.data)) || "") || "default";
      const listRes = await postUpstream(`/api/config/list?prefix=${encodeURIComponent(`risk_profiles.${rp}.auto_approve`)}`, headers, "", "GET");
      const listEntry = ((listRes.data && listRes.data.entries) || []).find((x) => x.path === `risk_profiles.${rp}.auto_approve`);
      let cur = [];
      if (listEntry && listEntry.populated) {
        const v = listEntry.value;
        if (Array.isArray(v)) cur = v;
        else if (typeof v === "string" && v.trim().startsWith("[")) {
          try { cur = JSON.parse(v); } catch { cur = []; }
        } else if (typeof v === "string" && v.trim()) {
          cur = v.split(",").map((s) => s.trim()).filter(Boolean);
        }
      }
      if (!cur.includes(entry.tool)) {
        const w = await writeChatSettingEntry(headers, `risk_profiles.${rp}.auto_approve`, [...cur, entry.tool]);
        if (w.status === 200) {
          await sanitizeConfigForReload(headers);
          await applyConfigOrRecover(headers);
        }
      }
    } catch { /* 追加失败不影响本次审批结果 */ }
  }
  // 3) QQ 确认回执。
  await sendQqTextViaChannel(`[小满审批] ${label}${entry.summary ? `：${entry.summary.slice(0, 120)}` : ""}`, headers).catch(() => {});
}

function ensureQqApprovalPoll() {
  if (qqApprovalPollTimer) return;
  qqApprovalPollTimer = setInterval(() => {
    pollQqApprovals().catch(() => {});
  }, 2000);
  if (qqApprovalPollTimer.unref) qqApprovalPollTimer.unref();
}

async function pollQqApprovals() {
  const now = Date.now();
  for (const [id, e] of pendingApprovals) {
    // 内核超时后会自己 Deny，这里多留 10 秒余量再清，晚到的 QQ 回复直接忽略。
    if (now - e.receivedAt > (e.timeoutSecs + 10) * 1000) pendingApprovals.delete(id);
  }
  if (!pendingApprovals.size) {
    if (qqApprovalPollTimer) { clearInterval(qqApprovalPollTimer); qqApprovalPollTimer = null; }
    return;
  }
  const withToken = [...pendingApprovals.values()].find((e) => e.token);
  if (!withToken) return;
  const headers = { authorization: `Bearer ${withToken.token}` };
  let peers;
  try { peers = await readConfigList(QQ_PEERS_PATH, headers); } catch { return; }
  for (const peer of peers) {
    const raw = String(peer || "").trim();
    if (!raw || raw.startsWith("group:")) continue; // 只认私聊回复
    const bare = raw.replace(/^user:/, "");
    const last = await fetchQqSessionLastUserFp(headers, bare);
    if (!last.fp || !/^[123]$/.test(last.text)) continue;
    for (const [, e] of [...pendingApprovals]) {
      if (!e.baselineSet) continue;
      if (last.fp === e.baseline) continue; // 审批前的旧消息不算回复
      if (last.created) {
        const t = Date.parse(last.created);
        if (Number.isFinite(t) && t < e.receivedAt - 3000) continue;
      }
      await applyQqApprovalDecision(e, last.text);
    }
  }
}

// 调试端点：看当前挂起的审批与 QQ 中继状态。
async function handleChatApprovals(req, res) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  const pending = [...pendingApprovals.values()].map((e) => ({
    request_id: e.requestId,
    tool: e.tool,
    summary: e.summary,
    age_ms: Date.now() - e.receivedAt,
    timeout_secs: e.timeoutSecs,
    baseline_set: e.baselineSet,
  }));
  return sendJson(res, 200, { ok: true, pending });
}

async function handleSetup(req, res) {
  const key = clientKey(req);
  if (rateLimited(key)) return sendJson(res, 429, { error: "尝试过多，稍后再试" });
  if (loadCredential()) return sendJson(res, 409, { error: "密码已经设置，直接登录即可" });
  let body;
  try { body = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const password = String(body.password || "");
  const setupCode = String(body.setup_code || "").trim().toUpperCase();
  const pairingCode = String(body.pairing_code || "").trim();
  if (password.length < 8) return sendJson(res, 400, { error: "密码至少 8 位" });

  // 主路径：安装码。装完时由安装脚本打印，客户抄进浏览器即可。
  // 安装码是本机授权凭据，不随时间失效，也跟内核起没起无关。
  if (setupCode) {
    const expected = loadSetupCode();
    if (!expected) {
      return sendJson(res, 503, {
        error: "网关还没准备好，请稍等几秒后重试",
        hint: "若一直这样，在服务器执行：bash /opt/xiaoman/app/scripts/xiaoman-doctor.sh",
      });
    }
    if (setupCode !== expected) {
      recordFailure(key);
      return sendJson(res, 401, {
        error: "安装码不对",
        hint: "安装码是安装结束时终端里打印的那串 8 位字符，注意区分大小写。找不到就重新安装一次，或在服务器执行 xiaoman-doctor 看当前安装码。",
        command: "cat /opt/xiaoman/auth-gateway/setup-code.json",
      });
    }
    // 拿到内核 token：优先用启动时已配好的那份，没有就现配一次。
    let token = loadKernelToken();
    if (!token) {
      try {
        token = await pairWithLocalKernel();
      } catch (error) {
        recordFailure(key);
        return sendJson(res, 502, {
          error: "小满内核还没准备好",
          hint: "在服务器执行：systemctl status xiaoman.service && bash /opt/xiaoman/app/scripts/xiaoman-doctor.sh",
          detail: String(error && error.message || error),
        });
      }
    }
    saveCredential(encryptToken(token, password));
    setSession(res, token, req);
    clearFailures(key);
    return sendJson(res, 200, { ok: true });
  }

  // 兜底路径：内核的一次性配对码。保留给「安装码丢了、但客户手上有新配对码」的情况。
  if (!pairingCode) {
    return sendJson(res, 400, {
      error: "请填写安装码",
      hint: "安装码是安装结束时终端里打印的那串 8 位字符。",
      command: "cat /opt/xiaoman/auth-gateway/setup-code.json",
    });
  }
  let paired;
  try {
    paired = await postUpstream("/pair", {
      "X-Pairing-Code": pairingCode,
      "Content-Type": "application/json",
    }, JSON.stringify({ device_name: "密码网关", device_type: "browser" }));
  } catch (error) {
    recordFailure(key);
    // 连不上内核时不能只说「无法连接」——客户不知道下一步做什么。
    // 这里给出可直接执行的自查命令。
    return sendJson(res, 502, {
      error: "连不上小满内核（ZeroClaw 网关未运行）",
      hint: "在服务器执行：systemctl status xiaoman.service && bash /opt/xiaoman/app/scripts/xiaoman-doctor.sh",
      detail: String(error && error.message || error),
    });
  }
  if (paired.status < 200 || paired.status >= 300 || !paired.data?.token) {
    recordFailure(key);
    // 403 = 配对码无效或已过期。
    const upstreamMsg = String((paired.data && paired.data.error) || "");
    if (paired.status === 403 || /pairing code/i.test(upstreamMsg)) {
      return sendJson(res, 401, {
        error: "配对码无效或已过期",
        hint: "优先改用安装码（安装结束时终端打印的 8 位字符）。若坚持用配对码，在服务器执行下面这行拿一个新的：",
        command: "cd /opt/xiaoman/app && HOME=/opt/xiaoman ./bin/zeroclaw gateway get-paircode --new",
        detail: upstreamMsg,
      });
    }
    return sendJson(res, paired.status, { error: upstreamMsg || `配对失败（内核返回 ${paired.status}）` });
  }
  saveCredential(encryptToken(paired.data.token, password));
  setSession(res, paired.data.token, req);
  clearFailures(key);
  return sendJson(res, 200, { ok: true });
}

async function handleLogin(req, res) {
  const key = clientKey(req);
  if (rateLimited(key)) return sendJson(res, 429, { error: "尝试过多，稍后再试" });
  const config = loadCredential();
  if (!config) return sendJson(res, 409, { error: "尚未设置密码" });
  let body;
  try { body = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const password = String(body.password || "");
  let token;
  try {
    token = decryptToken(config, password);
  } catch {
    recordFailure(key);
    return sendJson(res, 401, { error: "密码错误" });
  }
  setSession(res, token, req);
  clearFailures(key);
  return sendJson(res, 200, { ok: true });
}

function loadBackupSettings() {
  try { return JSON.parse(fs.readFileSync(BACKUP_SETTINGS_FILE, "utf8")); } catch { return {}; }
}
function saveBackupSettings(settings) {
  fs.mkdirSync(path.dirname(BACKUP_SETTINGS_FILE), { recursive: true, mode: 0o700 });
  fs.writeFileSync(BACKUP_SETTINGS_FILE, JSON.stringify(settings, null, 2), { mode: 0o600 });
  try { fs.chmodSync(BACKUP_SETTINGS_FILE, 0o600); } catch {}
}

const MODEL_PREFS_FILE = path.join(DATA_DIR, "model-prefs.json");
function loadModelPrefs() {
  try {
    const prefs = JSON.parse(fs.readFileSync(MODEL_PREFS_FILE, "utf8"));
    return prefs && typeof prefs === "object" && !Array.isArray(prefs) ? prefs : {};
  } catch { return {}; }
}
function saveModelPrefs(prefs) {
  fs.writeFileSync(MODEL_PREFS_FILE, JSON.stringify(prefs, null, 2), { mode: 0o600 });
  try { fs.chmodSync(MODEL_PREFS_FILE, 0o600); } catch {}
}
function agentChecked(prefs, agent) {
  const list = prefs[agent];
  return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
}
function setAgentChecked(prefs, agent, list) {
  const seen = new Set();
  prefs[agent] = list.filter((item) => typeof item === "string" && item && !seen.has(item) && seen.add(item));
  return prefs;
}
function backupMasterKey() {
  try {
    const key = fs.readFileSync(BACKUP_MASTER_KEY_FILE, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(key)) return key;
  } catch {}
  const key = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(BACKUP_MASTER_KEY_FILE, key, { mode: 0o600 });
  try { fs.chmodSync(BACKUP_MASTER_KEY_FILE, 0o600); } catch {}
  return key;
}
function loadBackupSecrets() {
  try {
    const wrapped = JSON.parse(fs.readFileSync(BACKUP_SECRETS_FILE, "utf8"));
    return JSON.parse(decryptToken(wrapped, backupMasterKey()));
  } catch { return {}; }
}
function saveBackupSecrets(secrets) {
  const wrapped = encryptToken(JSON.stringify(secrets), backupMasterKey());
  fs.writeFileSync(BACKUP_SECRETS_FILE, JSON.stringify(wrapped), { mode: 0o600 });
  try { fs.chmodSync(BACKUP_SECRETS_FILE, 0o600); } catch {}
}

// 自定义模型的 API Key 另存一份加密副本，仅供探活/协议探测使用。
// 内核自己会把 config.toml 里的 api_key 加密成 enc2:… 密文，网关无法解密；
// 而探活要拿到「真实 Key」才能区分「地址对但 Key 错」与「地址就错了」。
const MODEL_KEYS_FILE = path.join(DATA_DIR, "model-keys.json");
function loadModelKeys() {
  try {
    const wrapped = JSON.parse(fs.readFileSync(MODEL_KEYS_FILE, "utf8"));
    return JSON.parse(decryptToken(wrapped, backupMasterKey())) || {};
  } catch { return {}; }
}
function saveModelKeys(keys) {
  const wrapped = encryptToken(JSON.stringify(keys), backupMasterKey());
  fs.writeFileSync(MODEL_KEYS_FILE, JSON.stringify(wrapped), { mode: 0o600 });
  try { fs.chmodSync(MODEL_KEYS_FILE, 0o600); } catch {}
}
function setModelKey(ref, key) {
  const keys = loadModelKeys();
  if (key) keys[ref] = key; else delete keys[ref];
  saveModelKeys(keys);
}
function getModelKey(ref) {
  return String(loadModelKeys()[ref] || "");
}

function mask(value) {
  if (!value) return "";
  const str = String(value);
  return str.length <= 8 ? "••••" : `${str.slice(0, 4)}••••${str.slice(-4)}`;
}

async function runBackup({ push = false, restoreFile = "" } = {}) {
  const settings = loadBackupSettings();
  const secrets = loadBackupSecrets();
  const env = {
    ...process.env,
    ZC_HOME: ZC_HOME_DIR,
    ZC_INCLUDE: Array.isArray(settings.include) && settings.include.length ? settings.include.join(",") : "config,memory,sessions",
    ZC_RETAIN: String(settings.retain || 7),
  };
  if (secrets.password) env.ZC_PASSWORD = secrets.password;
  env.ZC_MAGPIE = "1";
  env.ZC_MODELS_DIR = process.env.ZC_MODELS_DIR || "/data/models";
  env.ZC_MAGPIE_DIR = MAGPIE_CONFIG_DIR;
  env.ZC_TIMEOUT = "1800";
  if (push && secrets.repo && secrets.token) {
    env.ZC_PUSH = "1";
    env.GIT_REPO = secrets.repo;
    env.GIT_TOKEN = secrets.token;
  }
  const args = [];
  if (restoreFile) {
    args.push("restore");
    env.ZC_RESTORE_FILE = path.basename(restoreFile);
  }
  const { stdout, stderr } = await runFile("/bin/sh", [BACKUP_SCRIPT, ...args], {
    env,
    timeout: 30 * 60 * 1000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(stdout || ""), stderr: String(stderr || "") };
}

// 扫描当前可打包的数据（记忆 + 模型 + magpie 配置）：前端点备份前给预览，
function scanBackupSizes() {
  const memories = [];
  const models = [];
  const modelsDir = process.env.ZC_MODELS_DIR || "/data/models";
  const magpieDir = MAGPIE_CONFIG_DIR;
  const roots = [path.join(ZC_HOME_DIR, "data/memory"), MAGPIE_CONFIG_DIR];
  let total = 0;
  for (const root of roots) {
    for (const name of walkDir(root, 0)) {
      const { size } = name;
      if (name.isDir) continue;
      memories.push({ root, name: name.rel, size });
      total += size;
    }
  }
  const mstat = fs.existsSync(modelsDir) ? fs.statSync(modelsDir) : null;
  if (mstat) {
    for (const dirName of fs.readdirSync(modelsDir)) {
      const dir = path.join(modelsDir, dirName);
      let st;
      try { st = fs.lstatSync(dir); } catch { continue; }
      let size = 0;
      if (st.isDirectory()) {
        for (const f of walkDir(dir, 1, 3)) size += f.size;
      } else if (st.isFile()) size = st.size;
      models.push({ dir: dirName, size });
    }
  }
  const data = { memories, models, models_dir: modelsDir, model_root_exists: Boolean(mstat),
    magpie_dir: magpieDir, magpie_exists: fs.existsSync(magpieDir), total_bytes: total };
  const lines = [];
  if (memories.length) lines.push(`记忆文件 ${memories.length} 个 ${fmtBytes(total)}`);
  lines.push(`模型目录 ${models.length} 个 ${fmtBytes(models.reduce((s, m) => s + m.size, 0))}`);
  lines.push(`magpie 配置 ${data.magpie_exists ? "存在" : "缺失"}`);
  return { data: { ...data, text: lines.join("\n") }, text: lines.join("\n") };
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b < 1) return "0";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = b;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
  return `${i === 0 ? Math.round(n) : n.toFixed(1)}${units[i]}`;
}

function walkDir(dir, depth, maxDepth = 6, rel = "") {
  const out = [];
  if (depth > maxDepth) return out;
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of names) {
    const full = path.join(dir, ent.name);
    const relPath = rel ? `${rel}/${ent.name}` : ent.name;
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    out.push({ rel: relPath, size: st.size, isDir: ent.isDirectory() });
    if (ent.isDirectory()) out.push(...walkDir(full, depth + 1, maxDepth, relPath));
  }
  return out;
}

function listBackups() {
  let names = [];
  try { names = fs.readdirSync(BACKUP_DIR); } catch { return []; }
  return names.filter((name) => /^snap-.*\.tar\.gz(\.enc)?$/.test(name)).map((name) => {
    const stat = fs.statSync(path.join(BACKUP_DIR, name));
    return { name, size: stat.size, mtime: stat.mtime.toISOString() };
  }).sort((a, b) => b.mtime.localeCompare(a.mtime));
}

// ---------- 小满热更新（两段式：下载 → 客户确认重启） ----------
const XIAOMAN_APP_DIR = process.env.XIAOMAN_APP_DIR ||
  path.join(process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman", "app");
const XIAOMAN_UPDATE_SCRIPT = path.join(XIAOMAN_APP_DIR, "scripts/update.sh");
const XIAOMAN_UPDATE_STATE = path.join(process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman", "update-state.json");

function readUpdateState() {
  let st;
  try {
    st = JSON.parse(fs.readFileSync(XIAOMAN_UPDATE_STATE, "utf8"));
  } catch {
    st = { current: "", status: "idle", pending: "", message: "" };
  }
  // update-state.json 的 current 曾因 apply 自覆盖旧脚本而滞后一版。
  // 已安装的真实版本以 app/VERSION 为准，状态文件写错时也显示实际版本。
  try {
    const installed = fs.readFileSync(path.join(XIAOMAN_APP_DIR, "VERSION"), "utf8").trim();
    if (installed && st.current !== installed) st.current = installed;
  } catch {}
  return st;
}
// 内置更新源预设：GitHub 与 Gitee 二选一，客户在「关于」页直接点，不用手填地址。
// 这两个都是公开仓库，不需要任何凭据。
const UPDATE_SOURCE_PRESETS = [
  { id: "gitee", label: "Gitee（国内快）", url: "https://gitee.com/ikyz/xiaoman/raw/main/updates" },
  { id: "github", label: "GitHub", url: "https://raw.githubusercontent.com/xiaomancv/xiaoman/main/updates" },
];
function runUpdater(action, extraArg) {
  const args = [XIAOMAN_UPDATE_SCRIPT, action];
  if (extraArg) args.push(String(extraArg));
  // check-fast 只拉一个小文件，90 秒足够；check 逐文件探测要 5 分钟。
  const timeout = action === "download" || action === "check" ? 300000 : action === "check-fast" ? 90000 : 60000;
  return runFile("bash", args, {
    env: { ...process.env, HOME: process.env.HOME || "/opt/xiaoman" },
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
}

// 会话自定义名称：内核没有改会话名的接口，名字存网关侧一个 JSON 文件。
// 存服务端而不是浏览器 localStorage——换浏览器/换机器登录后名字还在。
const SESSION_NAMES_FILE = path.join(XIAOMAN_DATA_ROOT, "session-names.json");
function readSessionNames() {
  try {
    const raw = JSON.parse(fs.readFileSync(SESSION_NAMES_FILE, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}
function writeSessionNames(names) {
  try {
    fs.writeFileSync(SESSION_NAMES_FILE, JSON.stringify(names, null, 2), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
async function handleSessionNames(req, res, action) {
  if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
  try {
    if (action === "" && req.method === "GET") {
      return sendJson(res, 200, { names: readSessionNames() });
    }
    if (action === "" && req.method === "POST") {
      const body = await readJson(req);
      const id = String(body.id || "").trim();
      const name = String(body.name || "").trim().slice(0, 60);
      if (!id) return sendJson(res, 400, { error: "缺少会话 id" });
      const names = readSessionNames();
      if (!name) delete names[id];
      else names[id] = name;
      if (!writeSessionNames(names)) return sendJson(res, 500, { error: "保存失败：目录不可写" });
      return sendJson(res, 200, { ok: true, names });
    }
    return sendJson(res, 404, { error: "未知操作" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "操作失败" });
  }
}

// 人设：给不同会话配不同的提示词风格（默认 / 编程 / 攻防…）。
// 内核的 personality 文件是 agent 级的——同一 agent 的所有会话和 QQ 通道共享一份
// SOUL.md，改它等于全局改。这里改走网关侧：人设库存网关，每个会话记自己选了哪个，
// 前端在切换人设时把提示词拼进那一条消息（内核 WS 协议只有 message /
// approval_response / ask_response，没有 system 角色可插）。
// 只在切换时注一次，历史里的人设份数恒定，上下文压力不随轮次增长。
const PERSONAS_FILE = path.join(XIAOMAN_DATA_ROOT, "personas.json");
const SESSION_PERSONAS_FILE = path.join(XIAOMAN_DATA_ROOT, "session-personas.json");
const PERSONA_MAX_CHARS = 8000;
function readJsonFile(file, fallback) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : fallback;
  } catch {
    return fallback;
  }
}
function writeJsonFile(file, value) {
  try {
    fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
// 人设条目：{ id, title, content }。id 稳定，title 可改。
function readPersonas() {
  const raw = readJsonFile(PERSONAS_FILE, {});
  const out = {};
  for (const [id, item] of Object.entries(raw)) {
    if (!item || typeof item !== "object") continue;
    const key = String(id).trim();
    if (!key) continue;
    out[key] = {
      id: key,
      title: String(item.title || key).trim().slice(0, 40) || key,
      content: String(item.content || "").slice(0, PERSONA_MAX_CHARS),
    };
  }
  return out;
}
function readSessionPersonas() {
  const raw = readJsonFile(SESSION_PERSONAS_FILE, {});
  const out = {};
  for (const [id, persona] of Object.entries(raw)) {
    const key = String(id).trim();
    const value = String(persona || "").trim();
    if (key && value) out[key] = value;
  }
  return out;
}
// 人设库的增删查。
async function handlePersonas(req, res, action) {
  if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
  try {
    if (action === "" && req.method === "GET") {
      return sendJson(res, 200, {
        personas: readPersonas(),
        sessionPersonas: readSessionPersonas(),
      });
    }
    // 新建 / 更新：id 缺省就按标题生成一个稳定的 id。
    if (action === "" && req.method === "POST") {
      const body = await readJson(req);
      const title = String(body.title || "").trim().slice(0, 40);
      const content = String(body.content || "").slice(0, PERSONA_MAX_CHARS);
      const id = String(body.id || "").trim().slice(0, 40) || title;
      if (!id) return sendJson(res, 400, { error: "缺少人设标题" });
      if (!content.trim()) return sendJson(res, 400, { error: "人设内容不能为空" });
      const personas = readPersonas();
      personas[id] = { id, title: title || id, content };
      if (!writeJsonFile(PERSONAS_FILE, personas)) {
        return sendJson(res, 500, { error: "保存失败：目录不可写" });
      }
      return sendJson(res, 200, { ok: true, personas });
    }
    // 删除：同时清掉指向它的人设选择，否则会话会指向一个不存在的人设。
    if (action.startsWith("/") && req.method === "DELETE") {
      const id = decodeURIComponent(action.slice(1));
      if (!id) return sendJson(res, 400, { error: "缺少人设 id" });
      const personas = readPersonas();
      delete personas[id];
      if (!writeJsonFile(PERSONAS_FILE, personas)) {
        return sendJson(res, 500, { error: "保存失败：目录不可写" });
      }
      const mapping = readSessionPersonas();
      for (const [sid, pid] of Object.entries(mapping)) {
        if (pid === id) delete mapping[sid];
      }
      writeJsonFile(SESSION_PERSONAS_FILE, mapping);
      return sendJson(res, 200, { ok: true, personas, sessionPersonas: mapping });
    }
    return sendJson(res, 404, { error: "未知操作" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "操作失败" });
  }
}
// 会话 → 人设 的绑定。空值表示用默认人设。
async function handleSessionPersona(req, res, action) {
  if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
  try {
    if (action === "" && req.method === "GET") {
      return sendJson(res, 200, { sessionPersonas: readSessionPersonas() });
    }
    if (action === "" && req.method === "POST") {
      const body = await readJson(req);
      const id = String(body.id || "").trim();
      const persona = String(body.persona || "").trim();
      if (!id) return sendJson(res, 400, { error: "缺少会话 id" });
      const mapping = readSessionPersonas();
      if (!persona) delete mapping[id];
      else mapping[id] = persona;
      if (!writeJsonFile(SESSION_PERSONAS_FILE, mapping)) {
        return sendJson(res, 500, { error: "保存失败：目录不可写" });
      }
      return sendJson(res, 200, { ok: true, sessionPersonas: mapping });
    }
    return sendJson(res, 404, { error: "未知操作" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "操作失败" });
  }
}

async function handleUpdateApi(req, res, action, url) {
  if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
  if (!fs.existsSync(XIAOMAN_UPDATE_SCRIPT)) {
    return sendJson(res, 200, { available: false, state: readUpdateState(), message: "未安装热更新组件（旧版程序）" });
  }
  try {
    if (action === "status" && req.method === "GET") {
      const st = readUpdateState();
      // 默认不跑远程探测：check 会逐个试 manifest 里 21 个文件（含 50MB/70MB 的 bin），
      // 慢源上能拖到几分钟，「关于」页就一直转圈。改成按需探测——
      // ?probe=1 才真去查（带超时），不传就只报本地已知状态。
      const wantProbe = ["1", "true", "yes"].includes(String(url.searchParams.get("probe") || "").toLowerCase());
      const source = String(url.searchParams.get("source") || "").trim();
      // update.sh 认的是完整 URL，source 传的是预设 id —— 这里翻译成地址。
      // 传了不认识的 id 就当没指定，走脚本默认源。
      const preset = UPDATE_SOURCE_PRESETS.find((s) => s.id === source);
      const sourceUrl = preset ? preset.url : "";
      let remote = "";
      let filesAvailable = false;
      let probeError = "";
      let probeDone = false;
      if (wantProbe) {
        // 用 check-fast：只拉 VERSION 比版本号。原来的 check 会逐个探测 manifest 里
        // 21 个文件（含 50MB/70MB 的 bin，还要走镜像池重试），慢源上能拖到几分钟——
        // 这就是「关于」页一直转圈的根因。逐文件确认留给命令行 check。
        let checkOut = "";
        try {
          const r = await runUpdater("check-fast", sourceUrl || undefined);
          checkOut = String(r.stdout || "");
        } catch (e) {
          checkOut = String((e && e.stdout) || "");
          probeError = String((e && e.message) || e).slice(0, 300);
        }
        const out = checkOut.trim().split("\n").map((x) => x.trim());
        const line = out.find((x) => x.startsWith("UPDATE_AVAILABLE")) || "";
        if (line) remote = line.split(/\s+/)[2] || "";
        filesAvailable = out.includes("FILES_AVAILABLE");
        probeDone = true;
      }
      return sendJson(res, 200, {
        available: true,
        current: st.current || "",
        remote: remote,
        hasUpdate: (Boolean(remote) && remote !== st.current) || filesAvailable,
        state: st.status || "idle",
        pending: st.pending || "",
        message: st.message || "",
        probed: probeDone,
        probeError,
        source,
        sources: UPDATE_SOURCE_PRESETS,
      });
    }
    if (action === "download" && req.method === "POST") {
      const body = await readJson(req);
      const url = typeof body.url === "string" ? body.url.trim() : "";
      // 地址只允许 http(s) 或本地绝对路径，避免注入
      if (url && !/^https?:\/\//i.test(url) && !url.startsWith("/")) {
        return sendJson(res, 400, { error: "更新地址必须是 http(s):// 开头或本机绝对路径" });
      }
      // 后台下载：立即返回，前端轮询 /auth/update/progress 显示进度条。
      // 慢源下 120MB 要几十分钟，同步等必然触发前端/网关超时。
      try {
        const r = await runFile("bash", [XIAOMAN_UPDATE_SCRIPT, "download-async", url], {
          env: { ...process.env, HOME: process.env.HOME || "/opt/xiaoman" },
          timeout: 60000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return sendJson(res, 200, { ok: true, output: String(r.stdout || "").trim(), state: readUpdateState() });
      } catch (e) {
        // download-async 自身很快返回，只在「已有下载正在进行」时报错。
        return sendJson(res, 409, { ok: false, error: String((e && e.stderr) || (e && e.message) || e).slice(0, 300) });
      }
    }
    if (action === "progress" && req.method === "GET") {
      const progressFile = path.join(process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman", "download-progress.json");
      let p = { status: "idle", total: 0, done: 0, pct: 0, message: "" };
      try { p = JSON.parse(fs.readFileSync(progressFile, "utf8")); } catch {}
      // 残留进度自愈：进度写着 downloading 但没有下载进程在跑，说明是死掉的旧任务
      // （或旧版 check-fast 写的假进度），直接回 idle 让前端/用户能重新点下载，
      // 而不是轮询一份永不变化的 0%。真实下载有 update.sh _download-bg / download 进程。
      if (p && p.status === "downloading") {
        const age = Date.now() - new Date(p.updated_at || 0).getTime();
        const stale = !(age >= 0) || age > 10 * 60 * 1000;
        let alive = false;
        if (!stale) {
          try {
            const pidDirs = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
            for (const pid of pidDirs) {
              let cmd = "";
              try {
                cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
              } catch { continue; }
              const argv = cmd.split(/\s+/);
              if (!argv.some((a) => /update\.sh$/.test(a))) continue;
              // 只有 download / _download-bg 是真正的下载进程；download-async 是
              // 请求入口（短命），不能算作活进程。
              if (argv.includes("download") || argv.includes("_download-bg")) { alive = true; break; }
            }
          } catch {
            alive = true; // 读不到 /proc 时保守认为在跑，不退化成误判
          }
        }
        if (!alive) {
          p = { ...p, status: "idle", message: "上次下载任务已退出", updated_at: p.updated_at || "" };
        }
      }
      // 下载完成后一并返回待应用版本，前端据此切到「重启生效」按钮。
      const st = readUpdateState();
      return sendJson(res, 200, { ...p, pending: st.pending || "", state: st.status || "idle" });
    }
    if (action === "apply" && req.method === "POST") {
      const state = readUpdateState();
      const stageDir = path.join(process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman", "update-staged");
      if (state.status !== "pending" || !state.pending || !fs.existsSync(stageDir)) {
        return sendJson(res, 409, {
          ok: false,
          error: "没有待应用的新版，请先在「关于」页下载更新再重启",
          state,
        });
      }
      // 停服会先关掉网关自己，所以让子进程延迟执行，先给前端回包。
      // runUpdater 返回 Promise，必须链 catch，否则子进程失败会变成未处理 rejection 把网关带崩。
      setTimeout(() => {
        Promise.resolve()
          .then(() => runUpdater("apply"))
          .catch((e) => console.error("update apply:", e.stderr || e.message || e));
      }, 400);
      return sendJson(res, 200, { ok: true, message: "正在重启并应用新版，页面 shortly 会断开，请稍后刷新" });
    }
    if (action === "cancel" && req.method === "POST") {
      await runUpdater("cancel");
      return sendJson(res, 200, { ok: true, state: readUpdateState() });
    }
    return sendJson(res, 404, { error: "未知更新操作" });
  } catch (error) {
    return sendJson(res, 500, { error: String(error.message || error).slice(0, 500) });
  }
}

// ---------- 小满插件市场（发现/导入/卸载，代浏览器下载落盘） ----------
const MARKET_SOURCE_FILE = path.join(DATA_DIR, "market-source.json");
// 双源插件市场：gitee 优先（国内稳），github 兜底；可用 env 覆盖
const MARKET_SOURCES = (process.env.XIAOMAN_MARKET_SOURCE_URL ||
  "https://gitee.com/ikyz/xiaoman/raw/main/plugins/manifest.json " +
  "https://raw.githubusercontent.com/xiaomancv/xiaoman/main/plugins/manifest.json"
).split(/\s+/).filter(Boolean);
const DEFAULT_MARKET_SOURCE = MARKET_SOURCES[0];

function readMarketSource() {
  try {
    const saved = String(JSON.parse(fs.readFileSync(MARKET_SOURCE_FILE, "utf8")).url || "").trim();
    return saved || DEFAULT_MARKET_SOURCE;
  } catch { return DEFAULT_MARKET_SOURCE; }
}
// 双源列表（前端「发现」可选；未保存自定义源时按序探测）
function marketSourceList() { return MARKET_SOURCES.slice(); }
function writeMarketSource(url) {
  fs.writeFileSync(MARKET_SOURCE_FILE, JSON.stringify({ url }), { mode: 0o600 });
}
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}
function downloadToFile(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 4) return reject(new Error("重定向次数过多"));
    let u;
    try { u = new URL(url); } catch { return reject(new Error("URL 无效")); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error("只支持 http(s) 下载"));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.get(u, { headers: { "user-agent": "xiaoman-market" } }, (up) => {
      if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
        up.resume();
        return resolve(downloadToFile(new URL(up.headers.location, u).href, dest, redirects + 1));
      }
      if (up.statusCode !== 200) { up.resume(); return reject(new Error(`下载失败 HTTP ${up.statusCode}`)); }
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(dest);
      let size = 0, failed = false;
      up.on("data", (chunk) => {
        size += chunk.length;
        if (size > 64 * 1024 * 1024) { failed = true; req.destroy(); out.destroy(); reject(new Error("文件超过 64MB 上限")); return; }
        hash.update(chunk);
      });
      up.pipe(out);
      out.on("finish", () => { if (!failed) resolve({ sha256: hash.digest("hex"), size }); });
      out.on("error", reject);
      up.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("下载超时")));
    req.on("error", reject);
  });
}

// 整包安装：清单条目带 files 数组（manifest.toml + wasm + setup 资产）。
// 渠道包走 `zeroclaw plugin install --channel-alias` 一条完成装+绑+建配置条目；
// setup.js/setup.json 不进内核目录，落到 PLUGIN_SETUP_DIR 供 setup 执行器使用。

// 内核 peer_groups 是 map（additionalProperties → PeerGroupConfig）。
// 读 map 里的子键（peer_groups.<name>.external_peers）时，内核要求 <name> 这个
// map key **已经存在**，否则返回 404 path_not_found——哪怕 schema 里明明有这个字段。
// 建 map key 用 POST /api/config/map-key?path=<map>&key=<key>（PUT 会 405）。
// 新装机器上模板里的 peer 组会被守卫清掉（所有通道默认禁用 → 组失去通道），
// 于是第一次扫码写白名单必然 404。这里在读之前按需补建。
async function ensureMapKey(mapPath, key, headers, defaults = {}) {
  const created = await postUpstream(
    `/api/config/map-key?path=${encodeURIComponent(mapPath)}&key=${encodeURIComponent(key)}`,
    headers,
    JSON.stringify({ value: defaults }),
    "POST",
  ).catch(() => null);
  if (!created || created.status >= 300) return false;
  const body = created.data && typeof created.data === "object" ? created.data : {};
  return body.created !== false;
}

// peer_groups.<name>.* 这类路径：读之前先把 <name> 建出来。
// 从路径里切出 map 路径与 key（peer_groups.qq_default.external_peers →
// map=peer_groups、key=qq_default、子键=external_peers）。
async function ensurePeerGroupKey(listPath, headers) {
  const parts = String(listPath).split(".");
  if (parts.length < 3 || parts[0] !== "peer_groups") return false;
  return ensureMapKey("peer_groups", parts[1], headers, { channel: "qq" });
}

// 读/写内核配置里的字符串数组（agents.<agent>.channels、peer_groups.*.external_peers）。
// 内核 schema 只认整表写，setup.js 无法自己读改写这类数组，由网关代为读改写。
async function readConfigList(listPath, headers) {
  const cur = await postUpstream(
    `/api/config/prop?path=${encodeURIComponent(listPath)}`,
    headers,
    "",
    "GET",
  );
  if (cur.status === 404) {
    // map 子键不存在：先补建 map key 再读一次。
    const built = await ensurePeerGroupKey(listPath, headers);
    if (built) {
      const retry = await postUpstream(
        `/api/config/prop?path=${encodeURIComponent(listPath)}`,
        headers,
        "",
        "GET",
      );
      if (retry.status < 400) return parseConfigListValue(retry.data);
    }
  }
  if (cur.status >= 400) throw new Error(`读取 ${listPath} 失败（HTTP ${cur.status}）`);
  return parseConfigListValue(cur.data);
}

// 内核把 string-array 序列化成 JSON 字符串返回（如 "[\"a\",\"b\"]"）。
// 直接当数组判断会读成空列表，后续整表写入就会抹掉机器上已有的条目。
function parseConfigListValue(data) {
  const body = data && typeof data === "object" ? data : {};
  let raw = body.value ?? body.data ?? [];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) raw = parsed;
    } catch {}
  }
  return Array.isArray(raw) ? raw.map(String) : [];
}

async function writeConfigList(listPath, list, headers) {
  const w = await postUpstream(
    "/api/config/prop",
    headers,
    JSON.stringify({ path: listPath, value: list }),
    "PUT",
  );
  if (w.status >= 400) throw new Error(`写入 ${listPath} 失败（HTTP ${w.status}）`);
}

async function appendConfigListItem(listPath, item, headers) {
  const list = await readConfigList(listPath, headers);
  if (list.includes(item)) return;
  list.push(item);
  await writeConfigList(listPath, list, headers);
}

async function removeConfigListItem(listPath, item, headers) {
  const list = await readConfigList(listPath, headers);
  const next = list.filter((v) => v !== item);
  if (next.length === list.length) return;
  await writeConfigList(listPath, next, headers);
}

// 删内核 map 里的一个 key（channels.qq.default → map=channels.qq、key=default）。
// 404 = 这个 key 本来就不存在，按「已清理」算，不当失败——卸载必须幂等。
async function removeConfigMapKey(mapPath, key, headers) {
  const r = await postUpstream(
    `/api/config/map-key?path=${encodeURIComponent(mapPath)}&key=${encodeURIComponent(key)}`,
    headers,
    "",
    "DELETE",
  ).catch(() => null);
  if (!r) return false;
  return r.status >= 200 && r.status < 300;
}

// 删内核 map 里的一个 key（channels.qq.default → map=channels.qq、key=default）。
// 内核的 map-key DELETE 只认「字段齐全」的实例：像 [channels.qq.default] 只有
// app_id、缺 app_secret 这种残缺配置（扫码中途失败、模板遗留都会留下），
// 内核自己都判为未配置，DELETE 直接回 404 拒绝删。
// 这种残缺实例在 /api/config/list 里也看不见（查出来是空的），网关层补不出
// 缺了哪些字段。办法是先用 POST map-key 把这个 key 按默认必填值补成一个
// 合法实例（POST 对已存在的 key 是幂等的，不会覆盖原值），再 DELETE 一次。
async function removeConfigMapKeyForce(mapPath, key, headers) {
  if (await removeConfigMapKey(mapPath, key, headers)) return true;
  // 再试一次：配置守卫刚清过 map key 时，第一次 DELETE 可能正好撞上。
  if (await removeConfigMapKey(mapPath, key, headers)) return true;
  // 补建：让内核按 schema 把必填字段填上（值是占位符，删完就没了）。
  await postUpstream(
    `/api/config/map-key?path=${encodeURIComponent(mapPath)}&key=${encodeURIComponent(key)}`,
    headers,
    JSON.stringify({ value: {} }),
    "POST",
  ).catch(() => null);
  return removeConfigMapKey(mapPath, key, headers);
}

// 把某个渠道引用（如 qq.default）从所有 agent 的渠道列表里摘掉。
// agent 名字机器上可能不同，按 config/list 里实际存在的 agents.*.channels 逐个改。
async function removeChannelRefEverywhere(ref, headers) {
  const list = await postUpstream("/api/config/list", headers, "", "GET").catch(() => null);
  const paths = configEntries(list)
    .filter((e) => e && /^agents\.[^.]+\.channels$/.test(String(e.path || "")))
    .map((e) => String(e.path));
  let removed = 0;
  for (const p of paths) {
    try {
      const before = await readConfigList(p, headers);
      if (!before.includes(ref)) continue;
      await writeConfigList(p, before.filter((v) => v !== ref), headers);
      removed += 1;
    } catch {}
  }
  return removed;
}

// 把旧版 wasm 通道插件停用并从 agent 渠道列表摘掉（不再创建 zpi1 配置条目）。
// 内核插件目录里的旧包也删掉，避免 reload 后又被识别成通道插件。
// channelAlias 是旧插件注册进 agents.<agent>.channels 的别名（如 qq → plugin.qq），
// 与包名不同；不传则退回用包名。
async function disableLegacyChannelPlugin(pluginName, channelAlias, headers, resolvePluginsDir) {
  const name = String(pluginName || "").trim();
  if (!name) return;
  const alias = String(channelAlias || name).trim();
  try {
    await removeConfigListItem("agents.complex_agent.channels", `plugin.${alias}`, headers);
  } catch {}
  try {
    await postUpstream(
      "/api/config/prop",
      headers,
      JSON.stringify({ path: "plugins.enabled", value: false }),
      "PUT",
    ).catch(() => {});
  } catch {}
  const zcBin = resolveZcBin();
  if (zcBin) {
    try { await runFile(zcBin, ["plugin", "remove", name], { timeout: 60000, maxBuffer: 1024 * 1024 }); } catch {}
  }
  try {
    const pluginsDir = await resolvePluginsDir();
    fs.rmSync(path.join(pluginsDir, name), { recursive: true, force: true });
  } catch {}
}

async function installPackage(body, headers, resolvePluginsDir) {
  const name = String(body.name || "").trim().replace(/[^\w.-]/g, "_");
  if (!name || name === "." || name === ".." || path.basename(name) !== name) {
    throw new Error("插件包名不合法");
  }
  const tmpRoot = path.join(DATA_DIR, `.pkg-${name}-${Date.now()}`);
  fs.mkdirSync(tmpRoot, { recursive: true });
  try {
    for (const f of body.files) {
      const rel = String((f && f.path) || "");
      if (!rel || rel.includes("..") || path.isAbsolute(rel)) throw new Error(`包内路径不合法：${rel}`);
      const dest = path.join(tmpRoot, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const u = String(f.url || "");
      if (!/^https?:\/\//i.test(u) && !u.startsWith("/")) {
        throw new Error(`${rel} 的地址必须是 http(s):// 或服务器本机绝对路径`);
      }
      if (u.startsWith("/")) {
        fs.copyFileSync(u, dest);
        if (f.sha256) {
          const actual = sha256File(dest);
          if (actual !== String(f.sha256).toLowerCase()) throw new Error(`${rel} SHA256 校验失败，已放弃安装`);
        }
      } else {
        const dl = await downloadToFile(u, dest);
        if (f.sha256 && dl.sha256 !== String(f.sha256).toLowerCase()) {
          throw new Error(`${rel} SHA256 校验失败，已放弃安装`);
        }
      }
    }
    // setup 资产独立存放，不随包进内核插件目录
    const setupDest = path.join(PLUGIN_SETUP_DIR, name);
    const hasSetup = ["setup.js", "setup.json"].some((f) => fs.existsSync(path.join(tmpRoot, f)));
    if (hasSetup) {
      fs.rmSync(setupDest, { recursive: true, force: true });
      fs.mkdirSync(setupDest, { recursive: true });
      for (const f of ["setup.js", "setup.json"]) {
        const src = path.join(tmpRoot, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(setupDest, f));
        fs.rmSync(src, { force: true });
      }
    }
    const installCfg = body.install && typeof body.install === "object" ? body.install : null;
    let installedVia = "copy";
    if (installCfg && installCfg.mode === "setup-only") {
      // setup-only 包只装扫码/表单资产，不装任何通道插件——通道是内核原生实现。
      // 顺带清掉旧版 wasm 通道插件，避免与原生通道双开。
      installedVia = "setup-only";
      const legacy = String(installCfg.cleanupPlugin || "").trim();
      // 旧 wasm 通道别名（qq → plugin.qq），与包名不同，清单里用 cleanupChannelAlias 指定。
      const legacyAlias = String(installCfg.cleanupChannelAlias || "").trim();
      if (legacy) await disableLegacyChannelPlugin(legacy, legacyAlias, headers, resolvePluginsDir);
    } else if (installCfg && installCfg.channelAlias) {
      const zcBin = resolveZcBin();
      if (!zcBin) throw new Error("找不到 zeroclaw 可执行文件，无法安装渠道插件");
      const args = ["plugin", "install", tmpRoot, "--channel-alias", String(installCfg.channelAlias)];
      const egress = String(installCfg.egress || "declared");
      if (egress === "declared" || egress === "none") args.push("--egress", egress);
      try {
        await runFile(zcBin, args, { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
        installedVia = "kernel";
      } catch (error) {
        // 这版内核没有 plugin 子命令（unrecognized subcommand 'plugin'），
        // wasm 通道插件装不了。退一步按普通插件装进插件目录：内核照样按
        // manifest 识别它，至少不会让整个安装直接失败。
        const detail = String(error.stderr || error.message || error);
        if (!/unrecognized subcommand|unknown subcommand/i.test(detail)) {
          throw new Error(`内核安装失败：${detail.slice(0, 400)}`);
        }
        const pluginsDir = await resolvePluginsDir();
        fs.mkdirSync(pluginsDir, { recursive: true });
        const dest = path.join(pluginsDir, name);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(tmpRoot, dest, { recursive: true });
        installedVia = "copy";
      }
    } else {
      // 工具型插件：整目录落进插件目录，reload 后内核按 manifest 识别
      const pluginsDir = await resolvePluginsDir();
      fs.mkdirSync(pluginsDir, { recursive: true });
      const dest = path.join(pluginsDir, name);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(tmpRoot, dest, { recursive: true });
    }
    await postUpstream("/admin/reload", headers, "", "POST").catch(() => {});
    return { ok: true, name, package: true, installedVia, setup: fs.existsSync(path.join(setupDest, "setup.json")) };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

async function handleMarketApi(req, res, action) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  const headers = { authorization: `Bearer ${session.token}` };
  // 插件目录以内核 /api/plugins 返回的 plugins_dir 为准，拿不到才退回默认
  const resolvePluginsDir = async () => {
    const pluginsRes = await postUpstream("/api/plugins", headers, "", "GET").catch(() => ({ data: {} }));
    return (pluginsRes.data && pluginsRes.data.plugins_dir) ||
      process.env.XIAOMAN_PLUGINS_DIR || path.join(ZC_HOME_DIR, "plugins");
  };
  try {
    if (action === "catalog" && req.method === "GET") {
      const url = new URL(req.url, "http://localhost");
      const source = url.searchParams.get("url") || readMarketSource();
      const pluginsRes = await postUpstream("/api/plugins", headers, "", "GET").catch(() => ({ data: {} }));
      const installed = (pluginsRes.data && pluginsRes.data.plugins) || [];
      // 渠道包（kernel 事务安装）不进 /api/plugins；setup 资产还在就算已安装，
      // 否则市场条目永远显示「安装」、卸载重装后状态对不上。
      const installedNames = new Set(installed.map((p) => String(p.name || p.alias || "")));
      const installedFiles = new Set(installed.map((p) => String(p.file || "")));
      try {
        for (const entry of fs.readdirSync(PLUGIN_SETUP_DIR)) {
          if (!installedNames.has(entry) && !installedFiles.has(entry)) {
            installed.push({ name: entry, alias: entry, kind: "channel", source: "package" });
          }
        }
      } catch {}
      let catalog = null, catalogError = "";
      if (source) {
        const tmp = path.join(DATA_DIR, ".market-manifest.tmp");
        try {
          await downloadToFile(source, tmp);
          catalog = JSON.parse(fs.readFileSync(tmp, "utf8"));
        } catch (error) { catalogError = String(error.message || error); }
        try { fs.unlinkSync(tmp); } catch {}
      }
      return sendJson(res, 200, {
        source,
        catalog,
        catalogError,
        installed,
        pluginsDir: (pluginsRes.data && pluginsRes.data.plugins_dir) || "",
      });
    }
    if (action === "setups" && req.method === "GET") {
      // 已装插件的 setup 声明（setup.json），前端据此外渲染扫码/表单卡片。
      const setups = {};
      try {
        for (const entry of fs.readdirSync(PLUGIN_SETUP_DIR)) {
          const file = path.join(PLUGIN_SETUP_DIR, entry, "setup.json");
          if (!fs.existsSync(file)) continue;
          try { setups[entry] = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
        }
      } catch {}
      return sendJson(res, 200, { setups });
    }
    if (action === "source" && req.method === "POST") {
      const body = await readJson(req);
      const u = String(body.url || "").trim();
      if (u && !/^https?:\/\//i.test(u) && !u.startsWith("/")) {
        return sendJson(res, 400, { error: "市场源必须是 http(s):// 或本机绝对路径（指向 manifest.json）" });
      }
      writeMarketSource(u);
      return sendJson(res, 200, { ok: true });
    }
    if ((action === "install" || action === "import") && req.method === "POST") {
      const body = await readJson(req);
      // 整包条目（files 数组）：manifest + wasm + setup 走内核安装事务
      if (Array.isArray(body.files) && body.files.length) {
        try {
          const r = await installPackage(body, headers, resolvePluginsDir);
          return sendJson(res, 200, r);
        } catch (error) {
          return sendJson(res, 400, { error: String(error.message || error).slice(0, 500) });
        }
      }
      const u = String(body.url || "").trim();
      const sha = String(body.sha256 || "").trim().toLowerCase();
      let name = String(body.name || "").trim();
      if (!/^https?:\/\//i.test(u) && !u.startsWith("/")) {
        return sendJson(res, 400, { error: "插件地址必须是 http(s):// 或服务器本机绝对路径" });
      }
      if (!name) {
        name = u.startsWith("/") ? path.basename(u) : (() => { try { return decodeURIComponent(new URL(u).pathname.split("/").pop() || ""); } catch { return ""; } })();
      }
      name = name.replace(/[^\w.-]/g, "_");
      if (!name || name === "." || name === ".." || path.basename(name) !== name) {
        return sendJson(res, 400, { error: "插件文件名不合法" });
      }
      const pluginsDir = await resolvePluginsDir();
      fs.mkdirSync(pluginsDir, { recursive: true });
      const dest = path.join(pluginsDir, name);
      const tmp = `${dest}.download`;
      let dl;
      try {
        if (u.startsWith("/")) {
          fs.copyFileSync(u, tmp);
          dl = { sha256: sha256File(tmp), size: fs.statSync(tmp).size };
        } else {
          dl = await downloadToFile(u, tmp);
        }
        if (sha && dl.sha256 !== sha) {
          throw new Error(`SHA256 校验失败（期望 ${sha.slice(0, 12)}…，实际 ${dl.sha256.slice(0, 12)}…），已放弃安装`);
        }
        fs.renameSync(tmp, dest);
      } catch (error) {
        try { fs.unlinkSync(tmp); } catch {}
        return sendJson(res, 400, { error: String(error.message || error).slice(0, 500) });
      }
      await postUpstream("/admin/reload", headers, "", "POST").catch(() => {});
      return sendJson(res, 200, { ok: true, file: dest, sha256: dl.sha256, size: dl.size });
    }
    if (action === "uninstall" && req.method === "POST") {
      const body = await readJson(req);
      const name = String(body.name || "").trim();
      if (!/^[\w.-]+$/.test(name) || name === "." || name === "..") {
        return sendJson(res, 400, { error: "插件名不合法" });
      }
      const pluginsDir = await resolvePluginsDir();
      const target = path.join(pluginsDir, name);
      if (!target.startsWith(pluginsDir + path.sep)) return sendJson(res, 400, { error: "插件名不合法" });

      // 插件要清哪些内核配置，由插件自己的 setup.json 声明（核心不认识 QQ，
      // 也不该认识别的平台）。老插件没有这段声明，就只做文件清理。
      const decl = await readPluginUninstallDecl(name);
      const cleaned = { channelRefs: [], deletedKeys: [] };
      // 顺序要紧：先把渠道引用从 agent 渠道列表里摘掉，再删渠道实例。
      // 反过来内核会报「agents.X.channels[i] = qq.default 但 channels.qq.default 未配置」。
      for (const ref of Array.isArray(decl.removeChannelRefs) ? decl.removeChannelRefs : []) {
        const item = String(ref || "").trim();
        if (!item) continue;
        try {
          if (await removeChannelRefEverywhere(item, headers)) cleaned.channelRefs.push(item);
        } catch {}
      }
      for (const keyPath of Array.isArray(decl.deleteMapKeys) ? decl.deleteMapKeys : []) {
        const parts = String(keyPath || "").split(".");
        if (parts.length < 2) continue;
        const mapPath = parts.slice(0, -1).join(".");
        const key = parts[parts.length - 1];
        try {
          if (await removeConfigMapKeyForce(mapPath, key, headers)) cleaned.deletedKeys.push(keyPath);
        } catch {}
      }

      // 内核装的 wasm 包走 `plugin remove`；这版内核可能没有 plugin 子命令，
      // 失败不挡后面的文件清理。
      const zcBin = resolveZcBin();
      let removedByKernel = false;
      if (zcBin) {
        try {
          await runFile(zcBin, ["plugin", "remove", name], { timeout: 60000, maxBuffer: 1024 * 1024 });
          removedByKernel = true;
        } catch {}
      }
      let removedFiles = false;
      if (fs.existsSync(target)) {
        const st = fs.statSync(target);
        if (st.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
        else fs.unlinkSync(target);
        removedFiles = true;
      }
      // 随包的 setup 资产一并清掉
      const setupDir = path.join(PLUGIN_SETUP_DIR, name);
      const hadSetup = fs.existsSync(setupDir);
      fs.rmSync(setupDir, { recursive: true, force: true });
      // 什么都没找到 = 这个插件压根没装过，别报「插件目录里没找到这个文件」，
      // 那种话术会让人以为是文件丢了，实际是卸载逻辑走错了路。
      if (!removedFiles && !removedByKernel && !hadSetup && !cleaned.channelRefs.length && !cleaned.deletedKeys.length) {
        return sendJson(res, 404, { error: `插件 ${name} 没有安装` });
      }
      const applied = await applyConfigOrRecover(headers);
      // 渠道实例增删要内核完整重启才认（原生通道注册表不靠 reload 重建），
      // 和 setup 保存时一样。不重启的话 QQ 渠道还挂着，用户以为没卸掉。
      let restarted = false;
      if (cleaned.deletedKeys.length || cleaned.channelRefs.length) {
        try {
          await activateKernelConfig(headers);
          restarted = true;
        } catch {}
      }
      return sendJson(res, 200, {
        ok: true,
        removedByKernel,
        removedFiles,
        cleaned,
        restarted,
        applied,
        message: decl.message || "",
      });
    }
    return sendJson(res, 404, { error: "未知插件市场操作" });
  } catch (error) {
    return sendJson(res, 500, { error: String(error.message || error).slice(0, 500) });
  }
}

// ===== 插件 setup 执行器（协议逻辑在插件包自带的 setup.js 里，核心只负责跑） =====
// 约定：setup.js 从 stdin 读一行 JSON {action, params}，向 stdout 写一行 JSON
// {ok:true, data} 或 {ok:false, error}。会话状态由 setup.js 自己落盘管理，核心无
// 状态、不理解动作内容。setup.js 可在 data.configOps 返回 [[路径, 值], …]，由网关
// 统一写入内核配置并 reload——写哪条路径同样由插件决定，核心零平台知识。
const SETUP_TIMEOUT_MS = 30 * 1000;

// 原生通道注册表变化靠 /admin/reload 不一定重建，需要 daemon 完整重启。
// 裸机：读 daemon.pid 精确停止，复用 start.sh 里的启动命令重新拉起。
// 容器：写 restart flag 后精确停止，由 entrypoint 监督拉起。
async function activateKernelConfig() {
  const dataRoot = process.env.XIAOMAN_DATA_ROOT || "/opt/xiaoman";
  const appDir = XIAOMAN_APP_DIR;
  const container = String(process.env.XIAOMAN_CONTAINER || "") === "1";
  const flag = process.env.XIAOMAN_KERNEL_RESTART_FLAG || path.join(dataRoot, "kernel-restart.flag");
  const script = path.join(appDir, "scripts", "restart-kernel.sh");
  if (!fs.existsSync(script)) {
    throw new Error(`找不到重启脚本 ${script}`);
  }
  const result = await runFile("bash", [script], {
    timeout: 90000,
    maxBuffer: 1024 * 1024,
    env: {
      ...process.env,
      XIAOMAN_APP_DIR: appDir,
      XIAOMAN_DATA_ROOT: dataRoot,
      XIAOMAN_CONTAINER: container ? "1" : "0",
      XIAOMAN_KERNEL_RESTART_FLAG: flag,
    },
  }).catch((error) => {
    throw new Error(`内核重启失败：${String(error.stderr || error.message || error).slice(0, 400)}`);
  });
  return String(result.stdout || "").trim();
}

function runPluginSetupScript(scriptPath, input) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [scriptPath], {
        cwd: path.dirname(scriptPath),
        env: process.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ ok: false, error: String(error.message || error) });
      return;
    }
    let out = "", err = "";
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, SETUP_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, error: String(error.message || error) });
    });
    child.on("close", () => {
      clearTimeout(timer);
      const line = out.split("\n").map((s) => s.trim()).filter(Boolean).pop();
      if (!line) {
        resolve({ ok: false, error: (err.trim() || "setup 脚本没有输出").slice(0, 300) });
        return;
      }
      try {
        const parsed = JSON.parse(line);
        resolve(parsed && typeof parsed.ok === "boolean" ? parsed : { ok: true, data: parsed });
      } catch {
        resolve({ ok: false, error: "setup 脚本输出不是 JSON" });
      }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

// 插件自己声明「卸载时要清掉哪些内核配置」。
// 核心不认识 QQ，也不该认识别的平台——所以清哪些渠道实例、哪些 peer_group，
// 由插件包的 setup.json 写在 uninstall 段里。
// 本机装的那份 setup.json 可能是老版本、没有这段声明，这时回市场清单里找同一个包
// 的最新声明——市场清单是线上拉的，比本机装的那份新。
async function readPluginUninstallDecl(pluginName) {
  try {
    const file = path.join(PLUGIN_SETUP_DIR, pluginName, "setup.json");
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const u = parsed && parsed.uninstall;
      if (u && typeof u === "object") return u;
    }
  } catch {}
  return readPluginUninstallDeclFromCatalog(pluginName);
}

// 从市场清单里取插件的卸载声明。市场清单是线上拉的，声明跟着新版本走。
async function readPluginUninstallDeclFromCatalog(pluginName) {
  const source = readMarketSource();
  if (!source) return {};
  const tmp = path.join(DATA_DIR, ".market-uninstall.tmp");
  try {
    await downloadToFile(source, tmp);
    const catalog = JSON.parse(fs.readFileSync(tmp, "utf8"));
    const items = Array.isArray(catalog && catalog.plugins) ? catalog.plugins : [];
    const entry = items.find((p) => p && String(p.name || "") === pluginName);
    const u = entry && entry.uninstall;
    return u && typeof u === "object" ? u : {};
  } catch {
    return {};
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

async function handlePluginSetupApi(req, res, pluginName, action) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  if (!/^[\w.-]+$/.test(pluginName || "") || pluginName === "." || pluginName === "..") {
    return sendJson(res, 400, { error: "插件名不合法" });
  }
  if (action && !/^[\w.-]+$/.test(action)) {
    return sendJson(res, 400, { error: "动作名不合法" });
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "setup 只支持 POST" });
  try {
    const params = await readJson(req);
    const headers = { authorization: `Bearer ${session.token}` };
    const script = path.join(PLUGIN_SETUP_DIR, pluginName, "setup.js");
    if (!fs.existsSync(script)) {
      return sendJson(res, 404, { error: "该插件没有随包的 setup 脚本" });
    }
    const result = await runPluginSetupScript(script, { action: String(action || ""), params: params || {} });
    if (!result.ok) return sendJson(res, 400, { error: result.error || "setup 执行失败" });
    const data = result.data || {};
    const ops = Array.isArray(data.configOps) ? data.configOps : [];
    if (ops.length) {
      // 数组操作：路径以 .append/.remove 结尾表示向字符串数组追加/删除元素。
      // 内核 schema 只认整表写，setup.js 无法自己读改 agents.<agent>.channels
      // 或 peer_groups.*.external_peers 这类数组，由网关读改写整表。
      // 执行顺序：先 removals，再 appends，最后 plainOps——保证先摘旧通道再加新通道。
      const isSuffixed = (op, suffix) => String((op && op[0]) || "").endsWith(suffix);
      const removes = ops.filter((op) => isSuffixed(op, ".remove"));
      const appends = ops.filter((op) => isSuffixed(op, ".append"));
      const plainOps = ops.filter((op) => !isSuffixed(op, ".append") && !isSuffixed(op, ".remove"));
      for (const op of removes) {
        const listPath = String(op[0]).replace(/\.remove$/, "");
        const item = String(op[1] || "");
        if (!listPath || !item) continue;
        await removeConfigListItem(listPath, item, headers);
      }
      for (const op of appends) {
        const listPath = String(op[0]).replace(/\.append$/, "");
        const item = String(op[1] || "");
        if (!listPath || !item) continue;
        await appendConfigListItem(listPath, item, headers);
      }
      for (const op of plainOps) {
        const propPath = String((op && op[0]) || "");
        if (!propPath) continue;
        const r = await postUpstream(
          "/api/config/prop",
          headers,
          JSON.stringify({ path: propPath, value: op[1] }),
          "PUT",
        );
        if (r.status >= 400) throw new Error(`写入 ${propPath} 失败（HTTP ${r.status}）`);
      }
      await postUpstream("/admin/reload", headers, "", "POST").catch(() => {});
      data.saved = true;
      // 原生通道注册表变化靠 reload 不一定生效，需要 daemon 完整重启。
      if (data.activateKernel) {
        try {
          await activateKernelConfig(headers);
          data.restarted = true;
        } catch (error) {
          return sendJson(res, 200, {
            ...data,
            saved: true,
            restarted: false,
            restartError: String(error.message || error).slice(0, 400),
          });
        }
      }
    }
    return sendJson(res, 200, data);
  } catch (error) {
    return sendJson(res, 500, { error: String(error.message || error).slice(0, 500) });
  }
}

// zeroclaw CLI 位置：整包安装/卸载要跑 `plugin install/bind/remove`。
function resolveZcBin() {
  const candidates = [
    process.env.XIAOMAN_ZC_BIN,
    path.join(XIAOMAN_APP_DIR, "bin", "zeroclaw"),
    path.join(__dirname, "..", "bin", "zeroclaw"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch {}
  }
  return null;
}

async function handleBackupApi(req, res, action) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  try {
    if (action === "status" && req.method === "GET") {
      const settings = loadBackupSettings();
      const secrets = loadBackupSecrets();
      return sendJson(res, 200, {
        settings: {
          include: settings.include || ["config", "memory", "sessions"],
          retain: settings.retain || 7,
          encrypted: Boolean(secrets.password),
          repo: mask(secrets.repo),
          hasToken: Boolean(secrets.token),
          autoPush: settings.autoPush === true,
          pushHour: Number.isInteger(settings.pushHour) ? settings.pushHour : 4,
          lastPush: settings.lastPush || "",
          lastPushStatus: settings.lastPushStatus || "",
        },
        backups: listBackups(),
      });
    }
    if (action === "settings" && req.method === "POST") {
      const body = await readJson(req);
      const settings = loadBackupSettings();
      const secrets = loadBackupSecrets();
      const allow = ["config", "memory", "sessions", "logs", "knowledge"];
      if (Array.isArray(body.include)) {
        settings.include = body.include.filter((item) => allow.includes(item));
        if (!settings.include.length) settings.include = ["config"];
      }
      const retain = Number(body.retain);
      if (Number.isInteger(retain) && retain >= 1 && retain <= 60) settings.retain = retain;
      if (typeof body.autoPush === "boolean") settings.autoPush = body.autoPush;
      const pushHour = Number(body.pushHour);
      if (Number.isInteger(pushHour) && pushHour >= 0 && pushHour <= 23) settings.pushHour = pushHour;
      if (typeof body.repo === "string") {
        const repo = body.repo.trim();
        if (repo && !repo.startsWith("https://")) return sendJson(res, 400, { error: "gitee 仓库地址必须是 https:// 开头" });
        if (repo) secrets.repo = repo; else delete secrets.repo;
      }
      if (typeof body.token === "string" && body.token.trim()) secrets.token = body.token.trim();
      if (typeof body.password === "string" && body.password) secrets.password = body.password;
      if (body.clearPassword === true) delete secrets.password;
      if (body.clearToken === true) delete secrets.token;
      saveBackupSettings(settings);
      saveBackupSecrets(secrets);
      return sendJson(res, 200, { ok: true });
    }
    if (action === "now" && req.method === "POST") {
      const body = await readJson(req);
      const result = await runBackup({ push: Boolean(body.push) });
      const sizes = scanBackupSizes();
      return sendJson(res, 200, {
        ok: true,
        output: result.stdout.trim(),
        error: result.stderr.trim(),
        sources_text: sizes.text,
        sources: sizes.data,
      });
    }
    if (action === "sources" && req.method === "GET") {
      const sizes = scanBackupSizes();
      return sendJson(res, 200, { ...sizes.data, text: sizes.text });
    }
    if (action === "restore" && req.method === "POST") {
      const body = await readJson(req);
      const name = String(body.name || "");
      if (!/^snap-.*\.tar\.gz(\.enc)?$/.test(name)) return sendJson(res, 400, { error: "无效的备份文件名" });
      const result = await runBackup({ restoreFile: name });
      return sendJson(res, 200, { ok: true, output: result.stdout.trim(), error: result.stderr.trim() });
    }
    return sendJson(res, 404, { error: "未知备份接口" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "备份操作失败" });
  }
}

async function maybeAutoPush() {
  try {
    const settings = loadBackupSettings();
    if (settings.autoPush !== true) return;
    const hour = Number.isInteger(settings.pushHour) ? settings.pushHour : 4;
    if (new Date().getUTCHours() !== hour) return;
    const day = new Date().toISOString().slice(0, 10);
    if (settings.lastAutoPushDay === day) return;
    settings.lastAutoPushDay = day;
    saveBackupSettings(settings);
    const result = await runBackup({ push: true });
    settings.lastPush = new Date().toISOString();
    settings.lastPushStatus = /PUSH ok/.test(result.stdout) ? "ok" : (result.stderr.trim() || "failed");
    saveBackupSettings(settings);
    console.log(`auto push ${day}: ${settings.lastPushStatus}`);
  } catch (error) {
    console.error("auto push error:", error.message);
  }
}


const MAGPIE_CLI = process.env.MAGPIE_CLI || "/data/zeroclaw/magpie-cli";
const MAGPIE_GATEWAY_URI = "http://127.0.0.1:3425/v1/chat/completions";

async function upstreamApi(req, method, requestPath, body) {
  const session = getSession(req);
  if (!session) return { status: 401, data: { error: "请先登录控制台" } };
  const headers = { authorization: `Bearer ${session.token}` };
  let payload = "";
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return postUpstream(requestPath, headers, payload);
}

async function runMagpie(args) {
  const { stdout, stderr } = await runFile(MAGPIE_CLI, args, {
    env: { ...process.env, HOME: process.env.HOME || "/data/home" },
    timeout: 30000,
    maxBuffer: 1024 * 1024,
  });
  return { stdout: String(stdout || ""), stderr: String(stderr || "") };
}

function magpieModelName(id) {
  return `group/${id.replace(/_/g, "-")}`;
}

function parseMagpieGroups(text) {
  const groups = [];
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    if (/^(no routing groups|usage:|magpie |magnet)/i.test(line)) continue;
    const parts = line.split(/\s+/);
    const id = parts[0].replace(/^\*+/, "");
    if (!/^[A-Za-z0-9_.-]+$/.test(id) || !parts.some((part) => part.startsWith("group/"))) continue;
    groups.push({ id, name: id, models: "", routing: "", provider: `openai.magpie_${id}` });
  }
  const seen = new Set();
  return groups.filter((group) => !seen.has(group.id) && seen.add(group.id));
}

function validAlias(value) {
  return /^[a-z0-9][a-z0-9_]{0,63}$/.test(value);
}

function validFamily(value) {
  return ["openai", "anthropic", "ollama"].includes(value);
}

// 删除供应商前先把所有 agent.model_provider 硬引用改到已存在的默认模型。
// 内核的 map-key DELETE 对 model_provider 硬引用是 RefuseOnHard，没有 force 参数，
// 所以必须在网关层先清引用，删除失败再把原值写回。
async function collectProviderHardRefs(headers, family, alias) {
  const target = `${family}.${alias}`;
  const agentPathRe = /^agents\.([^.]+)\.model_provider$/;
  const refs = [];
  const planPath = `/api/config/delete-plan?path=${encodeURIComponent(`providers.models.${family}`)}&key=${encodeURIComponent(alias)}`;
  const plan = await postUpstream(planPath, headers, "", "GET").catch(() => null);
  if (plan && plan.status >= 200 && plan.status < 300 && Array.isArray(plan.data && plan.data.blockers)) {
    for (const blocker of plan.data.blockers) {
      const m = blocker && String(blocker.path || "").match(agentPathRe);
      if (m && !refs.some((ref) => ref.path === blocker.path)) {
        refs.push({ path: blocker.path, agent: m[1], oldValue: String(blocker.raw_value || target) });
      }
    }
  }
  if (!refs.length) {
    const list = await postUpstream("/api/config/list?prefix=agents", headers, "", "GET").catch(() => null);
    const entries = configEntries(list);
    for (const entry of entries) {
      const m = entry && entry.populated && String(entry.path || "").match(agentPathRe);
      if (m && String(entry.value ?? "") === target) {
        refs.push({ path: entry.path, agent: m[1], oldValue: target });
      }
    }
  }
  return refs;
}

function pickReplacementProvider(entries, requested, target) {
  const modelRefRe = /^providers\.models\.([^.]+)\.([^.]+)\.model$/;
  const uriRefRe = /^providers\.models\.([^.]+)\.([^.]+)\.uri$/;
  const populated = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.populated) continue;
    populated.set(entry.path, String(entry.value ?? ""));
  }
  const exists = (ref) => {
    if (typeof ref !== "string" || !/^[a-z]+\.[A-Za-z0-9_]+$/.test(ref) || ref === target) return false;
    const [family, alias] = ref.split(".");
    const model = populated.get(`providers.models.${family}.${alias}.model`);
    const uri = populated.get(`providers.models.${family}.${alias}.uri`);
    if (!model || !uri) return false;
    if (alias === "default") return family === "openai" || family === "anthropic" || family === "ollama";
    return true;
  };
  if (exists(requested)) return requested;
  if (exists("openai.default")) return "openai.default";
  for (const path of populated.keys()) {
    const m = path.match(modelRefRe);
    if (!m || m[2] !== "default") continue;
    const ref = `${m[1]}.${m[2]}`;
    if (exists(ref)) return ref;
  }
  return "";
}

const CHAT_SETTING_PATHS = [
  /^agents\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/,
  /^runtime_profiles\.[A-Za-z0-9_]+\.thinking\.default_level$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.level$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.auto_approve$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.always_ask$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.allowed_commands$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.allowed_tools$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.excluded_tools$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.block_high_risk_commands$/,
  /^risk_profiles\.[A-Za-z0-9_]+\.delegation_policy(\.mode)?$/,
];

// 概览页要显示「当前 agent 实际配置的模型」。内核 /api/status 的 model 字段只是
// 最近一次调用/兜底值，没接上模型时会显示 gpt-4o-mini 这类误导信息。这里按
// agents.<agent>.model_provider 正推，外加端点可达性，得出可信的显示值。
const DEFAULT_AGENT = process.env.ZEROCLAW_DEFAULT_AGENT || "complex_agent";

// 内核 /api/status 的 agent_alias 常为 null，model_provider 是 "openai.agent_simple_agent"
// 这种全局默认引用，不是 agent 名。只有像 complex_agent/simple_agent 这种不带点的才肯用。
function pickDashboardAgent(status) {
  const alias = String((status && status.agent_alias) || "").trim();
  if (alias) return alias;
  return DEFAULT_AGENT;
}

function providerEndpoint(entries, value) {
  const out = { label: value, name: "", model: "", uri: "", wireApi: "" };
  const m = String(value || "").match(/^([a-z]+)\.([A-Za-z0-9_-]+)$/);
  if (!m) return out;
  const prefix = `providers.models.${m[1]}.${m[2]}.`;
  for (const e of entries) {
    if (!e || !e.populated) continue;
    if (e.path === `${prefix}name`) out.name = String(e.value || "");
    if (e.path === `${prefix}model`) out.model = String(e.value || "");
    if (e.path === `${prefix}uri`) out.uri = String(e.value || "");
    if (e.path === `${prefix}wire_api`) out.wireApi = String(e.value || "");
  }
  return out;
}

// 把用户填的地址归一成「基址」：只去掉叶子端点段（chat/completions、responses、
// models），保留 /v1 这类版本段。用户常把「模型列表地址」当成「接口地址」填。
function normalizeBase(uri) {
  let s = String(uri || "").trim().replace(/\/+$/, "");
  s = s.replace(/\/(chat\/completions|responses|models)$/i, "");
  return s.replace(/\/+$/, "");
}

// 基址是否已带版本段（/v1、/v2beta 之类）。带就不再加 /v1，避免 /v1/v1/models。
function hasVersionPath(base) {
  try { return /\/v\d+[a-z0-9]*$/i.test(new URL(base).pathname); } catch { return false; }
}

function modelsUrl(base) {
  return hasVersionPath(base) ? `${base}/models` : `${base}/v1/models`;
}

// 上游要求流式请求的识别（如 OpenMinds 返回 400 stream_required，提示 set "stream": true）。
function isStreamRequired(text) {
  return /stream[_ ]?required|只支持流式|set\s+"?stream"?\s*:\s*true|requires?\s+(a\s+)?stream(ing)?\s+request/i.test(String(text || ""));
}

// ---- 流式代理（只收流式的上游用） ----
// 内核的 responses 协议路径不合并 provider_extra，真实 turn 发出的请求恒为
// stream=false，于是被上游以 stream_required 拒绝。provider_extra 那条路走不通，
// 只能用本机代理：代理注入 stream=true，并把 SSE 事件流聚合成完整 response JSON。
//
// 客户不该为这个敲 systemctl。网关探测出 stream_required 后自动：
//   1) 启用 xiaoman-stream-proxy.service（默认 disabled，只在真需要时才起）
//   2) 把该 provider 的 uri 改指向 http://127.0.0.1:<port>/v1，
//      真实上游地址写在代理的 PROXY_UPSTREAM 环境变量里
const STREAM_PROXY_LOCAL = `http://127.0.0.1:${STREAM_PROXY_PORT}`;

function streamProxyAvailable() {
  try { return fs.existsSync(STREAM_PROXY_SCRIPT); } catch { return false; }
}

// 启用代理服务并把上游指向真实地址。返回 {ok, detail}。
async function enableStreamProxy(upstreamBase) {
  if (!streamProxyAvailable()) {
    return { ok: false, detail: "本机没有 stream_proxy.py，无法启用流式适配" };
  }
  const env = { PROXY_UPSTREAM: upstreamBase, PROXY_PORT: String(STREAM_PROXY_PORT) };
  try {
    // 改单元的 PROXY_UPSTREAM 要写 drop-in，否则多个模型指向不同上游时会打架。
    // drop-in 文件必须有 [Service] 段头：没有段头 systemd 会把每一行当成
    // "Assignment outside of section" 忽略掉，Environment 静默不生效。
    const dropInDir = "/etc/systemd/system/xiaoman-stream-proxy.service.d";
    await fs.promises.mkdir(dropInDir, { recursive: true });
    const lines = Object.entries(env).map(([k, v]) => `Environment=${k}=${v}`);
    await fs.promises.writeFile(path.join(dropInDir, "upstream.conf"), `[Service]\n${lines.join("\n")}\n`, "utf8");
    await runFile("systemctl", ["daemon-reload"], { timeout: 15000 });
    // 环境变量变了必须 restart，enable --now 对已在跑的进程不会重载。
    await runFile("systemctl", ["enable", "--now", STREAM_PROXY_UNIT], { timeout: 30000 });
    await runFile("systemctl", ["restart", STREAM_PROXY_UNIT], { timeout: 30000 });
  } catch (error) {
    // 没有 systemd（容器/沙盒）时退回直接起进程
    try {
      spawn("python3", [STREAM_PROXY_SCRIPT], {
        env: { ...process.env, ...env },
        detached: true, stdio: "ignore",
      }).unref();
    } catch (spawnError) {
      return { ok: false, detail: `启动流式代理失败：${String(error && error.message || error)}` };
    }
  }
  // 等代理端口起来
  for (let i = 0; i < 20; i += 1) {
    const up = await new Promise((resolve) => {
      const req = http.request({ hostname: "127.0.0.1", port: STREAM_PROXY_PORT, path: "/", method: "GET", timeout: 1500 }, (r) => {
        r.resume(); resolve(true);
      });
      req.on("error", () => resolve(false));
      req.on("timeout", () => { req.destroy(); resolve(false); });
      req.end();
    });
    if (up) return { ok: true, detail: "已自动启用流式适配" };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, detail: "流式代理启动了但端口没起来" };
}

// 开机/定时流式适配自愈。控制台保存模型那一刻的自动适配只覆盖「保存」动作——
// 从旧版本升上来的机器、或绕过控制台改的配置，uri 仍直连只收流式的上游，
// 真实 turn 一样被拒（QQ 报「所选模型提供商拒绝了请求」）。这里定期扫全部
// openai 类供应商：wire_api=responses、uri 不在本机、探测出 streamRequired
// 的，自动启用代理并改写 uri；已接代理的反向核对 PROXY_UPSTREAM 没跟丢。
async function healStreamProxyOnBoot() {
  const token = loadKernelToken();
  if (!token) return;
  const headers = { authorization: `Bearer ${token}` };
  let list;
  try {
    list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET");
  } catch { return; }
  const entries = configEntries(list);
  const refs = new Set();
  for (const e of entries) {
    const m = e && e.populated && String(e.path || "").match(/^providers\.models\.([^.]+)\.([^.]+)\.(uri|wire_api|model)$/);
    if (m) refs.add(`${m[1]}.${m[2]}`);
  }
  for (const ref of refs) {
    try {
      const info = providerEndpoint(entries, ref);
      if (!info.uri || info.wireApi !== "responses") continue;
      if (/^http:\/\/(127\.0\.0\.1|localhost)/i.test(info.uri)) continue;
      if (!/^https?:\/\//i.test(info.uri)) continue;
      const key = getModelKey(ref);
      if (!key) continue;
      const probe = await probeEndpoint(info.uri, { apiKey: key, model: info.model, wireApi: "responses" }).catch(() => null);
      if (!probe || !probe.streamRequired) continue;
      const enabled = await enableStreamProxy(info.uri).catch((e) => ({ ok: false, detail: String(e && e.message || e) }));
      if (!enabled.ok) {
        console.warn(`[xiaoman] 流式自愈 ${ref}：${enabled.detail || "启用代理失败"}`);
        continue;
      }
      const put = await postUpstream("/api/config/prop", headers, JSON.stringify({
        path: `providers.models.${ref}.uri`, value: `${STREAM_PROXY_LOCAL}/v1`,
      }), "PUT");
      if (put.status >= 200 && put.status < 300) {
        await sanitizeConfigForReload(headers);
        await applyConfigOrRecover(headers);
        console.log(`[xiaoman] 流式自愈：${ref} 已自动接入本机流式代理，真实上游 ${info.uri}`);
      } else {
        console.warn(`[xiaoman] 流式自愈 ${ref}：写 uri 失败 HTTP ${put.status}`);
      }
    } catch (error) {
      console.warn(`[xiaoman] 流式自愈 ${ref} 出错：${String(error && error.message || error)}`);
    }
  }
}

// 前缀端点是否可用。判定标准是「按当前配置真能调通」，不是「端口开着」：
//   1) GET /models 只用来判地址是否可达、没配 Key 时给 needkey；
//   2) 真正决定绿/红点的是按 wire_api 发的一次最小调用（带配置里的模型名）；
//   3) 配了 Key 仍 401/403 → offline（Key 无效），没配 → needkey。
// 之所以不以 /models 的 401 直接判 Key 无效：OpenMinds 这类站点 /models 永远 401，
// 但 /responses 带对 Key 就能用。
// 非 http（如 magpie:// 协议）不做网络探测。
async function probeEndpoint(uri, opts = {}) {
  const url = String(uri || "");
  if (!url) return { status: "unknown", ok: false };
  if (!/^https?:\/\//i.test(url)) return { status: "unknown", ok: false };
  // 回环地址不走 fetch：进程可能被 HTTPS_PROXY 带出去，探活结果会失真。改直连。
  if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(url)) return probeLocalEndpoint(url, opts);
  const base = normalizeBase(url);
  const prefix = hasVersionPath(base) ? base : `${base}/v1`;
  const realKey = Boolean(opts.apiKey);
  const authKey = opts.apiKey || process.env.ZEROCLAW_PROBE_KEY || "local";
  const wireApi = String(opts.wireApi || "").toLowerCase();
  const configuredModel = String(opts.model || "").trim();
  const authFail = (code) => realKey
    ? { status: "offline", ok: false, detail: `API Key 无效或无权限（HTTP ${code}），检查密钥是否正确` }
    : { status: "needkey", ok: false, detail: "地址可连接，但未设置 API Key" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    // 第一步：地址层探测。只认「网络不通」和「没配 Key 的 401/403」两个结论。
    const modelsUrl = `${base.includes("/v") ? base : base}/models`;
    const mr = await fetch(hasVersionPath(base) ? `${base}/models` : `${base}/v1/models`, {
      signal: controller.signal, headers: { authorization: "Bearer " + authKey },
    }).catch(() => null);
    let listedName = "";
    if (!mr) return { status: "offline", ok: false, detail: "域名或网络不可达（该主机可能访问不了此地址）" };
    const modelsUnauthorized = mr.status === 401 || mr.status === 403;
    if (modelsUnauthorized && !realKey) return authFail(mr.status);
    if (mr.status >= 200 && mr.status < 300) {
      try {
        const j = JSON.parse(await mr.text());
        listedName = String((j.data && j.data[0] && (j.data[0].id || j.data[0].name))
          || (j.models && j.models[0] && (j.models[0].name || j.models[0].model)) || "");
      } catch {}
    }
    // 第二步：按配置协议发真实调用。streamRequired=1 时请求体带 stream:true
    // 重试——某些站点（OpenMinds）只接受流式请求，非流式一律 400。
    let streamRequired = 0;
    const name = configuredModel || listedName || "probe";
    const call = async (kind) => {
      const isResp = kind === "responses";
      const attempt = async (streamFlag) => {
        const res = await fetch(`${prefix}${isResp ? "/responses" : "/chat/completions"}`, {
          method: "POST", signal: controller.signal,
          headers: { "content-type": "application/json", authorization: "Bearer " + authKey },
          body: JSON.stringify(isResp
            ? { model: name, input: "hi", max_output_tokens: 1, store: false, ...(streamFlag ? { stream: true } : {}) }
            : { model: name, messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: Boolean(streamFlag) }),
        }).catch(() => null);
        if (!res) return null;
        return { code: res.status, text: (await res.text().catch(() => "")).slice(0, 2000) };
      };
      const r = await attempt(streamRequired);
      if (r && !streamRequired && r.code >= 400 && r.code < 500 && isStreamRequired(r.text)) {
        streamRequired = 1;
        return attempt(1);
      }
      return r;
    };
    const verdict = (r, kind) => {
      if (!r) return { status: "offline", ok: false, detail: "调用接口时网络中断" };
      if (r.code >= 200 && r.code < 300) return { status: "online", ok: true, reachableName: name, detail: "" };
      // 401/403 先判：没配 Key 一律 needkey；配了 Key 还要看 /models 是不是这种站点的
      // 常态 401（如 OpenMinds /models 恒 401），此时若另一个端点能成功就不会走到这里。
      if (r.code === 401 || r.code === 403) return authFail(r.code);
      if (/unsupported_endpoint|only supports|responses api|use \/v1\/responses/i.test(r.text)) {
        return { status: "wrongwire", ok: false };
      }
      if (/unknown[_ ]?model|model .{0,40}not found|invalid model|model does not exist/i.test(r.text)) {
        return configuredModel
          ? { status: "offline", ok: false, detail: `模型名 ${configuredModel} 不被接受，检查模型名是否填对` }
          : { status: "online", ok: true, reachableName: listedName, detail: "" };
      }
      if (r.code === 400 || r.code === 422) return { status: "online", ok: true, reachableName: listedName, detail: "" };
      if (r.code === 404) return { status: "notfound", ok: false };
      return { status: "offline", ok: false, detail: `HTTP ${r.code}${r.text ? " " + r.text.slice(0, 160) : ""}` };
    };
    // 端点不存在（404）或协议不对（站点只有 Responses）都换另一协议再试一次：
    // 能试通则说明配置协议错了，红点要给「协议不匹配」提示而不是单纯离线。
    const firstKind = wireApi === "responses" ? "responses" : "chat";
    const first = verdict(await call(firstKind), firstKind);
    // 探测发现上游只收流式请求：返回标记，调用方负责把 provider_extra 写进内核配置。
    if (streamRequired && first.ok) return { ...first, streamRequired: true, detail: "该站点只接受流式请求，已自动启用流式适配" };
    if (first.status === "notfound" || first.status === "wrongwire") {
      const other = firstKind === "chat" ? "responses" : "chat";
      const alt = verdict(await call(other), other);
      if (alt.status === "online") return { ...alt, detail: "接口可连接（按 Responses 协议调用成功）" };
      if (alt.status === "notfound" || alt.status === "wrongwire") {
        if (first.status === "wrongwire" || alt.status === "wrongwire") {
          return { status: "offline", ok: false, detail: "该站点只支持 Responses 协议，请在编辑里重新保存模型以自动切换" };
        }
        return { status: "offline", ok: false, detail: `地址返回 404，检查是否多填了 /models 之类的路径（当前探测 ${prefix}）` };
      }
      return alt;
    }
    return first;
  } catch (error) {
    const msg = String(error && error.message || "");
    const hint = /abort|timeout/i.test(msg) ? "连接超时"
      : /fetch failed|ENOTFOUND|EAI_AGAIN/i.test(msg) ? "域名或网络不可达（该主机可能访问不了此地址）" : (msg || "网络不可达");
    return { status: "offline", ok: false, detail: hint };
  } finally {
    clearTimeout(timer);
  }
}

// 判断上游说 Chat Completions 还是 Responses 协议。返回 "chat_completions" |
// "responses" | ""。只在保存自定义模型时调用，用于把内核的 wire_api 配对。
async function detectWireApi(baseUri, apiKey) {
  const base = normalizeBase(baseUri);
  const prefix = hasVersionPath(base) ? base : `${base}/v1`;
  const auth = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const post = async (path, payload) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const res = await fetch(`${prefix}${path}`, {
        method: "POST", signal: controller.signal,
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify(payload),
      });
      return { status: res.status, text: (await res.text()).slice(0, 2000) };
    } catch (error) {
      return { status: 0, text: String(error && error.message || error) };
    } finally { clearTimeout(timer); }
  };
  const chat = await post("/chat/completions", {
    model: "wire-api-probe", messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: false,
  });
  // 只接受流式请求的站点：非流式探测报 400 stream_required，先记下来，
  // 后面按流式重试再定协议。
  const chatNeedsStream = chat.status >= 400 && chat.status < 500 && isStreamRequired(chat.text);
  const chatFinal = chatNeedsStream
    ? await post("/chat/completions", {
      model: "wire-api-probe", messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: true,
    })
    : chat;
  // 明确拒绝 chat completions 的站点（如只开 Responses 的第三方），按错误文案识别。
  if (/unsupported_endpoint|only supports|responses api|use \/v1\/responses/i.test(chatFinal.text)) return "responses";
  if (chatFinal.status >= 200 && chatFinal.status < 300) return "chat_completions";
  // 401/403：端点存在但 Key 不对，无法判断协议，保守按 chat 处理（多数站点兼容）。
  if (chatFinal.status === 401 || chatFinal.status === 403) return "chat_completions";
  // 404：路径不存在，看看 Responses 端点是否在。
  if (chatFinal.status === 404) {
    const resp = await post("/responses", {
      model: "wire-api-probe", input: [{ role: "user", content: "hi" }], max_output_tokens: 1, store: false,
    });
    if (resp.status !== 404) return "responses";
  }
  return "";
}

function describeNetError(error) {
  const code = String((error && error.code) || "");
  if (code === "ECONNREFUSED") return "端口没有服务在监听";
  if (code === "ENOTFOUND") return "主机名解析失败";
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "网络不可达";
  if (code === "ECONNRESET") return "连接被重置";
  return code || String((error && error.message) || "网络不可达");
}

// 本机回环端点直连探测：走 node:http，避开代理环境变量。判定口径与 probeEndpoint 一致。
async function probeLocalEndpoint(chatUrl, opts = {}) {
  const base = String(chatUrl).replace(/\/v1\/chat\/completions\/?$/i, "").replace(/\/chat\/completions\/?$/i, "").replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
  const realKey = Boolean(opts.apiKey);
  const auth = "Bearer " + (opts.apiKey || process.env.ZEROCLAW_PROBE_KEY || "local");
  const wireApi = String(opts.wireApi || "").toLowerCase();
  const configuredModel = String(opts.model || "").trim();
  const authFail = (code) => realKey
    ? { status: "offline", ok: false, detail: `API Key 无效或无权限（HTTP ${code}），检查密钥是否正确` }
    : { status: "needkey", ok: false, detail: "地址可连接，但未设置 API Key" };
  // 返回 { code, text, reachableName }。code=0 表示网络错误，detail 存错误说明。
  const request = (target, payload) => new Promise((resolve) => {
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    let targetUrl;
    try { targetUrl = new URL(target); } catch { return finish({ code: 0, detail: "地址格式无效" }); }
    const lib = targetUrl.protocol === "https:" ? https : http;
    const req = lib.request({
      host: targetUrl.hostname, port: targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80),
      path: targetUrl.pathname + targetUrl.search, method: payload ? "POST" : "GET",
      headers: { authorization: auth, "content-type": "application/json" }, timeout: 4000,
    }, (upstream) => {
      const chunks = [];
      let size = 0;
      upstream.on("data", (chunk) => { if (size < 1 << 20) { chunks.push(chunk); size += chunk.length; } });
      upstream.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8").slice(0, 1048576);
        let name = "";
        try {
          const json = JSON.parse(text);
          name = String((json.data && json.data[0] && (json.data[0].id || json.data[0].name))
            || (json.models && json.models[0] && (json.models[0].name || json.models[0].model)) || "");
        } catch {}
        finish({ code: upstream.statusCode, text, reachableName: name });
      });
      upstream.on("error", (e) => finish({ code: 0, detail: describeNetError(e) }));
    });
    req.on("timeout", () => { req.destroy(); finish({ code: 0, detail: "连接超时" }); });
    req.on("error", (e) => finish({ code: 0, detail: describeNetError(e) }));
    if (payload) req.write(payload);
    req.end();
  });
  // /models 只判地址可达与「没配 Key」；Key 有效性以真实调用为准（站点可能 /models 恒 401）。
  const listed = await request(`${base}/v1/models`);
  if (!listed.code) return { status: "offline", ok: false, detail: listed.detail || "网络不可达" };
  if ((listed.code === 401 || listed.code === 403) && !realKey) return authFail(listed.code);
  const listedName = listed.reachableName || "";
  const name = configuredModel || listedName || "probe";
  let streamRequired = 0;
  const call = async (kind) => {
    const isResp = kind === "responses";
    const attempt = (streamFlag) => request(`${base}/v1${isResp ? "/responses" : "/chat/completions"}`, JSON.stringify(isResp
      ? { model: name, input: "hi", max_output_tokens: 1, store: false, ...(streamFlag ? { stream: true } : {}) }
      : { model: name, messages: [{ role: "user", content: "hi" }], max_tokens: 1, stream: Boolean(streamFlag) }));
    const r = await attempt(streamRequired);
    if (r && r.code && !streamRequired && r.code >= 400 && r.code < 500 && isStreamRequired(r.text)) {
      streamRequired = 1;
      return attempt(1);
    }
    return r;
  };
  const verdict = (r) => {
    if (!r.code) return { status: "offline", ok: false, detail: r.detail || "网络不可达" };
    if (r.code >= 200 && r.code < 300) return { status: "online", ok: true, reachableName: name, detail: "" };
    if (r.code === 401 || r.code === 403) return authFail(r.code);
    if (/unsupported_endpoint|only supports|responses api|use \/v1\/responses/i.test(r.text || "")) {
      return { status: "wrongwire", ok: false };
    }
    if (/unknown[_ ]?model|model .{0,40}not found|invalid model|model does not exist/i.test(r.text || "")) {
      return configuredModel
        ? { status: "offline", ok: false, detail: `模型名 ${configuredModel} 不被接受，检查模型名是否填对` }
        : { status: "online", ok: true, reachableName: listedName, detail: "" };
    }
    if (r.code === 400 || r.code === 422) return { status: "online", ok: true, reachableName: listedName, detail: "" };
    if (r.code === 404) return { status: "notfound", ok: false };
    return { status: "offline", ok: false, detail: `HTTP ${r.code}${r.text ? " " + r.text.slice(0, 160) : ""}` };
  };
  const firstKind = wireApi === "responses" ? "responses" : "chat";
  const first = verdict(await call(firstKind));
  if (streamRequired && first.ok) return { ...first, streamRequired: true, detail: "该站点只接受流式请求，已自动启用流式适配" };
  if (first.status === "notfound" || first.status === "wrongwire") {
    const alt = verdict(await call(firstKind === "chat" ? "responses" : "chat"));
    if (alt.status === "online") return { ...alt, detail: "接口可连接（按 Responses 协议调用成功）" };
    if (alt.status === "notfound" || alt.status === "wrongwire") {
      if (first.status === "wrongwire" || alt.status === "wrongwire") {
        return { status: "offline", ok: false, detail: "该站点只支持 Responses 协议，请在编辑里重新保存模型以自动切换" };
      }
      return { status: "offline", ok: false, detail: "地址返回 404，检查是否多填了 /models 之类的路径" };
    }
    return alt;
  }
  return first;
}

async function handleDashboardModel(req, res, agentParam) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    let agent = String(agentParam || "");
    if (!agent) {
      const st = await postUpstream("/api/status", headers, "", "GET").catch(() => ({ data: {} }));
      agent = pickDashboardAgent(st.data);
    }
    const [list, prop] = await Promise.all([
      postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET"),
      postUpstream(`/api/config/prop?path=${encodeURIComponent(`agents.${agent}.model_provider`)}`, headers, "", "GET").catch(() => ({ data: {} })),
    ]);
    const entries = configEntries(list);
    const providerValue = String((prop.data && (prop.data.value ?? prop.data.data)) || "").trim();
    if (!providerValue) return sendJson(res, 200, { agent, value: "", label: "", uri: "", status: "unconfigured", show: false });
    const info = providerEndpoint(entries, providerValue);
    const probe = await probeEndpoint(info.uri, { apiKey: getModelKey(providerValue), model: info.model, wireApi: info.wireApi });
    // 展示名：(模型名) 或 (服务商/别名)
    const label = info.model || info.name || providerValue;
    const show = info.uri ? probe.status !== "offline" : true;
    return sendJson(res, 200, {
      agent,
      value: providerValue,
      label,
      model: info.model,
      uri: info.uri,
      status: info.uri ? probe.status : "unconfigured",
      show,
    });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "读取模型状态失败" });
  }
}

// 单条设置写入：校验白名单 → 归一化 value → PUT /api/config/prop。
// 供 handleChatSetting（单条）与 handleChatSettings（批量）共用；批量版写完才统一
// reload，避免切一个档位连写 6 个字段触发 6 次内核热载。
async function writeChatSettingEntry(headers, path, rawValue) {
  // Vec<String> 字段（auto_approve/allowed_commands/…）内核只收真 JSON 数组。
  // 前端发的是 JSON 数组文本串，直接 String() 会变成 "a,b,c" 被 value_type_mismatch 拒掉。
  let value = rawValue;
  if (typeof value === "string") {
    const t = value.trim();
    if (t.startsWith("[") || t.startsWith("{")) {
      try { value = JSON.parse(t); } catch { /* 保留原字符串 */ }
    } else if (t === "true" || t === "false") {
      value = t === "true";
    }
  } else if (value === undefined || value === null) {
    value = "";
  }
  if (!CHAT_SETTING_PATHS.some((re) => re.test(path))) return { status: 400, data: { error: "不支持的设置项" } };
  const put = await postUpstream("/api/config/prop", headers, JSON.stringify({ path, value }), "PUT");
  if (put.status < 200 || put.status >= 300) return { status: put.status, data: put.data || { error: "写入失败" } };
  return { status: 200, data: { ok: true } };
}

async function handleChatSetting(req, res) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "只支持 POST" });
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    const body = await readJson(req);
    const result = await writeChatSettingEntry(headers, String(body.path || ""), body.value);
    if (result.status < 200 || result.status >= 300) return sendJson(res, result.status, result.data);
    await sanitizeConfigForReload(headers);
    const applied = await applyConfigOrRecover(headers);
    return sendJson(res, 200, { ok: true, applied: applied.via, detail: applied.reload_error || "" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "设置失败" });
  }
}

// 批量设置：body { settings: [{path, value}, ...] }。全部写完统一 reload 一次。
// 任何一条失败即中止并报错（前面已写的字段保留——切档字段都幂等，重试无副作用）。
async function handleChatSettings(req, res) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "只支持 POST" });
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    const body = await readJson(req);
    const settings = Array.isArray(body.settings) ? body.settings : [];
    if (!settings.length) return sendJson(res, 400, { error: "settings 不能为空" });
    for (const item of settings) {
      const result = await writeChatSettingEntry(headers, String((item && item.path) || ""), item && item.value);
      if (result.status < 200 || result.status >= 300) {
        return sendJson(res, result.status, { error: (result.data && result.data.error) || "写入失败", path: item && item.path });
      }
    }
    await sanitizeConfigForReload(headers);
    const applied = await applyConfigOrRecover(headers);
    return sendJson(res, 200, { ok: true, applied: applied.via, detail: applied.reload_error || "", count: settings.length });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "批量设置失败" });
  }
}

// QQ 用户白名单：控制台直接增减 peer_groups.qq_default.external_peers，
// 不用回插件页重填 AppSecret 再去后台改配置。
const QQ_PEERS_PATH = "peer_groups.qq_default.external_peers";

// 网页端消息投递到 QQ。
//
// 为什么需要这个：网页聊天走内核的 /ws/chat，入口把 agent 的通道身份固定成
// "wss"（上游 WS_CHANNEL_KEY），而这个身份的 supports_outbound_send() 是 false
// ——内核认为 WS 这条链路没有可投递的出口，回复只留在网页里。QQ 消息反过来
// 自带 peer 上下文（user_openid / group_openid），所以 QQ → 网页通、网页 → QQ 不通。
// 白名单写得再对也改变不了这一点。
//
// 这里走内核 CLI 的 `channel send`：它是内核自己的主动投递路径，能过 QQ
// 开放平台的机器人主动消息配额。收件人格式上游有明确定义——
// 私聊 user:<user_openid>、群 group:<group_openid>（不是 member_openid）。
async function handleChatDeliver(req, res) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "只支持 POST" });
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    const body = await readJson(req);
    const text = String(body && body.text || "").trim();
    if (!text) return sendJson(res, 400, { error: "要投递的内容是空的" });
    const bin = resolveZcBin();
    if (!bin) return sendJson(res, 503, { error: "找不到内核程序，无法投递" });
    const zcHome = process.env.XIAOMAN_ZC_HOME || path.join(XIAOMAN_DATA_ROOT, ".zeroclaw");

    // 收件人：前端指定优先，否则取白名单第一个。
    // 白名单里可能混着 member_openid（群成员），那种地址当私聊收件人是发不出去的，
    // 所以带前缀的条目一律按原样用，裸值一律当 user: 处理。
    let recipient = String(body && body.recipient || "").trim();
    if (!recipient) {
      const peers = await readConfigList(QQ_PEERS_PATH, headers);
      const pick = peers.map((p) => String(p || "").trim()).find(Boolean);
      if (!pick) {
        return sendJson(res, 400, {
          error: "QQ 白名单是空的，先在插件页填一个 openid",
          hint: "白名单在「插件 → QQ 渠道设置」里填，或用控制台 QQ 白名单那栏加",
        });
      }
      recipient = pick.startsWith("group:") || pick.startsWith("user:") ? pick : `user:${pick}`;
    } else if (!recipient.startsWith("group:") && !recipient.startsWith("user:")) {
      recipient = `user:${recipient}`;
    }

    const channelId = String(body && body.channel || "qq").trim() || "qq";
    // 用 `--` 结束选项解析，正文放在 `--` 之后。
    // 不加 `--` 的话，正文以 `-` 开头（模型的列表回复很常见）会被 clap
    // 当成未知选项直接报错，整条消息发不出去。
    const result = await runFile(bin, [
      "--config-dir", zcHome,
      "channel", "send",
      "--channel-id", channelId,
      "--recipient", recipient,
      "--", text,
    ], {
      timeout: 60000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: process.env.HOME || XIAOMAN_DATA_ROOT },
    }).catch((error) => {
      const detail = String(error.stderr || error.message || error).trim().slice(0, 300);
      throw new Error(`投递失败：${detail}`);
    });
    return sendJson(res, 200, {
      ok: true,
      recipient,
      channel: channelId,
      output: String(result.stdout || "").trim().slice(0, 200),
    });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "投递失败" });
  }
}

async function handleChatPeers(req, res) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  const headers = { authorization: `Bearer ${session.token}` };
  try {
    if (req.method === "GET") {
      const list = await readConfigList(QQ_PEERS_PATH, headers);
      return sendJson(res, 200, { ok: true, peers: list });
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      const asList = (v) => Array.isArray(v) ? v.map(String).filter(Boolean)
        : String(v || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const add = asList(body && body.add);
      const remove = asList(body && body.remove);
      if (!add.length && !remove.length) return sendJson(res, 400, { error: "没有要增删的 openid" });
      const list = await readConfigList(QQ_PEERS_PATH, headers);
      const next = list.filter((v) => !remove.includes(v));
      for (const item of add) if (item && !next.includes(item)) next.push(item);
      await writeConfigList(QQ_PEERS_PATH, next, headers);
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, peers: next, applied: applied.via });
    }
    return sendJson(res, 405, { error: "只支持 GET / POST" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "白名单操作失败" });
  }
}

// provider 是否带 model 名。内核解析 model_provider 时必须有 model，
// 缺了会在初始化 agent 时直接失败。
async function providerHasModel(ref, headers) {
  const match = String(ref || "").match(/^([a-z]+)\.([A-Za-z0-9_-]+)$/);
  if (!match) return false;
  const [, family, alias] = match;
  try {
    const list = await postUpstream(`/api/config/prop?path=${encodeURIComponent(`providers.models.${family}.${alias}.model`)}`, headers, "", "GET");
    if (list.status < 200 || list.status >= 300) return false;
    return Boolean(String(list.data?.value ?? list.data?.data ?? "").trim());
  } catch { return false; }
}

// 当前对话模型是否真的可用：引用要存在，且要么带 api_key 要么是本地地址
// （127.0.0.1/localhost/内网 IP 不需要 Key）。用来判断要不要自动切走。
// model 字段必须有值：内核拿不到 model 会直接拒绝初始化 agent
// （"model_provider entry with no 'model' set"），只填了地址的占位供应商不算可用。
async function providerHasConfig(ref, headers) {
  const match = String(ref || "").match(/^([a-z]+)\.([A-Za-z0-9_-]+)$/);
  if (!match) return false;
  const [, family, alias] = match;
  try {
    const list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET");
    const prefix = `providers.models.${family}.${alias}.`;
    let hasUri = false;
    let hasKey = false;
    let hasModel = false;
    for (const entry of configEntries(list)) {
      if (!entry || !entry.populated) continue;
      if (entry.path === `${prefix}uri`) hasUri = Boolean(String(entry.value || ""));
      if (entry.path === `${prefix}api_key`) hasKey = true;
      if (entry.path === `${prefix}model`) hasModel = Boolean(String(entry.value || "").trim());
    }
    if (!hasUri) return false;
    if (!hasModel) return false;
    if (hasKey) return true;
    const key = getModelKey(ref);
    if (key) return true;
    return /^(https?:\/\/)(127\.0\.0\.1|localhost|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(String(list.data?.entries?.find((e) => e.path === `${prefix}uri`)?.value || ""));
  } catch { return false; }
}

async function handleModelsApi(req, res, action) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  const headers = { authorization: `Bearer ${session.token}` };
  const url = new URL(req.url, "http://localhost");
  try {
    if (action === "status" && req.method === "GET") {
      maybeRunConfigGuard(headers);
    }
    if (action === "status" && req.method === "GET") {
      const agentName = String(url.searchParams.get("agent") || "simple_agent");
      const propPath = (path) => `/api/config/prop?path=${encodeURIComponent(path)}`;
      const [list, currentResult, runtimeResult, riskResult, agentResult, runtimeList, riskList] = await Promise.all([
        postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET"),
        postUpstream(propPath(`agents.${agentName}.model_provider`), headers, "", "GET").catch((e) => ({ status: 500, data: { error: e.message } })),
        postUpstream(propPath(`agents.${agentName}.runtime_profile`), headers, "", "GET").catch(() => ({ data: {} })),
        postUpstream(propPath(`agents.${agentName}.risk_profile`), headers, "", "GET").catch(() => ({ data: {} })),
        postUpstream("/api/config/list?prefix=agents", headers, "", "GET").catch(() => ({ data: {} })),
        postUpstream("/api/config/list?prefix=runtime_profiles", headers, "", "GET").catch(() => ({ data: {} })),
        postUpstream("/api/config/list?prefix=risk_profiles", headers, "", "GET").catch(() => ({ data: {} })),
      ]);
      if (list.status < 200 || list.status >= 300) return sendJson(res, list.status, list.data || { error: "读取配置失败" });
      const pickProp = (data) => {
        const value = data?.value ?? data?.data;
        return value === undefined || value === null ? "" : String(value);
      };
      const pickList = (data, path) => {
        const entry = (data?.entries || []).find((item) => item.path === path);
        return entry && entry.populated ? String(entry.value || "") : "";
      };
      const runtimeProfile = pickProp(runtimeResult.data) || "default";
      const riskProfile = pickProp(riskResult.data) || "default";
      const currentRef = pickProp(currentResult.data);
      let currentModel = "";
      if (currentRef && currentRef.includes(".")) {
        const [cf, ca] = currentRef.split(".");
        currentModel = pickList(list.data, `providers.models.${cf}.${ca}.model`) || "";
      }
      const maxCtx = Number(pickList(runtimeList.data, `runtime_profiles.${runtimeProfile}.max_context_tokens`));
      const chat = {
        provider: currentRef,
        runtime_profile: runtimeProfile,
        thinking_level: pickList(runtimeList.data, `runtime_profiles.${runtimeProfile}.thinking.default_level`),
        risk_profile: riskProfile,
        autonomy_level: pickList(riskList.data, `risk_profiles.${riskProfile}.level`),
        autonomy_agent: pickList(agentResult.data, `agents.${agentName}.autonomy`),
        auto_approve: pickList(riskList.data, `risk_profiles.${riskProfile}.auto_approve`),
        always_ask: pickList(riskList.data, `risk_profiles.${riskProfile}.always_ask`),
        allowed_commands: pickList(riskList.data, `risk_profiles.${riskProfile}.allowed_commands`),
        require_approval_for_medium_risk: pickList(riskList.data, `risk_profiles.${riskProfile}.require_approval_for_medium_risk`),
        block_high_risk_commands: pickList(riskList.data, `risk_profiles.${riskProfile}.block_high_risk_commands`),
        max_context_tokens: Number.isFinite(maxCtx) && maxCtx > 0 ? maxCtx : null,
        model: currentModel,
      };
      const fields = new Map();
      for (const entry of list.data?.entries || []) {
        if (!fields.has(entry.path)) fields.set(entry.path, entry);
      }
      const customMap = new Map();
      for (const entry of fields.values()) {
        const match = entry.path.match(/^providers\.models\.([^.]+)\.([^.]+)\.(model|uri|api_key|wire_api)$/);
        if (!match) continue;
        const [, family, alias, field] = match;
        if (alias === "default" || alias.startsWith("agent_")) continue;
        const value = `${family}.${alias}`;
        if (!customMap.has(value)) customMap.set(value, { value, label: `${family}/${alias}`, model: "", uri: "", hasKey: false, wireApi: "" });
        const item = customMap.get(value);
        if (field === "model" && entry.populated) item.model = String(entry.value || "");
        if (field === "uri" && entry.populated) item.uri = String(entry.value || "");
        if (field === "wire_api" && entry.populated) item.wireApi = String(entry.value || "");
        if (field === "api_key") item.hasKey = Boolean(entry.populated);
      }
      const custom = [...customMap.values()];
      // 自定义模型逐个探活，给设置页一个绿点/红点，避免配错地址还以为是模型慢。
      const probes = await Promise.all(custom.map((item) => probeEndpoint(item.uri, { apiKey: getModelKey(item.value), model: item.model, wireApi: item.wireApi })));
      custom.forEach((item, index) => {
        item.reach = probes[index].status;
        item.reachName = probes[index].reachableName || "";
        item.reachDetail = probes[index].detail || "";
        item.wireApi = String(item.wireApi || "");
      });
      let groups = [];
      try {
        const result = await runMagpie(["groups"]);
        groups = parseMagpieGroups(result.stdout);
      } catch {}
      for (const group of groups) {
        try {
          const detail = await runMagpie(["group", group.id]);
          for (const line of detail.stdout.split(/\r?\n/)) {
            const match = line.match(/^\s*(models|routing|name)\s*[:=]\s*(.+)$/i);
            if (!match) continue;
            const key = match[1].toLowerCase();
            if (key === "models") group.models = match[2].trim();
            if (key === "routing") group.routing = match[2].trim();
            if (key === "name") group.name = match[2].trim();
          }
        } catch {}
      }
      const current = chat.provider;
      const prefs = loadModelPrefs();
      const stored = agentChecked(prefs, agentName);
      const allValues = [...custom.map((item) => item.value), ...groups.map((group) => group.provider)];
      const checked = Array.isArray(prefs[agentName]) ? stored : allValues;
      const checkedSet = new Set(checked);
      for (const item of custom) { item.current = item.value === current; item.checked = checkedSet.has(item.value); }
      for (const group of groups) { group.current = group.provider === current; group.checked = checkedSet.has(group.provider); }
      return sendJson(res, 200, { custom, groups, current, checked, chat });
    }
    if (action === "custom" && req.method === "POST") {
      const body = await readJson(req);
      const family = String(body.family || "").trim().toLowerCase();
      const alias = String(body.alias || "").trim();
      const model = String(body.model || "").trim();
      const uri = String(body.uri || "").trim();
      const apiKey = String(body.apiKey || "").trim();
      if (!validFamily(family)) return sendJson(res, 400, { error: "类型只能是 openai、anthropic 或 ollama" });
      if (!validAlias(alias)) return sendJson(res, 400, { error: "别名只能用英文、数字、下划线或短横线，且以字母数字开头" });
      if (model && /^[\x00-\x1f\x7f]/.test(model)) return sendJson(res, 400, { error: "模型名包含非法字符" });
      if (uri && /^[\x00-\x1f\x7f]/.test(uri)) return sendJson(res, 400, { error: "接口地址包含非法字符" });
      if (body.update && body.existing) {
        const existing = String(body.existing);
        if (existing !== `${family}.${alias}`) return sendJson(res, 400, { error: "别名和类型不允许修改" });
      } else if (body.update) {
        return sendJson(res, 400, { error: "缺少原始模型引用" });
      }
      if (!model) return sendJson(res, 400, { error: "请填写模型名" });
      // 供应商制：添加供应商时还没有模型名，落一个占位值，弹窗「获取模型」勾选后覆盖。
      const isProviderPlaceholder = model === "PLACEHOLDER__PENDING";
      if (!/^https?:\/\//i.test(uri)) return sendJson(res, 400, { error: "接口地址必须是 http:// 或 https://" });
      const prefix = `providers.models.${family}.${alias}`;
      const ref = `${family}.${alias}`;
      // 用户可能把 /v1/models 或 /v1/chat/completions 整段贴进来，落盘前归一成基址，
      // 内核自己按 wire_api 拼端点。
      const baseUri = normalizeBase(uri) || uri;
      // 更新时 API Key 留空 = 保持原值，探活仍要能拿到旧 Key。
      const effectiveKey = apiKey || getModelKey(ref);
      // OpenAI 兼容端点先探测协议：只支持 Responses 的站点（如 OpenMinds）必须写
      // wire_api=responses，否则内核按 chat/completions 发会 404。用户只填原始地址，
      // 适配由网关完成，不需要手写 127.0.0.1 代理。
      let wireApi = "";
      if (family === "openai" && effectiveKey) {
        wireApi = await detectWireApi(baseUri, effectiveKey).catch(() => "");
      }
      const writes = [[`${prefix}.model`, isProviderPlaceholder ? "" : model], [`${prefix}.uri`, baseUri]];
      if (apiKey) writes.push([`${prefix}.api_key`, apiKey]);
      if (wireApi) writes.push([`${prefix}.wire_api`, wireApi]);
      for (const [path, value] of writes) {
        const result = await postUpstream("/api/config/prop", headers, JSON.stringify({ path, value }), "PUT");
        if (result.status < 200 || result.status >= 300) return sendJson(res, result.status, result.data || { error: `写入 ${path} 失败` });
      }
      if (apiKey) setModelKey(ref, apiKey);
      // 保存后立刻用真实配置探测一次；站点只收流式请求时自动接入本机流式代理，
      // 用户不用手工处理（未配 Key 时跳过，探测本来就不准）。
      //
      // provider_extra 那条路对 openminds 无效：内核的 responses 路径不合并它，
      // 真实 turn 仍发 stream=false。所以真正要改的是 uri —— 指向本机代理，
      // 真实上游地址写在代理的 PROXY_UPSTREAM 里，由代理注入 stream=true。
      let streamAdapted = false;
      let streamDetail = "";
      if (effectiveKey && wireApi) {
        const probe = await probeEndpoint(baseUri, { apiKey: effectiveKey, model: isProviderPlaceholder ? "" : model, wireApi }).catch(() => null);
        if (probe && probe.streamRequired) {
          const enabled = await enableStreamProxy(baseUri).catch((e) => ({ ok: false, detail: String(e && e.message || e) }));
          if (enabled.ok) {
            const proxyUri = `${STREAM_PROXY_LOCAL}/v1`;
            const put = await postUpstream("/api/config/prop", headers, JSON.stringify({
              path: `${prefix}.uri`, value: proxyUri,
            }), "PUT");
            if (put.status >= 200 && put.status < 300) {
              streamAdapted = true;
              streamDetail = `已自动接入本机流式代理（${proxyUri}），真实上游 ${baseUri}`;
            } else {
              streamDetail = `流式代理已启动，但写入代理地址失败：${(put.data && put.data.error) || put.status}`;
            }
          } else {
            streamDetail = enabled.detail || "流式适配启用失败";
          }
        }
      }
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, value: ref, wire_api: wireApi || "chat_completions", stream_adapted: streamAdapted, stream_detail: streamDetail, applied: applied.via, detail: applied.reload_error || "" });
    }
    if (action === "custom" && req.method === "DELETE") {
      const body = await readJson(req);
      const value = String(body.value || "");
      const match = value.match(/^([a-z]+)\.([A-Za-z0-9_-]+)$/);
      if (!match || !validFamily(match[1]) || !validAlias(match[2])) return sendJson(res, 400, { error: "无效的模型引用" });
      const fallback = String(body.fallback || "").trim();
      const requested = fallback || "openai.default";
      if (fallback && !/^[a-z]+\.[A-Za-z0-9_]+$/.test(fallback)) return sendJson(res, 400, { error: "无效的回退模型引用" });

      // 先收集所有指向待删供应商的 agent.model_provider，统一切到已存在的默认模型。
      // delete-plan 是只读预览；老内核没这个接口时用 /api/config/list 兜底。
      const refs = await collectProviderHardRefs(headers, match[1], match[2]);
      const configList = await postUpstream("/api/config/list", headers, "", "GET").catch(() => null);
      const entries = configEntries(configList);
      const replacement = refs.length ? pickReplacementProvider(entries, requested, value) : "";
      if (refs.length && !replacement) {
        return sendJson(res, 400, { error: "删除失败：没有可用的默认模型，请先配置一个默认供应商" });
      }
      const changed = [];
      for (const ref of refs) {
        const select = await postUpstream("/api/config/prop", headers, JSON.stringify({ path: ref.path, value: replacement }), "PUT");
        if (select.status < 200 || select.status >= 300) {
          for (const prior of changed.reverse()) {
            await postUpstream("/api/config/prop", headers, JSON.stringify({ path: prior.path, value: prior.oldValue }), "PUT").catch(() => {});
          }
          return sendJson(res, select.status, select.data || { error: "切换引用到默认模型失败" });
        }
        changed.push(ref);
      }

      const result = await postUpstream(`/api/config/map-key?path=${encodeURIComponent("providers.models." + match[1])}&key=${encodeURIComponent(match[2])}`, headers, "", "DELETE");
      if (result.status < 200 || result.status >= 300) {
        for (const prior of changed.reverse()) {
          await postUpstream("/api/config/prop", headers, JSON.stringify({ path: prior.path, value: prior.oldValue }), "PUT").catch(() => {});
        }
        const reason = result.data?.message ? `（${result.data.message}）` : "";
        return sendJson(res, result.status, { error: `删除失败${reason}` });
      }
      setModelKey(value, "");
      const prefs = loadModelPrefs();
      for (const agentName of Object.keys(prefs)) {
        if (Array.isArray(prefs[agentName])) prefs[agentName] = [...new Set(prefs[agentName].map((ref) => (ref === value ? replacement || ref : ref)))];
      }
      saveModelPrefs(prefs);
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, moved: changed.map((ref) => ref.path), fallback: replacement || null, applied: applied.via, detail: applied.reload_error || "" });
    }
    if (action === "group" && req.method === "POST") {
      const body = await readJson(req);
      const name = String(body.name || "").trim();
      const models = String(body.models || "").trim();
      const routing = String(body.routing || "order").trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(name)) return sendJson(res, 400, { error: "组名只能用英文、数字、空格、点、下划线或短横线" });
      if (!models) return sendJson(res, 400, { error: "请填写成员模型" });
      if (!["order", "free", "cheap", "fast", "drain", "weight"].includes(routing)) return sendJson(res, 400, { error: "路由策略无效" });
      // 成员若是自定义模型（family.alias），先同步登记成 magpie provider（同地址同 Key，
      // 只暴露这一个模型），magpie 才能引用它建组。已有同名 provider 就覆盖（add 语义=替换）。
      const refs = models.split(",").map((m) => m.trim()).filter(Boolean);
      const magpieRefs = [];
      for (const ref of refs) {
        if (!/^[a-z]+\.[A-Za-z0-9_-]+$/.test(ref)) { magpieRefs.push(ref); continue; } // 直接写 magpie 的 provider/model
        const [mFamily, mAlias] = ref.split(".");
        if (mAlias === "default" || mAlias.startsWith("agent_")) { magpieRefs.push(ref); continue; }
        const list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET").catch(() => ({ data: {} }));
        const prefix = `providers.models.${mFamily}.${mAlias}.`;
        let mUri = "";
        let mModel = "";
        for (const entry of configEntries(list)) {
          if (!entry || !entry.populated) continue;
          if (entry.path === `${prefix}uri`) mUri = String(entry.value || "");
          if (entry.path === `${prefix}model`) mModel = String(entry.value || "");
        }
        if (!mUri || !mModel) return sendJson(res, 400, { error: `模型 ${ref} 缺接口地址或模型名，先补全再建组` });
        const provId = `zc_${mFamily}_${mAlias}`.replace(/-/g, "_").slice(0, 60);
        const kv = [`url=${mUri.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`, `models=${mModel}`];
        const key = getModelKey(ref);
        if (key) kv.push(`key=${key}`);
        try {
          await runMagpie(["provider", "add", provId, ...kv]);
        } catch (error) {
          return sendJson(res, 500, { error: `登记 magpie provider 失败：${String(error.message || "").slice(0, 300)}` });
        }
        magpieRefs.push(`${provId}/${mModel}`);
      }
      const magpieModels = magpieRefs.join(",");
      try {
        const result = await runMagpie(["group", "add", name, `models=${magpieModels}`, `routing=${routing}`]);
        const message = [result.stdout, result.stderr].join(" ").trim();
        if (/unknown model|magpie knows no model/i.test(message)) return sendJson(res, 400, { error: "magpie 里还没有这些模型，请先在 magpie 添加 provider 或改用已存在的模型名" });
        if (message && !/added|created|group/i.test(message)) return sendJson(res, 400, { error: message.slice(0, 500) });
      } catch (error) {
        const message = String(error.message || "");
        if (/unknown model|magpie knows no model/i.test(message)) return sendJson(res, 400, { error: "magpie 里还没有这些模型，请先在 magpie 添加 provider 或改用已存在的模型名" });
        return sendJson(res, 500, { error: message });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (action === "group" && req.method === "DELETE") {
      const body = await readJson(req);
      const id = String(body.id || "");
      if (!/^[A-Za-z0-9_.-]+$/.test(id)) return sendJson(res, 400, { error: "无效的路由组 id" });
      try { await runMagpie(["group", "rm", id]); }
      catch (error) { return sendJson(res, 500, { error: error.message }); }
      const remove = await postUpstream(`/api/config/map-key?path=${encodeURIComponent("providers.models.openai")}&key=${encodeURIComponent(`magpie_${id}`)}`, headers, "", "DELETE");
      if (remove.status >= 300 && remove.status !== 404) return sendJson(res, remove.status, { error: "magpie 组已删，但清理 ZeroClaw provider 失败" });
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, applied: applied.via, detail: applied.reload_error || "" });
    }
    if ((action === "probe" || action === "probe-model") && req.method === "POST") {
      // probe：探已保存模型当前配置；probe-model：弹窗里按指定模型名探（获取列表后逐个测）。
      const body = await readJson(req);
      const family = String(body.family || "").trim().toLowerCase();
      if (!validFamily(family)) return sendJson(res, 400, { error: "无效的模型类型" });
      const alias = String(body.alias || "").trim();
      if (!validAlias(alias)) return sendJson(res, 400, { error: "无效的别名" });
      if (alias === "default" || alias.startsWith("agent_")) return sendJson(res, 400, { error: "内置模型不参与检测" });
      let uri = String(body.uri || "").trim();
      let model = String(body.model || "").trim();
      let wireApi = "";
      let streamExtra = "";
      // 从配置里补出真实 uri/model/wire_api，避免探错地址或按错协议打。
      try {
        const list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET");
        const prefix = `providers.models.${family}.${alias}.`;
        for (const entry of configEntries(list)) {
          if (!entry || !entry.populated) continue;
          if (entry.path === `${prefix}uri` && !uri) uri = String(entry.value || "");
          if (entry.path === `${prefix}model` && !model) model = String(entry.value || "");
          if (entry.path === `${prefix}wire_api`) wireApi = String(entry.value || "");
          if (entry.path === `${prefix}provider_extra`) streamExtra = String(entry.value || "");
        }
      } catch {}
      if (!/^https?:\/\//i.test(uri)) return sendJson(res, 200, { status: "unknown", ok: false, detail: "没有可探测的 http 地址" });
      const result = await probeEndpoint(uri, { apiKey: getModelKey(`${family}.${alias}`), model, wireApi });
      // 探测发现站点只收流式请求：直接把 provider_extra 写进内核配置并 reload，
      // 不等用户重新保存。写失败不拦绿点，只在 detail 里说明。
      //
      // 已经适配过的不要再写一遍：每次探测都 reload 内核会让内核短暂停止监听，
      // 排在后面的请求全被拖住，前端的测试按钮一直停在「正在测试」——
      // 客户看到的就是「测过一次就再也点不动了」。
      let streamAdapted = false;
      if (result.streamRequired && validAlias(alias) && alias !== "default" && !alias.startsWith("agent_")) {
        const alreadyAdapted = /"stream"\s*:\s*true/.test(streamExtra);
        if (alreadyAdapted) {
          streamAdapted = true;
        } else {
          const extra = await postUpstream("/api/config/prop", headers, JSON.stringify({
            path: `providers.models.${family}.${alias}.provider_extra`, value: { stream: true },
          }), "PUT");
          if (extra.status >= 200 && extra.status < 300) {
            streamAdapted = true;
            await postUpstream("/admin/reload", headers, "").catch(() => {});
          }
        }
      }
      const detail = String(result.detail || "").slice(0, 300);
      return sendJson(res, 200, {
        status: result.status, ok: Boolean(result.ok), reachable: result.reachableName || "",
        model, detail: detail, stream_adapted: streamAdapted,
      });
    }
    if (action === "save-multi" && req.method === "POST") {
      // 弹窗多选保存：不建组。勾了哪些模型就全部登记成独立自定义模型
      // （<源别名>_<模型名>，共用同一 API 地址/Key），并全部勾选启用，
      // 前台切换器里出现多个模型。分组由用户在设置页单独建（group 接口）。
      const body = await readJson(req);
      const agentName = String(body.agent || "simple_agent");
      if (!validAlias(agentName)) return sendJson(res, 400, { error: "无效的 agent 名称" });
      const sourceAlias = String(body.groupBase || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 24);
      const picks = [...new Set((Array.isArray(body.models) ? body.models : []).map((m) => String(m).trim()).filter(Boolean))];
      if (!picks.length) return sendJson(res, 400, { error: "请至少勾选一个模型" });
      if (picks.length > 30) return sendJson(res, 400, { error: "一次最多选 30 个模型" });
      for (const name of picks) {
        if (!/^[\x20-\x7e]{1,120}$/.test(name)) return sendJson(res, 400, { error: `模型名包含非法字符：${name.slice(0, 40)}` });
      }
      // 源模型的真实地址/协议（成员模型共用同一 API）
      const srcFamily = String(body.family || "").trim().toLowerCase();
      const srcAlias = String(body.alias || "").trim();
      if (!validFamily(srcFamily) || !validAlias(srcAlias)) return sendJson(res, 400, { error: "无效的源模型" });
      const list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET");
      if (list.status >= 300) return sendJson(res, list.status, list.data || { error: "读取配置失败" });
      const fields = { uri: "", wireApi: "", streamExtra: "", streamExtraObj: null };
      const srcPrefix = `providers.models.${srcFamily}.${srcAlias}.`;
      for (const entry of configEntries(list)) {
        if (!entry || !entry.populated) continue;
        if (entry.path === `${srcPrefix}uri`) fields.uri = String(entry.value || "");
        if (entry.path === `${srcPrefix}wire_api`) fields.wireApi = String(entry.value || "");
        if (entry.path === `${srcPrefix}provider_extra`) {
          fields.streamExtra = String(entry.value || "");
          // 内核该字段是 JSON 对象（不是字符串）。list 回读的是序列化后的文本，
          // 直接当字符串写回去会让内核 reload 校验整份失败，必须还原成对象。
          try { fields.streamExtraObj = JSON.parse(fields.streamExtra); } catch { fields.streamExtraObj = null; }
        }
      }
      if (!/^https?:\/\//i.test(fields.uri)) return sendJson(res, 400, { error: "源模型没有有效的接口地址" });
      const srcKey = getModelKey(`${srcFamily}.${srcAlias}`);
      // 已登记的同款（family+model+uri 都一样）不重复登记，否则对话选择器里
      // 同一个模型名会出现多行（别名不同但显示名相同）。
      const existing = new Map();
      for (const entry of configEntries(list)) {
        const match = entry && entry.populated && entry.path.match(/^providers\.models\.([^.]+)\.([^.]+)\.(model|uri|wire_api)$/);
        if (!match) continue;
        const [, fam, alias2, field] = match;
        if (alias2 === "default" || alias2.startsWith("agent_")) continue;
        const ref = `${fam}.${alias2}`;
        if (!existing.has(ref)) existing.set(ref, { model: "", uri: "", wireApi: "" });
        existing.get(ref)[field] = String(entry.value || "");
      }
      const saved = [];
      for (const name of picks) {
        const dup = [...existing.values()].some((e) =>
          e.model === name && e.uri === fields.uri && (e.wireApi || "") === (fields.wireApi || ""));
        if (dup) {
          const dupRef = [...existing.entries()].find(([, e]) =>
            e.model === name && e.uri === fields.uri && (e.wireApi || "") === (fields.wireApi || ""))[0];
          saved.push(dupRef);
          continue;
        }
        // 成员别名：源别名_模型名（模型名压成合法字符），已存在就跳过（幂等，重复保存不报错）
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40) || "model";
        const memberAlias = `${srcAlias}_${slug}`.slice(0, 60);
        if (!validAlias(memberAlias) || memberAlias === "default" || memberAlias.startsWith("agent_")) continue;
        const ref = `${srcFamily}.${memberAlias}`;
        const prefix = `providers.models.${srcFamily}.${memberAlias}`;
        const writes = [
          [`${prefix}.model`, name],
          [`${prefix}.uri`, fields.uri],
        ];
        if (fields.wireApi) writes.push([`${prefix}.wire_api`, fields.wireApi]);
        if (srcKey) writes.push([`${prefix}.api_key`, srcKey]);
        if (fields.streamExtraObj && typeof fields.streamExtraObj === "object") {
          writes.push([`${prefix}.provider_extra`, fields.streamExtraObj]);
        } else if (fields.streamExtra) {
          // 源是纯文本形态：内核要求对象，字符串写回会被拒绝，宁可不复制。
          console.warn(`[models] 跳过复制 ${prefix}.provider_extra：源不是 JSON 对象`);
        }
        let bad = false;
        for (const [path, value] of writes) {
          const r = await postUpstream("/api/config/prop", headers, JSON.stringify({ path, value }), "PUT");
          if (r.status < 200 || r.status >= 300) { bad = true; break; }
        }
        if (bad) continue;
        if (srcKey) setModelKey(ref, srcKey);
        existing.set(ref, { model: name, uri: fields.uri, wireApi: fields.wireApi || "" });
        saved.push(ref);
      }
      if (!saved.length) return sendJson(res, 500, { error: "保存成员模型失败，请检查配置" });
      // 全部加入勾选 = 启用（前台切换器可见；用户可随后用勾选框禁用）
      const prefs = loadModelPrefs();
      const checkedSet = new Set(agentChecked(prefs, agentName));
      for (const ref of saved) checkedSet.add(ref);
      setAgentChecked(prefs, agentName, [...checkedSet]);
      saveModelPrefs(prefs);
      // 新加了可用模型就把当前对话模型切过去，避免客户机停在没配 Key 的
      // openai.default 上报「未配置凭据」。
      const currentResult = await postUpstream(`/api/config/prop?path=${encodeURIComponent(`agents.${agentName}.model_provider`)}`, headers, "", "GET").catch(() => ({ data: {} }));
      const currentProvider = String(currentResult.data?.value ?? currentResult.data?.data ?? "");
      const currentHasConfig = currentProvider && currentProvider !== "openai.default" && currentProvider !== "anthropic.default"
        ? await providerHasConfig(currentProvider, headers)
        : false;
      if (!currentHasConfig) {
        const select = await postUpstream("/api/config/prop", headers, JSON.stringify({ path: `agents.${agentName}.model_provider`, value: saved[0] }), "PUT");
        if (select.status < 200 || select.status >= 300) return sendJson(res, select.status, select.data || { error: "切换当前模型失败" });
      }
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, mode: "multi", saved, selected: currentHasConfig ? currentProvider : saved[0], applied: applied.via, detail: applied.reload_error || "" });
    }
    if (action === "list-remote" && req.method === "POST") {
      // 拉服务商的模型列表（GET /v1/models），供弹窗「获取模型」。
      const body = await readJson(req);
      const family = String(body.family || "").trim().toLowerCase();
      const alias = String(body.alias || "").trim();
      let uri = String(body.uri || "").trim();
      let model = String(body.model || "").trim();
      let wireApi = "";
      if (validFamily(family) && validAlias(alias) && alias !== "default" && !alias.startsWith("agent_")) {
        // 已保存的模型从配置补真实地址/协议，避免弹窗探错地方。
        try {
          const list = await postUpstream("/api/config/list?prefix=providers.models", headers, "", "GET");
          const prefix = `providers.models.${family}.${alias}.`;
          for (const entry of configEntries(list)) {
            if (!entry || !entry.populated) continue;
            if (entry.path === `${prefix}uri` && !uri) uri = String(entry.value || "");
            if (entry.path === `${prefix}model` && !model) model = String(entry.value || "");
            if (entry.path === `${prefix}wire_api`) wireApi = String(entry.value || "");
          }
        } catch {}
      }
      if (!/^https?:\/\//i.test(uri)) return sendJson(res, 400, { error: "请先填接口地址（http:// 或 https://）" });
      const base = normalizeBase(uri);
      const key = validFamily(family) && validAlias(alias) ? getModelKey(`${family}.${alias}`) : (String(body.apiKey || "") || undefined);
      const auth = "Bearer " + (key || process.env.ZEROCLAW_PROBE_KEY || "local");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(modelsUrl(base), { signal: controller.signal, headers: { authorization: auth } }).catch(() => null);
        if (!r) return sendJson(res, 200, { ok: false, error: "地址不可达（域名解析失败或网络不通）" });
        const text = await r.text().catch(() => "");
        if (r.status === 401 || r.status === 403) return sendJson(res, 200, { ok: false, error: "获取模型列表被拒（HTTP " + r.status + "）。该站点可能不开放 /models，直接手填模型名后用测试验证。" });
        if (r.status < 200 || r.status >= 300) {
          // 返回 HTML 页面（代理没实现、地址填成了网页等）时别把整段网页塞给前端。
          const isHtml = /^\s*<(!doctype|html)/i.test(text);
          const brief = isHtml ? `HTTP ${r.status}（返回的是网页不是接口，检查接口地址或该站点不开放模型列表）` : `HTTP ${r.status}：${text.slice(0, 160)}`;
          return sendJson(res, 200, { ok: false, error: brief });
        }
        let ids = [];
        try {
          const j = JSON.parse(text);
          const arr = (j.data || j.models || []);
          ids = arr.map((m) => String(m.id || m.name || m.model || "")).filter(Boolean);
        } catch {}
        ids = [...new Set(ids)];
        if (!ids.length) return sendJson(res, 200, { ok: false, error: "地址通了，但列表为空或格式不认识。可直接手填模型名。" });
        return sendJson(res, 200, { ok: true, models: ids, current: model });
      } finally {
        clearTimeout(timer);
      }
    }
    if (action === "toggle" && req.method === "POST") {
      const body = await readJson(req);
      const value = String(body.value || "").trim();
      const agentName = String(body.agent || "simple_agent");
      if (!validAlias(agentName)) return sendJson(res, 400, { error: "无效的 agent 名称" });
      if (!/^[a-z]+\.[A-Za-z0-9_.-]+$/.test(value)) return sendJson(res, 400, { error: "无效的模型引用" });
      const prefs = loadModelPrefs();
      const list = new Set(agentChecked(prefs, agentName));
      if (body.checked === false) list.delete(value); else list.add(value);
      setAgentChecked(prefs, agentName, [...list]);
      saveModelPrefs(prefs);
      return sendJson(res, 200, { ok: true, checked: [...list] });
    }
    if (action === "toggle-batch" && req.method === "POST") {
      // 供应商整体启停：前端算好整份勾选清单一次性写回。
      const body = await readJson(req);
      const agentName = String(body.agent || "simple_agent");
      if (!validAlias(agentName)) return sendJson(res, 400, { error: "无效的 agent 名称" });
      if (!Array.isArray(body.checked)) return sendJson(res, 400, { error: "checked 必须是数组" });
      const list = body.checked.map((v) => String(v).trim()).filter((v) => /^[a-z]+\.[A-Za-z0-9_.-]+$/.test(v));
      const prefs = loadModelPrefs();
      setAgentChecked(prefs, agentName, [...new Set(list)]);
      saveModelPrefs(prefs);
      return sendJson(res, 200, { ok: true, checked: [...new Set(list)] });
    }
    if (action === "select" && req.method === "POST") {
      const body = await readJson(req);
      const value = String(body.value || "");
      const agentName = String(body.agent || "simple_agent");
      if (!validAlias(agentName)) return sendJson(res, 400, { error: "无效的 agent 名称" });
      if (body.kind === "group") {
        const id = String(body.id || "");
        if (!/^[A-Za-z0-9_.-]+$/.test(id)) return sendJson(res, 400, { error: "无效的路由组 id" });
        const prefix = `providers.models.openai.magpie_${id}`;
        const writes = [
          [`${prefix}.uri`, MAGPIE_GATEWAY_URI],
          [`${prefix}.model`, magpieModelName(id)],
        ];
        for (const [path, fieldValue] of writes) {
          const result = await postUpstream("/api/config/prop", headers, JSON.stringify({ path, value: fieldValue }), "PUT");
          if (result.status < 200 || result.status >= 300) return sendJson(res, result.status, result.data || { error: `写入 ${path} 失败` });
        }
      } else if (!/^[a-z]+\.[A-Za-z0-9_-]+$/.test(value)) {
        return sendJson(res, 400, { error: "无效的模型引用" });
      } else {
        // 切向的 provider 必须带 model 名，否则内核初始化 agent 时直接失败
        // （"model_provider entry with no 'model' set"）。只填了地址还没选模型的
        // 占位供应商不许被选中。
        const hasModel = await providerHasModel(value, headers);
        if (!hasModel) return sendJson(res, 400, { error: "这个供应商还没选模型。先点它的「模型」按钮获取模型列表并勾选。" });
      }
      const selected = body.kind === "group" ? `openai.magpie_${body.id}` : value;
      const result = await postUpstream("/api/config/prop", headers, JSON.stringify({ path: `agents.${agentName}.model_provider`, value: selected }), "PUT");
      if (result.status < 200 || result.status >= 300) return sendJson(res, result.status, result.data || { error: "切换模型失败" });
      await sanitizeConfigForReload(headers);
      const applied = await applyConfigOrRecover(headers);
      return sendJson(res, 200, { ok: true, value: selected, applied: applied.via, detail: applied.reload_error || "" });
    }
    return sendJson(res, 404, { error: "未知模型接口" });
  } catch (error) {
    return sendJson(res, 500, { error: error.message || "模型操作失败" });
  }
}

// ---------- Responses 协议适配代理 ----------
// 少数第三方站点只提供 OpenAI Responses API（POST /v1/responses），而内核只会发
// Chat Completions。这里把后者转成前者再转回来，内核无需改二进制。
// 用法：控制台自定义模型接口地址填
//   http://127.0.0.1:<网关端口>/model-proxy/<别名>?up=https%3A%2F%2Fopenminds.one%2Fv1
// API Key 仍由内核放在 Authorization 头里带来，网关不另存、不落盘。
function responsesText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((part) => responsesText(part)).join("");
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (typeof value.content !== "undefined") return responsesText(value.content);
  }
  return "";
}

function responsesRequestFromChat(body) {
  const instructions = [];
  const input = [];
  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    const text = responsesText(msg && msg.content);
    const role = String((msg && msg.role) || "user");
    if (role === "system" || role === "developer") { if (text) instructions.push(text); continue; }
    if (role === "tool") continue;
    input.push({ role: role === "assistant" ? "assistant" : "user", content: text });
  }
  const out = { model: String(body.model || ""), input };
  if (instructions.length) out.instructions = instructions.join("\n");
  if (Number.isFinite(body.max_tokens) && body.max_tokens > 0) out.max_output_tokens = body.max_tokens;
  if (Number.isFinite(body.temperature)) out.temperature = body.temperature;
  if (typeof body.stream_reasoning !== "undefined") out.stream_reasoning = Boolean(body.stream_reasoning);
  out.store = false;
  return out;
}

function responsesTextFromPayload(payload) {
  let text = "";
  for (const item of (payload && payload.output) || []) {
    if (!item || item.type !== "message") continue;
    for (const part of item.content || []) {
      if (part && (part.type === "output_text" || typeof part.text === "string")) text += String(part.text || "");
    }
  }
  if (!text && typeof payload?.output_text === "string") text = payload.output_text;
  return text;
}

function responsesReasoningFromPayload(payload) {
  let text = "";
  for (const item of (payload && payload.output) || []) {
    if (!item) continue;
    for (const key of ["reasoning", "summary"]) {
      const content = item[key];
      if (Array.isArray(content)) {
        for (const part of content) if (part && typeof part.text === "string") text += part.text;
      } else if (typeof content === "string") text += content;
    }
  }
  return text;
}

async function handleResponsesProxy(req, res, tail, upstream) {
  const remote = String(req.socket && req.socket.remoteAddress || "");
  if (remote && !/^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/.test(remote)) {
    return sendJson(res, 403, { error: "此端点只允许本机调用" });
  }
  let up;
  try {
    const u = new URL(String(upstream || ""));
    if (!/^https?:$/.test(u.protocol)) throw new Error("协议无效");
    up = u.href.replace(/\/+$/, "");
  } catch {
    return sendJson(res, 400, { error: "上游地址无效，检查 uri 里的 up 参数" });
  }
  const auth = String(req.headers.authorization || "");
  if (!auth) return sendJson(res, 401, { error: "缺少 Authorization，控制台 API Key 未设置" });
  let body;
  try { body = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const payload = responsesRequestFromChat(body);
  const stream = Boolean(body.stream);
  if (stream) payload.stream = true;
  const requestHeaders = {
    "content-type": "application/json",
    authorization: auth,
    accept: stream ? "text/event-stream" : "application/json",
    "user-agent": "xiaoman-responses-adapter/1.0",
  };
  let upstreamRes;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 300000);
    upstreamRes = await fetch(`${up}/responses`, {
      method: "POST", headers: requestHeaders, body: JSON.stringify(payload), signal: controller.signal,
    });
    req.on("close", () => controller.abort());
    clearTimeout(timer);
  } catch (error) {
    return sendJson(res, 502, { error: `连接上游失败：${String(error && error.message || error)}` });
  }
  const requestId = String(body.model || "responses") + "-" + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  if (!stream) {
    const raw = await upstreamRes.text();
    if (!upstreamRes.ok) {
      let detail = raw.slice(0, 400);
      try { const j = JSON.parse(raw); detail = String(j?.message || j?.error?.message || j?.error || detail); } catch {}
      return sendJson(res, upstreamRes.status, { error: `上游返回 ${upstreamRes.status}：${detail}` });
    }
    let data;
    try { data = JSON.parse(raw); } catch { return sendJson(res, 502, { error: "上游返回不是 JSON" }); }
    const usage = data.usage || {};
    return sendJson(res, 200, {
      id: requestId, object: "chat.completion", created, model: String(body.model || ""),
      choices: [{ index: 0, message: { role: "assistant", content: responsesTextFromPayload(data), ...(responsesReasoningFromPayload(data) ? { reasoning_content: responsesReasoningFromPayload(data) } : {}) }, finish_reason: "stop" }],
      usage: { prompt_tokens: Number(usage.input_tokens || 0), completion_tokens: Number(usage.output_tokens || 0), total_tokens: Number(usage.total_tokens || (usage.input_tokens || 0) + (usage.output_tokens || 0)) },
    });
  }
  if (!upstreamRes.ok || !upstreamRes.body) {
    const raw = upstreamRes.body ? await upstreamRes.text() : "";
    let detail = raw.slice(0, 400);
    try { const j = JSON.parse(raw); detail = String(j?.message || j?.error?.message || j?.error || detail); } catch {}
    return sendJson(res, upstreamRes.status, { error: `上游返回 ${upstreamRes.status}：${detail}` });
  }
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  const chunk = (delta, finish) => res.write(`data: ${JSON.stringify({ id: requestId, object: "chat.completion.chunk", created, model: String(body.model || ""), choices: [{ index: 0, delta, finish_reason: finish || null }] })}\n\n`);
  const reader = upstreamRes.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", finished = false, finalUsage = null;
  const handleEvent = (event) => {
    const type = String(event.type || "");
    const data = event && event.data && typeof event.data === "object" ? event.data : {};
    if (type === "response.output_text.delta" || type === "response.text.delta") {
      const delta = String(data.delta || "");
      if (delta) chunk({ content: delta });
    } else if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
      const delta = String(data.delta || "");
      if (delta) chunk({ reasoning_content: delta });
    } else if (type === "response.completed" || type === "response.final") {
      if (data.usage) finalUsage = data.usage;
    } else if (type === "error" || type === "response.failed") {
      const message = String(data?.error?.message || data?.message || "上游生成失败");
      chunk({ content: `\n\n[上游错误] ${message}` }, "stop");
      finished = true;
    }
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let pos;
      while ((pos = buffer.indexOf("\n\n")) >= 0) {
        const rawEvent = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 2);
        const event = {};
        for (const line of rawEvent.split(/\r?\n/)) {
          if (!line.startsWith("data:")) continue;
          const payloadText = line.slice(5).trim();
          if (payloadText === "[DONE]") continue;
          try { const j = JSON.parse(payloadText); Object.assign(event, j, { data: j }); } catch {}
        }
        if (event.type) handleEvent(event);
      }
    }
    if (!finished) chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: requestId, object: "chat.completion.chunk", created, model: String(body.model || ""), choices: [], usage: finalUsage ? { prompt_tokens: Number(finalUsage.input_tokens || 0), completion_tokens: Number(finalUsage.output_tokens || 0), total_tokens: Number(finalUsage.total_tokens || 0) } : undefined })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (error) {
    if (!res.writableEnded) { chunk({ content: `\n\n[适配层错误] ${String(error && error.message || error)}` }, "stop"); res.end(); }
  }
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { return sendJson(res, 400, { error: "请求路径错误" }); }

  if (url.pathname === "/auth/status") {
    return sendJson(res, 200, {
      available: true,
      configured: Boolean(loadCredential()),
      authenticated: Boolean(getSession(req)),
    });
  }

  // 直接访问路径：magpie 走网关前缀反代，浏览器带着网关 cookie 即可，不需要 web key。
  // 例外：设置 MAGPIE_WEB_URL（例如沙盒公网隧道 4430 域名）时仍走独立地址并附上 key。
  function magpieDirectUrl(req) {
    const proto = isSecureReq(req) ? "https" : "http";
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    return `${proto}://${host}${MAGPIE_PREFIX}/`;
  }
  function magpieTargetUrl(req) {
    if (process.env.MAGPIE_WEB_URL) {
      const magpieWebKey = readMagpieWebKey();
      return `${process.env.MAGPIE_WEB_URL}/?k=${encodeURIComponent(magpieWebKey)}`;
    }
    return magpieDirectUrl(req);
  }

  if (url.pathname === "/auth/magpie-url") {
    if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
    return sendJson(res, 200, { url: magpieTargetUrl(req) });
  }

  if (url.pathname === "/auth/magpie-open") {
    if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
    res.writeHead(302, { Location: magpieTargetUrl(req), "Cache-Control": "no-store" });
    return res.end();
  }

  // IM/插件收到的图片是内核数据目录里的本地绝对路径，浏览器拿不到。这里经登录校验后
  // 放行数据目录下的图片文件（不限具体渠道或 agent），路径必须落在根目录内、后缀为常见
  // 图片，防止穿越读任意文件。ZC_MEDIA_ROOT 可覆盖根目录以适配别的部署形态。
  if (url.pathname === "/auth/media") {
    if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
    const raw = url.searchParams.get("path") || "";
    const mediaRoot = path.resolve(process.env.ZC_MEDIA_ROOT || ZC_HOME_DIR);
    const resolved = path.resolve(raw);
    const ext = path.extname(resolved).toLowerCase();
    if (!raw.startsWith("/") || !ext || ![".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"].includes(ext)) {
      return sendJson(res, 400, { error: "仅支持图片文件" });
    }
    if (resolved !== mediaRoot && !resolved.startsWith(mediaRoot + path.sep)) {
      return sendJson(res, 403, { error: "路径不在允许范围" });
    }
    let stat;
    try { stat = fs.statSync(resolved); } catch { return sendJson(res, 404, { error: "文件不存在" }); }
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) return sendJson(res, 400, { error: "文件不可用" });
    const mime = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" }[ext];
    res.writeHead(200, { "Content-Type": mime, "Content-Length": stat.size, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
    return fs.createReadStream(resolved).pipe(res);
  }

  // 聊天框附件上传：浏览器把文件原样 POST 过来，网关落盘到 agent 的 workspace，
  // 回一个 marker。内核从用户消息正文里认 marker（[IMAGE:] / [DOCUMENT:]），
  // agent 拿到路径后会自己去 workspace 里读文件——所以文档类附件不需要内核额外支持。
  //
  // 为什么不让内核的 /api/upload 干这事：它只收图片，非图片一律 415，
  // 而「上传文件」按钮允许选 txt/pdf/zip 这类，必须能落盘。
  if (url.pathname === "/auth/upload") {
    if (!getSession(req)) return sendJson(res, 401, { error: "请先登录控制台" });
    if (req.method !== "POST") return sendJson(res, 405, { error: "上传只支持 POST" });
    const agent = String(url.searchParams.get("agent") || "complex_agent").trim();
    if (!/^[\w-]+$/.test(agent)) return sendJson(res, 400, { error: "agent 名不合法" });
    const name = String(url.searchParams.get("name") || "upload.bin").trim();
    const safeName = path.basename(name).replace(/[^\w.\-一-鿿]+/g, "_").slice(0, 120) || "upload.bin";
    const ext = path.extname(safeName).toLowerCase();
    const isImage = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext);
    let buf;
    try {
      buf = await readBodyBuffer(req, UPLOAD_MAX_BODY);
    } catch (error) {
      return sendJson(res, 413, { error: String(error.message || error) });
    }
    if (!buf || !buf.length) return sendJson(res, 400, { error: "上传内容为空" });
    const dir = path.join(ZC_HOME_DIR, "agents", agent, "workspace", "webui_uploads");
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      return sendJson(res, 500, { error: `附件目录不可用：${error.message}` });
    }
    const stamp = `${Date.now().toString(36)}${crypto.randomBytes(4).toString("hex")}`;
    const dest = path.join(dir, `${stamp}_${safeName}`);
    try {
      fs.writeFileSync(dest, buf, { mode: 0o600 });
    } catch (error) {
      return sendJson(res, 500, { error: `附件保存失败：${error.message}` });
    }
    // 图片走 IMAGE marker，内核会把它当多模态附件送进模型；
    // 其他文件走 DOCUMENT marker，agent 拿到绝对路径后自己读。
    const marker = `${isImage ? "IMAGE" : "DOCUMENT"}:${dest}]`;
    return sendJson(res, 200, {
      ok: true,
      path: dest,
      name: safeName,
      size: buf.length,
      isImage,
      marker: `[${marker}`,
    });
  }

  if (url.pathname === "/auth/dashboard/model") {
    return handleDashboardModel(req, res, url.searchParams.get("agent"));
  }
// ===== 团队 / 后台任务 API（随发行仓库同步，非本地补丁） =====
const TEAM_CONTROL_DB = process.env.XIAOMAN_TEAM_DB || path.join(ZC_HOME_DIR, "data/cron/jobs.db");
const TEAM_CONFIG_FILE = process.env.XIAOMAN_TEAM_CONFIG || path.join(ZC_HOME_DIR, "config.toml");
const TEAM_AGENT_RULES = process.env.XIAOMAN_TEAM_RULES || path.join(ZC_HOME_DIR, "agents/complex_agent/workspace/AGENTS.md");
const TEAM_CANCEL_DIR = process.env.XIAOMAN_TEAM_CANCEL_DIR || path.join(ZC_HOME_DIR, "data/delegate-cancel");

function teamTaskDb() {
  // 后台委派任务和控制面都在 ZeroClaw 的 state.sqlite / control_plane.db。
  // 优先 control_plane.db（新内核），找不到再试 state.sqlite（旧布局）。
  const candidates = [
    process.env.XIAOMAN_TEAM_TASKS_DB || path.join(ZC_HOME_DIR, "data/control_plane.db"),
    path.join(ZC_HOME_DIR, "data/state.sqlite"),
    path.join(ZC_HOME_DIR, "state/state.sqlite"),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}
function teamRunPython(code) {
  return new Promise((resolve) => {
    execFile("python3", ["-c", code], { encoding: "utf8", timeout: 20000 }, (err, stdout, stderr) => {
      if (err && !stdout) return resolve({ ok: false, error: String(stderr || err.message || err).slice(0, 300) });
      resolve(stdout && stdout.trim() ? { ok: true, out: stdout.trim() } : { ok: false, error: String(stderr || "无输出").slice(0, 300) });
    });
    return;
  });
}
async function teamListTasks() {
  const db = teamTaskDb();
  if (!fs.existsSync(db)) return { ok: true, tasks: [], db };
  const r = await teamRunPython(`
import sqlite3, json
c=sqlite3.connect("file:${db.replace(/'/g, "''")}?mode=ro", uri=True); c.row_factory=sqlite3.Row
rows=[]
for x in c.execute("select id,kind,agent,status,started_at,finished_at,progress,error from tasks order by started_at desc limit 100"):
    d=dict(x); d["progress"]=(d.get("progress") or "")[:400]; d["error"]=(d.get("error") or "")[:300]
    rows.append(d)
print(json.dumps(rows,ensure_ascii=False))
`);
  if (!r.ok) return { ok: false, error: r.error };
  try { return { ok: true, tasks: JSON.parse(r.out), db }; }
  catch { return { ok: false, error: "任务数据解析失败" }; }
}
function teamSection(txt, header) {
  const esc = header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = txt.match(new RegExp("\\[" + esc + "\\]\\s*\\n([\\s\\S]*?)(?=\\n\\[\\[|\\n\\[|$)"));
  return m ? m[1] : "";
}
function teamField(section, key) {
  const m = section.match(new RegExp("^\\s*" + key + "\\s*=\\s*\"([^\"]+)\"","m"));
  return m ? m[1] : "";
}
function teamModelLabel(txt, agent) {
  const agentSec = teamSection(txt, "agents." + agent);
  const provider = teamField(agentSec, "model_provider");
  if (!provider) return "";
  const pSec = teamSection(txt, "providers.models." + provider);
  const model = teamField(pSec, "model");
  const name = teamField(pSec, "name");
  const uri = teamField(pSec, "uri");
  if (model) {
    const tag = model.length > 34 ? model.slice(0, 34) + "…" : model;
    const isLocal = /^https?:\/\/(127\.|localhost|192\.168\.|10\.|172\.)/.test(uri) || name === "ollama";
    if (isLocal) return "本地 · " + tag;
    let vendor = "";
    const mu = uri.match(/^https?:\/\/([^/]+)/);
    if (mu) {
      const h = mu[1].toLowerCase();
      if (/anthropic/.test(h)) vendor = "Anthropic";
      else if (/openai/.test(h)) vendor = "OpenAI";
      else if (/azure|openai\.azure/.test(h)) vendor = "Azure";
      else if (/deepseek/.test(h)) vendor = "DeepSeek";
      else if (/dashscope|aliyun/.test(h)) vendor = "通义";
      else if (/moonshot/.test(h)) vendor = "Moonshot";
      else vendor = h.split(":")[0];
    }
    return (vendor || name || "云端") + " · " + tag;
  }
  return name || provider;
}
const TEAM_RULE_BODY = [
  "- 用户要求查看后台任务进度时，用 `delegate` 的 `list_results` / `check_result` 查，不要猜。",
  "- 用户要求改任务/插话（新目标、换方向、停掉）时，按 `list_results` → `cancel_task` → 重新 `delegate` 执行；旧任务不要再本地重复做。",
  "- 只有用户明说「你自己做/别派」时才本地做；用户没说时按默认。",
].join("\n");
function teamRulesBody() {
  // 文件里还没有「团队工作规则」这一节时，控制台要显示默认规则，
  // 不能给用户一个空框（他看不出该填什么，也以为功能坏了）。
  const rules = fs.existsSync(TEAM_AGENT_RULES) ? fs.readFileSync(TEAM_AGENT_RULES, "utf8") : "";
  const i = rules.indexOf("## 团队工作规则");
  if (i < 0) return TEAM_RULE_BODY;
  const j = rules.indexOf("\n## ", i + 3);
  const section = j >= 0 ? rules.slice(i, j) : rules.slice(i);
  return section.replace(/^## 团队工作规则[^\n]*\n?/, "").trim() || TEAM_RULE_BODY;
}
function teamConfigView() {
  const txt = fs.existsSync(TEAM_CONFIG_FILE) ? fs.readFileSync(TEAM_CONFIG_FILE, "utf8") : "";
  const delegates = [];
  const re = /\[\[agents\.([A-Za-z0-9_.-]+)\.delegates\]\]\s*\n([\s\S]*?)(?=\n\[\[|\n\[|$)/g;
  let m;
  while ((m = re.exec(txt))) {
    const agent = (m[2].match(/^\s*agent\s*=\s*"([^"]+)"/m) || [])[1] || "";
    const mode = (m[2].match(/^\s*mode\s*=\s*"([^"]+)"/m) || [])[1] || "";
    if (agent) delegates.push({ owner: m[1], agent, mode, model: teamModelLabel(txt, agent) });
  }
  return {
    delegates,
    enabled: delegates.some((d) => d.owner === "complex_agent"),
    announce: /delegate_announce/.test(txt),
    ruleContent: teamRulesBody(),
    ruleFile: TEAM_AGENT_RULES,
  };
}

const TEAM_RULE_TEXT = "## 团队工作规则（后台任务）\n\n" + TEAM_RULE_BODY + "\n";
function teamWriteRules() {
  const original = fs.existsSync(TEAM_AGENT_RULES) ? fs.readFileSync(TEAM_AGENT_RULES, "utf8") : "# AGENTS.md\n";
  const i = original.indexOf("## 团队工作规则");
  let next;
  if (i >= 0) {
    const j = original.indexOf("\n## ", i + 3);
    next = j >= 0
      ? original.slice(0, i) + TEAM_RULE_TEXT + original.slice(j + 1)
      : original.slice(0, i) + TEAM_RULE_TEXT;
  } else {
    next = original.trimEnd() + "\n\n" + TEAM_RULE_TEXT;
  }
  if (next !== original) {
    const bak = TEAM_AGENT_RULES + ".bak-before-team-rules";
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, original);
    fs.mkdirSync(path.dirname(TEAM_AGENT_RULES), { recursive: true });
    fs.writeFileSync(TEAM_AGENT_RULES, next);
  }
  return { changed: next !== original, file: TEAM_AGENT_RULES };
}

async function handleTeamApi(req, res, action) {
  const session = getSession(req);
  if (!session) return sendJson(res, 401, { error: "请先登录控制台" });
  if (req.method !== "POST") return sendJson(res, 405, { error: "团队接口只支持 POST" });
  let params = {};
  try { params = await readJson(req); } catch {}
  if (action === "tasks") {
    const r = await teamListTasks();
    return sendJson(res, r.ok ? 200 : 400, r);
  }
  if (action === "config") return sendJson(res, 200, teamConfigView());
  if (action === "config_set") {
    const enabled = Boolean(params.enabled);
    let txt = fs.existsSync(TEAM_CONFIG_FILE) ? fs.readFileSync(TEAM_CONFIG_FILE, "utf8") : "";
    const bak = TEAM_CONFIG_FILE + ".bak-before-team-ui";
    if (!fs.existsSync(bak)) fs.copyFileSync(TEAM_CONFIG_FILE, bak);
    let next = txt;
    if (enabled && !/\[\[agents\.complex_agent\.delegates\]\]/.test(txt)) {
      next = txt.replace(/(\[agents\.complex_agent\]\n)/,
        "$1\n[[agents.complex_agent.delegates]]\nagent = \"simple_agent\"\nmode = \"independent\"\n");
    } else if (!enabled) {
      next = txt.replace(/\[\[agents\.complex_agent\.delegates\]\]\n\s*agent\s*=\s*"simple_agent"\n\s*mode\s*=\s*"independent"\n?/g, "");
    }
    if (next !== txt) fs.writeFileSync(TEAM_CONFIG_FILE, next);
    const rules = enabled ? teamWriteRules() : { changed: false, file: TEAM_AGENT_RULES };
    return sendJson(res, 200, { ok: true, enabled, configChanged: next !== txt, rulesWritten: rules.changed, note: "重启内核后生效" });
  }
  if (action === "rules_save") {
    const body = typeof params.rules === "string" ? params.rules.trim() : "";
    if (!body) return sendJson(res, 400, { error: "规则内容不能为空" });
    const original = fs.existsSync(TEAM_AGENT_RULES) ? fs.readFileSync(TEAM_AGENT_RULES, "utf8") : "# AGENTS.md\n";
    const section = "## 团队工作规则（后台任务）\n\n" + body + "\n";
    const i = original.indexOf("## 团队工作规则");
    let next;
    if (i >= 0) {
      const j = original.indexOf("\n## ", i + 3);
      next = j >= 0 ? original.slice(0, i) + section + original.slice(j + 1) : original.slice(0, i) + section;
    } else {
      next = original.trimEnd() + "\n\n" + section;
    }
    const bak = TEAM_AGENT_RULES + ".bak-before-team-rules";
    if (!fs.existsSync(bak)) fs.writeFileSync(bak, original);
    if (next !== original) {
      fs.mkdirSync(path.dirname(TEAM_AGENT_RULES), { recursive: true });
      fs.writeFileSync(TEAM_AGENT_RULES, next);
    }
    return sendJson(res, 200, { ok: true, changed: next !== original, file: TEAM_AGENT_RULES });
  }
  if (action === "rules_set") {
    const r = teamWriteRules();
    return sendJson(res, 200, { ok: true, ...r, content: teamRulesBody() });
  }
  if (action === "cancel") {
    const id = String(params.task_id || "");
    if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) return sendJson(res, 400, { error: "task_id 不合法" });
    const db = teamTaskDb();
    const r = await teamRunPython(`
import sqlite3
c=sqlite3.connect(${JSON.stringify(db)})
cur=c.execute("update tasks set status='Cancelled',finished_at=datetime('now'),error=coalesce(error,'')||' cancelled by console' where id=? and status='Running'",(${JSON.stringify(id)},))
c.commit(); print(cur.rowcount)
`);
    fs.mkdirSync(TEAM_CANCEL_DIR, { recursive: true });
    fs.writeFileSync(path.join(TEAM_CANCEL_DIR, id + ".json"), JSON.stringify({ task_id: id, at: new Date().toISOString(), source: "team-console" }));
    return sendJson(res, 200, { ok: true, marked: r.ok && Number(r.out) > 0, task_id: id, note: "已标记取消；worker 由内核监督周期收敛" });
  }
  return sendJson(res, 404, { error: "未知团队动作" });
}


  if (url.pathname.startsWith("/auth/team/")) {
    return handleTeamApi(req, res, url.pathname.slice("/auth/team/".length));
  }
  if (url.pathname.startsWith("/auth/session-names")) {
    return handleSessionNames(req, res, url.pathname.slice("/auth/session-names".length));
  }
  if (url.pathname.startsWith("/auth/session-persona")) {
    return handleSessionPersona(req, res, url.pathname.slice("/auth/session-persona".length));
  }
  if (url.pathname.startsWith("/auth/personas")) {
    return handlePersonas(req, res, url.pathname.slice("/auth/personas".length));
  }
  if (url.pathname.startsWith("/auth/market/")) {
    return handleMarketApi(req, res, url.pathname.slice("/auth/market/".length));
  }
  if (url.pathname.startsWith("/auth/plugin-setup/")) {
    const rest = url.pathname.slice("/auth/plugin-setup/".length);
    const slash = rest.indexOf("/");
    return handlePluginSetupApi(
      req, res,
      slash > 0 ? rest.slice(0, slash) : "",
      slash > 0 ? rest.slice(slash + 1) : "",
    );
  }
  if (url.pathname.startsWith("/auth/backup/")) {
    return handleBackupApi(req, res, url.pathname.slice("/auth/backup/".length));
  }
  if (url.pathname.startsWith("/auth/update/")) {
    return handleUpdateApi(req, res, url.pathname.slice("/auth/update/".length), url);
  }
  if (url.pathname.startsWith("/auth/models/")) {
    return handleModelsApi(req, res, url.pathname.slice("/auth/models/".length));
  }
  if (url.pathname === "/auth/chat/setting") return handleChatSetting(req, res);
  if (url.pathname === "/auth/chat/settings") return handleChatSettings(req, res);
  if (url.pathname === "/auth/chat/approvals") return handleChatApprovals(req, res);
  if (url.pathname === "/auth/chat/peers") return handleChatPeers(req, res);
  if (url.pathname === "/auth/chat/deliver") return handleChatDeliver(req, res);
  const modelProxy = url.pathname.match(/^\/model-proxy\/([A-Za-z0-9_-]+)\/v1\/chat\/completions\/?$/);
  if (modelProxy && req.method === "POST") {
    return handleResponsesProxy(req, res, modelProxy[1], url.searchParams.get("up") || "");
  }
  if (url.pathname === "/auth/setup" && req.method === "POST") return handleSetup(req, res);
  if (url.pathname === "/auth/login" && req.method === "POST") return handleLogin(req, res);
  if (url.pathname === "/auth/logout" && req.method === "POST") {
    clearSession(req, res);
    return sendJson(res, 200, { ok: true });
  }

  return proxyHttp(req, res);
});

server.on("upgrade", proxyUpgrade);
if (require.main === module) {
  server.listen(LISTEN_PORT, "0.0.0.0", () => {
    console.log(`password gateway listening on 0.0.0.0:${LISTEN_PORT}`);
  });
  setInterval(maybeAutoPush, 60 * 1000);
  setTimeout(maybeAutoPush, 10 * 1000);
  // 网关和内核在本机，装完就能自己完成内核配对——客户不必 SSH 找一次性配对码。
  ensureLocalPairing();
  // 启动后修一次坏配置（model_provider 指向没有 model 名的供应商等）。
  setTimeout(() => { healConfigOnBoot().catch(() => {}); }, 6000);
  // 只收流式请求的站点（如 OpenMinds）：开机扫一遍，直连的自动接入本机流式
  // 代理——不能指望客户进控制台重新保存一次模型。新建/编辑模型时的探测由
  // 保存动作自带（POST custom 的 streamRequired 分支），不做定时轮询。
  setTimeout(() => { healStreamProxyOnBoot().catch(() => {}); }, 20000);
  // 内核可能晚于网关启动，或中途重启；定期补一次配对，安装码也就有了。
  setInterval(() => { ensureLocalPairing().catch(() => {}); }, 60 * 1000);
  // 启动后立刻检查一次内核，别等 15 秒的定时器——客户打开控制台时内核就该在。
  setTimeout(() => {
    kernelAlive().then((alive) => {
      if (alive) return;
      return ensureKernelRunning().then((ok) => {
        if (ok) console.log("[xiaoman] 内核未运行，网关已把它拉起来");
      });
    }).catch(() => {});
  }, 3000);
  // 内核挂了就把它拉起来。已设密码的客户不该因为内核进程意外退出就一直吃 502。
  // kernelAlive() 是异步的，必须 await —— 不 await 的话 Promise 恒为真，
  // 每次判断都直接 return，自愈永远不会执行。
  setInterval(() => {
    kernelAlive().then((alive) => {
      if (alive) return;
      return ensureKernelRunning().then((ok) => {
        if (ok) console.log("[xiaoman] 内核已不在，网关把它拉起来了");
      });
    }).catch(() => {});
  }, 15 * 1000);
}

module.exports = { server };
