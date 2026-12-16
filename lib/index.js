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
import { startSystemAudioVad } from './loopback.js';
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
    let runtimeSystemAudio;
    let proactiveChecking = false;
    let voiceHandle;
    let voiceHandleStarting;
    let voiceListener;
    let voiceListenerDevice = '';
    let systemAudioListener;
    let systemAudioRetryAt = 0;
    let voiceChain = Promise.resolve();
    let systemAudioChain = Promise.resolve();
    let lastProactiveAt = 0;
    let lastSpokeAt = 0;
    let lastError = '';
    let lastVoiceTranscript = '';
    let lastVoiceAt = 0;
    let lastSystemAudioTranscript = '';
    let lastSystemAudioAt = 0;
    let lastSystemAudioError = '';
    let suppressSystemAudioUntil = 0;
    let systemAudioBuffer = [];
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
    const effectiveSystemAudioListen = () => {
        const cfg = current();
        const allowed = runtimeSystemAudio ?? cfg.systemAudioListen;
        // 听电脑/游戏声音属于后台“环境感知”：只在主动发言开启时持续采集。
        // 主动发言关闭时，语音唤醒只提供即时画面（CUA），不采瞬时声音——
        // 几秒的声音片段缺少上下文，对“现在画面里是什么”没什么帮助，还会增加延迟。
        return cfg.enabled && allowed && effectiveProactive();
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
                // 系统音频回环会采到我们自己的 TTS 播放声：估算朗读时长，期间丢弃回环段避免自说自话循环。
                suppressSystemAudioUntil = Math.max(suppressSystemAudioUntil, Date.now() + Math.max(3000, text.length * 350));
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
    const pushSystemAudioBuffer = (at, text) => {
        systemAudioBuffer.push({ at, text });
        const cutoff = at - 45_000;
        while (systemAudioBuffer.length > 0 && systemAudioBuffer[0].at < cutoff)
            systemAudioBuffer.shift();
        let total = systemAudioBuffer.reduce((sum, item) => sum + item.text.length, 0);
        while (systemAudioBuffer.length > 1 && total > 1500) {
            total -= systemAudioBuffer[0].text.length;
            systemAudioBuffer.shift();
        }
    };
    const recentSystemAudioText = (windowMs = 30_000) => {
        const cutoff = Date.now() - windowMs;
        const items = systemAudioBuffer.filter(item => item.at >= cutoff);
        if (items.length === 0)
            return '';
        const text = items
            .map(item => '[' + new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) + '] ' + item.text)
            .join('\n');
        return text.length > 1500 ? text.slice(-1500) : text;
    };
    const preemptHiddenTurn = async (handle) => {
        const agent = handle.agent;
        try {
            agent.inbox?.clear?.();
        }
        catch { /* 清空排队失败不影响新提问 */ }
        if (agent.status !== 'running' || typeof agent.cancel !== 'function')
            return;
        try {
            // 新的语音提问优先级最高：打断正在进行的旧轮次（可能是上一句语音、主动检查），
            // 避免等旧轮次结束后才处理，保证“问当前画面”时拿到的是此刻的屏幕与声音。
            agent.cancel({ kind: 'user' });
            if (typeof agent.whenIdle === 'function') {
                await Promise.race([
                    Promise.resolve(agent.whenIdle()).catch(() => undefined),
                    new Promise(resolve => setTimeout(resolve, 1500)),
                ]);
            }
        }
        catch {
            // 取消失败时退回普通排队
        }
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
                await preemptHiddenTurn(handle);
                await sendCompanionPrompt(handle, buildVoicePrompt({
                    persona: cfg.persona,
                    transcript,
                    memorySummary: memory.summary(8),
                    audioContext: effectiveProactive() ? recentSystemAudioText(15_000) : '',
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
    const looksLikeOwnVoice = (transcript) => {
        const norm = (s) => s.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase();
        const heard = norm(transcript);
        if (heard === '')
            return false;
        const now = Date.now();
        for (const entry of memory.recent(20)) {
            if (entry.kind !== 'emit' || entry.line === undefined)
                continue;
            if (now - entry.at > 90_000)
                continue;
            const own = norm(entry.line);
            if (own.length >= 2 && (heard.includes(own) || own.includes(heard)))
                return true;
        }
        return false;
    };
    const handleSystemAudioSegment = (path, ms) => {
        systemAudioChain = systemAudioChain.then(async () => {
            try {
                const cfg = current();
                if (!cfg.enabled || !effectiveSystemAudioListen())
                    return;
                // 正在朗读或刚朗读完：这一句是系统回环采到的自己的 TTS 声音，跳过。
                if (Date.now() < suppressSystemAudioUntil)
                    return;
                const transcript = await transcribeAudio(ctx, path);
                if (transcript === '' || looksLikeOwnVoice(transcript))
                    return;
                lastSystemAudioTranscript = transcript;
                lastSystemAudioAt = Date.now();
                pushSystemAudioBuffer(lastSystemAudioAt, transcript);
                const entry = {
                    at: lastSystemAudioAt,
                    kind: 'system',
                    activity: '系统声音：' + transcript.slice(0, 400),
                    transcript: transcript.slice(0, 800),
                    line: '',
                };
                void memory.append(entry);
                lastSystemAudioError = '';
            }
            catch (error) {
                if (!disposed)
                    lastSystemAudioError = '系统音频处理失败：' + (error instanceof Error ? error.message : String(error));
            }
            finally {
                await unlink(path).catch(() => undefined);
            }
        }).catch(() => undefined);
    };
    const startSystemAudioListener = () => {
        if (systemAudioListener !== undefined)
            return;
        let active;
        const listener = startSystemAudioVad({
            onSegment: (path, ms) => handleSystemAudioSegment(path, ms),
            log: message => { lastSystemAudioError = message; },
            onError: message => {
                lastSystemAudioError = message;
                systemAudioRetryAt = Date.now() + 30_000;
                if (systemAudioListener === listener)
                    systemAudioListener = undefined;
                try {
                    active?.stop();
                }
                catch { /* 忽略 */ }
            },
        });
        active = listener;
        systemAudioListener = listener;
    };
    const stopSystemAudioListener = () => {
        if (systemAudioListener === undefined)
            return;
        try {
            systemAudioListener.stop();
        }
        catch { /* 忽略停止异常 */ }
        systemAudioListener = undefined;
    };
    const reconcileSystemAudioListener = () => {
        if (disposed)
            return;
        const want = effectiveSystemAudioListen();
        if (!want) {
            stopSystemAudioListener();
            return;
        }
        if (systemAudioListener !== undefined)
            return;
        if (Date.now() < systemAudioRetryAt)
            return;
        startSystemAudioListener();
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
            if (handle.agent.status === 'running')
                return;
            if (Date.now() - lastVoiceAt < 4000)
                return;
            await sendCompanionPrompt(handle, buildProactivePrompt({
                persona: cfg.persona,
                memorySummary: memory.summary(8),
                audioContext: recentSystemAudioText(20_000),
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
            systemAudioListen: cfg.systemAudioListen,
            systemAudioOverride: runtimeSystemAudio ?? null,
            systemAudioEffective: effectiveSystemAudioListen(),
            systemAudioListening: systemAudioListener !== undefined,
            systemAudioRecentEntries: systemAudioBuffer.length,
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
            lastSystemAudioAt: lastSystemAudioAt === 0 ? null : lastSystemAudioAt,
            lastSystemAudioTranscript: lastSystemAudioTranscript === '' ? null : lastSystemAudioTranscript,
            lastSystemAudioError: lastSystemAudioError === '' ? null : lastSystemAudioError,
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
        name: 'companion_system_audio',
        description: '控制“听电脑/游戏声音”通道（WASAPI loopback）。声音只在主动发言开启时持续采集；主动发言关闭时不采集（语音唤醒只实时看画面）；采集内容进入滚动上下文，不会每段声音触发一次回复。action=start 开始，stop 停止，status 查看状态。持久开关在设置页的 systemAudioListen。',
        parameters: {
            action: { type: 'string', required: true, description: 'start / stop / status' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const action = String(input.action ?? '').trim().toLowerCase();
            if (action === 'start')
                runtimeSystemAudio = true;
            else if (action === 'stop')
                runtimeSystemAudio = false;
            else if (action !== 'status')
                return 'action 必须是 start / stop / status';
            reconcileSystemAudioListener();
            return JSON.stringify({
                systemAudioEffective: effectiveSystemAudioListen(),
                systemAudioListening: systemAudioListener !== undefined,
                systemAudioListen: current().systemAudioListen,
                systemAudioOverride: runtimeSystemAudio ?? null,
                lastError: lastSystemAudioError === '' ? null : lastSystemAudioError,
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
        name: 'companion_now',
        description: '返回本机当前日期时间（带时区）。隐藏陪伴会话在用 CUA 看完屏幕后可调用它记录“画面观察时间”；图像本身没有时间戳，该时间是工具调用时刻。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => true,
        execute: async () => {
            const now = new Date();
            const pad = (n, w = 2) => String(n).padStart(w, '0');
            const offset = -now.getTimezoneOffset();
            const sign = offset >= 0 ? '+' : '-';
            const oh = Math.floor(Math.abs(offset) / 60);
            const om = Math.abs(offset) % 60;
            return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)} (${sign}${pad(oh)}:${pad(om)})`;
        },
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
        reconcileSystemAudioListener();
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
        stopSystemAudioListener();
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
