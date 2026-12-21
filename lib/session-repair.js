/** 修复旧版直调 CUA 时留下的「turn 外 PTC 派发日志」导致的会话损坏；只删除尾部无效的 tool/ptc-dispatch* 事件。 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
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
function encodeSessionFrames(text) {
    const firstBreak = text.indexOf('\n');
    const options = { params: { [constants.ZSTD_c_checksumFlag]: 1 } };
    if (firstBreak < 0)
        return zstdCompressSync(Buffer.from(text, 'utf8'), options);
    const parts = [zstdCompressSync(Buffer.from(text.slice(0, firstBreak + 1), 'utf8'), options)];
    const rest = text.slice(firstBreak + 1);
    if (rest !== '')
        parts.push(zstdCompressSync(Buffer.from(rest, 'utf8'), options));
    return Buffer.concat(parts);
}
/**
 * 「电脑陪伴」会话的 notice 保留上限：只保留最近 maxNotices 条 dsh-windows-companion notice，
 * 更早的从会话日志中移除（不进入模型上下文），并在移除前归档到 archivePath（插件本地，不加载给模型）。
 * 同时保持 DSH 的 header 独立帧格式与事件 seq 连续。
 */
export function trimCompanionNoticesSync(file, maxNotices = 200, archivePath) {
    if (!existsSync(file))
        return { trimmed: false, removed: 0, kept: 0, reason: 'session file not found' };
    try {
        const original = readFileSync(file);
        const decoded = decodeZstdFrames(original).toString('utf8');
        const lines = decoded.split('\n').filter(line => line.trim() !== '');
        if (lines.length === 0)
            return { trimmed: false, removed: 0, kept: 0, reason: 'empty log' };
        const header = JSON.parse(lines[0]);
        if (header.type !== 'session')
            return { trimmed: false, removed: 0, kept: 0, reason: 'unexpected header' };
        const events = lines.slice(1).map(line => JSON.parse(line));
        const isNotice = (event) => {
            if (event.type !== 'user/message')
                return false;
            const data = event.data;
            return data?.source?.kind === 'dsh-windows-companion';
        };
        const noticeIndexes = events.map((event, index) => isNotice(event) ? index : -1).filter(index => index >= 0);
        if (noticeIndexes.length <= maxNotices)
            return { trimmed: false, removed: 0, kept: noticeIndexes.length };
        const removedIndexes = new Set(noticeIndexes.slice(0, noticeIndexes.length - maxNotices));
        // 只归档被移除的 notice 文本（摘要 + 正文），不归档整段会话或截图。
        const archiveRows = [];
        for (const index of removedIndexes) {
            const event = events[index];
            const data = event.data;
            archiveRows.push(JSON.stringify({
                at: event.time,
                seq: event.seq,
                summary: typeof data?.source?.summary === 'string' ? data.source.summary : '',
                text: (data?.content ?? []).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n'),
            }));
        }
        if (archivePath !== undefined && archivePath !== '' && archiveRows.length > 0) {
            mkdirSync(dirname(archivePath), { recursive: true });
            appendFileSync(archivePath, archiveRows.join('\n') + '\n', 'utf8');
        }
        const keptEvents = events.filter((_event, index) => !removedIndexes.has(index));
        const seqMap = new Map();
        keptEvents.forEach((event, index) => {
            if (typeof event.seq === 'number')
                seqMap.set(event.seq, index);
        });
        const REF_NUMBER_KEYS = new Set(['throughSeq', 'startSeq', 'endSeq', 'through']);
        const REF_ARRAY_KEYS = new Set(['messageSeqs', 'sourceEventSeqs']);
        const remap = (value) => {
            if (Array.isArray(value))
                return value.map(item => remap(item));
            if (value === null || typeof value !== 'object')
                return value;
            const out = {};
            for (const [key, raw] of Object.entries(value)) {
                if (REF_NUMBER_KEYS.has(key) && typeof raw === 'number') {
                    const mapped = seqMap.get(raw);
                    if (mapped !== undefined)
                        out[key] = mapped;
                    continue;
                }
                if (REF_ARRAY_KEYS.has(key) && Array.isArray(raw)) {
                    out[key] = raw.map(item => typeof item === 'number' ? seqMap.get(item) : item).filter(item => item !== undefined);
                    continue;
                }
                out[key] = remap(raw);
            }
            return out;
        };
        const rebuilt = keptEvents.map((event, index) => {
            const copy = remap(event);
            copy.seq = index;
            return JSON.stringify(copy);
        });
        const finalText = [JSON.stringify(header), ...rebuilt].join('\n') + '\n';
        const backupPath = file + '.companion-backup-' + Date.now();
        copyFileSync(file, backupPath);
        const temp = file + '.companion-trim.tmp';
        writeFileSync(temp, encodeSessionFrames(finalText));
        renameSync(temp, file);
        return { trimmed: true, removed: removedIndexes.size, kept: maxNotices, ...(archivePath === undefined ? {} : { archivePath }) };
    }
    catch (error) {
        return { trimmed: false, removed: 0, kept: 0, reason: error instanceof Error ? error.message : String(error) };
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
