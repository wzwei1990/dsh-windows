/**
 * 实验性 CUA 窗口截图通道：
 * 直接以隐藏陪伴 Agent 的身份调用 cua_run_code（固定程序，不经 LLM 决策），
 * 用 CUA 的窗口级 getScreenshot 截当前前台窗口（被其他窗口部分遮挡也能截窗口本身）。
 * 失败/未授权/超时由调用方回退到整屏截图。
 */

import { copyFile, writeFile } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { CompanionHandle } from './companion.js'
import { screenContextFromImage, type ScreenContext } from './screen.js'
import { activeWindowInfo, cuaAppIdForWindow, type ActiveWindowInfo, type TargetWindowInfo } from './wininfo.js'

export interface CuaShotMeta {
  ok: boolean
  error?: string
  path?: string
  width?: number
  height?: number
  title?: string
  appName?: string
}

const MARKER = 'COMPANION_CUA_SHOT:'
const sessionLogSuppression = new WeakMap<object, number>()
const guardedSessions = new WeakSet<object>()

/**
 * 直调 run_code 不在模型 turn 内，PTC 会把 tool/ptc-dispatch* 追加到 Agent session，
 * 重新加载时 DSH 会因「dispatch-start outside an open turn」判定日志损坏。
 * 截屏期间临时拦掉这两类派发日志（不落盘、不动会话），其它事件照常放行。
 */
function guardPtcSessionAppend(handle: CompanionHandle): object | undefined {
  const session = (handle.agent as unknown as { session?: { append?: (...args: unknown[]) => unknown } }).session
  if (session === undefined || typeof session.append !== 'function') return undefined
  if (!guardedSessions.has(session)) {
    const original = session.append
    const wrapped = function (this: unknown, type: unknown, ...rest: unknown[]): unknown {
      if ((sessionLogSuppression.get(session) ?? 0) > 0 && (type === 'tool/ptc-dispatch-start' || type === 'tool/ptc-dispatch')) {
        return undefined
      }
      return original.apply(this, [type, ...rest])
    }
    try {
      session.append = wrapped
    } catch {
      return undefined
    }
    if (session.append !== wrapped) return undefined
    guardedSessions.add(session)
  }
  return session
}

/** 解析 cua_run_code 输出文本里的标记 JSON（也兼容 inspect 前后带其它文字）。 */
export function parseCuaShotOutput(text: string): CuaShotMeta {
  const index = text.indexOf(MARKER)
  if (index < 0) throw new Error('CUA 程序没有返回截图标记')
  const rest = text.slice(index + MARKER.length)
  const end = rest.indexOf('}')
  if (end < 0) throw new Error('CUA 截图输出不是完整 JSON')
  let parsed: unknown
  try {
    parsed = JSON.parse(rest.slice(0, end + 1))
  } catch {
    throw new Error('CUA 截图输出 JSON 解析失败')
  }
  if (parsed === null || typeof parsed !== 'object') throw new Error('CUA 截图输出格式不对')
  const value = parsed as Record<string, unknown>
  if (value.ok !== true) {
    throw new Error(String(value.error ?? 'CUA 窗口截图失败'))
  }
  if (typeof value.path !== 'string' || value.path === '') throw new Error('CUA 截图没有返回文件路径')
  return {
    ok: true,
    path: value.path,
    width: Number(value.width ?? 0),
    height: Number(value.height ?? 0),
    title: typeof value.title === 'string' ? value.title : '',
    appName: typeof value.appName === 'string' ? value.appName : '',
  }
}

export function buildCuaCaptureProgram(info: TargetWindowInfo): string {
  const processToken = JSON.stringify(info.process.toLowerCase())
  const titleToken = JSON.stringify(info.title)
  const appIdToken = JSON.stringify(info.cuaAppId ?? '')
  return `
const info = { process: ${processToken}, title: ${titleToken}, appId: ${appIdToken} };
try {
  let app;
  if (info.appId !== '') {
    app = await cua.getApp(info.appId);
  } else {
    const apps = await cua.listApps();
    const proc = info.process;
    let match = apps.find(a => String(a.displayName || '').toLowerCase() === proc);
    if (!match && proc !== '') match = apps.find(a => String(a.displayName || '').toLowerCase().includes(proc) || String(a.id || '').toLowerCase().includes(proc));
    if (!match) {
      inspect(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: 'app-not-found', apps: apps.map(a => a.displayName) }));
    }
    if (match) app = await cua.getApp(match.id);
  }
  if (!app) {
    // 已返回 app-not-found
  } else {
    const wins = await app.getWindows();
    const onScreen = wins.filter(w => w.isOnScreen === true);
    const pool = onScreen.length > 0 ? onScreen : wins;
    const norm = (s) => String(s || '').trim();
    const area = (w) => Number((w.bounds && w.bounds.width) || 0) * Number((w.bounds && w.bounds.height) || 0);
    let row;
    if (info.title !== '') {
      row = pool.find(w => norm(w.title) === norm(info.title));
      if (!row) {
        const needle = norm(info.title).slice(0, 14);
        row = pool.find(w => needle !== '' && norm(w.title).includes(needle))
          || pool.find(w => norm(w.title) !== '' && norm(info.title).includes(norm(w.title).slice(0, 14)));
      }
    }
    row = row || pool.slice().sort((a, b) => area(b) - area(a))[0] || wins[0];
    if (!row) {
      inspect(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: 'no-window' }));
    } else {
      const win = await app.getWindow(row.windowId);
      const img = await win.getScreenshot();
      inspect(${JSON.stringify(MARKER)} + JSON.stringify({ ok: true, path: String(img.path), width: Number(img.width), height: Number(img.height), title: String(row.title || ''), appName: String(row.appName || '') }));
    }
  }
} catch (error) {
  inspect(${JSON.stringify(MARKER)} + JSON.stringify({ ok: false, error: String((error && error.message) || error) }));
}
`
}

/** 从 tools.execute 批量结果里收集 cua_run_code 的程序输出（优先 value.logs，其次 content 文本块）。 */
export function collectCuaOutputText(batch: unknown): string {
  const results = (batch as {
    results?: Array<{
      result?: {
        isError?: boolean
        value?: { logs?: unknown } | null
        content?: Array<{ type?: string; text?: string }>
      }
    }>
  }).results ?? []
  const parts: string[] = []
  for (const entry of results) {
    const result = entry.result
    if (result === undefined) continue
    const logs = result.value !== null && typeof result.value === 'object' && Array.isArray(result.value.logs)
      ? result.value.logs
      : []
    for (const line of logs) {
      if (typeof line === 'string') parts.push(line)
    }
    for (const block of result.content ?? []) {
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export interface CuaCaptureOptions {
  /** 测试注入用；缺省取当前前台窗口 */
  info?: TargetWindowInfo
  timeoutMs?: number
  /** 交付给多模态模型前的最长边（降采样，减小上传体积与模型延迟） */
  maxEdge?: number
}

/** 用隐藏陪伴 Agent 的 CUA 能力截当前前台窗口，写入 destPath 并返回统一 ScreenContext。 */
export async function captureWindowViaCua(
  ctx: Context,
  handle: CompanionHandle,
  destPath: string,
  options: CuaCaptureOptions = {},
): Promise<ScreenContext> {
  const baseInfo: TargetWindowInfo = options.info ?? await activeWindowInfo()
  const info: TargetWindowInfo = baseInfo.cuaAppId === undefined
    ? { ...baseInfo, ...(cuaAppIdForWindow(baseInfo.process, baseInfo.title) === undefined ? {} : { cuaAppId: cuaAppIdForWindow(baseInfo.process, baseInfo.title) }) }
    : baseInfo
  if (info.process === '' && info.title === '') throw new Error('没有可取的前台窗口')
  const tools = (ctx as unknown as {
    tools?: { execute?(input: unknown): Promise<unknown> }
  }).tools
  if (tools?.execute === undefined) throw new Error('宿主没有 tools 服务')
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 20_000)
  const outerTimeoutMs = timeoutMs + 5000
  // DSH 0.3.0-rc.4 起内置 ptc 预设直接暴露原始 cua 工具；优先走 raw cua（无需 run_code，也不会产生 PTC 日志）。
  // 旧版自定义 ops-ptc 只有嵌套的 cua_run_code；raw 调用若不可达再回退旧路径。
  let rawStarted = false
  try {
    const runRawCua = async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const batch = await tools.execute!({
        calls: [{
          type: 'tool-call',
          id: 'cua-raw-' + method + '-' + Date.now().toString(36),
          name: 'cua',
          arguments: JSON.stringify({ method, params }),
        }],
        agent: handle.agent as never,
        signal: AbortSignal.timeout(timeoutMs + 2000),
      }) as { results?: Array<{ result?: { isError?: boolean; value?: unknown; content?: Array<{ type?: string; text?: string }> } }> }
      const result = batch.results?.[0]?.result
      const contentText = (result?.content ?? []).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join(' ')
      if (result === undefined || result.isError === true) throw new Error(contentText || ('cua ' + method + ' 调用失败'))
      return (result.value !== null && typeof result.value === 'object' ? result.value : {}) as Record<string, unknown>
    }
    let app: Record<string, unknown> | undefined
    if (info.cuaAppId !== undefined && info.cuaAppId !== '') {
      app = await runRawCua('getApp', { selector: info.cuaAppId })
      rawStarted = true
    } else {
      const appsRaw = await runRawCua('listApps', {})
      rawStarted = true
      const apps = (Array.isArray(appsRaw) ? appsRaw : Array.isArray((appsRaw as { value?: unknown }).value) ? (appsRaw as { value: unknown[] }).value : Array.isArray((appsRaw as { apps?: unknown }).apps) ? (appsRaw as { apps: unknown[] }).apps : []) as Array<Record<string, unknown>>
      const proc = info.process.toLowerCase()
      let match = apps.find(item => String(item.displayName ?? '').toLowerCase() === proc)
      if (match === undefined && proc !== '') match = apps.find(item => String(item.displayName ?? '').toLowerCase().includes(proc) || String(item.id ?? '').toLowerCase().includes(proc))
      if (match === undefined) throw new Error('CUA 找不到应用：' + info.process)
      app = await runRawCua('getApp', { selector: String(match.id ?? match.displayName ?? '') })
    }
    const appHandle = app?.appHandle
    if (typeof appHandle !== 'string' || appHandle === '') throw new Error('CUA getApp 没有返回 appHandle')
    const winsRaw = await runRawCua('listWindows', { appHandle })
    const rawWins = (Array.isArray(winsRaw) ? winsRaw : Array.isArray((winsRaw as { windows?: unknown }).windows) ? (winsRaw as { windows: unknown[] }).windows : []) as Array<Record<string, unknown>>
    const onScreen = rawWins.filter(row => row.isOnScreen === true)
    const pool = onScreen.length > 0 ? onScreen : rawWins
    const norm = (value: unknown): string => String(value ?? '').trim()
    const area = (row: Record<string, unknown>): number => {
      const bounds = row.bounds as { width?: unknown; height?: unknown } | undefined
      return Number(bounds?.width ?? 0) * Number(bounds?.height ?? 0)
    }
    let row: Record<string, unknown> | undefined
    if (info.title !== '') {
      row = pool.find(item => norm(item.title) === norm(info.title))
      if (row === undefined) {
        const needle = norm(info.title).slice(0, 14)
        row = pool.find(item => needle !== '' && norm(item.title).includes(needle))
          ?? pool.find(item => norm(item.title) !== '' && norm(info.title).includes(norm(item.title).slice(0, 14)))
      }
    }
    row = row ?? pool.slice().sort((a, b) => area(b) - area(a))[0] ?? rawWins[0]
    if (row === undefined || typeof row.windowId !== 'string') throw new Error('CUA 没有可用窗口')
    const shot = await runRawCua('screenshot', { appHandle, windowId: row.windowId })
    const data = typeof shot.data === 'string' ? shot.data : ''
    if (data === '') throw new Error('CUA 截图没有返回图像数据')
    await writeFile(destPath, Buffer.from(data, 'base64'))
    return await screenContextFromImage(
      destPath,
      Number(shot.pixelWidth ?? 0),
      Number(shot.pixelHeight ?? 0),
      norm(row.title) !== '' ? norm(row.title) : info.title,
      info.process,
      options.maxEdge ?? 1280,
    )
  } catch (error) {
    if (rawStarted) throw error
    // raw cua 工具不可用（旧预设只有 PTC 嵌套工具）→ 继续走下面的 run_code 路径
  }
  // 隐藏陪伴会话顶层是通用 PTC 工具 run_code；CUA 的程序入口 cua_run_code 只能作为嵌套工具调用
  // （嵌套的 cua_run_code 程序里才有全局 cua 与 inspect 输出）。
  const cuaProgram = buildCuaCaptureProgram(info)
  const outerProgram = `
const shot = await tools.cua_run_code({
  code: ${JSON.stringify(cuaProgram)},
  description: 'Capture current foreground window screenshot for companion observation',
  timeoutMs: ${timeoutMs}
});
inspect(shot);
`
  const guardedSession = guardPtcSessionAppend(handle)
  if (guardedSession === undefined) throw new Error('无法保护会话日志，跳过 CUA 窗口截图')
  sessionLogSuppression.set(guardedSession, (sessionLogSuppression.get(guardedSession) ?? 0) + 1)
  let batch: unknown
  try {
    batch = await tools.execute({
      calls: [{
        type: 'tool-call',
        id: 'cua-shot-' + Date.now().toString(36),
        // 隐藏陪伴会话（ops-ptc 预设）的顶层工具是 run_code（程序内已有全局 cua）；
        // 顶层并没有 cua_run_code（它只在程序内通过 tools.cua_run_code 可调用）。
        name: 'run_code',
        arguments: JSON.stringify({
          code: outerProgram,
          description: 'Capture current foreground window screenshot for companion observation',
          timeoutMs: outerTimeoutMs,
        }),
      }],
      agent: handle.agent as never,
      signal: AbortSignal.timeout(outerTimeoutMs + 2000),
    })
  } finally {
    const remaining = (sessionLogSuppression.get(guardedSession) ?? 1) - 1
    if (remaining <= 0) sessionLogSuppression.delete(guardedSession)
    else sessionLogSuppression.set(guardedSession, remaining)
  }
  const text = collectCuaOutputText(batch)
  if (!text.includes(MARKER)) {
    const first = (batch as {
      results?: Array<{ result?: { isError?: boolean; error?: unknown; value?: unknown; content?: Array<{ type?: string; text?: string }> } }>
    }).results?.[0]?.result
    const errorText = first?.error === undefined ? '' : JSON.stringify(first.error)
    const contentText = (first?.content ?? []).filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join(' ')
    const detail = [errorText, contentText, text].filter(part => part !== '').join(' | ').slice(0, 800)
    throw new Error('run_code 没有返回截图标记' + (detail === '' ? '' : '：' + detail))
  }
  const meta = parseCuaShotOutput(text)
  if (meta.path === undefined) throw new Error('CUA 截图没有路径')
  await copyFile(meta.path, destPath)
  return screenContextFromImage(
    destPath,
    meta.width ?? 0,
    meta.height ?? 0,
    meta.title !== undefined && meta.title !== '' ? meta.title : info.title,
    info.process,
    options.maxEdge ?? 1280,
  )
}
