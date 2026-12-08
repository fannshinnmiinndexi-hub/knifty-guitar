@echo off
rem Puts the built plugin and its samples where Cubase looks for VST3 plugins of this user (no admin rights needed).
rem   install.cmd [build folder]     default: ..\..\guitar-build\out
setlocal
set "BUILD=%~1"
if "%BUILD%"=="" set "BUILD=%~dp0..\..\guitar-build\out"
set "SRC=%BUILD%\VST3\Release\KniftyGuitar.vst3"
set "DST=%LOCALAPPDATA%\Programs\Common\VST3\KniftyGuitar.vst3"
if not exist "%SRC%\Contents\x86_64-win\KniftyGuitar.vst3" ( echo Build the plugin first: "%SRC%" is not there. & exit /b 1 )

robocopy "%SRC%" "%DST%" /E /XF bank.path /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 ( echo Could not copy the plugin. Is Cubase open? & exit /b 1 )
rem the installed plugin carries its own samples: the folder beside this one may move
if exist "%DST%\Contents\Resources\bank.path" del "%DST%\Contents\Resources\bank.path"
robocopy "%~dp0..\bank" "%DST%\Contents\Resources\bank" *.json *.flac /S /PURGE /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 ( echo Could not copy the samples. & exit /b 1 )
echo Installed: %DST%
exit /b 0
