---
name: companion
description: Windows 桌面陪伴。用户要求“看看我在干嘛 / 陪我聊天 / 刚才我玩得怎么样 / 主动搭话 / 桌面搭子”时使用：用 companion_look 看当前一帧屏幕并回应，用 companion_say 朗读，用 companion_set_proactive 临时开关主动发言（默认关闭）。不操作键鼠。
---

# Windows 桌面陪伴

## 边界

- 本插件只做**看 + 说 + 表情**，不做点击/输入/发消息；需要操作电脑时交给 DSH 内置 CUA。
- 主动发言**默认关闭**：不问就保持静止，不在后台截图、不调用模型、不主动说话。
- 只有用户问“看看我在干嘛/刚才怎么样/陪我聊聊天”时，才调用 `companion_look`。
- 用户没问时不要主动调用 `companion_look` 或 `companion_say`。
- 不评论隐私内容（密码、支付、私聊正文），只说“这个我不看”。

## 工具

```
companion_look { question?: "...", speak?: true|false }
  → 截当前主屏一帧，由陪伴模型返回：画面 / 在做什么 / 值得注意 / 回复 / 情绪
  → speak=true 时用 dsh-tts 朗读回复（默认 false）

companion_say { text: "..." }        # 朗读一句话，触发桌宠说话动作
companion_status {}                   # 查看主动发言是否开启、上次观察/错误
companion_set_proactive { enabled: true|false }  # 本次运行临时开关主动发言（默认关）
```

## 回应方式

1. 用户问“我在干嘛/看到了什么/刚才怎么样”：
   - 调 `companion_look({ question: 用户原话 })`
   - 把返回的「回复」用自然口语转述；需要用户听到声音时传 `speak: true` 或再调 `companion_say`。
2. 用户要求“安静/别看了”：
   - 调 `companion_set_proactive({ enabled: false })`
   - 不再调用 `companion_look`。
3. 用户明确要求“主动陪我/主动说话”时，才可 `companion_set_proactive({ enabled: true })`，并提醒这是本次运行临时开启、持久化要到插件设置里打开“主动发言”。
4. 用户要求操作应用时，使用 DSH 内置 CUA，而不是本插件。
