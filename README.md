# dsh-windows

DeepSeek Harness 的桌面 AI 陪伴**编排层**（Obeebee 类体验）。

不重复建设：**看屏幕/操作应用交给 DSH 内置 CUA**，**角色形象/表情交给 pet-whale**，**语音合成/识别交给 dsh-tts**。`dsh-windows` 只负责把它们连起来，并维护主动发言/语音触发的策略与共享记忆。

兼容性：`engines.dsh` 同时支持 DSH 0.3.x 与 0.4.x（`^0.3.0-rc.1 || ^0.4.0-rc.1`）。工作区目录读取已适配 DSH 0.4 的 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`，旧版回退 `workspace.path`。

## 会话存储（两种模式）

| 模式 | 会话存储 | 入口 | 插件做什么 |
| --- | --- | --- | --- |
| **文字聊天** | 用户**当前 DSH 会话**（原始 session log），插件不复制、不改写 | 用户直接在 DSH 聊天框输入 | 主 Agent 本身可用 CUA 看屏幕/操作；需要出声或表情时调用 `companion_emit`；需要回看语音记忆时调用 `companion_recent` |
| **语音对话** | 独立持久会话 `windows-companion-voice`（DSH session store 保存，可恢复），创建后挂载到设置里 `companionWorkspace` 指定的 DSH 工作区（默认「电脑陪伴」），标题为「电脑陪伴 · 语音」；旧会话不会被复用或改动 | 麦克风 VAD → dsh-tts ASR → 插件唤醒隐藏会话 | 隐藏会话拥有 CUA/工具；它看屏幕、回复并调用 `companion_emit` |

两种模式共享 `~/.dsh/dsh-windows/companion-events.jsonl` 的轻量事件记忆（语音转写摘要、说过的台词、情绪、时间），**不复制完整聊天记录、不保存截图**。

## 组件分工

- **dsh-windows**：**快速陪看观察层**（主动发言开启时：定时截屏 + 同刻滚动声音摘要/音量能量与趋势 → 快速多模态模型 → 值得才 `companion_emit`；静态画面跳过模型调用）、**语音快速直答**（实时截图 + 声音上下文直接问快速多模态模型；操作/复杂任务 delegate 给后台任务调度器）、**后台任务调度**（`companion-tasks.json` 持久化 + 官方 `sessionController` prompt/cancel + `session/event` 跟踪工具步骤/CUA 证据，完成后通知语音）、滚动声音上下文、共享事件记忆、配置热读取。
- **CUA**：眼睛和手（看屏幕、读窗口/界面、按需操作应用）；后台任务只走官方 CUA 工具（`cua_run_code` / `cua`）。
- **dsh-tts**：`dshTts` 服务提供朗读、识别、队列与真实播放回执（`playbackState` / `stop`：入队→started→ended/stopped + playedMs），用户开口/退下时能立刻暂停当前音频。
- **pet-whale**：`pet_react` 工具提供表情/动作；`dsh-tts` 朗读时自带 `dsh:speaking` 联动。

## 工具

| 工具 | 说明 |
| --- | --- |
| `companion_emit` | 把台词交给 `dsh-tts` 朗读 + 按 emotion 触发 `pet_react`，并写入共享记忆。隐藏语音会话回复必须调用；文字会话需要出声/表情时也可调用。 |
| `companion_recent` | 读取共享陪伴记忆摘要（默认最近 8 条）+ **最近陪看记录**（画面观察 + 视频/游戏声音转写，按时间排列；内存保留最近 160 条/约 12000 字），用于回答“刚才视频讲了什么/之前发生过什么”。 |
| `companion_memory` | 长期记忆管理（`companion-longterm.json`，最多 400 条）：`list` / `search query` / `remember text [kind=fact|preference]` / `forget id`。长期记忆按当前窗口/话题关键词召回 top 5，注入陪看观察、语音快速回答、隐藏陪伴 Agent 的 prompt；视频播完会把本场 WatchLog 摘要存成一条「共同回忆」；观察模型输出的 `memory` 也会自动沉淀为偏好/印象，重复内容自动合并。 |
| `companion_status` | 查看主动发言、语音监听、隐藏会话、dsh-tts/ASR 可用性、最近发言/语音和错误。 |
| `companion_task` | 后台桌面任务：`dispatch` 异步派发多步操作电脑/看屏任务；`status` 查看任务状态、步骤、官方 CUA 成功/失败证据与结果；`cancel` / `pause` / `resume` / `retry` / `revise` 控制任务。同一时刻只执行一个桌面任务，其余排队。普通聊天不要调用；"退下/安静"只停播报，不取消任务。 |
| `companion_observe` | 手动立即执行一次快速陪看观察（测试用，不改后台间隔）：返回 JSON（scene/activity/notable/speakScore/line/spoke/changeScore），满足评分/冷却/上限会实际 `companion_emit` 发声。 |
| `companion_watch_window` | 听用户命令指定陪看窗口：`list` 列出可见窗口；`set` + `query`（标题或进程名片段，如“媒体播放器”“Chrome”“微信”）持续观察该窗口（被遮挡时优先用 CUA 窗口截图）；`clear` 恢复默认观察当前前台窗口；`status` 查看当前目标。多个匹配会返回候选让用户确认。 |
| `companion_watch_policy` | 查看/动态修改陪看场景策略（持久化到 `companion-watch-policy.json`，也可在设置页用 `watchScenes`/`watchAllowProcesses`/`watchAllowTitles` 修改）：默认 `scenes=["video","game"]`，只陪看视频和游戏，其它办公/聊天/开发/普通网页直接安静待机（不截图、不调模型、不记录、不发言）；`set` 可改 `scenes`（video,game,other）、`allowProcesses`、`allowTitles` 白名单；`reset` 恢复默认。 |
| `companion_set_proactive` | 本次运行临时开关「主动发言」（插件总开关关闭时无效）：开=后台陪看/听电脑声音/主动搭话；关=只保留语音唤醒提问，不后台看/听/不主动说话；持久化在设置页。 |

### 统一的「电脑陪伴」会话

- 隐藏会话 `windows-companion-voice` 的显示标题统一为 **「电脑陪伴」**（保留原 session id，已授权的 CUA 应用不用重授）。
- 插件只把**有意义的节点**以 notice 消息（`source.kind = dsh-windows-companion`, `form = notice`）追加到该会话，**只展示、不触发模型轮次**：
  - `【用户语音】`：麦克风转写
  - `【陪伴说】`：`companion_emit` 朗读的台词（主动搭话、语音回答、文字会话要求发声）
  - `【播放结束】`：识别到视频播完后记录一次
- 逐帧画面观察与电脑声音转写**不再**作为上下文注入写进会话（避免大量“上下文注入”刷屏/膨胀隐藏会话上下文），只保存在 `WatchLog` / `companion-events.jsonl`，供 `companion_recent` 与“刚才视频讲了什么”使用。
- 旧的 `windows-companion` 会话（早期观察测试）不再使用，保留归档不删除。
- 共享记忆 `companion-events.jsonl` / `WatchLog` 仍保留，供模型回顾与 `companion_recent` 查询。
- **播放结束识别**：观察模型输出 `playbackState`（`playing/paused/ended/unknown`，并有画面文字兜底推断）；看到视频播完自动回到片头/停在 0:00，会记录一条 `【播放结束】` 到会话并停止继续记录/点评该静止画面，直到重新开始播放（`playing`）或换目标；状态栏 `watchPlayback.ended` 可查。

## 配置（设置 → 插件 → 插件配置 → 桌面陪伴）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | **插件总开关**：关=完全静默（停止截屏、停止听电脑/游戏声音、停止麦克风监听、不主动说话；`companion_emit` 也不执行） |
| `proactiveEnabled` | `false` | **主动发言开关**（仅在总开关开启时生效）：开=后台截屏 + 听电脑/游戏声音 + 主动搭话；关=不后台截屏、不听电脑声音、不主动说话，但保留**语音唤醒提问**（你说话时实时看当前画面回答） |
| `proactiveIntervalSeconds` | `12` | 快速陪看采样间隔（秒，5~300）：截屏 + 声音摘要一起送快速模型 |
| `screenMaxEdge` | `1280` | 观察截图缩放最长边（像素，640~1920） |
| `sceneChangeIntervalSeconds` | `6` | 画面明显变化/疑似切场景时下一次观察的加速间隔（秒，5~300；不小于 `proactiveIntervalSeconds` 时等同关闭加速） |
| `minSpeakScore` | `70` | 主动开口最低评分（0~100） |
| `minSpeakIntervalSeconds` | `25` | 两次主动发言冷却（秒，10~3600）；采样与开口频率解耦 |
| `maxSpeaksPerHour` | `12` | 每小时最多触发主动检查次数 |
| `quietHours` | `00:00-08:00` | 静默时段 |
| `allowProcesses` | 空 | 允许主动检查的前台进程白名单（留空=不限） |
| `blockedProcesses` | 密码管理器等 | 禁止观察/主动检查的进程黑名单 |
| `companionProvider` / `companionModel` | 空 | 隐藏语音陪伴会话的模型；留空跟随 DSH 默认模型 |
| `persona` | 内置 | 陪伴人设 |
| `voiceDevice` | 空 | 麦克风设备名（留空自动选） |
| `voiceListenEnabled` | `true` | 麦克风聆听开关（独立于主动发言；只在总开关 `enabled` 开启时生效）：开=采集麦克风、待机等唤醒词、支持连续对话；关=完全不采集麦克风、不送 ASR、不响应语音。设置页在总开关关闭或此开关关闭时会自动置灰下级语音选项 |
| `wakeWord` | `小鲸鱼,小金鱼,小京鱼` | 语音唤醒词（逗号分隔多个，默认含同音别名以容忍 ASR 把“小鲸鱼”识别成“小金鱼/小京鱼”）：叫到唤醒词后进入连续对话（之后说话直接提问，不用每次再叫）；说「关闭 / 退下 / 闭嘴 / 别说了 / 不用了 / 安静 / 拜拜」等简短退出词后重新待机，需再次叫唤醒词。**留空 = 不要求唤醒词，任何语音直接当提问**。待机时未命中唤醒词的语音只记入 `lastWakeIgnoredTranscript` 诊断，不进记忆/会话 |
| `voiceMinVoicedMs` | `250` | 送入 ASR 前要求的最短有效发声时长（毫秒）；过滤咳嗽/碰撞等短噪声，减少无意义 ASR 调用；0=不限制 |
| `voiceAwakeTimeoutSeconds` | `60` | 唤醒后连续对话多少秒没有语音就自动回到待机；0=不自动休眠 |
| `watchScenes` | `video,game` | 陪看场景白名单（逗号分隔：`video`/`game`/`other`；留空=不陪看任何场景）。可在设置页直接改，也可用 `companion_watch_policy` 工具 |
| `watchAllowProcesses` | 空 | 陪看额外进程白名单（逗号分隔，如 `Weixin`）；命中后允许观察 |
| `watchAllowTitles` | 空 | 陪看额外窗口标题白名单（逗号分隔）；命中后允许观察 |
| `companionRoot` | 空 | 共享记忆/隐藏会话工作目录（留空=`~/.dsh/dsh-windows`） |
| `companionWorkspace` | `电脑陪伴` | 语音会话挂载到哪个工作区标题；已有同名工作区时沿用其目录（保证 attachSession 的 cwd 校验通过），没有则在该目录创建 |

配置由 `LiveConfig` 热读取 `profiles/<name>/cordis.patch.yml`，设置页保存后立即生效，无需重启插件。

## 行为

### 语音采集与回声消除（Windows）

- Windows 上语音监听默认优先启动包内原生采集程序 `prebuilds/win32-x64/dsh-windows-voice-capture.exe`：用 WASAPI 采集麦克风，同时回采默认扬声器作为参考信号，经 WebRTC AEC3 消掉电脑自己 TTS/其他应用放出的声音，再输出 16kHz 单声道 PCM 给 VAD/ASR。
- 这是一套原生 C++ helper（来源 dsh-orb，MIT；内含 WebRTC AudioProcessing BSD-3-Clause 等运行库，许可见 `THIRD-PARTY-NOTICES.md`）。`companion_status` 里 `micBackend` 为 `wasapi-aec3` 表示 AEC 生效，`micEchoCancellation: true`，`micOutputDevice` 为回采的扬声器名。
- 原生采集缺失、启动失败或用户显式填写了非默认 `voiceDevice` 时，自动回退到 ffmpeg DirectShow 采集（`micBackend: "dshow"`、`micEchoCancellation: false`、`micCaptureNote` 会写原因）；此时由上面的“朗读抑制窗 + 文字回声过滤”兜底，播报期间同样不会把自己的话当用户提问。
- 原生 AEC 生效时，朗读期间麦克风仍保持监听，你可以直接开口打断；残余回声由文字回声过滤兜底。回退 DirectShow（无 AEC）时走半双工抑制窗，朗读期间不收音。
- 原生采集只消掉默认输出设备上的声音；若某个应用单独输出到另一台设备（例如显示器音箱），那台设备不在参考信号里。

### 本地关键词唤醒（sherpa-onnx KWS）

- `wakeWord` 非空且本地模型/原生依赖可用时，待机状态不再把每句话送云端 ASR：采集到的 PCM 先在本地用 sherpa-onnx `KeywordSpotter` 检测唤醒词（默认 `小鲸鱼,小金鱼,小京鱼`，模型来自 `dsh-orb-kws@2026.10.0`，约 9MB，CPU 单线程）。
- 待机时没命中唤醒词的旁人说话/电视声：本地直接丢弃，不写 wav、不调 ASR、不写记忆/会话。命中唤醒词后该句会送往云端 ASR 取问题（或单独叫醒时回「我在，你说。」），并进入连续对话；已唤醒状态下所有语音仍按 VAD 切句送 ASR，直到退出词或 60 秒自动待机。
- 唤醒词转换用 `pinyin-pro`（无调拼音拆声母/韵母），因此不依赖云端 ASR 是否把「小鲸鱼」听成「小金鱼」还是「小京鱼」；模型/依赖不可用或 `wakeWord` 留空时自动回退旧的“全部语音送 ASR + 文本匹配唤醒词”路径。
- `companion_status.localWakeKws` 显示 `{ enabled, phrases, modelDir }` 或 `{ enabled:false, reason }`；`micBackend: "wasapi-aec3"` + `micEchoCancellation: true` 表示 AEC 正常。首次更新后需要让插件管理器安装新增运行时依赖 `sherpa-onnx-node`、`pinyin-pro`、`dsh-orb-kws`。

### 主动发言开启时

每秒协调器只做轻量计时；到 `proactiveIntervalSeconds`（默认 12 秒）且通过静默时段/进程规则、不在朗读时，走**快速陪看回路**：

1. 截主屏一帧（只读感知，PowerShell → PNG 临时文件；同时算 8×8 灰度网格），取**同一时刻截止**的最近 12 秒系统声音 ASR 文字摘要 + 最近 15 秒音量能量（平均/峰值/趋势/能量推测：明显峰值可能音效爆发、整体较响可能持续音乐/战斗音效、很安静），并附带近 15 秒**带时间戳的音量峰值事件**（明显音量峰值，用于对齐画面变化/音效）；
   - **优先 CUA 窗口截图（实验）**：默认观察当前前台窗口；用户通过 `companion_watch_window`（或直接说“看媒体播放器窗口/看 Chrome/看微信”）指定目标后，固定观察该窗口，直到 `clear` 或“看当前前台窗口”恢复默认；Windows 媒体播放器 `Microsoft.Media.Player` / ApplicationFrameHost 标题“媒体播放器”会映射到 CUA appId `Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic`。以隐藏陪伴 Agent 身份直接执行固定 `cua_run_code` 程序（不经 LLM 决策），对目标应用窗口调 `window.getScreenshot()`，可在视频窗口被其他窗口遮挡时截取窗口本身；首次需要在隐藏陪伴会话里授权目标应用；未授权/失败/超时（约 20 秒）自动回退整屏截图，并 60 秒内不重试 CUA；
2. 快照包含**上一帧 + 当前帧**（首次只有当前帧）：上一帧只保留在临时目录供下一轮对比，用完/替换/插件卸载即删，不写共享记忆；画面帧（image attachment）+ 声音文字/能量/事件 + 与上次观察的**画面变化程度**（网格平均差：明显变化/轻微/几乎无）+ 最近几次快速观察时间线 + 最近 10 条记忆作为**同一组同步快照**发给快速多模态模型（不创建隐藏会话、不走 CUA 工具循环，一次模型调用出 JSON：scene/activity/notable/speakScore/line/mood/memory）；模型可对比两帧识别动作/镜头切换/文字弹窗变化；
3. 画面哈希一致或网格几乎无变化（changeScore < 0.01）且声音文字/能量没有新增时跳过这次模型调用（静态画面省延迟/费用）；发现画面明显变化（changeScore ≥ 0.12，疑似切场景/镜头切换）时，下一次观察可提前到 `sceneChangeIntervalSeconds`（默认 6 秒，仍受开口冷却/每小时上限约束）；只有 `speakScore >= minSpeakScore`、有台词、过了 `minSpeakIntervalSeconds` 冷却、未超过每小时上限，才调用 `companion_emit` → dsh-tts 朗读 + pet-whale 表情；
4. 观察结果（含未说出口的台词）追加到共享记忆 `observe` 事件，供语音问答/后续观察参考；
5. **单飞不排队**：`observing` 为 true 时直接跳过本轮采样，旧的观察不会被排队补打；采样间隔与开口冷却分开，采样可以更勤，开口保持克制。
6. 多图兼容：双帧（上一帧+当前帧）调用失败时自动退回单帧再试一次（`lastObserverError` 会记录回退原因）。

### 插件总开关关闭时

- **完全静默**：停止定时截屏、停止系统音频回环、停止麦克风语音监听、不创建/唤醒隐藏陪伴会话、不主动说话；`companion_emit` 不朗读/不写记忆。
- 主 Agent 在当前文字会话里直接调 DSH CUA 看屏幕/操作不受影响。

### 总开关开启、主动发言关闭时（默认）

- 不后台定时截屏、不持续听电脑/游戏声音、不主动搭话、不创建隐藏会话；
- **语音唤醒仍可用**：麦克风 VAD 监听见总开关开启就待命；默认唤醒词「小鲸鱼」——待机时叫到唤醒词进入连续对话（之后说话直接提问，不用每次再叫），说「关闭 / 退下 / 闭嘴 / 别说了 / 不用了 / 安静 / 拜拜」等简短退出词后播放一句确认并回到待机；命中后立刻截当前屏幕一帧，经快速多模态模型回答并朗读，要求操作电脑/复杂任务再回退隐藏 CUA 会话。

### 总开关开启、主动发言开启时

- 自动同时启用：后台陪看截屏 + 系统声音回环 + 麦克风语音监听 + 主动搭话；
- 语音对话：

- 持续麦克风 VAD 切句；用户开始说话时清空 dsh-tts 播放队列（打断）；
- 每句 wav 调 `dshTts.transcribe` 识别并写入共享记忆；
- **语音快速直答（默认）**：转写后立刻截当前屏幕一帧，连同最近 15 秒声音文字、音量能量与趋势、最近一次快速观察、最近 10 条共享记忆、当前后台任务状态 → 快速多模态模型一次调用输出 `{answer, mood, delegate, taskAction}`：
  * `delegate=false`：直接 `companion_emit` 回答，延迟主要是截屏 + 一次模型调用（无 CUA 工具循环）；
  * `delegate=true` 或快速直答失败：交给独立后台任务队列（任务会话 `windows-companion-tasks`），通过官方 `sessionController.prompt({mode:'queue'})` 派发；语音立即回一句确认后继续可听可用，任务完成/失败再通知；
  * `taskAction`：`cancel` / `pause` / `resume` / `retry` / `revise` 直接控制后台任务（由调度器执行）；`none` 为普通对话；
  * 普通语音聊天不再往隐藏会话追加轮次；语音转写记入 `voice` 记忆，回答记入 `emit` 记忆，供后续上下文使用。
  * 快速直答/隐藏会话的 prompt 都附带**最近陪看记录** `watchLog`（画面观察 + 声音转写时间线，末 8000 字），因此问“刚才视频讲了什么”时模型可以基于这段记录总结；但记录只覆盖最近一段（长视频早期内容会被裁掉），重启后内存时间线清空（持久化的 `observe/system` 记忆仍在）。
- **后台任务语义（参考 550W-MOSS-Live 的调度/驱动层）**：取消/暂停/改口时先等官方 `turn/end` 再派发下一条，旧轮迟到正文被静音、不污染新任务；需要审批/回答时用 `sessionController.wait` 标记等待态；仅当宿主没有 `sessionController` 时才回退旧的隐藏会话同步链路。**“退下/安静”只停止播报，不取消后台任务**；只有明确的取消/暂停指令才动任务；
- **播放回执**：新版 dsh-tts 记录浏览器真实播放事件（`started` / `ended` / `stopped` / `error` + `playedMs`），`dsh-windows` 用真实 `speaking` / `endedAt` 判断播报与短尾音窗口（默认 250ms）；旧版 dsh-tts 没有 `playbackState` 时自动回退原估算窗口；
- 回退隐藏会话时 prompt 附带最近 15 秒滚动声音摘要（每行带时间戳）以及**最近一次快速陪看观察**（画面/活动/注意点，明确标注可能稍旧）；无论哪种模式都明确要求：问到“当前画面/现在在干嘛”时必须先用 CUA 看**此刻**的屏幕，不能只凭旧记忆/旧声音摘要/旧观察；
- 画面与声音在同一轮一起给到模型：声音是 prompt 里的文字摘要（不是原始音频），画面是模型调用 CUA 后作为工具结果进入上下文的实时截图/界面；两者**不是严格同步录制**——画面通常比声音摘要晚几秒，prompt 会写明当前时间，并要求画面与声音不一致时以实时屏幕为准、不确定不要编造；
- 画面时间：CUA 返回的图像本身不带时间戳；prompt 要求模型看完屏幕后调用 `companion_now` 记录“画面观察时间”（工具调用时刻，返回本地日期时间），回答里可标注；声音摘要每行时间则是各段转写时间；
- 隐藏会话用 CUA 看屏幕/操作，并调用 `companion_emit` 说出回复。

### 主动发言开启时的系统音频回环（自动一起开启）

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

### 本地可测入口

- `companion_status`：看 `observer.intervalSeconds / sceneChangeIntervalSeconds / lastChangeScore / lastChangeText / nextObservationAt / hasKeptFrame / lastObserverError`、`captureMode`（`cua-window` 或 `screen-fallback`）、`lastCaptureNote`、`cuaCaptureBackoffUntil` 与最近观察结果；
- `companion_observe`：不用等后台 12 秒，手动立即跑一轮「截屏（含上一帧）+ 声音摘要 → 快速模型 → 可能发声」，返回完整 JSON 便于验收；
- 设置页只有两个布尔开关：**插件总开关** 与 **主动发言**；
- 总开关关 → 全部静默；总开关开 + 主动发言关 → 仅语音唤醒/语音问答可用；总开关开 + 主动发言开 → 后台陪看截屏 + 系统声音回环 + 语音监听 + 主动搭话全开；
- `companion_set_proactive({enabled:true/false})` 只切「主动发言」，不会绕过总开关。

## 架构参考（开源思路）

- [Open-LLM-VTuber](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber)：实时语音对话、语音打断（只在真正打断时发 interrupt）、主动发言；重型会话与轻量语音回路分离。
- [Pipecat Interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions)：turn 开始策略统一触发 InterruptionFrame，取消在途 LLM/TTS；不是每个音频片段起一轮回复。
- [LiveKit Agents turn-taking](https://docs.livekit.io/agents/logic/turns/tuning.md)：endpointing 窗口、打断阈值、预生成在最终转写变化时取消、最短连续发言间隔。
- [AIRI core-agent](https://github.com/moeru-ai/airi)：事件驱动语音活动信号 + 规则（speech activity / pause / end judgement）+ 发送队列与 VoiceController 协调。
- [Screenpipe](https://docs.screenpipe.com/meeting-transcription)：系统音频/麦克风分路采集与长时转写落地。

当前实现的是第一 + 第二阶段大部分：**快速陪看回路（上一帧+当前帧 + 声音文字/能量/能量事件 → 快速模型 → 短评）+ 8×8 画面变化检测（静态跳过、明显变化加速）+ 观察时间线 + 语音快速多模态直答（delegate 给重型 CUA 会话做操作）**。后续计划：声音原始片段/情绪/BGM 分类（当前是 ASR 文字 + 能量/趋势/能量推测/峰值事件）、更细的场景变化触发。
