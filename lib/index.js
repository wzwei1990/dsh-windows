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
import { tmpdir } from 'node:os';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, resolveConfig } from './config.js';
import { LiveConfig } from './liveconfig.js';
import { startMicVad } from './mic.js';
import { startSystemAudioVad } from './loopback.js';
import { captureScreenContext, screenChangeScore } from './screen.js';
import { captureWindowViaCua } from './cua-capture.js';
import { analyzeObservation, answerVoiceQuestion } from './observer.js';
import { activeWindowInfo, isMediaWindow, resolveWindowQuery, scanWindows } from './wininfo.js';
import { appendCompanionRecord, buildVoicePrompt, clearTts, ensureCompanionAgent, resolveTts, sendCompanionPrompt, speakText, transcribeAudio, VOICE_SESSION_ID, } from './companion.js';
import { processAllowed, quietNow } from './decision.js';
import { MemoryStore } from './memory.js';
import { WatchLog } from './watchlog.js';
import { findCompanionSessionFileSync, repairCompanionSessionFileSync } from './session-repair.js';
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
export const inject = ['tools', 'llm', 'attachments', 'agents', 'agentDefaultModel', 'agentPresets', 'sessionPersistence', 'workspaceRegistry', 'sessionTitle'];
export function apply(ctx, inputConfig) {
    const initial = resolveConfig(inputConfig ?? {});
    const liveConfig = new LiveConfig(initial);
    const current = () => liveConfig.get();
    const root = initial.companionRoot.trim() !== ''
        ? initial.companionRoot.trim()
        : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows');
    const memory = new MemoryStore(root);
    const watchLog = new WatchLog();
    void memory.load().then(() => {
        // 重启后从共享记忆恢复最近观察时间线（文本，不含截图），让陪看理解有连续性。
        observationHistory = memory.entries
            .filter(entry => entry.kind === 'observe')
            .slice(-8)
            .map(entry => ({
            at: entry.at,
            scene: entry.scene ?? '',
            activity: entry.activity ?? '',
            notable: entry.notable ?? '',
        }));
    }).catch(() => undefined);
    let disposed = false;
    let runtimeProactive;
    let observing = false;
    let lastObservation;
    let lastObserverHash = '';
    let lastObserverAudioKey = '';
    let lastScreenGrid = [];
    let nextObservationAt = 0;
    let observationHistory = [];
    let keptFramePath;
    let audioEvents = [];
    let lastAudioLevel = 0;
    let lastAudioPeakAt = 0;
    let systemAudioFrames = 0;
    let lastAudioLevelAt = 0;
    let lastMediaSeenAt = 0;
    let pinnedTarget;
    let lastChangeScore = 0;
    let lastChangeText = '';
    let lastCaptureMode = '';
    let lastCaptureNote = '';
    let cuaCaptureBackoffUntil = 0;
    let lastObserverError = '';
    let audioLevels = [];
    let voiceHandle;
    let voiceHandleStarting;
    let voiceListener;
    let voiceListenerDevice = '';
    let systemAudioListener;
    let systemAudioRetryAt = 0;
    let voiceChain = Promise.resolve();
    let systemAudioChain = Promise.resolve();
    let lastObservationAt = 0;
    let lastSpokeAt = 0;
    let lastError = '';
    // 修复旧版直调 CUA 时在 turn 外写入 PTC 派发日志造成的隐藏会话损坏（只删尾部无效事件，先备份原文件）。
    try {
        const sessionLog = findCompanionSessionFileSync(root, VOICE_SESSION_ID);
        if (sessionLog !== undefined) {
            const repaired = repairCompanionSessionFileSync(sessionLog);
            if (repaired.repaired)
                lastError = `已修复陪伴会话日志：移除 ${repaired.removed ?? 0} 条 turn 外 PTC 记录`;
            else if (repaired.reason !== undefined && repaired.reason !== 'session file not found' && repaired.removed === undefined)
                lastError = '陪伴会话日志检查未完成：' + repaired.reason;
        }
    }
    catch {
        // 修复失败不阻塞插件加载
    }
    let lastVoiceTranscript = '';
    let lastVoiceAt = 0;
    let lastSystemAudioTranscript = '';
    let lastSystemAudioAt = 0;
    let lastSystemAudioError = '';
    let suppressSystemAudioUntil = 0;
    let systemAudioBuffer = [];
    let spokeTimes = [];
    const disposers = [];
    const effectiveProactive = () => {
        const cfg = current();
        return cfg.enabled && (runtimeProactive ?? cfg.proactiveEnabled);
    };
    const effectiveVoiceListen = () => {
        // 总开关开启后麦克风语音监听待命（支持语音唤醒/语音提问）；
        // 主动发言只控制后台“看画面 + 听电脑声音 + 主动搭话”。
        return current().enabled;
    };
    const effectiveSystemAudioListen = () => {
        // 开=一并开启；关=全部静默（不截屏、不听电脑声音、不监听麦克风）。
        return effectiveProactive();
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
    /** 把一条陪伴记录追加到统一的隐藏陪伴会话（display 标题「电脑陪伴」），只展示不触发模型。 */
    let unifiedBackfillChecked = false;
    const backfillUnifiedRecords = async (handle) => {
        if (unifiedBackfillChecked)
            return;
        unifiedBackfillChecked = true;
        const marker = join(root, 'companion-session-records.json');
        try {
            const existing = await readFile(marker, 'utf8').catch(() => '');
            if (existing.trim() !== '')
                return;
            // 首次启用统一记录：把今天已发生、仍留在记忆里的媒体窗口观察补进「电脑陪伴」会话。
            await memory.load();
            const startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);
            const rows = memory.recent(60)
                .filter(item => item.kind === 'observe' && item.at >= startOfDay.getTime() && isMediaWindow(item.process ?? '', item.title ?? ''))
                .sort((a, b) => a.at - b.at);
            for (const item of rows) {
                const time = new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false });
                appendCompanionRecord(handle, {
                    summary: '陪看：' + ((item.scene ?? item.title ?? '视频画面').slice(0, 40)),
                    text: `【陪伴画面】[${time}] ${item.title || item.process || '媒体窗口'}\n画面：${item.scene || '（未描述）'}\n活动：${item.activity || '（未知）'}` + (item.notable === '' || item.notable === undefined ? '' : '\n注意：' + item.notable),
                });
            }
            await writeFile(marker, JSON.stringify({ done: true, at: Date.now(), backfilled: rows.length }) + '\n', 'utf8').catch(() => undefined);
        }
        catch {
            // 首次补录只是增强体验，失败不影响后续实时记录
        }
    };
    const recordCompanion = async (summary, text) => {
        try {
            const handle = await ensureVoiceAgent();
            if (handle !== undefined) {
                await backfillUnifiedRecords(handle);
                appendCompanionRecord(handle, { summary, text });
            }
        }
        catch {
            // 会话记录失败不影响陪伴主流程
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
            await recordCompanion('陪伴说：' + text.slice(0, 40), '【陪伴说】' + text + (emotion === undefined ? '' : '（情绪：' + emotion + '）'));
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
    const recentAudioEnergy = (windowMs = 15_000) => {
        const cutoff = Date.now() - windowMs;
        const values = audioLevels.filter(item => item.at >= cutoff).map(item => item.level);
        if (values.length === 0)
            return '';
        const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
        const peak = Math.max(...values);
        const mid = Math.floor(values.length / 2);
        const firstAvg = values.slice(0, Math.max(1, mid)).reduce((sum, value) => sum + value, 0) / Math.max(1, mid);
        const secondAvg = values.slice(mid).reduce((sum, value) => sum + value, 0) / Math.max(1, values.length - mid);
        const trend = secondAvg > firstAvg * 1.25 ? '上升' : secondAvg < firstAvg * 0.75 ? '下降' : '平稳';
        const guesses = [];
        if (peak > 0.25 && peak > avg * 2.5)
            guesses.push('有明显音量峰值（可能是音效/音乐爆发）');
        else if (avg > 0.12)
            guesses.push('整体较响（可能是持续音乐/战斗音效）');
        else if (avg < 0.005)
            guesses.push('很安静');
        const eventRows = audioEvents
            .filter(item => item.at >= cutoff)
            .map(item => '[' + new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) + '] 明显音量峰值 ' + item.level.toFixed(2));
        const eventText = eventRows.length === 0 ? '' : ' / 能量事件：' + eventRows.join(' ');
        return `平均 ${avg.toFixed(3)} / 峰值 ${peak.toFixed(3)} / 趋势：${trend} / 推测：${guesses.length === 0 ? '平稳' : guesses.join('、')}${eventText}（0~1，仅能量推测；不含音色/情绪/BGM 分类）`;
    };
    const latestObservationSummary = () => {
        if (lastObservation === undefined)
            return '';
        const o = lastObservation;
        const time = new Date(o.at).toLocaleTimeString('zh-CN', { hour12: false });
        const parts = [`[${time}] 画面：${o.scene || '（未描述）'}`, `活动：${o.activity || '（未知）'}`];
        if (o.notable !== '')
            parts.push(`注意：${o.notable}`);
        return parts.join('；');
    };
    const observationTimelineText = (limit = 5) => {
        const rows = observationHistory.slice(-limit);
        if (rows.length === 0)
            return '';
        return rows.map(o => {
            const time = new Date(o.at).toLocaleTimeString('zh-CN', { hour12: false });
            const parts = [`[${time}]`, o.scene || '（画面）', o.activity === '' ? '' : '活动：' + o.activity, o.notable === '' ? '' : '注意：' + o.notable];
            return parts.filter(part => part !== '').join(' ');
        }).join('\n');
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
                await recordCompanion('语音提问：' + transcript.slice(0, 40), '【用户语音】' + transcript);
                let handled = false;
                const screenPath = join(tmpdir(), 'dsh-windows', 'voice-' + Date.now() + '.png');
                try {
                    const screen = await captureScreenContext(screenPath, cfg.screenMaxEdge);
                    const answer = await answerVoiceQuestion(ctx, {
                        provider: cfg.companionProvider,
                        model: cfg.companionModel,
                        persona: cfg.persona,
                    }, screen, {
                        question: transcript,
                        audioText: effectiveProactive() ? recentSystemAudioText(15_000) : '',
                        audioEnergy: effectiveProactive() ? recentAudioEnergy(15_000) : '',
                        recentSummary: memory.summary(10),
                        latestObservation: latestObservationSummary(),
                        watchLog: watchLog.format(8000),
                    });
                    lastObserverError = '';
                    if (!answer.delegate && answer.answer.trim() !== '') {
                        await emit({ text: answer.answer, emotion: answer.mood });
                        handled = true;
                        lastError = '';
                    }
                }
                catch (error) {
                    lastObserverError = '语音快速直答失败：' + (error instanceof Error ? error.message : String(error));
                }
                if (!handled) {
                    const handle = await ensureVoiceAgent();
                    if (handle === undefined)
                        return;
                    await preemptHiddenTurn(handle);
                    await sendCompanionPrompt(handle, buildVoicePrompt({
                        persona: cfg.persona,
                        transcript,
                        memorySummary: memory.summary(8),
                        audioContext: effectiveProactive() ? recentSystemAudioText(15_000) : '',
                        observationSummary: latestObservationSummary(),
                        watchLog: watchLog.format(8000),
                    }));
                    lastError = '';
                }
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
                // 只把“正在看视频/媒体”附近的电脑声音记入陪看时间线，避免把系统提示音/其他场景混进视频回顾。
                if (lastMediaSeenAt > 0 && Date.now() - lastMediaSeenAt < 180_000)
                    watchLog.add('audio', transcript);
                await recordCompanion('电脑声音：' + transcript.slice(0, 40), '【电脑声音】' + transcript);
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
            onLevel: (level, at) => {
                systemAudioFrames += 1;
                lastAudioLevelAt = at;
                audioLevels.push({ at, level });
                if (level > 0.2 && level > lastAudioLevel * 2.2 && at - lastAudioPeakAt > 2000) {
                    audioEvents.push({ at, level });
                    lastAudioPeakAt = at;
                    while (audioEvents.length > 0 && audioEvents[0].at < at - 30_000)
                        audioEvents.shift();
                }
                lastAudioLevel = level;
                const cutoff = at - 30_000;
                while (audioLevels.length > 0 && audioLevels[0].at < cutoff)
                    audioLevels.shift();
            },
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
    const runObservation = async (force) => {
        if (disposed)
            return { ok: false, message: '插件已卸载' };
        if (observing)
            return { ok: false, message: '正在观察中，请稍候' };
        const cfg = current();
        if (!cfg.enabled)
            return { ok: false, message: '插件总开关已关闭（enabled=false）' };
        if (!force && !effectiveProactive())
            return { ok: false, skipped: 'proactive-off' };
        const now = Date.now();
        const intervalMs = clamp(cfg.proactiveIntervalSeconds, 5, 300) * 1000;
        if (!force && now < nextObservationAt)
            return { ok: false, skipped: 'interval' };
        nextObservationAt = now + intervalMs;
        if (!force && quietNow(cfg.quietHours, new Date(now)))
            return { ok: false, skipped: 'quiet-hours' };
        // 正在朗读/刚朗读完时不采样，避免把 TTS 声音和桌宠动画当成陪看现场（手动测试除外）。
        if (!force && Date.now() < suppressSystemAudioUntil)
            return { ok: false, skipped: 'speaking' };
        lastObservationAt = now;
        observing = true;
        let pendingFramePath;
        try {
            // 默认观察当前前台窗口；用户通过 companion_watch_window 指定后就固定观察那个窗口（直到 clear）。
            const windowInfo = pinnedTarget ?? await activeWindowInfo();
            if (!processAllowed(windowInfo.process, cfg.allowProcesses, cfg.blockedProcesses)) {
                return { ok: false, message: '当前前台进程被进程规则禁止观察（' + (windowInfo.process || '未知') + '）' };
            }
            pendingFramePath = join(tmpdir(), 'dsh-windows', 'screen-' + now + '.png');
            let screen;
            // 优先尝试 CUA 窗口截图（隐藏陪伴 Agent 的 cua_run_code 固定程序，不经 LLM 决策）；
            // 首次需要在隐藏会话里授权目标应用，未授权/超时/失败自动回退整屏截图。
            if (Date.now() >= cuaCaptureBackoffUntil) {
                const agentHandle = await ensureVoiceAgent();
                if (agentHandle !== undefined) {
                    try {
                        screen = await captureWindowViaCua(ctx, agentHandle, pendingFramePath, { info: windowInfo });
                        lastCaptureMode = 'cua-window';
                        lastCaptureNote = '';
                        cuaCaptureBackoffUntil = 0;
                    }
                    catch (error) {
                        lastCaptureNote = 'CUA 窗口截图失败，回退整屏：' + (error instanceof Error ? error.message : String(error));
                        // 授权未完成/应用不匹配时不要每次采样都白等：失败后 60 秒内直接用整屏回退。
                        cuaCaptureBackoffUntil = Date.now() + 60_000;
                    }
                }
            }
            if (screen === undefined) {
                screen = await captureScreenContext(pendingFramePath, cfg.screenMaxEdge);
                lastCaptureMode = 'screen-fallback';
            }
            const hasPrevGrid = lastScreenGrid.length === 64 && screen.grid.length === 64;
            const changeScore = hasPrevGrid ? screenChangeScore(lastScreenGrid, screen.grid) : 1;
            lastChangeScore = changeScore;
            const audioText = recentSystemAudioText(12_000);
            const audioEnergy = recentAudioEnergy(15_000);
            const audioKey = audioText + '\n' + audioEnergy;
            const screenStatic = screen.hash === lastObserverHash || (hasPrevGrid && changeScore < 0.01);
            if (!force && lastObservation !== undefined && screenStatic && audioKey === lastObserverAudioKey) {
                // 画面基本没变且声音没有新内容：跳过这次模型调用，省延迟和费用。
                lastScreenGrid = screen.grid.slice();
                await unlink(screen.path).catch(() => undefined);
                pendingFramePath = undefined;
                lastChangeText = hasPrevGrid ? `几乎无变化（score=${changeScore}，跳过模型）` : '首次观察（跳过）';
                return { ok: true, skipped: 'static', changeScore };
            }
            const sceneMs = clamp(cfg.sceneChangeIntervalSeconds, 5, 300) * 1000;
            if (hasPrevGrid && changeScore >= 0.12 && sceneMs < intervalMs) {
                // 画面明显变化/疑似切场景：下一次观察提前，更贴近陪看节奏（仍受开口冷却/每小时上限约束）。
                nextObservationAt = now + sceneMs;
            }
            const changeText = !hasPrevGrid
                ? '首次观察（无上次网格）'
                : changeScore >= 0.12
                    ? `明显变化（score=${changeScore}，可能切场景/镜头切换）`
                    : changeScore >= 0.02
                        ? `轻微变化（score=${changeScore}）`
                        : `几乎无变化（score=${changeScore}）`;
            lastChangeText = changeText;
            const host = ctx;
            const modelConfig = { provider: cfg.companionProvider, model: cfg.companionModel, persona: cfg.persona };
            const analysisOptions = {
                audioText,
                audioEnergy,
                recentSummary: memory.summary(10),
                screenChange: changeText,
                recentObservations: observationTimelineText(5),
                deleteScreen: false,
                now: new Date(now),
            };
            let observation;
            try {
                observation = await analyzeObservation(host, modelConfig, screen, {
                    ...analysisOptions,
                    previousFramePath: keptFramePath,
                });
            }
            catch (firstError) {
                if (keptFramePath === undefined)
                    throw firstError;
                // 兼容不支持多图输入的模型：双帧失败时自动退回单帧再试一次。
                lastObserverError = '双帧观察失败，回退单帧：' + (firstError instanceof Error ? firstError.message : String(firstError));
                observation = await analyzeObservation(host, modelConfig, screen, analysisOptions);
            }
            const oldFramePath = keptFramePath;
            keptFramePath = screen.path;
            pendingFramePath = undefined;
            if (oldFramePath !== undefined && oldFramePath !== keptFramePath)
                await unlink(oldFramePath).catch(() => undefined);
            lastObservation = observation;
            lastObserverHash = screen.hash;
            lastObserverAudioKey = audioKey;
            lastScreenGrid = screen.grid.slice();
            observationHistory.push({ at: observation.at, scene: observation.scene, activity: observation.activity, notable: observation.notable });
            while (observationHistory.length > 8)
                observationHistory.shift();
            lastObserverError = '';
            const shouldRecordWatch = pinnedTarget !== undefined || isMediaWindow(observation.process, observation.title);
            if (shouldRecordWatch) {
                lastMediaSeenAt = observation.at;
                watchLog.add('observe', [observation.scene, observation.activity, observation.notable].filter(part => part !== '').join(' / '), observation.at);
                const time = new Date(observation.at).toLocaleTimeString('zh-CN', { hour12: false });
                await recordCompanion('陪看：' + (observation.scene || observation.title).slice(0, 40), `【陪伴画面】[${time}] ${observation.title || observation.process || '当前窗口'}\n画面：${observation.scene || '（未描述）'}\n活动：${observation.activity || '（未知）'}` + (observation.notable === '' ? '' : '\n注意：' + observation.notable));
            }
            // 是否开口：评分阈值 + 冷却 + 每小时上限（采样频率与开口频率解耦）。
            let spoke = false;
            const score = Math.max(0, Math.min(100, cfg.minSpeakScore));
            const cooldownMs = clamp(cfg.minSpeakIntervalSeconds, 10, 3600) * 1000;
            spokeTimes = spokeTimes.filter(at => Date.now() - at < 60 * 60 * 1000);
            if (observation.speakScore >= score
                && observation.line.trim() !== ''
                && Date.now() - lastSpokeAt >= cooldownMs
                && spokeTimes.length < Math.max(1, cfg.maxSpeaksPerHour)) {
                const result = await emit({ text: observation.line, emotion: observation.mood });
                spoke = result.spoke;
            }
            const entry = {
                at: observation.at,
                kind: 'observe',
                process: observation.process,
                title: observation.title,
                scene: observation.scene,
                activity: observation.activity,
                notable: observation.notable,
                line: spoke ? observation.line : '',
                mood: observation.mood,
                speakScore: observation.speakScore,
                spoke,
            };
            if (!spoke && observation.line !== '') {
                entry.notable = [entry.notable, '（想说的话：' + observation.line + '，未说）'].filter(Boolean).join(' / ');
            }
            await memory.append(entry);
            lastError = '';
            return {
                ok: true,
                spoke,
                changeScore,
                changeText,
                observation: {
                    at: observation.at,
                    process: observation.process,
                    title: observation.title,
                    scene: observation.scene,
                    activity: observation.activity,
                    notable: observation.notable,
                    speakScore: observation.speakScore,
                    line: observation.line,
                    mood: observation.mood,
                    audioText,
                    audioEnergy,
                },
            };
        }
        catch (error) {
            const message = '快速陪看失败：' + (error instanceof Error ? error.message : String(error));
            if (!disposed) {
                lastObserverError = message;
                logError(message);
            }
            return { ok: false, message };
        }
        finally {
            if (pendingFramePath !== undefined)
                await unlink(pendingFramePath).catch(() => undefined);
            observing = false;
        }
    };
    const tickProactive = async () => {
        await runObservation(false);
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
            voiceListening: voiceListener !== undefined,
            systemAudioEffective: effectiveSystemAudioListen(),
            systemAudioListening: systemAudioListener !== undefined,
            systemAudioRecentEntries: systemAudioBuffer.length,
            systemAudioFrames,
            lastAudioLevelAt: lastAudioLevelAt === 0 ? null : lastAudioLevelAt,
            ttsAvailable: tts !== undefined,
            asrAvailable: tts?.transcribe !== undefined,
            memoryEntries: memory.entries.length,
            voiceSession: {
                id: VOICE_SESSION_ID,
                active: voiceHandle !== undefined,
                cwd: voiceHandle?.cwd ?? null,
                workspace: voiceHandle?.workspace ?? null,
            },
            lastProactiveAt: lastObservationAt === 0 ? null : lastObservationAt,
            lastSpokeAt: lastSpokeAt === 0 ? null : lastSpokeAt,
            lastVoiceAt: lastVoiceAt === 0 ? null : lastVoiceAt,
            lastVoiceTranscript: lastVoiceTranscript === '' ? null : lastVoiceTranscript,
            lastSystemAudioAt: lastSystemAudioAt === 0 ? null : lastSystemAudioAt,
            lastSystemAudioTranscript: lastSystemAudioTranscript === '' ? null : lastSystemAudioTranscript,
            lastSystemAudioError: lastSystemAudioError === '' ? null : lastSystemAudioError,
            observing,
            hasKeptFrame: keptFramePath !== undefined,
            observer: {
                intervalSeconds: clamp(cfg.proactiveIntervalSeconds, 5, 300),
                sceneChangeIntervalSeconds: clamp(cfg.sceneChangeIntervalSeconds, 5, 300),
                lastChangeScore: lastChangeScore,
                lastChangeText: lastChangeText === '' ? null : lastChangeText,
                nextObservationAt: nextObservationAt === 0 ? null : nextObservationAt,
            },
            captureMode: lastCaptureMode === '' ? null : lastCaptureMode,
            lastCaptureNote: lastCaptureNote === '' ? null : lastCaptureNote,
            cuaCaptureBackoffUntil: cuaCaptureBackoffUntil === 0 ? null : cuaCaptureBackoffUntil,
            lastObserverError: lastObserverError === '' ? null : lastObserverError,
            lastObservation: lastObservation === undefined ? null : {
                at: lastObservation.at,
                process: lastObservation.process,
                title: lastObservation.title,
                scene: lastObservation.scene,
                activity: lastObservation.activity,
                notable: lastObservation.notable,
                speakScore: lastObservation.speakScore,
                mood: lastObservation.mood,
                width: lastObservation.width,
                height: lastObservation.height,
            },
            watchLogEntries: watchLog.entries.length,
            watchTargetMode: pinnedTarget === undefined ? 'foreground' : 'pinned',
            watchTarget: pinnedTarget ?? null,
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
            const recent = memory.summary(limit);
            const timeline = watchLog.format(8000);
            return timeline === ''
                ? recent
                : recent + '\n\n【最近陪看记录（画面观察 + 视频/游戏声音转写，按时间顺序）】\n' + timeline;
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
        name: 'companion_observe',
        description: '立即手动执行一次快速陪看观察（用于测试/验收，不改后台间隔）：截当前主屏一帧（含上一帧对比）+ 最近声音文字/能量 → 快速多模态模型 → 返回 JSON（scene/activity/notable/speakScore/line/spoke/changeScore 等）；满足阈值/冷却/上限时会实际调用 companion_emit 发声。需要插件 enabled 且当前前台进程不被进程规则禁止。',
        parameters: {},
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async () => JSON.stringify(await runObservation(true), null, 2),
    }));
    register(defineTool({
        name: 'companion_watch_window',
        description: '查看/设置陪看的目标窗口（听用户命令，不再硬编码媒体播放器）。action=list 列出当前可见未最小化窗口；action=set + query（窗口标题或进程名片段，如“媒体播放器”“Chrome”“微信”）指定之后持续观察的窗口（被遮挡时优先用 CUA 窗口截图）；action=clear 恢复默认观察当前前台窗口；action=status 查看当前目标。',
        parameters: {
            action: { type: 'string', required: true, description: 'list / set / clear / status' },
            query: { type: 'string', description: '窗口标题或进程名片段（set 时必填）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const action = String(input.action ?? '').trim().toLowerCase();
            if (action === 'status') {
                return JSON.stringify({ mode: pinnedTarget === undefined ? 'foreground' : 'pinned', target: pinnedTarget ?? null }, null, 2);
            }
            if (action === 'clear') {
                pinnedTarget = undefined;
                return JSON.stringify({ ok: true, mode: 'foreground', message: '已恢复默认：观察当前前台窗口' }, null, 2);
            }
            if (action === 'list') {
                const scan = await scanWindows();
                const rows = scan.windows
                    .slice()
                    .sort((a, b) => (b.width * b.height) - (a.width * a.height))
                    .map(item => ({ process: item.process, title: item.title, width: item.width, height: item.height }));
                return JSON.stringify({ foreground: scan.foreground, windows: rows }, null, 2);
            }
            if (action === 'set') {
                const query = String(input.query ?? '').trim();
                if (query === '')
                    return JSON.stringify({ ok: false, message: 'set 需要 query：窗口标题或进程名片段' }, null, 2);
                const scan = await scanWindows();
                const matches = resolveWindowQuery(query, scan.windows);
                if (matches.length === 0) {
                    return JSON.stringify({
                        ok: false,
                        message: '没找到匹配窗口：' + query,
                        visible: scan.windows.slice(0, 20).map(item => ({ process: item.process, title: item.title })),
                    }, null, 2);
                }
                if (matches.length > 1) {
                    return JSON.stringify({
                        ok: false,
                        ambiguous: true,
                        message: '匹配到多个窗口，请用更精确的标题/进程名',
                        candidates: matches.slice(0, 10),
                    }, null, 2);
                }
                pinnedTarget = matches[0];
                return JSON.stringify({ ok: true, mode: 'pinned', target: pinnedTarget, message: '已设置陪看目标窗口：' + pinnedTarget.title }, null, 2);
            }
            return 'action 必须是 list / set / clear / status';
        },
    }));
    register(defineTool({
        name: 'companion_set_proactive',
        description: '本次运行临时开关「主动发言」（插件总开关关闭时无效）。开=后台陪看：截屏+听电脑声音+值得时主动搭话；关=只保留语音唤醒提问，不后台看/听/不主动说话。持久化请到设置页改“主动发言”并保存。',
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
                '语音唤醒监听：' + (effectiveVoiceListen() ? '待命' : '关（插件总开关关闭）'),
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
    // 统一会话：插件启用时加载现有隐藏陪伴会话（只恢复会话/改标题/补录记录，不截屏、不监听、不主动说话）。
    if (current().enabled) {
        void (async () => {
            await memory.load();
            const handle = await ensureVoiceAgent();
            if (handle !== undefined && !disposed)
                await backfillUnifiedRecords(handle);
        })().catch(() => undefined);
    }
    const cleanup = () => {
        if (disposed)
            return;
        disposed = true;
        clearInterval(housekeeping);
        stopVoiceListener();
        stopSystemAudioListener();
        if (keptFramePath !== undefined) {
            void unlink(keptFramePath).catch(() => undefined);
            keptFramePath = undefined;
        }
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
