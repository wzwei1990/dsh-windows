import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
/** 持续采麦克风，用 VAD 切出“一句话”的 wav；返回停止函数。 */
export function startMicVad(options) {
    const device = options.device?.trim() !== '' && options.device !== undefined ? options.device : undefined;
    const args = ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', 'audio=' + (device ?? 'default')];
    args.push('-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1');
    const child = spawn('ffmpeg', args, { windowsHide: true });
    let vad = { speaking: false, silenceFor: 0 };
    let pending = Buffer.alloc(0);
    let speech = Buffer.alloc(0);
    let speechMs = 0;
    let stopped = false;
    const handleFrame = (frame) => {
        const level = rms16le(frame);
        const result = vadStep(vad, level, FRAME_MS, {
            threshold: options.threshold ?? 0.015,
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
            return;
        }
        if (vad.speaking) {
            speech = Buffer.concat([speech, frame]);
            speechMs += FRAME_MS;
            if (speechMs >= 20_000) {
                speechMs = 0;
            }
            return;
        }
        if (result.ended && speech.length > 0) {
            const path = join(tmpdir(), 'dsh-windows', 'mic-seg-' + Date.now() + '.wav');
            const wav = wavOf(speech);
            speech = Buffer.alloc(0);
            void mkdir(dirname(path), { recursive: true })
                .then(() => writeFile(path, wav))
                .then(() => options.onSegment(path, speechMs))
                .catch(() => undefined);
            speechMs = 0;
        }
    };
    child.stdout?.on('data', (chunk) => {
        if (stopped)
            return;
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= FRAME_BYTES) {
            handleFrame(pending.subarray(0, FRAME_BYTES));
            pending = pending.subarray(FRAME_BYTES);
        }
    });
    child.on('error', error => options.log?.('麦克风启动失败: ' + error.message));
    return {
        stop: () => {
            stopped = true;
            try {
                child.kill();
            }
            catch { /* ignore */ }
        },
    };
}
