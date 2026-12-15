/** 单帧屏幕感知：只截当前主屏一帧和前台窗口信息，不做联系表/连续截图压缩。 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export interface ScreenContext {
  path: string
  hash: string
  width: number
  height: number
  title: string
  process: string
}

function clampEdge(value: number): number {
  if (!Number.isFinite(value)) return 1280
  return Math.max(640, Math.min(1920, Math.floor(value)))
}

export async function captureScreenContext(path: string, maxEdge = 1280): Promise<ScreenContext> {
  await mkdir(dirname(path), { recursive: true })
  const escaped = path.replace(/'/g, "''")
  const edge = clampEdge(maxEdge)
  const script = `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class CompanionScreen {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static string[] Active() {
    var h = GetForegroundWindow();
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    string proc = "";
    try { proc = Process.GetProcessById((int)pid).ProcessName; } catch {}
    return new string[] { sb.ToString().Trim(), proc };
  }
}
"@
$info = [CompanionScreen]::Active()
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$w = $b.Width; $h = $b.Height
$scale = [Math]::Min(1.0, ${edge} / [Math]::Max($w, $h))
$src = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($src)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$g.Dispose()
if ($scale -lt 1.0) {
  $ow = [int][Math]::Round($w * $scale)
  $oh = [int][Math]::Round($h * $scale)
  $sized = New-Object System.Drawing.Bitmap $ow, $oh
  $g2 = [System.Drawing.Graphics]::FromImage($sized)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($src, 0, 0, $ow, $oh)
  $g2.Dispose()
  $src.Dispose()
  $src = $sized
} else {
  $ow = $w; $oh = $h
}
$src.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$src.Dispose()
[pscustomobject]@{ title = $info[0]; process = $info[1]; width = $ow; height = $oh } | ConvertTo-Json -Compress
`
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-Command', "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + script,
  ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 20_000 })
  const parsed = JSON.parse(stdout.trim()) as { title?: string; process?: string; width?: number; height?: number }
  const bytes = await readFile(path)
  return {
    path,
    hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    width: Number(parsed.width ?? 0),
    height: Number(parsed.height ?? 0),
    title: String(parsed.title ?? ''),
    process: String(parsed.process ?? ''),
  }
}
