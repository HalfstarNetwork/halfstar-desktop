@echo off
rem Lanceur et mise a jour de l'application de bureau : construit build\Release\halfstar-desktop.exe
rem Prerequis : CMake et Visual Studio Build Tools (Developpement Desktop en C++), comme l'application.
cd /d "%~dp0"
cmake --fresh -B build -S . || goto :err
cmake --build build --config Release || goto :err
echo.
echo Termine : build\Release\halfstar-desktop.exe
pause
exit /b 0
:err
echo.
echo La construction a echoue : voir les messages ci-dessus.
pause
exit /b 1
