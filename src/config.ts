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
  /** 陪伴主动观察：允许在频率与静默时段都满足时主动看一眼桌面。 */
  companionEnabled: boolean
  /** 两次主动观察之间的最小间隔（分钟）。 */
  companionMinMinutes: number
  /** 每小时最多主动观察几次。 */
  companionMaxPerHour: number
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
  companionEnabled: z.boolean().default(false)
    .description('陪伴主动观察：允许在频率与静默时段都满足时主动看一眼桌面').volatile(),
  companionMinMinutes: z.natural().default(3)
    .description('两次主动观察之间的最小间隔（分钟，默认 3）').volatile(),
  companionMaxPerHour: z.natural().default(4)
    .description('每小时最多主动观察几次（默认 4）').volatile(),
  companionQuietHours: z.string().default('00:00-08:00')
    .description('主动观察静默时段，如 00:00-08:00（可用逗号分隔多段）；留空=不限').volatile(),
  allowProcesses: z.string().default('')
    .description('窗口进程白名单（逗号分隔，如 wechat.exe, chrome.exe）；留空=只读模式，不限制观察').volatile(),
  allowInput: z.boolean().default(false)
    .description('键鼠输入总开关（当前还没有输入工具，先留着）').volatile(),
})
