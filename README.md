# dsh-windows

DeepSeek Harness 的桌面 AI 陪伴插件（Obeebee 类体验的 MVP 第一版）。

**默认完全静止**：主动发言关闭时不后台截图、不调用模型、不朗读；只有用户/主 Agent 问到并调用 `companion_look` 时，才看当前一帧屏幕并回应。

## 定位

- `dsh-windows`：常驻感知、主动发言决策、陪伴人设、单帧屏幕观察、语音输出、陪伴事件记忆。
- DSH 内置 CUA：真正操作应用（点击/输入/快捷键等），本插件不再自己实现键鼠注入。
- `dsh-pet-whale`：角色形象和桌宠动画（`dsh-tts` 朗读时自动联动说话动作）。
- `dsh-tts`：语音合成与播放。

## 工具

| 工具 | 说明 |
| --- | --- |
| `companion_look` | 看一眼当前屏幕并回应（只截当前一帧；可传 `question` 和 `speak`）。用户问“看看我在干嘛 / 陪我聊聊 / 评价一下”时由主 Agent 调用。 |
| `companion_say` | 让陪伴伙伴通过 `dsh-tts` 朗读一句话。 |
| `companion_status` | 查看主动发言开关、上次观察/发言、模型/语音可用性和最近错误。 |
| `companion_set_proactive` | 本次运行临时开关主动发言（默认关）；持久开关在插件设置页。 |

## 配置（设置 → 插件 → 插件配置 → 桌面陪伴，或 profile `cordis.patch.yml`）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关 |
| `proactiveEnabled` | `false` | **主动发言开关，默认关闭**；关闭时不后台观察、不主动说话 |
| `proactiveIntervalSeconds` | `20` | 主动观察间隔（秒） |
| `minSpeakScore` | `70` | 主动发言最低评分（0-100） |
| `minSpeakIntervalSeconds` | `60` | 两次主动发言最小间隔（秒） |
| `maxSpeaksPerHour` | `12` | 每小时最多主动发言次数 |
| `quietHours` | `00:00-08:00` | 主动发言静默时段 |
| `allowProcesses` | 空 | 允许主动观察的进程白名单（留空=不限） |
| `blockedProcesses` | 常见密码管理器 | 禁止观察的进程黑名单 |
| `companionProvider` / `companionModel` | 空 | 陪伴模型；留空跟随 DSH 默认模型 |
| `persona` | 内置 | 陪伴人设 |
| `voiceEnabled` | `true` | 是否允许用 `dsh-tts` 朗读 |
| `companionRoot` | 空 | 事件记忆目录（留空=`~/.dsh/dsh-windows`） |
| `screenMaxEdge` | `1280` | 截图最长边像素（640~1920） |

## 行为

### 主动发言开启时

按 `proactiveIntervalSeconds` 捕获当前主屏一帧：

1. 前台进程不在白名单或在黑名单 → 跳过；
2. 画面 hash 没变 → 跳过，不调用模型；
3. 调多模态模型观察当前帧，返回结构化 JSON（场景/在做什么/值得注意的点/主动评分/台词/情绪/记忆）；
4. 经静默时段、最低评分、冷却时间、每小时上限判定后才朗读（`dsh-tts`）并记录事件；
5. 事件摘要写入 `companionRoot/companion-events.jsonl`（不保存截图），作为后续提示里的近期上下文。

### 主动发言关闭时（默认）

- 定时器只做一次轻量的配置检查，不截图、不调用模型、不朗读。
- 主 Agent 仍可在用户提问时调用 `companion_look` 看一帧并回答。

## 开发

```bash
npm run build
npm test
```

需要 Windows 10/11 和 PowerShell 5.1+。

## 后续（未在本版）

- 持续麦克风 VAD / 唤醒词 / 语音输入与打断（`src/mic.ts`、`src/vad.ts` 保留为语音阶段基础）；
- 语音命令转交 DSH CUA 执行；
- 把陪伴事件摘要整理进 mnemon 长期记忆；
- 虚拟声卡/VoiceMeeter 路由，让队友听到 AI 语音。
