import { defineTool } from '@deepseek-ai/dsh-tools';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { activeWindow, captureWindow, contactSheet, listWindows, readWindowText, screenshot } from './windows.js';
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
const OBSERVATION_FILE_MAX_BYTES = 2 * 1024 * 1024;
const OBSERVATION_FILE_KEEP = 500;
let compacting = false;
/** observations.jsonl 超过 2MB 时只保留最后 500 行，避免无限增长。 */
async function compactObservations(file) {
    if (compacting)
        return;
    compacting = true;
    try {
        const info = await stat(file);
        if (info.size <= OBSERVATION_FILE_MAX_BYTES)
            return;
        const raw = await readFile(file, 'utf8');
        const lines = raw.split('\n').filter(line => line.trim() !== '').slice(-OBSERVATION_FILE_KEEP);
        const tmp = file + '.tmp';
        await writeFile(tmp, lines.join('\n') + '\n', 'utf8');
        await rename(tmp, file);
    }
    catch {
        // 轮转失败不影响观察
    }
    finally {
        compacting = false;
    }
}
const observations = [];
let observationFile;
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
    const entry = { at: now, window, hash, text: text.map(line => line.slice(0, 800)), ...(path === undefined ? {} : { path }) };
    observations.push(entry);
    if (observationFile !== undefined) {
        void mkdir(dirname(observationFile), { recursive: true })
            .then(async () => {
            const file = observationFile;
            await appendFile(file, JSON.stringify(entry) + '\n', 'utf8');
            await compactObservations(file);
        })
            .catch(() => undefined);
    }
    while (observations.length > 0 && (observations.length > OBSERVATION_MAX || now - (observations[0]?.at ?? now) > OBSERVATION_TTL_MS)) {
        const dropped = observations.shift();
        if (dropped?.path !== undefined)
            void unlink(dropped.path).catch(() => undefined);
    }
}
/** 启动时把最近的观察记录读回内存（只取最后 120 条）。 */
async function loadObservations(file) {
    try {
        const raw = await readFile(file, 'utf8');
        const rows = raw.split('\n').filter(line => line.trim() !== '').slice(-120);
        for (const line of rows) {
            try {
                const parsed = JSON.parse(line);
                if (parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.text))
                    observations.push(parsed);
            }
            catch {
                // 跳过坏行
            }
        }
        while (observations.length > OBSERVATION_MAX)
            observations.shift();
        await compactObservations(file);
    }
    catch {
        // 没有历史文件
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
export const inject = ['tools', 'agents', 'workspaceRegistry', 'sessionPersistence', 'agentDefaultModel', 'agentPresets', 'attachments'];
/**
 * 配置先按只读方式接收：现有 windows_* 工具的行为不变，
 * 后续陪伴调度 / 进程白名单 / 输入注入再逐项消费这些开关。
 */
function allowList(raw) {
    return raw.split(/[,，;\s]+/).map(item => item.trim().toLowerCase()).filter(item => item !== '');
}
function compactContext(lines) {
    const useful = lines.filter(line => /^(Document|Text|Edit|ListItem|DataItem|Hyperlink|Table|Group)\s*\|/.test(line));
    const seen = new Set();
    const picked = [];
    for (const line of useful) {
        const text = line.replace(/^[^|]+\|\s*/, '').trim();
        if (text === '' || seen.has(text))
            continue;
        seen.add(text);
        picked.push(text);
        if (picked.length >= 8)
            break;
    }
    const joined = picked.join(' / ');
    return joined.length > 600 ? joined.slice(0, 600) + '…' : joined;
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
async function attachCompanionWorkspace(ctx, cwd, sessionId) {
    const registry = ctx.workspaceRegistry;
    if (registry === undefined)
        return;
    const workspace = (await registry.resolveByPath?.(cwd)) ?? (await registry.create?.(cwd, '电脑陪伴'));
    await workspace?.attachSession?.(sessionId);
}
export function apply(ctx, inputConfig) {
    const config = resolveConfig(inputConfig);
    const disposers = [];
    const root = config.companionRoot.trim() !== '' ? config.companionRoot : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows');
    observationFile = join(root, 'notes', 'observations.jsonl');
    const spaceFile = join(root, 'notes', 'space.json');
    void loadObservations(observationFile);
    if (config.companionSpaceId.trim() === '') {
        void readFile(spaceFile, 'utf8').then(raw => {
            const parsed = JSON.parse(raw);
            if (typeof parsed.id === 'string' && parsed.id !== '')
                config.companionSpaceId = parsed.id;
        }).catch(() => undefined);
    }
    // 观察与“主动搭话”解耦：观察有独立开关，默认关闭；companionEnabled 只管是否开口
    if (config.enabled && config.observeEnabled) {
        const allow = allowList(config.allowProcesses);
        const interval = Math.max(2, Math.min(60, config.companionObserveSeconds)) * 1000;
        let lastHash = '';
        let lastHwnd = 0;
        let observing = false;
        const timer = setInterval(() => {
            if (!config.enabled || !config.observeEnabled)
                return;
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
                    await maybeSpeak(win, text, shot.path);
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
        disposers.push(() => clearInterval(timer));
    }
    void pruneMedia();
    const pruneTimer = setInterval(() => { void pruneMedia(); }, 5 * 60_000);
    pruneTimer.unref();
    disposers.push(() => clearInterval(pruneTimer));
    // 每 6 小时让 companion 合并一次长期记忆（模型在轮内自己 recall/remember）
    const compactTimer = setInterval(() => {
        if (!config.enabled || companion === undefined || !config.companionEnabled || config.companionSpaceId.trim() === '')
            return;
        void askCompanion(companion, '整理长期记忆：用 mnemon_recall 查最近 24 小时 windows-companion 的记忆，合并重复/过时内容，保留偏好和重要事件，用 mnemon_remember 写回 1~3 条；不要记流水账，不要记密码/支付/私聊正文。整理完不用说话。').catch(() => undefined);
    }, 6 * 60 * 60_000);
    compactTimer.unref();
    disposers.push(() => clearInterval(compactTimer));
    let companion;
    let companionStarting;
    const companionState = { status: 'idle', detail: '' };
    let lastSpokeAt = 0;
    let spokeHour = -1;
    let spokeThisHour = 0;
    const ensureCompanion = async () => {
        if (!config.enabled || !config.companionEnabled)
            return undefined;
        if (companion !== undefined)
            return companion;
        if (companionStarting !== undefined)
            return companionStarting;
        companionState.status = 'starting';
        companionStarting = ensureCompanionAgent(ctx, {
            root,
            provider: config.companionProvider,
            model: config.companionModel,
            log: message => console.log('[dsh-windows] ' + message),
        }).then(async (handle) => {
            companion = handle;
            if (handle === undefined) {
                companionState.status = 'failed';
                companionState.detail = 'ensureCompanionAgent 返回 undefined（宿主 agents 或默认模型不可用）';
                return undefined;
            }
            companionState.status = 'ready';
            companionState.sessionId = handle.sessionId;
            companionState.cwd = handle.cwd;
            await attachCompanionWorkspace(ctx, handle.cwd, handle.sessionId).catch(() => undefined);
            return handle;
        }).catch(error => {
            companionState.status = 'error';
            companionState.detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
            return undefined;
        }).finally(() => { companionStarting = undefined; });
        return companionStarting;
    };
    const maybeSpeak = async (win, text, imagePath) => {
        if (!config.enabled || !config.companionEnabled)
            return;
        const handle = await ensureCompanion();
        if (handle === undefined)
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
        const context = compactContext(text);
        const memoryRule = config.companionSpaceId.trim() === ''
            ? '\n本陪伴还没有记忆空间：先调 mnemon_memory_body_create({ name: "windows-companion", description: "Windows 桌面陪伴记忆" })，再调 mnemon_memory_body_update({ memoryBodyId: <返回 id>, active: true })，然后调 windows_set_memory_space({ space_id: <返回 id> })。做完这些再决定要不要说话。'
            : '\n记忆空间：' + config.companionSpaceId + '。开口前如果需要过去的信息，先 mnemon_recall；说完如果出现值得长期记住的事实/偏好，调 mnemon_remember 记 1 条（category=fact 或 preference，importance=3，tags 含 windows-companion）。不要记密码、支付、私聊正文。';
        const prompt = '你看到：' + win.process + ' | ' + win.title + '\n最近文字：\n' + context + memoryRule + '\n如果此刻值得搭一句话，就用 tts_speak 说一句自然口语；不值得就什么都不要做。不要解释。';
        let attachment = imagePath;
        if (config.companionSendImage) {
            const recent = observations.filter(item => item.path !== undefined).slice(-4);
            if (recent.length >= 2) {
                try {
                    const sheet = join(tmpdir(), 'dsh-windows', 'sheet-' + Date.now() + '.png');
                    attachment = await contactSheet(recent.map(item => item.path), sheet, recent.length <= 2 ? 2 : 4, recent.map(item => new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false })));
                }
                catch {
                    attachment = imagePath;
                }
            }
        }
        await askCompanion(handle, prompt, attachment, ctx).catch(() => undefined);
    };
    ctx.tools.register(defineTool({
        name: 'windows_set_memory_space',
        description: '保存 companion 的 mnemon 记忆空间 id（模型创建空间后调用一次），写入 notes/space.json。',
        parameters: {
            space_id: { type: 'string', description: 'mnemon 记忆空间 id' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const id = input.space_id?.trim() ?? '';
            if (id === '')
                throw new Error('space_id 不能为空');
            config.companionSpaceId = id;
            await mkdir(dirname(spaceFile), { recursive: true });
            await writeFile(spaceFile, JSON.stringify({ id }, null, 2) + '\n', 'utf8');
            return '已保存 companion 记忆空间: ' + id;
        },
    }));
    ctx.tools.register(defineTool({
        name: 'windows_companion_start',
        description: '按需创建/恢复 companion 会话并挂到工作区（通常第一次搭话会自动调用，这里用于手动启动）。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async () => {
            await ensureCompanion();
            return JSON.stringify(companionState, null, 2);
        },
    }));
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
                disposers.push(stop);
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
        name: 'windows_contact_sheet',
        description: '把最近 4 张观察截图拼成一张 2×2 联系表，返回路径；一次视觉调用看多帧，省 token。',
        parameters: {
            paths: { type: 'string', description: '逗号分隔的截图路径（可选；省略=最近若干条观察）' },
            layout: { type: 'number', description: '拼图布局：1/2/4/6/9；省略=按帧数自动' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const explicit = input.paths?.split(/[,，]/).map(item => item.trim()).filter(item => item !== '') ?? [];
            const recent = observations.filter(item => item.path !== undefined && existsSync(item.path)).slice(-9);
            const paths = explicit.length > 0 ? explicit.filter(path => existsSync(path)) : recent.map(item => item.path);
            if (paths.length === 0)
                return '最近没有可拼接的截图（截图可能已被清理）';
            const labels = explicit.length > 0 ? undefined : recent.map(item => new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }));
            const layout = [1, 2, 4, 6, 9].includes(input.layout ?? 0) ? input.layout : undefined;
            const out = join(tmpdir(), 'dsh-windows', 'sheet-' + Date.now() + '.png');
            return await contactSheet(paths, out, layout, labels);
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
    const effect = ctx.effect;
    if (effect !== undefined)
        effect(() => () => { for (const dispose of disposers)
            dispose(); });
}
