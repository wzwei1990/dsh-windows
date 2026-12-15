/** 轻量前台窗口进程查询：只给主动发言闸门做进程白名单/黑名单判断，不截屏、不读界面。 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
export async function activeProcessName() {
    const script = `
Add-Type @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public class CompanionActiveProcess {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public static string Name() {
    IntPtr h = GetForegroundWindow();
    uint pid;
    GetWindowThreadProcessId(h, out pid);
    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }
  }
}
"@
[CompanionActiveProcess]::Name()
`;
    try {
        const { stdout } = await run('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy', 'Bypass',
            '-Command', script,
        ], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
        return stdout.trim();
    }
    catch {
        return '';
    }
}
