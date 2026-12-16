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

## 下一阶段

- [ ] 将共享记忆摘要接入 mnemon 长期记忆（由隐藏会话在 turn 内调用）
- [ ] 文字当前会话自动感知语音摘要（按需注入或提示主 Agent 调 `companion_recent`）
- [ ] 语音流式 ASR / 唤醒词 / 音色选择
- [ ] 虚拟声卡/VoiceMeeter 路由，把 AI 朗读混入游戏麦克风
- [ ] 游戏场景特调（进程/全屏/游戏事件触发）

## Non-goals

- 不自己截屏、不自己读 UIA、不自己实现键鼠输入（交给 DSH CUA）
- 不自己画角色/做桌宠（交给 pet-whale）
- 不自己实现 TTS/ASR（交给 dsh-tts）
- 不复制两份完整会话记录
