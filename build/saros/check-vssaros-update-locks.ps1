# Copyright (c) Saros. All rights reserved.
# Read-only native module preflight. Never terminates processes or changes app files.
param(
	[Parameter(Mandatory = $true)][string]$InstallationPath,
	[string]$CancelPath,
	[string]$SessionEndPath,
	[string]$LogPath,
	[ValidateRange(0, 120)][int]$WaitSeconds = 30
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

function Wait-VsSarosUpdateResources {
	param([string[]]$Files, [int]$Seconds, [string]$Cancel, [string]$SessionEnd)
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
		if ([DateTime]::UtcNow -ge $deadline) { throw 'Application native modules are still loaded. Close the listed processes, then retry; replacement was not started.' }
		Start-Sleep -Milliseconds 500
	} while ($true)
}

try {
	$resources = @(Get-VsSarosUpdateResources -Root $InstallationPath)
	Initialize-VsSarosRestartManager
	Wait-VsSarosUpdateResources -Files $resources -Seconds $WaitSeconds -Cancel $CancelPath -SessionEnd $SessionEndPath
	exit 0
} catch {
	Write-VsSarosUpdateLockLog ('Native resource preflight refused replacement: ' + $_.Exception.Message)
	exit 1
}
