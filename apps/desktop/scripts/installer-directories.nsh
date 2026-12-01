!include "LogicLib.nsh"

Var artiforkFinalDirectory
Var artiforkNewDirectory
Var artiforkOldDirectory
Var artiforkOldMoved
Var artiforkNewMoved
Var artiforkDirectoryError
Var artiforkDirectorySource
Var artiforkDirectoryDestination
Var artiforkRestoreError
Var artiforkDirectoryLogDirectory
Var artiforkRecoveryStopped

; MoveFileEx preserves the destination and exposes the Windows error before rollback changes it.
; Open files inside a directory can make its rename return access denied (5).
!macro artiforkDirectoryOperation SOURCE DESTINATION RESULT PHASE
  Push $0
  Push $1
  Push $2
  StrCpy $0 0
  ${Do}
    ${If} "${DESTINATION}" == ""
      System::Call 'kernel32::RemoveDirectoryW(w "${SOURCE}") i.r1 ?e'
    ${Else}
      System::Call 'kernel32::MoveFileExW(w "${SOURCE}", w "${DESTINATION}", i 0) i.r1 ?e'
    ${EndIf}
    Pop ${RESULT}
    ${If} "${DESTINATION}" == ""
      ${If} ${RESULT} == 2
      ${OrIf} ${RESULT} == 3
        StrCpy $1 1
      ${EndIf}
    ${EndIf}
    ${If} $1 != 0
      StrCpy ${RESULT} 0
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $2 "$PLUGINSDIR\directory-operations.log" a
    ${IfNot} ${Errors}
      FileSeek $2 0 END
      FileWrite $2 "${PHASE}: Windows error: ${RESULT}$\r$\n"
      FileClose $2
    ${EndIf}
    ${If} ${RESULT} != 5
    ${AndIf} ${RESULT} != 32
    ${AndIf} ${RESULT} != 33
      ${ExitDo}
    ${EndIf}
    IntOp $0 $0 + 1
    ${If} $0 >= 10
      ${ExitDo}
    ${EndIf}
    IntOp $1 $0 * 250
    Sleep $1
  ${Loop}
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro artiforkReportDirectoryFailure
  ${If} $artiforkRestoreError != 0
    StrCpy $artiforkRecoveryStopped "1"
  ${EndIf}
  !ifmacrodef customInstallerDirectoryFailed
    !insertmacro customInstallerDirectoryFailed
  !else
    DetailPrint "Directory operation failed ($artiforkDirectoryError): $artiforkDirectorySource -> $artiforkDirectoryDestination; restore error: $artiforkRestoreError"
  !endif
!macroend

!macro artiforkExtractPayload FILE
  !ifmacrodef customInstallerExtract
    !insertmacro customInstallerExtract "${FILE}"
  !else
    nsExec::ExecToStack '"$PLUGINSDIR\artifork-7za.exe" x -y -bd -bb0 "-o$INSTDIR" "${FILE}"'
    Pop $R0
    Pop $R1
  !endif
  ${If} $R0 != 0
    DetailPrint $R1
    Call artiforkRollbackDirectories
    !ifmacrodef customInstallerExtractFailed
      !insertmacro customInstallerExtractFailed "${FILE}"
    !else
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK
    !endif
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro artiforkStageApplication
  !ifdef ARTIFORK_INSTALLER_LOG_DIR
    ; electron-builder defines the cache name after including our function bodies, before this section expands.
    StrCpy $artiforkDirectoryLogDirectory "${ARTIFORK_INSTALLER_LOG_DIR}"
  !endif
  StrCpy $artiforkFinalDirectory $INSTDIR
  System::Call 'ole32::CoCreateGuid(g .r0) i .r1'
  ${If} $1 != 0
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $artiforkNewDirectory "$INSTDIR.new-$0"
  StrCpy $artiforkOldDirectory "$INSTDIR.old-$0"
  StrCpy $artiforkOldMoved ""
  StrCpy $artiforkNewMoved ""
  StrCpy $artiforkDirectoryError 0
  StrCpy $artiforkRestoreError 0
  StrCpy $artiforkRecoveryStopped ""
  ClearErrors
  CreateDirectory $artiforkNewDirectory
  ${If} ${Errors}
    SetErrorLevel 2
    Quit
  ${EndIf}
  File /oname=$PLUGINSDIR\artifork-7za.exe "${ARTIFORK_SEVENZIP_PATH}"
  StrCpy $INSTDIR $artiforkNewDirectory
  SetOutPath $INSTDIR
  !insertmacro installApplicationFiles
  !ifdef ARTIFORK_SEVENZIP_LICENSE_DIR
    File /oname=7zip-installer-LICENSE.txt "${ARTIFORK_SEVENZIP_LICENSE_DIR}\LICENSE.txt"
    File /oname=7zip-installer-COPYING.txt "${ARTIFORK_SEVENZIP_LICENSE_DIR}\COPYING"
  !endif
  !ifdef UNINSTALLER_ICON
    File /oname=uninstallerIcon.ico "${UNINSTALLER_ICON}"
  !endif
  StrCpy $INSTDIR $artiforkFinalDirectory
  SetOutPath $PLUGINSDIR
!macroend

Function .onGUIEnd
  Call artiforkCleanupDirectories
FunctionEnd

Function artiforkCleanupDirectories
  ${If} $artiforkRecoveryStopped == "1"
    Return
  ${EndIf}
  ${If} $artiforkFinalDirectory != ""
    Call artiforkRollbackDirectories
  ${EndIf}
FunctionEnd

; Only directories created or renamed by this installer are removed during rollback.
Function artiforkRollbackDirectories
  SetOutPath $PLUGINSDIR
  ${If} $artiforkNewMoved == "1"
    RMDir /r "\\?\$artiforkFinalDirectory"
    StrCpy $artiforkNewMoved ""
  ${EndIf}
  ${If} $artiforkOldMoved == "1"
    !insertmacro artiforkDirectoryOperation "$artiforkOldDirectory" "$artiforkFinalDirectory" $artiforkRestoreError "restore"
    ${If} $artiforkRestoreError != 0
      ; Leave the complete backup in place if another process prevents restoration.
      DetailPrint $artiforkOldDirectory
      RMDir /r "\\?\$artiforkNewDirectory"
      Return
    ${EndIf}
    StrCpy $artiforkOldMoved ""
  ${EndIf}
  ${If} $artiforkNewDirectory != ""
    RMDir /r "\\?\$artiforkNewDirectory"
  ${EndIf}
  StrCpy $INSTDIR $artiforkFinalDirectory
FunctionEnd

Function artiforkPromoteDirectories
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 2
  !endif
  ; SetOutPath opens a directory handle; release it before either rename.
  SetOutPath $PLUGINSDIR
  ClearErrors
  ${If} ${FileExists} "$artiforkFinalDirectory\*.*"
    StrCpy $artiforkDirectorySource $artiforkFinalDirectory
    StrCpy $artiforkDirectoryDestination $artiforkOldDirectory
    !insertmacro artiforkDirectoryOperation "$artiforkDirectorySource" "$artiforkDirectoryDestination" $artiforkDirectoryError "backup"
    ${If} $artiforkDirectoryError != 0
      Call artiforkRollbackDirectories
      !insertmacro artiforkReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
    StrCpy $artiforkOldMoved "1"
  ${Else}
    ; NSIS can create the destination before the install section starts.
    StrCpy $artiforkDirectorySource $artiforkFinalDirectory
    StrCpy $artiforkDirectoryDestination ""
    !insertmacro artiforkDirectoryOperation "$artiforkDirectorySource" "" $artiforkDirectoryError "remove-empty"
    ${If} $artiforkDirectoryError != 0
      Call artiforkRollbackDirectories
      !insertmacro artiforkReportDirectoryFailure
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ClearErrors
  StrCpy $artiforkDirectorySource $artiforkNewDirectory
  StrCpy $artiforkDirectoryDestination $artiforkFinalDirectory
  !insertmacro artiforkDirectoryOperation "$artiforkDirectorySource" "$artiforkDirectoryDestination" $artiforkDirectoryError "promote"
  ${If} $artiforkDirectoryError != 0
    Call artiforkRollbackDirectories
    !insertmacro artiforkReportDirectoryFailure
    SetErrors
    Return
  ${EndIf}
  StrCpy $artiforkNewMoved "1"
  SetOutPath $artiforkFinalDirectory
  !ifmacrodef InstallerPublishStage
    !insertmacro InstallerPublishStage 3
  !endif
  ClearErrors
FunctionEnd

!macro artiforkFinishDirectories
  StrCpy $artiforkNewMoved ""
  ${If} $artiforkOldMoved == "1"
    RMDir /r "\\?\$artiforkOldDirectory"
    StrCpy $artiforkOldMoved ""
  ${EndIf}
!macroend
