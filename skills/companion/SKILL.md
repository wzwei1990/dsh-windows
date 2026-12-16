---
name: companion
description: Windows 桌面陪伴。用户要求“看看我在干嘛 / 陪我聊天 / 语音聊 / 主动搭话 / 刚才语音聊了什么”时使用：文字会话里用 DSH CUA 看屏幕/操作，需要出声或表情时调用 companion_emit；语音对话与主动陪伴由隐藏会话驱动。主动发言与语音监听默认关闭。
---

# Windows 桌面陪伴

## 两种模式

- **文字聊天**：留在当前 DSH 会话，不另建文字会话；看屏幕/操作应用直接用 DSH 内置 CUA（`cua_run_code`）。需要让陪伴搭档出声或做表情时调用 `companion_emit`。要回看语音会话/共享记忆时调用 `companion_recent`。
- **语音对话**：独立持久会话 `windows-companion-voice`（DSH session store 保存）。开启语音监听或主动发言后，插件唤醒该会话；它用 CUA 看屏幕/操作，并调用 `companion_emit` 开口。**不要试图用主 Agent 的当前文字会话代替它，也不要复制它的历史。**

## 边界

- 本插件不截屏、不读 UIA、不实现键鼠注入；这些全部交给 CUA。
- 主动发言默认关闭；语音监听默认关闭。关闭时保持静止。
- 不评论隐私内容（密码、支付、私聊正文）。

## 工具

```
companion_emit { text: "台词", emotion?: "happy|excited|think|shy|concerned|sad|angry|idle" }
  → dsh-tts 朗读 + pet-whale 表情/动作 + 写入共享记忆

companion_recent { limit?: 8 }       # 读当前会话/语音会话共享的近期事件摘要
companion_voice { action: "start"|"stop"|"status" }  # 临时开关语音监听
companion_system_audio { action: "start"|"stop"|"status" }  # 临时开关系统音频回环监听（游戏/视频声）
companion_status {}                   # 查看主动发言/语音/隐藏会话/dsh-tts 状态
companion_set_proactive { enabled: true|false }      # 本次运行临时开关主动发言（默认关）
```

## 用户常见请求

1. “看看我在干嘛 / 刚才怎么样”：直接使用 DSH CUA 看当前屏幕回答（文字会话）；如果用户希望听到声音，再调用 `companion_emit`。
2. “用语音聊 / 开始听我说话”：调用 `companion_voice({ action: "start" })`；提醒持久开关在设置页 `voiceListen`。
3. “刚才语音聊了什么”：调用 `companion_recent` 读取共享摘要；完整语音会话记录在 `windows-companion-voice` 会话里。
4. “别听了/安静”：调用 `companion_voice({ action: "stop" })` 和/或 `companion_set_proactive({ enabled: false })`。
5. “听听电脑/游戏的声音”：需要主动发言开启（后台持续听）；主动发言关闭时不采电脑声音，语音唤醒只实时看画面。`companion_system_audio({ action: "start" })` 只控制该通道的子开关；声音进入滚动上下文，不逐段触发回复。
6. “帮我点一下/关窗口”：使用 DSH 内置 CUA，而不是本插件。
