/**
 * dsh-windows：桌面 AI 陪伴插件（Obeebee 类体验的 MVP 版）。
 *
 * 定位：常驻感知 + 主动发言 + 语音输出 + 记忆；真正的键鼠操作交给 DSH 内置 CUA。
 * 默认主动发言关闭：不问就保持静止，不后台截图、不调用模型、不朗读；
 * 用户/主 Agent 调 companion_look 时才看一帧并回应。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { tmpdir } from 'node:os';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, DEFAULT_CONFIG } from './config.js';
import { captureScreenContext } from './screen.js';
import { analyzeScreen, resolveModelSelection, resolveTts, speakText, } from './companion.js';
import { decideProactive, processAllowed, quietNow } from './decision.js';
import { MemoryStore } from './memory.js';
export { Config };
function textOutput() {
    return {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
    };
}
function clamp(value, min, max) {
    if (!Number.isFinite(value))
        return min;
    return Math.max(min, Math.min(max, value));
}
function resolveConfig(input) {
    const merged = { ...DEFAULT_CONFIG };
    const source = input;
    for (const key of Object.keys(DEFAULT_CONFIG)) {
        const raw = source[key];
        const ref = raw;
        const value = typeof ref?.get === 'function' ? ref.get() : raw;
        if (value !== undefined && value !== null)
            merged[key] = value;
    }
    return merged;
}
export const name = 'dsh-windows';
export const inject = ['tools', 'llm', 'agentDefaultModel', 'attachments'];
export function apply(ctx, inputConfig) {
    const cfg = resolveConfig((inputConfig ?? {}));
    const root = cfg.companionRoot.trim() !== ''
        ? cfg.companionRoot.trim()
        : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows');
    const memory = new MemoryStore(root);
    void memory.load();
    let disposed = false;
    let runtimeProactive;
    let checking = false;
    let abortController;
    let lastCheckAt = 0;
    let lastSpokeAt = 0;
    let speakTimes = [];
    let lastHash = '';
    let lastError = '';
    let lastObservation;
    const disposers = [];
    const host = ctx;
    const effectiveProactive = () => cfg.enabled && (runtimeProactive ?? cfg.proactiveEnabled);
    const modelConfig = () => ({
        provider: cfg.companionProvider,
        model: cfg.companionModel,
        persona: cfg.persona,
    });
    const nextShotPath = () => join(tmpdir(), 'dsh-windows', 'companion-' + Date.now() + '.png');
    const record = (obs, kind, spoke) => {
        const entry = {
            at: obs.at,
            kind,
            process: obs.window.process,
            title: obs.window.title,
            scene: obs.scene,
            activity: obs.activity,
            notable: obs.notable,
            line: obs.line,
            mood: obs.mood,
            memory: obs.memory,
            spoke,
        };
        void memory.append(entry);
    };
    const lookNow = async (question, signal) => {
        const screen = await captureScreenContext(nextShotPath(), cfg.screenMaxEdge);
        const obs = await analyzeScreen(host, modelConfig(), screen, {
            ...(question === undefined || question.trim() === '' ? {} : { question }),
            recentSummary: memory.summary(6),
            ...(signal === undefined ? {} : { signal }),
        });
        lastObservation = obs;
        lastHash = screen.hash;
        lastError = '';
        record(obs, 'look', false);
        return obs;
    };
    const tick = async () => {
        if (disposed || checking)
            return;
        if (!cfg.enabled || !effectiveProactive())
            return;
        const now = Date.now();
        const interval = clamp(cfg.proactiveIntervalSeconds, 5, 300) * 1000;
        if (lastCheckAt !== 0 && now - lastCheckAt < interval)
            return;
        lastCheckAt = now;
        if (quietNow(cfg.quietHours, new Date(now)))
            return;
        if (lastSpokeAt > 0 && now - lastSpokeAt < clamp(cfg.minSpeakIntervalSeconds, 10, 3600) * 1000)
            return;
        const hourAgo = now - 60 * 60 * 1000;
        speakTimes = speakTimes.filter(at => at > hourAgo);
        if (speakTimes.length >= Math.max(1, Math.floor(cfg.maxSpeaksPerHour)))
            return;
        checking = true;
        abortController = new AbortController();
        let shotPath;
        try {
            const screen = await captureScreenContext(nextShotPath(), cfg.screenMaxEdge);
            shotPath = screen.path;
            if (!processAllowed(screen.process, cfg.allowProcesses, cfg.blockedProcesses))
                return;
            if (screen.hash === lastHash)
                return;
            const obs = await analyzeScreen(host, modelConfig(), screen, {
                recentSummary: memory.summary(6),
                signal: abortController.signal,
            });
            shotPath = undefined;
            lastObservation = obs;
            lastHash = screen.hash;
            lastError = '';
            const decision = decideProactive(obs, { lastSpokeAt, speakTimes }, {
                proactiveEnabled: effectiveProactive(),
                minSpeakScore: cfg.minSpeakScore,
                minSpeakIntervalSeconds: cfg.minSpeakIntervalSeconds,
                maxSpeaksPerHour: cfg.maxSpeaksPerHour,
                quietHours: cfg.quietHours,
                allowProcesses: cfg.allowProcesses,
                blockedProcesses: cfg.blockedProcesses,
            }, Date.now());
            let spoke = false;
            if (decision.speak && cfg.voiceEnabled) {
                const result = await speakText(ctx, obs.line);
                if (result.ok) {
                    spoke = true;
                    lastSpokeAt = Date.now();
                    speakTimes.push(lastSpokeAt);
                }
                else {
                    lastError = result.message;
                }
            }
            record(obs, 'proactive', spoke);
        }
        catch (error) {
            if (!disposed)
                lastError = error instanceof Error ? error.message : String(error);
        }
        finally {
            if (shotPath !== undefined)
                await unlink(shotPath).catch(() => undefined);
            checking = false;
            abortController = undefined;
        }
    };
    const status = () => {
        let model = null;
        try {
            model = resolveModelSelection({ provider: cfg.companionProvider, model: cfg.companionModel }, host);
        }
        catch {
            model = null;
        }
        return {
            enabled: cfg.enabled,
            proactiveEnabled: cfg.proactiveEnabled,
            proactiveOverride: runtimeProactive ?? null,
            proactiveEffective: effectiveProactive(),
            voiceEnabled: cfg.voiceEnabled,
            ttsAvailable: resolveTts(ctx) !== undefined,
            model,
            lastCheckAt: lastCheckAt === 0 ? null : lastCheckAt,
            lastSpokeAt: lastSpokeAt === 0 ? null : lastSpokeAt,
            lastError: lastError === '' ? null : lastError,
            memoryEntries: memory.entries.length,
            lastObservation: lastObservation === undefined
                ? null
                : {
                    at: lastObservation.at,
                    hash: lastObservation.hash,
                    window: lastObservation.window,
                    scene: lastObservation.scene,
                    activity: lastObservation.activity,
                    notable: lastObservation.notable,
                    speakScore: lastObservation.speakScore,
                    line: lastObservation.line,
                    mood: lastObservation.mood,
                },
        };
    };
    const register = (tool) => {
        const dispose = ctx.tools.register(tool);
        if (typeof dispose === 'function')
            disposers.push(dispose);
    };
    register(defineTool({
        name: 'companion_look',
        description: '让桌面陪伴伙伴看一眼当前屏幕并回应。用户问“看看我在干嘛/陪我聊会儿/评价一下刚才的操作/你看到了什么”时调用。只截当前一帧，不后台观察；主动发言关闭时插件保持静止，只有调用它才会看和说。',
        parameters: {
            question: { type: 'string', description: '用户的问题或想聊的话题（可选；不传则让伙伴自行决定要不要说点什么）' },
            speak: { type: 'boolean', description: '是否让 dsh-tts 朗读回复（默认 false；需要用户希望听到声音时传 true）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            if (!cfg.enabled)
                return '桌面陪伴插件当前在设置里被关闭（enabled=false），请先在设置中启用。';
            try {
                const obs = await lookNow(input.question);
                const lines = [];
                if (obs.scene !== '')
                    lines.push('画面：' + obs.scene);
                if (obs.activity !== '')
                    lines.push('在做什么：' + obs.activity);
                if (obs.notable !== '')
                    lines.push('值得注意：' + obs.notable);
                lines.push('回复：' + (obs.line === '' ? '（这次没有想说的）' : obs.line));
                lines.push('情绪：' + obs.mood);
                if (input.speak === true) {
                    if (!cfg.voiceEnabled)
                        lines.push('语音：设置里已关闭朗读（voiceEnabled=false）');
                    else if (obs.line !== '')
                        lines.push('语音：' + (await speakText(ctx, obs.line)).message);
                }
                return lines.join('\n');
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                lastError = message;
                return '观望失败：' + message;
            }
        },
    }));
    register(defineTool({
        name: 'companion_say',
        description: '让陪伴伙伴通过 dsh-tts 朗读一句话（会触发桌宠说话动作）。用于用户要求“用声音说/念给我听”。',
        parameters: {
            text: { type: 'string', required: true, description: '要朗读的文本' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            if (!cfg.enabled)
                return '桌面陪伴插件当前在设置里被关闭（enabled=false），请先在设置中启用。';
            if (!cfg.voiceEnabled)
                return '设置里已关闭朗读（voiceEnabled=false）。';
            const result = await speakText(ctx, input.text);
            return result.message + '\n文本：' + input.text;
        },
    }));
    register(defineTool({
        name: 'companion_status',
        description: '查看桌面陪伴状态：主动发言是否开启、上次观察/发言、模型和语音是否可用、最近错误。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => JSON.stringify(status(), null, 2),
    }));
    register(defineTool({
        name: 'companion_set_proactive',
        description: '本次运行临时开关主动发言（默认关闭）。开启后会在后台按间隔观察屏幕并在值得时主动说话；关闭后保持静止。持久化请到插件设置页修改“主动发言”并保存。',
        parameters: {
            enabled: { type: 'boolean', required: true, description: 'true=开启主动发言，false=关闭（默认关闭）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            runtimeProactive = input.enabled === true;
            if (!runtimeProactive)
                abortController?.abort();
            const lines = [
                '主动发言临时开关：' + (runtimeProactive ? '开' : '关'),
                '当前生效：' + (effectiveProactive() ? '开' : '关') + (cfg.enabled ? '' : '（插件总开关 enabled=false）'),
                '持久化请到设置页改“主动发言”后保存。',
            ];
            return lines.join('\n');
        },
    }));
    // 每秒只做一次轻量检查；主动发言关闭时立即返回，不碰屏幕、不调模型、不出声。
    const housekeeping = setInterval(() => { void tick(); }, 1000);
    const timer = housekeeping;
    if (typeof timer.unref === 'function')
        timer.unref();
    const cleanup = () => {
        if (disposed)
            return;
        disposed = true;
        clearInterval(housekeeping);
        abortController?.abort();
        for (const dispose of disposers.splice(0)) {
            try {
                dispose();
            }
            catch { /* 忽略卸载异常 */ }
        }
    };
    const effect = ctx.effect;
    if (typeof effect === 'function') {
        effect(() => cleanup);
    }
    else {
        const onDispose = ctx.onDispose;
        if (typeof onDispose === 'function')
            onDispose(cleanup);
    }
}
