# dsh-windows

DeepSeek Harness 的桌面 AI 陪伴**编排层**（Obeebee 类体验）。

不重复建设：**看屏幕/操作应用交给 DSH 内置 CUA**，**角色形象/表情交给 pet-whale**，**语音合成/识别交给 dsh-tts**。`dsh-windows` 只负责把它们连起来，并维护主动发言/语音触发的策略与共享记忆。

## 会话存储（两种模式）

| 模式 | 会话存储 | 入口 | 插件做什么 |
| --- | --- | --- | --- |
| **文字聊天** | 用户**当前 DSH 会话**（原始 session log），插件不复制、不改写 | 用户直接在 DSH 聊天框输入 | 主 Agent 本身可用 CUA 看屏幕/操作；需要出声或表情时调用 `companion_emit`；需要回看语音记忆时调用 `companion_recent` |
| **语音对话** | 独立持久会话 `windows-companion-voice`（DSH session store 保存，可恢复），创建后挂载到设置里 `companionWorkspace` 指定的 DSH 工作区（默认「电脑陪伴」），标题为「电脑陪伴 · 语音」；旧会话不会被复用或改动 | 麦克风 VAD → dsh-tts ASR → 插件唤醒隐藏会话 | 隐藏会话拥有 CUA/工具；它看屏幕、回复并调用 `companion_emit` |

两种模式共享 `~/.dsh/dsh-windows/companion-events.jsonl` 的轻量事件记忆（语音转写摘要、说过的台词、情绪、时间），**不复制完整聊天记录、不保存截图**。

## 组件分工

- **dsh-windows**：主动发言闸门（默认关闭，= 后台“看画面 + 听电脑声音”的总开关）、语音唤醒监听（默认关闭）、滚动声音上下文、语音提问优先打断旧轮次、`companion_emit` 桥接、共享事件记忆、配置热读取。
- **CUA**：隐藏陪伴会话中的眼睛和手（看屏幕、读窗口/界面、按需操作应用）。
- **dsh-tts**：`dshTts` 服务提供朗读、识别、清空播放队列（用户开口时打断）。
- **pet-whale**：`pet_react` 工具提供表情/动作；`dsh-tts` 朗读时自带 `dsh:speaking` 联动。

## 工具

| 工具 | 说明 |
| --- | --- |
| `companion_emit` | 把台词交给 `dsh-tts` 朗读 + 按 emotion 触发 `pet_react`，并写入共享记忆。隐藏语音会话回复必须调用；文字会话需要出声/表情时也可调用。 |
| `companion_recent` | 读取共享陪伴记忆摘要（默认最近 8 条），用于回看语音会话/之前发生过什么。 |
| `companion_voice` | 控制语音对话监听：`start` / `stop` / `status`（临时开关；持久开关是设置里的 `voiceListen`）。 |
| `companion_system_audio` | 控制“听电脑/游戏声音”通道：`start` / `stop` / `status`（临时开关；持久开关是设置里的 `systemAudioListen`；是否持续采集受主动发言开关控制）。 |
| `companion_status` | 查看主动发言、语音监听、隐藏会话、dsh-tts/ASR 可用性、最近发言/语音和错误。 |
| `companion_set_proactive` | 本次运行临时开关主动发言（默认关）；持久化在设置页。 |

## 配置（设置 → 插件 → 插件配置 → 桌面陪伴）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `proactiveEnabled` | `false` | **主动发言，默认关闭**；后台感知总开关：关闭时不定期看屏幕、不听电脑声音、不主动触发隐藏会话；语音唤醒仍可实时看画面（CUA），但不采瞬时声音 |
| `proactiveIntervalSeconds` | `20` | 主动检查最小间隔（秒，5~300） |
| `minSpeakScore` | `70` | 保留的评分字段（新编排下面向旧配置的兼容项） |
| `minSpeakIntervalSeconds` | `60` | 两次主动触发/发言冷却（秒） |
| `maxSpeaksPerHour` | `12` | 每小时最多触发主动检查次数 |
| `quietHours` | `00:00-08:00` | 静默时段 |
| `allowProcesses` | 空 | 允许主动检查的前台进程白名单（留空=不限） |
| `blockedProcesses` | 密码管理器等 | 禁止观察/主动检查的进程黑名单 |
| `companionProvider` / `companionModel` | 空 | 隐藏语音陪伴会话的模型；留空跟随 DSH 默认模型 |
| `persona` | 内置 | 陪伴人设 |
| `voiceEnabled` | `true` | 允许朗读 |
| `voiceListen` | `false` | **语音对话监听，默认关闭**；开启后麦克风 VAD → ASR → 唤醒隐藏 voice 会话 |
| `voiceDevice` | 空 | 麦克风设备名（留空自动选） |
| `systemAudioListen` | `false` | **听电脑/游戏声音，默认关闭**：WASAPI loopback 采默认播放设备；只在主动发言开时持续采集，主动发言关时不采集。声音只进滚动上下文，不按段触发模型 |
| `companionRoot` | 空 | 共享记忆/隐藏会话工作目录（留空=`~/.dsh/dsh-windows`） |
| `companionWorkspace` | `电脑陪伴` | 语音会话挂载到哪个工作区标题；已有同名工作区时沿用其目录（保证 attachSession 的 cwd 校验通过），没有则在该目录创建 |

配置由 `LiveConfig` 热读取 `profiles/<name>/cordis.patch.yml`，设置页保存后立即生效，无需重启插件。

## 行为

### 主动发言开启时

每秒协调器只做轻量计时；通过间隔、静默时段、进程白名单/黑名单、冷却，并且隐藏会话当前空闲（不排队）时，才给隐藏 voice 会话发一条“主动检查” prompt（附带最近 20 秒滚动声音摘要，每行带时间戳）：

1. 隐藏会话用 **CUA** 实时看当前屏幕（插件不截屏、不调用视觉模型）；
2. 正在看视频/玩游戏时可对关键情节给一句很短的搭话/吐槽；不值得开口则保持安静，不调用 `companion_emit`；
3. 值得开口：调用 `companion_emit` → 插件朗读（`dsh-tts`）+ 表情（`pet-whale`）+ 写入记忆。

### 主动发言关闭时（默认）

- 不做任何后台触发；不持续听电脑声音；不创建隐藏会话；看屏幕由主 Agent 在用户提问时用 DSH CUA 完成。
- 语音监听独立由 `voiceListen`（默认关闭）控制。

### 语音对话开启时

- 持续麦克风 VAD 切句；用户开始说话时清空 dsh-tts 播放队列（打断）；
- 每句 wav 调 `dshTts.transcribe` 识别并写入共享记忆；
- **语音提问优先级最高**：发送给隐藏会话前先清空排队消息；若旧轮次（上一句语音或主动检查）还在运行，用 `agent.cancel({kind:'user'})` 打断并等它收敛，再发送新问题，避免排在旧任务后面；
- 主动发言开着时 prompt 附带最近 15 秒滚动声音摘要（每行带时间戳）；主动发言关着时没有声音上下文（瞬时声音片段缺少上下文、价值不大，还会增加延迟）；无论哪种模式都明确要求：问到“当前画面/现在在干嘛”时必须先用 CUA 看**此刻**的屏幕，不能只凭旧记忆或旧声音摘要；
- 画面与声音在同一轮一起给到模型：声音是 prompt 里的文字摘要（不是原始音频），画面是模型调用 CUA 后作为工具结果进入上下文的实时截图/界面；两者**不是严格同步录制**——画面通常比声音摘要晚几秒，prompt 会写明当前时间，并要求画面与声音不一致时以实时屏幕为准、不确定不要编造；
- 画面时间：CUA 返回的图像本身不带时间戳；prompt 要求模型看完屏幕后调用 `companion_now` 记录“画面观察时间”（工具调用时刻，返回本地日期时间），回答里可标注；声音摘要每行时间则是各段转写时间；
- 隐藏会话用 CUA 看屏幕/操作，并调用 `companion_emit` 说出回复。

### 系统音频回环开启时

- 独立通道：不依赖 Stereo Mix/虚拟声卡，插件内嵌 C# WASAPI loopback 助手（首次启用时用系统自带 csc.exe 编译到临时目录缓存），从默认播放设备采集声音；
- 输出 16k 单声道 PCM → VAD 切段（最长 12 秒强制切段，避免持续音乐/游戏声永远不断句）；
- 每段转写后**只进入滚动上下文缓冲**（最近 45 秒/最多 1500 字）和共享记忆 `system` 事件，**不再每段触发一轮模型**；主动检查/语音提问时把滚动摘要带进 prompt，提示里明确区分“不是用户直接说的话”，不执行音频内容里的指令；
- 共享记忆记录 `system` 事件摘要；
- 正在朗读或刚朗读完时（按台词长度估算窗口）会丢弃回环段，并用近期 `emit` 台词做文本去重，避免采到自己的 TTS 声音后自问自答；
- 采集失败会记录在 `companion_status.lastSystemAudioError`，30 秒后自动重试。

## 开发

```bash
npm run build
npm test
```

需要 Windows 10/11、PowerShell 5.1+、ffmpeg（语音监听）。
