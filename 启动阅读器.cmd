@echo off
chcp 65001 >nul
if exist "%~dp0release\win-unpacked\论文AI阅读器.exe" (
  start "" "%~dp0release\win-unpacked\论文AI阅读器.exe"
) else (
  echo 请先在项目目录运行 npm run package 生成应用。
  pause
)
