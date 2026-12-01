# 进程名：2026-10-29 起 exe 叫 `VsSaros`（原来 `Saroasis harness`）⇒ 两个都认，
# 否则改名过渡期会"看不见"旧名实例的窗口 ⇒ 被误判成僵尸态、白杀一次。
# ★ 2026-10-30：dev 的 exe 改用独立名 `VsSaros Dev.exe`（与安装版 `VsSaros.exe` 区分开）
#   ⇒ 默认只认 dev 名（安装版的窗口不该被当成"dev 实例的窗口"，那会让 F5 走 SKIP）。
param([string[]]$ProcessName = @('VsSaros Dev', 'VsSaros', 'Saroasis harness'))
# 打印该进程（含其子进程）有几个**可见**的顶层窗口（WS_VISIBLE 且非 0x0）。
# 输出：一个整数。0 ⇒ 屏幕上没有它的窗口（= 僵尸态：进程活着但看不到 app）。
# 为什么不用 CDP / MainWindowTitle（2026-10-24 实测）：
#   · DevToolsActivePort 文件可能过期，连错端口 ⇒ 误判；
#   · aux（桌面）窗口没有 MainWindowHandle ⇒ MainWindowTitle 恒为空 ✗。
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class VisWin {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static int Count(uint[] pids) {
    var set = new HashSet<uint>(pids);
    int n = 0;
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!set.Contains(pid)) { return true; }
      if (!IsWindowVisible(h)) { return true; }
      var t = new StringBuilder(256); GetWindowTextW(h, t, 256);
      if (t.Length == 0) { return true; }          // 无标题的辅助窗口不算
      RECT r; GetWindowRect(h, out r);
      if (r.R - r.L <= 1 || r.B - r.T <= 1) { return true; }
      n++;
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
'@
# ★★ 2026-12-01（真机：F5 再按没反应）——默认名里的 `VsSaros` 同时命中**安装版**
#   （`D:\Program Files\VsSaros\VsSaros.exe`），而安装版窗口永远可见 ⇒
#   `start-dev-app.mjs` 把 `VsSaros Dev=0 / VsSaros=1` 当成"已有 dev 窗口"，SKIP 后
#   只把安装版窗口提上来 ⇒ dev 根本没启动 ✗
#   ⇒ 名字只是候选，**必须再按 dev 身份过滤**：本仓库 `.build\electron\` 下的 exe，
#     或命令行带 `--user-data-dir=...\.vssaros-dev`。
$want = @($ProcessName | ForEach-Object { $_.ToLowerInvariant() })
$pids = New-Object 'System.Collections.Generic.HashSet[uint32]'

function Test-VisibleWindowDevProcess($row) {
	$exePath = [string]$row.ExecutablePath
	$cmd = [string]$row.CommandLine
	if ($exePath -match '(?i)[\\/]\.build[\\/]electron[\\/]') { return $true }
	if ($cmd -match '(?i)--user-data-dir\s*=?\s*"?[^"\s]*\.vssaros-dev') { return $true }
	return $false
}

# CIM 与 wmic 同源，能看到 `Get-Process -Name` 漏掉的进程；同时读命令行/路径做 dev 过滤。
foreach ($row in @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
	$name = ([string]$row.Name).ToLowerInvariant()
	if (-not $name) { continue }
	$hit = $false
	foreach ($n in $want) {
		$exe = if ($n.EndsWith('.exe')) { $n } else { $n + '.exe' }
		if ($name -eq $n -or $name -eq $exe) { $hit = $true; break }
	}
	if (-not $hit) { continue }
	if (-not (Test-VisibleWindowDevProcess $row)) { continue }
	[void]$pids.Add([uint32]$row.ProcessId)
}

if ($pids.Count -eq 0) { Write-Output 0; exit 0 }
Write-Output ([VisWin]::Count(@($pids)))
