// Injecté par Pake dans chaque page de l'application de bureau (voir LISEZMOI.md).
// - Barre de titre de l'application (la fenêtre n'a plus celle de Windows : --hide-window-decorations dans build.mjs) :
//   retour / avant, titre de la page, réduire / agrandir / fermer ; on la tire pour déplacer la fenêtre, double clic pour
//   l'agrandir. La page se décale dessous par la variable --sat (desktop.css).
// - Comportement d'application : pas de glisser-déposer des liens et images, pas de menu du navigateur au clic droit
//   (sauf dans les champs de saisie ; Maj + clic droit le garde, pour « Inspecter » en version debug), un fichier lâché
//   sur la fenêtre ne l'ouvre pas à la place de l'application.
// - Bandeau « Hors connexion » : l'interface et les pages déjà consultées restent affichées (cache de public/sw.js),
//   mais rien ne peut être envoyé (votes, messages, réactions) avant le retour de la connexion.
(() => {
  const root = document.documentElement;
  // Mac : Pake garde la barre de titre du système (--hide-window-decorations n'y a pas d'effet), pas de barre en plus
  const MAC = /Mac/i.test(navigator.platform || navigator.userAgent);
  root.classList.add('hsd-app');
  if (MAC) root.classList.add('hsd-fs');
  const lang = () => (root.lang || navigator.language || 'en').slice(0, 2);

  /* ----------------------------- barre de titre ----------------------------- */
  const TB = {
    fr: { back: 'Retour', fwd: 'Avancer', min: 'Réduire', max: 'Agrandir', restore: 'Restaurer', close: 'Fermer' },
    en: { back: 'Back', fwd: 'Forward', min: 'Minimize', max: 'Maximize', restore: 'Restore down', close: 'Close' },
    de: { back: 'Zurück', fwd: 'Vorwärts', min: 'Minimieren', max: 'Maximieren', restore: 'Wiederherstellen', close: 'Schließen' },
    es: { back: 'Atrás', fwd: 'Adelante', min: 'Minimizar', max: 'Maximizar', restore: 'Restaurar', close: 'Cerrar' },
    it: { back: 'Indietro', fwd: 'Avanti', min: 'Riduci a icona', max: 'Ingrandisci', restore: 'Ripristina', close: 'Chiudi' },
    pt: { back: 'Voltar', fwd: 'Avançar', min: 'Minimizar', max: 'Maximizar', restore: 'Restaurar', close: 'Fechar' }
  };
  const tb = k => (TB[lang()] || TB.en)[k];
  const svg = (w, d, sw = 1) => `<svg width="${w}" height="${w}" viewBox="0 0 ${w} ${w}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    back: svg(16, '<path d="M10 3.5 5.5 8l4.5 4.5"/>', 1.7),
    fwd: svg(16, '<path d="M6 3.5 10.5 8 6 12.5"/>', 1.7),
    min: svg(10, '<path d="M0 5.5h10" stroke-linecap="butt"/>'),
    max: svg(10, '<rect x=".5" y=".5" width="9" height="9" rx="1"/>'),
    restore: svg(10, '<rect x=".5" y="2.5" width="7" height="7" rx="1"/><path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1"/>'),
    close: svg(10, '<path d="M.5.5l9 9M9.5.5l-9 9"/>')
  };
  // fenêtre Tauri : commandes autorisées par Pake pour le site (déplacer, réduire, agrandir, fermer)
  const win = () => window.__PAKE_NATIVE__?.window?.getCurrentWindow?.();
  const call = (name) => { try { win()?.[name]?.()?.catch?.(() => {}); } catch {} };

  let bar = null;
  const buildBar = () => {
    if (MAC || bar || !document.body) return;
    bar = document.createElement('div');
    bar.className = 'hsd-tb';
    bar.innerHTML = `<div class="hsd-tb-left"><img class="hsd-tb-logo" src="/img/star-64.png" alt="" draggable="false">`
      + `<button type="button" class="hsd-tb-nav" data-act="back">${ICON.back}</button>`
      + `<button type="button" class="hsd-tb-nav" data-act="fwd">${ICON.fwd}</button></div>`
      + `<div class="hsd-tb-title"><span></span></div>`
      + `<div class="hsd-tb-win"><button type="button" data-act="min">${ICON.min}</button>`
      + `<button type="button" data-act="max">${ICON.max}</button>`
      + `<button type="button" class="hsd-close" data-act="close">${ICON.close}</button></div>`;
    document.body.appendChild(bar);
    const logo = bar.querySelector('.hsd-tb-logo');
    logo.onerror = () => logo.remove();

    // déplacer la fenêtre en tirant la barre (hors boutons), l'agrandir d'un double clic
    bar.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      if (e.detail === 2) call('toggleMaximize'); else call('startDragging');
    });
    // les boutons ne prennent pas le focus (pas de contour après un clic, le clavier reste dans la page)
    bar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
    bar.addEventListener('click', e => {
      const b = e.target.closest('button[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      if (act === 'back') history.back();
      else if (act === 'fwd') history.forward();
      else if (act === 'min') call('minimize');
      else if (act === 'max') call('toggleMaximize');
      else if (act === 'close') call('close');
    });
    bar.addEventListener('contextmenu', e => e.preventDefault());

    paintLabels();
    paintNav();
    paintTitle();
    paintWin();
    // titre : suit celui de la page (le routeur le change à chaque page)
    new MutationObserver(paintTitle).observe(document.head || root, { subtree: true, childList: true, characterData: true });
    // langue de l'interface : bulles d'aide traduites
    new MutationObserver(paintLabels).observe(root, { attributes: true, attributeFilter: ['lang'] });
  };

  const paintLabels = () => {
    if (!bar) return;
    for (const b of bar.querySelectorAll('button[data-act]')) {
      const k = b.dataset.act === 'max' && root.classList.contains('hsd-max') ? 'restore' : b.dataset.act;
      b.title = tb(k);
      b.setAttribute('aria-label', tb(k));
    }
  };
  // retour / avant grisés quand l'historique ne mène nulle part (Navigation API de WebView2 ; sinon toujours actifs)
  const nav = window.navigation;
  const paintNav = () => {
    if (!bar || !nav || !('canGoBack' in nav)) return;
    bar.querySelector('[data-act="back"]').disabled = !nav.canGoBack;
    bar.querySelector('[data-act="fwd"]').disabled = !nav.canGoForward;
  };
  if (nav && nav.addEventListener) {
    nav.addEventListener('currententrychange', () => setTimeout(paintNav));
    nav.addEventListener('navigatesuccess', paintNav);
  }
  addEventListener('popstate', () => setTimeout(paintNav));

  const paintTitle = () => {
    if (!bar) return;
    const span = bar.querySelector('.hsd-tb-title span');
    const title = document.title || 'Halfstar';
    if (span.textContent !== title) span.textContent = title;
  };
  // fenêtre agrandie (icône « restaurer ») ou en plein écran (F11 : barre masquée)
  const paintWin = () => {
    if (MAC) return;
    const sw = screen.width, sh = screen.height, aw = screen.availWidth, ah = screen.availHeight;
    const full = outerWidth >= sw && outerHeight >= sh;
    const max = !full && outerWidth >= aw - 1 && outerHeight >= ah - 1;
    root.classList.toggle('hsd-fs', full);
    const was = root.classList.contains('hsd-max');
    root.classList.toggle('hsd-max', max);
    if (bar && was !== max) {
      bar.querySelector('[data-act="max"]').innerHTML = max ? ICON.restore : ICON.max;
      paintLabels();
    }
  };
  addEventListener('resize', paintWin);

  /* ----------------------------- comportement d'application ----------------------------- */
  const editable = el => !!(el && el.closest && el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
  // pas de glisser-déposer des liens, images et textes (les éléments draggable="true" de la page gardent le leur)
  addEventListener('dragstart', e => {
    const t = e.target;
    if (t && t.nodeType === 1 && t.getAttribute('draggable') === 'true') return;
    if (t && t.nodeType === 1 && t.closest && t.closest('[draggable="true"]')) return;
    e.preventDefault();
  }, true);
  // un fichier lâché hors d'une zone de dépôt de la page ne remplace pas l'application par ce fichier
  addEventListener('dragover', e => { if (!e.defaultPrevented) e.preventDefault(); });
  addEventListener('drop', e => { if (!e.defaultPrevented) e.preventDefault(); });
  // clic droit : les menus de Pake (liens, images) et celui des champs de saisie restent ; ailleurs, aucun menu du
  // navigateur (Retour, Actualiser, Enregistrer sous…). Maj + clic droit le garde (« Inspecter » en version debug).
  addEventListener('contextmenu', e => {
    if (e.defaultPrevented || e.shiftKey || editable(e.target)) return;
    e.preventDefault();
  });

  /* ----------------------------- bandeau « Hors connexion » ----------------------------- */
  const TXT = {
    fr: ['Hors connexion', 'vous voyez les dernières pages chargées. Votes et messages ne pourront être envoyés qu’une fois la connexion revenue.'],
    en: ['Offline', 'you are seeing the last pages loaded. Votes and messages can be sent once you are back online.'],
    de: ['Offline', 'Sie sehen die zuletzt geladenen Seiten. Bewertungen und Nachrichten können erst wieder online gesendet werden.'],
    es: ['Sin conexión', 'ves las últimas páginas cargadas. Los votos y mensajes se podrán enviar cuando vuelva la conexión.'],
    it: ['Offline', 'stai vedendo le ultime pagine caricate. Voti e messaggi potranno essere inviati al ritorno della connessione.'],
    pt: ['Sem conexão', 'você está vendo as últimas páginas carregadas. Votos e mensagens poderão ser enviados quando a conexão voltar.']
  };
  let offbar = null;
  const paintOffline = () => {
    if (!document.body) return;
    const off = !navigator.onLine;
    root.classList.toggle('hsd-offline', off);
    if (!off) { if (offbar) offbar.hidden = true; return; }
    if (!offbar) {
      offbar = document.createElement('div');
      offbar.className = 'hsd-offbar';
      offbar.setAttribute('role', 'status');
      offbar.append(document.createElement('b'), document.createElement('span'));
      document.body.appendChild(offbar);
    }
    const [title, text] = TXT[lang()] || TXT.en;
    offbar.firstChild.textContent = title + ' : ';
    offbar.lastChild.textContent = text;
    offbar.hidden = false;
  };
  addEventListener('online', paintOffline);
  addEventListener('offline', paintOffline);

  /* --------------------- lecteur de Windows et miniature de la barre des tâches (Windows) --------------------- */
  // Le lecteur de Windows au nom de Halfstar et les boutons précédent / lecture-pause / suivant sous la miniature de la
  // fenêtre, comme Spotify, sont tenus par native/halfstar_thumbbar.rs (ajouté à Pake par build.mjs ; celui de WebView2,
  // au nom de « Microsoft Edge WebView2 », est retiré). Ce que le site déclare au lecteur du système
  // (client/ui/media-session.js : titre, artiste, pochette, progression, actions) est relevé ici et lui est envoyé ; un
  // bouton pressé (miniature, lecteur de Windows, touche multimédia) appelle l'action déclarée par le site.
  const ms = navigator.mediaSession;
  if (!MAC && /Windows/i.test(navigator.userAgent) && ms && window.top === window) {
    const TT = {
      fr: ['Précédent', 'Lecture', 'Pause', 'Suivant'],
      en: ['Previous', 'Play', 'Pause', 'Next'],
      de: ['Zurück', 'Wiedergabe', 'Pause', 'Weiter'],
      es: ['Anterior', 'Reproducir', 'Pausa', 'Siguiente'],
      it: ['Precedente', 'Riproduci', 'Pausa', 'Successivo'],
      pt: ['Anterior', 'Reproduzir', 'Pausar', 'Seguinte']
    };
    const handlers = {};
    let queued = false, last = '', pos = null;
    // un seul envoi pour une série de changements (nowPlaying() déclare toutes ses actions d'un coup)
    const push = () => {
      if (queued) return;
      queued = true;
      setTimeout(() => {
        queued = false;
        const invoke = window.__PAKE_NATIVE__?.core?.invoke;
        if (!invoke) return;
        const playing = ms.playbackState === 'playing';
        const tt = TT[lang()] || TT.en;
        const m = ms.metadata;
        const art = m && m.artwork && m.artwork.length ? m.artwork[m.artwork.length - 1].src : null;
        // position du moment : la dernière déclarée par le site, avancée du temps écoulé depuis pendant la lecture
        const at = pos ? Math.min(pos.duration, pos.position + (playing ? (performance.now() - pos.at) / 1000 * (pos.playbackRate || 1) : 0)) : null;
        const s = {
          active: !!ms.metadata && ms.playbackState !== 'none',
          playing,
          prev: !!handlers.previoustrack,
          next: !!handlers.nexttrack,
          tips: [tt[0], playing ? tt[2] : tt[1], tt[3]],
          title: m ? m.title || null : null,
          // le site ajoute « · Halfstar » à l'artiste pour le lecteur de WebView2 : inutile ici, Windows affiche Halfstar
          artist: m && m.artist ? m.artist.replace(/ · Halfstar$/, '') || null : null,
          album: m ? m.album || null : null,
          cover: art,
          duration: pos ? pos.duration : null,
          position: at
        };
        const key = JSON.stringify(s);
        if (key === last) return;
        last = key;
        try { invoke('halfstar_thumbbar', s)?.catch?.(() => {}); } catch {}
      }, 0);
    };
    const setHandler = ms.setActionHandler.bind(ms);
    ms.setActionHandler = (action, fn) => { setHandler(action, fn); handlers[action] = fn || null; push(); };
    if (ms.setPositionState) {
      const setPos = ms.setPositionState.bind(ms);
      ms.setPositionState = st => {
        setPos(st);
        pos = st && st.duration > 0 && isFinite(st.duration) ? { duration: st.duration, position: st.position || 0, playbackRate: st.playbackRate || 1, at: performance.now() } : null;
        push();
      };
    }
    const proto = Object.getPrototypeOf(ms);
    for (const prop of ['playbackState', 'metadata']) {
      const d = Object.getOwnPropertyDescriptor(proto, prop);
      if (d && d.get && d.set) {
        Object.defineProperty(ms, prop, { configurable: true, enumerable: true, get: () => d.get.call(ms), set: v => { d.set.call(ms, v); push(); } });
      }
    }
    // action : prev, next, play, pause, playpause (bouton du milieu de la miniature), seek (valeur : secondes)
    window.__hsdThumb = (act, value) => {
      const name = { prev: 'previoustrack', next: 'nexttrack', play: 'play', pause: 'pause', seek: 'seekto' }[act]
        || (ms.playbackState === 'playing' ? 'pause' : 'play');
      try { handlers[name]?.(name === 'seekto' ? { action: name, seekTime: value } : { action: name }); } catch {}
    };
    // nouvelle page : plus rien en lecture tant que le site n'a rien déclaré (les boutons disparaissent)
    push();
    addEventListener('load', push);
  }

  /* ----------------------------- connexion Google / Apple ----------------------------- */
  // Google refuse sa page de connexion dans WebView2 : elle s'ouvre dans le navigateur de l'ordinateur
  // (native/halfstar_desktop.rs, commande halfstar_oauth), et la session revient ici, comme pour l'application mobile
  // (src/accounts/oauth.js, appHandoff) : un secret tiré ici, dont seule l'empreinte part avec la demande, échange le
  // code à usage unique rendu à la fin contre la session. Sa présence (window.__hsdOAuth) fait afficher les boutons
  // Google / Apple (client/ui/oauth.js). L'association d'un compte depuis les paramètres (link=1) reste dans la fenêtre.
  {
    const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    addEventListener('click', e => {
      const a = e.target && e.target.closest && e.target.closest('a[href^="/api/auth/oauth/"]');
      const href = a && a.getAttribute('href');
      const invoke = window.__PAKE_NATIVE__?.core?.invoke;
      if (!href || !/\/(google|apple)\/start(\?|$)/.test(href) || /[?&]link=1(&|$)/.test(href) || !invoke) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const v = b64url(crypto.getRandomValues(new Uint8Array(32)));
      try { sessionStorage.setItem('hsdOAuth', v); } catch {}
      crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)).then(h => {
        const start = href + (href.includes('?') ? '&' : '?') + 'app=' + b64url(new Uint8Array(h)) + '&desk=';
        return invoke('halfstar_oauth', { start });
      }).catch(() => {});
    }, true);
    window.__hsdOAuth = code => {
      let v = '';
      try { v = sessionStorage.getItem('hsdOAuth') || ''; sessionStorage.removeItem('hsdOAuth'); } catch {}
      if (v) location.href = '/api/auth/oauth/handoff?code=' + encodeURIComponent(code) + '&v=' + encodeURIComponent(v);
    };
  }

  const start = () => { buildBar(); paintOffline(); };
  paintWin();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
