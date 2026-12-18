# Roadmap

## 已完成（编排层重设计）

- [x] 删除自建截图/视觉模型/`companion_look`；屏幕观察与操作全部交给隐藏会话里的 CUA
- [x] 独立持久语音会话 `windows-companion-voice`（DSH session store），与当前文字会话分离
- [x] 共享轻量记忆 `companion-events.jsonl`：语音转写摘要 + companion_emit 台词，不复制完整会话
- [x] `companion_emit` 桥接：dsh-tts 朗读 + pet-whale `pet_react` 表情
- [x] 主动发言默认关闭；开启后经闸门唤醒隐藏会话，由它用 CUA 看屏幕并决定是否开口
- [x] 语音对话默认关闭；开启后麦克风 VAD → dsh-tts ASR → 隐藏会话，用户开口时打断 TTS
- [x] 配置热读取（设置保存立即生效）
- [x] 独立系统音频回环通道（WASAPI loopback）+ 默认关闭开关 `systemAudioListen` + `companion_system_audio` 工具；自动跳过自己的 TTS 回环
- [x] 逻辑修正：主动发言作为后台看/听总开关；主动发言关时完全不采电脑声音（语音唤醒只实时 CUA 看画面）；系统声音改为滚动上下文不再逐段触发模型；语音提问优先打断旧轮次并强制实时 CUA 看画面
- [x] 第一阶段陪看回路：主动发言开启时按 `proactiveIntervalSeconds` 采「画面帧 + 同刻滚动声音摘要 + 音量能量」同步快照 → 快速多模态模型（`ctx.llm.stream` + image attachment）→ JSON 观察/短评 → 评分/冷却/上限通过才 `companion_emit`；单飞跳过不排队；观察记入 `observe` 事件并注入语音问答参考
- [x] 第二阶段（大部分）：音量能量加入趋势；静态画面（哈希一致且声音无新增）跳过模型调用；**语音快速直答**——实时截帧+声音上下文直接问快速多模态模型输出 `{answer,mood,delegate}`，普通问答低延迟直答，需要操作/复杂任务 `delegate=true` 回退隐藏 CUA 会话
- [x] 第三阶段部分：8×8 灰度网格画面变化评分（明显变化疑似切场景时按 `sceneChangeIntervalSeconds` 加速下一次观察；静态/微小变化跳过）；音量能量推测（明显峰值/持续较响/很安静）；最近 8 次快速观察时间线注入 prompt 理解连续剧情
- [x] 第三阶段部分 2：快速观察带上一帧+当前帧双图对比（上一帧仅临时目录保留，下轮替换/卸载删除，不写记忆）；音量峰值事件带时间戳注入提示词（对齐画面变化/音效）
- [x] 陪看回顾：内存 WatchLog 记录画面观察 + 声音转写时间线（最近 160 条/12000 字），`companion_recent` 返回该记录；语音快速直答与隐藏会话 prompt 附带末 8000 字，可回答“刚才视频讲了什么”（长视频早期内容会裁掉，重启清空）
- [x] 统一「电脑陪伴」会话：`windows-companion-voice` 显示标题改为「电脑陪伴」，语音提问/陪伴回答/陪看画面/电脑声音以 notice 记录追加到同一会话（不触发模型轮次）；旧 `windows-companion` 留作归档
- [x] 开关收敛为两个：插件总开关 `enabled` + 主动发言 `proactiveEnabled`。总开关关=全部静默；总开关开+主动发言关=仅保留麦克风语音唤醒提问（实时截屏快速直答，不后台看/听/不主动说话）；两个都开=后台陪看截屏+系统声音回环+语音监听+主动搭话。移除 `voiceListen` / `systemAudioListen` / `voiceFastAnswer` / `companion_voice` / `companion_system_audio` 开关/工具。

## 下一阶段

- [ ] 将共享记忆摘要接入 mnemon 长期记忆（由隐藏会话在 turn 内调用）
- [ ] 文字当前会话自动感知语音摘要（按需注入或提示主 Agent 调 `companion_recent`）
- [ ] 后续：声音原始片段/情绪/BGM 分类（现为 ASR 文字 + 音量能量/趋势/能量推测/峰值事件）；关键帧持久时间线（当前仅保留上一帧临时对比 + 文本观察时间线）
- [ ] 语音流式 ASR / 唤醒词 / 音色选择
- [ ] 虚拟声卡/VoiceMeeter 路由，把 AI 朗读混入游戏麦克风
- [ ] 游戏场景特调（进程/全屏/游戏事件触发）

## Non-goals

- 不自己截屏、不自己读 UIA、不自己实现键鼠输入（交给 DSH CUA）
- 不自己画角色/做桌宠（交给 pet-whale）
- 不自己实现 TTS/ASR（交给 dsh-tts）
- 不复制两份完整会话记录
