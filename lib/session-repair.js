/** 修复旧版直调 CUA 时留下的「turn 外 PTC 派发日志」导致的会话损坏；只删除尾部无效的 tool/ptc-dispatch* 事件。 */
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
const ZSTD_MAGIC = 0xfd2fb528;
const PTC_DISPATCH_TYPES = new Set(['tool/ptc-dispatch-start', 'tool/ptc-dispatch']);
/** 逐帧解码 zstd JSONL（DSH 持久化是多帧格式，Node 的 zstdDecompressSync 默认只解第一帧）。 */
export function decodeZstdFrames(bytes) {
    return Buffer.concat(decodeZstdFramesList(bytes));
}
export function decodeZstdFramesList(bytes) {
    const parts = [];
    let offset = 0;
    while (offset < bytes.length) {
        const start = offset;
        if (bytes.length - offset < 4 || bytes.readUInt32LE(offset) !== ZSTD_MAGIC) {
            throw new Error('invalid Zstandard frame magic at byte ' + offset);
        }
        offset += 4;
        const descriptor = bytes.readUInt8(offset);
        offset += 1;
        const contentSizeFlag = descriptor >>> 6;
        const singleSegment = (descriptor & 32) !== 0;
        const checksum = (descriptor & 4) !== 0;
        const dictionaryFlag = descriptor & 3;
        const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
        const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
        offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
        for (;;) {
            if (bytes.length - offset < 3)
                throw new Error('torn Zstandard block');
            const blockHeader = bytes.readUIntLE(offset, 3);
            offset += 3;
            const lastBlock = (blockHeader & 1) !== 0;
            const blockType = (blockHeader >>> 1) & 3;
            const blockSize = blockHeader >>> 3;
            if (blockType === 3)
                throw new Error('reserved Zstandard block type');
            offset += blockType === 1 ? 1 : blockSize;
            if (lastBlock)
                break;
        }
        if (checksum)
            offset += 4;
        if (offset > bytes.length)
            throw new Error('torn Zstandard frame');
        parts.push(zstdDecompressSync(bytes.subarray(start, offset)));
    }
    return parts;
}
/**
 * 只清理「最后一个合法事件之后、全部是 turn 外 tool/ptc-dispatch*」的损坏尾巴；
 * 如果坏事件后面夹杂其它事件，不擅自删改，交给上层报错/人工处理。
 */
export function cleanupCorruptPtcTail(text) {
    const lines = text.split('\n');
    let firstBad = -1;
    let openTurn = false;
    let removed = 0;
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (line === '')
            continue;
        let event;
        try {
            event = JSON.parse(line);
        }
        catch {
            if (firstBad < 0)
                return { changed: false, text, removed: 0, reason: 'non-JSON log line at ' + index };
            return { changed: false, text, removed: 0, reason: 'non-JSON log line after corruption point' };
        }
        const type = String(event.type ?? '');
        if (firstBad < 0) {
            if (PTC_DISPATCH_TYPES.has(type) && !openTurn) {
                firstBad = index;
                removed += 1;
                continue;
            }
            if (type === 'turn/start')
                openTurn = true;
            else if (type === 'turn/end')
                openTurn = false;
        }
        else {
            if (!PTC_DISPATCH_TYPES.has(type)) {
                return { changed: false, text, removed: 0, reason: 'other events follow out-of-turn PTC dispatch at line ' + index };
            }
            removed += 1;
        }
    }
    if (firstBad < 0)
        return { changed: false, text, removed: 0 };
    const kept = lines.slice(0, firstBad).join('\n').replace(/\n+$/, '') + '\n';
    return { changed: true, text: kept, removed };
}
export function repairCompanionSessionFileSync(file) {
    if (!existsSync(file))
        return { repaired: false, reason: 'session file not found' };
    try {
        const original = readFileSync(file);
        const frames = decodeZstdFramesList(original).map(part => part.toString('utf8'));
        // DSH 要求第一帧恰好只有一行 session header，其余事件在后续帧里。
        const firstFrameOk = frames.length > 0 && frames[0] === frames[0].split('\n')[0] + '\n';
        const decoded = frames.join('');
        const cleaned = cleanupCorruptPtcTail(decoded);
        if (!cleaned.changed && cleaned.reason !== undefined)
            return { repaired: false, removed: 0, reason: cleaned.reason };
        if (!cleaned.changed && firstFrameOk)
            return { repaired: false, removed: 0 };
        const finalText = cleaned.changed ? cleaned.text : decoded;
        const firstBreak = finalText.indexOf('\n');
        if (firstBreak < 0)
            return { repaired: false, removed: 0, reason: 'session header line is missing' };
        const headerFrameText = finalText.slice(0, firstBreak + 1);
        const restText = finalText.slice(firstBreak + 1);
        const options = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
        const repairedFrames = [zstdCompressSync(Buffer.from(headerFrameText, 'utf8'), options)];
        if (restText !== '')
            repairedFrames.push(zstdCompressSync(Buffer.from(restText, 'utf8'), options));
        const backupPath = file + '.companion-backup-' + Date.now();
        copyFileSync(file, backupPath);
        const temp = file + '.companion-repair.tmp';
        writeFileSync(temp, Buffer.concat(repairedFrames));
        renameSync(temp, file);
        return { repaired: true, file, removed: cleaned.removed, backupPath };
    }
    catch (error) {
        return { repaired: false, reason: error instanceof Error ? error.message : String(error) };
    }
}
/** 在 ~/.dsh/sessions 中查找指定隐藏会话的最新 v4 zstd 日志。 */
export function findCompanionSessionFileSync(root, sessionId) {
    // 自定义/临时 companionRoot（例如测试用临时目录）不去翻本机真实 ~/.dsh，避免误修用户的会话。
    const isTempRoot = root.toLowerCase().startsWith(tmpdir().toLowerCase());
    const bases = [
        isTempRoot || process.env.DSH_HOME === undefined ? '' : join(process.env.DSH_HOME, 'sessions'),
        join(dirname(root), 'sessions'),
        isTempRoot ? '' : join(homedir(), '.dsh', 'sessions'),
    ].filter(base => base !== '');
    const found = [];
    for (const base of new Set(bases)) {
        if (!existsSync(base))
            continue;
        try {
            for (const entry of readdirSync(base, { withFileTypes: true })) {
                if (!entry.isDirectory())
                    continue;
                const candidate = join(base, entry.name, sessionId, 'session.v4.jsonl.zstd');
                if (existsSync(candidate))
                    found.push(candidate);
            }
        }
        catch {
            // 忽略不可读目录
        }
    }
    found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    return found[0];
}
