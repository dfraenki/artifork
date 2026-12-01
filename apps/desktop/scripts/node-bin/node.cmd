@echo off
set ELECTRON_RUN_AS_NODE=1
"%ARTIFORK_DESKTOP_NODE_EXECUTABLE%" --expose-internals %*
