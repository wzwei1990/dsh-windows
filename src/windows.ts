import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface WindowInfo {
  id: number
  process: string
  title: string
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

export async function listWindows(): Promise<WindowInfo[]> {
  const raw = await powershell(
    "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress",
  )
  if (raw === '') return []
  const parsed = JSON.parse(raw) as unknown
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows
    .filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object')
    .map(row => ({
      id: Number(row.Id ?? 0),
      process: String(row.ProcessName ?? ''),
      title: String(row.MainWindowTitle ?? ''),
    }))
    .filter(row => row.title !== '')
}

export async function activeWindow(): Promise<WindowInfo | undefined> {
  const raw = await powershell(`
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class DshWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
$h = [DshWin]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][DshWin]::GetWindowText($h, $sb, 512)
$p = Get-Process | Where-Object { $_.MainWindowHandle -eq $h } | Select-Object -First 1
[pscustomobject]@{ Id = if ($p) { $p.Id } else { 0 }; Process = if ($p) { $p.ProcessName } else { '' }; Title = $sb.ToString() } | ConvertTo-Json -Compress
`)
  if (raw === '') return undefined
  const row = JSON.parse(raw) as Record<string, unknown>
  const title = String(row.Title ?? '')
  if (title === '') return undefined
  return { id: Number(row.Id ?? 0), process: String(row.Process ?? ''), title }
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


export interface CaptureResult {
  path: string
  hash: string
  width: number
  height: number
  window?: WindowInfo
}

/** 截指定窗口；找不到/最小化时抛错。 */
export async function captureWindow(win: WindowInfo, path: string): Promise<CaptureResult> {
  await mkdir(dirname(path), { recursive: true })
  const escaped = path.replace(/'/g, "''")
  const raw = await powershell(`
Add-Type @"
using System;
using System.Runtime.InteropServices;
public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
public class DshWinRect {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
}
"@
$p = Get-Process -Id ${win.id} -ErrorAction Stop
$h = $p.MainWindowHandle
if ($h -eq 0) { throw '窗口已最小化或没有主窗口' }
$r = New-Object RECT
[void][DshWinRect]::GetWindowRect($h, [ref]$r)
$w = $r.Right - $r.Left
$hh = $r.Bottom - $r.Top
if ($w -le 0 -or $hh -le 0) { throw '窗口尺寸为 0' }
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap $w, $hh
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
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


/** 只读窗口 UIA 控件树：返回“控件类型 | 文本”，最多 limit 条。 */
export async function readWindowText(win: WindowInfo, limit = 80): Promise<string[]> {
  const raw = await powershell(`
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, ${win.id})
$window = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
if ($window -eq $null) { throw '找不到窗口的 UIA 根节点' }
$all = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
$out = @()
for ($i = 0; $i -lt $all.Count -and $out.Count -lt ${limit}; $i++) {
  $el = $all.Item($i)
  if ($el -eq $null) { continue }
  $name = $el.Current.Name
  if ([string]::IsNullOrWhiteSpace($name)) { continue }
  $type = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
  $out += ($type + ' | ' + $name)
}
$out | ConvertTo-Json -Compress
`)
  if (raw === '') return []
  const parsed = JSON.parse(raw) as unknown
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  return rows.map(value => String(value)).filter(value => value.trim() !== '')
}
