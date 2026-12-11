function UpdateOpenProcess(DesiredAccess: Cardinal; InheritHandle: Boolean; ProcessId: Cardinal): THandle;
  external 'OpenProcess@kernel32.dll stdcall';
function UpdateWaitForSingleObject(Handle: THandle; Milliseconds: Cardinal): Cardinal;
  external 'WaitForSingleObject@kernel32.dll stdcall';
function UpdateCloseHandle(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';
function UpdateCreateFile(FileName: String; DesiredAccess, ShareMode: Cardinal; SecurityAttributes: Integer; CreationDisposition, FlagsAndAttributes: Cardinal; TemplateFile: THandle): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function UpdateLastError(): Cardinal;
  external 'GetLastError@kernel32.dll stdcall';
function UpdateGetFileAttributes(FileName: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function IsStagingReparsePoint(Path: String): Boolean;
var
  Attributes: Cardinal;
begin
  Attributes := UpdateGetFileAttributes(Path);
  Result := (Attributes <> $FFFFFFFF) and ((Attributes and $0400) <> 0);
end;

function UpdateQueryProcessImage(Process: THandle; Flags: Cardinal; ImagePath: String; var Size: Cardinal): Boolean;
  external 'QueryFullProcessImageNameW@kernel32.dll stdcall';
function UpdateGetLongPathName(ShortPath, LongPath: String; Size: Cardinal): Cardinal;
  external 'GetLongPathNameW@kernel32.dll stdcall';
function UpdateCreateMutex(Attributes: Integer; InitialOwner: Boolean; Name: String): THandle;
  external 'CreateMutexW@kernel32.dll stdcall';
function UpdateWindowVisible(Window: HWND): Boolean;
  external 'IsWindowVisible@user32.dll stdcall';

var
  StagedUpdateBase: String;
  StagedCommitMutex: THandle;
  UpdateOwnerHandle: THandle;
  UpdateOwnerCaptureFailed: Boolean;
  UpdateReplacementFailed: Boolean;
  ReopenAfterStagedPreflightFailure: Boolean;
  StagedRestartAuthorized: Boolean;
  StagedUpdateWindow: TSetupForm;
  StagedUpdateStatus: TNewStaticText;

procedure KeepStagedUpdateWindowOpen(Sender: TObject; var CanClose: Boolean);
begin
  CanClose := False;
end;

procedure ShowStagedUpdateStatus(MessageName: String);
var
  Progress: TNewProgressBar;
begin
  try
    if StagedUpdateWindow = nil then begin
      // The main wizard stays hidden during staging. Use a separate window after
      // the restart is committed so there is feedback while the app is closed.
      StagedUpdateWindow := CreateCustomForm();
      StagedUpdateWindow.ClientWidth := ScaleX(420);
      StagedUpdateWindow.ClientHeight := ScaleY(100);
      StagedUpdateWindow.Caption := FmtMessage(CustomMessage('StagedUpdateTitle'), [ExpandConstant('{#ExeBasename}')]);
      StagedUpdateWindow.Position := poScreenCenter;
      StagedUpdateWindow.BorderStyle := bsDialog;
      StagedUpdateWindow.BorderIcons := [];
      StagedUpdateWindow.OnCloseQuery := @KeepStagedUpdateWindowOpen;

      StagedUpdateStatus := TNewStaticText.Create(StagedUpdateWindow);
      StagedUpdateStatus.Parent := StagedUpdateWindow;
      StagedUpdateStatus.AutoSize := False;
      StagedUpdateStatus.WordWrap := True;
      StagedUpdateStatus.SetBounds(ScaleX(20), ScaleY(20), ScaleX(380), ScaleY(36));

      Progress := TNewProgressBar.Create(StagedUpdateWindow);
      Progress.Parent := StagedUpdateWindow;
      Progress.SetBounds(ScaleX(20), ScaleY(64), ScaleX(380), ScaleY(14));
      Progress.Style := npbstMarquee;
    end;
    StagedUpdateStatus.Caption := CustomMessage(MessageName);
    StagedUpdateWindow.Show();
    StagedUpdateWindow.Update();
    Log('Staged update status: ' + MessageName + ', window visible: ' + IntToStr(Ord(UpdateWindowVisible(StagedUpdateWindow.Handle))));
  except
    // 2026-12-11 真机（Setup Log 2026-12-11 #002.txt）：长时间暂存后
    // CreateCustomForm/Show 抛 ERROR_NOT_ENOUGH_MEMORY (Code 8)。状态窗口只是反馈，
    // 异常从 AfterInstall 回调冒泡被 /suppressmsgboxes 压成 OK ⇒ FinishStaging 中断，
    // StagedUpdateAuthorized 永不置位 ⇒ 没有 inno_updater、没有 [Run] 启动。
    StagedUpdateWindow := nil;
    Log('Staged update status window unavailable: ' + GetExceptionMessage);
  end;
end;

function CaptureUpdateOwner(): Boolean;
var
  Owner: Integer;
  Value: String;
begin
  Result := True;
  if not IsBackgroundUpdate() then exit;
  Value := ExpandConstant('{param:updatepid|}');
  if (Value = '') and not IsStagedUpdate() then exit;
  Owner := StrToIntDef(Value, 0);
  if Owner <= 0 then begin
    Result := False;
    UpdateOwnerCaptureFailed := True;
    Log('Update owner PID is invalid; refusing installation.');
    exit;
  end;
  if IsStagedUpdate() then begin
    // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION: tie the handle to the live app image.
    UpdateOwnerHandle := UpdateOpenProcess($00101000, False, Owner);
    if UpdateOwnerHandle = 0 then begin
      Result := False;
      Log('Staged update requires an observable live application process.');
      exit;
    end;
    Result := UpdateWaitForSingleObject(UpdateOwnerHandle, 0) = 258;
    exit;
  end;
  UpdateOwnerHandle := UpdateOpenProcess($00100000, False, Owner);
  if UpdateOwnerHandle = 0 then begin
    if UpdateLastError() <> 87 then begin
      Result := False;
      UpdateOwnerCaptureFailed := True;
      Log('Unable to observe update owner exit; refusing installation.');
    end;
  end;
end;

function UpdateCancelled(): Boolean;
begin
  Result := FileExists(ExpandConstant('{param:cancel|}')) or FileExists(ExpandConstant('{param:sessionend|}'));
end;

function StagedUpdateLongPath(Path: String): String;
var
  Buffer: String;
  Count: Cardinal;
begin
  Result := '';
  SetLength(Buffer, 32768);
  Count := UpdateGetLongPathName(Path, Buffer, Length(Buffer));
  if (Count = 0) or (Count >= Length(Buffer)) then exit;
  SetLength(Buffer, Count);
  Result := Buffer;
end;

function StagedOwnerMatchesInstallation(): Boolean;
var
  ImagePath, InstallationExe: String;
  Size: Cardinal;
begin
  Result := False;
  if UpdateOwnerHandle = 0 then exit;
  Size := 32768;
  SetLength(ImagePath, Size);
  if not UpdateQueryProcessImage(UpdateOwnerHandle, 0, ImagePath, Size) then exit;
  SetLength(ImagePath, Size);
  InstallationExe := StagedUpdateLongPath(ExpandConstant('{app}\{#ExeBasename}.exe'));
  Result := (InstallationExe <> '') and (CompareText(StagedUpdateLongPath(ImagePath), InstallationExe) = 0);
end;

function StagedOwnerStillRunning(): Boolean;
begin
  Result := (UpdateOwnerHandle <> 0) and (UpdateWaitForSingleObject(UpdateOwnerHandle, 0) = 258);
end;

function PublishStagedUpdateReady(): Boolean;
begin
  Result := False;
  if UpdateCancelled() or (UpdateOwnerHandle = 0) then exit;
  if UpdateWaitForSingleObject(UpdateOwnerHandle, 0) <> 258 then exit;
  Result := SaveStringToFile(StagedUpdateBase + '.ready', 'ready', False);
end;

function HasStagedRestartRequest(): Boolean;
var
  Content: AnsiString;
begin
  Result := False;
  if LoadStringFromFile(StagedUpdateBase + '.restart', Content) then
    Result := Content = 'restart';
end;

function HasStagedCommitReceipt(): Boolean;
var
  Content: AnsiString;
begin
  Result := False;
  if LoadStringFromFile(StagedUpdateBase + '.commit', Content) then
    Result := Content = 'commit';
end;

function HoldStagedCommitMutex(): Boolean;
begin
  if StagedCommitMutex = 0 then
    StagedCommitMutex := UpdateCreateMutex(0, False, '{#AppMutex}-stage-committing');
  Result := StagedCommitMutex <> 0;
end;

procedure DropStagedCommitMutex();
begin
  if StagedCommitMutex <> 0 then begin
    UpdateCloseHandle(StagedCommitMutex);
    StagedCommitMutex := 0;
    // Missing .armed now proves the startup gate has been released.
    DeleteFile(StagedUpdateBase + '.armed');
  end;
end;

function ObserveStagedRestartRequest(): Boolean;
begin
  Result := True;
  if HasStagedRestartRequest() then begin
    if StagedCommitMutex = 0 then begin
      Result := HoldStagedCommitMutex() and not UpdateCancelled();
      if Result then
        Result := SaveStringToFile(StagedUpdateBase + '.armed', 'armed', False);
    end;
  end else
    DropStagedCommitMutex();
end;

function WaitForUpdateOwnerExit(): Boolean;
var
  Status: Cardinal;
begin
  Result := False;
  if UpdateOwnerCaptureFailed then exit;
  if UpdateOwnerHandle <> 0 then begin
    Log('Waiting for the original application process to terminate.');
    repeat
      if UpdateCancelled() then exit;
      // Block new launches before the client begins quitting, but do not
      // authorize any writes until both owner exit and commit are proven.
      if IsStagedUpdate() then begin
        if not ObserveStagedRestartRequest() then exit;
        if (StagedUpdateWindow = nil) and (StagedCommitMutex <> 0) and HasStagedCommitReceipt() then
          ShowStagedUpdateStatus('StagedUpdateWaitingForExit');
        Status := UpdateWaitForSingleObject(UpdateOwnerHandle, 200);
      end else
        Status := UpdateWaitForSingleObject(UpdateOwnerHandle, 1000);
      if (Status <> 0) and (Status <> 258) then begin
        Log('Application process wait failed; refusing replacement.');
        exit;
      end;
    until Status = 0;
    Log('Original application process has terminated.');
    UpdateCloseHandle(UpdateOwnerHandle);
    UpdateOwnerHandle := 0;
  end;
  Result := not UpdateCancelled();
end;

function WaitForStagedUpdateCommit(): Boolean;
begin
  Result := False;
  if UpdateOwnerHandle = 0 then exit;
  if not WaitForUpdateOwnerExit() then exit;
  if (StagedCommitMutex = 0) or not HasStagedRestartRequest() then exit;
  // Inspect commit only after the retained owner process was signalled.
  Result := HasStagedCommitReceipt() and not UpdateCancelled();
  // 用户已明确点「重启」、应用也已退出：从此刻起安装器必须把应用带回来。
  // 若后面 [Run] 的 Check 求值再出异常，DeinitializeSetup 据此兜底重开。
  if Result then StagedRestartAuthorized := True;
end;

function WaitForUpdateArchiveUnlock(): Boolean;
var
  Archive: String;
  Handle: THandle;
  ErrorCode: Cardinal;
  Attempt: Integer;
begin
  Result := False;
  Archive := ExpandConstant('{app}\{#VersionedResourcesFolder}\resources\app\node_modules.asar');
  for Attempt := 1 to 30 do begin
    if UpdateCancelled() then exit;
    Handle := UpdateCreateFile(Archive, $80000000, 0, 0, 3, 0, 0);
    if Handle <> THandle(-1) then begin
      UpdateCloseHandle(Handle);
      Result := True;
      exit;
    end;
    ErrorCode := UpdateLastError();
    if (ErrorCode = 2) or (ErrorCode = 3) then begin
      Result := True;
      exit;
    end;
    if (ErrorCode <> 32) and (ErrorCode <> 33) then begin
      Log('Archive preflight failed with error ' + IntToStr(ErrorCode));
      exit;
    end;
    Log('Archive still in use; waiting before replacement (' + IntToStr(Attempt) + '/30).');
    Sleep(1000);
  end;
  Log('Archive remains locked; original installation has not been replaced.');
end;

function WaitForUpdateNativeResources(ReleaseBundledCua: Boolean): Boolean;
var
  ScriptPath: String;
  LogPath: String;
  LogContents: AnsiString;
  Params: String;
  ResultCode: Integer;
begin
  Result := False;
  if UpdateCancelled() then exit;
  try
    ExtractTemporaryFile('check-vssaros-update-locks.ps1');
    ScriptPath := ExpandConstant('{tmp}\check-vssaros-update-locks.ps1');
    LogPath := ExpandConstant('{tmp}\vssaros-native-locks.log');
    DeleteFile(LogPath);
    Params := '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ' + AddQuotes(ScriptPath)
      + ' -InstallationPath ' + AddQuotes(ExpandConstant('{app}'))
      + ' -LogPath ' + AddQuotes(LogPath);
    if ExpandConstant('{param:cancel|}') <> '' then
      Params := Params + ' -CancelPath ' + AddQuotes(ExpandConstant('{param:cancel|}'));
    if ExpandConstant('{param:sessionend|}') <> '' then
      Params := Params + ' -SessionEndPath ' + AddQuotes(ExpandConstant('{param:sessionend|}'));
    if ReleaseBundledCua then
      Params := Params + ' -ReleaseBundledCua';
    Log('Checking loaded native modules before deleting application resources.');
    if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then begin
      Log('Native module preflight failed to start: ' + IntToStr(ResultCode));
      exit;
    end;
    if LoadStringFromFile(LogPath, LogContents) then Log(String(LogContents));
    if ResultCode <> 0 then begin
      Log('Native module preflight refused replacement: ' + IntToStr(ResultCode));
      exit;
    end;
    Result := not UpdateCancelled();
  except
    Log('Native module preflight failed: ' + GetExceptionMessage);
  end;
end;

procedure DeinitializeSetup();
var
  ResultCode: Integer;
begin
  if StagedUpdateWindow <> nil then
    StagedUpdateWindow.Free();
  DropStagedCommitMutex();
  if UpdateOwnerHandle <> 0 then begin
    UpdateCloseHandle(UpdateOwnerHandle);
    UpdateOwnerHandle := 0;
  end;
  // Inno calls this after rolling back the staged files. The startup gate is now released.
  // ★ 2026-12-11：显式重启授权后，若 [Run] 的 ShouldRelaunchStagedUpdate 未能接管
  //   （例如 Check 求值抛异常），这里必须兜底把应用带回来；成功路径由 Check 清掉标志，
  //   不会重复启动。取消/否决/系统会话结束由 UpdateCancelled() 与
  //   CancelStagedInstall() 排除（F8 的既有行为）。
  if (ReopenAfterStagedPreflightFailure or StagedRestartAuthorized) and not UpdateCancelled() then begin
    if ReopenAfterStagedPreflightFailure then
      Log('Reopening the existing application after staged preflight failure.')
    else
      Log('Reopening the application after an unhandled staged relaunch failure.');
    StagedRestartAuthorized := False;
    if not Exec(ExpandConstant('{app}\{#ExeBasename}.exe'), '--update-relaunch', '', SW_SHOWNORMAL, ewNoWait, ResultCode) then
      Log('Unable to reopen the existing application: ' + IntToStr(ResultCode));
  end;
end;
