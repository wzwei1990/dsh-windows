import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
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
