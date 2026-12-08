//! Halfstar : lecteur de Windows au nom de Halfstar, et boutons précédent / lecture-pause / suivant sous la miniature de
//! la fenêtre dans la barre des tâches, comme Spotify. Copié dans src-tauri/src/app/ de Pake par desktop/build.mjs, qui
//! le branche aussi (commande, permission, démarrage, options de WebView2).
//!
//! Le lecteur de Windows (son en cours, touches multimédia) : WebView2 le tient d'ordinaire, au nom de « Microsoft Edge
//! WebView2 », ce que rien ne permet de changer. build.mjs le lui retire (--disable-features=HardwareMediaKeyHandling) et
//! ce module le recrée pour la fenêtre de l'application : Windows le nomme alors d'après elle, Halfstar, avec son icône.
//!
//! La page (inject/desktop.js) envoie l'état du lecteur du site (navigator.mediaSession) par la commande
//! `halfstar_thumbbar` ; un bouton pressé (miniature, lecteur de Windows, touche multimédia) appelle
//! `window.__hsdThumb(action, valeur)` dans la page. Hors Windows, rien.

use tauri::WebviewWindow;

/// État du lecteur envoyé par la page. `tips` : bulles d'aide des trois boutons de la miniature, dans la langue de la
/// page. `duration` / `position` en secondes (absentes : pas de barre de progression).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn halfstar_thumbbar(
    window: WebviewWindow,
    active: bool,
    playing: bool,
    prev: bool,
    next: bool,
    tips: Vec<String>,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    cover: Option<String>,
    duration: Option<f64>,
    position: Option<f64>,
) {
    #[cfg(windows)]
    win::update(
        &window,
        win::State { active, playing, prev, next, tips, title, artist, album, cover, duration, position },
    );
    #[cfg(not(windows))]
    let _ = (window, active, playing, prev, next, tips, title, artist, album, cover, duration, position);
}

/// À appeler une fois, avec la fenêtre principale, avant qu'elle ne s'affiche.
pub fn init(window: &WebviewWindow) {
    #[cfg(windows)]
    win::init(window);
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::{AppHandle, Manager, WebviewWindow};
    use windows_sys::core::GUID;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateBitmap, CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconIndirect, GetSystemMetrics, RegisterWindowMessageW, HICON, ICONINFO, SM_CXSMICON, WM_COMMAND,
    };

    pub struct State {
        pub active: bool,
        pub playing: bool,
        pub prev: bool,
        pub next: bool,
        pub tips: Vec<String>,
        pub title: Option<String>,
        pub artist: Option<String>,
        pub album: Option<String>,
        pub cover: Option<String>,
        pub duration: Option<f64>,
        pub position: Option<f64>,
    }

    // ITaskbarList3 (shobjidl_core.h), appelé par sa table de méthodes : windows-sys n'a pas les interfaces COM
    const CLSID_TASKBAR_LIST: GUID = GUID::from_u128(0x56fdf344_fd6d_11d0_958a_006097c9a090);
    const IID_ITASKBAR_LIST3: GUID = GUID::from_u128(0xea1afb91_9e28_4b86_90e9_9e9f8a5eefaf);

    #[repr(C)]
    struct TaskbarVtbl {
        _unknown: [usize; 3],
        hr_init: unsafe extern "system" fn(*mut c_void) -> i32,
        _list: [usize; 4],  // AddTab, DeleteTab, ActivateTab, SetActiveAlt
        _list2: [usize; 1], // MarkFullscreenWindow
        _list3: [usize; 6], // SetProgressValue, SetProgressState, RegisterTab, UnregisterTab, SetTabOrder, SetTabActive
        thumb_bar_add_buttons: unsafe extern "system" fn(*mut c_void, HWND, u32, *const ThumbButton) -> i32,
        thumb_bar_update_buttons: unsafe extern "system" fn(*mut c_void, HWND, u32, *const ThumbButton) -> i32,
    }

    #[repr(C)]
    struct ThumbButton {
        mask: u32,
        id: u32,
        bitmap: u32,
        icon: HICON,
        tip: [u16; 260],
        flags: u32,
    }
    const THB_ICON: u32 = 0x2;
    const THB_TOOLTIP: u32 = 0x4;
    const THB_FLAGS: u32 = 0x8;
    const THBF_DISABLED: u32 = 0x1;
    const THBF_HIDDEN: u32 = 0x8;
    const THBN_CLICKED: usize = 0x1800;
    const SUBCLASS_ID: usize = 0x4853_5442; // « HSTB »
    const PREV: u32 = 1;
    const PLAY_PAUSE: u32 = 2;
    const NEXT: u32 = 3;

    /// Fenêtre, ITaskbarList3 et icônes (précédent, lecture, pause, suivant), gardés en entiers : les pointeurs bruts
    /// ne passent pas dans un `static`. Tout est utilisé sur le fil principal.
    struct Bar {
        hwnd: usize,
        taskbar: usize,
        icons: [usize; 4],
        state: Option<State>,
    }
    static BAR: Mutex<Option<Bar>> = Mutex::new(None);
    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// Les boutons ne s'ajoutent qu'une fois par bouton de la barre des tâches : ensuite on les met à jour.
    static ADDED: AtomicBool = AtomicBool::new(false);
    /// Message « TaskbarButtonCreated » : le bouton de la fenêtre vient d'être (re)créé (fenêtre affichée, explorateur
    /// relancé), il faut (ré)ajouter les boutons.
    static TASKBAR_CREATED: AtomicU32 = AtomicU32::new(0);

    pub fn init(window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        let hwnd = hwnd.0 as HWND;
        let _ = APP.set(window.app_handle().clone());
        unsafe {
            // le fil principal est déjà en COM (WebView2) : le résultat ne compte pas
            let _ = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
            let mut taskbar: *mut c_void = null_mut();
            if CoCreateInstance(
                &CLSID_TASKBAR_LIST,
                null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_ITASKBAR_LIST3,
                &mut taskbar,
            ) < 0
                || taskbar.is_null()
            {
                eprintln!("[Halfstar] ITaskbarList3 indisponible : pas de boutons dans la miniature");
                return;
            }
            (vtbl(taskbar).hr_init)(taskbar);
            let name: Vec<u16> = "TaskbarButtonCreated\0".encode_utf16().collect();
            TASKBAR_CREATED.store(RegisterWindowMessageW(name.as_ptr()), Ordering::Relaxed);
            let size = GetSystemMetrics(SM_CXSMICON).clamp(16, 64) as usize;
            let icons = [Glyph::Prev, Glyph::Play, Glyph::Pause, Glyph::Next].map(|g| icon(size, g) as usize);
            *BAR.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(Bar { hwnd: hwnd as usize, taskbar: taskbar as usize, icons, state: None });
            SetWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID, 0);
        }
        smtc::init(hwnd as usize);
    }

    pub fn update(window: &WebviewWindow, state: State) {
        let _ = window.run_on_main_thread(move || {
            let mut bar = BAR.lock().unwrap_or_else(|e| e.into_inner());
            smtc::update(&state);
            if let Some(bar) = bar.as_mut() {
                bar.state = Some(state);
                unsafe { apply(bar) };
            }
        });
    }

    unsafe fn vtbl(taskbar: *mut c_void) -> &'static TaskbarVtbl {
        &**(taskbar as *const *const TaskbarVtbl)
    }

    unsafe fn apply(bar: &Bar) {
        let Some(state) = &bar.state else { return };
        // rien n'a encore été joué : pas de barre du tout
        if !ADDED.load(Ordering::Relaxed) && !state.active {
            return;
        }
        let hidden = if state.active { 0 } else { THBF_HIDDEN };
        let tip = |i: usize| state.tips.get(i).map(String::as_str).unwrap_or("");
        let buttons = [
            button(PREV, bar.icons[0], tip(0), hidden | if state.prev { 0 } else { THBF_DISABLED }),
            button(PLAY_PAUSE, bar.icons[if state.playing { 2 } else { 1 }], tip(1), hidden),
            button(NEXT, bar.icons[3], tip(2), hidden | if state.next { 0 } else { THBF_DISABLED }),
        ];
        let taskbar = bar.taskbar as *mut c_void;
        let hwnd = bar.hwnd as HWND;
        let vt = vtbl(taskbar);
        if ADDED.load(Ordering::Relaxed) {
            (vt.thumb_bar_update_buttons)(taskbar, hwnd, 3, buttons.as_ptr());
        } else if (vt.thumb_bar_add_buttons)(taskbar, hwnd, 3, buttons.as_ptr()) >= 0 {
            // échoue tant que la fenêtre n'a pas de bouton dans la barre : réessayé à la prochaine mise à jour
            ADDED.store(true, Ordering::Relaxed);
        }
    }

    fn button(id: u32, icon: usize, tip: &str, flags: u32) -> ThumbButton {
        let mut b = ThumbButton {
            mask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            id,
            bitmap: 0,
            icon: icon as HICON,
            tip: [0; 260],
            flags,
        };
        for (slot, c) in b.tip.iter_mut().take(259).zip(tip.encode_utf16()) {
            *slot = c;
        }
        b
    }

    unsafe extern "system" fn subclass(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        let created = TASKBAR_CREATED.load(Ordering::Relaxed);
        if created != 0 && msg == created {
            ADDED.store(false, Ordering::Relaxed);
            // try_lock : ce message peut arriver pendant un appel à la barre des tâches, verrou déjà pris
            if let Ok(bar) = BAR.try_lock() {
                if let Some(bar) = bar.as_ref() {
                    apply(bar);
                }
            }
        } else if msg == WM_COMMAND && (wparam >> 16) & 0xffff == THBN_CLICKED {
            let action = match (wparam & 0xffff) as u32 {
                PREV => "prev",
                PLAY_PAUSE => "playpause",
                NEXT => "next",
                _ => "",
            };
            if !action.is_empty() {
                send(action, 0.0);
                return 0;
            }
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    /// Transmet un bouton pressé à la page : window.__hsdThumb(action, valeur). Depuis n'importe quel fil.
    fn send(action: &str, value: f64) {
        if let Some(window) = APP.get().and_then(|app| app.get_webview_window("pake")) {
            let _ = window.eval(format!("window.__hsdThumb&&window.__hsdThumb({action:?},{value})"));
        }
    }

    /* ------------------------------- lecteur de Windows ------------------------------- */

    mod smtc {
        use super::{send, State};
        use std::cell::RefCell;
        use windows::core::HSTRING;
        use windows::Foundation::{TimeSpan, TypedEventHandler, Uri};
        use windows::Media::{
            MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
            SystemMediaTransportControls, SystemMediaTransportControlsButton,
            SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
        };
        use windows::Storage::Streams::RandomAccessStreamReference;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

        /// Lecteur de la fenêtre, et dernière pochette envoyée (Windows la télécharge à chaque changement).
        /// Fil principal seulement.
        struct Smtc {
            controls: SystemMediaTransportControls,
            cover: Option<String>,
        }
        thread_local! {
            static SMTC: RefCell<Option<Smtc>> = const { RefCell::new(None) };
        }

        pub fn init(hwnd: usize) {
            match create(hwnd) {
                Ok(controls) => SMTC.with(|s| *s.borrow_mut() = Some(Smtc { controls, cover: None })),
                Err(error) => eprintln!("[Halfstar] lecteur de Windows indisponible : {error}"),
            }
        }

        fn create(hwnd: usize) -> windows::core::Result<SystemMediaTransportControls> {
            let interop = windows::core::factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
            let controls: SystemMediaTransportControls =
                unsafe { interop.GetForWindow(HWND(hwnd as *mut core::ffi::c_void))? };
            controls.SetIsEnabled(false)?;
            controls.ButtonPressed(&TypedEventHandler::<
                SystemMediaTransportControls,
                SystemMediaTransportControlsButtonPressedEventArgs,
            >::new(|_, args| {
                if let Some(args) = args.as_ref() {
                    let action = match args.Button()? {
                        SystemMediaTransportControlsButton::Play => "play",
                        SystemMediaTransportControlsButton::Pause | SystemMediaTransportControlsButton::Stop => "pause",
                        SystemMediaTransportControlsButton::Next => "next",
                        SystemMediaTransportControlsButton::Previous => "prev",
                        _ => return Ok(()),
                    };
                    send(action, 0.0);
                }
                Ok(())
            }))?;
            controls.PlaybackPositionChangeRequested(&TypedEventHandler::<
                SystemMediaTransportControls,
                PlaybackPositionChangeRequestedEventArgs,
            >::new(|_, args| {
                if let Some(args) = args.as_ref() {
                    send("seek", args.RequestedPlaybackPosition()?.Duration as f64 / 1e7);
                }
                Ok(())
            }))?;
            Ok(controls)
        }

        pub fn update(state: &State) {
            SMTC.with(|s| {
                if let Some(smtc) = s.borrow_mut().as_mut() {
                    if let Err(error) = apply(smtc, state) {
                        eprintln!("[Halfstar] lecteur de Windows : {error}");
                    }
                }
            });
        }

        fn span(seconds: f64) -> TimeSpan {
            TimeSpan { Duration: (seconds.max(0.0) * 1e7) as i64 }
        }

        fn apply(smtc: &mut Smtc, state: &State) -> windows::core::Result<()> {
            let controls = &smtc.controls;
            if !state.active {
                smtc.cover = None;
                controls.DisplayUpdater()?.ClearAll()?;
                controls.SetPlaybackStatus(MediaPlaybackStatus::Closed)?;
                return controls.SetIsEnabled(false);
            }
            controls.SetIsEnabled(true)?;
            controls.SetIsPlayEnabled(true)?;
            controls.SetIsPauseEnabled(true)?;
            controls.SetIsPreviousEnabled(state.prev)?;
            controls.SetIsNextEnabled(state.next)?;
            controls.SetPlaybackStatus(if state.playing { MediaPlaybackStatus::Playing } else { MediaPlaybackStatus::Paused })?;

            let display = controls.DisplayUpdater()?;
            display.SetType(MediaPlaybackType::Music)?;
            let music = display.MusicProperties()?;
            let text = |v: &Option<String>| HSTRING::from(v.as_deref().unwrap_or(""));
            music.SetTitle(&text(&state.title))?;
            music.SetArtist(&text(&state.artist))?;
            music.SetAlbumTitle(&text(&state.album))?;
            if smtc.cover != state.cover {
                smtc.cover = state.cover.clone();
                match state.cover.as_deref().filter(|c| c.starts_with("http")) {
                    Some(cover) => display.SetThumbnail(&RandomAccessStreamReference::CreateFromUri(&Uri::CreateUri(&HSTRING::from(cover))?)?)?,
                    None => display.SetThumbnail(None::<&RandomAccessStreamReference>)?,
                }
            }
            display.Update()?;

            // barre de progression : sans durée connue (écoute synchronisée), une durée nulle la masque
            let timeline = SystemMediaTransportControlsTimelineProperties::new()?;
            let duration = state.duration.filter(|d| d.is_finite() && *d > 0.0).unwrap_or(0.0);
            timeline.SetStartTime(span(0.0))?;
            timeline.SetEndTime(span(duration))?;
            timeline.SetMinSeekTime(span(0.0))?;
            timeline.SetMaxSeekTime(span(duration))?;
            timeline.SetPosition(span(state.position.unwrap_or(0.0).min(duration)))?;
            controls.UpdateTimelineProperties(&timeline)?;
            Ok(())
        }
    }

    /* ------------------------------- icônes, dessinées ici ------------------------------- */

    #[derive(Clone, Copy)]
    enum Glyph {
        Prev,
        Play,
        Pause,
        Next,
    }

    fn in_triangle(p: (f32, f32), a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> bool {
        let s = |p: (f32, f32), q: (f32, f32), r: (f32, f32)| (p.0 - r.0) * (q.1 - r.1) - (q.0 - r.0) * (p.1 - r.1);
        let (d1, d2, d3) = (s(p, a, b), s(p, b, c), s(p, c, a));
        !((d1 < 0.0 || d2 < 0.0 || d3 < 0.0) && (d1 > 0.0 || d2 > 0.0 || d3 > 0.0))
    }

    fn in_rect(p: (f32, f32), x0: f32, x1: f32, y0: f32, y1: f32) -> bool {
        p.0 >= x0 && p.0 <= x1 && p.1 >= y0 && p.1 <= y1
    }

    /// Le glyphe couvre-t-il ce point (coordonnées de 0 à 1) ?
    fn inside(g: Glyph, p: (f32, f32)) -> bool {
        match g {
            Glyph::Play => in_triangle(p, (0.30, 0.18), (0.30, 0.82), (0.82, 0.50)),
            Glyph::Pause => in_rect(p, 0.26, 0.42, 0.20, 0.80) || in_rect(p, 0.58, 0.74, 0.20, 0.80),
            Glyph::Prev => in_rect(p, 0.20, 0.31, 0.22, 0.78) || in_triangle(p, (0.80, 0.22), (0.80, 0.78), (0.33, 0.50)),
            Glyph::Next => inside(Glyph::Prev, (1.0 - p.0, p.1)),
        }
    }

    /// Icône blanche lissée (4 × 4 échantillons par pixel), cernée d'une ombre légère pour rester lisible sur la
    /// miniature claire du thème clair de Windows.
    unsafe fn icon(n: usize, g: Glyph) -> HICON {
        let mut cover = vec![0f32; n * n];
        for y in 0..n {
            for x in 0..n {
                let mut hits = 0;
                for sy in 0..4 {
                    for sx in 0..4 {
                        let p = ((x as f32 + (sx as f32 + 0.5) / 4.0) / n as f32, (y as f32 + (sy as f32 + 0.5) / 4.0) / n as f32);
                        hits += inside(g, p) as u32;
                    }
                }
                cover[y * n + x] = hits as f32 / 16.0;
            }
        }
        let mut bgra = vec![0u8; n * n * 4];
        for y in 0..n {
            for x in 0..n {
                let c = cover[y * n + x];
                let mut halo = 0f32;
                for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                    let (nx, ny) = (x as i32 + dx, y as i32 + dy);
                    if nx >= 0 && ny >= 0 && (nx as usize) < n && (ny as usize) < n {
                        halo = halo.max(cover[ny as usize * n + nx as usize]);
                    }
                }
                let shadow = 0.35 * halo * (1.0 - c);
                let a = c + shadow;
                let v = if a > 0.0 { (255.0 * c / a).round() as u8 } else { 0 };
                let i = (y * n + x) * 4;
                bgra[i..i + 4].copy_from_slice(&[v, v, v, (255.0 * a).round() as u8]);
            }
        }

        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: n as i32,
            biHeight: -(n as i32), // de haut en bas
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let mut bits: *mut c_void = null_mut();
        let color = CreateDIBSection(null_mut(), &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if color.is_null() || bits.is_null() {
            return null_mut();
        }
        std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits as *mut u8, bgra.len());
        let mask_bytes = vec![0u8; n.div_ceil(16) * 2 * n];
        let mask = CreateBitmap(n as i32, n as i32, 1, 1, mask_bytes.as_ptr() as *const c_void);
        let icon_info = ICONINFO { fIcon: 1, xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color };
        let icon = CreateIconIndirect(&icon_info);
        DeleteObject(color);
        DeleteObject(mask);
        icon
    }
}
