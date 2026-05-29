// ---------------------------------------------------------------------------
// claude-wechat-bridge — 主入口
// 用法:
//   node src/index.js login            # 扫码登录微信
//   node src/index.js                  # 启动 bridge 守护进程
//   node src/index.js diagnose         # 诊断当前状态
// ---------------------------------------------------------------------------

const fs = require("fs");
const path = require("path");
const os = require("os");
const wechat = require("./wechat");
const claude = require("./claude");

// ---------------------------------------------------------------------------
// 持久化存储
// ---------------------------------------------------------------------------

const STATE_DIR = path.join(os.homedir(), ".claude-wechat-bridge");
const CREDENTIALS_FILE = path.join(STATE_DIR, "credentials.json");
const SYNC_BUF_FILE = path.join(STATE_DIR, "sync-buf.txt");
const CONTEXT_TOKENS_FILE = path.join(STATE_DIR, "context-tokens.json");

function ensureDir() { fs.mkdirSync(STATE_DIR, { recursive: true }); }

function loadCredentials() {
  try { return JSON.parse(fs.readFileSync(CREDENTIALS_FILE, "utf-8")); } catch { return null; }
}

function saveCredentials(c) {
  ensureDir();
  fs.writeFileSync(CREDENTIALS_FILE, JSON.stringify(c, null, 2), "utf-8");
}

function loadSyncBuf() {
  try { return fs.readFileSync(SYNC_BUF_FILE, "utf-8"); } catch { return ""; }
}

function saveSyncBuf(buf) {
  ensureDir();
  fs.writeFileSync(SYNC_BUF_FILE, buf, "utf-8");
}

function loadContextTokens() {
  try { return JSON.parse(fs.readFileSync(CONTEXT_TOKENS_FILE, "utf-8")); } catch { return {}; }
}

// ---------------------------------------------------------------------------
// 消息处理
// ---------------------------------------------------------------------------

function getUserId(msg) { return msg.from_user_id ?? ""; }

function extractText(itemList) {
  if (!itemList) return "";
  for (const item of itemList) {
    if (item.type === wechat.MessageItemType.TEXT && item.text_item?.text != null) {
      return String(item.text_item.text);
    }
    // 语音转文字
    if (item.type === wechat.MessageItemType.VOICE && item.voice_item?.text) {
      return item.voice_item.text;
    }
  }
  return "";
}

// ---------------------------------------------------------------------------
// 命令: login
// ---------------------------------------------------------------------------

async function cmdLogin() {
  const result = await wechat.loginFlow({ verbose: true });
  if (result.connected) {
    saveCredentials({
      botToken: result.botToken,
      accountId: result.accountId,
      baseUrl: result.baseUrl,
      userId: result.userId,
    });
    console.log("\n✅ 登录成功！凭证已保存到:", CREDENTIALS_FILE);
    console.log("   账号ID:", result.accountId);
    if (result.userId) console.log("   绑定的用户ID:", result.userId);
    if (result.baseUrl) console.log("   API Base URL:", result.baseUrl);
  } else if (result.alreadyConnected) {
    console.log("\nℹ️", result.message);
  } else {
    console.error("\n❌ 登录失败:", result.message);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// 命令: diagnose
// ---------------------------------------------------------------------------

async function cmdDiagnose() {
  const creds = loadCredentials();
  if (!creds) {
    console.log("❌ 未找到登录凭证");
    console.log("请先运行: node src/index.js login");
    return;
  }
  console.log("✅ 凭证文件存在:", CREDENTIALS_FILE);
  console.log("   账号ID:", creds.accountId);
  console.log("   Token 前缀:", creds.botToken?.substring(0, 10) + "...");
  console.log("   Base URL:", creds.baseUrl || "(使用默认)");
  console.log("   绑定的用户ID:", creds.userId || "(无)");

  const syncBuf = loadSyncBuf();
  console.log("\n📄 Sync buf:", syncBuf ? syncBuf.substring(0, 50) + "..." : "(空)");

  const ctxTokens = loadContextTokens();
  const userIds = Object.keys(ctxTokens);
  console.log("📄 Context tokens:", userIds.length ? userIds.join(", ") : "(无)");

  const apiKey = process.env.ANTHROPIC_API_KEY;
  console.log("\n🔑 ANTHROPIC_API_KEY:", apiKey ? "已设置" : "❌ 未设置");

  const apiBase = process.env.ANTHROPIC_BASE_URL || "https://api.deepseek.com/anthropic";
  console.log("🔗 ANTHROPIC_BASE_URL:", apiBase);

  const effectiveBaseUrl = creds.baseUrl || wechat.QR_CODE_BASE;
  console.log("\n📡 测试 getUpdates 连接...");
  try {
    const resp = await wechat.getUpdates({
      baseUrl: effectiveBaseUrl,
      token: creds.botToken,
      get_updates_buf: syncBuf,
      timeoutMs: 10_000,
    });
    console.log("   ✅ 连接成功");
    console.log("   ret:", resp.ret, "errcode:", resp.errcode, "errmsg:", resp.errmsg ?? "");
    console.log("   msgs:", resp.msgs?.length ?? 0, "buf_len:", resp.get_updates_buf?.length ?? 0);
  } catch (err) {
    console.error("   ❌ 连接失败:", err.message);
    console.error("      stack:", err.stack);
  }
}

// ---------------------------------------------------------------------------
// 命令: start bridge
// ---------------------------------------------------------------------------

async function cmdStart() {
  const creds = loadCredentials();
  if (!creds?.botToken) {
    console.error("错误: 未找到登录凭证，请先运行: node src/index.js login");
    process.exit(1);
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("错误: 请设置 ANTHROPIC_API_KEY 环境变量");
    console.error("  PowerShell: $env:ANTHROPIC_API_KEY='你的key'");
    process.exit(1);
  }

  const { botToken, accountId, baseUrl } = creds;
  const effectiveBaseUrl = baseUrl || wechat.QR_CODE_BASE;

  console.log(`启动 bridge:`);
  console.log(`  账号: ${accountId}`);
  console.log(`  Base URL: ${effectiveBaseUrl}`);
  console.log(`  API: ${process.env.ANTHROPIC_BASE_URL || "https://api.deepseek.com/anthropic"}`);
  console.log(`  等待消息中...\n`);

  let syncBuf = loadSyncBuf();
  let consecutiveFailures = 0;
  const MAX_FAILURES = 5;

  while (true) {
    try {
      const resp = await wechat.getUpdates({
        baseUrl: effectiveBaseUrl,
        token: botToken,
        get_updates_buf: syncBuf,
        timeoutMs: 35_000,
      });

      // 检查 API 错误
      if (resp.ret !== undefined && resp.ret !== 0) {
        const isSessionExpired = resp.errcode === 100012 || resp.ret === 100012;
        if (isSessionExpired) {
          console.error(`⚠️  会话过期 (errcode=100012)，暂停 5 分钟后重试`);
          await wechat.sleep(300_000);
          consecutiveFailures = 0;
          continue;
        }
        console.error(`❌ getUpdates 错误: ret=${resp.ret} errcode=${resp.errcode} errmsg=${resp.errmsg ?? ""}`);
        consecutiveFailures++;
        if (consecutiveFailures >= MAX_FAILURES) {
          console.error(`   ${MAX_FAILURES} 次连续错误，等待 30s`);
          await wechat.sleep(30_000);
          consecutiveFailures = 0;
        } else {
          await wechat.sleep(2_000);
        }
        continue;
      }
      consecutiveFailures = 0;

      // 保存 sync buf
      if (resp.get_updates_buf) {
        syncBuf = resp.get_updates_buf;
        saveSyncBuf(syncBuf);
      }

      const msgs = resp.msgs ?? [];
      for (const msg of msgs) {
        const userId = getUserId(msg);
        const text = extractText(msg.item_list);
        const contextToken = msg.context_token;

        console.log(`\n📨 收到消息:`);
        console.log(`   from: ${userId}`);
        console.log(`   text: ${text.substring(0, 200)}`);
        console.log(`   context_token: ${contextToken ? "有" : "无"}`);
        console.log(`   message_type: ${msg.message_type}`);
        console.log(`   message_state: ${msg.message_state}`);

        // 跳过无文本消息
        if (!text) {
          console.log(`   跳过: 无文本内容`);
          continue;
        }

        try {
          // 调用 Claude API
          process.stdout.write(`   🤖 Claude 思考中...`);
          const reply = await claude.callClaude({ apiKey, userId, text });
          console.log(` done`);
          console.log(`   reply: ${reply.substring(0, 200)}`);

          // 发送回复
          process.stdout.write(`   📤 发送回复...`);
          const sendResp = await wechat.sendMessage({
            baseUrl: effectiveBaseUrl,
            token: botToken,
            msg: wechat.buildTextMessage(userId, reply, {
              contextToken: contextToken,
              runId: msg.run_id,
            }),
          });
          console.log(` done`);
          if (sendResp.ret !== undefined && sendResp.ret !== 0) {
            console.error(`   ⚠️  发送返回错误: ret=${sendResp.ret} errcode=${sendResp.errcode} errmsg=${sendResp.errmsg ?? ""}`);
          } else {
            console.log(`   ✅ 发送成功`);
          }
        } catch (err) {
          console.error(`\n   ❌ 处理失败: ${err.message}`);
          console.error(`      ${err.stack?.split("\n").slice(0, 3).join("\n      ")}`);

          // 尝试发送错误提示给用户
          try {
            await wechat.sendMessage({
              baseUrl: effectiveBaseUrl,
              token: botToken,
              msg: wechat.buildTextMessage(userId, `抱歉，处理消息时出错，请稍后再试。`, {
                contextToken: contextToken,
              }),
            });
            console.log(`   已发送错误提示`);
          } catch (sendErr) {
            console.error(`   发送错误提示也失败: ${sendErr.message}`);
          }
        }
      }
    } catch (err) {
      if (err.message === "aborted") {
        console.log("bridge 已停止");
        break;
      }
      console.error(`\n❌ Bridge 主循环错误: ${err.message}`);
      console.error(`   ${err.stack?.split("\n").slice(0, 3).join("\n   ")}`);
      consecutiveFailures++;
      if (consecutiveFailures >= MAX_FAILURES) {
        console.error(`   ${MAX_FAILURES} 次连续错误，等待 30s`);
        await wechat.sleep(30_000);
        consecutiveFailures = 0;
      } else {
        await wechat.sleep(2_000);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const cmd = process.argv[2];

if (cmd === "login") {
  cmdLogin().catch((err) => { console.error("Fatal:", err); process.exit(1); });
} else if (cmd === "diagnose") {
  cmdDiagnose().catch((err) => { console.error("Fatal:", err); process.exit(1); });
} else {
  cmdStart().catch((err) => { console.error("Fatal:", err); process.exit(1); });
}
