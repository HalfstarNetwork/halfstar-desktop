# Halfstar — application de bureau (Pake)

Dépôt : [HalfstarNetwork/halfstar-desktop](https://github.com/HalfstarNetwork/halfstar-desktop). Il ne contient que
l'application ; les fichiers du site cités ici (`client/`, `src/`, `public/`) sont dans le dépôt du site.

L'application est faite avec [Pake](https://github.com/tw93/Pake) (Tauri) : une fenêtre qui charge le site en ligne
(`https://halfstar-app.com`), comme l'application mobile. Il n'y a rien à réécrire, et chaque `deploy.bat` met aussi
l'application à jour. Il ne faut la reconstruire que pour changer son nom, son icône ou ses options (`build.mjs`).

## Une fenêtre d'application

- **Barre de titre maison** : la fenêtre n'a pas celle de Windows (`--hide-window-decorations` dans `build.mjs`).
  `inject/desktop.js` dessine la sienne : retour / avant (grisés quand l'historique ne mène nulle part), titre de la page,
  réduire / agrandir / fermer. On la tire pour déplacer la fenêtre, double clic pour l'agrandir ; masquée en plein
  écran (F11). La page se décale dessous par la variable `--sat`, celle de la barre d'état de l'application Android
  (`inject/desktop.css`). Pake restaure l'état de la fenêtre à chaque ouverture, bordures comprises : `build.mjs` retire
  les bordures de cet état (dans le `lib.rs` de Pake), sinon une fenêtre déjà ouverte en 1.0.0 garderait la barre de Windows.
- **Pas de pied de page** (la langue et le thème restent dans Paramètres).
- **Pas de sélection de texte** hors des champs de saisie, **pas de glisser-déposer** des liens et images (les éléments
  `draggable="true"` de la page, comme l'éditeur de graphiques, gardent le leur), **pas de défilement horizontal** de la
  fenêtre, pas de rebond en bout de page.
- **Clic droit** : menus de Pake sur les liens et images, menu normal dans les champs ; ailleurs, aucun menu.
  **Maj + clic droit** garde le menu du navigateur (« Inspecter » en version `npm run debug`).
- Un fichier lâché sur la fenêtre hors d'une zone de dépôt ne remplace pas l'application.
- **Lecteur de Windows au nom de Halfstar** (son en cours, touches multimédia) et **boutons du lecteur dans la barre
  des tâches**, comme Spotify : au survol de l'icône, précédent / lecture-pause / suivant sous la miniature, tant qu'un
  extrait est en cours. WebView2 tient d'ordinaire ce lecteur au nom de « Microsoft Edge WebView2 », sans moyen de le
  renommer : `build.mjs` le lui retire (`HardwareMediaKeyHandling` dans les options de WebView2) et le module natif
  `native/halfstar_thumbbar.rs`, que `build.mjs` copie dans Pake et branche, le recrée pour la fenêtre de l'application.
  `inject/desktop.js` lui envoie ce que le site déclare au lecteur du système (`client/ui/media-session.js` : titre,
  artiste sans « · Halfstar », pochette, progression) et appelle les actions du site quand un bouton est pressé.

Tout est dans `inject/` : le site web ne change pas, mais il faut **reconstruire** l'application pour l'appliquer.

## Hors connexion

L'application se reconnaît à la mention `HalfstarDesktop/<version>` ajoutée à son user agent (`build.mjs`). Sous Windows,
la version du moteur dans ce user agent (`{edge}` dans `build.mjs`) est lue au lancement dans WebView2
(`native/halfstar_desktop.rs`) : écrite en dur, elle ne correspondait plus à celle que le moteur annonce, et la
vérification Cloudflare (Turnstile) échouait toujours. Pour elle seule,
le service worker du site (`public/sw.js`) garde :

- l'interface : `app.js`, `app.css`, les langues, les polices, D3 et les logos (versions à jour relevées à chaque ouverture) ;
- la dernière page chargée, qui sert à ouvrir l'application sans connexion ;
- les dernières réponses de l'API en lecture (600 au plus) : les pages déjà consultées restent lisibles ;
- les pochettes et photos déjà affichées (800 au plus).

Hors connexion, un bandeau le signale (`inject/desktop.js` et `inject/desktop.css`, injectés par Pake). Les votes,
messages et réactions ne peuvent pas être envoyés avant le retour de la connexion. Le cache de l'API est vidé à chaque
connexion, inscription ou déconnexion (`/api/auth/…`), pour ne jamais montrer les données d'un autre compte.

Sur le site web, rien ne change : le service worker ne met toujours rien en cache, et le navigateur ne le réveille pas
pour charger les pages.

Autres adaptations du site pour l'application (comme pour l'application mobile) :

- pas de publicité (`client/ui/ads.js`) ;
- **Connexion Google / Apple dans le navigateur de l'ordinateur** : Google refuse sa page dans WebView2. Au clic,
  `inject/desktop.js` tire un secret et demande à `native/halfstar_desktop.rs` (commande `halfstar_oauth`) d'écouter une
  adresse locale (`127.0.0.1:<port>`) et d'ouvrir la connexion dans le navigateur ; à la fin, le site y renvoie un code à
  usage unique (`src/accounts/oauth.js`, comme pour l'application mobile), que l'application échange contre la session
  avec son secret. Les boutons ne s'affichent que dans une application qui sait recevoir la session (`client/ui/oauth.js`) ;
- jamais redirigée vers un sous-domaine de langue (`src/site/lang-hosts.js`) : la session et le cache sont propres à chaque domaine.

> Le site doit être déployé (`deploy.bat`) avec ces changements, puis l'application ouverte une première fois en ligne,
> pour que le hors connexion fonctionne.

## 1. Installer (une fois, Windows)

1. [Node.js](https://nodejs.org) 22.12 ou plus.
2. [Rust](https://rustup.rs) 1.85 ou plus (installé avec `rustup-init.exe`, options par défaut).
3. [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) avec la charge de travail
   **Développement Desktop en C++**.
4. WebView2 est déjà présent sur Windows 10 et 11.

## 2. Construire

Double-cliquer sur `build.bat` (il lance `npm install` la première fois, puis `npm run build`). La première
construction prend plusieurs minutes (compilation de Rust), les suivantes sont plus rapides. L'installateur
`Halfstar.msi` est créé dans ce dossier. `Halfstar.exe` y est aussi gardé (`--keep-binary`) : il se lance sans
installation, pour tester (Pake ne sait pas construire l'exécutable seul sous Windows).

En ligne de commande, dans le dossier `desktop` :

```
npm install
npm run build
```

- `npm run debug` : même application, avec les outils de développement (clic droit › Inspecter) ; pratique pour vérifier
  le service worker (onglet *Application*).
- `HALFSTAR_URL=https://… npm run build` (PowerShell : `$env:HALFSTAR_URL="https://…"; npm run build`) : application
  branchée sur un autre site, par exemple celui de test.
- Nouvelle version : changer `"version"` dans `package.json` (elle est reprise dans le user agent et l'installateur).

## Mise à jour automatique (Windows) : halfstar-desktop.exe

L'utilisateur lance **`halfstar-desktop.exe`** (`update_tool/`), qui tient l'application, **`halfstar.exe`**, à jour à côté
de lui, puis la lance. À chaque lancement, il prend la version publiée à l'étiquette la plus haute sur
[HalfstarNetwork/halfstar-desktop](https://github.com/HalfstarNetwork/halfstar-desktop/releases) (comparée numéro par
numéro : 0.1 < 0.2 < 0.10 < 1.0) ; si elle est plus haute que celle installée (`.halfstar-version`, fichier caché), il
télécharge `halfstar-desktop-windows-x64.zip`, vérifie son
empreinte SHA-256 (donnée par GitHub) et remplace `halfstar.exe` (une petite fenêtre de progression s'affiche pendant ce
temps). Hors connexion, la version installée est lancée sans attendre (5 secondes au plus). Premier lancement : seul
`halfstar-desktop.exe` est nécessaire, il télécharge le reste. Pas de droits administrateur : si son dossier n'est pas
modifiable (*Program Files*), Halfstar est installé dans `%LOCALAPPDATA%\Programs\Halfstar`, où l'updater se copie aussi
(le raccourci du menu Démarrer mène à cette copie).

Il crée aussi le raccourci **Halfstar** du menu Démarrer, qui le lance, avec l'identifiant de la fenêtre
(`fr.halfstar.desktop`) : Windows y prend le nom et l'icône de Halfstar (barre des tâches, épingler, lecteur de son).

Installateur : `update_tool/innosetup/compiler.iss` (Inno Setup 6) donne `halfstar-setup.exe`, aux couleurs de Halfstar
(`innosetup/assets/`). Il installe l'updater pour l'utilisateur seul, sans droits administrateur, dans
`%LOCALAPPDATA%\Programs\Halfstar` (le même dossier que ci-dessus), avec le raccourci du menu Démarrer ; l'updater
télécharge l'application au premier lancement. La désinstallation retire aussi ce qu'il a téléchargé.

Construire l'updater : `update_tool/build.bat` (CMake et Visual Studio Build Tools), qui donne
`update_tool/build/Release/halfstar-desktop.exe`, autonome (rien à installer chez l'utilisateur).

**Publier une version** : `release.bat` (voir [README.md](README.md)). Il demande le numéro, l'inscrit dans `package.json`
(`set-version.mjs`), crée l'étiquette `v<version>` et l'envoie ; le workflow `.github/workflows/release.yml` construit sur
GitHub Windows x64 et ARM64 (application, archive pour l'updater, updater, `.msi`), macOS universel (`.dmg`) et Linux x64 et
ARM64 (`.deb`, `.AppImage`), puis publie le tout. L'updater ARM64 télécharge `halfstar-desktop-windows-arm64.zip`.

## 3. Mac et Linux

Même commande (`npm run build`) sur la machine visée : Pake ne construit que pour le système sur lequel il tourne.
Mac : Xcode Command Line Tools (`xcode-select --install`) et Rust ; un fichier `.dmg` est créé. Linux : voir les
prérequis de Tauri ; un `.deb` est créé.

> Sur Mac, la fenêtre utilise WebKit (Safari) : le hors connexion repose sur les service workers, à vérifier sur une
> première version avant de la distribuer.

## Limites

- Notifications push : probablement indisponibles dans l'application de bureau (le moteur intégré n'a pas de service de push comme un navigateur) ; à vérifier.
- Premier lancement : il faut être en ligne une fois, sinon une page « Pas de connexion » s'affiche.
- Icônes : `icons/` (Windows `.ico`, Mac `.icns`, Linux `.png`), faites à partir de `mobile/assets/icon-only.png`.
