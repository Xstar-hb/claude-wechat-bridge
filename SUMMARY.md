# WeChat-Claude Bridge 接入总结

## 概述

基于微信官方 iLink Bot 协议（`@tencent-weixin/openclaw-weixin` 插件使用的协议），将 Claude 直接接入微信，不依赖 OpenClaw 框架。

## 协议来源

参考 `@tencent-weixin/openclaw-weixin` 包源码中的以下核心模块：

| 模块 | 文件 | 功能 |
|------|------|------|
| 登录 | `src/auth/login-qr.ts` | QR 扫码登录 + 配对码验证 |
| API 层 | `src/api/api.ts` | HTTP 请求（getUpdates/sendMessage/getUploadUrl） |
| 消息类型 | `src/api/types.ts` | 协议类型定义（MessageType, MessageItemType 等） |
| 消息发送 | `src/messaging/send.ts` | 构建并发送文本/图片/视频/文件消息 |
| 消息接收 | `src/messaging/inbound.ts` | context_token 管理、消息转换 |
| 监控 | `src/monitor/monitor.ts` | 长轮询循环、错误退避 |

## Bridge 架构

```
┌─────────┐   iLink Bot HTTP    ┌──────────────────┐   Anthropic API    ┌──────────────┐
│ 微信客户端 │ ◄──────────────► │ claude-wechat-bridge │ ◄──────────────► │ DeepSeek API │
└─────────┘     (官方协议)      └──────────────────┘   (Messages 格式)   └──────────────┘
                                    │
                                    ▼
                            ┌──────────────────┐
                            │ ~/.claude-wechat- │
                            │ bridge/           │
                            │  ├ credentials    │
                            │  ├ sync-buf       │
                            │  └ context-tokens │
                            └──────────────────┘
```

## 核心流程

### 1. 登录流程
```
POST https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3
  → 返回二维码链接
  → 终端展示二维码
  → 手机微信扫码
  → GET /ilink/bot/get_qrcode_status?qrcode=xxx (35s 长轮询)
  → status: wait → scaned → [need_verifycode] → confirmed
  → 返回: bot_token + ilink_bot_id + baseurl + ilink_user_id
```

### 2. 消息接收（长轮询）
```
POST {baseUrl}/ilink/bot/getupdates
  Body: { get_updates_buf, timeout_ms: 35000, base_info }
  响应: { ret: 0, msgs: [...], get_updates_buf: "..." }
  → 每条消息包含: from_user_id, item_list, context_token, run_id
  → 保存 get_updates_buf 作为游标，断线续传
```

### 3. 消息回复
```
POST {baseUrl}/ilink/bot/sendmessage
  Body: {
    msg: {
      from_user_id: "",
      to_user_id: userId,
      client_id: uuid,
      message_type: 2 (BOT),
      message_state: 2 (FINISH),
      item_list: [{ type: 1 (TEXT), text_item: { text } }],
      context_token: "...",
    },
    base_info: { ... }
  }
```

## 关键技术细节

1. **请求头**: `iLink-App-Id: bot`, `Authorization: Bearer <token>`, `AuthorizationType: ilink_bot_token`, `X-WECHAT-UIN: base64(random_uint32)`
2. **context_token**: 微信为每条消息分配，回复时必须原样传回，用于维持会话上下文
3. **配对码**: 首次登录高安全账号需输入手机上显示的数字验证码
4. **会话过期**: `errcode=100012` 表示会话过期，需暂停 5 分钟或重新登录
5. **get_updates_buf**: 长轮询游标，类似 Kafka offset，需持久化到磁盘

## 项目文件

所有源文件位于 `C:\Users\Administrator\claude-wechat-bridge\`，详见技能文件 `.claude/skills/wechat-bridge.md`

## GitHub 仓库

计划创建 `claude-wechat-bridge` 仓库，包含：
- `src/wechat.js` — iLink Bot 协议层
- `src/claude.js` — Claude API 封装
- `src/index.js` — 主入口与 CLI
- `package.json` — 项目配置
- `.claude/skills/wechat-bridge.md` — Claude Code 技能
