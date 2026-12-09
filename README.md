# Halfstar — application de bureau

Application de bureau de [Halfstar](https://halfstar-app.com) pour Windows, macos et Linux. Une fenêtre (Pake / Tauri) qui charge
le site, avec ce qu'un navigateur ne donne pas : barre de titre, lecture hors connexion, lecteur de Windows au nom de Halfstar,
boutons du lecteur dans la barre des tâches, connexion Google dans le navigateur, mise à jour automatique.

Ce dépôt ne contient que l'application : le site est chargé en ligne, son code n'est pas nécessaire pour la construire.

## Télécharger

Dernière version : [Releases](https://github.com/HalfstarNetwork/halfstar-desktop/releases/latest).

- **Windows** : `halfstar-desktop.exe` (`halfstar-desktop-arm64.exe` sur un PC ARM). Le placer dans un dossier à soi et le
  lancer : il télécharge Halfstar à côté de lui, le tient à jour à chaque lancement, et ajoute Halfstar au menu Démarrer.
  Installateur classique : `Halfstar-windows-x64.msi`.
- **macOS** (Intel et Apple Silicon) : `Halfstar-macos-universal.dmg`. L'application n'est pas signée : au premier
  lancement, clic droit › Ouvrir.
- **Linux** : `.deb` ou `.AppImage`, selon l'architecture (x64 ou ARM64).

## Publier une version

Double-cliquer sur **`release.bat`** et entrer le numéro de la version (`1.2.0`, ou `1.2`). Il l'inscrit dans
`package.json`, crée l'étiquette `v1.2.0` et l'envoie ; le workflow [Release](.github/workflows/release.yml) construit alors
l'application pour chaque système et chaque architecture, et publie la version (une vingtaine de minutes, à suivre dans
l'onglet Actions). L'updater Windows installe la version à l'étiquette la plus haute.

Tout doit être commité avant. Construction seule, pour vérifier : onglet Actions › Release › Run workflow.

## Construire sur sa machine

Voir [LISEZMOI.md](LISEZMOI.md) : prérequis, `npm run build`, et le détail de chaque adaptation.
