/** 轻量窗口信息查询：前台窗口、可见窗口枚举（用于进程规则与媒体播放器窗口定位），不截屏、不读界面。 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface ActiveWindowInfo {
  title: string
  process: string
}

export interface WindowCandidate {
  process: string
  title: string
  width: number
  height: number
}

export interface TargetWindowInfo extends ActiveWindowInfo {
  cuaAppId?: string
}

export async function activeProcessName(): Promise<string> {
  return (await activeWindowInfo()).process
}

export async function activeWindowInfo(): Promise<ActiveWindowInfo> {
  const script = `
Add-Type @"
using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class CompanionActiveProcess {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static string[] Info() {
    IntPtr h = GetForegroundWindow();
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    string proc = "";
    try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
    return new string[] { proc, sb.ToString().Trim() };
  }
}
"@
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$i = [CompanionActiveProcess]::Info()
[pscustomobject]@{ process = $i[0]; title = $i[1] } | ConvertTo-Json -Compress
`
  try {
    const { stdout } = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 })
    const parsed = JSON.parse(stdout.trim()) as { process?: unknown; title?: unknown }
    return {
      process: typeof parsed.process === 'string' ? parsed.process.trim() : '',
      title: typeof parsed.title === 'string' ? parsed.title.trim() : '',
    }
  } catch {
    return { process: '', title: '' }
  }
}

const MEDIA_PROCESS_RE = /^(potplayermini64|potplayer|vlc|mpv|mpc-hc64|mpc-hc|mpc-be64|mpc-be|wmplayer|microsoft\.media\.player|media\.player|musicbee|foobar2000|cloudmusic|qqmusic|spotify|zunemusic)$/i
const MEDIA_TITLE_RE = /(potplayer|vlc|mpv|mpc-hc|mpc-be|媒体播放器|windows media player|bilibili|哔哩哔哩|youtube|腾讯视频|爱奇艺|优酷|netflix|视频播放|正在播放)/i

/** 判断一个观察窗口是否属于看视频/媒体场景（用于把陪看时间线限定在视频内容，不混入浏览器/开发页面）。 */
export function isMediaWindow(process: string, title: string): boolean {
  return MEDIA_PROCESS_RE.test(process.trim()) || MEDIA_TITLE_RE.test(title)
}

/** 判断一次观察是否真的来自用户指定的陪看窗口（最小化/回退整屏截到其它窗口时不算）。 */
export function isTargetWindowMatch(process: string, title: string, target: TargetWindowInfo): boolean {
  const proc = process.trim().toLowerCase()
  const targetProc = target.process.trim().toLowerCase()
  const t = title.trim()
  const targetTitle = target.title.trim()
  if (targetTitle !== '' && t === targetTitle) return true
  if (proc !== targetProc) return false
  // UWP 应用共用 ApplicationFrameHost 进程，必须同时匹配窗口标题；普通进程按进程名即可。
  if (targetProc === 'applicationframehost') return targetTitle !== '' && t === targetTitle
  return true
}

export function cuaAppIdForWindow(process: string, title: string): string | undefined {
  const proc = process.trim().toLowerCase()
  if (proc === 'microsoft.media.player' || proc === 'media.player' || proc === 'zunemusic') {
    return 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'
  }
  if (proc === 'applicationframehost' && /媒体播放器|media player/i.test(title)) {
    return 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic'
  }
  return undefined
}

/** 按用户命令查询窗口（标题/进程名片段，匹配越精确越靠前；同分时大的窗口优先）。 */
export function resolveWindowQuery(query: string, windows: WindowCandidate[]): TargetWindowInfo[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  const scored: Array<{ score: number; window: WindowCandidate }> = []
  for (const item of windows) {
    const title = item.title.trim().toLowerCase()
    const proc = item.process.trim().toLowerCase()
    let score = 0
    if (title !== '' && title === q) score = 100
    else if (title !== '' && title.includes(q)) score = 70
    if (proc !== '' && proc === q) score = Math.max(score, 90)
    else if (proc !== '' && proc.includes(q)) score = Math.max(score, 60)
    if (score > 0) scored.push({ score, window: item })
  }
  scored.sort((a, b) => (b.score - a.score) || (b.window.width * b.window.height) - (a.window.width * a.window.height))
  return scored.map(({ window }) => {
    const cuaAppId = cuaAppIdForWindow(window.process, window.title)
    return {
      process: window.process,
      title: window.title,
      ...(cuaAppId === undefined ? {} : { cuaAppId }),
    }
  })
}

export interface WindowScan {
  foreground: ActiveWindowInfo
  windows: WindowCandidate[]
}

/** 一次 PowerShell 扫描：前台窗口 + 所有可见未最小化窗口（用于列出/按命令定位目标窗口）。 */
export async function scanWindows(): Promise<WindowScan> {
  const script = `
Add-Type @"
using System;
using System.Text;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class CompanionWindowScan {
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  static string Clean(string s) { return s.Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ").Trim(); }
  public static string Scan() {
    var lines = new List<string>();
    IntPtr fg = GetForegroundWindow();
    var sb = new StringBuilder(512);
    GetWindowText(fg, sb, 512);
    uint fpid; GetWindowThreadProcessId(fg, out fpid);
    string fproc = ""; try { fproc = Process.GetProcessById((int)fpid).ProcessName; } catch {}
    lines.Add("FG\\t" + Clean(fproc) + "\\t" + Clean(sb.ToString()));
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h)) return true;
      var tb = new StringBuilder(512);
      GetWindowText(h, tb, 512);
      string title = Clean(tb.ToString());
      if (title.Length == 0) return true;
      RECT r; if (!GetWindowRect(h, out r)) return true;
      int w = r.Right - r.Left, hh = r.Bottom - r.Top;
      if (w < 200 || hh < 150) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string proc = ""; try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
      if (proc.Length == 0) return true;
      lines.Add("W\\t" + Clean(proc) + "\\t" + Clean(title) + "\\t" + w + "\\t" + hh);
      return true;
    }, IntPtr.Zero);
    return string.Join("\\n", lines);
  }
}
"@
[Console]::OutputEncoding=[Text.Encoding]::UTF8
[CompanionWindowScan]::Scan()
`
  try {
    const { stdout } = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ], { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 })
    let foreground: ActiveWindowInfo = { process: '', title: '' }
    const windows: WindowCandidate[] = []
    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.split('\t')
      if (parts[0] === 'FG' && parts.length >= 3) {
        foreground = { process: (parts[1] ?? '').trim(), title: (parts[2] ?? '').trim() }
      } else if (parts[0] === 'W' && parts.length >= 5) {
        windows.push({
          process: (parts[1] ?? '').trim(),
          title: (parts[2] ?? '').trim(),
          width: Number(parts[3] ?? 0) || 0,
          height: Number(parts[4] ?? 0) || 0,
        })
      }
    }
    return { foreground, windows }
  } catch {
    return { foreground: { process: '', title: '' }, windows: [] }
  }
}
