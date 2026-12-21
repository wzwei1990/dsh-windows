/** 快速感知用的只读单帧截屏：只截主屏一帧 + 前台窗口信息，不用于键鼠操作（操作仍走 DSH CUA）。 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, mkdir, readFile, rename, unlink } from 'node:fs/promises'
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
  /** 8x8 灰度缩略网格（0~255），用于快速判断画面变化/场景切换 */
  grid: number[]
}

/** 两次 8x8 灰度网格的平均绝对差（0~1）；越大表示画面变化越大 */
export function screenChangeScore(previous: number[], next: number[]): number {
  if (previous.length === 0 || next.length === 0 || previous.length !== next.length) return 1
  let sum = 0
  for (let i = 0; i < previous.length; i += 1) {
    sum += Math.abs((previous[i] ?? 0) - (next[i] ?? 0))
  }
  return Math.round((sum / previous.length / 255) * 1000) / 1000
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
public class CompanionFastScreen {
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
$info = [CompanionFastScreen]::Active()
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
$small = New-Object System.Drawing.Bitmap 8, 8
$gs = [System.Drawing.Graphics]::FromImage($small)
$gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$gs.DrawImage($src, 0, 0, 8, 8)
$gs.Dispose()
$grid = @()
for ($gy = 0; $gy -lt 8; $gy++) {
  for ($gx = 0; $gx -lt 8; $gx++) {
    $px = $small.GetPixel($gx, $gy)
    $grid += [int][Math]::Round(0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B)
  }
}
$small.Dispose()
$src.Dispose()
[pscustomobject]@{ title = $info[0]; process = $info[1]; width = $ow; height = $oh; grid = $grid } | ConvertTo-Json -Compress
`
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + script,
  ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 20_000 })
  const parsed = JSON.parse(stdout.trim()) as { title?: string; process?: string; width?: number; height?: number; grid?: unknown }
  const bytes = await readFile(path)
  const grid = Array.isArray(parsed.grid)
    ? parsed.grid.map(value => Math.max(0, Math.min(255, Number(value) || 0))).slice(0, 64)
    : []
  return {
    path,
    hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    width: Number(parsed.width ?? 0),
    height: Number(parsed.height ?? 0),
    title: String(parsed.title ?? ''),
    process: String(parsed.process ?? ''),
    grid: grid.length === 64 ? grid : [],
  }
}

/** 从已有图片文件（如 CUA 截图）计算 hash + 8x8 灰度网格，构造统一 ScreenContext。 */
export async function screenContextFromImage(
  path: string,
  width: number,
  height: number,
  title: string,
  process: string,
  maxEdge = 1280,
): Promise<ScreenContext> {
  const escaped = path.replace(/'/g, "''")
  const edge = clampEdge(maxEdge)
  const script = `
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile('${escaped}')
$sw = $src.Width; $sh = $src.Height
$scale = [Math]::Min(1.0, ${edge} / [Math]::Max($sw, $sh))
$ow = [int][Math]::Max(1, [Math]::Round($sw * $scale))
$oh = [int][Math]::Max(1, [Math]::Round($sh * $scale))
$final = New-Object System.Drawing.Bitmap $ow, $oh
$fg = [System.Drawing.Graphics]::FromImage($final)
$fg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$fg.DrawImage($src, 0, 0, $ow, $oh)
$fg.Dispose()
$src.Dispose()
if ($scale -lt 1.0) { $final.Save('${escaped}.scaled.png', [System.Drawing.Imaging.ImageFormat]::Png) }
$small = New-Object System.Drawing.Bitmap 8, 8
$g = [System.Drawing.Graphics]::FromImage($small)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($final, 0, 0, 8, 8)
$g.Dispose()
$grid = @()
for ($gy = 0; $gy -lt 8; $gy++) {
  for ($gx = 0; $gx -lt 8; $gx++) {
    $px = $small.GetPixel($gx, $gy)
    $grid += [int][Math]::Round(0.299 * $px.R + 0.587 * $px.G + 0.114 * $px.B)
  }
}
$small.Dispose()
$final.Dispose()
"$ow,$oh,$scale;" + ($grid -join ',')
`
  let grid: number[] = []
  let finalWidth = Math.max(0, Math.round(width))
  let finalHeight = Math.max(0, Math.round(height))
  let scaled = false
  try {
    const { stdout } = await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ], { windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })
    const trimmed = stdout.trim()
    const semi = trimmed.indexOf(';')
    if (semi > 0) {
      const dims = trimmed.slice(0, semi).split(',')
      finalWidth = Number(dims[0]) || finalWidth
      finalHeight = Number(dims[1]) || finalHeight
      scaled = (Number(dims[2]) || 1) < 1
    }
    const values = (semi > 0 ? trimmed.slice(semi + 1) : trimmed).split(',').map(value => Math.max(0, Math.min(255, Number(value) || 0)))
    if (values.length === 64) grid = values
  } catch {
    grid = []
  }
  if (scaled) {
    const scaledPath = path + '.scaled.png'
    try {
      // CUA 附件复制过来的临时图可能带只读属性：先解除只读再替换。
      await chmod(path, 0o666).catch(() => undefined)
      await unlink(path).catch(() => undefined)
      await rename(scaledPath, path).catch(async () => {
        await copyFile(scaledPath, path)
        await unlink(scaledPath).catch(() => undefined)
      })
    } catch {
      // 缩放图替换失败则保留原图，功能不受影响
    }
  }
  const bytes = await readFile(path)
  return {
    path,
    hash: createHash('sha256').update(bytes).digest('hex').slice(0, 16),
    width: finalWidth,
    height: finalHeight,
    title,
    process,
    grid,
  }
}
