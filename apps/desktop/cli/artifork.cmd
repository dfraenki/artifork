@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\..\..\Artifork.exe" --expose-internals "%~dp0..\..\..\app.asar\artifork\node_modules\@artifork\artifork-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
