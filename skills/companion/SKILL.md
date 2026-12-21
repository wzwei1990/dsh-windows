---
name: companion
description: Windows 桌面陪伴。用户要求“看看我在干嘛 / 陪我聊天 / 语音聊 / 主动搭话 / 刚才语音聊了什么”时使用：文字会话里用 DSH CUA 看屏幕/操作，需要出声或表情时调用 companion_emit；语音对话与主动陪伴由隐藏会话驱动。主动发言与语音监听默认关闭。
---

# Windows 桌面陪伴

## 两种模式

- **文字聊天**：留在当前 DSH 会话，不另建文字会话；看屏幕/操作应用直接用 DSH 内置 CUA（`cua_run_code`）。需要让陪伴搭档出声或做表情时调用 `companion_emit`。要回看语音会话/共享记忆时调用 `companion_recent`。
- **语音对话**：持久会话 `windows-companion-voice`（显示标题「电脑陪伴」，DSH session store 保存；保留 session id 以沿用 CUA 授权）。开启语音监听或主动发言后，插件唤醒该会话；它用 CUA 看屏幕/操作，并调用 `companion_emit` 开口。语音提问、陪伴回答、陪看画面、电脑声音以 notice 记录追加在该会话里（只展示不触发模型）；旧 `windows-companion` 会话作废归档。**不要试图用主 Agent 的当前文字会话代替它，也不要复制它的历史。**

## 边界

- 本插件不截屏、不读 UIA、不实现键鼠注入；这些全部交给 CUA。
- 主动发言默认关闭；语音监听默认关闭。关闭时保持静止。
- 不评论隐私内容（密码、支付、私聊正文）。

## 工具

```
companion_emit { text: "台词", emotion?: "happy|excited|think|shy|concerned|sad|angry|idle" }
  → dsh-tts 朗读 + pet-whale 表情/动作 + 写入共享记忆

companion_recent { limit?: 8 }       # 读当前会话/语音会话共享的近期事件摘要
companion_status {}                   # 查看主动发言/语音/隐藏会话/dsh-tts 状态
companion_observe {}                  # 手动立即做一次快速陪看观察（测试/验收；返回 JSON，可能实际发声）
companion_watch_window { action: "list"|"set"|"clear"|"status", query?: "标题或进程片段" }  # 听用户命令指定陪看窗口；clear 恢复观察当前前台窗口
companion_watch_policy { action: "get"|"set"|"reset", scenes?: "video,game,other", allowProcesses?: "Weixin,...", allowTitles?: "标题片段,..." }  # 动态配置哪些场景才陪看；默认只陪看 video+game
companion_memory { action: "list"|"search"|"remember"|"update"|"forget"|"ack"|"flush", query?, text?, kind?, id?, oldId?, pendingId? }  # 长期记忆（dsh-mnemon 空间 windows-companion）；用户说“记住…/查查你记得什么/忘掉…/你记错了（更新）”时使用
companion_set_proactive { enabled: true|false }      # 主动发言开关（总开关关闭时无效）：开=后台陪看+听电脑声音+主动搭话；关=只保留语音唤醒提问
```

## 用户常见请求

1. “看看我在干嘛 / 刚才怎么样”：直接使用 DSH CUA 看当前屏幕回答（文字会话）；如果用户希望听到声音，再调用 `companion_emit`。
2. “用语音聊 / 开始听我说话”：确保插件总开关开启（设置页「启用桌面陪伴插件」）；总开关开启后麦克风语音监听待命，主动发言关闭时仍可语音唤醒提问。要后台陪看/主动搭话再打开「主动发言」。
3. “刚才视频讲了什么 / 刚才语音聊了什么”：调用 `companion_recent` 读取共享摘要 + 最近陪看记录（画面观察+声音转写时间线），按时间线总结；长视频早期记录可能被裁掉、重启后内存时间线清空，需如实说明。
4. “别听了/安静”：关闭「主动发言」→ 只停后台看画面/听电脑声音/主动搭话，语音提问仍可用；要完全静默则关闭插件总开关「启用桌面陪伴插件」。
5. “听听电脑/游戏的声音”：主动发言开启即自动附带系统声音回环，无需额外开关。
6. “看媒体播放器那个窗口 / 看 Chrome / 看微信 / 别固定了”：先 `companion_watch_window({action:"list"})` 查窗口；用户指定后用 `action:"set", query` 设置（多个匹配让用户再确认）；`action:"clear"` 恢复默认看当前前台窗口。不要自己猜或硬编码成媒体播放器。
7. “只在看视频和打游戏时陪看 / 微信也陪看 / 什么都能陪看 / 恢复默认”：调用 `companion_watch_policy`（默认 `scenes=["video","game"]`；加白名单用 `allowProcesses`/`allowTitles`；其他场景安静待机，不截图不调模型不记录不发言）。
8. 长期记忆：正式数据在 dsh-mnemon 的记忆空间 `windows-companion`。写入前先 `companion_memory action=search`；完全相同不写/ack；新事实 `action=remember text kind`；旧偏好被更新时 `action=update oldId text kind`（先 forget 旧 id 再 remember 新内容）；用户忘记某条用 `action=forget id`；自动捕获的 pending 条目可用 `action=flush` 检索去重后同步；不要重复堆积互相矛盾的旧版本。
6. “帮我点一下/关窗口”：使用 DSH 内置 CUA，而不是本插件。

## 主动陪看（v0.1.14+ 快速观察层）

- 主动发言开启时：按 `proactiveIntervalSeconds` 截主屏一帧 + 同一时刻截止的声音 ASR 文字/音量能量 → 快速多模态模型输出 JSON → 只有评分/冷却/上限通过才 `companion_emit`；
- 不创建隐藏会话、不走 CUA 工具循环；`observing` 单飞，忙时直接跳过不排队；未说出口的台词记入 `observe` 记忆；
- 静态/微小变化画面（哈希一致或 8×8 灰度网格变化 < 0.01，且声音无新增）跳过模型调用；画面明显变化（score ≥ 0.12，疑似切场景）时下一次观察提前到 `sceneChangeIntervalSeconds`（默认 6 秒）；
- 观察时间线保留最近 8 次（画面/活动/注意点）注入 prompt；音量能量带趋势与能量推测（仅推测，不含音色/情绪/BGM 分类）；
- 从第二次观察起，快速模型同时收到**上一帧 + 当前帧**两张截图（对比动作/镜头/文字变化）；上一帧仅临时目录保留，下轮替换或卸载即删，不写共享记忆；音量峰值事件带时间戳随能量摘要注入；
- 语音提问默认走**快速直答**：实时截帧+最近声音上下文直接问快速多模态模型；普通聊天/看当前画面直接由 `companion_emit` 回答；只有 `delegate=true`（操作电脑/复杂任务）或直答失败时才回退隐藏 `windows-companion-voice` 会话（CUA 实时看屏/操作）。
