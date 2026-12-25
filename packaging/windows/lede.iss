#ifndef AppVersion
  #define AppVersion "0.10.0"
#endif

#define AppName "Lede"
#define AppPublisher "xumuxi142857"
#define AppURL "https://github.com/xumuxi142857/Lede"
#define AppExeName "Lede.exe"

[Setup]
AppId={{7E6B4F9A-3C21-4B8E-9D15-8A2C6F4E1B09}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
AllowNoIcons=yes
LicenseFile=..\..\LICENSE
OutputDir=..\..\release
OutputBaseFilename=Lede-Setup-{#AppVersion}-win64
SetupIconFile=lede.ico
UninstallDisplayIcon={app}\{#AppExeName}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
AppMutex=Local\LedePaperReaderInstalled
CloseApplications=yes

[Languages]
#if FileExists(CompilerPath + "Languages\ChineseSimplified.isl")
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
#endif
Name: "english"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
english.DataPageTitle=Choose Data Folder
english.DataPageSubTitle=Where should Lede store your papers, notes, vocabulary, and local settings?
english.DataPageDesc=Each user keeps an independent folder on disk. Upgrading or uninstalling Lede will NOT delete this folder.
english.DataPageLabel=Data folder:
english.LaunchAfterInstall=Launch Lede
english.CreateDesktopIcon=Create a desktop shortcut
#if FileExists(CompilerPath + "Languages\ChineseSimplified.isl")
chinesesimp.DataPageTitle=选择数据目录
chinesesimp.DataPageSubTitle=文献 PDF、笔记、生词本和本机设置将保存在这个文件夹里
chinesesimp.DataPageDesc=你可以随时在软件设置里查看或更换该目录。以后覆盖升级或卸载 Lede 都不会删除里面的论文数据。
chinesesimp.DataPageLabel=数据保存位置：
chinesesimp.LaunchAfterInstall=安装完成后启动 Lede
chinesesimp.CreateDesktopIcon=创建桌面快捷方式
#endif

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\..\dist\Lede\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchAfterInstall}"; Flags: nowait postinstall skipifsilent

[Code]
var
  DataDirPage: TInputDirWizardPage;

function JsonEscapeAscii(const S: string): AnsiString;
var
  I, Code: Integer;
  Ch: Char;
begin
  Result := '';
  for I := 1 to Length(S) do
  begin
    Ch := S[I];
    Code := Ord(Ch);
    if Ch = '\' then
      Result := Result + '\\'
    else if Ch = '"' then
      Result := Result + '\"'
    else if Code = 8 then
      Result := Result + '\b'
    else if Code = 9 then
      Result := Result + '\t'
    else if Code = 10 then
      Result := Result + '\n'
    else if Code = 12 then
      Result := Result + '\f'
    else if Code = 13 then
      Result := Result + '\r'
    else if (Code < 32) or (Code > 126) then
      Result := Result + AnsiString(Format('\u%.4x', [Code]))
    else
      Result := Result + AnsiString(Ch);
  end;
end;

procedure InitializeWizard;
var
  SavedDir: string;
begin
  DataDirPage := CreateInputDirPage(
    wpSelectDir,
    ExpandConstant('{cm:DataPageTitle}'),
    ExpandConstant('{cm:DataPageSubTitle}'),
    ExpandConstant('{cm:DataPageDesc}'),
    False,
    'Lede'
  );
  DataDirPage.Add(ExpandConstant('{cm:DataPageLabel}'));

  if RegQueryStringValue(HKCU, 'Software\Lede', 'DataDir', SavedDir) and (Trim(SavedDir) <> '') then
    DataDirPage.Values[0] := SavedDir
  else
    DataDirPage.Values[0] := ExpandConstant('{localappdata}\Lede\data');
end;

function LauncherConfigPath: string;
begin
  Result := ExpandConstant('{localappdata}\Lede\launcher.json');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { The app can change the data directory without updating the installer registry key. }
  Result := (PageID = DataDirPage.ID) and FileExists(LauncherConfigPath);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  StateDir, CfgPath, ChosenDir: string;
  Payload: AnsiString;
begin
  if CurStep = ssPostInstall then
  begin
    { Preserve the active library and pending copy_from on upgrades, including silent installs. }
    CfgPath := LauncherConfigPath;
    if FileExists(CfgPath) then
      Exit;

    ChosenDir := RemoveBackslashUnlessRoot(Trim(DataDirPage.Values[0]));
    if ChosenDir = '' then
      ChosenDir := ExpandConstant('{localappdata}\Lede\data');

    StateDir := ExpandConstant('{localappdata}\Lede');
    ForceDirectories(StateDir);
    ForceDirectories(ChosenDir);

    Payload := '{' + #13#10 + '  "data_dir": "' + JsonEscapeAscii(ChosenDir) + '"' + #13#10 + '}' + #13#10;
    SaveStringToFile(CfgPath, Payload, False);
    RegWriteStringValue(HKCU, 'Software\Lede', 'DataDir', ChosenDir);
  end;
end;
