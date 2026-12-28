/**
 * 桌面任务调度层（2026-12-28，参考 550W-MOSS-Live 的 scheduler/driver 思路，不复用其素材与浏览器池）。
 *
 * 语音问答只负责快速直答或派发后台任务；真正需要多步操作电脑的请求进入这里：
 * - 任务持久化（companion-tasks.json）：状态、进度、工具步骤、CUA 证据、结果/错误；
 * - 通过 DSH 官方 sessionController 的 prompt/cancel/wait 语义驱动独立任务会话；
 * - 订阅 session/event 更新步骤与真实 CUA 结果（tool/call、tool/ptc-dispatch、tool/result）；
 * - 同一时刻只执行一个桌面任务（避免多个任务抢鼠标键盘），其余排队；
 * - “退下/安静”只停播报，不取消后台任务；只有明确取消/暂停/改口才动任务；
 * - 取消/改口后等官方 turn/end 再派发下一条，旧轮迟到的正文全部忽略、不污染新任务。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
export const TASK_SESSION_ID = 'windows-companion-tasks';
const MAX_STEPS = 40;
const MAX_TASKS = 100;
const MAX_RESULT_CHARS = 4000;
export function emptyCuaEvidence() {
    return { requested: 0, succeeded: 0, failed: 0, hasSuccessfulCua: false };
}
function finite(n) {
    return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}
export function truncateText(value, max) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length <= max)
        return text;
    return text.slice(0, Math.max(0, max - 1)) + '…';
}
/** 把 LLM/工具的 content blocks 拼成可读纯文本（跳过 thinking/reasoning）。 */
export function textFromContent(content, max = 2000) {
    if (typeof content === 'string')
        return truncateMaybe(content, max);
    if (!Array.isArray(content))
        return '';
    const parts = [];
    for (const block of content) {
        if (typeof block === 'string') {
            if (block.trim() !== '')
                parts.push(block);
            continue;
        }
        if (block === null || typeof block !== 'object')
            continue;
        const item = block;
        if (item.type !== undefined && item.type !== 'text')
            continue;
        if (item.thinking === true || item.reasoning === true)
            continue;
        if (typeof item.channel === 'string' && /reason|think/i.test(item.channel))
            continue;
        if (typeof item.text === 'string' && item.text.trim() !== '')
            parts.push(item.text);
    }
    return truncateMaybe(parts.join('\n').trim(), max);
}
function truncateMaybe(text, max) {
    if (text.length <= max)
        return text;
    return text.slice(0, Math.max(0, max - 1)) + '…';
}
/** 从事件 data 里提取助手回复正文。兼容当前 data.message.content 与旧测试里的 payload.message.content。 */
export function extractAssistantText(data, max = 4000) {
    if (data === null || typeof data !== 'object')
        return '';
    const obj = data;
    const message = (obj.message ?? obj.payload ?? obj);
    if (message === null || typeof message !== 'object')
        return '';
    const record = message;
    if (Array.isArray(record.content))
        return textFromContent(record.content, max);
    const nested = record.message;
    if (nested !== null && typeof nested === 'object')
        return textFromContent(nested.content, max);
    return '';
}
/** 把工具/权限错误归类并给出下一步（来源：DSH/官方 CUA 的常见错误码）。 */
export function classifyTaskError(error, code) {
    const text = `${code ?? ''} ${error ?? ''}`;
    if (/APP_ACCESS_DENIED|应用.*(未授权|授权)|access.*denied|permission denied/i.test(text)) {
        return { code: 'APP_ACCESS_DENIED', nextStep: '需要在 DSH 里确认该应用的 CUA 授权；确认后可以让我重试这个任务。' };
    }
    if (/SYSTEM_INPUT_DENIED|辅助功能|系统授权|SendInput|无障碍/i.test(text)) {
        return { code: 'SYSTEM_INPUT_DENIED', nextStep: '需要先在系统设置里给桌面控制授予输入/辅助功能权限，然后重试。' };
    }
    if (/PERMISSION_DENIED|not allowed|禁止|拒绝访问|PermissionError/i.test(text)) {
        return { code: 'PERMISSION_DENIED', nextStep: '这次操作被权限拦截了；请在 DSH 里查看授权提示并确认后再重试。' };
    }
    if (/cua.*(not available|unavailable|未启用|不可用)|未找到.*cua/i.test(text)) {
        return { code: 'CUA_UNAVAILABLE', nextStep: '当前没有可用的官方 CUA 桌面控制，请先检查 DSH 的桌面控制/Computer Use 配置。' };
    }
    if (/timeout|timed out|超时|ETIMEDOUT/i.test(text)) {
        return { code: 'TIMEOUT', nextStep: '执行超时了，可以让我重试，或把任务拆小一点。' };
    }
    if (/max.?tokens|token.*limit|输出.*上限/i.test(text)) {
        return { code: 'MAX_TOKENS', nextStep: '模型输出达到上限，可以重试或把要求说得更聚焦。' };
    }
    if (/session\/not-found|session.*not found|会话.*不存在/i.test(text)) {
        return { code: 'SESSION_NOT_FOUND', nextStep: '后台任务会话暂时不可用，可以让我重试。' };
    }
    return { code: 'TASK_ERROR', nextStep: '可以查看错误详情后让我重试。' };
}
/** 根据任务提示词生成短标题。 */
export function makeTaskTitle(prompt, fallback = '桌面任务') {
    const line = String(prompt ?? '')
        .split(/\r?\n/)
        .map(part => part.replace(/^【[^】]*】\s*/, '').trim())
        .find(part => part !== '');
    if (line === undefined)
        return fallback;
    return truncateText(line, 24) || fallback;
}
/** 从事件里挑出用于步骤摘要的参数文本（去掉换行，限长）。 */
export function summarizeToolArgs(name, args) {
    let raw = '';
    if (typeof args === 'string')
        raw = args;
    else {
        try {
            raw = JSON.stringify(args ?? {});
        }
        catch {
            raw = String(args ?? '');
        }
    }
    try {
        const parsed = typeof args === 'string' ? JSON.parse(args) : args;
        if (parsed !== null && typeof parsed === 'object') {
            const preferredKeys = name === 'cua' || name === 'cua_run_code'
                ? ['code', 'description', 'action', 'reason']
                : ['description', 'command', 'path', 'file_path', 'query', 'url', 'question', 'title'];
            for (const key of preferredKeys) {
                const value = parsed[key];
                if (typeof value === 'string' && value.trim() !== '') {
                    raw = value;
                    break;
                }
            }
        }
    }
    catch {
        // 参数不是 JSON 就用原文
    }
    return truncateText(raw, 140);
}
export function describeTool(name) {
    const table = {
        cua: '操作电脑',
        cua_run_code: '运行电脑操作程序',
        read: '读取文件',
        write: '写入文件',
        edit: '编辑文件',
        apply_patch: '修改文件',
        bash: '运行命令',
        ops_bash: '运行命令',
        read_image: '查看图片',
        web_search: '搜索网页',
        web_fetch: '读取网页',
        ask_user_question: '询问用户',
        present: '交付文件',
    };
    return table[name] ?? name;
}
function normalizeStep(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const v = value;
    const id = typeof v.id === 'string' ? v.id : '';
    const name = typeof v.name === 'string' ? v.name : '';
    const status = v.status === 'running' || v.status === 'ok' || v.status === 'error' || v.status === 'cancelled' ? v.status : 'ok';
    if (id === '' || name === '')
        return undefined;
    const kind = v.kind === 'cua' || v.kind === 'job' || v.kind === 'tool' || v.kind === 'other' ? v.kind : 'tool';
    return {
        id, name, kind, status,
        startedAt: finite(v.startedAt) ?? 0,
        ...(finite(v.finishedAt) === undefined ? {} : { finishedAt: finite(v.finishedAt) }),
        ...(typeof v.summary === 'string' ? { summary: v.summary } : {}),
        ...(typeof v.error === 'string' ? { error: v.error } : {}),
    };
}
function normalizeTask(value) {
    if (value === null || typeof value !== 'object')
        return undefined;
    const v = value;
    if (typeof v.id !== 'string' || v.id === '')
        return undefined;
    const status = v.status === 'queued' || v.status === 'running' || v.status === 'waiting' || v.status === 'paused' || v.status === 'completed' || v.status === 'failed' || v.status === 'cancelled'
        ? v.status
        : 'paused';
    const steps = Array.isArray(v.steps)
        ? v.steps.map(normalizeStep).filter((s) => s !== undefined).slice(-MAX_STEPS)
        : [];
    const rawCua = (v.cua !== null && typeof v.cua === 'object' ? v.cua : {});
    const requested = finite(rawCua.requested) ?? 0;
    const succeeded = finite(rawCua.succeeded) ?? 0;
    const failed = finite(rawCua.failed) ?? 0;
    return {
        id: v.id,
        title: typeof v.title === 'string' && v.title.trim() !== '' ? v.title : '桌面任务',
        prompt: typeof v.prompt === 'string' ? v.prompt : '',
        status,
        createdAt: finite(v.createdAt) ?? 0,
        updatedAt: finite(v.updatedAt) ?? finite(v.createdAt) ?? 0,
        ...(finite(v.startedAt) === undefined ? {} : { startedAt: finite(v.startedAt) }),
        ...(finite(v.endedAt) === undefined ? {} : { endedAt: finite(v.endedAt) }),
        attempts: finite(v.attempts) ?? 0,
        ...(typeof v.requestId === 'string' ? { requestId: v.requestId } : {}),
        ...(typeof v.sessionId === 'string' ? { sessionId: v.sessionId } : {}),
        progress: typeof v.progress === 'string' ? v.progress : '',
        steps,
        ...(typeof v.result === 'string' ? { result: v.result } : {}),
        ...(typeof v.error === 'string' ? { error: v.error } : {}),
        ...(typeof v.errorCode === 'string' ? { errorCode: v.errorCode } : {}),
        ...(typeof v.errorNextStep === 'string' ? { errorNextStep: v.errorNextStep } : {}),
        cua: {
            requested, succeeded, failed,
            ...(finite(rawCua.lastCuaAt) === undefined ? {} : { lastCuaAt: finite(rawCua.lastCuaAt) }),
            ...(typeof rawCua.lastTool === 'string' ? { lastTool: rawCua.lastTool } : {}),
            ...(typeof rawCua.lastError === 'string' ? { lastError: rawCua.lastError } : {}),
            hasSuccessfulCua: rawCua.hasSuccessfulCua === true || succeeded > 0,
        },
        ...(typeof v.note === 'string' ? { note: v.note } : {}),
        ...(v.notified === true ? { notified: true } : {}),
        source: v.source === 'tool' ? 'tool' : 'voice',
        ...(v.cancelIntent === 'cancel' || v.cancelIntent === 'pause' || v.cancelIntent === 'revise' ? { cancelIntent: v.cancelIntent } : {}),
        ...(typeof v.pendingRevision === 'string' ? { pendingRevision: v.pendingRevision } : {}),
        ...(Array.isArray(v.revisions) ? { revisions: v.revisions.filter((x) => typeof x === 'string') } : {}),
    };
}
/** 任务持久化：`<companionRoot>/companion-tasks.json`。 */
export class TaskStore {
    file;
    now;
    tasks = [];
    loaded = false;
    constructor(file, now = () => Date.now()) {
        this.file = file;
        this.now = now;
    }
    get path() { return this.file; }
    loadSync() {
        this.loaded = true;
        this.tasks = [];
        if (!existsSync(this.file))
            return;
        try {
            const raw = JSON.parse(readFileSync(this.file, 'utf8'));
            const list = raw !== null && typeof raw === 'object' && Array.isArray(raw.tasks)
                ? raw.tasks
                : Array.isArray(raw) ? raw : [];
            this.tasks = list.map(normalizeTask).filter((t) => t !== undefined).sort((a, b) => a.createdAt - b.createdAt);
        }
        catch {
            // 文件损坏时保留空列表，下一次保存会重写（不删除原文件内容，用户可自行找回）。
            this.tasks = [];
        }
        // 进程重启恢复：运行中的回合已随官方 loop 关闭，不自动重放（避免重复操作电脑）；改成 paused 让用户继续/重试。
        let changed = false;
        for (const task of this.tasks) {
            if (task.status === 'running' || task.status === 'waiting') {
                task.status = 'paused';
                task.cancelIntent = undefined;
                task.endedAt = this.now();
                task.updatedAt = this.now();
                task.note = 'DSH 重启，任务中断；可让我继续或重试。';
                changed = true;
            }
        }
        if (changed)
            this.saveSync();
    }
    ensureLoaded() {
        if (!this.loaded)
            this.loadSync();
    }
    list() {
        this.ensureLoaded();
        return this.tasks.map(task => structuredCloneSafe(task));
    }
    /** 返回内部可变对象（TaskRunner 自己持有引用；谨慎外部修改）。 */
    getMutable(id) {
        this.ensureLoaded();
        return this.tasks.find(task => task.id === id);
    }
    get(id) {
        const task = this.getMutable(id);
        return task === undefined ? undefined : structuredCloneSafe(task);
    }
    add(task) {
        this.ensureLoaded();
        this.tasks.push(task);
        this.tasks.sort((a, b) => a.createdAt - b.createdAt);
        while (this.tasks.length > MAX_TASKS) {
            // 先丢最早的终态任务，保留未完成的。
            const index = this.tasks.findIndex(t => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled');
            if (index < 0 || index >= this.tasks.length - MAX_TASKS)
                this.tasks.shift();
            else
                this.tasks.splice(index, 1);
        }
        this.saveSync();
    }
    saveSync() {
        this.ensureLoaded();
        try {
            mkdirSync(dirname(this.file), { recursive: true });
            const payload = { version: 1, tasks: this.tasks };
            const tmp = this.file + '.tmp-' + process.pid.toString(36);
            writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
            try {
                renameSync(tmp, this.file);
            }
            catch {
                // Windows 上目标被占用时 rename 可能失败：退回直接写并清理临时文件。
                writeFileSync(this.file, JSON.stringify(payload, null, 2), 'utf8');
                try {
                    unlinkSync(tmp);
                }
                catch { /* 忽略 */ }
            }
        }
        catch {
            // 持久化失败不影响内存里的任务调度
        }
    }
}
function structuredCloneSafe(value) {
    try {
        return structuredClone(value);
    }
    catch {
        return JSON.parse(JSON.stringify(value));
    }
}
export class TaskRunner {
    options;
    store;
    sessionId;
    now;
    createId;
    createRequestId;
    cancelWaitMs;
    active = null;
    disposed = false;
    constructor(options) {
        this.options = options;
        this.store = options.store;
        this.sessionId = options.sessionId ?? TASK_SESSION_ID;
        this.now = options.now ?? (() => Date.now());
        this.createId = options.createId ?? (() => 'task-' + this.now().toString(36) + '-' + randomUUID().slice(0, 6));
        this.createRequestId = options.createRequestId ?? (() => randomUUID());
        this.cancelWaitMs = Math.max(100, options.cancelWaitMs ?? 3000);
    }
    /** 插件启动时调用：补启持久化里遗留的 queued 任务。 */
    resumeQueue() {
        // paused/running 不自动重放；queued 是用户之前明确派发但还没轮到执行的，可以继续。
        this.pump();
    }
    dispose() {
        this.disposed = true;
        if (this.active !== null) {
            // 卸载不等回调；上层清理时会取消官方回合（见 cancelForShutdown）。
            this.active.cancelIntent = 'cancel';
        }
    }
    get activeTaskId() {
        return this.active?.taskId ?? null;
    }
    /** 派发一个新任务（排队，异步执行）。 */
    enqueue(input) {
        this.store.ensureLoaded();
        const now = this.now();
        const prompt = input.prompt.trim();
        const task = {
            id: this.createId(),
            title: (input.title?.trim() || makeTaskTitle(prompt)),
            prompt,
            status: 'queued',
            createdAt: now,
            updatedAt: now,
            attempts: 0,
            progress: '排队中',
            steps: [],
            cua: emptyCuaEvidence(),
            source: input.source ?? 'tool',
            ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        };
        if (task.title.length > 40)
            task.title = task.title.slice(0, 39) + '…';
        this.store.add(task);
        this.options.log?.('任务排队：' + task.id + ' ' + task.title);
        const snapshot = structuredCloneSafe(task);
        this.pump();
        return snapshot;
    }
    /** 选择当前要操作的任务：指定 id 优先，否则取活动任务，否则取最近一个未完成任务。 */
    pickTarget(id) {
        this.store.ensureLoaded();
        if (id !== undefined && id.trim() !== '')
            return this.store.getMutable(id.trim());
        if (this.active !== null)
            return this.store.getMutable(this.active.taskId);
        const all = this.store.list().sort((a, b) => b.updatedAt - a.updatedAt);
        return all.find(t => t.status === 'queued') ?? all.find(t => t.status === 'paused') ?? undefined;
    }
    async waitForIdle(active, timeoutMs) {
        let timer;
        const result = await Promise.race([
            active.done.then(() => true),
            new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); timer.unref?.(); }),
        ]);
        if (timer !== undefined)
            clearTimeout(timer);
        return result;
    }
    async cancelTask(id) {
        const task = this.pickTarget(id);
        if (task === undefined)
            return { ok: false, message: '现在没有可以取消的后台任务。' };
        if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
            return { ok: false, message: `任务「${task.title}」已经结束了。`, task: structuredCloneSafe(task) };
        }
        const active = this.active;
        if (active !== null && active.taskId === task.id) {
            active.cancelIntent = 'cancel';
            active.pendingRevision = undefined;
            task.cancelIntent = 'cancel';
            task.pendingRevision = undefined;
            task.updatedAt = this.now();
            this.store.saveSync();
            this.requestCancel(active);
            const settled = await this.waitForIdle(active, this.cancelWaitMs);
            const latest = this.store.get(task.id) ?? task;
            return {
                ok: true,
                message: settled ? `已取消任务「${task.title}」。` : `正在取消任务「${task.title}」，当前步骤会在官方回合结束后停下。`,
                task: latest,
            };
        }
        if (task.status === 'queued' || task.status === 'paused' || task.status === 'waiting') {
            task.status = 'cancelled';
            task.cancelIntent = undefined;
            task.endedAt = this.now();
            task.updatedAt = this.now();
            task.note = '已取消';
            this.store.saveSync();
            this.pump();
            return { ok: true, message: `已取消任务「${task.title}」。`, task: structuredCloneSafe(task) };
        }
        return { ok: false, message: `任务「${task.title}」现在无法取消。`, task: structuredCloneSafe(task) };
    }
    async pauseTask(id) {
        const task = this.pickTarget(id);
        if (task === undefined)
            return { ok: false, message: '现在没有运行中的后台任务。' };
        if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
            return { ok: false, message: `任务「${task.title}」已经结束了。`, task: structuredCloneSafe(task) };
        }
        const active = this.active;
        if (active !== null && active.taskId === task.id) {
            active.cancelIntent = 'pause';
            active.pendingRevision = undefined;
            task.cancelIntent = 'pause';
            task.updatedAt = this.now();
            task.note = '正在暂停…';
            this.store.saveSync();
            this.requestCancel(active);
            const settled = await this.waitForIdle(active, this.cancelWaitMs);
            const latest = this.store.get(task.id) ?? task;
            return {
                ok: true,
                message: settled ? `已暂停任务「${task.title}」。` : `正在暂停任务「${task.title}」，等当前步骤结束。`,
                task: latest,
            };
        }
        if (task.status === 'queued' || task.status === 'waiting') {
            task.status = 'paused';
            task.note = '已暂停';
            task.updatedAt = this.now();
            this.store.saveSync();
            return { ok: true, message: `已暂停任务「${task.title}」。`, task: structuredCloneSafe(task) };
        }
        return { ok: false, message: `任务「${task.title}」现在不在运行。`, task: structuredCloneSafe(task) };
    }
    async reviseTask(id, instruction) {
        const revision = instruction.trim();
        if (revision === '')
            return { ok: false, message: '要改成什么？请说清楚新的要求。' };
        const task = this.pickTarget(id);
        if (task === undefined)
            return { ok: false, message: '现在没有可以修改的后台任务。' };
        const active = this.active;
        if (active !== null && active.taskId === task.id) {
            active.cancelIntent = 'revise';
            active.pendingRevision = revision;
            task.cancelIntent = 'revise';
            task.pendingRevision = revision;
            task.note = '正在按新要求调整…';
            task.updatedAt = this.now();
            this.store.saveSync();
            this.requestCancel(active);
            const settled = await this.waitForIdle(active, this.cancelWaitMs);
            const latest = this.store.get(task.id) ?? task;
            return {
                ok: true,
                message: settled
                    ? `好，已按新要求修改任务「${task.title}」，继续处理。`
                    : `正在修改任务「${task.title}」，当前步骤结束后会按新要求重新执行。`,
                task: latest,
            };
        }
        if (task.status === 'running' || task.status === 'waiting') {
            return { ok: false, message: `任务「${task.title}」正在收尾，请稍后再试。`, task: structuredCloneSafe(task) };
        }
        task.revisions = [...(task.revisions ?? []), revision];
        task.prompt = appendRevision(task.prompt, revision);
        task.status = 'queued';
        task.cancelIntent = undefined;
        task.pendingRevision = undefined;
        task.endedAt = undefined;
        task.error = undefined;
        task.errorCode = undefined;
        task.errorNextStep = undefined;
        task.note = '已按新要求重新排队';
        task.updatedAt = this.now();
        this.store.saveSync();
        this.pump();
        return { ok: true, message: `好，已按新要求修改任务「${task.title}」，重新处理。`, task: structuredCloneSafe(task) };
    }
    async resumeTask(id) {
        const explicit = id === undefined ? undefined : this.store.getMutable(id.trim());
        if (id !== undefined && explicit === undefined)
            return { ok: false, message: '没找到这个任务。' };
        const task = explicit
            ?? this.store.list().sort((a, b) => b.updatedAt - a.updatedAt).map(t => this.store.getMutable(t.id)).find((t) => t?.status === 'paused')
            ?? this.pickTarget();
        if (task === undefined)
            return { ok: false, message: '现在没有暂停中的后台任务。' };
        if (task.status !== 'paused')
            return { ok: false, message: `任务「${task.title}」现在不是暂停状态。`, task: structuredCloneSafe(task) };
        task.status = 'queued';
        task.cancelIntent = undefined;
        task.note = '继续执行';
        task.updatedAt = this.now();
        this.store.saveSync();
        this.pump();
        return { ok: true, message: `好，继续执行任务「${task.title}」。`, task: structuredCloneSafe(task) };
    }
    async retryTask(id) {
        const explicit = id === undefined ? undefined : this.store.getMutable(id.trim());
        if (id !== undefined && explicit === undefined)
            return { ok: false, message: '没找到这个任务。' };
        const task = explicit ?? this.store.list().sort((a, b) => b.updatedAt - a.updatedAt).find(t => t.status === 'failed' || t.status === 'cancelled' || t.status === 'paused');
        if (task === undefined)
            return { ok: false, message: '现在没有需要重试的后台任务。' };
        if (task.status === 'running' || task.status === 'waiting' || task.status === 'queued') {
            return { ok: false, message: `任务「${task.title}」正在排队或执行中。`, task: structuredCloneSafe(task) };
        }
        if (task.status === 'completed')
            return { ok: false, message: `任务「${task.title}」已经完成了。`, task: structuredCloneSafe(task) };
        task.status = 'queued';
        task.cancelIntent = undefined;
        task.pendingRevision = undefined;
        task.endedAt = undefined;
        task.error = undefined;
        task.errorCode = undefined;
        task.errorNextStep = undefined;
        task.result = undefined;
        task.note = '重新尝试';
        task.updatedAt = this.now();
        this.store.saveSync();
        this.pump();
        return { ok: true, message: `好，重新尝试任务「${task.title}」。`, task: structuredCloneSafe(task) };
    }
    /** 插件卸载时取消官方活动回合（不等待回执）。 */
    cancelForShutdown() {
        const active = this.active;
        if (active === null)
            return;
        active.watchAbort?.abort();
        const task = this.store.getMutable(active.taskId);
        if (task !== undefined) {
            task.status = 'paused';
            task.endedAt = this.now();
            task.updatedAt = this.now();
            task.note = 'DSH 关闭，任务中断；可让我继续或重试。';
            task.cancelIntent = undefined;
            this.store.saveSync();
        }
        this.active = null;
        try {
            const controller = this.options.controller();
            controller?.cancel?.({ sessionId: this.sessionId });
        }
        catch { /* 忽略 */ }
        active.resolveDone();
    }
    requestCancel(active) {
        try {
            const controller = this.options.controller();
            controller?.cancel?.({ sessionId: this.sessionId });
        }
        catch (error) {
            this.options.log?.('取消官方回合失败：' + (error instanceof Error ? error.message : String(error)));
        }
    }
    pump() {
        if (this.disposed || this.active !== null)
            return;
        this.store.ensureLoaded();
        const next = this.store.list().filter(t => t.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0];
        if (next === undefined)
            return;
        const mutable = this.store.getMutable(next.id);
        if (mutable !== undefined)
            void this.startTask(mutable);
    }
    async startTask(task) {
        if (this.disposed || this.active !== null)
            return;
        const now = this.now();
        let resolveDone;
        const done = new Promise((resolve) => { resolveDone = resolve; });
        const active = { taskId: task.id, requestId: this.createRequestId(), done, resolveDone };
        this.active = active;
        task.status = 'running';
        task.startedAt = now;
        task.endedAt = undefined;
        task.updatedAt = now;
        task.attempts += 1;
        task.requestId = active.requestId;
        task.sessionId = this.sessionId;
        task.result = undefined;
        task.error = undefined;
        task.errorCode = undefined;
        task.errorNextStep = undefined;
        task.cancelIntent = undefined;
        task.pendingRevision = undefined;
        task.notified = false;
        task.progress = '正在把任务交给执行 Agent…';
        task.steps = [];
        task.cua = emptyCuaEvidence();
        this.store.saveSync();
        this.options.log?.('任务开始：' + task.id + ' ' + task.title);
        const controller = this.options.controller();
        if (controller?.prompt === undefined) {
            this.finalize(active, { kind: 'error', error: 'DSH sessionController 不可用，无法派发后台任务' });
            return;
        }
        try {
            if (this.options.ensureSession !== undefined)
                await this.options.ensureSession(controller, this.sessionId);
            if (this.active !== active)
                return;
            const result = await controller.prompt({
                sessionId: this.sessionId,
                requestId: active.requestId,
                mode: 'queue',
                content: [{ type: 'text', text: task.prompt }],
            }, new AbortController().signal);
            if (result !== null && typeof result === 'object' && result.accepted === false) {
                throw new Error('任务提示词未被官方会话接收');
            }
            if (this.active === active) {
                task.progress = '等待模型开始执行…';
                task.updatedAt = this.now();
                this.store.saveSync();
                if (active.cancelIntent !== undefined)
                    this.requestCancel(active);
            }
        }
        catch (error) {
            if (this.active === active) {
                if (active.cancelIntent !== undefined) {
                    this.finalize(active, { kind: 'aborted' });
                }
                else {
                    this.finalize(active, { kind: 'error', error: error instanceof Error ? error.message : String(error) });
                }
            }
        }
    }
    /** 由插件全局 session/event 监听转发进来。 */
    handleSessionEvent(sessionId, event) {
        if (sessionId !== this.sessionId)
            return;
        const active = this.active;
        if (active === null)
            return;
        if (event === null || typeof event !== 'object')
            return;
        const evt = event;
        const type = String(evt.type ?? '');
        const data = (evt.data ?? evt.payload ?? {});
        const at = finite(evt.time) ?? this.now();
        if (type === 'turn/end') {
            this.finalize(active, data.reason);
            return;
        }
        const task = this.store.getMutable(active.taskId);
        if (task === undefined)
            return;
        // 已请求取消/暂停/改口：旧轮继续吐出的正文和工具进度全部沉默，不再写入任务/播报。
        if (active.cancelIntent !== undefined || task.cancelIntent !== undefined)
            return;
        if (task.status !== 'running' && task.status !== 'waiting')
            return;
        let changed = false;
        if (type === 'turn/start') {
            task.progress = '模型开始执行…';
            this.startWatcher(active);
            changed = true;
        }
        else if (type === 'assistant/message') {
            const text = extractAssistantText(data, MAX_RESULT_CHARS);
            if (text !== '') {
                task.result = text;
                task.progress = '回复：' + truncateText(text, 80);
                changed = true;
            }
        }
        else if (type === 'tool/call') {
            const name = typeof data.name === 'string' ? data.name : 'tool';
            const callId = typeof data.callId === 'string' ? data.callId : 'call-' + String(at);
            const summary = summarizeToolArgs(name, data.arguments);
            this.addStep(task, {
                id: callId,
                name,
                kind: name === 'cua' || name === 'cua_run_code' ? 'cua' : 'tool',
                status: 'running',
                startedAt: at,
                ...(summary === '' ? {} : { summary }),
            });
            task.progress = '正在' + describeTool(name) + (summary === '' ? '…' : '：' + summary);
            task.cua.lastTool = name;
            changed = true;
        }
        else if (type === 'tool/ptc-dispatch-start') {
            const name = typeof data.name === 'string' ? data.name : 'tool';
            const subCallId = typeof data.subCallId === 'string' ? data.subCallId : 'ptc-' + String(at);
            const summary = summarizeToolArgs(name, data.arguments);
            if (name === 'cua' || !task.steps.some(step => step.id === subCallId)) {
                this.addStep(task, {
                    id: subCallId,
                    name,
                    kind: name === 'cua' ? 'cua' : 'tool',
                    status: 'running',
                    startedAt: at,
                    ...(summary === '' ? {} : { summary }),
                });
            }
            task.progress = '正在' + describeTool(name) + (summary === '' ? '…' : '：' + summary);
            changed = true;
        }
        else if (type === 'tool/ptc-dispatch' || type === 'tool/result') {
            const name = typeof data.name === 'string' ? data.name : '';
            const callId = type === 'tool/ptc-dispatch'
                ? (typeof data.subCallId === 'string' ? data.subCallId : '')
                : (typeof data.callId === 'string'
                    ? data.callId
                    : (data.message !== null && typeof data.message === 'object' && typeof data.message.toolCallId === 'string'
                        ? String(data.message.toolCallId)
                        : ''));
            const isError = data.isError === true || (data.message !== null && typeof data.message === 'object' && data.message.isError === true);
            const rawError = data.error !== null && typeof data.error === 'object' ? data.error : undefined;
            const errorText = isError
                ? (typeof data.error === 'string'
                    ? data.error
                    : textFromContent(data.content, 400) || textFromContent(data.message?.content, 400) || String(rawError?.reason ?? rawError?.code ?? '工具执行失败'))
                : undefined;
            const step = task.steps.find(item => item.id === callId);
            const toolName = name !== '' ? name : (step?.name ?? 'tool');
            if (step !== undefined) {
                step.status = isError ? 'error' : 'ok';
                step.finishedAt = at;
                if (errorText !== undefined)
                    step.error = truncateText(errorText, 240);
            }
            else if (callId !== '') {
                this.addStep(task, {
                    id: callId,
                    name: toolName,
                    kind: toolName === 'cua' ? 'cua' : 'tool',
                    status: isError ? 'error' : 'ok',
                    startedAt: at,
                    finishedAt: at,
                    ...(errorText === undefined ? {} : { error: truncateText(errorText, 240) }),
                });
            }
            task.cua.lastTool = toolName;
            if (toolName === 'cua') {
                task.cua.requested += 1;
                task.cua.lastCuaAt = at;
                if (isError) {
                    task.cua.failed += 1;
                    task.cua.lastError = truncateText(errorText ?? 'cua failed', 300);
                    task.note = '官方 CUA 执行失败：' + task.cua.lastError;
                    task.errorCode = classifyTaskError(errorText).code;
                }
                else {
                    task.cua.succeeded += 1;
                    task.cua.hasSuccessfulCua = true;
                    task.note = undefined;
                }
                task.progress = isError ? '电脑操作失败：' + truncateText(errorText ?? '', 80) : '电脑操作已完成';
            }
            else if (isError) {
                task.note = '工具 ' + toolName + ' 失败：' + truncateText(errorText ?? '', 160);
                const classified = classifyTaskError(errorText);
                if (classified.code !== 'TASK_ERROR')
                    task.errorCode = classified.code;
            }
            changed = true;
        }
        else if (type === 'job/registered') {
            const jobId = typeof data.jobId === 'string' ? data.jobId : 'job-' + String(at);
            const label = typeof data.label === 'string' ? data.label : (typeof data.kind === 'string' ? data.kind : '后台作业');
            this.addStep(task, {
                id: jobId,
                name: label,
                kind: 'job',
                status: 'running',
                startedAt: finite(data.startedAt) ?? at,
            });
            task.progress = '后台作业：' + label;
            changed = true;
        }
        else if (type === 'job/settled') {
            const jobId = typeof data.jobId === 'string' ? data.jobId : '';
            const step = task.steps.find(item => item.id === jobId);
            const failed = data.status === 'failed' || data.status === 'killed';
            if (step !== undefined) {
                step.status = failed ? 'error' : 'ok';
                step.finishedAt = finite(data.finishedAt) ?? at;
                if (failed && typeof data.detail === 'string')
                    step.error = truncateText(data.detail, 240);
            }
            task.progress = failed ? '后台作业失败：' + (typeof data.detail === 'string' ? truncateText(data.detail, 60) : '') : '后台作业完成';
            changed = true;
        }
        if (changed) {
            task.updatedAt = this.now();
            this.store.saveSync();
        }
    }
    addStep(task, step) {
        const existing = task.steps.findIndex(item => item.id === step.id);
        if (existing >= 0)
            task.steps[existing] = step;
        else
            task.steps.push(step);
        if (task.steps.length > MAX_STEPS)
            task.steps.splice(0, task.steps.length - MAX_STEPS);
    }
    /**
     * 用官方 sessionController.wait 被动观察等待输入（审批/提问）状态；
     * 只在收到官方 turn/start 后启动，避免在 prompt 进入 inbox 前把初始 idle 误判为完成。
     * 完成仍以官方 turn/end 事件为准；该观察只更新进度/等待态。
     */
    startWatcher(active) {
        if (active.watchStarted === true)
            return;
        active.watchStarted = true;
        const controller = this.options.controller();
        if (typeof controller?.wait !== 'function')
            return;
        const abort = new AbortController();
        active.watchAbort = abort;
        void (async () => {
            while (this.active === active && !abort.signal.aborted) {
                let result;
                try {
                    result = await controller.wait({ sessionId: this.sessionId, timeoutMs: 4000 }, abort.signal);
                }
                catch {
                    if (abort.signal.aborted || this.active !== active)
                        break;
                    await new Promise(resolve => setTimeout(resolve, 500));
                    continue;
                }
                if (this.active !== active || abort.signal.aborted)
                    break;
                const task = this.store.getMutable(active.taskId);
                if (task === undefined)
                    break;
                const reason = result !== null && typeof result === 'object' ? result.reason : undefined;
                if (reason === 'input-required') {
                    if (task.status === 'running' && active.cancelIntent === undefined) {
                        task.status = 'waiting';
                        task.note = '等待你在 DSH 里确认/回答';
                        task.progress = '等待你在 DSH 里确认/回答…';
                        task.updatedAt = this.now();
                        this.store.saveSync();
                    }
                }
                else if (reason === 'idle') {
                    // 正常完成会由 turn/end 收尾；如果暂时只看到 idle，恢复 running 态等待官方事件，不在这里伪造完成。
                    if (task.status === 'waiting' && active.cancelIntent === undefined) {
                        task.status = 'running';
                        task.note = undefined;
                        task.progress = '继续执行…';
                        task.updatedAt = this.now();
                        this.store.saveSync();
                    }
                    break;
                }
            }
        })();
    }
    finalize(active, reason) {
        if (this.active !== active)
            return;
        active.watchAbort?.abort();
        const task = this.store.getMutable(active.taskId);
        this.active = null;
        if (task !== undefined) {
            const now = this.now();
            const intent = active.cancelIntent ?? task.cancelIntent;
            const revision = active.pendingRevision ?? task.pendingRevision;
            if (intent === 'revise' && revision !== undefined && revision.trim() !== '') {
                task.revisions = [...(task.revisions ?? []), revision];
                task.prompt = appendRevision(task.prompt, revision);
                task.status = 'queued';
                task.cancelIntent = undefined;
                task.pendingRevision = undefined;
                task.endedAt = undefined;
                task.error = undefined;
                task.errorCode = undefined;
                task.errorNextStep = undefined;
                task.note = '已按新要求重新排队';
                task.progress = '已按新要求重新排队…';
                task.updatedAt = now;
                this.store.saveSync();
                this.options.log?.('任务改口后重排：' + task.id);
                active.resolveDone();
                if (!this.disposed)
                    this.pump();
                return;
            }
            if (intent === 'pause') {
                task.status = 'paused';
                task.cancelIntent = undefined;
                task.pendingRevision = undefined;
                task.endedAt = now;
                task.note = '已暂停';
                task.progress = '已暂停';
                task.updatedAt = now;
                this.store.saveSync();
                this.options.log?.('任务暂停：' + task.id);
                active.resolveDone();
                if (!this.disposed)
                    this.pump();
                return;
            }
            if (intent === 'cancel') {
                task.status = 'cancelled';
                task.cancelIntent = undefined;
                task.pendingRevision = undefined;
                task.endedAt = now;
                task.note = '已取消';
                task.progress = '已取消';
                task.updatedAt = now;
                this.store.saveSync();
                this.options.log?.('任务取消：' + task.id);
                active.resolveDone();
                if (!this.disposed)
                    this.pump();
                return;
            }
            const reasonObj = reason !== null && typeof reason === 'object' ? reason : {};
            const kind = typeof reasonObj.kind === 'string' ? reasonObj.kind : (typeof reason === 'string' ? reason : 'error');
            let outcome = null;
            if (kind === 'completed') {
                task.status = 'completed';
                task.result = (task.result ?? '').trim() !== '' ? truncateMaybe(task.result.trim(), MAX_RESULT_CHARS) : '任务已完成（模型没有输出文字总结）';
                task.error = undefined;
                task.errorCode = undefined;
                task.errorNextStep = undefined;
                task.progress = '已完成';
                // 有官方 CUA 调用但没有任何一次成功证据时，保留结果但在 note 里明确标注，避免“口头完成”被当成已验证。
                if (task.cua.requested > 0 && !task.cua.hasSuccessfulCua) {
                    task.note = '模型报告完成，但官方 CUA 没有成功回执；请核对实际操作结果。';
                }
                else if (task.steps.length === 0 && /(已经|已).{0,8}(打开|关闭|点击|输入|删除|完成|处理|设置|启动|移动|复制|粘贴|保存|发送)|帮你(打开|关掉|关闭|设置)了/.test(task.result ?? '')) {
                    task.note = '模型只在文字里说完成了，没有调用任何工具/CUA；请核对是否真的执行。';
                }
                outcome = 'completed';
            }
            else if (kind === 'aborted') {
                task.status = 'cancelled';
                task.note = '官方回合被中止';
                task.progress = '已中止';
                task.error = undefined;
                task.errorCode = undefined;
                task.errorNextStep = undefined;
            }
            else if (kind === 'interrupted') {
                task.status = 'failed';
                task.error = '任务被中断（DSH 重启或会话中断）';
                task.errorCode = 'INTERRUPTED';
                task.errorNextStep = '可以让我重试这个任务。';
                task.progress = '已中断';
                outcome = 'failed';
            }
            else if (kind === 'max-tokens') {
                task.status = 'failed';
                task.error = '模型输出达到 token 上限';
                task.errorCode = 'MAX_TOKENS';
                task.errorNextStep = classifyTaskError(undefined, 'MAX_TOKENS').nextStep;
                task.progress = '模型输出达到上限';
                outcome = 'failed';
            }
            else if (kind === 'blocked') {
                task.status = 'failed';
                task.error = '任务被 DSH 官方流程拦截（可能缺少权限或需要人工确认）';
                task.errorCode = 'BLOCKED';
                task.errorNextStep = '请先查看 DSH 会话里的授权/确认提示，处理后再让我重试。';
                task.progress = '被拦截';
                outcome = 'failed';
            }
            else {
                const errObj = reasonObj.error !== null && typeof reasonObj.error === 'object' ? reasonObj.error : {};
                const message = typeof errObj.message === 'string'
                    ? errObj.message
                    : (typeof reasonObj.error === 'string' ? reasonObj.error : (typeof reasonObj.message === 'string' ? reasonObj.message : '模型回合出错（未提供详情）'));
                const code = typeof errObj.code === 'string' ? errObj.code : (typeof reasonObj.code === 'string' ? reasonObj.code : undefined);
                const info = classifyTaskError(message, code);
                task.status = 'failed';
                task.error = truncateMaybe(message, 800);
                task.errorCode = info.code;
                task.errorNextStep = info.nextStep;
                task.progress = '执行失败';
                outcome = 'failed';
            }
            task.cancelIntent = undefined;
            task.pendingRevision = undefined;
            task.endedAt = now;
            task.updatedAt = now;
            if (outcome !== null)
                task.notified = true;
            this.store.saveSync();
            this.options.log?.('任务结束：' + task.id + ' ' + task.status);
            active.resolveDone();
            if (outcome !== null && !this.disposed) {
                const snapshot = structuredCloneSafe(task);
                try {
                    const result = this.options.notify?.(snapshot, outcome);
                    if (result !== undefined && typeof result.catch === 'function') {
                        void result.catch((error) => {
                            this.options.log?.('任务结果通知失败：' + (error instanceof Error ? error.message : String(error)));
                        });
                    }
                }
                catch (error) {
                    this.options.log?.('任务结果通知失败：' + (error instanceof Error ? error.message : String(error)));
                }
            }
            if (!this.disposed)
                this.pump();
        }
        else {
            active.resolveDone();
            if (!this.disposed)
                this.pump();
        }
    }
    /** 给语音快速模型/状态接口用的精简任务摘要。 */
    summary() {
        const all = this.store.list().sort((a, b) => b.updatedAt - a.updatedAt);
        const counts = { queued: 0, running: 0, waiting: 0, paused: 0, completed: 0, failed: 0, cancelled: 0 };
        for (const task of all)
            counts[task.status] += 1;
        const activeTask = this.active === null ? undefined : this.store.get(this.active.taskId);
        return {
            active: activeTask === undefined || activeTask === null
                ? null
                : { id: activeTask.id, title: activeTask.title, status: activeTask.status, progress: activeTask.progress },
            counts,
            tasks: all.slice(0, 8).map(task => ({
                id: task.id,
                title: task.title,
                status: task.status,
                progress: task.progress,
                ...(task.result === undefined ? {} : { result: truncateMaybe(task.result, 300) }),
                ...(task.error === undefined ? {} : { error: truncateMaybe(task.error, 200) }),
                ...(task.note === undefined ? {} : { note: task.note }),
                created_at: task.createdAt,
                updated_at: task.updatedAt,
            })),
        };
    }
}
export function appendRevision(prompt, revision) {
    return prompt.trimEnd() + '\n\n【用户补充 / 修改要求】' + revision.trim() + '\n请以这条新要求为准继续完成任务。';
}
