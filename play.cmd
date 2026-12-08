@echo off
rem Starts the guitar toy and opens it in the browser. Close this window to stop it.
start "" http://127.0.0.1:8830/
node "%~dp0tools\serve.mjs" 8830
