@echo off
rem Application de bureau Halfstar (Windows) : installe Pake la premiere fois, puis construit l'installateur.
rem Prerequis (Node.js, Rust, Visual Studio Build Tools) : voir LISEZMOI.md.
cd /d "%~dp0"
if not exist node_modules\pake-cli (
  call npm install || goto :err
)
call npm run build || goto :err
echo.
echo Termine : l'installateur Halfstar (.msi) est dans ce dossier.
pause
exit /b 0
:err
echo.
echo La construction a echoue : voir les messages ci-dessus et LISEZMOI.md.
pause
exit /b 1
