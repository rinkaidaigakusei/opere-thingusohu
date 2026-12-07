@echo off
chcp 65001 > nul
rem Server Exam Support 自動実行（ツールでチェックした課題：課題1〜5）
rem ・このファイルをダブルクリック → 質問に答える
rem ・ツールで書き出した ses-auto-config.json をこのファイルにドラッグ＆ドロップしてもOK
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
python -c "import paramiko" 2>nul
if errorlevel 1 (
  echo 初回だけ、SSH 用の部品 paramiko をインストールします...
  python -m pip install --user -r requirements.txt
)
if "%~1"=="" (
  python run.py
) else (
  python run.py "%~1"
)
echo.
pause
