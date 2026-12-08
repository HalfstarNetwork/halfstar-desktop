//! Halfstar : user agent fidèle au moteur, et connexion Google / Apple dans le navigateur du système. Copié dans
//! src-tauri/src/app/ de Pake par desktop/build.mjs, qui le branche aussi (commande, permission, user agent).

use tauri::{Manager, WebviewWindow};

/// User agent de la fenêtre. build.mjs écrit `{edge}` à la place de la version du moteur : elle est lue ici, au
/// lancement, dans WebView2. Une version écrite en dur vieillirait (WebView2 se met à jour tout seul, toutes les deux
/// semaines) et ne correspondrait plus à celle que le moteur annonce de son côté (Sec-CH-UA) : Cloudflare Turnstile
/// tient cet écart pour un robot et la vérification échoue toujours.
pub fn user_agent(configured: &str) -> String {
    if !configured.contains("{edge}") {
        return configured.to_string();
    }
    configured.replace("{edge}", &format!("{}.0.0.0", engine_major().unwrap_or(143)))
}

#[cfg(windows)]
fn engine_major() -> Option<u32> {
    use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
    use windows_core::{PCWSTR, PWSTR};
    let mut version = PWSTR::null();
    unsafe {
        GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut version).ok()?;
        if version.is_null() {
            return None;
        }
        let text = version.to_string().ok();
        windows_sys::Win32::System::Com::CoTaskMemFree(version.0 as *const core::ffi::c_void);
        // « 157.0.3510.42 » (parfois suivi du canal, « 158.0.3550.0 canary »)
        text?.split('.').next()?.trim().parse().ok()
    }
}

#[cfg(not(windows))]
fn engine_major() -> Option<u32> {
    None
}

/* ----------------------------- connexion Google / Apple ----------------------------- */

// Page affichée dans le navigateur une fois la connexion faite (sans jeu de caractères déclaré : entités HTML)
const DONE_PAGE: &str = "<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width\">\
<title>Halfstar</title><style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;\
min-height:90vh;margin:0;color:#16161d;background:#f5f5f7;text-align:center}b{font-size:20px}</style></head>\
<body><div><b>Halfstar</b><p>Connexion termin&eacute;e : vous pouvez fermer cet onglet et revenir &agrave; \
l&rsquo;application.<br>Signed in: you can close this tab and go back to the app.</p></div></body></html>";

/// Dernière attente en cours (port de la petite adresse locale), fermée si l'on recommence.
static PENDING: std::sync::Mutex<Option<u16>> = std::sync::Mutex::new(None);

/// Ouvre la connexion Google / Apple dans le navigateur du système : Google refuse sa page de connexion dans une
/// application qui embarque un moteur web, et la session ouverte dans le navigateur ne servirait pas à l'application.
/// `start` : /api/auth/oauth/<fournisseur>/start?…&app=<empreinte>&desk= (voir inject/desktop.js) ; on y ajoute le
/// port d'une adresse locale (127.0.0.1) où le site renvoie le navigateur à la fin, avec un code à usage unique.
/// L'application l'échange alors contre la session (window.__hsdOAuth, puis /api/auth/oauth/handoff), avec le
/// secret dont l'empreinte est partie au début : un code intercepté ne sert à rien sans lui.
#[tauri::command]
pub fn halfstar_oauth(window: WebviewWindow, start: String) -> Result<(), String> {
    let valid = start.starts_with("/api/auth/oauth/")
        && start.ends_with("&desk=")
        && start.bytes().all(|b| b.is_ascii_alphanumeric() || b"/?&=%._-".contains(&b));
    if !valid {
        return Err("adresse refusée".into());
    }
    let url = window.url().map_err(|e| e.to_string())?;
    let origin = url.origin().ascii_serialization();

    if let Some(old) = PENDING.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tauri_plugin_oauth::cancel(old);
    }
    let app = window.app_handle().clone();
    let config = tauri_plugin_oauth::OauthConfig { ports: None, response: Some(DONE_PAGE.into()), redirect_uri: None };
    let port = tauri_plugin_oauth::start_with_config(config, move |back: String| {
        let code = tauri::Url::parse(&back).ok().and_then(|u| {
            u.query_pairs().find(|(k, _)| k == "code").map(|(_, v)| v.into_owned())
        });
        let Some(code) = code else { return };
        if !code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return;
        }
        if let Some(window) = app.get_webview_window("pake") {
            let _ = window.eval(format!("window.__hsdOAuth&&window.__hsdOAuth({code:?})"));
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
    .map_err(|e| e.to_string())?;
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(port);

    tauri_plugin_opener::open_url(format!("{origin}{start}{port}"), None::<&str>).map_err(|e| e.to_string())
}
