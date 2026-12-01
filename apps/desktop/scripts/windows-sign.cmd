@echo off
setlocal DisableDelayedExpansion
set "signTool=%ARTIFORK_DESKTOP_WINDOWS_SIGNTOOL%"
set "certificateFile=%ARTIFORK_DESKTOP_WINDOWS_CER_FILE%"
set "tokenPin=%ARTIFORK_DESKTOP_WINDOWS_TOKEN_PIN%"
set "keyContainer=%ARTIFORK_DESKTOP_WINDOWS_KEY_CONTAINER%"
set "targetFile=%ARTIFORK_DESKTOP_WINDOWS_SIGN_TARGET%"
set "appendSignature="
if "%ARTIFORK_DESKTOP_WINDOWS_SIGN_APPEND%"=="1" set "appendSignature=/as"
set "ARTIFORK_DESKTOP_WINDOWS_SIGNTOOL="
set "ARTIFORK_DESKTOP_WINDOWS_CER_FILE="
set "ARTIFORK_DESKTOP_WINDOWS_TOKEN_PIN="
set "ARTIFORK_DESKTOP_WINDOWS_KEY_CONTAINER="
set "ARTIFORK_DESKTOP_WINDOWS_SIGN_TARGET="
set "ARTIFORK_DESKTOP_WINDOWS_SIGN_APPEND="
set "signTool=" & set "certificateFile=" & set "tokenPin=" & set "keyContainer=" & set "targetFile=" & set "appendSignature=" & "%signTool%" sign /v /fd sha256 /f "%certificateFile%" /kc "[{{%tokenPin%}}]=%keyContainer%" /csp "eToken Base Cryptographic Provider" %appendSignature% "%targetFile%"
exit /b %errorlevel%
