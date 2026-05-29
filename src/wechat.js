const crypto = require("node:crypto");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ILINK_APP_ID = "bot";
const ILINK_APP_CLIENT_VERSION = 0x020404;
const DEFAULT_BOT_AGENT = "OpenClaw";
const QR_CODE_BASE = "https://ilinkai.weixin.qq.com";
const QR_LONG_POLL_TIMEOUT_MS = 35_000;
const MAX_QR_REFRESH = 3;

const MessageType = Object.freeze({ NONE: 0, USER: 1, BOT: 2 });
const MessageState = Object.freeze({ NEW: 0, GENERATING: 1, FINISH: 2 });
const MessageItemType = Object.freeze({
  NONE: 0, TEXT: 1, IMAGE: 2, VOICE: 3, FILE: 4, VIDEO: 5,
  TOOL_CALL_START: 11, TOOL_CALL_RESULT: 12,
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function randomUin() {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE((Math.random() * 0xffffffff) >>> 0);
  return buf.toString("base64");
}

function buildHeaders(token) {
  const h = {
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": `0x${ILINK_APP_CLIENT_VERSION.toString(16)}`,
    "X-WECHAT-UIN": randomUin(),
    "Content-Type": "application/json",
  };
  if (token) {
    h["Authorization"] = `Bearer ${token}`;
    h["AuthorizationType"] = "ilink_bot_token";
  }
  return h;
}

function buildBaseInfo() {
  return { channel_version: "2.0.0", bot_agent: DEFAULT_BOT_AGENT };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
    }
  });
}

// ---------------------------------------------------------------------------
// QR Code Login
// ---------------------------------------------------------------------------

async function getQRCode({ botType = "3", localTokenList = [], apiBaseUrl = QR_CODE_BASE } = {}) {
  const url = `${apiBaseUrl}/ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify({ local_token_list: localTokenList }),
  });
  if (!resp.ok) throw new Error(`getQRCode failed: ${resp.status}`);
  return resp.json();
}

async function refreshQRCode({ botType = "3", localTokenList = [] } = {}) {
  const data = await getQRCode({ botType, localTokenList });
  return { qrcode: data.qrcode, qrcodeUrl: data.qrcode_img_content };
}

async function pollQRStatus(qrcode, { verifyCode, apiBaseUrl = QR_CODE_BASE } = {}) {
  let endpoint = `/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  if (verifyCode) endpoint += `&verify_code=${encodeURIComponent(verifyCode)}`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), QR_LONG_POLL_TIMEOUT_MS);
    const resp = await fetch(`${apiBaseUrl}${endpoint}`, {
      method: "GET",
      headers: buildHeaders(),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) throw new Error(`pollQRStatus failed: ${resp.status}`);
    return resp.json();
  } catch (err) {
    if (err.name === "AbortError") return { status: "wait" };
    throw err;
  }
}

async function loginFlow(opts = {}) {
  const { verbose, timeoutMs = 480_000, botType = "3" } = opts;
  const deadline = Date.now() + timeoutMs;

  console.log("获取二维码...");
  const qrData = await getQRCode({ botType });
  const state = {
    qrcode: qrData.qrcode,
    qrcodeUrl: qrData.qrcode_img_content,
    currentApiBaseUrl: QR_CODE_BASE,
    scannedPrinted: false,
    qrRefreshCount: 1,
    pendingVerifyCode: undefined,
  };

  try {
    const qrterm = require("qrcode-terminal");
    qrterm.generate(state.qrcodeUrl, { small: true });
  } catch { /* ignore */ }
  console.log(`若二维码无法显示，请访问:\n${state.qrcodeUrl}`);

  while (Date.now() < deadline) {
    const statusResp = await pollQRStatus(state.qrcode, {
      verifyCode: state.pendingVerifyCode,
      apiBaseUrl: state.currentApiBaseUrl,
    });
    const status = statusResp.status;

    switch (status) {
      case "wait":
        if (verbose) process.stdout.write(".");
        break;

      case "scaned":
        state.pendingVerifyCode = undefined;
        if (!state.scannedPrinted) {
          console.log("\n已扫描，正在验证...");
          state.scannedPrinted = true;
        }
        break;

      case "need_verifycode": {
        const prompt = state.pendingVerifyCode
          ? "数字不匹配，请重新输入: "
          : "请在手机微信输入页面上显示的数字: ";
        state.pendingVerifyCode = await readLine(prompt);
        continue;
      }

      case "expired": {
        state.qrRefreshCount++;
        if (state.qrRefreshCount > MAX_QR_REFRESH) {
          return { connected: false, message: "二维码多次失效，登录中止" };
        }
        console.log("\n二维码已过期，正在刷新...");
        const newQr = await refreshQRCode({ botType });
        state.qrcode = newQr.qrcode;
        state.qrcodeUrl = newQr.qrcodeUrl;
        state.scannedPrinted = false;
        break;
      }

      case "verify_code_blocked":
        console.log("\n多次输入错误，请稍后再试");
        state.pendingVerifyCode = undefined;
        state.qrRefreshCount++;
        if (state.qrRefreshCount > MAX_QR_REFRESH) {
          return { connected: false, message: "验证码多次错误，登录中止" };
        }
        const refresh = await refreshQRCode({ botType });
        state.qrcode = refresh.qrcode;
        state.qrcodeUrl = refresh.qrcodeUrl;
        state.scannedPrinted = false;
        break;

      case "binded_redirect":
        return { connected: false, alreadyConnected: true, message: "已连接过此 OpenClaw" };

      case "scaned_but_redirect":
        if (statusResp.redirect_host) {
          state.currentApiBaseUrl = `https://${statusResp.redirect_host}`;
        }
        break;

      case "confirmed":
        if (!statusResp.ilink_bot_id) {
          return { connected: false, message: "服务器未返回 bot ID" };
        }
        return {
          connected: true,
          botToken: statusResp.bot_token,
          accountId: statusResp.ilink_bot_id,
          baseUrl: statusResp.baseurl,
          userId: statusResp.ilink_user_id,
          message: "微信已连接成功！",
        };
    }

    await sleep(1000);
  }

  return { connected: false, message: "登录超时" };
}

function readLine(prompt) {
  process.stdout.write(prompt);
  return new Promise((resolve) => {
    let buf = "";
    const onData = (chunk) => {
      buf += chunk.toString();
      if (buf.includes("\n")) {
        process.stdin.removeListener("data", onData);
        process.stdin.pause();
        resolve(buf.trim());
      }
    };
    process.stdin.resume();
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", onData);
  });
}

// ---------------------------------------------------------------------------
// Message API
// ---------------------------------------------------------------------------

async function getUpdates({ baseUrl, token, get_updates_buf = "", timeoutMs = 35_000, abortSignal }) {
  const resp = await fetch(`${baseUrl}/ilink/bot/getupdates`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify({
      get_updates_buf,
      timeout_ms: timeoutMs,
      base_info: buildBaseInfo(),
    }),
    signal: abortSignal,
  });
  const body = await resp.text();
  if (!resp.ok) throw new Error(`getUpdates HTTP ${resp.status}: ${body.substring(0, 200)}`);
  return JSON.parse(body);
}

async function sendMessage({ baseUrl, token, msg }) {
  const resp = await fetch(`${baseUrl}/ilink/bot/sendmessage`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify({ msg, base_info: buildBaseInfo() }),
  });
  const body = await resp.text();
  if (!resp.ok) throw new Error(`sendMessage HTTP ${resp.status}: ${body.substring(0, 200)}`);
  return JSON.parse(body);
}

async function sendTyping({ baseUrl, token, toUserId, contextToken }) {
  const resp = await fetch(`${baseUrl}/ilink/bot/sendtyping`, {
    method: "POST",
    headers: buildHeaders(token),
    body: JSON.stringify({
      to_user_id: toUserId,
      context_token: contextToken,
      base_info: buildBaseInfo(),
    }),
  });
  if (!resp.ok) throw new Error(`sendTyping failed: ${resp.status}`);
  return resp.json();
}

// ---------------------------------------------------------------------------
// Message builders
// ---------------------------------------------------------------------------

function buildTextMessage(to, text, opts = {}) {
  return {
    from_user_id: "",
    to_user_id: to,
    client_id: crypto.randomUUID(),
    message_type: MessageType.BOT,
    message_state: MessageState.FINISH,
    item_list: text ? [{ type: MessageItemType.TEXT, text_item: { text } }] : [],
    context_token: opts.contextToken ?? undefined,
    run_id: opts.runId ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  MessageType, MessageState, MessageItemType, QR_CODE_BASE,
  getQRCode, pollQRStatus, loginFlow, refreshQRCode,
  getUpdates, sendMessage, sendTyping,
  buildTextMessage, buildHeaders, buildBaseInfo, sleep,
};
