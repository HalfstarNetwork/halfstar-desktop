; Installateur Windows de Halfstar (Inno Setup 6) : installe l'updater, halfstar-desktop.exe, qui télécharge ensuite
; l'application (halfstar.exe) à côté de lui et la tient à jour. Voir ../main.cpp et ../../LISEZMOI.md.
;
; Pour l'utilisateur seul, sans droits administrateur, dans %LOCALAPPDATA%\Programs\Halfstar : le même dossier que celui
; où l'updater s'installe de lui-même quand il est lancé d'un dossier non modifiable. Les mises à jour s'y font donc
; toujours sans droits administrateur.
;
; Construire : update_tool\build.bat d'abord (build\Release\halfstar-desktop.exe), puis compiler ce fichier (Inno Setup
; Compiler, ou ISCC.exe compiler.iss). Version : ISCC.exe /DMyAppVersion=1.2.0 compiler.iss (sinon celle ci-dessous).
; Résultat : halfstar-setup.exe, dans ce dossier.

#define MyAppName "Halfstar"
#ifndef MyAppVersion
  #define MyAppVersion "26.1"
#endif
#define MyAppPublisher "Halfstar Network"
#define MyAppURL "https://halfstar-app.com"
#define MyAppExeName "halfstar-desktop.exe"
; identifiant de la fenêtre de l'application (build.mjs, --identifier) : le raccourci le porte aussi, pour que Windows
; groupe la fenêtre avec lui (barre des tâches, épingler) et y prenne le nom et l'icône de Halfstar (lecteur de son)
#define MyAppId "fr.halfstar.desktop"
#define DoubleAmp(Value) StringChange(Value, "&", "&&")

[Setup]
; NOTE: The value of AppId uniquely identifies this application. Do not use the same AppId value in installers for other applications.
AppId={{08DCEA58-EBF8-48D0-B720-989516AA6901}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
; pour l'utilisateur seul : %LOCALAPPDATA%\Programs\Halfstar, sans droits administrateur (comme l'updater, main.cpp › InstallRoot)
PrivilegesRequired=lowest
DefaultDirName={userpf}\{#MyAppName}
UsePreviousAppDir=no
DisableProgramGroupPage=yes
; "ArchitecturesAllowed=x64compatible" : x64, et Windows 11 sur ARM (émulation)
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; images et icône de Halfstar (assets/, faits à partir de l'étoile et du logo du site ; plusieurs tailles pour les écrans
; à haute densité)
SetupIconFile=..\..\icons\halfstar.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
WizardImageFile=assets\wizard-100.png,assets\wizard-125.png,assets\wizard-150.png,assets\wizard-175.png,assets\wizard-200.png,assets\wizard-250.png
WizardSmallImageFile=assets\wizard-small-100.png,assets\wizard-small-125.png,assets\wizard-small-150.png,assets\wizard-small-175.png,assets\wizard-small-200.png,assets\wizard-small-250.png
OutputDir=.
OutputBaseFilename=halfstar-setup
SolidCompression=yes
WizardStyle=modern dynamic
; Halfstar est fermé s'il est ouvert, pendant l'installation et la désinstallation
CloseApplications=yes

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\build\Release\{#MyAppExeName}"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; AppUserModelID: "{#MyAppId}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; AppUserModelID: "{#MyAppId}"; Tasks: desktopicon

[Run]
; premier lancement : l'updater télécharge l'application, puis l'ouvre
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#DoubleAmp(MyAppName)}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; ce que l'updater a téléchargé à côté de lui
Type: files; Name: "{app}\halfstar.exe"
Type: files; Name: "{app}\.halfstar-version"
Type: files; Name: "{app}\*.old"
Type: dirifempty; Name: "{app}"
