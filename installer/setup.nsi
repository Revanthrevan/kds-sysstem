; SmashBoard-Setup.exe. Build with installer/build.sh.
; Silent use: SmashBoard-Setup.exe /S /PIN=123456 [/PRINTER=SmashKDS] [/OLD=C:\old-smash-board]
Unicode true
!include MUI2.nsh
!include x64.nsh
!include WinVer.nsh
!include LogicLib.nsh
!include FileFunc.nsh

!define NAME "Smash Board"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\SmashBoard"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define REG "Software\SmashBoard"
; the 64-bit PowerShell: a 32-bit one has no complete printer commands
!define PS '"$WINDIR\sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass'

Name "${NAME}"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\Smash Board"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "Smash Board ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "Smash Board installer"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright ""

Var DataDir
Var Printer
Var Pin
Var OldDir
Var HasData
Var hPrinter
Var hPin
Var hOld

!define MUI_ICON "smashboard.ico"
!define MUI_UNICON "smashboard.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "side.bmp"
!define MUI_ABORTWARNING
Page custom settingsShow settingsLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Smash Board is installed"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_TEXT "Last step, in Petpooja:$\r$\n$\r$\n1.  Close Petpooja and open it again.$\r$\n2.  Choose the printer $Printer for KOT, not Bill.$\r$\n3.  Keep your paper printer as well.$\r$\n4.  Send one test KOT."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open the kitchen board"
!define MUI_FINISHPAGE_RUN_FUNCTION openBoard
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "Smash Board needs 64-bit Windows 10 or 11." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  SetRegView 64
  SetShellVarContext all
  StrCpy $DataDir "$APPDATA\SmashBoard"      ; C:\ProgramData\SmashBoard
  StrCpy $HasData 0
  ${If} ${FileExists} "$DataDir\smash.db"
    StrCpy $HasData 1
  ${EndIf}
  ReadRegStr $Printer HKLM "${REG}" "Printer"
  ${If} $Printer == ""
    StrCpy $Printer "SmashKDS"
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/PRINTER=" $1
  ${IfNot} ${Errors}
    StrCpy $Printer $1
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/PIN=" $1
  ${IfNot} ${Errors}
    StrCpy $Pin $1
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/OLD=" $1
  ${IfNot} ${Errors}
    StrCpy $OldDir $1
  ${EndIf}
  ${If} ${Silent}
    Call checkSettings
    ${If} $0 != ""
      SetErrorLevel 3
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

; $0 = what is wrong, or empty
Function checkSettings
  StrCpy $0 ""
  StrLen $1 $Printer
  ${If} $1 < 1
  ${OrIf} $1 > 60
    StrCpy $0 "Give the printer a name (up to 60 characters)."
    Return
  ${EndIf}
  StrCpy $2 0
  ${Do}                                      ; Windows does not allow \ , ! in printer names; quotes and % would break the command
    StrCpy $3 $Printer 1 $2
    ${If} $3 == "\"
    ${OrIf} $3 == ","
    ${OrIf} $3 == "!"
    ${OrIf} $3 == '"'
    ${OrIf} $3 == "%"
      StrCpy $0 "The printer name cannot contain \ , ! % or quotes."
      Return
    ${EndIf}
    IntOp $2 $2 + 1
  ${LoopUntil} $2 >= $1
  ${If} $HasData == 1
    Return                                   ; an update keeps its data and PIN
  ${EndIf}
  ${If} $OldDir != ""
    ${IfNot} ${FileExists} "$OldDir\data\smash.db"
      StrCpy $0 "No Smash Board data was found in that old folder. Choose the folder that contains start.bat, or leave it empty."
    ${EndIf}
    Return                                   ; the old data brings its own PIN
  ${EndIf}
  StrLen $1 $Pin
  ${If} $1 < 4
  ${OrIf} $1 > 8
    StrCpy $0 "Choose an Admin PIN of 4 to 8 digits."
    Return
  ${EndIf}
  StrCpy $2 0
  ${Do}
    StrCpy $3 $Pin 1 $2
    StrCpy $4 0
    ${Do}
      ${If} $3 == $4
        ${ExitDo}
      ${EndIf}
      IntOp $4 $4 + 1
    ${LoopUntil} $4 > 9
    ${If} $4 > 9
      StrCpy $0 "The Admin PIN can only contain digits."
      Return
    ${EndIf}
    IntOp $2 $2 + 1
  ${LoopUntil} $2 >= $1
FunctionEnd

Function settingsShow
  !insertmacro MUI_HEADER_TEXT "Set up Smash Board" "Install this on the cash counter PC, where Petpooja runs."
  GetDlgItem $0 $HWNDPARENT 1                ; this page starts the installation, so its button must say so
  SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 10u "Printer name (you will choose this name in Petpooja for KOT)"
  Pop $0
  ${NSD_CreateText} 0 12u 60% 13u $Printer
  Pop $hPrinter
  ${If} $HasData == 1
    ${NSD_CreateLabel} 0 40u 100% 20u "Smash Board is already on this PC. Your orders, menu and Admin PIN are kept."
    Pop $0
  ${Else}
    ${NSD_CreateLabel} 0 36u 100% 10u "Choose an Admin PIN (4 to 8 digits). You need it to open Settings."
    Pop $0
    ${NSD_CreateNumber} 0 48u 30% 13u $Pin
    Pop $hPin
    ${NSD_SetTextLimit} $hPin 8
    ${NSD_CreateLabel} 0 74u 100% 18u "Used Smash Board before with start.bat? Choose that folder to bring over its orders, menu and PIN. Otherwise leave this empty."
    Pop $0
    ${NSD_CreateText} 0 94u 78% 13u $OldDir
    Pop $hOld
    ${NSD_CreateBrowseButton} 80% 93u 20% 15u "Browse..."
    Pop $0
    ${NSD_OnClick} $0 browseOld
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function browseOld
  Pop $0
  nsDialogs::SelectFolderDialog "Choose the old Smash Board folder (the one with start.bat)" ""
  Pop $0
  ${If} $0 != error
    ${NSD_SetText} $hOld $0
  ${EndIf}
FunctionEnd

Function settingsLeave
  ${NSD_GetText} $hPrinter $Printer
  ${If} $HasData != 1
    ${NSD_GetText} $hPin $Pin
    ${NSD_GetText} $hOld $OldDir
  ${EndIf}
  Call checkSettings
  ${If} $0 != ""
    MessageBox MB_ICONEXCLAMATION "$0"
    Abort
  ${EndIf}
FunctionEnd

; the installer runs as administrator, the program must run as the normal user (default printer, voice): Explorer starts it for us
Function openBoard
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\SmashBoard.exe"'
FunctionEnd

!macro stopProgram
  nsExec::Exec 'taskkill /F /IM SmashBoard.exe'
  Pop $0
  Sleep 1500
!macroend

Section "Install"
  SetRegView 64
  SetShellVarContext all
  !insertmacro stopProgram

  InitPluginsDir
  File "/oname=$PLUGINSDIR\check-ports.ps1" "check-ports.ps1"
  checkPorts:
  nsExec::ExecToStack '${PS} -File "$PLUGINSDIR\check-ports.ps1"'
  Pop $0
  Pop $1
  ${If} $0 == 1
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Another program is using the ports Smash Board needs: $1$\r$\n$\r$\nIf the old black Smash Board window is open, close it and press Retry." /SD IDCANCEL IDRETRY checkPorts
    SetErrorLevel 4
    Abort "Ports in use by $1"
  ${EndIf}

  DetailPrint "Copying the program..."
  RMDir /r "$INSTDIR\src"
  RMDir /r "$INSTDIR\public"
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; every Windows user on this PC may run the program, so all of them must be able to write its data
  CreateDirectory "$DataDir"
  ${If} $HasData != 1
  ${AndIf} $OldDir != ""
    DetailPrint "Bringing over the old data..."
    ClearErrors
    CopyFiles /SILENT "$OldDir\data\*.*" "$DataDir"
    ${If} ${Errors}
      SetErrorLevel 5
      Abort "The old data could not be copied. Nothing was deleted from the old folder."
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "DATA_DIR", t "$DataDir")'
  System::Call 'kernel32::SetEnvironmentVariable(t "NEW_PIN", t "$Pin")'
  nsExec::ExecToLog '"$INSTDIR\node.exe" --no-warnings "$INSTDIR\installer\first-run.js"'
  Pop $0
  System::Call 'kernel32::SetEnvironmentVariable(t "NEW_PIN", t "")'
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "The Smash Board database could not be prepared. Press Show details and send a photo of it." /SD IDOK
    SetErrorLevel 6
    Abort "Database setup failed"
  ${EndIf}
  nsExec::Exec 'icacls "$DataDir" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0

  ; other screens may connect, but only from the shop's own network. Any profile: many shop Wi-Fis are marked "Public".
  DetailPrint "Allowing the kitchen screen and TV to connect..."
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Smash Board"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Smash Board" dir=in action=allow protocol=TCP localport=3100,9100 remoteip=localsubnet profile=any program="$INSTDIR\node.exe"'
  Pop $0

  DetailPrint "Adding the printer $Printer..."
  nsExec::ExecToLog '${PS} -File "$INSTDIR\setup-printer.ps1" -Name "$Printer" -NoTest'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Smash Board is installed, but the printer $Printer could not be added. Press Show details to see why, then try Set up KOT printer in the Start menu." /SD IDOK
  ${EndIf}
  WriteRegStr HKLM "${REG}" "Printer" "$Printer"

  WriteRegStr HKLM "${RUNKEY}" "SmashBoard" '"$INSTDIR\SmashBoard.exe" /startup'
  CreateDirectory "$SMPROGRAMS\Smash Board"
  CreateShortcut "$SMPROGRAMS\Smash Board\Smash Board.lnk" "$INSTDIR\SmashBoard.exe"
  CreateShortcut "$SMPROGRAMS\Smash Board\Set up KOT printer.lnk" "$INSTDIR\setup-printer.bat"
  CreateShortcut "$SMPROGRAMS\Smash Board\Check connection.lnk" "$INSTDIR\check-connection.bat"
  CreateShortcut "$SMPROGRAMS\Smash Board\Reset Admin PIN.lnk" "$INSTDIR\reset-pin.bat"
  CreateShortcut "$SMPROGRAMS\Smash Board\Uninstall Smash Board.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Smash Board.lnk" "$INSTDIR\SmashBoard.exe"

  WriteRegStr HKLM "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKLM "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST}" "DisplayIcon" "$INSTDIR\SmashBoard.exe"
  WriteRegStr HKLM "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINST}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST}" "NoRepair" 1

  ; start now, as the normal user and without opening the browser
  CreateShortcut "$INSTDIR\start.lnk" "$INSTDIR\SmashBoard.exe" "/startup"
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\start.lnk"'
  Sleep 3000
SectionEnd

Function un.onInit
  SetRegView 64
  SetShellVarContext all
FunctionEnd

Section "Uninstall"
  !insertmacro stopProgram
  ReadRegStr $Printer HKLM "${REG}" "Printer"
  ${If} $Printer != ""
    nsExec::ExecToLog '${PS} -File "$INSTDIR\setup-printer.ps1" -Name "$Printer" -Remove'
    Pop $0
  ${EndIf}
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Smash Board"'
  Pop $0
  DeleteRegValue HKLM "${RUNKEY}" "SmashBoard"
  DeleteRegKey HKLM "${UNINST}"
  DeleteRegKey HKLM "${REG}"
  Delete "$DESKTOP\Smash Board.lnk"
  RMDir /r "$SMPROGRAMS\Smash Board"
  ; only what the installer put here
  RMDir /r "$INSTDIR\src"
  RMDir /r "$INSTDIR\public"
  RMDir /r "$INSTDIR\installer"
  Delete "$INSTDIR\*.js"
  Delete "$INSTDIR\*.bat"
  Delete "$INSTDIR\*.ps1"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\README.md"
  Delete "$INSTDIR\NODE-LICENSE.txt"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\SmashBoard.exe"
  Delete "$INSTDIR\start.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DetailPrint "Your orders and menu are kept in $APPDATA\SmashBoard"
SectionEnd
