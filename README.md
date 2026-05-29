# WeChat-Claude Bridge

基于微信官方 iLink Bot 协议，将 Claude 接入微信的独立桥接程序。不依赖任何第三方框架，直接与微信服务器通信。

## 原理

```
微信客户端 ↔ 微信服务器 (ilink) ↔ claude-wechat-bridge ↔ Claude API (DeepSeek)
```

bridge 通过微信 iLink Bot 协议（同 `@tencent-weixin/openclaw-weixin` 插件使用的官方协议）与微信服务器通信，扫码登录后即可在微信中与 Claude 对话。

## 快速开始

### 前置要求

- Node.js >= 18（内置 `fetch` 支持）
- 一个 Anthropic API 兼容的密钥（默认使用 DeepSeek 的兼容接口）

### 安装

```bash
git clone https://github.com/Xstar-hb/claude-wechat-bridge.git
cd claude-wechat-bridge
npm install
```

### 登录微信

```bash
node src/index.js login
```

终端会显示二维码，用手机微信扫码即可完成登录。

> 部分账号首次登录需要在手机上输入配对码（二维码页面会显示数字），按终端提示输入即可。

### 启动 Bridge

```bash
export ANTHROPIC_API_KEY="your-api-key"
node src/index.js
```

（Windows PowerShell 使用 `$env:ANTHROPIC_API_KEY="your-key"`）

启动后，你和这个微信账号的对话消息会自动转发给 Claude，回复也会自动发回微信。

## 文件结构

```
claude-wechat-bridge/
├── src/
│   ├── wechat.js      # 微信 iLink Bot 协议层
│   │   ├── loginFlow()       # QR 扫码登录
│   │   ├── getUpdates()      # 长轮询接收消息
│   │   ├── sendMessage()     # 发送消息
│   │   └── buildTextMessage()# 构建消息体
│   ├── claude.js      # Claude API 封装
│   │   ├── callClaude()      # 调用 Messages API
│   │   └── 会话历史管理
│   └── index.js       # 主入口
│       ├── login      # QR 扫码登录
│       ├── diagnose   # 诊断连接状态
│       └── (默认)     # 启动 bridge 守护进程
├── package.json
└── README.md
```

## 命令参考

| 命令 | 说明 |
|------|------|
| `node src/index.js login` | 扫码登录微信 |
| `node src/index.js` | 启动 bridge 守护进程 |
| `node src/index.js diagnose` | 诊断当前配置和连接状态 |

### 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `ANTHROPIC_API_KEY` | 是 | Claude API 密钥 |
| `ANTHROPIC_BASE_URL` | 否 | API 端点，默认 `https://api.deepseek.com/anthropic` |

## 数据存储

所有持久化数据保存在 `~/.claude-wechat-bridge/`：

| 文件 | 说明 |
|------|------|
| `credentials.json` | 登录凭证（botToken、accountId、baseUrl） |
| `sync-buf.txt` | 消息游标，断线重连后从中断处继续 |
| `context-tokens.json` | 会话 context token，按用户存储 |

## 协议说明

基于微信 iLink Bot 协议，核心端点：

| 端点 | 说明 |
|------|------|
| `POST /ilink/bot/get_bot_qrcode` | 获取登录二维码 |
| `GET /ilink/bot/get_qrcode_status` | 长轮询扫码状态 |
| `POST /ilink/bot/getupdates` | 长轮询接收消息 |
| `POST /ilink/bot/sendmessage` | 发送消息 |

请求头规范：`iLink-App-Id: bot`、`Authorization: Bearer <token>`、`X-WECHAT-UIN: base64(random_uint32)`

## 开发者

- 参考了 `@tencent-weixin/openclaw-weixin` 包的协议实现
- Claude Code 技能文件：`.claude/skills/wechat-bridge.md`
