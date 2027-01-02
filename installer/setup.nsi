; SmashBoard-Setup.exe. Build with installer/build.sh.
; Silent use: SmashBoard-Setup.exe /S /PIN=123456 [/PRINTER=SmashKDS] [/OLD=C:\old-smash-board]
; /NOSTART: do not start the program at the end (installer/update.ps1 starts it itself)
; Second POS (hands its KOTs to the main PC, which it finds by itself): SmashBoard-Setup.exe /S /MAIN=auto [/PRINTER=SmashKDS], or /MAIN=192.168.0.10
; Exit codes: 2 Windows too old, 3 settings, 4 ports in use, 5 old data, 6 database, 7 main PC not found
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
Var Main          ; address of the main PC, or empty when this is the main PC
Var hMain
Var hModeMain
Var hModeSecond
Var hMain1        ; the boxes shown only for the main PC ...
Var hMain2
Var hMain3
Var hSecond1      ; ... and only for a second POS
Var hSecond2
Var NoStart
Var NewMain       ; 1: the main PC was chosen just now (not by an update), so it must answer and the remembered one is forgotten

!define MUI_ICON "smashboard.ico"
!define MUI_UNICON "smashboard.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "side.bmp"
!define MUI_ABORTWARNING
Page custom settingsShow settingsLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "Smash Board is installed"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_TEXT "Last step, in Petpooja on this PC:$\r$\n$\r$\n1.  Close Petpooja and open it again.$\r$\n2.  Choose the printer $Printer for KOT, not Bill.$\r$\n3.  Untick $\"Print without printer driver$\".$\r$\n4.  Keep your paper printer. Send one test KOT."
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
  InitPluginsDir
  File "/oname=$PLUGINSDIR\check-main.ps1" "check-main.ps1"
  ReadRegStr $Main HKLM "${REG}" "Main"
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
  StrCpy $NewMain 0
  ClearErrors
  ${GetOptions} $0 "/MAIN=" $1               ; "/MAIN=" with nothing after it makes this the main PC again
  ${IfNot} ${Errors}
    StrCpy $Main $1
    StrCpy $NewMain 1
  ${EndIf}
  StrCpy $NoStart 0
  ClearErrors
  ${GetOptions} $0 "/NOSTART" $1
  ${IfNot} ${Errors}
    StrCpy $NoStart 1
  ${EndIf}
  ${If} ${Silent}
    Call checkSettings
    ${If} $0 != ""
      SetErrorLevel 3
      Quit
    ${EndIf}
    ${If} $Main != ""
    ${AndIf} $NewMain == 1                   ; an update must also work while the main PC is off
      Call checkMain
      ${If} $0 != ""
        SetErrorLevel 7
        Quit
      ${EndIf}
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
  ${If} $Main != ""                          ; letters, digits, dots and hyphens: it becomes part of a command
    StrCpy $2 0
    StrLen $1 $Main
    ${Do}
      StrCpy $3 $Main 1 $2
      StrCpy $4 0
      ${Do}
        StrCpy $5 "0123456789.-abcdefghijklmnopqrstuvwxyz" 1 $4
        ${If} $3 == $5
          ${ExitDo}
        ${EndIf}
        IntOp $4 $4 + 1
      ${LoopUntil} $4 > 37
      ${If} $4 > 37
        StrCpy $0 "The main PC's address looks like 192.168.0.10. Smash Board on the main PC shows it in Settings > Screens & Connection."
        Return
      ${EndIf}
      IntOp $2 $2 + 1
    ${LoopUntil} $2 >= $1
    Return                                   ; a second POS has no data and no PIN of its own
  ${EndIf}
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

; $0 = why the main PC cannot be used, or empty
Function checkMain
  nsExec::Exec '${PS} -File "$PLUGINSDIR\check-main.ps1" -Address "$Main"'
  Pop $1
  StrCpy $0 ""
  ${If} $1 == 1
  ${AndIf} $Main == "auto"
    StrCpy $0 "The main PC was not found on this network.$\r$\n$\r$\n1.  Is the main PC on, with Smash Board running?$\r$\n2.  Are both PCs on the same network?$\r$\n$\r$\nIf both are right, type the address of the main PC here. It shows it in Settings > Screens && Connection."
    Return
  ${EndIf}
  ${If} $1 == 2
    StrCpy $0 "$Main is this same PC. Enter the address of the other PC, where Smash Board runs."
  ${ElseIf} $1 != 0
    StrCpy $0 "No Smash Board was found at $Main.$\r$\n$\r$\n1.  Is the main PC on, with Smash Board running?$\r$\n2.  Are both PCs on the same network?$\r$\n3.  Is the address right? The main PC shows it in Settings > Screens && Connection.$\r$\n$\r$\nNothing was changed on this PC."
  ${EndIf}
FunctionEnd

Function settingsShow
  !insertmacro MUI_HEADER_TEXT "Set up Smash Board" "Install this on every PC where Petpooja prints KOTs."
  GetDlgItem $0 $HWNDPARENT 1                ; this page starts the installation, so its button must say so
  SendMessage $0 ${WM_SETTEXT} 0 "STR:$(^InstallBtn)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateRadioButton} 0 0 100% 11u "Main PC: runs the kitchen board (only one PC)"
  Pop $hModeMain
  ${NSD_CreateRadioButton} 0 13u 100% 11u "Second POS: send KOTs to the main PC"
  Pop $hModeSecond
  ${NSD_OnClick} $hModeMain modeChanged
  ${NSD_OnClick} $hModeSecond modeChanged

  ${NSD_CreateLabel} 0 31u 100% 10u "Printer name (you will choose this name in Petpooja for KOT)"
  Pop $0
  ${NSD_CreateText} 0 42u 60% 13u $Printer
  Pop $hPrinter

  ${NSD_CreateLabel} 0 63u 100% 10u "Main PC: leave $\"auto$\" to find it by itself, or type its address"
  Pop $hSecond1
  ${If} $Main == ""
    ${NSD_CreateText} 0 74u 45% 13u "auto"
  ${Else}
    ${NSD_CreateText} 0 74u 45% 13u $Main
  ${EndIf}
  Pop $hMain
  ${NSD_CreateLabel} 0 92u 100% 36u "Both PCs must be on the same network. If the address of the main PC changes later, this PC finds it again. If this PC has a board of its own it is turned off, and its old orders are kept."
  Pop $hSecond2

  ${If} $HasData == 1
    ${NSD_CreateLabel} 0 63u 100% 20u "This PC already has Smash Board data. Your orders, menu and Admin PIN are kept."
    Pop $hMain1
  ${Else}
    ${NSD_CreateLabel} 0 63u 100% 10u "Choose an Admin PIN (4 to 8 digits). You need it to open Settings."
    Pop $hMain1
    ${NSD_CreateNumber} 0 74u 30% 13u $Pin
    Pop $hPin
    ${NSD_SetTextLimit} $hPin 8
    ${NSD_CreateLabel} 0 94u 100% 18u "Used Smash Board before with start.bat? Choose that folder to bring over its orders, menu and PIN. Otherwise leave this empty."
    Pop $hMain2
    ${NSD_CreateText} 0 114u 78% 13u $OldDir
    Pop $hOld
    ${NSD_CreateBrowseButton} 80% 113u 20% 15u "Browse..."
    Pop $hMain3
    ${NSD_OnClick} $hMain3 browseOld
  ${EndIf}
  ${If} $Main == ""
    ${NSD_Check} $hModeMain
  ${Else}
    ${NSD_Check} $hModeSecond
  ${EndIf}
  Call showMode
  nsDialogs::Show
FunctionEnd

Function modeChanged
  Pop $0
  Call showMode
FunctionEnd

; only the boxes that belong to the chosen kind of PC
Function showMode
  ${NSD_GetState} $hModeSecond $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $1 ${SW_HIDE}
    StrCpy $2 ${SW_SHOW}
  ${Else}
    StrCpy $1 ${SW_SHOW}
    StrCpy $2 ${SW_HIDE}
  ${EndIf}
  ShowWindow $hMain1 $1
  ${If} $HasData != 1
    ShowWindow $hPin $1
    ShowWindow $hMain2 $1
    ShowWindow $hOld $1
    ShowWindow $hMain3 $1
  ${EndIf}
  ShowWindow $hSecond1 $2
  ShowWindow $hMain $2
  ShowWindow $hSecond2 $2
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
  StrCpy $Main ""
  StrCpy $NewMain 1
  ${NSD_GetState} $hModeSecond $1
  ${If} $1 == ${BST_CHECKED}
    ${NSD_GetText} $hMain $Main
    ${If} $Main == ""
      MessageBox MB_ICONEXCLAMATION "Type auto, or the address of the main PC."
      Abort
    ${EndIf}
  ${EndIf}
  Call checkSettings
  ${If} $0 == ""
  ${AndIf} $Main != ""
    Call checkMain
  ${EndIf}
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

!macro removeProgram                          ; only what the installer put here
  ${If} ${FileExists} "$INSTDIR\installer\tasks.ps1"
    nsExec::Exec '${PS} -File "$INSTDIR\installer\tasks.ps1" -Remove'
    Pop $0
  ${EndIf}
  RMDir /r "$INSTDIR\update"
  RMDir /r "$INSTDIR\previous"
  Delete "$INSTDIR\update.json"
  Delete "$INSTDIR\second.json"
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
  nsExec::Exec 'netsh advfirewall firewall delete rule name="Smash Board"'
  Pop $0
  DeleteRegValue HKLM "${RUNKEY}" "SmashBoard"
  Delete "$DESKTOP\Smash Board.lnk"
  Delete "$DESKTOP\Smash Board.url"
  RMDir /r "$SMPROGRAMS\Smash Board"
!macroend

; what both kinds of PC need: the program, its data folder, the printer, the updates and the icons
Function installProgram
  File "/oname=$PLUGINSDIR\check-ports.ps1" "check-ports.ps1"
  checkPorts:
  StrCpy $2 ""
  ${If} $Main != ""
    StrCpy $2 " -Second"
  ${EndIf}
  nsExec::ExecToStack '${PS} -File "$PLUGINSDIR\check-ports.ps1"$2'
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
  Delete "$INSTDIR\second.json"
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  CreateDirectory "$DataDir"

  nsExec::Exec 'netsh advfirewall firewall delete rule name="Smash Board"'
  Pop $0
FunctionEnd

Function installRest
  ; every Windows user on this PC may run the program, so all of them must be able to write its data
  nsExec::Exec 'icacls "$DataDir" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0

  DetailPrint "Adding the printer $Printer..."
  nsExec::ExecToLog '${PS} -File "$INSTDIR\setup-printer.ps1" -Name "$Printer" -NoTest'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "Smash Board is installed, but the printer $Printer could not be added. Press Show details to see why, then try Set up KOT printer in the Start menu." /SD IDOK
  ${EndIf}

  DetailPrint "Preparing automatic updates..."
  nsExec::ExecToLog '${PS} -File "$INSTDIR\installer\tasks.ps1"'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Automatic updates are not available on this PC. New versions can still be installed by hand."
  ${EndIf}

  WriteRegStr HKLM "${RUNKEY}" "SmashBoard" '"$INSTDIR\SmashBoard.exe" /startup'
  CreateDirectory "$SMPROGRAMS\Smash Board"
  CreateShortcut "$SMPROGRAMS\Smash Board\Smash Board.lnk" "$INSTDIR\SmashBoard.exe"
  CreateShortcut "$SMPROGRAMS\Smash Board\Smash Board Customer TV.lnk" "$INSTDIR\SmashBoard.exe" "/tv"
  Delete "$DESKTOP\Smash Board.url"
  CreateShortcut "$DESKTOP\Smash Board.lnk" "$INSTDIR\SmashBoard.exe"
FunctionEnd

; A second POS: second.json tells the program to hand its KOTs to the main PC instead of showing a board of its own. Its old orders stay in $DataDir.
; It only listens to this PC itself, so the firewall needs no rule.
Function installSecond
  Call installProgram
  FileOpen $0 "$INSTDIR\second.json" w
  FileWrite $0 '{"main":"$Main"}'
  FileClose $0
  ${If} $NewMain == 1
    Delete "$DataDir\relay\main.json"
  ${EndIf}
  Delete "$SMPROGRAMS\Smash Board\Reset Admin PIN.lnk"
  Call installRest
  WriteRegStr HKLM "${REG}" "Main" "$Main"
FunctionEnd

Function installMain
  Call installProgram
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

  ; other screens may connect, but only from the shop's own network. Any profile: many shop Wi-Fis are marked "Public".
  DetailPrint "Allowing the kitchen screen and TV to connect..."
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Smash Board" dir=in action=allow protocol=TCP localport=3100,9100 remoteip=localsubnet profile=any program="$INSTDIR\node.exe"'
  Pop $0
  Call installRest
  CreateShortcut "$SMPROGRAMS\Smash Board\Reset Admin PIN.lnk" "$INSTDIR\reset-pin.bat"
  DeleteRegValue HKLM "${REG}" "Main"
FunctionEnd

Section "Install"
  SetRegView 64
  SetShellVarContext all
  !insertmacro stopProgram
  ${If} $Main != ""
    Call installSecond
  ${Else}
    Call installMain
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${REG}" "Printer" "$Printer"
  CreateShortcut "$SMPROGRAMS\Smash Board\Set up KOT printer.lnk" "$INSTDIR\setup-printer.bat"
  CreateShortcut "$SMPROGRAMS\Smash Board\Check connection.lnk" "$INSTDIR\check-connection.bat"
  CreateShortcut "$SMPROGRAMS\Smash Board\Uninstall Smash Board.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKLM "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKLM "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST}" "DisplayIcon" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINST}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST}" "NoRepair" 1

  ; start now, as the normal user and without opening the board
  ${If} $NoStart == 0
    CreateShortcut "$INSTDIR\start.lnk" "$INSTDIR\SmashBoard.exe" "/startup"
    Exec '"$WINDIR\explorer.exe" "$INSTDIR\start.lnk"'
    Sleep 3000
  ${EndIf}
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
  !insertmacro removeProgram
  DeleteRegKey HKLM "${UNINST}"
  DeleteRegKey HKLM "${REG}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DetailPrint "Your orders and menu are kept in $APPDATA\SmashBoard"
SectionEnd
