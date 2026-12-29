; OnAir A2A Load Sheet Bridge — per-user installer (no admin needed)
; Drop the EFB package into the sim's Community folder, install the single-exe
; bridge, and merge a <Launch.Addon> entry into EXE.xml so MSFS starts it.
Unicode True
!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef APPVER
  !define APPVER "0.2.0"
!endif
!define APPNAME "OnAir A2A Load Sheet Bridge"
!define COMPANY "LinuxGamerUK"
# build-release.sh passes absolute paths (-DSTAGE / -DOUTFILE); makensis on
# POSIX doesn't resolve relative forward-slash paths the way you'd expect.
!ifndef STAGE
  !define STAGE "${__FILEDIR__}/stage"
!endif
!ifndef OUTFILE
  !define OUTFILE "${__FILEDIR__}/../dist-release/OnAirLoadSheet-Setup-${APPVER}.exe"
!endif

Name "${APPNAME} ${APPVER}"
OutFile "${OUTFILE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\OnAirLoadSheet"
InstallDirRegKey HKCU "Software\OnAirLoadSheet" "InstallDir"
SetCompressor /SOLID lzma

VIProductVersion "${APPVER}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "CompanyName" "${COMPANY}"
VIAddVersionKey "FileDescription" "OnAir load-sheet bridge + MSFS 2024 EFB app"
VIAddVersionKey "FileVersion" "${APPVER}"
VIAddVersionKey "LegalCopyright" "MIT License - ${COMPANY}"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "Installs two things for Microsoft Flight Simulator 2024:$\r$\n$\r$\n  • the OnAir -> A2A load-sheet bridge (a single exe, no Node needed)$\r$\n  • its default-EFB app (OnAir Loadsheet) into the sim's Community folder$\r$\n$\r$\nIt also adds an auto-start entry to the sim's EXE.xml so the bridge launches with the sim — invisibly (no console window) and dormant: it only becomes active while an A2A Piper Comanche or Aerostar is loaded. No admin rights are needed.$\r$\n$\r$\nSupports the A2A Piper PA-24-250 Comanche and the A2A Piper PA-60 Aerostar 600."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Installed"
!define MUI_FINISHPAGE_TEXT "Restart Microsoft Flight Simulator 2024 so it loads the EFB app and the auto-start entry.$\r$\n$\r$\nFrom then on the bridge starts and stops with the sim. While it runs, the dashboard is at http://127.0.0.1:8791/ and the EFB app is called OnAir Loadsheet."
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  ; stop a running copy (from an earlier install)
  nsExec::ExecToLog 'taskkill /IM onair-a2a-bridge.exe /F'
  Pop $0

  SetOutPath $INSTDIR
  File "${STAGE}/onair-a2a-bridge.exe"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; locate the sim's Packages folder and drop the EFB package into Community
  Call FindPackagesDir
  StrCpy $R8 "$R9\Community\onair-loadsheet-efb"
  SetOutPath $R8
  File /r "${STAGE}/onair-loadsheet-efb/*"

  ; register the EXE.xml auto-start entry (points at this install)
  nsExec::ExecToLog '"$INSTDIR\onair-a2a-bridge.exe" --add-autostart'
  Pop $0

  WriteRegStr HKCU "Software\OnAirLoadSheet" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\OnAirLoadSheet" "PkgPath" "$R8"
  WriteRegStr HKCU "Software\OnAirLoadSheet" "Version" "${APPVER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "DisplayVersion" "${APPVER}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "Publisher" "${COMPANY}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "DisplayIcon" "$INSTDIR\onair-a2a-bridge.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet" "NoRepair" 1
  WriteUninstaller "$INSTDIR\uninstall.exe"
SectionEnd

Function FindPackagesDir
  ; returns the sim's Packages folder in $R9 (from InstalledPackagesPath in UserCfg.opt)
  StrCpy $R9 ""
  StrCpy $R0 "$LOCALAPPDATA\Packages\Microsoft.Limitless_8wekyb3d8bbwe\LocalCache\UserCfg.opt"
  IfFileExists $R0 0 +2
    Call ReadUserCfg
  ${If} $R9 == ""
    StrCpy $R0 "$APPDATA\Microsoft Flight Simulator 2024\UserCfg.opt"
    IfFileExists $R0 0 +2
      Call ReadUserCfg
  ${EndIf}
  ${If} $R9 == ""
    StrCpy $R9 "$APPDATA\Microsoft Flight Simulator 2024\Packages"
  ${EndIf}
  DetailPrint "Sim packages folder: $R9"
FunctionEnd

Function ReadUserCfg
  FileOpen $R1 $R0 r
  ${If} $R1 != ""
    ${Do}
      FileRead $R1 $R2
      ${If} $R2 == ""
        ${ExitDo}
      ${EndIf}
      StrCpy $R3 $R2 22
      ${If} $R3 == "InstalledPackagesPath "
        StrCpy $R4 $R2 "" 22      ; drop 'InstalledPackagesPath ' (FileRead already trims EOL)
        StrCpy $R5 $R4 1
        ${If} $R5 == '"'
          StrCpy $R4 $R4 "" 1     ; drop leading quote
          StrCpy $R4 $R4 -1       ; drop trailing quote
        ${EndIf}
        StrCpy $R9 $R4
        ${ExitDo}
      ${EndIf}
    ${Loop}
    FileClose $R1
  ${EndIf}
FunctionEnd

Section "Uninstall"
  nsExec::ExecToLog '"$INSTDIR\onair-a2a-bridge.exe" --remove-autostart'
  Pop $0
  nsExec::ExecToLog 'taskkill /IM onair-a2a-bridge.exe /F'
  Pop $0
  ReadRegStr $0 HKCU "Software\OnAirLoadSheet" "PkgPath"
  ${If} $0 != ""
    RMDir /r "$0"
  ${EndIf}
  Delete "$INSTDIR\onair-a2a-bridge.exe"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\OnAirLoadSheet"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\OnAirLoadSheet"
SectionEnd
