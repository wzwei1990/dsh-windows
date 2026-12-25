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
import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Config, matchesWakeWord, resolveConfig } from './config.js';
import { isEchoOfOwnVoice, isSleepCommand, shouldAutoSleep, stripWakeWords } from './voice-control.js';
import { LiveConfig } from './liveconfig.js';
import { startMicVad } from './mic.js';
import { startSystemAudioVad } from './loopback.js';
import { captureScreenContext, screenChangeScore } from './screen.js';
import { captureWindowViaCua } from './cua-capture.js';
import { analyzeObservation, answerVoiceQuestion, inferPlaybackStateFromText, inferSceneKindFromText } from './observer.js';
import { activeWindowInfo, isTargetWindowMatch, resolveWindowQuery, scanWindows } from './wininfo.js';
import { appendCompanionRecord, buildVoicePrompt, clearTts, ensureCompanionAgent, resolveTts, sendCompanionPrompt, speakText, transcribeAudio, VOICE_SESSION_ID, } from './companion.js';
import { processAllowed, quietNow } from './decision.js';
import { MemoryStore } from './memory.js';
import { WatchLog } from './watchlog.js';
import { LongTermStore } from './longterm.js';
import { findCompanionSessionFileSync, repairCompanionSessionFileSync, trimCompanionNoticesSync } from './session-repair.js';
import { DEFAULT_WATCH_POLICY, isPolicyWhitelisted, isSceneAllowed, loadWatchPolicySync, normalizeWatchPolicy, prefilterWatchCandidate, saveWatchPolicySync, watchPolicyFromSettings } from './watch-policy.js';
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
    const root = initial.companionRoot.trim() !== ''
        ? initial.companionRoot.trim()
        : join(process.env.USERPROFILE ?? process.cwd(), '.dsh', 'dsh-windows');
    const memory = new MemoryStore(root);
    const watchLog = new WatchLog();
    const policyFile = join(root, 'companion-watch-policy.json');
    const policyFromConfig = (cfg) => watchPolicyFromSettings(cfg.watchScenes, cfg.watchAllowProcesses, cfg.watchAllowTitles);
    const policyKey = (policy) => JSON.stringify(policy);
    const initialPolicy = policyFromConfig(initial);
    let lastConfigPolicyKey = policyKey(initialPolicy);
    // 兼容旧策略文件：界面字段保持默认时沿用文件里的旧/工具设置；界面自定义过则以界面为准。
    let watchPolicy = existsSync(policyFile) && lastConfigPolicyKey === policyKey(DEFAULT_WATCH_POLICY)
        ? loadWatchPolicySync(policyFile)
        : initialPolicy;
    const current = () => {
        const cfg = liveConfig.get();
        const nextPolicy = policyFromConfig(cfg);
        const key = policyKey(nextPolicy);
        if (key !== lastConfigPolicyKey) {
            lastConfigPolicyKey = key;
            watchPolicy = nextPolicy;
            saveWatchPolicySync(policyFile, watchPolicy);
        }
        return cfg;
    };
    const longTerm = new LongTermStore(root);
    longTerm.loadSync();
    const recallLongTerm = (query, limit = 5) => longTerm.format(longTerm.recall(query, { limit }));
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
    let lastMicAudioLevelAt = 0;
    let lastMicAudioLevel = 0;
    let lastMediaSeenAt = 0;
    let pinnedTarget;
    let watchEnded = false;
    let watchHasPlayed = false;
    let lastSceneKind = '';
    let lastGateReason = '';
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
    let voiceListenerMinMs = 0;
    let voiceListenerWakeWords = '';
    let voiceRetryAt = 0;
    let aecRetryAt = 0;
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
            const trimmed = trimCompanionNoticesSync(sessionLog, 200, join(root, 'companion-notices-archive.jsonl'));
            if (trimmed.trimmed)
                lastError = (lastError === '' ? '' : lastError + '；') + `会话 notice 超过上限，已归档移除 ${trimmed.removed} 条旧记录（保留最近 ${trimmed.kept} 条）`;
        }
    }
    catch {
        // 修复失败不阻塞插件加载
    }
    let lastVoiceTranscript = '';
    let lastVoiceAt = 0;
    let voiceAwake = false;
    let kwsWakePending = false;
    let kwsFastAckPromise;
    let lastTtsError = '';
    let lastTtsLatencyMs = null;
    let lastWakeIgnoredAt = 0;
    let lastWakeIgnoredTranscript = '';
    let lastEchoIgnoredAt = 0;
    let lastEchoIgnoredTranscript = '';
    let lastSystemAudioTranscript = '';
    let lastSystemAudioAt = 0;
    let lastSystemAudioError = '';
    let suppressSystemAudioUntil = 0;
    /** 朗读期间及回声尾音期间忽略麦克风片段，避免把自己扬声器的声音当用户提问。 */
    let suppressMicUntil = 0;
    let systemAudioBuffer = [];
    let spokeTimes = [];
    const disposers = [];
    const effectiveProactive = () => {
        const cfg = current();
        return cfg.enabled && (runtimeProactive ?? cfg.proactiveEnabled);
    };
    const effectiveVoiceListen = () => {
        // 总开关 + 独立的麦克风聆听开关都开启时才监听；主动发言只控制后台看画面/听电脑声音/主动搭话。
        const cfg = current();
        return cfg.enabled && cfg.voiceListenEnabled;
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
    /** 把一条有意义的陪伴记录（语音问答/实际说的话/播放结束）追加到统一的隐藏陪伴会话；逐帧画面只进 WatchLog/记忆，不再刷屏上下文注入。 */
    const recordCompanion = async (summary, text) => {
        try {
            const handle = await ensureVoiceAgent();
            if (handle !== undefined)
                appendCompanionRecord(handle, { summary, text });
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
            const ttsStartedAt = Date.now();
            let result = await speakText(ctx, text);
            if (!result.ok) {
                // Edge TTS 偶发网络失败时重试一次；只有第一次未入队失败才重试。
                await new Promise(resolve => setTimeout(resolve, 250));
                result = await speakText(ctx, text);
            }
            spoke = result.ok;
            message = result.message;
            lastTtsLatencyMs = Date.now() - ttsStartedAt;
            if (spoke) {
                lastTtsError = '';
                lastSpokeAt = Date.now();
                spokeTimes.push(lastSpokeAt);
                // 系统音频回环和麦克风都可能采到我们自己的 TTS 播放声：按估算朗读时长 + 尾音余量抑制。
                const holdMs = Math.max(3000, text.length * 350);
                suppressSystemAudioUntil = Math.max(suppressSystemAudioUntil, Date.now() + holdMs);
                if (voiceListener?.captureInfo?.().aec === true) {
                    // WASAPI + WebRTC AEC3 已消掉扬声器回声：朗读期间保持麦克风可用，支持用户开口打断。
                    suppressMicUntil = 0;
                }
                else {
                    // 回退普通 DirectShow 采集（无 AEC）：半双工抑制自己的 TTS 回声。
                    suppressMicUntil = Math.max(suppressMicUntil, Date.now() + holdMs);
                }
            }
            else {
                lastTtsError = result.message;
                logError('朗读失败：' + result.message);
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
        const variance = values.reduce((sum, value) => sum + (value - avg) * (value - avg), 0) / values.length;
        const cv = avg > 0.0001 ? Math.sqrt(variance) / avg : 0;
        const silentRatio = values.filter(value => value < 0.005).length / values.length;
        const recentPeaks = audioEvents.filter(item => item.at >= cutoff);
        const guesses = [];
        if (peak > 0.25 && peak > avg * 2.5)
            guesses.push('有明显音量峰值（可能是音效/音乐爆发）');
        if (avg > 0.08 && cv < 0.25)
            guesses.push('声音持续且平稳（可能是背景音乐/BGM/环境音）');
        if (cv > 0.6 && 1 - silentRatio > 0.2 && recentPeaks.length >= 2)
            guesses.push('音量忽大忽小且多次峰值（可能是节奏音乐或连续音效）');
        if (guesses.length === 0 && avg > 0.12)
            guesses.push('整体较响（可能是持续音乐/战斗音效）');
        if (avg < 0.005)
            guesses.push('很安静');
        const eventRows = recentPeaks.map(item => '[' + new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) + '] 明显音量峰值 ' + item.level.toFixed(2));
        const eventText = eventRows.length === 0 ? '' : ' / 能量事件：' + eventRows.join(' ');
        return `平均 ${avg.toFixed(3)} / 峰值 ${peak.toFixed(3)} / 波动系数 ${cv.toFixed(2)} / 静音占比 ${(silentRatio * 100).toFixed(0)}% / 明显峰值 ${recentPeaks.length} 次 / 趋势：${trend} / 推测：${guesses.length === 0 ? '平稳' : guesses.join('、')}${eventText}（0~1，仅能量/节奏启发式；不含音色/情绪/曲风识别）`;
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
                // 正在朗读/回声尾音窗口：不转写也不打断自己的 TTS，避免扬声器声音被麦克风捡回来形成自问自答。
                if (Date.now() < suppressMicUntil) {
                    lastEchoIgnoredAt = Date.now();
                    lastEchoIgnoredTranscript = '[TTS播放期间，未转写]';
                    return;
                }
                const transcript = await transcribeAudio(ctx, path);
                if (transcript === '')
                    return;
                // 第二层保险：估算窗口结束后若残余回声仍被 ASR 成文字，与最近朗读内容相似就直接丢弃。
                if (looksLikeOwnVoice(transcript)) {
                    lastEchoIgnoredAt = Date.now();
                    lastEchoIgnoredTranscript = transcript;
                    return;
                }
                if (!voiceAwake) {
                    if (!matchesWakeWord(transcript, cfg.wakeWord)) {
                        // 待机中：没叫醒词的语音不进记忆/不打开会话/不回答，只留诊断字段。
                        lastWakeIgnoredAt = Date.now();
                        lastWakeIgnoredTranscript = transcript;
                        return;
                    }
                    voiceAwake = true;
                    voiceListener?.setAwake(true);
                }
                // 已唤醒（或未配置唤醒词）：确认后再打断正在播放的 TTS，避免待机时旁人说话把朗读静音。
                clearTts(ctx);
                let effectiveTranscript = stripWakeWords(transcript, cfg.wakeWord);
                if (kwsWakePending) {
                    kwsWakePending = false;
                    // KWS 已在声学上确认唤醒词；云端 ASR 把单独唤醒的短词听错成别的短句时仍按“只叫了唤醒词”处理。
                    const compact = transcript.replace(/[\s\p{P}\p{S}]+/gu, '');
                    if (effectiveTranscript === transcript && compact.length <= 8)
                        effectiveTranscript = '';
                }
                const fastAck = kwsFastAckPromise;
                kwsFastAckPromise = undefined;
                lastVoiceTranscript = transcript;
                lastVoiceAt = Date.now();
                if (isSleepCommand(transcript, cfg.wakeWord)) {
                    voiceAwake = false;
                    kwsWakePending = false;
                    voiceListener?.setAwake(false);
                    await recordCompanion('语音指令：' + transcript.slice(0, 40), '【用户语音】' + transcript);
                    await emit({ text: '好，我先安静了。需要时再叫我就行。', emotion: 'idle' });
                    return;
                }
                if (effectiveTranscript === '') {
                    await recordCompanion('语音唤醒：' + transcript.slice(0, 40), '【用户语音】' + transcript);
                    if (fastAck !== undefined && await fastAck)
                        return;
                    await emit({ text: '我在，你说。', emotion: 'happy' });
                    return;
                }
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
                    const screenInfo = screen;
                    const answer = await answerVoiceQuestion(ctx, {
                        provider: cfg.companionProvider,
                        model: cfg.companionModel,
                        persona: cfg.persona,
                    }, screen, {
                        question: effectiveTranscript,
                        audioText: effectiveProactive() ? recentSystemAudioText(15_000) : '',
                        audioEnergy: effectiveProactive() ? recentAudioEnergy(15_000) : '',
                        recentSummary: memory.summary(10),
                        latestObservation: latestObservationSummary(),
                        watchLog: watchLog.format(8000),
                        longTermMemories: recallLongTerm(transcript + ' ' + (screenInfo.title ?? ''), 5),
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
                        transcript: effectiveTranscript,
                        memorySummary: memory.summary(8),
                        audioContext: effectiveProactive() ? recentSystemAudioText(15_000) : '',
                        observationSummary: latestObservationSummary(),
                        watchLog: watchLog.format(8000),
                        longTermMemories: recallLongTerm(transcript, 5),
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
    const startVoiceListener = (device, minVoicedMs, wakeWords) => {
        if (voiceListener !== undefined)
            return;
        let listener;
        listener = startMicVad({
            ...(device.trim() === '' ? {} : { device: device.trim() }),
            minVoicedMs,
            kwsWakeWords: wakeWords,
            onLocalWake: () => {
                // 本地 KWS 在 VAD 切句/ASR 之前命中：立即进入已唤醒并允许打断 TTS；该句仍会送 ASR 取问题。
                voiceAwake = true;
                kwsWakePending = true;
                lastVoiceAt = Date.now();
                clearTts(ctx);
                // AEC 生效时朗读不会污染麦克风：先立刻回一句「我在。」缩短体感等待；后续 ASR 若拿到问题会继续回答。
                if (voiceListener?.captureInfo?.().aec === true) {
                    kwsFastAckPromise = emit({ text: '我在。', emotion: 'happy' }).then(result => result.spoke).catch(() => false);
                }
            },
            onSpeechStart: () => {
                // 自己正在朗读/尾音窗口：麦克风收到的是扬声器声音，不清空自己的 TTS。
                if (Date.now() < suppressMicUntil)
                    return;
                // 没配唤醒词或已经唤醒时：说话即打断 TTS。
                // 待机且配了唤醒词时，等 ASR 确认命中唤醒词后再在 handleVoiceSegment 里打断，避免旁人说话/电视声一响就静音。
                if (current().wakeWord.trim() === '' || voiceAwake)
                    clearTts(ctx);
            },
            onSegment: (path, ms) => handleVoiceSegment(path, ms),
            onLevel: (level, at) => {
                lastMicAudioLevel = level;
                lastMicAudioLevelAt = at;
            },
            onExit: () => {
                if (voiceListener === listener) {
                    voiceListener = undefined;
                    voiceListenerDevice = '';
                    voiceListenerWakeWords = '';
                    voiceRetryAt = Date.now() + 30_000;
                }
            },
            log: message => logError(message),
        });
        if (listener.isRunning()) {
            voiceListener = listener;
            voiceListenerDevice = device.trim();
            voiceListenerMinMs = minVoicedMs;
            voiceListenerWakeWords = wakeWords;
            lastError = '';
        }
        else {
            listener.stop();
            voiceRetryAt = Date.now() + 30_000;
        }
    };
    function looksLikeOwnVoice(transcript) {
        const now = Date.now();
        const ownLines = [];
        for (const entry of memory.recent(20)) {
            if (entry.kind !== 'emit' || entry.line === undefined)
                continue;
            if (now - entry.at > 90_000)
                continue;
            ownLines.push(entry.line);
        }
        return isEchoOfOwnVoice(transcript, ownLines);
    }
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
                // 只在真正处于陪看上下文时记录电脑声音；不再把每段转写作为上下文注入刷进会话。
                const inWatchContext = pinnedTarget !== undefined || (lastMediaSeenAt > 0 && Date.now() - lastMediaSeenAt < 180_000);
                if (inWatchContext) {
                    void memory.append(entry);
                    watchLog.add('audio', transcript);
                }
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
        voiceListenerMinMs = 0;
        voiceListenerWakeWords = '';
        voiceRetryAt = 0;
        voiceAwake = false;
        kwsWakePending = false;
        kwsFastAckPromise = undefined;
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
        const minVoicedMs = Math.max(0, Math.round(Number(cfg.voiceMinVoicedMs) || 0));
        const wakeWords = cfg.wakeWord.trim();
        if (voiceListener !== undefined && (voiceListenerDevice !== device.trim() || voiceListenerMinMs !== minVoicedMs || voiceListenerWakeWords !== wakeWords))
            stopVoiceListener();
        if (voiceListener === undefined && Date.now() >= voiceRetryAt)
            startVoiceListener(device, minVoicedMs, wakeWords);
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
            const pre = prefilterWatchCandidate(watchPolicy, windowInfo.process, windowInfo.title);
            if (!pre.candidate) {
                lastGateReason = 'prefilter:' + pre.reason;
                lastSceneKind = '';
                return { ok: false, skipped: 'scene-not-watch', message: '当前窗口不在陪看场景策略内（' + pre.reason + '），安静待机' };
            }
            pendingFramePath = join(tmpdir(), 'dsh-windows', 'screen-' + now + '.png');
            let screen;
            // 优先尝试 CUA 窗口截图（隐藏陪伴 Agent 的 cua_run_code 固定程序，不经 LLM 决策）；
            // 首次需要在隐藏会话里授权目标应用，未授权/超时/失败自动回退整屏截图。
            if (Date.now() >= cuaCaptureBackoffUntil) {
                const agentHandle = await ensureVoiceAgent();
                if (agentHandle !== undefined) {
                    try {
                        screen = await captureWindowViaCua(ctx, agentHandle, pendingFramePath, { info: windowInfo, maxEdge: cfg.screenMaxEdge });
                        lastCaptureMode = 'cua-window';
                        lastCaptureNote = '';
                        cuaCaptureBackoffUntil = 0;
                    }
                    catch (error) {
                        lastCaptureNote = 'CUA 窗口截图失败，回退整屏：' + (error instanceof Error ? error.message : String(error));
                        // 授权未完成/应用不匹配时不要每次采样都白等：失败后 60 秒内直接用整屏回退。
                        cuaCaptureBackoffUntil = Date.now() + (pinnedTarget === undefined ? 60_000 : 10_000);
                    }
                }
            }
            if (screen === undefined) {
                if (pinnedTarget !== undefined) {
                    // 用户指定了陪看窗口（例如媒体播放器最小化/关闭）时，CUA 截不到目标不能退回整屏去观察前台 Chrome，
                    // 否则会把别的窗口写成“陪看画面”。目标恢复后下一次采样自动继续；系统声音回环仍照常运行。
                    lastCaptureMode = 'pinned-unavailable';
                    return { ok: false, skipped: 'pinned-unavailable', message: '陪看目标窗口暂不可用（可能最小化或已关闭），等待恢复；不切去观察其它前台窗口' };
                }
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
            const longTermQuery = [windowInfo.title, windowInfo.process, audioText, observationHistory[observationHistory.length - 1]?.scene ?? ''].join(' ');
            const analysisOptions = {
                audioText,
                audioEnergy,
                recentSummary: memory.summary(10),
                longTermMemories: recallLongTerm(longTermQuery, 5),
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
            lastObserverHash = screen.hash;
            lastObserverAudioKey = audioKey;
            lastScreenGrid = screen.grid.slice();
            let playback = observation.playbackState;
            if (playback === 'unknown')
                playback = inferPlaybackStateFromText(observation);
            observation.playbackState = playback;
            let sceneKind = observation.sceneKind;
            if (sceneKind === 'unknown') {
                sceneKind = inferSceneKindFromText({ ...observation, process: observation.process, title: observation.title, playbackState: playback });
            }
            observation.sceneKind = sceneKind;
            lastSceneKind = sceneKind;
            const sceneAllowed = isSceneAllowed(watchPolicy, sceneKind) || isPolicyWhitelisted(watchPolicy, observation.process, observation.title);
            lastGateReason = sceneAllowed ? 'scene-allowed:' + sceneKind : 'scene-blocked:' + sceneKind;
            if (!sceneAllowed) {
                lastObserverError = '';
                return { ok: true, skipped: 'scene-not-allowed', changeScore, message: '场景分类为 ' + sceneKind + '，不在陪看策略内，不记录不发言' };
            }
            lastObservation = observation;
            if (observation.memory.trim() !== '') {
                longTerm.remember({
                    text: observation.memory,
                    kind: /喜欢|偏好|不喜欢|爱看|讨厌|最爱|习惯/.test(observation.memory) ? 'preference' : 'observation',
                    title: observation.title || observation.scene.slice(0, 30),
                    tags: [sceneKind],
                    importance: observation.speakScore >= 80 ? 4 : 3,
                    source: 'observer',
                    at: observation.at,
                    pending: true,
                });
            }
            observationHistory.push({ at: observation.at, scene: observation.scene, activity: observation.activity, notable: observation.notable });
            while (observationHistory.length > 8)
                observationHistory.shift();
            lastObserverError = '';
            const shouldRecordWatch = pinnedTarget !== undefined
                ? isTargetWindowMatch(observation.process, observation.title, pinnedTarget)
                : true;
            let justEnded = false;
            if (shouldRecordWatch) {
                lastMediaSeenAt = observation.at;
                const time = new Date(observation.at).toLocaleTimeString('zh-CN', { hour12: false });
                if (playback === 'playing') {
                    if (watchEnded) {
                        watchEnded = false;
                    }
                    watchHasPlayed = true;
                }
                let skipRepeatedEndedFrame = false;
                if (playback === 'ended' && watchHasPlayed) {
                    if (!watchEnded) {
                        watchEnded = true;
                        justEnded = true;
                        await recordCompanion('播放结束：' + (observation.title || '媒体窗口').slice(0, 40), `【播放结束】[${time}] ${observation.title || observation.process || '媒体窗口'}\n结束画面：${observation.scene || '（未描述）'}\n本段陪看记录 ${watchLog.entries.length} 条；想回顾可以说“刚才视频讲了什么”。`);
                        const episodeText = watchLog.format(700);
                        longTerm.upsertEpisode({
                            title: observation.title || '共同观看',
                            text: episodeText !== '' ? episodeText : observation.scene,
                            at: observation.at,
                            maxChars: 900,
                        });
                    }
                    skipRepeatedEndedFrame = true;
                }
                else if (watchEnded) {
                    // 结束后播放器会停在片头/结束画面（模型可能标 paused）；保持“已结束”状态直到重新 playing 或换视频。
                    skipRepeatedEndedFrame = true;
                }
                if (!skipRepeatedEndedFrame) {
                    watchLog.add('observe', [observation.scene, observation.activity, observation.notable].filter(part => part !== '').join(' / '), observation.at);
                }
            }
            else if (pinnedTarget === undefined) {
                watchEnded = false;
                watchHasPlayed = false;
            }
            // 是否开口：评分阈值 + 冷却 + 每小时上限（采样频率与开口频率解耦）。
            let spoke = false;
            const score = Math.max(0, Math.min(100, cfg.minSpeakScore));
            const cooldownMs = clamp(cfg.minSpeakIntervalSeconds, 10, 3600) * 1000;
            spokeTimes = spokeTimes.filter(at => Date.now() - at < 60 * 60 * 1000);
            if (observation.speakScore >= score
                && observation.line.trim() !== ''
                && (!watchEnded || justEnded)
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
                    playbackState: observation.playbackState,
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
        const micInfo = voiceListener?.captureInfo?.();
        return {
            enabled: cfg.enabled,
            proactiveEnabled: cfg.proactiveEnabled,
            proactiveOverride: runtimeProactive ?? null,
            proactiveEffective: effectiveProactive(),
            voiceEnabled: cfg.voiceEnabled,
            voiceListenEnabled: cfg.voiceListenEnabled,
            wakeWord: cfg.wakeWord,
            voiceListening: voiceListener !== undefined,
            voiceAwake,
            voiceDevice: micInfo?.device ?? (voiceListener !== undefined ? voiceListenerDevice : null),
            micBackend: micInfo?.backend ?? null,
            micEchoCancellation: micInfo?.aec ?? false,
            micOutputDevice: micInfo?.outputDevice ?? null,
            micCaptureNote: micInfo?.note ?? null,
            localWakeKws: voiceListener?.kwsInfo?.() ?? null,
            micAudioLevel: lastMicAudioLevelAt === 0 ? null : Number(lastMicAudioLevel.toFixed(4)),
            micAudioLevelAt: lastMicAudioLevelAt === 0 ? null : lastMicAudioLevelAt,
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
            lastTtsError: lastTtsError === '' ? null : lastTtsError,
            lastTtsLatencyMs,
            lastVoiceAt: lastVoiceAt === 0 ? null : lastVoiceAt,
            lastVoiceTranscript: lastVoiceTranscript === '' ? null : lastVoiceTranscript,
            lastWakeIgnoredAt: lastWakeIgnoredAt === 0 ? null : lastWakeIgnoredAt,
            lastWakeIgnoredTranscript: lastWakeIgnoredTranscript === '' ? null : lastWakeIgnoredTranscript,
            lastEchoIgnoredAt: lastEchoIgnoredAt === 0 ? null : lastEchoIgnoredAt,
            lastEchoIgnoredTranscript: lastEchoIgnoredTranscript === '' ? null : lastEchoIgnoredTranscript,
            ttsSuppressUntil: suppressMicUntil === 0 ? null : suppressMicUntil,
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
            longTermEntries: longTerm.count(),
            watchPlayback: { ended: watchEnded, hasPlayed: watchHasPlayed },
            watchPolicy,
            lastSceneKind: lastSceneKind === '' ? null : lastSceneKind,
            lastGateReason: lastGateReason === '' ? null : lastGateReason,
            watchTargetMode: pinnedTarget === undefined ? 'foreground' : 'pinned',
            watchTarget: pinnedTarget ?? null,
            lastError: lastError === '' ? null : lastError,
        };
    };
    const MNEMON_SPACE_NAME = 'windows-companion';
    const nestedToolText = async (exec, name, args) => {
        const tools = ctx.tools;
        if (exec.agent === undefined || typeof tools?.execute !== 'function')
            throw new Error('需要模型在 turn 内调用');
        const batch = await tools.execute({
            calls: [{ type: 'tool-call', id: 'companion-' + name + '-' + Date.now().toString(36), name, arguments: JSON.stringify(args) }],
            agent: exec.agent,
            signal: exec.signal ?? AbortSignal.timeout(20_000),
        });
        const result = batch.results?.[0]?.result;
        if (result === undefined)
            throw new Error(name + ' 没有返回结果');
        const contentText = (result.content ?? []).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n');
        if (result.isError === true)
            throw new Error(contentText || (name + ' 调用失败'));
        return contentText !== '' ? contentText : JSON.stringify(result.value ?? '');
    };
    const resolveMnemonSpaceId = async (exec) => {
        const text = await nestedToolText(exec, 'mnemon_memory_bodies', {});
        let parsed;
        try {
            parsed = JSON.parse(text);
        }
        catch {
            parsed = undefined;
        }
        const items = parsed?.items;
        if (Array.isArray(items)) {
            const found = items.find(item => item !== null && typeof item === 'object' && item.name === MNEMON_SPACE_NAME);
            if (typeof found?.id === 'string' && found.id !== '')
                return found.id;
        }
        // 有些投影会把目录裹成结构化文本，兜底按名字找相邻 id。
        const match = /"name"\s*:\s*"windows-companion"[\s\S]{0,400}?"id"\s*:\s*"([^"]+)"/.exec(text) ?? /"id"\s*:\s*"([^"]+)"[\s\S]{0,400}?"name"\s*:\s*"windows-companion"/.exec(text);
        if (match?.[1] !== undefined)
            return match[1];
        throw new Error('dsh-mnemon 中找不到名为 windows-companion 的记忆空间');
    };
    const normalizeMemoryCompare = (text) => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
    const parseMnemonRecallItems = (text) => {
        try {
            const parsed = JSON.parse(text);
            const raw = Array.isArray(parsed.results) ? parsed.results : Array.isArray(parsed.items) ? parsed.items : Array.isArray(parsed.memories) ? parsed.memories : [];
            const out = [];
            for (const item of raw) {
                if (item === null || typeof item !== 'object')
                    continue;
                const record = item;
                const content = [record.content, record.text, record.memory, record.insight, record.body].find(value => typeof value === 'string');
                const id = [record.id, record.insightId, record.memoryId].find(value => typeof value === 'string');
                if (content !== undefined)
                    out.push({ ...(id === undefined ? {} : { id }), content });
            }
            return out;
        }
        catch {
            return [];
        }
    };
    const recallForDedup = async (exec, spaceId, query) => {
        const text = await nestedToolText(exec, 'mnemon_recall', { query: query.slice(0, 300), memoryBodyIds: [spaceId], limit: 5 });
        return parseMnemonRecallItems(text);
    };
    const findDuplicate = (items, text) => {
        const target = normalizeMemoryCompare(text);
        if (target === '')
            return undefined;
        return items.find(item => {
            const candidate = normalizeMemoryCompare(item.content ?? '');
            if (candidate === '')
                return false;
            if (candidate === target)
                return true;
            // 很短的内容才允许互相包含；长摘要只认接近原文，避免误把不同意思合并。
            const shorter = candidate.length < target.length ? candidate : target;
            const longer = candidate.length < target.length ? target : candidate;
            return shorter.length >= 8 && longer.includes(shorter) && longer.length - shorter.length <= 8;
        });
    };
    const flushPendingLongTermToMnemon = async (exec, spaceId) => {
        let synced = 0;
        for (const entry of longTerm.pendingEntries().slice(0, 8)) {
            try {
                // 写入 mnemon 前先在同一记忆空间检索：近似重复只标记同步，不重复写。
                const existing = await recallForDedup(exec, spaceId, entry.text);
                if (findDuplicate(existing, entry.text) !== undefined) {
                    longTerm.markSynced([entry.id]);
                    synced += 1;
                    continue;
                }
                await nestedToolText(exec, 'mnemon_remember', {
                    content: entry.text.slice(0, 500),
                    importance: entry.importance,
                    tags: ['companion', entry.kind],
                    memoryBodyId: spaceId,
                });
                longTerm.markSynced([entry.id]);
                synced += 1;
            }
            catch {
                // 可能是本轮 mnemon recall 配额已用尽或 mnemon 暂不可用：保持 pending，下一轮再同步。
                break;
            }
        }
        return synced;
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
            const longTermText = longTerm.format(longTerm.list(8));
            return recent
                + (timeline === '' ? '' : '\n\n【最近陪看记录（画面观察 + 视频/游戏声音转写，按时间顺序）】\n' + timeline)
                + (longTermText === '' ? '' : '\n\n【长期记忆（最近/重要）】\n' + longTermText);
        },
    }));
    register(defineTool({
        name: 'companion_memory',
        description: '管理长期记忆：正式数据在 dsh-mnemon 记忆空间 windows-companion。在模型 turn 内会实际调用 mnemon_recall/mnemon_remember/mnemon_forget，并同步本地缓存。action=list 列出；action=search + query 检索；action=remember + text 记住（写入前会检索同空间，重复则跳过；可带 pendingId 标记本地待同步条目已处理）；action=update + oldId + text 用新版本替换旧记忆（先 mnemon_forget 旧 id 再写新内容）；action=forget + id 删除；action=ack + id 把本地待同步条目标记为已处理（重复/一次性，不写 mnemon）；action=flush 将本地 pending 自动捕获条目检索去重后同步到 mnemon。用户说“记住…/你忘了/查查你对我的记忆/更新记忆”时使用。',
        parameters: {
            action: { type: 'string', required: true, description: 'list / search / remember / update / forget / ack / flush' },
            query: { type: 'string', description: 'search 的检索词' },
            text: { type: 'string', description: 'remember/update 要记住的内容' },
            kind: { type: 'string', description: 'remember/update 的类型：fact / preference（可选）' },
            id: { type: 'string', description: 'forget 要删除的 mnemon 记忆 id；ack 要标记的本地 pending 条目 id' },
            oldId: { type: 'string', description: 'update 要被替换的旧 mnemon 记忆 id' },
            pendingId: { type: 'string', description: 'remember/update 处理的是本地 pending 条目时，成功后标记该条目已同步' },
            limit: { type: 'number', description: 'list/search 最多返回条数（默认 20/5）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const input = args;
            const action = String(input.action ?? '').trim().toLowerCase();
            const turnExec = (exec ?? {});
            const inTurn = turnExec.agent !== undefined;
            let spaceId;
            let spaceError;
            if (inTurn) {
                try {
                    spaceId = await resolveMnemonSpaceId(turnExec);
                }
                catch (error) {
                    spaceError = error instanceof Error ? error.message : String(error);
                }
            }
            const markPending = (pendingId) => {
                if (pendingId !== undefined && pendingId !== '')
                    longTerm.markSynced([pendingId]);
            };
            if (action === 'flush') {
                if (spaceId === undefined)
                    return JSON.stringify({ ok: false, source: 'local-pending', pending: longTerm.pendingEntries().length, warning: spaceError ?? 'flush 需要在模型 turn 内调用' }, null, 2);
                const synced = await flushPendingLongTermToMnemon(turnExec, spaceId);
                return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, synced, pending: longTerm.pendingEntries().length }, null, 2);
            }
            if (action === 'ack') {
                const pendingId = String(input.id ?? input.pendingId ?? '').trim();
                if (pendingId === '')
                    return JSON.stringify({ ok: false, message: 'ack 需要 id（本地 pending 条目 id）' }, null, 2);
                longTerm.markSynced([pendingId]);
                return JSON.stringify({ ok: true, acked: pendingId, pending: longTerm.pendingEntries().length }, null, 2);
            }
            if (action === 'update') {
                const text = String(input.text ?? '').trim();
                const oldId = String(input.oldId ?? '').trim();
                if (text === '')
                    return JSON.stringify({ ok: false, message: 'update 需要 text' });
                if (oldId === '')
                    return JSON.stringify({ ok: false, message: 'update 需要 oldId（旧的 mnemon 记忆 id，可先 search 获取）' });
                const kind = input.kind === 'preference' ? 'preference' : 'fact';
                const importance = kind === 'preference' ? 5 : 4;
                if (spaceId === undefined)
                    return JSON.stringify({ ok: false, source: 'local-pending', message: spaceError ?? 'update 需要在模型 turn 内调用' }, null, 2);
                try {
                    const forgot = await nestedToolText(turnExec, 'mnemon_forget', { id: oldId, memoryBodyId: spaceId });
                    const remembered = await nestedToolText(turnExec, 'mnemon_remember', { content: text.slice(0, 500), importance, tags: ['companion', kind, 'updated'], memoryBodyId: spaceId });
                    longTerm.remember({ text, kind, importance, source: 'mnemon-mirror' });
                    markPending(input.pendingId);
                    return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, replaced: oldId, forgot, result: remembered }, null, 2);
                }
                catch (error) {
                    return JSON.stringify({ ok: false, source: 'mnemon', message: '更新 mnemon 记忆失败：' + (error instanceof Error ? error.message : String(error)) }, null, 2);
                }
            }
            if (action === 'remember') {
                const text = String(input.text ?? '').trim();
                if (text === '')
                    return JSON.stringify({ ok: false, message: 'remember 需要 text' });
                const kind = input.kind === 'preference' ? 'preference' : 'fact';
                const importance = kind === 'preference' ? 5 : 4;
                if (spaceId !== undefined) {
                    try {
                        // 写入前先检索同一空间：完全相同/近似重复就跳过，避免长期记忆越来越多重复条目。
                        let warning;
                        try {
                            const existing = await recallForDedup(turnExec, spaceId, text);
                            const duplicate = findDuplicate(existing, text);
                            if (duplicate !== undefined) {
                                longTerm.remember({ text, kind, importance, source: 'mnemon-mirror' });
                                markPending(input.pendingId);
                                return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, skipped: 'duplicate', existing: duplicate }, null, 2);
                            }
                        }
                        catch (dedupError) {
                            warning = '去重检索失败（可能本轮召回配额已用尽），继续写入：' + (dedupError instanceof Error ? dedupError.message : String(dedupError));
                        }
                        const mnemonResult = await nestedToolText(turnExec, 'mnemon_remember', {
                            content: text.slice(0, 500),
                            importance,
                            tags: ['companion', kind],
                            memoryBodyId: spaceId,
                        });
                        longTerm.remember({ text, kind, importance, source: 'mnemon-mirror' });
                        markPending(input.pendingId);
                        return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, result: mnemonResult, ...(warning === undefined ? {} : { warning }) }, null, 2);
                    }
                    catch (error) {
                        return JSON.stringify({ ok: false, source: 'mnemon', message: '写入 mnemon 失败：' + (error instanceof Error ? error.message : String(error)) }, null, 2);
                    }
                }
                const entry = longTerm.remember({ text, kind, importance, source: 'user-command', pending: true });
                return JSON.stringify({ ok: entry !== undefined, source: 'local-pending', entry: entry ?? null, warning: spaceError ?? (inTurn ? undefined : '不在模型 turn 内：只写本地缓存，稍后同步 mnemon') }, null, 2);
            }
            if (action === 'forget') {
                const id = String(input.id ?? '').trim();
                if (id === '')
                    return JSON.stringify({ ok: false, message: 'forget 需要 id' });
                const localForgot = longTerm.forget(id);
                if (spaceId !== undefined) {
                    try {
                        const mnemonResult = await nestedToolText(turnExec, 'mnemon_forget', { id, memoryBodyId: spaceId });
                        return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, id, localForgot, result: mnemonResult }, null, 2);
                    }
                    catch (error) {
                        return JSON.stringify({ ok: localForgot, source: 'local-pending', id, warning: 'mnemon 删除失败：' + (error instanceof Error ? error.message : String(error)) }, null, 2);
                    }
                }
                return JSON.stringify({ ok: localForgot, source: 'local-pending', id, warning: spaceError ?? '不在模型 turn 内：只删了本地缓存' }, null, 2);
            }
            if (action === 'search') {
                const query = String(input.query ?? '').trim();
                const limit = Math.max(1, Math.min(30, Number(input.limit) || 5));
                if (spaceId !== undefined) {
                    try {
                        const mnemonResult = await nestedToolText(turnExec, 'mnemon_recall', { query, memoryBodyIds: [spaceId], limit });
                        return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, mnemon: mnemonResult, localCache: longTerm.recall(query, { limit }), pending: longTerm.pendingEntries().length }, null, 2);
                    }
                    catch (error) {
                        return JSON.stringify({ ok: true, source: 'local-cache', warning: 'mnemon 检索失败，回退本地缓存：' + (error instanceof Error ? error.message : String(error)), memories: longTerm.recall(query, { limit }) }, null, 2);
                    }
                }
                return JSON.stringify({ ok: true, source: 'local-cache', warning: spaceError, memories: longTerm.recall(query, { limit }) }, null, 2);
            }
            if (spaceId !== undefined) {
                try {
                    const mnemonResult = await nestedToolText(turnExec, 'mnemon_recall', { query: '用户偏好 习惯 重要事实 共同回忆', memoryBodyIds: [spaceId], limit: Math.max(1, Math.min(30, Number(input.limit) || 10)) });
                    return JSON.stringify({ ok: true, source: 'mnemon', space: MNEMON_SPACE_NAME, spaceId, mnemon: mnemonResult, localPending: longTerm.pendingEntries().length }, null, 2);
                }
                catch (error) {
                    return JSON.stringify({ ok: true, source: 'local-cache', warning: 'mnemon 读取失败，回退本地缓存：' + (error instanceof Error ? error.message : String(error)), memories: longTerm.list(Number(input.limit) || 20) }, null, 2);
                }
            }
            const rows = longTerm.list(Math.max(1, Math.min(100, Number(input.limit) || 20)));
            return JSON.stringify({ ok: true, source: 'local-cache', total: longTerm.count(), pending: longTerm.pendingEntries().length, warning: spaceError, memories: rows }, null, 2);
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
        name: 'companion_watch_policy',
        description: '查看/动态修改陪看场景策略（默认只陪看 video 视频 + game 游戏，其他办公/聊天/浏览器普通页面安静待机）。action=get 查看；action=set 可传 scenes（逗号分隔：video,game,other）、allowProcesses（逗号分隔的进程名白名单，如 Weixin）、allowTitles（逗号分隔的窗口标题片段白名单）；action=reset 恢复默认。例如用户说“以后只在看视频和打游戏时陪看”就 set scenes="video,game"；“微信也陪看”就加 allowProcesses="Weixin"；“什么都能陪看”就 scenes="video,game,other"。',
        parameters: {
            action: { type: 'string', required: true, description: 'get / set / reset' },
            scenes: { type: 'string', description: '陪看场景，逗号分隔：video,game,other（set 可选）' },
            allowProcesses: { type: 'string', description: '额外允许的进程名，逗号分隔（set 可选）' },
            allowTitles: { type: 'string', description: '额外允许的窗口标题片段，逗号分隔（set 可选）' },
        },
        output: textOutput(),
        isConcurrencySafe: () => false,
        execute: async (args) => {
            const input = args;
            const action = String(input.action ?? '').trim().toLowerCase();
            const split = (value) => value === undefined ? undefined : value.split(/[,，\s]+/).map(item => item.trim()).filter(item => item !== '');
            if (action === 'reset') {
                watchPolicy = normalizeWatchPolicy(DEFAULT_WATCH_POLICY);
                saveWatchPolicySync(policyFile, watchPolicy);
                return JSON.stringify({ ok: true, watchPolicy }, null, 2);
            }
            if (action === 'set') {
                const patch = {};
                const scenes = split(input.scenes);
                const allowProcesses = split(input.allowProcesses);
                const allowTitles = split(input.allowTitles);
                if (scenes !== undefined)
                    patch.scenes = scenes;
                if (allowProcesses !== undefined)
                    patch.allowProcesses = allowProcesses;
                if (allowTitles !== undefined)
                    patch.allowTitles = allowTitles;
                watchPolicy = normalizeWatchPolicy(patch, watchPolicy);
                saveWatchPolicySync(policyFile, watchPolicy);
                lastGateReason = 'policy-updated';
                return JSON.stringify({ ok: true, watchPolicy }, null, 2);
            }
            return JSON.stringify({ ok: true, watchPolicy, lastSceneKind: lastSceneKind === '' ? null : lastSceneKind, lastGateReason: lastGateReason === '' ? null : lastGateReason }, null, 2);
        },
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
                watchEnded = false;
                watchHasPlayed = false;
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
                watchEnded = false;
                watchHasPlayed = false;
                return JSON.stringify({ ok: true, mode: 'pinned', target: pinnedTarget, message: '已设置陪看目标窗口：' + pinnedTarget.title }, null, 2);
            }
            return 'action 必须是 list / set / clear / status';
        },
    }));
    register(defineTool({
        name: 'companion_set_proactive',
        description: '本次运行临时开关「主动发言 / 后台陪看」（插件总开关关闭时无效）。开=后台陪看：截屏+听电脑声音+值得时主动搭话；关=不后台看/听/不主动说话（麦克风语音提问是否可用取决于设置页「语音聆听」开关）。持久化请到设置页改“主动发言”并保存。',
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
        {
            const micNow = voiceListener?.captureInfo?.();
            if (!voiceAwake && micNow?.backend === 'dshow' && micNow.note?.startsWith('AEC 采集不可用') === true && Date.now() >= aecRetryAt) {
                // 原生 AEC 启动失败回退后，每 60 秒在待机时重试一次；成功则自动切回 AEC。
                aecRetryAt = Date.now() + 60_000;
                stopVoiceListener();
            }
        }
        if (voiceAwake) {
            const cfgNow = current();
            if (shouldAutoSleep(Date.now(), lastVoiceAt, cfgNow.voiceAwakeTimeoutSeconds)) {
                voiceAwake = false;
                kwsWakePending = false;
                voiceListener?.setAwake(false);
            }
        }
        void tickProactive();
    }, 1000);
    const timer = housekeeping;
    if (typeof timer.unref === 'function')
        timer.unref();
    // 统一会话：插件启用时加载现有隐藏陪伴会话（只恢复会话/改标题/补录记录，不截屏、不监听、不主动说话）。
    if (current().enabled) {
        void (async () => {
            await memory.load();
            await ensureVoiceAgent();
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
