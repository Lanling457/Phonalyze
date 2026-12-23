; Built by installer.ps1. Keep the installer and uninstaller file lists identical.
Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID zlib
AllowSkipFiles off
Name "Phonalyze"
BrandingText "Phonalyze  ${APP_VERSION}"
OutFile "${SETUP_FILE}"
InstallDir "$LOCALAPPDATA\Programs\Phonalyze"
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "Phonalyze"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "FileDescription" "Phonalyze Setup (Windows x64)"
VIAddVersionKey "LegalCopyright" "Phonalyze contributors"

!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!define APP_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Phonalyze"
!define MUI_ICON "..\assets\Phonalyze.ico"
!define MUI_UNICON "..\assets\Phonalyze.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "此向导将为当前用户安装 Phonalyze 音乐分析工作台。$\r$\n$\r$\n安装包包含离线音高分析和基础人声分离功能。高质量人声分离所需的模型需另行下载。$\r$\n$\r$\n更新前，请先关闭正在运行的 Phonalyze。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Phonalyze.exe"
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "创建桌面快捷方式"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION DesktopShortcut
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

; Deliberately enumerate the runtime, downloader and notices. Never include
; directories, user media, developer tools or optional model weights.
!macro Payload action
    !insertmacro ${action} "Phonalyze.exe"
    !insertmacro ${action} "onnxruntime.dll"
    !insertmacro ${action} "onnxruntime_providers_shared.dll"
    !insertmacro ${action} "DirectML.dll"
    !insertmacro ${action} "DirectML-LICENSE.txt"
    !insertmacro ${action} "DirectML-NOTICES.txt"
    !insertmacro ${action} "Install-Model.ps1"
    !insertmacro ${action} "README.md"
    !insertmacro ${action} "LICENSE"
    !insertmacro ${action} "THIRD-PARTY.txt"
    !insertmacro ${action} "ONNX-LICENSE.txt"
    !insertmacro ${action} "ONNX-NOTICES.txt"
!macroend

!macro CheckFile name
    ${If} ${FileExists} "$INSTDIR\${name}"
        MessageBox MB_OK|MB_ICONSTOP "目标目录已有 ${name}，请选择其他目录。" /SD IDOK
        Abort
    ${EndIf}
!macroend

!macro InstallFile name
    File "${APP_DIR}\${name}"
!macroend

!macro RemoveFile name
    ${If} ${FileExists} "$INSTDIR\${name}"
        ClearErrors
        Delete "$INSTDIR\${name}"
        ${If} ${Errors}
            MessageBox MB_OK|MB_ICONSTOP "无法移除 ${name}。请关闭 Phonalyze 后重新卸载。" /SD IDOK
            Abort
        ${EndIf}
    ${EndIf}
!macroend

!macro Shortcut location flag
    ${Unless} ${FileExists} "${location}\Phonalyze.lnk"
        ClearErrors
        CreateShortcut "${location}\Phonalyze.lnk" "$INSTDIR\Phonalyze.exe"
        ${Unless} ${Errors}
            WriteRegDWORD HKCU "${APP_KEY}" "${flag}" 1
        ${EndUnless}
    ${EndUnless}
!macroend

Function .onInit
    ${Unless} ${RunningX64}
        MessageBox MB_OK|MB_ICONSTOP "Phonalyze 需要 64 位 Windows。" /SD IDOK
        Abort
    ${EndUnless}
    SetRegView 64
    SetShellVarContext current
    ReadRegStr $0 HKCU "${APP_KEY}" "InstallLocation"
    ${If} $0 != ""
        StrCpy $INSTDIR $0
    ${EndIf}
FunctionEnd

Function DesktopShortcut
    !insertmacro Shortcut "$DESKTOP" "DesktopShortcut"
FunctionEnd

Section "Phonalyze"
    ReadRegStr $0 HKCU "${APP_KEY}" "InstallLocation"
    ${If} $0 == ""
        !insertmacro Payload CheckFile
        !insertmacro CheckFile "Uninstall.exe"
    ${ElseIf} $0 != $INSTDIR
        MessageBox MB_OK|MB_ICONSTOP "请在原目录 $0 更新，或先卸载原有版本。" /SD IDOK
        Abort
    ${EndIf}
    SetOutPath "$INSTDIR"
    !insertmacro Payload InstallFile
    WriteUninstaller "$INSTDIR\Uninstall.exe"

    WriteRegStr HKCU "${APP_KEY}" "DisplayName" "Phonalyze"
    WriteRegStr HKCU "${APP_KEY}" "DisplayVersion" "${APP_VERSION}"
    WriteRegStr HKCU "${APP_KEY}" "DisplayIcon" "$INSTDIR\Phonalyze.exe"
    WriteRegStr HKCU "${APP_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${APP_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${APP_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${APP_KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${APP_KEY}" "NoRepair" 1
    SectionGetSize 0 $0
    WriteRegDWORD HKCU "${APP_KEY}" "EstimatedSize" $0
    !insertmacro Shortcut "$SMPROGRAMS" "MenuShortcut"
SectionEnd

Function un.onInit
    SetRegView 64
    SetShellVarContext current
    ReadRegStr $0 HKCU "${APP_KEY}" "InstallLocation"
    ${If} $0 != $INSTDIR
        MessageBox MB_OK|MB_ICONSTOP "请从当前用户的原安装目录启动卸载程序。" /SD IDOK
        Abort
    ${EndIf}
FunctionEnd

Section "Uninstall"
    !insertmacro Payload RemoveFile
    ReadRegDWORD $0 HKCU "${APP_KEY}" "MenuShortcut"
    ${If} $0 == 1
        Delete "$SMPROGRAMS\Phonalyze.lnk"
    ${EndIf}
    ReadRegDWORD $0 HKCU "${APP_KEY}" "DesktopShortcut"
    ${If} $0 == 1
        Delete "$DESKTOP\Phonalyze.lnk"
    ${EndIf}
    DeleteRegKey HKCU "${APP_KEY}"
    Delete "$INSTDIR\Uninstall.exe"
    ; Non-recursive: leave downloaded models, recordings and any user files intact.
    RMDir "$INSTDIR"
SectionEnd
