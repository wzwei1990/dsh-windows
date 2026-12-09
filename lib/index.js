import { defineTool } from '@deepseek-ai/dsh-tools';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeWindow, captureWindow, listWindows, readWindowText, screenshot } from './windows.js';
import { listMicrophones, recordMicrophone } from './audio.js';
import { startMicVad } from './mic.js';
import { askCompanion, ensureCompanionAgent } from './companion.js';
import { Config } from './config.js';
function textOutput() {
    return {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
    };
}
export { Config };
const OBSERVATION_TTL_MS = 5 * 60_000;
const OBSERVATION_MAX = 120;
const observations = [];
const heard = [];
function resultText(value) {
    if (typeof value === 'string')
        return value;
    if (Array.isArray(value))
        return value.map(item => resultText(item)).filter(Boolean).join('\n');
    if (value !== null && typeof value === 'object') {
        const row = value;
        if (typeof row.text === 'string')
            return row.text;
        if (Array.isArray(row.content))
            return resultText(row.content);
    }
    return '';
}
async function transcribe(ctx, path) {
    const registry = ctx.tools;
    if (registry?.execute === undefined)
        throw new Error('宿主没有 tools.execute');
    const result = await registry.execute({
        callId: 'dsh-windows-asr-' + Date.now().toString(36),
        name: 'tts_transcribe',
        arguments: { path },
        signal: new AbortController().signal,
    });
    return resultText(result);
}
function rememberObservation(window, hash, text, path) {
    const now = Date.now();
    observations.push({ at: now, window, hash, text: text.map(line => line.slice(0, 800)), ...(path === undefined ? {} : { path }) });
    while (observations.length > 0 && (observations.length > OBSERVATION_MAX || now - (observations[0]?.at ?? now) > OBSERVATION_TTL_MS)) {
        const dropped = observations.shift();
        if (dropped?.path !== undefined)
            void unlink(dropped.path).catch(() => undefined);
    }
}
/** 清理 dsh-windows 临时目录里超过 10 分钟的截图/音频，避免磁盘堆积。 */
async function pruneMedia() {
    const dir = join(tmpdir(), 'dsh-windows');
    const cutoff = Date.now() - 10 * 60_000;
    try {
        for (const name of await readdir(dir)) {
            const path = join(dir, name);
            try {
                const info = await stat(path);
                if (info.isFile() && info.mtimeMs < cutoff)
                    await unlink(path);
            }
            catch {
                // ignore
            }
        }
    }
    catch {
        // 目录不存在
    }
}
export const name = 'dsh-windows';
export const inject = ['tools'];
/**
 * 配置先按只读方式接收：现有 windows_* 工具的行为不变，
 * 后续陪伴调度 / 进程白名单 / 输入注入再逐项消费这些开关。
 */
function allowList(raw) {
    return raw.split(/[,，;\s]+/).map(item => item.trim().toLowerCase()).filter(item => item !== '');
}
function quietNow(raw, now = new Date()) {
    const minute = now.getHours() * 60 + now.getMinutes();
    for (const part of raw.split(/[,，]/)) {
        const match = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(part.trim());
        if (match === null)
            continue;
        const start = Number(match[1]) * 60 + Number(match[2]);
        const end = Number(match[3]) * 60 + Number(match[4]);
        if (start <= end ? minute >= start && minute < end : minute >= start || minute < end)
            return true;
    }
    return false;
}
function resolveConfig(input) {
    const out = {};
    for (const [key, value] of Object.entries(input)) {
        const ref = value;
        out[key] = typeof ref?.get === 'function' ? ref.get() : value;
    }
    return out;
}
export function apply(ctx, inputConfig) {
    const config = resolveConfig(inputConfig);
    // 观察与“主动搭话”解耦：观察有独立开关，默认关闭；companionEnabled 只管是否开口
    if (config.enabled && config.observeEnabled) {
        const allow = allowList(config.allowProcesses);
        const interval = Math.max(2, Math.min(60, config.companionObserveSeconds)) * 1000;
        let lastHash = '';
        let lastHwnd = 0;
        let observing = false;
        const timer = setInterval(() => {
            if (observing)
                return;
            observing = true;
            void (async () => {
                try {
                    const win = await activeWindow();
                    if (win === undefined)
                        return;
                    if (allow.length > 0 && !allow.includes(win.process.toLowerCase()))
                        return;
                    const path = join(tmpdir(), 'dsh-windows', 'observe-' + Date.now() + '.png');
                    const shot = await captureWindow(win, path);
                    if (win.hwnd === lastHwnd && shot.hash === lastHash)
                        return;
                    lastHwnd = win.hwnd;
                    lastHash = shot.hash;
                    const text = await readWindowText(win, 40);
                    rememberObservation(win, shot.hash, text, shot.path);
                    maybeSpeak(win, text);
                }
                catch {
                    // 观察失败静默；不打断宿主
                }
                finally {
                    observing = false;
                }
            })();
        }, interval);
        timer.unref();
    }
    void pruneMedia();
    const pruneTimer = setInterval(() => { void pruneMedia(); }, 5 * 60_000);
    pruneTimer.unref();
    let companion;
    const companionState = { status: config.companionEnabled ? 'starting' : 'off', detail: '' };
    let lastSpokeAt = 0;
    let spokeHour = -1;
    let spokeThisHour = 0;
    if (config.enabled && config.companionEnabled) {
        void ensureCompanionAgent(ctx, {
            root: config.companionRoot.trim() !== '' ? config.companionRoot : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows'),
            provider: config.companionProvider,
            model: config.companionModel,
            log: message => console.log('[dsh-windows] ' + message),
        }).then(handle => {
            companion = handle;
            if (handle === undefined) {
                companionState.status = 'failed';
                companionState.detail = 'ensureCompanionAgent 返回 undefined（宿主 agents 或默认模型不可用）';
            }
            else {
                companionState.status = 'ready';
                companionState.detail = '';
                companionState.sessionId = handle.sessionId;
                companionState.cwd = handle.cwd;
            }
        }).catch(error => {
            companionState.status = 'error';
            companionState.detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
        });
    }
    const maybeSpeak = (win, text) => {
        if (companion === undefined || !config.companionEnabled)
            return;
        if (quietNow(config.companionQuietHours))
            return;
        const now = Date.now();
        if (now - lastSpokeAt < Math.max(1, config.companionMinMinutes) * 60_000)
            return;
        const hour = new Date(now).getHours();
        if (hour !== spokeHour) {
            spokeHour = hour;
            spokeThisHour = 0;
        }
        if (spokeThisHour >= Math.max(1, config.companionMaxPerHour))
            return;
        lastSpokeAt = now;
        spokeThisHour += 1;
        const context = text.slice(0, 20).join('\n');
        void askCompanion(companion, '你看到：' + win.process + ' | ' + win.title + '\n最近文字：\n' + context + '\n如果此刻值得搭一句话，就用 tts_speak 说一句自然口语；不值得就什么都不要做。不要解释。').catch(() => undefined);
    };
    ctx.tools.register(defineTool({
        name: 'windows_companion_status',
        description: '查看 companion 会话是否创建成功、失败原因、sessionId 和工作区路径。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => JSON.stringify({ ...companionState, companionEnabled: config.companionEnabled }, null, 2),
    }));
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
            if (changed)
                rememberObservation(target, shot.hash, text, shot.path);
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
                    rememberObservation(target, shot.hash, [], shot.path);
                    return JSON.stringify({ window: target, hash: shot.hash, changed: true, path: shot.path, width: shot.width, height: shot.height, text: [] });
                }
                first = false;
                if (shot.hash !== input.sinceHash) {
                    const text = await readWindowText(target, Math.max(1, Math.min(200, input.textLimit ?? 40)));
                    rememberObservation(target, shot.hash, text, shot.path);
                    return JSON.stringify({ window: target, hash: shot.hash, changed: true, path: shot.path, width: shot.width, height: shot.height, text });
                }
                await new Promise(resolve => setTimeout(resolve, 700));
            }
            return JSON.stringify({ window: target, changed: false, hash: input.sinceHash });
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_recent',
        description: '查最近几分钟观察到的窗口文字（滚动记忆）。用户问“刚才 NPC 说了什么/刚才屏幕上是什么”时用它，不要只截当前一帧。',
        parameters: {
            seconds: { type: 'number', description: '回看多少秒（默认 300，最大 300）' },
            window: { type: 'string', description: '只看标题/进程包含该词的窗口（可选）' },
            limit: { type: 'number', description: '最多返回几条（默认 20）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const cutoff = Date.now() - Math.max(1, Math.min(300, input.seconds ?? 300)) * 1000;
            const needle = input.window?.trim().toLowerCase() ?? '';
            const rows = observations
                .filter(item => item.at >= cutoff)
                .filter(item => needle === '' || (item.window.title + ' ' + item.window.process).toLowerCase().includes(needle))
                .slice(-Math.max(1, Math.min(100, input.limit ?? 20)));
            if (rows.length === 0)
                return '最近没有观察记录';
            return rows.map(item => {
                const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false });
                const body = item.text.length === 0 ? '（无文字）' : item.text.join(' / ');
                const frame = item.path === undefined ? '' : '\n截图: ' + item.path;
                return '[' + time + '] ' + item.window.process + ' | ' + item.window.title + '\n' + body + frame;
            }).join('\n\n');
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_listen',
        description: '录一段麦克风（默认 8 秒）到 wav，返回路径；随后用 tts_transcribe 转文字。只录用户说话，不录系统声音。',
        parameters: {
            seconds: { type: 'number', description: '录制秒数（默认 8，最大 60）' },
            path: { type: 'string', description: '保存路径（可选）' },
            device: { type: 'string', description: '麦克风设备名（可选；缺省用第一个）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const target = input.path?.trim() !== '' && input.path !== undefined
                ? input.path
                : join(tmpdir(), 'dsh-windows', 'mic-' + Date.now() + '.wav');
            const result = await recordMicrophone(target, input.seconds ?? 8, input.device);
            return JSON.stringify(result);
        },
    }));
    if (config.enabled && config.micMode === 'vad') {
        void (async () => {
            try {
                const mics = await listMicrophones();
                const device = config.micDevice.trim() !== '' ? config.micDevice : mics.find(name => /麦克风|microphone|realtek/i.test(name)) ?? mics[0];
                if (device === undefined)
                    return;
                const recorder = startMicVad({
                    device,
                    onSegment: (path, ms) => {
                        const entry = { at: Date.now(), path, ms };
                        heard.push(entry);
                        while (heard.length > 30)
                            heard.shift();
                        void transcribe(ctx, path)
                            .then(text => { entry.text = text; })
                            .catch(error => { entry.error = error instanceof Error ? error.message : String(error); });
                    },
                });
                const stop = recorder.stop;
                ctx.onDispose?.(stop);
            }
            catch {
                // 麦克风不可用不拖垮插件
            }
        })();
    }
    ctx.tools.register(defineTool({
        name: 'windows_heard',
        description: '列出最近由连续监听切出的语音片段 wav 路径；用 tts_transcribe 转文字。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => {
            if (heard.length === 0)
                return '最近没有语音片段';
            return heard.map(item => {
                const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false });
                const body = item.text !== undefined && item.text !== '' ? item.text : (item.error !== undefined ? '转写失败: ' + item.error : '转写中…');
                return '[' + time + '] ' + body + '\n' + item.path;
            }).join('\n\n');
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_microphones',
        description: '列出可用麦克风设备名（windows_listen 的 device 参数用）。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => {
            const rows = await listMicrophones();
            return rows.length === 0 ? '没有找到麦克风' : rows.join('\n');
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
