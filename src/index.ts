import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeWindow, listWindows, screenshot } from './windows.js'

function textOutput() {
  return {
    schema: { type: 'string' as const },
    render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
  }
}

export const name = 'dsh-windows'
export const inject = ['tools']

export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'windows_list',
    description: '列出当前可见的 Windows 顶层窗口（标题 + 进程名），用于只读的屏幕感知。',
    parameters: {},
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute: async () => {
      const rows = await listWindows()
      if (rows.length === 0) return '没有可见窗口'
      return rows.map(row => `${row.process} | ${row.title}`).join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'windows_active',
    description: '返回当前前台窗口的标题与进程名。',
    parameters: {},
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute: async () => {
      const win = await activeWindow()
      return win === undefined ? '没有前台窗口' : `${win.process} | ${win.title}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'windows_screenshot',
    description: '截取主屏幕并保存为 PNG，返回文件绝对路径。第一阶段只读，不注入键鼠。',
    parameters: {
      path: { type: 'string', description: '保存路径（可选；缺省写到系统临时目录）' },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    execute: async (args) => {
      const input = args as { path?: string }
      const target = input.path?.trim() !== '' && input.path !== undefined
        ? input.path
        : join(tmpdir(), 'dsh-windows', 'shot-' + Date.now() + '.png')
      return await screenshot(target)
    },
  }))
}
