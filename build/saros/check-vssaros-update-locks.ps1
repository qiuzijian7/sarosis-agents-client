# Copyright (c) Saros. All rights reserved.
# Read-only by default. A committed staged update may release its bundled Windows CUA helper.
param(
	[Parameter(Mandatory = $true)][string]$InstallationPath,
	[string]$CancelPath,
	[string]$SessionEndPath,
	[string]$LogPath,
	[ValidateRange(0, 120)][int]$WaitSeconds = 30,
	[switch]$ReleaseBundledCua
)
$ErrorActionPreference = 'Stop'

function Write-VsSarosUpdateLockLog {
	param([string]$Message)
	Write-Output $Message
	if ($LogPath) { Add-Content -LiteralPath $LogPath -Value $Message -Encoding UTF8 }
}

function Get-VsSarosUpdateResources {
	param([string]$Root)
	$resolved = [IO.Path]::GetFullPath($Root).TrimEnd('\')
	if ($resolved -eq [IO.Path]::GetPathRoot($resolved).TrimEnd('\')) {
		throw 'Installation path must be an application directory.'
	}
	if (-not (Test-Path -LiteralPath $resolved)) { return @() }
	if (-not (Test-Path -LiteralPath $resolved -PathType Container)) {
		throw 'Installation path must be a directory.'
	}
	$files = New-Object 'System.Collections.Generic.List[string]'
	Get-ChildItem -LiteralPath $resolved -File -ErrorAction Stop | Where-Object { $_.Extension -in '.exe', '.dll', '.node' } | ForEach-Object { $files.Add($_.FullName) }
	# Staged resources under _ must not be included.
	$resources = Join-Path $resolved 'resources'
	if (Test-Path -LiteralPath $resources -PathType Container) {
		Get-ChildItem -LiteralPath $resources -Recurse -File -ErrorAction Stop | Where-Object { $_.Extension -in '.exe', '.dll', '.node', '.asar' } | ForEach-Object { $files.Add($_.FullName) }
	}
	return $files.ToArray()
}

function Initialize-VsSarosRestartManager {
	if ('VsSarosUpdate.RestartManager' -as [type]) { return }
	Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
namespace VsSarosUpdate {
 public static class RestartManager {
  [StructLayout(LayoutKind.Sequential)] public struct UniqueProcess {
   public uint ProcessId;
   public System.Runtime.InteropServices.ComTypes.FILETIME StartTime;
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct ProcessInfo {
   public UniqueProcess Process;
   [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string AppName;
   [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string ServiceName;
   public int AppType; public uint Status; public uint Session;
   [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int flags, string key);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint files, string[] names, uint apps, UniqueProcess[] processes, uint services, string[] serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] ProcessInfo[] affected, ref uint reasons);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder image, ref int length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetLongPathName(string path, StringBuilder image, int length);
  public static string GetLongPath(string path) {
   var image = new StringBuilder(32768);
   uint length = GetLongPathName(path, image, image.Capacity);
   return length > 0 && length < image.Capacity ? image.ToString() : null;
  }
  public static string GetSameUserImage(IntPtr process) {
   IntPtr token;
   if (!OpenProcessToken(process, 8, out token)) return null;
   try {
    using (var owner = new WindowsIdentity(token))
    using (var caller = WindowsIdentity.GetCurrent()) {
     if (!owner.User.Equals(caller.User)) return null;
    }
    var image = new StringBuilder(32768);
    int length = image.Capacity;
    return QueryFullProcessImageName(process, 0, image, ref length) ? GetLongPath(image.ToString()) : null;
   } finally { CloseHandle(token); }
  }
  public static ProcessInfo[] GetOwners(string[] files) {
   if (files.Length == 0) return new ProcessInfo[0];
   uint session;
   int error = RmStartSession(out session, 0, Guid.NewGuid().ToString("N"));
   if (error != 0) throw new InvalidOperationException("RmStartSession: " + error);
   try {
    for (int offset = 0; offset < files.Length; offset += 128) {
     int length = Math.Min(128, files.Length - offset);
     string[] batch = new string[length]; Array.Copy(files, offset, batch, 0, length);
     error = RmRegisterResources(session, (uint)length, batch, 0, null, 0, null);
     if (error != 0) throw new InvalidOperationException("RmRegisterResources: " + error);
    }
    for (int attempt = 0; attempt < 5; attempt++) {
     uint needed, count = 0, reasons = 0;
     error = RmGetList(session, out needed, ref count, null, ref reasons);
     if (error == 0) return new ProcessInfo[0];
     if (error != 234) throw new InvalidOperationException("RmGetList: " + error);
     ProcessInfo[] result = new ProcessInfo[needed]; count = needed;
     error = RmGetList(session, out needed, ref count, result, ref reasons);
     if (error == 234) continue;
     if (error != 0) throw new InvalidOperationException("RmGetList: " + error);
     Array.Resize(ref result, (int)count); return result;
    }
    throw new InvalidOperationException("Resource owners kept changing; replacement was not authorized.");
   } finally { RmEndSession(session); }
  }
 }
}
"@
}

function Get-VsSarosUpdateOwners {
	param([string[]]$Files)
	return [VsSarosUpdate.RestartManager]::GetOwners($Files)
}

function Test-VsSarosUpdateCancelled {
	param([string]$Cancel, [string]$SessionEnd)
	return ($Cancel -and (Test-Path -LiteralPath $Cancel)) -or ($SessionEnd -and (Test-Path -LiteralPath $SessionEnd))
}

function Release-VsSarosBundledCua {
	param([object[]]$Owners, [string]$Root, [string]$Cancel, [string]$SessionEnd)
	$installation = [VsSarosUpdate.RestartManager]::GetLongPath([IO.Path]::GetFullPath($Root).TrimEnd('\'))
	if (-not $installation) { return $false }
	$runtime = Join-Path $installation 'resources\app\dsh-runtime'
	$pattern = '^' + [regex]::Escape($runtime) + '\\[^\\]+\\node_modules\\@deepseek-ai\\dsh-cua-windows\\native\\bin\\win-(x64|arm64)\\dsh-cua-windows\.exe$'
	$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
	$processes = New-Object 'System.Collections.Generic.List[System.Diagnostics.Process]'
	try {
		foreach ($owner in $Owners) {
			try {
				$process = [Diagnostics.Process]::GetProcessById($owner.Process.ProcessId)
			} catch [ArgumentException] {
				continue # The observed owner exited.
			}
			$processes.Add($process)
			if ($process.HasExited) { continue }
			# Retain the process handle and check Restart Manager's creation time to reject PID reuse.
			$image = [VsSarosUpdate.RestartManager]::GetSameUserImage($process.Handle)
			$startTime = ([long]$owner.Process.StartTime.dwHighDateTime -shl 32) -bor ([long]$owner.Process.StartTime.dwLowDateTime -band 4294967295L)
			if ($process.HasExited) { continue }
			if ($process.StartTime.ToFileTimeUtc() -ne $startTime -or $process.SessionId -ne $session -or $image -notmatch $pattern) {
				Write-VsSarosUpdateLockLog ('Resource owner is not a verified bundled Windows CUA helper: pid=' + $process.Id)
				return $false
			}
		}
		# The shared CUA server can outlive the stopped Host. Only release it when
		# every remaining owner has been verified as this installation's helper.
		foreach ($process in $processes) {
			if (Test-VsSarosUpdateCancelled -Cancel $Cancel -SessionEnd $SessionEnd) { return $false }
			if (-not $process.HasExited) {
				Write-VsSarosUpdateLockLog ('Releasing bundled Windows CUA helper: pid=' + $process.Id)
				$process.Kill()
				if (-not $process.WaitForExit(5000)) { return $false }
			}
		}
		return $true
	} finally {
		foreach ($process in $processes) { $process.Dispose() }
	}
}

function Wait-VsSarosUpdateResources {
	param([string[]]$Files, [int]$Seconds, [string]$Cancel, [string]$SessionEnd, [string]$CuaInstallation)
	$deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
	do {
		if (Test-VsSarosUpdateCancelled -Cancel $Cancel -SessionEnd $SessionEnd) { throw 'Update cancelled before resource replacement.' }
		$owners = @(Get-VsSarosUpdateOwners -Files $Files)
		if ($owners.Count -eq 0) {
			if (Test-VsSarosUpdateCancelled -Cancel $Cancel -SessionEnd $SessionEnd) { throw 'Update cancelled before resource replacement.' }
			Write-VsSarosUpdateLockLog ('Native resource preflight passed: files=' + $Files.Length)
			return
		}
		foreach ($owner in $owners) {
			Write-VsSarosUpdateLockLog ('Native resource still loaded: pid=' + $owner.Process.ProcessId + ' app=' + $owner.AppName + ' status=' + $owner.Status)
		}
		if ([DateTime]::UtcNow -ge $deadline) {
			if ($CuaInstallation -and (Release-VsSarosBundledCua -Owners $owners -Root $CuaInstallation -Cancel $Cancel -SessionEnd $SessionEnd)) {
				$CuaInstallation = '' # Recheck all files once after releasing the verified helper.
				continue
			}
			throw 'Application native modules are still loaded. Close the listed processes, then retry; replacement was not started.'
		}
		Start-Sleep -Milliseconds 500
	} while ($true)
}

try {
	$resources = @(Get-VsSarosUpdateResources -Root $InstallationPath)
	Initialize-VsSarosRestartManager
	$cuaInstallation = if ($ReleaseBundledCua) { $InstallationPath }
	Wait-VsSarosUpdateResources -Files $resources -Seconds $WaitSeconds -Cancel $CancelPath -SessionEnd $SessionEndPath -CuaInstallation $cuaInstallation
	exit 0
} catch {
	Write-VsSarosUpdateLockLog ('Native resource preflight refused replacement: ' + $_.Exception.Message)
	exit 1
}
