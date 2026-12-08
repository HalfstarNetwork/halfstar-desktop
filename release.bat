@echo off
rem Nouvelle version de l'application de bureau : demande son numero, l'inscrit dans package.json, cree l'etiquette
rem v<numero> et l'envoie sur GitHub. Le workflow .github/workflows/release.yml construit alors l'application pour
rem tous les systemes et publie la version (onglet Actions du depot pour suivre, une vingtaine de minutes).
setlocal
cd /d "%~dp0"

rem rien d'oublie : la version publiee est ce qui est commite
for /f %%s in ('git status --porcelain') do (
  echo Des modifications ne sont pas commitees : les commiter avant de publier.
  git status --short
  goto :err
)

for /f "usebackq delims=" %%v in (`node -p "require('./package.json').version"`) do set CURRENT=%%v
echo Version actuelle : %CURRENT%
set /p INPUT=Nouvelle version (ex. 1.2.0) : 
if "%INPUT%"=="" goto :err
set VERSION=
for /f "usebackq delims=" %%v in (`node set-version.mjs "%INPUT%"`) do set VERSION=%%v
if "%VERSION%"=="" goto :err
git rev-parse -q --verify "refs/tags/v%VERSION%" >nul && (
  echo L'etiquette v%VERSION% existe deja.
  git checkout -- package.json package-lock.json
  goto :err
)

git add package.json package-lock.json || goto :err
git commit -m "version %VERSION%" || goto :err
git tag "v%VERSION%" || goto :err
git push origin HEAD || goto :err
git push origin "v%VERSION%" || goto :err
echo.
echo Version %VERSION% envoyee : construction et publication en cours sur
echo https://github.com/HalfstarNetwork/halfstar-desktop/actions
pause
exit /b 0

:err
echo.
echo Rien n'a ete publie.
pause
exit /b 1
