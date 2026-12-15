/**
 * dsh-windows：桌面 AI 陪伴编排层。
 *
 * 不重复建设：
 * - 看屏幕 / 操作应用 → DSH 内置 CUA（隐藏 companion 会话内调用）
 * - 角色形象与表情 → pet-whale（通过 pet_react 工具）
 * - 语音合成 / 识别 → dsh-tts（dshTts 服务）
 *
 * 会话存储分两种：
 * 1. 当前会话文字聊天：留在用户当前 DSH 会话，插件不截走也不复制；
 * 2. 语音/主动陪伴：独立持久会话 windows-companion-voice（DSH session store 保存），
 *    插件只负责触发；两种模式共享 companion-events.jsonl 轻量事件记忆。
 *
 * 主动发言与语音监听默认关闭；关闭时保持静止。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, resolveConfig } from './config.js';
import { LiveConfig } from './liveconfig.js';
import { startMicVad } from './mic.js';
import { activeProcessName } from './wininfo.js';
import { buildProactivePrompt, buildVoicePrompt, clearTts, ensureCompanionAgent, resolveTts, sendCompanionPrompt, speakText, transcribeAudio, VOICE_SESSION_ID, } from './companion.js';
import { canTriggerProactive, processAllowed } from './decision.js';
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
const EMOTION_MAP = {
    happy: 'celebrate',
    excited: 'celebrate',
    celebrate: 'celebrate',
    think: 'think',
    worried: 'think',
    concerned: 'error',
    sad: 'error',
    angry: 'error',
    surprised: 'think',
    shy: 'shy',
    idle: 'idle',
    working: 'working',
    wait: 'wait',
    sleep: 'sleep',
    wake: 'wake',
};
function petEmotion(raw) {
    if (raw === undefined || raw.trim() === '')
        return undefined;
    return EMOTION_MAP[raw.trim().toLowerCase()] ?? 'idle';
}
export const name = 'dsh-windows';
export const inject = ['tools', 'agents', 'agentDefaultModel', 'agentPresets', 'sessionPersistence', 'workspaceRegistry', 'sessionTitle'];
export function apply(ctx, inputConfig) {
    const initial = resolveConfig(inputConfig ?? {});
    const liveConfig = new LiveConfig(initial);
    const current = () => liveConfig.get();
    const root = initial.companionRoot.trim() !== ''
        ? initial.companionRoot.trim()
        : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows');
    const memory = new MemoryStore(root);
    void memory.load();
    let disposed = false;
    let runtimeProactive;
    let runtimeVoiceListen;
    let proactiveChecking = false;
    let voiceHandle;
    let voiceHandleStarting;
    let voiceListener;
    let voiceListenerDevice = '';
    let voiceChain = Promise.resolve();
    let lastProactiveAt = 0;
    let lastSpokeAt = 0;
    let lastError = '';
    let lastVoiceTranscript = '';
    let lastVoiceAt = 0;
    let proactiveAttempts = [];
    let spokeTimes = [];
    const disposers = [];
    const effectiveProactive = () => {
        const cfg = current();
        return cfg.enabled && (runtimeProactive ?? cfg.proactiveEnabled);
    };
    const effectiveVoiceListen = () => {
        const cfg = current();
        return cfg.enabled && (runtimeVoiceListen ?? cfg.voiceListen);
    };
    const logError = (message) => { lastError = message; };
    const ensureVoiceAgent = async () => {
        if (voiceHandle !== undefined)
            return voiceHandle;
        if (voiceHandleStarting !== undefined)
            return voiceHandleStarting;
        const cfg = current();
        voiceHandleStarting = ensureCompanionAgent(ctx, {
            root,
            provider: cfg.companionProvider,
            model: cfg.companionModel,
            workspaceTitle: cfg.companionWorkspace,
            log: message => logError(message),
        }).then(handle => {
            if (handle !== undefined)
                voiceHandle = handle;
            return handle;
        }).catch((error) => {
            logError('创建语音陪伴会话失败：' + (error instanceof Error ? error.message : String(error)));
            return undefined;
        }).finally(() => { voiceHandleStarting = undefined; });
        return voiceHandleStarting;
    };
    const callPetReact = async (emotion, text) => {
        if (emotion === undefined)
            return;
        const tools = ctx.tools;
        if (tools?.execute === undefined)
            return;
        try {
            await tools.execute({
                calls: [{
                        type: 'tool-call',
                        id: 'companion-react-' + Date.now().toString(36),
                        name: 'pet_react',
                        arguments: JSON.stringify({ emotion, ...(text.trim() === '' ? {} : { text: text.slice(0, 80) }) }),
                    }],
                signal: new AbortController().signal,
            });
        }
        catch {
            // pet-whale 未安装或执行失败不影响朗读
        }
    };
    const emit = async (input) => {
        const cfg = current();
        const text = input.text.trim();
        const emotion = petEmotion(input.emotion);
        let spoke = false;
        let message = '未朗读（语音已关闭）';
        if (cfg.voiceEnabled && text !== '') {
            const result = await speakText(ctx, text);
            spoke = result.ok;
            message = result.message;
            if (spoke) {
                lastSpokeAt = Date.now();
                spokeTimes.push(lastSpokeAt);
            }
        }
        if (emotion !== undefined)
            await callPetReact(emotion, text);
        if (text !== '') {
            const entry = {
                at: Date.now(),
                kind: 'emit',
                line: text,
                ...(emotion === undefined ? {} : { mood: emotion }),
                spoke,
            };
            await memory.append(entry);
        }
        return { text, ...(emotion === undefined ? {} : { emotion }), spoke, message };
    };
    const handleVoiceSegment = (path, ms) => {
        voiceChain = voiceChain.then(async () => {
            try {
                const cfg = current();
                if (!cfg.enabled || !effectiveVoiceListen())
                    return;
                const transcript = await transcribeAudio(ctx, path);
                if (transcript === '')
                    return;
                lastVoiceTranscript = transcript;
                lastVoiceAt = Date.now();
                const voiceEntry = {
                    at: lastVoiceAt,
                    kind: 'voice',
                    activity: '语音：' + transcript.slice(0, 400),
                    transcript: transcript.slice(0, 800),
                    line: '',
                };
                void memory.append(voiceEntry);
                const handle = await ensureVoiceAgent();
                if (handle === undefined)
                    return;
                await sendCompanionPrompt(handle, buildVoicePrompt({
                    persona: cfg.persona,
                    transcript,
                    memorySummary: memory.summary(8),
                }));
                lastError = '';
            }
            catch (error) {
                if (!disposed)
                    logError('语音处理失败：' + (error instanceof Error ? error.message : String(error)));
            }
            finally {
                await unlink(path).catch(() => undefined);
            }
        }).catch(() => undefined);
    };
    const startVoiceListener = (device) => {
        if (voiceListener !== undefined)
            return;
        voiceListener = startMicVad({
            ...(device.trim() === '' ? {} : { device: device.trim() }),
            onSpeechStart: () => { clearTts(ctx); },
            onSegment: (path, ms) => handleVoiceSegment(path, ms),
            log: message => logError(message),
        });
        voiceListenerDevice = device.trim();
    };
    const stopVoiceListener = () => {
        if (voiceListener === undefined)
            return;
        try {
            voiceListener.stop();
        }
        catch { /* 忽略停止异常 */ }
        voiceListener = undefined;
        voiceListenerDevice = '';
    };
    const reconcileVoiceListener = () => {
        if (disposed)
            return;
        const cfg = current();
        const want = effectiveVoiceListen();
        if (!want) {
            stopVoiceListener();
            return;
        }
        const device = cfg.voiceDevice;
        if (voiceListener !== undefined && voiceListenerDevice !== device.trim())
            stopVoiceListener();
        if (voiceListener === undefined)
            startVoiceListener(device);
    };
    const tickProactive = async () => {
        if (disposed || proactiveChecking)
            return;
        const cfg = current();
        if (!cfg.enabled || !effectiveProactive())
            return;
        const now = Date.now();
        const gate = canTriggerProactive({ lastSpokeAt, lastAttemptAt: lastProactiveAt, speakTimes: spokeTimes, attempts: proactiveAttempts }, {
            proactiveEnabled: true,
            minSpeakIntervalSeconds: Math.max(clamp(cfg.proactiveIntervalSeconds, 5, 300), clamp(cfg.minSpeakIntervalSeconds, 10, 3600)),
            maxSpeaksPerHour: cfg.maxSpeaksPerHour,
            quietHours: cfg.quietHours,
            allowProcesses: cfg.allowProcesses,
            blockedProcesses: cfg.blockedProcesses,
        }, now, '');
        if (!gate.allowed)
            return;
        lastProactiveAt = now;
        proactiveChecking = true;
        try {
            const processName = await activeProcessName();
            if (!processAllowed(processName, cfg.allowProcesses, cfg.blockedProcesses))
                return;
            proactiveAttempts = proactiveAttempts.filter(at => now - at < 60 * 60 * 1000);
            proactiveAttempts.push(now);
            const handle = await ensureVoiceAgent();
            if (handle === undefined)
                return;
            await sendCompanionPrompt(handle, buildProactivePrompt({
                persona: cfg.persona,
                memorySummary: memory.summary(8),
            }));
            lastError = '';
        }
        catch (error) {
            if (!disposed)
                logError('主动陪伴触发失败：' + (error instanceof Error ? error.message : String(error)));
        }
        finally {
            proactiveChecking = false;
        }
    };
    const status = () => {
        const cfg = current();
        const tts = resolveTts(ctx);
        return {
            enabled: cfg.enabled,
            proactiveEnabled: cfg.proactiveEnabled,
            proactiveOverride: runtimeProactive ?? null,
            proactiveEffective: effectiveProactive(),
            voiceEnabled: cfg.voiceEnabled,
            voiceListen: cfg.voiceListen,
            voiceListenOverride: runtimeVoiceListen ?? null,
            voiceListenEffective: effectiveVoiceListen(),
            voiceListening: voiceListener !== undefined,
            ttsAvailable: tts !== undefined,
            asrAvailable: tts?.transcribe !== undefined,
            memoryEntries: memory.entries.length,
            voiceSession: {
                id: VOICE_SESSION_ID,
                active: voiceHandle !== undefined,
                cwd: voiceHandle?.cwd ?? null,
                workspace: voiceHandle?.workspace ?? null,
            },
            lastProactiveAt: lastProactiveAt === 0 ? null : lastProactiveAt,
            lastSpokeAt: lastSpokeAt === 0 ? null : lastSpokeAt,
            lastVoiceAt: lastVoiceAt === 0 ? null : lastVoiceAt,
            lastVoiceTranscript: lastVoiceTranscript === '' ? null : lastVoiceTranscript,
            lastError: lastError === '' ? null : lastError,
        };
    };
    const register = (tool) => {
        const dispose = ctx.tools.register(tool);
        if (typeof dispose === 'function')
            disposers.push(dispose);
    };
    register(defineTool({
        name: 'companion_emit',
        description: '陪伴搭档说话：把一句台词交给 dsh-tts 朗读，并按 emotion 触发 pet-whale 表情/动作；同时记录到共享陪伴记忆。语音陪伴会话回复时必须调用它；当前文字会话里用户要求出声/表情时也可调用。',
        parameters: {
            text: { type: 'string', required: true, description: '要说出口的台词（简短、口语化）' },
            emotion: { type: 'string', description: '情绪（可选）：happy/excited/think/shy/concerned/sad/angry/surprised/idle' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const cfg = current();
            if (!cfg.enabled)
                return '桌面陪伴插件当前在设置里被关闭（enabled=false）。';
            const result = await emit(input);
            return `${result.message}\n台词：${result.text}${result.emotion === undefined ? '' : `\n情绪：${result.emotion}`}`;
        },
    }));
    register(defineTool({
        name: 'companion_recent',
        description: '读取共享陪伴记忆（文字会话和语音会话共享的近期事件摘要，不含完整聊天记录截图），用于回答“刚才语音聊了什么/之前发生过什么”。',
        parameters: {
            limit: { type: 'number', description: '最多返回几条（默认 8，范围 1~30）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async (args) => {
            const input = args;
            const limit = Math.max(1, Math.min(30, Math.floor(Number(input.limit) || 8)));
            return memory.summary(limit);
        },
    }));
    register(defineTool({
        name: 'companion_voice',
        description: '控制语音对话监听（麦克风 VAD → dsh-tts ASR → 隐藏语音陪伴会话）。action=start 开始监听，stop 停止，status 查看状态。持久开关在设置页的 voiceListen。',
        parameters: {
            action: { type: 'string', required: true, description: 'start / stop / status' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const action = String(input.action ?? '').trim().toLowerCase();
            if (action === 'start')
                runtimeVoiceListen = true;
            else if (action === 'stop')
                runtimeVoiceListen = false;
            else if (action !== 'status')
                return 'action 必须是 start / stop / status';
            reconcileVoiceListener();
            return JSON.stringify({
                voiceListenEffective: effectiveVoiceListen(),
                voiceListening: voiceListener !== undefined,
                voiceListen: current().voiceListen,
                voiceListenOverride: runtimeVoiceListen ?? null,
                lastError: lastError === '' ? null : lastError,
            }, null, 2);
        },
    }));
    register(defineTool({
        name: 'companion_status',
        description: '查看桌面陪伴状态：主动发言是否开启、语音监听、隐藏语音会话、dsh-tts/ASR 是否可用、最近语音/发言与错误。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => JSON.stringify(status(), null, 2),
    }));
    register(defineTool({
        name: 'companion_set_proactive',
        description: '本次运行临时开关主动发言（默认关闭）。开启后会在后台按间隔唤醒隐藏陪伴会话去用 CUA 看屏幕，值得才开口；关闭后保持静止。持久化请到设置页改“主动发言”并保存。',
        parameters: {
            enabled: { type: 'boolean', required: true, description: 'true=开启主动发言，false=关闭（默认关闭）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const cfg = current();
            runtimeProactive = input.enabled === true;
            return [
                '主动发言临时开关：' + (runtimeProactive ? '开' : '关'),
                '当前生效：' + (effectiveProactive() ? '开' : '关') + (cfg.enabled ? '' : '（插件总开关 enabled=false）'),
                '持久化请到设置页改“主动发言”后保存。',
            ].join('\n');
        },
    }));
    // 每秒做一次轻量协调：语音监听按配置启停；主动发言关闭时只读配置后立即返回。
    const housekeeping = setInterval(() => {
        if (disposed)
            return;
        reconcileVoiceListener();
        void tickProactive();
    }, 1000);
    const timer = housekeeping;
    if (typeof timer.unref === 'function')
        timer.unref();
    const cleanup = () => {
        if (disposed)
            return;
        disposed = true;
        clearInterval(housekeeping);
        stopVoiceListener();
        if (voiceHandle?.dispose !== undefined)
            void voiceHandle.dispose().catch(() => undefined);
        voiceHandle = undefined;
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
