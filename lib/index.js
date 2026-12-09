import { defineTool } from '@deepseek-ai/dsh-tools';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeWindow, captureWindow, listWindows, readWindowText, screenshot } from './windows.js';
import { Config } from './config.js';
function textOutput() {
    return {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
    };
}
export { Config };
export const name = 'dsh-windows';
export const inject = ['tools'];
/**
 * 配置先按只读方式接收：现有 windows_* 工具的行为不变，
 * 后续陪伴调度 / 进程白名单 / 输入注入再逐项消费这些开关。
 */
export function apply(ctx, _config) {
    ctx.tools.register(defineTool({
        name: 'windows_list',
        description: '列出当前可见的 Windows 顶层窗口（标题 + 进程名），用于只读的屏幕感知。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => {
            const rows = await listWindows();
            if (rows.length === 0)
                return '没有可见窗口';
            return rows.map(row => `${row.process} | ${row.title}`).join('\n');
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_active',
        description: '返回当前前台窗口的标题与进程名。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => {
            const win = await activeWindow();
            return win === undefined ? '没有前台窗口' : `${win.process} | ${win.title}`;
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_capture',
        description: '截取指定窗口（按标题/进程模糊匹配）或主屏，返回 PNG 路径、尺寸和画面指纹（sha256 前 16 位）。',
        parameters: {
            window: { type: 'string', description: '窗口标题或进程名的一部分；省略=主屏' },
            path: { type: 'string', description: '保存路径（可选）' },
            compareHash: { type: 'string', description: '上一次的 hash；相同则返回 changed=false，不重复送模型' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const target = input.path?.trim() !== '' && input.path !== undefined
                ? input.path
                : join(tmpdir(), 'dsh-windows', 'shot-' + Date.now() + '.png');
            const needle = input.window?.trim() ?? '';
            if (needle === '') {
                const path = await screenshot(target);
                const bytes = await readFile(path);
                const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
                const changed = input.compareHash === undefined || input.compareHash !== hash;
                return JSON.stringify({ path: changed ? path : undefined, hash, changed });
            }
            const rows = await listWindows();
            const lower = needle.toLowerCase();
            const hit = rows.find(row => row.title.toLowerCase().includes(lower) || row.process.toLowerCase().includes(lower));
            if (hit === undefined)
                throw new Error('没有匹配的窗口: ' + needle);
            const result = await captureWindow(hit, target);
            const changed = input.compareHash === undefined || input.compareHash !== result.hash;
            return JSON.stringify({ ...result, path: changed ? result.path : undefined, changed });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_text',
        description: '用 Windows UI Automation 只读指定窗口的控件文字（标题/列表/按钮），不点击不输入。',
        parameters: {
            window: { type: 'string', description: '窗口标题或进程名的一部分；省略=前台窗口' },
            limit: { type: 'number', description: '最多返回多少条（默认 80）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const needle = input.window?.trim() ?? '';
            let target;
            if (needle === '') {
                target = await activeWindow();
            }
            else {
                const lower = needle.toLowerCase();
                target = (await listWindows()).find(row => row.title.toLowerCase().includes(lower) || row.process.toLowerCase().includes(lower));
            }
            if (target === undefined)
                throw new Error('没有匹配的窗口: ' + (needle === '' ? '前台窗口' : needle));
            const lines = await readWindowText(target, Math.max(1, Math.min(300, input.limit ?? 80)));
            return lines.length === 0 ? '没有可读的 UIA 文字' : lines.join('\n');
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_context',
        description: '一次拿到窗口上下文：窗口标题/进程、截图路径、画面 hash、UIA 文字。陪伴聊天/游戏循环优先用它。',
        parameters: {
            window: { type: 'string', description: '窗口标题或进程名的一部分；省略=前台窗口' },
            textLimit: { type: 'number', description: 'UIA 文字最多几条（默认 40）' },
            compareHash: { type: 'string', description: '上一次的 hash；相同则 changed=false' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const needle = input.window?.trim() ?? '';
            const lower = needle.toLowerCase();
            const target = needle === ''
                ? await activeWindow()
                : (await listWindows()).find(row => row.title.toLowerCase().includes(lower) || row.process.toLowerCase().includes(lower));
            if (target === undefined)
                throw new Error('没有匹配的窗口: ' + (needle === '' ? '前台窗口' : needle));
            const path = join(tmpdir(), 'dsh-windows', 'ctx-' + Date.now() + '.png');
            const shot = await captureWindow(target, path);
            const changed = input.compareHash === undefined || input.compareHash !== shot.hash;
            const text = changed
                ? await readWindowText(target, Math.max(1, Math.min(200, input.textLimit ?? 40)))
                : [];
            return JSON.stringify({
                window: target,
                hash: shot.hash,
                changed,
                path: changed ? shot.path : undefined,
                width: shot.width,
                height: shot.height,
                text,
            });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_wait_change',
        description: '等待指定窗口画面变化（默认最多 30 秒）：变化后返回新截图/hash/文字；超时返回 changed=false。',
        parameters: {
            window: { type: 'string', description: '窗口标题或进程名的一部分；省略=前台窗口' },
            sinceHash: { type: 'string', description: '当前 hash；省略则先截一张并立即返回' },
            timeoutMs: { type: 'number', description: '最多等多少毫秒（默认 30000，上限 120000）' },
            textLimit: { type: 'number', description: '变化后 UIA 文字最多几条（默认 40）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const needle = input.window?.trim() ?? '';
            const lower = needle.toLowerCase();
            const target = needle === ''
                ? await activeWindow()
                : (await listWindows()).find(row => row.title.toLowerCase().includes(lower) || row.process.toLowerCase().includes(lower));
            if (target === undefined)
                throw new Error('没有匹配的窗口: ' + (needle === '' ? '前台窗口' : needle));
            const timeout = Math.max(1000, Math.min(120_000, input.timeoutMs ?? 30_000));
            const deadline = Date.now() + timeout;
            let first = true;
            while (Date.now() <= deadline) {
                const path = join(tmpdir(), 'dsh-windows', 'wait-' + Date.now() + '.png');
                const shot = await captureWindow(target, path);
                if (first && input.sinceHash === undefined) {
                    return JSON.stringify({ window: target, hash: shot.hash, changed: true, path: shot.path, width: shot.width, height: shot.height, text: [] });
                }
                first = false;
                if (shot.hash !== input.sinceHash) {
                    const text = await readWindowText(target, Math.max(1, Math.min(200, input.textLimit ?? 40)));
                    return JSON.stringify({ window: target, hash: shot.hash, changed: true, path: shot.path, width: shot.width, height: shot.height, text });
                }
                await new Promise(resolve => setTimeout(resolve, 700));
            }
            return JSON.stringify({ window: target, changed: false, hash: input.sinceHash });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_screenshot',
        description: '截取主屏幕并保存为 PNG，返回文件绝对路径。第一阶段只读，不注入键鼠。',
        parameters: {
            path: { type: 'string', description: '保存路径（可选；缺省写到系统临时目录）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const target = input.path?.trim() !== '' && input.path !== undefined
                ? input.path
                : join(tmpdir(), 'dsh-windows', 'shot-' + Date.now() + '.png');
            return await screenshot(target);
        },
    }));
}
