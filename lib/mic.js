import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { createLocalKws } from './kws.js';
import { rms16le, vadStep } from './vad.js';
const SAMPLE_RATE = 16_000;
const FRAME_MS = 100;
const FRAME_BYTES = (SAMPLE_RATE * FRAME_MS) / 1000 * 2;
function wavOf(pcm) {
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(SAMPLE_RATE, 24);
    header.writeUInt32LE(SAMPLE_RATE * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
}
/** 解析 ffmpeg `-list_devices true -f dshow -i dummy` 输出里的音频设备名。 */
export function parseDshowAudioDevices(output) {
    const devices = [];
    let inAudio = false;
    for (const line of output.split(/\r?\n/)) {
        if (/DirectShow audio devices/i.test(line)) {
            inAudio = true;
            continue;
        }
        if (/DirectShow video devices/i.test(line)) {
            inAudio = false;
            continue;
        }
        if (!inAudio || /Alternative name/i.test(line))
            continue;
        const match = /"([^"]+)"/.exec(line);
        if (match?.[1] !== undefined && match[1].trim() !== '' && !devices.includes(match[1].trim()))
            devices.push(match[1].trim());
    }
    return devices;
}
/** 枚举本机 DirectShow 音频输入设备。Windows 上 ffmpeg dshow 的 `audio=default` 不是有效设备名。 */
export function listDshowAudioDevices() {
    try {
        const result = spawnSync('ffmpeg', ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 8_000,
        });
        const output = String(result.stderr ?? '') + '\n' + String(result.stdout ?? '');
        return parseDshowAudioDevices(output);
    }
    catch {
        return [];
    }
}
export function resolveAecCaptureBinary() {
    const override = process.env.DSH_WINDOWS_CAPTURE_BIN?.trim();
    if (override !== undefined && override !== '' && existsSync(override))
        return override;
    if (process.platform !== 'win32')
        return undefined;
    try {
        const candidate = fileURLToPath(new URL('../prebuilds/win32-x64/dsh-windows-voice-capture.exe', import.meta.url));
        return existsSync(candidate) ? candidate : undefined;
    }
    catch {
        return undefined;
    }
}
/** 把 AEC 程序输出的 16k 单声道 Float32 转成现有 VAD/wav 管线用的 S16LE。 */
function float32ToS16(buffer) {
    const samples = Math.floor(buffer.length / 4);
    const out = Buffer.allocUnsafe(samples * 2);
    for (let i = 0; i < samples; i += 1) {
        const value = Math.max(-1, Math.min(1, buffer.readFloatLE(i * 4)));
        out.writeInt16LE(Math.round(value * 32767), i * 2);
    }
    return out;
}
/** 持续采麦克风，用 VAD 切出“一句话”的 wav；返回停止函数。
 * Windows 默认优先使用 WASAPI loopback + WebRTC AEC3 原生采集（消除扬声器 TTS 回声），
 * 程序缺失/启动失败时自动回退 ffmpeg DirectShow 采集。 */
export function startMicVad(options) {
    const configured = options.device?.trim() ?? '';
    const explicitDevice = configured !== '' && configured.toLowerCase() !== 'default' ? configured : '';
    let vad = { speaking: false, silenceFor: 0 };
    let pending = Buffer.alloc(0);
    let speech = Buffer.alloc(0);
    let speechMs = 0;
    let voicedMs = 0;
    let stopped = false;
    let running = true;
    let reportedError = false;
    let activeChild;
    let readyTimer;
    let backendInfo = { backend: 'dshow', device: explicitDevice, aec: false, outputDevice: null };
    const localKws = options.kwsWakeWords !== undefined && options.kwsWakeWords.trim() !== ''
        ? createLocalKws({ wakeWords: options.kwsWakeWords })
        : undefined;
    const kwsEnabled = localKws?.info().enabled === true;
    let awake = false;
    const handleFrame = (frame) => {
        const level = rms16le(frame);
        const threshold = options.threshold ?? 0.015;
        const minVoicedMs = Math.max(0, options.minVoicedMs ?? 250);
        try {
            options.onLevel?.(level, Date.now());
        }
        catch { /* 忽略状态回调异常 */ }
        // 待机时在本机 PCM 上跑 KWS：命中唤醒词立即切到已唤醒，只让这一句进入后续 ASR；其余语音直接丢。
        if (kwsEnabled && !awake && localKws !== undefined) {
            const hit = localKws.feed(frame);
            if (hit !== null) {
                awake = true;
                try {
                    options.onLocalWake?.(hit);
                }
                catch { /* 忽略回调异常 */ }
            }
        }
        const result = vadStep(vad, level, FRAME_MS, {
            threshold,
            silenceMs: options.silenceMs ?? 800,
        });
        vad = result.state;
        if (result.started) {
            try {
                options.onSpeechStart?.();
            }
            catch { /* 忽略打断回调异常 */ }
            speech = Buffer.from(frame);
            speechMs = FRAME_MS;
            voicedMs = level >= threshold ? FRAME_MS : 0;
            return;
        }
        if (vad.speaking) {
            speech = Buffer.concat([speech, frame]);
            speechMs += FRAME_MS;
            if (level >= threshold)
                voicedMs += FRAME_MS;
            if (speechMs >= 20_000) {
                speechMs = 0;
            }
            return;
        }
        if (result.ended && speech.length > 0) {
            const enough = voicedMs >= minVoicedMs && (!kwsEnabled || awake);
            const path = join(tmpdir(), 'dsh-windows', 'mic-seg-' + Date.now() + '.wav');
            const wav = wavOf(speech);
            speech = Buffer.alloc(0);
            if (enough) {
                void mkdir(dirname(path), { recursive: true })
                    .then(() => writeFile(path, wav))
                    .then(() => options.onSegment(path, speechMs))
                    .catch(() => undefined);
            }
            speechMs = 0;
            voicedMs = 0;
        }
    };
    const feedPcm16 = (chunk) => {
        if (stopped || reportedError)
            return;
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= FRAME_BYTES) {
            handleFrame(pending.subarray(0, FRAME_BYTES));
            pending = pending.subarray(FRAME_BYTES);
        }
    };
    const reportExit = (message) => {
        if (stopped || reportedError)
            return;
        reportedError = true;
        running = false;
        if (readyTimer !== undefined) {
            clearTimeout(readyTimer);
            readyTimer = undefined;
        }
        options.log?.(message);
        try {
            options.onExit?.(message);
        }
        catch { /* 忽略回调异常 */ }
    };
    const startDshow = (reason) => {
        if (stopped || reportedError)
            return;
        let device = explicitDevice;
        if (device === '') {
            const available = listDshowAudioDevices();
            device = available[0] ?? '';
        }
        if (device === '') {
            reportExit('没有找到可用的麦克风设备（ffmpeg DirectShow 未枚举到音频输入）；请在设置页填写 voiceDevice 或检查系统录音权限' + (reason === undefined ? '' : '；' + reason));
            return;
        }
        backendInfo = { backend: 'dshow', device, aec: false, outputDevice: null, ...(reason === undefined ? {} : { note: reason }) };
        const args = ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', 'audio=' + device, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'];
        const child = spawn('ffmpeg', args, { windowsHide: true });
        activeChild = child;
        running = true;
        let stderrText = '';
        child.stdout?.on('data', (chunk) => { if (activeChild === child)
            feedPcm16(chunk); });
        child.stderr?.on('data', (chunk) => { if (activeChild === child)
            stderrText = (stderrText + chunk.toString('utf8')).slice(-1200); });
        child.on('error', error => {
            if (activeChild !== child)
                return;
            reportExit('麦克风启动失败（ffmpeg）: ' + error.message);
        });
        child.on('exit', (code, signal) => {
            if (stopped || activeChild !== child)
                return;
            const detail = stderrText.trim().replace(/\s+/g, ' ').slice(0, 400);
            reportExit('麦克风采集进程退出（ffmpeg code=' + String(code) + (signal === null ? '' : ', signal=' + signal) + '）' + (detail === '' ? '' : ': ' + detail));
        });
    };
    const startNativeAec = (binary) => {
        const child = spawn(binary, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        activeChild = child;
        running = true;
        backendInfo = { backend: 'wasapi-aec3', device: '正在启动 AEC 采集…', aec: false, outputDevice: null };
        let stderrBuffer = '';
        let stderrText = '';
        let nativeError = '';
        let ready = false;
        let nativePending = Buffer.alloc(0);
        const decoder = new StringDecoder('utf8');
        const consumeLines = () => {
            let newline = stderrBuffer.indexOf('\n');
            while (newline >= 0) {
                const line = stderrBuffer.slice(0, newline).trim();
                stderrBuffer = stderrBuffer.slice(newline + 1);
                newline = stderrBuffer.indexOf('\n');
                if (line === '')
                    continue;
                try {
                    const event = JSON.parse(line);
                    if (event.event === 'ready' && !ready) {
                        ready = true;
                        if (readyTimer !== undefined) {
                            clearTimeout(readyTimer);
                            readyTimer = undefined;
                        }
                        backendInfo = {
                            backend: 'wasapi-aec3',
                            device: typeof event.input === 'string' && event.input !== '' ? event.input : 'default',
                            aec: event.aec !== false,
                            outputDevice: typeof event.output === 'string' && event.output !== '' ? event.output : null,
                        };
                        running = true;
                    }
                    else if (event.event === 'error') {
                        nativeError = String(event.code ?? 'failed') + ': ' + String(event.message ?? '');
                    }
                }
                catch {
                    stderrText = (stderrText + ' ' + line).slice(-1200);
                }
            }
        };
        const failNative = (reason) => {
            if (stopped || reportedError || activeChild !== child)
                return;
            activeChild = undefined;
            if (readyTimer !== undefined) {
                clearTimeout(readyTimer);
                readyTimer = undefined;
            }
            try {
                child.stdin?.end();
            }
            catch { /* ignore */ }
            try {
                child.kill();
            }
            catch { /* ignore */ }
            const detail = stderrText.trim().replace(/\s+/g, ' ').slice(0, 300);
            const message = nativeError !== '' ? nativeError : reason + (detail === '' ? '' : ': ' + detail);
            if (nativeError.startsWith('mic-denied')) {
                reportExit('麦克风权限被拒绝（WASAPI AEC 采集）：' + message);
                return;
            }
            // 原生 AEC 不可用时降级到原有 DirectShow 采集（此时只能靠文字回声过滤兜底）。
            startDshow('AEC 采集不可用（' + message + '），已回退普通麦克风采集');
        };
        // 首次启动时 Windows 音频服务/默认设备可能较慢，给足冷启动时间；超时才降级 DirectShow。
        readyTimer = setTimeout(() => { if (!ready)
            failNative('AEC 采集启动超时（12 秒）'); }, 12_000);
        const timer = readyTimer;
        if (typeof timer.unref === 'function')
            timer.unref();
        child.stderr?.on('data', (chunk) => {
            if (stopped || activeChild !== child)
                return;
            stderrBuffer += decoder.write(chunk);
            consumeLines();
        });
        child.stdout?.on('data', (chunk) => {
            if (stopped || activeChild !== child)
                return;
            nativePending = Buffer.concat([nativePending, chunk]);
            const nativeFrameBytes = (SAMPLE_RATE * FRAME_MS / 1000) * 4;
            while (nativePending.length >= nativeFrameBytes) {
                const floatFrame = nativePending.subarray(0, nativeFrameBytes);
                nativePending = nativePending.subarray(nativeFrameBytes);
                handleFrame(float32ToS16(floatFrame));
            }
        });
        child.on('error', error => failNative('进程启动失败: ' + error.message));
        child.on('exit', (code, signal) => {
            if (stopped || activeChild !== child)
                return;
            stderrBuffer += decoder.end();
            consumeLines();
            failNative('采集进程退出（code=' + String(code) + (signal === null ? '' : ', signal=' + signal) + '）');
        });
    };
    // 指定了非默认麦克风设备名时尊重用户设置，走 DirectShow；否则优先 WASAPI AEC3。
    const binary = explicitDevice === '' ? (options.captureBinary ?? resolveAecCaptureBinary()) : undefined;
    if (binary !== undefined && existsSync(binary))
        startNativeAec(binary);
    else
        startDshow();
    return {
        stop: () => {
            stopped = true;
            running = false;
            if (readyTimer !== undefined) {
                clearTimeout(readyTimer);
                readyTimer = undefined;
            }
            const child = activeChild;
            activeChild = undefined;
            if (child !== undefined) {
                try {
                    child.stdin?.end();
                }
                catch { /* ignore */ }
                try {
                    child.kill();
                }
                catch { /* ignore */ }
            }
            localKws?.close();
        },
        get device() { return backendInfo.device; },
        isRunning: () => running && !stopped && !reportedError,
        captureInfo: () => backendInfo,
        setAwake: (next) => {
            awake = next;
            if (!next)
                localKws?.reset();
        },
        kwsInfo: () => localKws?.info() ?? null,
    };
}
