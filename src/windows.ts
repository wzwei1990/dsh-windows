import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface WindowInfo {
  id: number
  hwnd: number
  process: string
  title: string
  width: number
  height: number
}

const PS_PREFIX = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; "

async function powershell(script: string): Promise<string> {
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-Command', PS_PREFIX + script,
  ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
  return stdout.trim()
}

const WIN_HELPER = `
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class DshWin {
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);

  public static string List() {
    var lines = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      var title = sb.ToString().Trim();
      if (title.Length == 0) return true;
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      int w = r.Right - r.Left, hh = r.Bottom - r.Top;
      if (w <= 0 || hh <= 0 || w < 40 || hh < 30) return true;
      string proc = "";
      try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
      lines.Add(((long)h) + "\\t" + pid + "\\t" + w + "\\t" + hh + "\\t" + proc + "\\t" + title.Replace("\\t", " "));
      return true;
    }, IntPtr.Zero);
    return string.Join("\\n", lines);
  }

  public static string Active() {
    var h = GetForegroundWindow();
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    string proc = "";
    try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
    RECT r;
    GetWindowRect(h, out r);
    return ((long)h) + "\\t" + pid + "\\t" + (r.Right - r.Left) + "\\t" + (r.Bottom - r.Top) + "\\t" + proc + "\\t" + sb.ToString();
  }
}
"@
`

function parseWindowLine(line: string): WindowInfo | undefined {
  const parts = line.split('\t')
  if (parts.length < 6) return undefined
  const [hwnd, pid, width, height, process, ...rest] = parts
  return {
    hwnd: Number(hwnd ?? 0),
    id: Number(pid ?? 0),
    width: Number(width ?? 0),
    height: Number(height ?? 0),
    process: String(process ?? ''),
    title: rest.join('\t').trim(),
  }
}

export async function listWindows(): Promise<WindowInfo[]> {
  const raw = await powershell(WIN_HELPER + '\n[DshWin]::List()')
  const rows = raw.split('\n').map(line => parseWindowLine(line.trim())).filter((row): row is WindowInfo => row !== undefined && row.title !== '')
  // 兜底：最小化/托盘窗口不会出现在 EnumWindows 的可见列表里，但仍有 MainWindowHandle
  const fallbackRaw = await powershell("Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id,ProcessName,MainWindowTitle,MainWindowHandle | ConvertTo-Json -Compress")
  if (fallbackRaw !== '') {
    const parsed = JSON.parse(fallbackRaw) as unknown
    const extra = Array.isArray(parsed) ? parsed : [parsed]
    for (const item of extra) {
      if (item === null || typeof item !== 'object') continue
      const value = item as Record<string, unknown>
      const pid = Number(value.Id ?? 0)
      if (rows.some(row => row.id === pid)) continue
      const title = String(value.MainWindowTitle ?? '')
      if (title === '') continue
      rows.push({ id: pid, hwnd: Number(value.MainWindowHandle ?? 0), process: String(value.ProcessName ?? ''), title, width: 0, height: 0 })
    }
  }
  return rows
}

export async function activeWindow(): Promise<WindowInfo | undefined> {
  const raw = await powershell(WIN_HELPER + '\n[DshWin]::Active()')
  const row = parseWindowLine(raw)
  return row === undefined || row.title === '' ? undefined : row
}

export interface CaptureResult {
  path: string
  hash: string
  width: number
  height: number
  window: WindowInfo
}

/** 截指定 HWND 窗口；最小化/尺寸为 0 时抛错。 */
export async function captureWindow(win: WindowInfo, path: string): Promise<CaptureResult> {
  await mkdir(dirname(path), { recursive: true })
  const escaped = path.replace(/'/g, "''")
  const raw = await powershell(WIN_HELPER + `
$h = [IntPtr]${win.hwnd}
$r = New-Object DshWin+RECT
if (-not [DshWin]::GetWindowRect($h, [ref]$r)) { throw '取窗口位置失败' }
$w = $r.Right - $r.Left
$hh = $r.Bottom - $r.Top
if ($w -le 0 -or $hh -le 0) { throw '窗口已最小化或尺寸为 0' }
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap $w, $hh
$g = [System.Drawing.Graphics]::FromImage($bmp)
if ([DshWin]::GetForegroundWindow() -eq $h) {
  $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
} else {
  $hdc = $g.GetHdc()
  $ok = [DshWin]::PrintWindow($h, $hdc, 2)
  $g.ReleaseHdc($hdc)
  if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
}
$bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
[pscustomobject]@{ Width = $w; Height = $hh } | ConvertTo-Json -Compress
`)
  const size = JSON.parse(raw) as { Width: number; Height: number }
  const bytes = await readFile(path)
  return {
    path,
    hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    width: size.Width,
    height: size.Height,
    window: win,
  }
}

export async function screenshot(path: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  const escaped = path.replace(/'/g, "''")
  await powershell(`
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
`)
  return path
}

/** 只读窗口 UIA 控件树：返回“控件类型 | 文本”，最多 limit 条。 */
export async function readWindowText(win: WindowInfo, limit = 80): Promise<string[]> {
  const raw = await powershell(`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$h = [IntPtr]${win.hwnd}
$window = [System.Windows.Automation.AutomationElement]::FromHandle($h)
if ($window -eq $null) { throw '找不到窗口的 UIA 根节点' }
$all = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$out = @()
for ($i = 0; $i -lt $all.Count -and $out.Count -lt ${limit}; $i++) {
  $el = $all.Item($i)
  if ($el -eq $null) { continue }
  $name = $el.Current.Name
  if ([string]::IsNullOrWhiteSpace($name)) { continue }
  $type = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', ''
  $out += ($type + ' | ' + $name)
}
$out | ConvertTo-Json -Compress
`)
  if (raw === '') return []
  const parsed = JSON.parse(raw) as unknown
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.map(value => String(value)).filter(value => value.trim() !== '')
}


/** Windows 自带 OCR：调用随包 scripts/ocr.ps1。 */
export async function ocrImage(path: string): Promise<string> {
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ocr.ps1')
  const { stdout } = await run('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Path', path.replaceAll('/', '\\'),
  ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
  return stdout.trim()
}
