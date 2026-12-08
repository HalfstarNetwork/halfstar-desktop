// Construit l'application de bureau Halfstar avec Pake (voir LISEZMOI.md). Lancé par « npm run build » ou build.bat.
// Options en plus, transmises à Pake telles quelles : npm run build -- --debug
// Autre adresse (site de test) : HALFSTAR_URL=https://… npm run build
// Autre architecture : HALFSTAR_TARGETS=arm64 npm run build (voir plus bas)
import { readFileSync, writeFileSync, existsSync, copyFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const site = process.env.HALFSTAR_URL || 'https://halfstar-app.com';
const os = process.platform;

// user agent du moteur de chaque système, suivi de « HalfstarDesktop/<version> » : c'est à cette mention que le site
// reconnaît l'application (cache hors connexion de public/sw.js, pas de publicité, pas de connexion Google / Apple,
// pas de redirection vers les sous-domaines de langue)
const UA = {
  // Windows : {edge} devient la version du moteur WebView2 installé, lue au lancement (native/halfstar_desktop.rs) : une version
  // écrite ici vieillirait, et Cloudflare Turnstile refuse un user agent qui ne correspond pas au moteur
  win32: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{edge} Safari/537.36 Edg/{edge}',
  darwin: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
}[os];
const ICON = { win32: 'icons/halfstar.ico', darwin: 'icons/halfstar.icns', linux: 'icons/halfstar.png' }[os];
if (!UA) throw new Error(`Système non pris en charge : ${os}`);

const args = [site,
  '--name', 'Halfstar',
  '--title', 'Halfstar',
  '--icon', ICON,
  '--identifier', 'fr.halfstar.desktop',
  '--app-version', pkg.version,
  '--width', '1280', '--height', '820',
  '--min-width', '420', '--min-height', '560',
  '--user-agent', `${UA} HalfstarDesktop/${pkg.version}`,
  '--inject', 'inject/desktop.js,inject/desktop.css',
  // pas de barre de titre Windows / Linux : celle de l'application est dessinée par inject/desktop.js
  '--hide-window-decorations',
  '--enable-find'
];
// architecture : HALFSTAR_TARGETS (workflow GitHub) ; Windows x64 | arm64 (x64 par défaut), Mac intel | apple | universal,
// Linux deb,appimage… (par défaut : celle de la machine)
const targets = process.env.HALFSTAR_TARGETS || (os === 'win32' ? 'x64' : '');
if (targets) args.push('--targets', targets);
// --keep-binary : Halfstar.exe est aussi gardé à côté de l'installateur (archive de l'updater, lancement sans installation)
if (os === 'win32') args.push('--installer-language', 'fr-FR', '--keep-binary');
args.push(...process.argv.slice(2));

// Pake lancé directement avec Node (sans passer par un terminal) : le user agent, plein d'espaces et de parenthèses,
// arrive intact quel que soit le système
const cliPkg = join(here, 'node_modules', 'pake-cli', 'package.json');
if (!existsSync(cliPkg)) throw new Error('Pake est introuvable : lancer « npm install » dans le dossier desktop.');
const cli = JSON.parse(readFileSync(cliPkg, 'utf8'));
const bin = join(dirname(cliPkg), typeof cli.bin === 'string' ? cli.bin : cli.bin.pake);

// Pake mémorise l'état de la fenêtre (taille, position, agrandie… et bordures) et le restaure à chaque ouverture : une
// fenêtre déjà ouverte avec la barre de titre de Windows (version 1.0.0) la retrouverait malgré --hide-window-decorations.
// Les bordures sont retirées de l'état restauré (src-tauri/src/lib.rs de Pake, copié à chaque construction).
const libRs = join(dirname(cliPkg), 'src-tauri', 'src', 'lib.rs');
const FLAGS = 'StateFlags::all() & !StateFlags::VISIBLE & !StateFlags::FULLSCREEN';
let lib = readFileSync(libRs, 'utf8');
if (!lib.includes(FLAGS + ' & !StateFlags::DECORATIONS')) {
  if (!lib.includes(FLAGS)) throw new Error(`Pake ${cli.version} : état de la fenêtre introuvable dans src-tauri/src/lib.rs, à adapter dans build.mjs.`);
  writeFileSync(libRs, lib.replace(FLAGS, FLAGS + ' & !StateFlags::DECORATIONS'));
}

// Windows : Pake ne donne l'identifiant d'application (AUMID) à la fenêtre que pour les applications « runtime ». Halfstar
// est un build en ligne de commande : sans cela, Windows nomme la source du lecteur de son d'après le moteur WebView2.
// On fait appeler la même fonction avec l'identifiant fr.halfstar.desktop, que le raccourci de l'installateur porte déjà.
const AUMID_OLD = 'if pake_config.runtime_app {\n        util::set_app_user_model_id';
const AUMID_NEW = 'if true {\n        util::set_app_user_model_id';
if (os === 'win32') {
  const libNow = readFileSync(libRs, 'utf8');
  if (libNow.includes(AUMID_OLD)) writeFileSync(libRs, libNow.replace(AUMID_OLD, AUMID_NEW));
  else if (!libNow.includes(AUMID_NEW)) throw new Error('Pake ' + cli.version + " : appel de set_app_user_model_id introuvable dans src-tauri/src/lib.rs, à adapter dans build.mjs.");
}

// Lecteur de Windows au nom de Halfstar et boutons précédent / lecture-pause / suivant sous la miniature de la barre des
// tâches (Windows), comme Spotify :
// native/halfstar_thumbbar.rs est copié dans Pake et branché (module, commande appelable par la page, permission, démarrage,
// API Windows utilisées). La page lui envoie l'état du lecteur depuis inject/desktop.js. Hors Windows, la commande ne fait rien.
const tauriDir = join(dirname(cliPkg), 'src-tauri');
// remplace `from` par `to` une seule fois : déjà fait (`done` présent, `to` par défaut), rien
function patchPake(rel, from, to, done = to) {
  const file = join(tauriDir, rel);
  const text = readFileSync(file, 'utf8');
  if (text.includes(done)) return;
  if (!text.includes(from)) throw new Error(`Pake ${cli.version} : « ${from.trim().split('\n')[0]} » introuvable dans src-tauri/${rel}, à adapter dans build.mjs.`);
  writeFileSync(file, text.replace(from, to));
}
// Pake 3.21, Windows ARM64 : Tauri nomme l'installateur Halfstar_<version>_arm64_fr-FR.msi, mais Pake le cherche sous
// …_aarch64_… (le nom de l'architecture sous Mac et Linux) et échoue après la construction
patchPake('../dist/cli.js',
  'const targetArch = this.getArchDisplayName(this.buildArch);\n        return `${name}_${this.options.appVersion}_${targetArch}_${language}`;',
  "const targetArch = this.buildArch === 'arm64' ? 'arm64' : this.getArchDisplayName(this.buildArch);\n        return `${name}_${this.options.appVersion}_${targetArch}_${language}`;");
// native/halfstar_desktop.rs : user agent fidèle à la version du moteur (Cloudflare Turnstile), et connexion Google /
// Apple dans le navigateur du système (commande halfstar_oauth)
const modRs = join(tauriDir, 'src', 'app', 'mod.rs');
for (const mod of ['halfstar_thumbbar', 'halfstar_desktop']) {
  copyFileSync(join(here, 'native', mod + '.rs'), join(tauriDir, 'src', 'app', mod + '.rs'));
  if (!readFileSync(modRs, 'utf8').includes(`pub mod ${mod};`)) appendFileSync(modRs, `\npub mod ${mod};\n`);
}
patchPake('src/lib.rs', '            reveal_download,\n        ])',
  '            reveal_download,\n            app::halfstar_thumbbar::halfstar_thumbbar,\n        ])', 'app::halfstar_thumbbar::halfstar_thumbbar,');
patchPake('src/lib.rs', '            app::halfstar_thumbbar::halfstar_thumbbar,\n',
  '            app::halfstar_thumbbar::halfstar_thumbbar,\n            app::halfstar_desktop::halfstar_oauth,\n');
patchPake('src/app/window.rs', '.user_agent(user_agent)', '.user_agent(&crate::app::halfstar_desktop::user_agent(user_agent))');
patchPake('src/lib.rs', 'let window = set_window(app.app_handle(), &pake_config, &tauri_config)?;\n',
  'let window = set_window(app.app_handle(), &pake_config, &tauri_config)?;\n            app::halfstar_thumbbar::init(&window);\n');
patchPake('build.rs', '            "reveal_download",\n', '            "reveal_download",\n            "halfstar_thumbbar",\n');
patchPake('capabilities/default.json', '    "allow-reveal-download",\n', '    "allow-reveal-download",\n    "allow-halfstar-thumbbar",\n');
patchPake('build.rs', '            "halfstar_thumbbar",\n', '            "halfstar_thumbbar",\n            "halfstar_oauth",\n');
patchPake('capabilities/default.json', '    "allow-halfstar-thumbbar",\n', '    "allow-halfstar-thumbbar",\n    "allow-halfstar-oauth",\n');
patchPake('Cargo.toml', '  "Win32_Globalization",\n', '  "Win32_Globalization",\n  "Win32_Graphics_Gdi",\n  "Win32_System_Com",\n');
patchPake('Cargo.toml', 'windows-core = "0.62.2"\n',
  'windows-core = "0.62.2"\nwindows = { version = "0.62.2", features = ["Foundation", "Media", "Storage_Streams", "Win32_Foundation", "Win32_System_WinRT"] }\n');
// le lecteur de Windows de WebView2 (« Microsoft Edge WebView2 ») est retiré : le module le recrée au nom de Halfstar
patchPake('src/app/window.rs', 'msPdfOOUI,msSmartScreenProtection --disable-blink-features',
  'msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling --disable-blink-features');

console.log(`Pake ${cli.version} : ${site} → Halfstar ${pkg.version} (${os})`);
const r = spawnSync(process.execPath, [bin, ...args], { stdio: 'inherit', cwd: here });
process.exit(r.status ?? 1);
