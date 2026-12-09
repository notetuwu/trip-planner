; Windows installer (Inno Setup 6). Built by the release workflow after `npm run package`:
;   iscc /DAppVersion=3.0.0 packaging\trip-planner.iss   ->   release\Trip-Planner-3.0.0-windows-x64-setup.exe
; Installs for the current user only (no admin rights needed). Trips and settings live in %APPDATA%\Trip Planner
; and are kept when uninstalling.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6A0E4F51-3C2B-4D7A-9E1F-8B5C2D4A7E90}
AppName=Trip Planner
AppVersion={#AppVersion}
AppPublisher=Trip Planner
AppPublisherURL=https://github.com/notetuwu/trip-planner
AppSupportURL=https://github.com/notetuwu/trip-planner/issues
DefaultDirName={localappdata}\Programs\Trip Planner
DefaultGroupName=Trip Planner
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\release
OutputBaseFilename=Trip-Planner-{#AppVersion}-windows-x64-setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Trip Planner.exe
UninstallDisplayName=Trip Planner
LicenseFile=..\LICENSE
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; The app has no window of its own for Setup to ask to close, so it's ended if it's still running. Without "force", an
; in-app update that finds it running gives up (the silent answer to "couldn't close" is Abort). Set here, not only in
; the app's command line, so copies already installed can update too.
CloseApplications=force
; Setup's guard against following folder links made by ordinary users is passed on to the app it starts when Setup
; needs no administrator rights (an Inno Setup bug, still open in 7.1.1). The app then couldn't see programs installed
; behind such a link: Strata's "current" folder is one, so it read as not installed until the app was restarted.
RedirectionGuard=no

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Shortcuts:"

[Files]
Source: "..\release\win\Trip Planner.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Trip Planner"; Filename: "{app}\Trip Planner.exe"
Name: "{autodesktop}\Trip Planner"; Filename: "{app}\Trip Planner.exe"; Tasks: desktopicon
; For [Run] below: Explorer can open a shortcut with its parameters, not a program with them.
Name: "{app}\Trip Planner (background)"; Filename: "{app}\Trip Planner.exe"; Parameters: "--no-window"

[Run]
; The app is started through Explorer, not by Setup itself: what Setup starts inherits Setup's guard against following
; folder links (see RedirectionGuard above), and so does everything a guarded app starts, the next update's Setup
; included. Explorer starts it as a click in the Start menu would.
Filename: "{win}\explorer.exe"; Parameters: """{app}\Trip Planner.exe"""; Description: "Start Trip Planner"; Flags: nowait postinstall skipifsilent
; Updates from inside the app run this installer silently: start the new version, without a new window (the open
; window reloads itself).
Filename: "{win}\explorer.exe"; Parameters: """{app}\Trip Planner (background).lnk"""; Flags: nowait; Check: WizardSilent

[Code]
// An earlier copy installed for all users (in Program Files, e.g. by running a setup as administrator) can't be
// replaced without admin rights, and Setup would reuse its folder ("Error 5: Access is denied"). Then this copy goes
// to the current user's folder instead, where it can also update itself later. Also for silent in-app updates.
function InProgramFiles(Dir: String): Boolean;
var D: String;
begin
  D := Uppercase(AddBackslash(Dir));
  Result := (Pos(Uppercase(AddBackslash(ExpandConstant('{commonpf64}'))), D) = 1) or (Pos(Uppercase(AddBackslash(ExpandConstant('{commonpf32}'))), D) = 1);
end;

// A running program's file can't be opened for writing.
function InUse(FileName: String): Boolean;
var Stream: TFileStream;
begin
  Result := False;
  if not FileExists(FileName) then exit;
  try
    Stream := TFileStream.Create(FileName, fmOpenReadWrite or fmShareExclusive);
    Stream.Free;
  except
    Result := True;
  end;
end;

// An in-app update starts this installer and then closes the app. Checking for running apps while it's still closing
// fails ("could not be shut down") and the silent install gives up, so it's given time to exit first. This runs before
// that check; an app that stays open is then ended by it.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Waited: Integer;
begin
  Result := '';
  if not WizardSilent then exit;
  Waited := 0;
  while InUse(ExpandConstant('{app}\Trip Planner.exe')) and (Waited < 10000) do begin
    Sleep(200);
    Waited := Waited + 200;
  end;
end;

procedure InitializeWizard;
begin
  if (not IsAdmin) and InProgramFiles(WizardForm.DirEdit.Text) then
    WizardForm.DirEdit.Text := ExpandConstant('{localappdata}\Programs\Trip Planner');
end;
