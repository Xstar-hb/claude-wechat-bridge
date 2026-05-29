// ---------------------------------------------------------------------------
// Claude API 封装 — 调用 DeepSeek 的 Anthropic 兼容接口
// ---------------------------------------------------------------------------

const ANTHROPIC_BASE_URL = "https://api.deepseek.com/anthropic";
const MODEL = "deepseek-v4-flash";
const MAX_HISTORY = 20;

const SYSTEM_PROMPT = "你是运行在微信中的 Claude 助手。请用中文回复。保持简洁、有用。";

/** 每个 userId 的消息历史 */
const sessions = new Map();

function getSession(userId) {
  if (!sessions.has(userId)) sessions.set(userId, []);
  return sessions.get(userId);
}

/**
 * 调用 Claude API (Anthropic Messages 格式)
 */
async function callClaude({ apiKey, userId, text, mediaDescriptions = [] }) {
  const session = getSession(userId);

  let content = text;
  if (mediaDescriptions.length > 0) {
    content = [`[媒体]${mediaDescriptions.join("; ")}`, text].filter(Boolean).join("\n");
  }

  session.push({ role: "user", content });

  // 截断历史，保留最近 MAX_HISTORY 条
  const messages = session.length > MAX_HISTORY
    ? session.slice(-MAX_HISTORY)
    : session;

  const body = {
    model: MODEL,
    system: SYSTEM_PROMPT,
    messages,
    max_tokens: 4096,
  };

  const baseUrl = process.env.ANTHROPIC_BASE_URL || ANTHROPIC_BASE_URL;

  const resp = await fetch(`${baseUrl}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Claude API error ${resp.status}: ${errText}`);
  }

  const data = await resp.json();
  const reply = data.content?.map(c => c.text).filter(Boolean).join("") ?? "";

  session.push({ role: "assistant", content: reply });

  return reply;
}

/** 清空某个用户的会话历史 */
function clearSession(userId) {
  sessions.delete(userId);
}

module.exports = { callClaude, clearSession };
