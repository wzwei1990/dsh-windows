/**
 * dsh-windows 插件配置（schemastery 校验，全部 volatile，可在 Web 设置页实时改）。
 *
 * 这些字段只描述"允不允许、多久一次、对谁生效"，
 * 具体工具实现（windows_*）仍然各自读自己的默认值；apply 先按只读方式接收本配置。
 */

import z from '@deepseek-ai/schemastery'

export interface Config {
  /** 总开关：关掉后桌面观察 / 陪伴不再工作（插件仍加载，随时可开）。 */
  enabled: boolean
  /** 后台观察开关（截图/记录），默认关闭。 */
  observeEnabled: boolean
  /** 允许主动搭话：后台观察独立运行，此开关只控制是否开口。 */
  companionEnabled: boolean
  /** 后台观察间隔（秒）。 */
  companionObserveSeconds: number
  /** companion 工作区根目录；空=~/.dsh/dsh-windows。 */
  companionRoot: string
  /** companion 会话模型（空=DSH 默认）。 */
  companionProvider: string
  companionModel: string
  /** 搭话时是否附当前截图（只当前一帧）。 */
  companionSendImage: boolean
  /** mnemon 记忆空间 id；空=不启用长期记忆。 */
  companionSpaceId: string
  /** 麦克风模式：off / vad（连续监听，检测到说话才录）。 */
  micMode: string
  /** 麦克风设备名；空=自动选。 */
  micDevice: string
  /** 两次主动搭话之间的最小间隔（分钟）。 */
  companionMinMinutes: number
  /** 每小时最多主动搭话几次。 */
  companionMaxPerHour: number
  /** 基础概率：每小时期望搭话次数。 */
  companionRatePerHour: number
  /** 静默时段，如 "00:00-08:00"；留空=不限。 */
  companionQuietHours: string
  /** 窗口进程白名单（逗号分隔）；留空=只读模式，不限制观察。 */
  allowProcesses: string
  /** 键鼠输入总开关；当前还没有输入工具，先留着。 */
  allowInput: boolean
}

export const Config = z.object({
  enabled: z.boolean().default(true)
    .description('总开关：关掉后桌面观察 / 陪伴不再工作（插件仍加载，随时可开）').volatile(),
  observeEnabled: z.boolean().default(false)
    .description('后台观察：允许每 observeSeconds 截图并记录，默认关闭').volatile(),
  companionEnabled: z.boolean().default(false)
    .description('允许主动搭话：后台观察独立运行，此开关只控制是否开口').volatile(),
  companionObserveSeconds: z.natural().default(5)
    .description('后台观察间隔（秒，默认 5，范围 2~60）').volatile(),
  companionRoot: z.string().default('').description('companion 工作区根目录（空=~/.dsh/dsh-windows）').volatile(),
  companionProvider: z.string().default('').description('companion 会话 provider（空=DSH 默认）').volatile(),
  companionModel: z.string().default('').description('companion 会话 model（空=DSH 默认）').volatile(),
  companionSendImage: z.boolean().default(false).description('搭话时附当前一帧截图（默认关，省 token）').volatile(),
  companionSpaceId: z.string().default('').description('mnemon 记忆空间 id（空=不启用长期记忆）').volatile(),
  micMode: z.union([z.const('off'), z.const('vad')]).default('off')
    .description('麦克风：off 关闭 / vad 连续监听（检测到说话才录）').volatile(),
  micDevice: z.string().default('')
    .description('麦克风设备名（留空自动选）').volatile(),
  companionMinMinutes: z.natural().default(3)
    .description('两次主动搭话之间的最小间隔（分钟，默认 3）').volatile(),
  companionMaxPerHour: z.natural().default(4)
    .description('每小时最多主动搭话几次（默认 4）').volatile(),
  companionRatePerHour: z.number().default(2)
    .description('基础概率 λ：每小时期望搭话次数（默认 2）').volatile(),
  companionQuietHours: z.string().default('00:00-08:00')
    .description('主动搭话静默时段，如 00:00-08:00（可用逗号分隔多段）；留空=不限').volatile(),
  allowProcesses: z.string().default('')
    .description('窗口进程白名单（逗号分隔，如 wechat.exe, chrome.exe）；留空=只读模式，不限制观察').volatile(),
  allowInput: z.boolean().default(false)
    .description('键鼠输入总开关（当前还没有输入工具，先留着）').volatile(),
})
