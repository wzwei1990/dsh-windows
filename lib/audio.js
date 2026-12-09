import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);
export async function listMicrophones(ffmpeg = 'ffmpeg') {
    try {
        const { stderr } = await run(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { windowsHide: true, timeout: 15_000 });
        const names = [];
        for (const line of stderr.split(/\r?\n/)) {
            const match = /"([^"]+)"\s*$/.exec(line);
            const name = match?.[1]?.trim();
            if (name !== undefined && name !== '' && !name.startsWith('@') && !names.includes(name))
                names.push(name);
        }
        return names;
    }
    catch (error) {
        const stderr = error.stderr ?? '';
        const names = [];
        for (const line of stderr.split(/\r?\n/)) {
            const match = /"([^"]+)"\s*$/.exec(line);
            const name = match?.[1]?.trim();
            if (name !== undefined && name !== '' && !name.startsWith('@') && !names.includes(name))
                names.push(name);
        }
        return names;
    }
}
export async function recordMicrophone(path, seconds = 8, device) {
    await mkdir(dirname(path), { recursive: true });
    const mics = await listMicrophones();
    const preferred = mics.find(name => /麦克风|microphone|realtek/i.test(name)) ?? mics[0];
    const mic = device?.trim() !== '' && device !== undefined ? device : preferred;
    if (mic === undefined)
        throw new Error('没有找到麦克风设备');
    await run('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'dshow', '-i', 'audio=' + mic,
        '-t', String(Math.max(1, Math.min(60, seconds))),
        '-ac', '1', '-ar', '16000', path,
    ], { windowsHide: true, timeout: Math.max(10_000, seconds * 1000 + 10_000) });
    return { path, seconds, device: mic };
}
