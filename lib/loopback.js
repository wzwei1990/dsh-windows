/**
 * 独立的系统音频回环通道：用 Windows WASAPI loopback 采集默认播放设备的声音
 * （游戏/视频/系统声音），与麦克风通道完全分开。
 *
 * 本机不依赖 Stereo Mix 或第三方虚拟声卡：首次使用时把内嵌的 C# 助手用系统自带的
 * csc.exe 编译到临时目录并缓存；助手把默认输出设备的声音转成 16k 单声道 s16le PCM
 * 从 stdout 吐出，这里复用 VAD 切成段，再交给 dsh-tts ASR → 隐藏语音陪伴会话。
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rms16le, vadStep } from './vad.js';
const SAMPLE_RATE = 16_000;
const FRAME_MS = 100;
const FRAME_BYTES = (SAMPLE_RATE * FRAME_MS) / 1000 * 2;
const CSHARP_SOURCE = [
    'using System;',
    'using System.IO;',
    'using System.Runtime.InteropServices;',
    'using System.Threading;',
    'using System.Collections.Generic;',
    '',
    'namespace DshWindows {',
    '  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject {}',
    '  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IMMDeviceEnumerator {',
    '    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);',
    '    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);',
    '    int GetDevice(string id, out IMMDevice device);',
    '    int RegisterEndpointNotificationCallback(IntPtr client);',
    '    int UnregisterEndpointNotificationCallback(IntPtr client);',
    '  }',
    '  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IMMDevice {',
    '    int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);',
    '    int OpenPropertyStore(int stgmAccess, out IntPtr properties);',
    '    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);',
    '    int GetState(out int state);',
    '  }',
    '  [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IAudioClient {',
    '    int Initialize(int shareMode, int streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr format, IntPtr sessionGuid);',
    '    int GetBufferSize(out uint bufferFrames);',
    '    int GetStreamLatency(out long latency);',
    '    int GetCurrentPadding(out uint frames);',
    '    int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closestMatch);',
    '    int GetMixFormat(out IntPtr deviceFormat);',
    '    int GetDevicePeriod(out long defaultDevicePeriod, out long minimumDevicePeriod);',
    '    int Start();',
    '    int Stop();',
    '    int Reset();',
    '    int SetEventHandle(IntPtr eventHandle);',
    '    int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);',
    '  }',
    '  [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IAudioCaptureClient {',
    '    int GetBuffer(out IntPtr data, out uint numFramesRead, out uint flags, out ulong devicePosition, out ulong qpcPosition);',
    '    int ReleaseBuffer(uint numFramesRead);',
    '    int GetNextPacketSize(out uint numFramesInNextPacket);',
    '  }',
    '  [StructLayout(LayoutKind.Sequential, Pack = 1)]',
    '  struct WAVEFORMATEX {',
    '    public ushort wFormatTag;',
    '    public ushort nChannels;',
    '    public uint nSamplesPerSec;',
    '    public uint nAvgBytesPerSec;',
    '    public ushort nBlockAlign;',
    '    public ushort wBitsPerSample;',
    '    public ushort cbSize;',
    '  }',
    '  class MonoResampler {',
    '    readonly double step;',
    '    double pos = 0;',
    '    readonly List<float> pending = new List<float>();',
    '    public MonoResampler(uint inputRate, uint outputRate) { step = (double)inputRate / (double)outputRate; }',
    '    public void Push(float[] mono, int count, MemoryStream outPcm) {',
    '      for (int i = 0; i < count; i++) pending.Add(mono[i]);',
    '      while (pos + 1 < pending.Count) {',
    '        int i0 = (int)pos;',
    '        double frac = pos - i0;',
    '        float v = (float)(pending[i0] * (1.0 - frac) + pending[i0 + 1] * frac);',
    '        if (v > 1f) v = 1f; if (v < -1f) v = -1f;',
    '        short s = (short)(v * 32767f);',
    '        byte lo = (byte)(s & 0xff); byte hi = (byte)((s >> 8) & 0xff);',
    '        outPcm.WriteByte(lo); outPcm.WriteByte(hi);',
    '        pos += step;',
    '      }',
    '      int drop = (int)Math.Floor(pos);',
    '      if (drop > 0) {',
    '        if (drop > pending.Count) drop = pending.Count;',
    '        pending.RemoveRange(0, drop);',
    '        pos -= drop;',
    '      }',
    '    }',
    '  }',
    '  static class Program {',
    '    static void Fail(string message) { Console.Error.WriteLine(message); Environment.Exit(1); }',
    '    static void Main() {',
    '      try {',
    '        var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();',
    '        IMMDevice device;',
    '        int hr = enumerator.GetDefaultAudioEndpoint(0, 0, out device);',
    '        if (hr != 0) Fail("GetDefaultAudioEndpoint failed: 0x" + hr.ToString("X8"));',
    '        Guid iidClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");',
    '        object clientObj;',
    '        hr = device.Activate(ref iidClient, 0x17, IntPtr.Zero, out clientObj);',
    '        if (hr != 0) Fail("Activate IAudioClient failed: 0x" + hr.ToString("X8"));',
    '        var audioClient = (IAudioClient)clientObj;',
    '        IntPtr formatPtr;',
    '        hr = audioClient.GetMixFormat(out formatPtr);',
    '        if (hr != 0) Fail("GetMixFormat failed: 0x" + hr.ToString("X8"));',
    '        var fmt = (WAVEFORMATEX)Marshal.PtrToStructure(formatPtr, typeof(WAVEFORMATEX));',
    '        int channels = fmt.nChannels;',
    '        uint rate = fmt.nSamplesPerSec;',
    '        if (channels < 1 || rate < 8000) Fail("Unsupported mix format");',
    '        hr = audioClient.Initialize(0, 0x00020000, 5000000, 0, formatPtr, IntPtr.Zero);',
    '        if (hr != 0) Fail("IAudioClient.Initialize loopback failed: 0x" + hr.ToString("X8"));',
    '        Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");',
    '        object captureObj;',
    '        hr = audioClient.GetService(ref iidCapture, out captureObj);',
    '        if (hr != 0) Fail("GetService IAudioCaptureClient failed: 0x" + hr.ToString("X8"));',
    '        var capture = (IAudioCaptureClient)captureObj;',
    '        hr = audioClient.Start();',
    '        if (hr != 0) Fail("IAudioClient.Start failed: 0x" + hr.ToString("X8"));',
    '        var resampler = new MonoResampler(rate, 16000);',
    '        var outPcm = new MemoryStream();',
    '        var stdout = Console.OpenStandardOutput();',
    '        float[] floats = null;',
    '        short[] shorts = null;',
    '        float[] mono = new float[8192];',
    '        while (true) {',
    '          uint packet = 0;',
    '          hr = capture.GetNextPacketSize(out packet);',
    '          if (hr != 0) Fail("GetNextPacketSize failed: 0x" + hr.ToString("X8"));',
    '          if (packet == 0) { Thread.Sleep(10); continue; }',
    '          IntPtr data; uint frames; uint flags; ulong devPos; ulong qpcPos;',
    '          hr = capture.GetBuffer(out data, out frames, out flags, out devPos, out qpcPos);',
    '          if (hr != 0) Fail("GetBuffer failed: 0x" + hr.ToString("X8"));',
    '          int total = (int)frames * channels;',
    '          if (mono.Length < frames) mono = new float[frames];',
    '          bool silent = (flags & 0x2) != 0;',
    '          if (silent) {',
    '            for (int i = 0; i < (int)frames; i++) mono[i] = 0f;',
    '          } else if (fmt.wBitsPerSample == 32) {',
    '            if (floats == null || floats.Length < total) floats = new float[total];',
    '            Marshal.Copy(data, floats, 0, total);',
    '            for (int i = 0; i < (int)frames; i++) {',
    '              float sum = 0f;',
    '              for (int c = 0; c < channels; c++) sum += floats[i * channels + c];',
    '              mono[i] = sum / channels;',
    '            }',
    '          } else if (fmt.wBitsPerSample == 16) {',
    '            if (shorts == null || shorts.Length < total) shorts = new short[total];',
    '            Marshal.Copy(data, shorts, 0, total);',
    '            for (int i = 0; i < (int)frames; i++) {',
    '              float sum = 0f;',
    '              for (int c = 0; c < channels; c++) sum += shorts[i * channels + c] / 32768f;',
    '              mono[i] = sum / channels;',
    '            }',
    '          } else Fail("Unsupported sample format: " + fmt.wBitsPerSample.ToString());',
    '          outPcm.SetLength(0);',
    '          resampler.Push(mono, (int)frames, outPcm);',
    '          if (outPcm.Length > 0) { stdout.Write(outPcm.GetBuffer(), 0, (int)outPcm.Length); stdout.Flush(); }',
    '          capture.ReleaseBuffer(frames);',
    '        }',
    '      } catch (Exception ex) {',
    '        Fail("WASAPI loopback error: " + ex.ToString());',
    '      }',
    '    }',
    '  }',
    '}',
].join('\n');
function findCompiler() {
    const windir = process.env.WINDIR ?? 'C:\\Windows';
    const candidates = [
        join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
        join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate))
            return candidate;
    }
    throw new Error('找不到 C# 编译器 csc.exe（需要 .NET Framework 4.x），无法构建系统音频回环助手');
}
async function ensureHelper() {
    const hash = createHash('sha256').update(CSHARP_SOURCE).digest('hex').slice(0, 12);
    const dir = join(tmpdir(), 'dsh-windows');
    await mkdir(dir, { recursive: true });
    const exe = join(dir, 'wasapi-loopback-' + hash + '.exe');
    if (existsSync(exe))
        return exe;
    const cs = join(dir, 'wasapi-loopback-' + hash + '.cs');
    await writeFile(cs, CSHARP_SOURCE, 'utf8');
    const csc = findCompiler();
    try {
        await new Promise((resolve, reject) => {
            execFile(csc, ['/nologo', '/optimize+', '/target:exe', '/out:' + exe, cs], { windowsHide: true, timeout: 30_000 }, (error, _stdout, stderr) => {
                if (error === null)
                    resolve();
                else
                    reject(new Error('编译 WASAPI 回环助手失败：' + String(stderr || error.message).trim()));
            });
        });
    }
    finally {
        await unlink(cs).catch(() => undefined);
    }
    return exe;
}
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
/** 启动系统音频回环 VAD；返回 stop()。编译/采集失败会走 onError/log，不会抛出未处理异常。 */
export function startSystemAudioVad(options) {
    let stopped = false;
    let child;
    let vad = { speaking: false, silenceFor: 0 };
    let pending = Buffer.alloc(0);
    let speech = Buffer.alloc(0);
    let speechMs = 0;
    const maxSegmentMs = Math.max(2000, options.maxSegmentMs ?? 12_000);
    const flushSegment = () => {
        if (speech.length === 0)
            return;
        const pcm = speech;
        const ms = speechMs;
        speech = Buffer.alloc(0);
        speechMs = 0;
        const path = join(tmpdir(), 'dsh-windows', 'sys-seg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '.wav');
        const wav = wavOf(pcm);
        void mkdir(join(tmpdir(), 'dsh-windows'), { recursive: true })
            .then(() => writeFile(path, wav))
            .then(() => { if (!stopped)
            options.onSegment(path, ms); })
            .catch(() => undefined);
    };
    const handleFrame = (frame) => {
        const level = rms16le(frame);
        try {
            options.onLevel?.(level, Date.now());
        }
        catch { /* 忽略回调异常 */ }
        const result = vadStep(vad, level, FRAME_MS, {
            threshold: options.threshold ?? 0.02,
            silenceMs: options.silenceMs ?? 1200,
        });
        vad = result.state;
        if (result.started) {
            speech = Buffer.from(frame);
            speechMs = FRAME_MS;
            return;
        }
        if (vad.speaking) {
            speech = speech.length === 0 ? Buffer.from(frame) : Buffer.concat([speech, frame]);
            speechMs += FRAME_MS;
            if (speechMs >= maxSegmentMs)
                flushSegment();
            return;
        }
        if (result.ended && speech.length > 0)
            flushSegment();
    };
    const fail = (message) => {
        if (stopped)
            return;
        options.log?.(message);
        options.onError?.(message);
    };
    void (async () => {
        try {
            const exe = await ensureHelper();
            if (stopped)
                return;
            child = spawn(exe, [], { windowsHide: true });
            child.stdout?.on('data', (chunk) => {
                if (stopped)
                    return;
                pending = Buffer.concat([pending, chunk]);
                while (pending.length >= FRAME_BYTES) {
                    handleFrame(pending.subarray(0, FRAME_BYTES));
                    pending = pending.subarray(FRAME_BYTES);
                }
            });
            child.stderr?.on('data', (chunk) => {
                const message = chunk.toString('utf8').trim();
                if (message !== '')
                    fail('系统音频回环失败：' + message.slice(0, 500));
            });
            child.on('error', error => fail('系统音频回环启动失败：' + error.message));
            child.on('exit', code => {
                if (!stopped && code !== 0)
                    fail('系统音频回环进程退出（code=' + String(code) + '）');
            });
        }
        catch (error) {
            fail(error instanceof Error ? error.message : String(error));
        }
    })();
    return {
        stop: () => {
            stopped = true;
            if (child !== undefined) {
                try {
                    child.kill();
                }
                catch { /* 忽略停止异常 */ }
            }
            child = undefined;
        },
    };
}
