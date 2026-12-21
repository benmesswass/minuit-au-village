(() => {
  'use strict';

  // ---------- état et outils ----------
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');
  const sheetEl = document.getElementById('sheet');
  const connEl = document.getElementById('conn');
  // Transports par défaut (HTTP d'abord, puis passage en WebSocket si le réseau le permet) :
  // fonctionne aussi derrière les proxys et réseaux mobiles qui bloquent les WebSockets.
  const socket = io();

  let META = null; // rôles servis par /api/roles
  let S = null; // dernière vue reçue du serveur (null = pas dans une partie)
  let clockOffset = 0;
  const ui = { shown: false, sel: [], stepKey: '', leaveArmed: false, sheet: false };

  const PATH_CODE = ((location.pathname.match(/^\/r\/([a-z]{4})\/?$/i) || [])[1] || '').toUpperCase() || null;
  const LS = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* navigation privée */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch { /* idem */ } },
  };
  const session = {
    get: () => { try { return JSON.parse(LS.get('minuit.session')); } catch { return null; } },
    set: (s) => LS.set('minuit.session', JSON.stringify(s)),
    clear: () => LS.del('minuit.session'),
  };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- boucle virale : analytics, WhatsApp, QR code, autres jeux ----------
  const GAME_SLUG = 'minuit-au-village';
  const SITE_URL = 'https://minuitauvillage.onrender.com';
  const OTHER_GAMES = [{"slug": "agents-doubles", "name": "Agents Doubles", "url": "https://agentsdoubles.onrender.com"}, {"slug": "coup-de-crayon", "name": "Coup de Crayon", "url": "https://coupdecrayon.onrender.com"}, {"slug": "meche-courte", "name": "Mèche Courte", "url": "https://mechecourte.onrender.com"}];
  const track = (name, params = {}) => {
    try { window.trackEvent?.(name, { game: GAME_SLUG, ...params }); } catch { /* analytics optionnel */ }
  };
  const inviteUrl = () => `${location.origin}/r/${S.code}`;
  const waUrl = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
  const VIRAL_TEXTS = { inviteWhats: "Inviter sur WhatsApp", qrCaption: "Ou fais scanner ce QR code par tes amis.", shareWhats: "Partager sur WhatsApp", otherGames: "Rejouer à un autre jeu", hub: "Tous les jeux du Salon", waInvite: "Rejoins ma partie de loup-garou (code {c}) :", waResult: "On vient de finir une partie de Minuit au Village entre amis ! À toi de jouer :" };
  const viralText = (k) => (VIRAL_TEXTS[k] || k).replace('{c}', S?.code || '');
  // QR code d'invitation généré sur l'appareil (qrcode-generator vendored dans
  // public/qrcode.js, aucune API externe) : à montrer à la tablée.
  let qrCache = { code: null, svg: '' };
  function qrSvg() {
    if (qrCache.code === S.code) return qrCache.svg;
    let svg = '';
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(inviteUrl());
      qr.make();
      const n = qr.getModuleCount();
      const m = 2; // marge blanche (zone de silence) en modules
      const size = n + m * 2;
      let d = '';
      for (let r = 0; r < n; r++) {
        let c = 0;
        while (c < n) {
          if (qr.isDark(r, c)) {
            let w = 1;
            while (c + w < n && qr.isDark(r, c + w)) w++;
            d += `M${c + m} ${r + m}h${w}v1h-${w}z`;
            c += w;
          } else c++;
        }
      }
      svg = `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code d'invitation"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
    } catch { svg = ''; }
    qrCache = { code: S.code, svg };
    return svg;
  }
  function inviteExtras() {
    const qr = qrSvg();
    return `<a class="btn block wa" href="${waUrl(`${viralText('waInvite')} ${inviteUrl()}`)}" target="_blank" rel="noopener" data-wa="lobby">${viralText('inviteWhats')}</a>
      ${qr ? `<div class="qr">${qr}</div><p class="muted small">${viralText('qrCaption')}</p>` : ''}`;
  }
  function resultExtras() {
    const utm = 'utm_source=jeu&utm_medium=resultat&utm_campaign=cross-sell';
    const links = OTHER_GAMES.map((g) => `<a class="btn ghost block" href="${g.url}/?${utm}" data-other-game="${esc(g.slug)}">${esc(g.name)}</a>`).join('');
    return `<div class="cross-sell">
      <a class="btn block wa" href="${waUrl(`${viralText('waResult')} ${SITE_URL}/?${utm}`)}" target="_blank" rel="noopener" data-wa="result">${viralText('shareWhats')}</a>
      <h3>${viralText('otherGames')}</h3>
      ${links}
      <a class="btn ghost block" href="https://salondesjeux.onrender.com/?${utm}" data-other-game="hub">${viralText('hub')}</a>
    </div>`;
  }
  // Transitions de partie -> événements analytics (une fois par transition).
  function trackPhase(prev, st) {
    if (!prev || !st) return;
    const players = st.players.filter((p) => !p.spectator && !p.left).length;
    if (prev.phase === 'lobby' && st.phase !== 'lobby') track('game_started', { players });
    if (prev.phase !== 'results' && st.phase === 'results') track('game_finished', { players });
  }
  document.addEventListener('click', (e) => {
    const wa = e.target.closest?.('[data-wa]');
    if (wa) track('invite_shared', { method: 'whatsapp', from: wa.dataset.wa });
    const other = e.target.closest?.('[data-other-game]');
    if (other) track('other_game_click', { target: other.dataset.otherGame });
  });
  if (PATH_CODE && session.get()?.code !== PATH_CODE) track('invite_landed');

  const frText = (s) => esc(String(s).replace(/ ([:;!?])/g, '\u00a0$1'));
  const role = (r) => META.roles[r] || { name: r, team: 'village', desc: '' };
  const me = () => S.players.find((p) => p.id === S.you);
  const nameOf = (id) => S.game?.result?.names?.[id] || S.players.find((p) => p.id === id)?.name || '?';
  const isHost = () => S.hostId === S.you;
  const serverNow = () => Date.now() + clockOffset;
  const fmt = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const TEAM = { village: 'Village', loups: 'Loups-garous', tanneur: 'Seul contre tous' };
  const CENTER = ['Gauche', 'Milieu', 'Droite'];
  const WAKE = {
    loup: 'Les loups-garous se réveillent', sbire: 'Le Sbire se réveille', macon: 'Les francs-maçons se réveillent',
    voyante: 'La Voyante se réveille', voleur: 'Le Voleur se réveille', trouble: 'Le Fauteur de troubles se réveille',
    ivrogne: "L'Ivrogne se réveille", insomniaque: "L'Insomniaque se réveille",
  };

  const SLEEP = {
    loup: 'Les loups-garous se rendorment.', sbire: 'Le Sbire se rendort.', macon: 'Les francs-maçons se rendorment.',
    voyante: 'La Voyante se rendort.', voleur: 'Le Voleur se rendort.', trouble: 'Le Fauteur de troubles se rendort.',
    ivrogne: "L'Ivrogne se rendort.", insomniaque: "L'Insomniaque se rendort.",
  };
  const WIN_SAY = { village: 'du village', loups: 'des loups-garous', tanneur: 'du Tanneur' };

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('show'), 3200);
  }

  // ---------- narrateur vocal (synthèse vocale du navigateur) ----------
  // Un seul téléphone suffit (par défaut celui de l'hôte). Il n'annonce que des infos publiques.
  const voice = {
    supported: 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window,
    unlocked: false,
    said: new Set(),
    enabled() {
      const v = LS.get('minuit.narrator');
      if (v === 'on') return true;
      if (v === 'off') return false;
      return !!S && S.hostId === S.you;
    },
    set(on) { LS.set('minuit.narrator', on ? 'on' : 'off'); },
    pick() {
      const vs = speechSynthesis.getVoices();
      return vs.find((v) => /^fr[-_]FR/i.test(v.lang)) || vs.find((v) => /^fr/i.test(v.lang)) || null;
    },
    // Lit un texte. `now` = appelé directement par un toucher (exigé par iOS pour la 1re lecture) :
    // on parle tout de suite, sans délai. Sinon, on coupe proprement la phrase en cours avant de parler,
    // car Safari ignore une phrase lancée juste après un cancel().
    speak(text, { now = false, onResult = null } = {}) {
      if (!this.supported || !this.enabled()) return;
      try {
        const go = () => {
          const u = new SpeechSynthesisUtterance(text);
          u.lang = 'fr-FR';
          u.rate = 0.95;
          u.volume = 1;
          const v = this.pick();
          if (v) u.voice = v;
          let done = false;
          const report = (ok) => { if (!done) { done = true; onResult?.(ok); } };
          u.onstart = () => report(true);
          u.onerror = (e) => { console.warn('narrateur :', e.error); report(false); };
          if (onResult) setTimeout(() => report(false), 4000);
          speechSynthesis.resume(); // Chrome reste parfois bloqué en pause
          speechSynthesis.speak(u);
          this.unlocked = true;
        };
        const busy = speechSynthesis.speaking || speechSynthesis.pending;
        if (busy) speechSynthesis.cancel();
        if (busy && !now) setTimeout(go, 150);
        else go();
      } catch { onResult?.(false); }
    },
    // iOS n'autorise la voix qu'après un toucher : au premier toucher (s'il n'a pas déjà fait parler),
    // on lance une phrase vide pour la « débloquer ».
    unlock() {
      if (this.unlocked || !this.supported || !this.enabled()) return;
      try {
        speechSynthesis.speak(new SpeechSynthesisUtterance(''));
        this.unlocked = true;
      } catch { /* idem */ }
    },
    once(key, text) {
      if (this.said.has(key)) return;
      this.said.add(key);
      this.speak(text);
    },
  };

  // Appel au serveur : { ok, ... } ou { ok:false, error:{code,message} } (affiché en toast).
  function send(event, data = {}, { silent = false } = {}) {
    return new Promise((resolve) => {
      socket.timeout(8000).emit(event, data, (err, res) => {
        const r = err ? { ok: false, error: { code: 'TIMEOUT', message: 'Le serveur ne répond pas. Réessaie.' } } : res;
        if (!r.ok && !silent) toast(r.error.message);
        resolve(r);
      });
    });
  }

  // ---------- icônes (SVG maison) ----------
  const ICONS = {
    loup: '<path d="M9 9l7 9h16l7-9 2 17-9 13-8 4-8-4-9-13z"/><path d="M18 27l3 2M30 27l-3 2M21 36l3 2 3-2"/>',
    sbire: '<path d="M24 5C14 5 9 15 9 27v15h30V27C39 15 34 5 24 5z"/><path d="M16 30c2-8 14-8 16 0-2 6-14 6-16 0z"/>',
    macon: '<circle cx="24" cy="9" r="3"/><path d="M22 12L12 41M26 12l10 29M15 30h18"/>',
    voyante: '<path d="M4 24s8-12 20-12 20 12 20 12-8 12-20 12S4 24 4 24z"/><circle cx="24" cy="24" r="6"/>',
    voleur: '<path d="M5 19c6-5 13-5 19 0 6-5 13-5 19 0-1 9-6 14-12 14-4 0-5-4-7-4s-3 4-7 4C11 33 6 28 5 19z"/><path d="M13 22h6M29 22h6"/>',
    trouble: '<path d="M8 17h30l-7-7M40 31H10l7 7"/>',
    ivrogne: '<path d="M20 4h8v9l5 6v25H15V19l5-6z"/><path d="M15 27h18"/>',
    insomniaque: '<path d="M31 6a17 17 0 1 0 12 27A14 14 0 0 1 31 6z"/><circle cx="21" cy="27" r="3"/>',
    villageois: '<path d="M7 23L24 8l17 15v18H7z"/><path d="M20 41V29h8v12"/>',
    chasseur: '<path d="M13 5c15 7 15 31 0 38"/><path d="M13 5v38"/><path d="M6 24h36M36 18l6 6-6 6"/>',
    tanneur: '<path d="M12 7l6 5h12l6-5 3 11-4 5 4 10-6 8H15l-6-8 4-10-4-5z"/>',
  };
  const icon = (r, cls = 'ic') => `<svg class="${cls}" viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[r] || ''}</svg>`;

  const POSTER = `<svg class="poster" viewBox="0 0 400 250" role="img" aria-label="Un village endormi sous la pleine lune, un loup hurle sur la colline">
    <rect width="400" height="250" fill="#1d1830"/>
    <g fill="#f3e2a2"><circle cx="34" cy="28" r="1.5"/><circle cx="82" cy="58" r="1"/><circle cx="120" cy="22" r="1.4"/><circle cx="168" cy="70" r="1"/><circle cx="200" cy="30" r="1.6"/><circle cx="232" cy="96" r="1"/><circle cx="370" cy="36" r="1.3"/><circle cx="384" cy="104" r="1"/><circle cx="56" cy="104" r="1.2"/><circle cx="150" cy="118" r="1"/></g>
    <circle cx="292" cy="80" r="64" fill="#f3e2a2" opacity=".07"/><circle cx="292" cy="80" r="46" fill="#f3e2a2" opacity=".12"/>
    <circle cx="292" cy="80" r="33" fill="#f3e2a2"/><circle cx="281" cy="72" r="6" fill="#e5cf88"/><circle cx="302" cy="93" r="4" fill="#e5cf88"/><circle cx="304" cy="69" r="2.5" fill="#e5cf88"/>
    <path d="M0 172C70 138 130 136 200 156S330 150 400 134V250H0z" fill="#2b2443"/>
    <g fill="#120f1b" transform="translate(266 103) scale(.95)"><path d="M2 50C2 40 6 30 12 24L16 12 15 4 19 9 22 6 31 0 27 8 24 14C26 22 28 34 28 50Z"/><path d="M4 50C-4 50-6 42-2 38 0 44 2 46 6 46Z"/></g>
    <g fill="#1a1626"><path d="M326 160l10-34 10 34z"/><path d="M344 156l8-26 8 26z"/><path d="M20 176l9-30 9 30z"/></g>
    <path d="M0 206C80 186 150 190 220 200S340 196 400 188V250H0z" fill="#120f1b"/>
    <g fill="#120f1b"><path d="M146 208v-26l18-16 18 16v26z"/><path d="M186 210v-34l22-20 22 20v34z"/><rect x="218" y="150" width="6" height="16"/><path d="M234 206v-22l15-13 15 13v22z"/><path d="M270 206v-46l10-15 10 15v46z"/><path d="M96 210l11-36 11 36z"/><path d="M112 212l9-28 9 28z"/><path d="M304 204l10-32 10 32z"/></g>
    <g fill="#f3e2a2"><rect x="160" y="188" width="7" height="8"/><rect x="202" y="182" width="8" height="10"/><rect x="246" y="190" width="6" height="7"/><circle cx="280" cy="172" r="3"/></g>
  </svg>`;

  const cardBack = () => `<span class="rback"><svg viewBox="0 0 100 140" preserveAspectRatio="xMidYMid slice"><rect width="100" height="140" fill="#2b2443"/><rect x="6" y="6" width="88" height="128" rx="8" fill="none" stroke="#f3e2a2" stroke-opacity=".35"/><circle cx="50" cy="62" r="20" fill="#f3e2a2"/><circle cx="44" cy="57" r="4" fill="#e5cf88"/><path d="M14 112c16-10 28-10 36-4s22 6 36-4v24H14z" fill="#120f1b"/><text x="50" y="104" text-anchor="middle" font-family="Alegreya, serif" font-size="9" fill="#f3e2a2" opacity=".8">touche pour voir</text></svg></span>`;

  function roleCard(r) {
    const R = role(r);
    return `<span class="rcard" data-team="${R.team}">${icon(r, 'ic big')}<span class="rname">${esc(R.name)}</span><span class="rteam">${TEAM[R.team]}</span><span class="rdesc">${esc(R.desc)}</span></span>`;
  }

  const chip = (r, n = 1) => `<span class="chip" data-team="${role(r).team}">${icon(r)}${esc(role(r).name)}${n > 1 ? ` ×${n}` : ''}</span>`;

  function rulesBlock(open = false) {
    return `<details class="rules" ${open ? 'open' : ''}><summary>Comment on joue ?</summary>
      <ol>
        <li>Chacun reçoit une carte secrète ; trois cartes restent au centre.</li>
        <li>La nuit, chaque rôle se réveille à son tour et agit sur son téléphone. Les autres gardent les yeux fermés.</li>
        <li>Le jour, débattez : des cartes ont pu être échangées sans que leurs propriétaires le sachent.</li>
        <li>Votez. Le plus désigné meurt ; en cas d'égalité, tous les ex æquo meurent. Si personne n'a plus d'une voix, personne ne meurt.</li>
      </ol>
      <h4>Qui gagne ?</h4>
      <ul>
        <li><b>Le village</b> si au moins un loup-garou meurt. Si aucun loup n'est en jeu, si personne ne meurt.</li>
        <li><b>Les loups-garous</b> (et le Sbire) si aucun loup ne meurt et que le Tanneur survit.</li>
        <li><b>Le Tanneur</b> s'il meurt.</li>
      </ul>
      <p class="muted small" style="margin-top:10px">C'est la carte que tu as à la fin qui compte, pas celle du départ.</p>
    </details>`;
  }

  // ---------- écrans ----------
  function home() {
    const s = session.get();
    const name = LS.get('minuit.name') || '';
    return `<section class="home">
      ${POSTER}
      <h1>Minuit au Village</h1>
      <p class="lead">Une seule nuit pour démasquer les loups-garous. De ${META.minPlayers} à ${META.maxPlayers} joueurs, chacun sur son téléphone, dix minutes par partie.</p>
      <form class="stack" data-form="home" novalidate>
        <div class="stack tight"><label for="name-in">Ton pseudo</label>
          <input type="text" id="name-in" maxlength="20" autocomplete="nickname" enterkeyhint="go" placeholder="Ex. Wass" value="${esc(name)}"></div>
        ${PATH_CODE
          ? `<button class="btn block" data-act="join" data-code="${PATH_CODE}">Rejoindre la partie ${PATH_CODE}</button>
             <button class="btn ghost block" data-act="create">Créer ma propre partie</button>`
          : `<button class="btn block" data-act="create">Créer une partie</button>
             <p class="or">ou rejoindre avec un code</p>
             <div class="row"><input type="text" id="code-in" class="grow" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD" aria-label="Code de la partie">
             <button class="btn ghost" data-act="join">Rejoindre</button></div>`}
      </form>
      ${s?.code && s.code !== PATH_CODE ? `<button class="resume" data-act="resume">Reprendre la partie <b>${esc(s.code)}</b></button>` : ''}
      ${rulesBlock()}
      <p class="foot"><a href="https://minuitauvillage.onrender.com/regles/">Règles complètes</a> · <a href="https://minuitauvillage.onrender.com/roles/">Rôles</a> · <a href="https://minuitauvillage.onrender.com/faq/">Questions</a><br>Projet personnel, gratuit et non commercial, sans lien avec un éditeur de jeux. <a href="#" data-cookies>Cookies</a></p>
    </section>`;
  }

  function lobby() {
    const host = isHost();
    const active = S.players.filter((p) => !p.spectator && !p.left);
    const n = active.length;
    const total = META.order.reduce((sum, r) => sum + (S.roles[r] || 0), 0);
    const need = n + 3;
    const ok = total === need && n >= META.minPlayers && (S.roles.macon || 0) !== 1;
    const shown = host ? META.order : META.order.filter((r) => S.roles[r]);
    return `<section>
      <div class="invite">
        <p class="muted">Code de la partie</p>
        <div class="big-code">${esc(S.code)}</div>
        <button class="btn block" data-act="share">Inviter des joueurs</button>
        ${inviteExtras()}
      </div>
      <div class="section">
        <div class="spread"><h3>Joueurs</h3><span class="muted">${n} / ${META.maxPlayers}</span></div>
        <ul class="plist">${S.players.filter((p) => !p.left).map((p) => playerRow(p, host)).join('')}</ul>
        ${n < META.minPlayers ? `<p class="muted small">Il faut au moins ${META.minPlayers} joueurs pour commencer.</p>` : ''}
      </div>
      ${scoreboard() ? `<div class="section"><div class="spread"><h3>Classement de la soirée</h3><span class="muted small">victoires / parties</span></div>${scoreboard()}
        ${host ? '<button class="btn ghost block small" data-act="resetScores">Remettre les scores à zéro</button>' : ''}</div>` : ''}
      <div class="section"><h3>Narrateur vocal</h3>
        <p class="muted small">Un seul téléphone suffit : il annonce à voix haute les réveils de la nuit, la fin du débat et le résultat. Pose-le au centre, volume à fond.</p>
        ${voiceBlock()}</div>
      <div class="section">
        <div class="spread"><h3>Cartes</h3><span class="count ${ok ? 'ok' : 'bad'}">${total} / ${need}</span></div>
        <p class="muted small">${n} joueur${n > 1 ? 's' : ''} + 3 cartes au centre.${S.rolesAuto ? ' Composition automatique : elle suit le nombre de joueurs.' : ''}</p>
        <div class="tiles">${shown.map((r) => tile(r, host)).join('')}</div>
        ${host && !S.rolesAuto ? '<button class="btn ghost block small" data-act="autoRoles">Revenir à la composition automatique</button>' : ''}
      </div>
      <div class="section">
        <h3>Réglages</h3>
        ${setting('nightStepSec', 'Temps par rôle, la nuit', (v) => `${v} s`, host)}
        ${setting('discussionSec', 'Durée du débat', (v) => `${v / 60} min`, host)}
        ${setting('voteSec', 'Durée du vote', (v) => `${v} s`, host)}
      </div>
      <div class="section">
        ${host
          ? `<button class="btn block" data-act="start" ${ok ? '' : 'disabled'}>Lancer la partie</button>`
          : `<p class="waiting">L'hôte prépare la partie…</p>`}
      </div>
    </section>`;
  }

  function playerRow(p, host) {
    const tags = [
      p.id === S.hostId ? '<span class="tag">hôte</span>' : '',
      p.id === S.you ? '<span class="tag you">toi</span>' : '',
      p.spectator ? '<span class="tag">prochaine partie</span>' : '',
      p.connected ? '' : '<span class="tag">hors ligne</span>',
    ].join('');
    const canKick = host && p.id !== S.you && (S.phase === 'lobby' || S.phase === 'results');
    return `<li class="${p.connected ? '' : 'off'}"><span class="dot"></span><span class="pname">${esc(p.name)}</span>${tags}
      ${canKick ? `<button class="kick" data-act="kick" data-id="${esc(p.id)}" aria-label="Retirer ${esc(p.name)}">Retirer</button>` : ''}</li>`;
  }

  function tile(r, host) {
    const R = role(r);
    const c = S.roles[r] || 0;
    const step = R.pair ? 2 : 1;
    const control = host
      ? `<div class="stepper"><button data-act="role" data-role="${r}" data-d="${-step}" ${c === 0 ? 'disabled' : ''} aria-label="Retirer ${esc(R.name)}">−</button><b>${c}</b><button data-act="role" data-role="${r}" data-d="${step}" ${c + step > R.max ? 'disabled' : ''} aria-label="Ajouter ${esc(R.name)}">+</button></div>`
      : `<b class="tcount">× ${c}</b>`;
    return `<div class="tile ${c ? 'on' : ''}" data-team="${R.team}">${icon(r)}<span class="tname">${esc(R.name)}</span>${control}</div>`;
  }

  function setting(key, label, f, host) {
    const val = S.settings[key];
    if (!host) return `<div class="spread"><span>${label}</span><b>${f(val)}</b></div>`;
    const opts = S.settingChoices[key].map((v) => `<button data-act="setting" data-key="${key}" data-v="${v}" class="${v === val ? 'on' : ''}" aria-pressed="${v === val}">${f(v)}</button>`).join('');
    return `<div class="setting"><span>${label}</span><div class="seg">${opts}</div></div>`;
  }

  // Classement : rang partagé en cas d'égalité ; "+1" pour les gagnants de la manche.
  function scoreboard(highlight = []) {
    const sc = S.scores || {};
    const rows = S.players.filter((p) => sc[p.id]?.games).map((p) => ({ p, ...sc[p.id] }))
      .sort((a, b) => b.wins - a.wins || a.games - b.games || a.p.name.localeCompare(b.p.name));
    if (!rows.length) return '';
    return `<ol class="scores">${rows.map((r) => {
      const rank = 1 + rows.filter((x) => x.wins > r.wins).length;
      return `<li><span class="rank ${rank === 1 ? 'top' : ''}">${rank}</span><span class="pname">${esc(r.p.name)}${r.p.id === S.you ? ' <span class="tag you">toi</span>' : ''}</span>${highlight.includes(r.p.id) ? '<span class="plus">+1</span>' : ''}<b>${r.wins}</b><span class="muted small">/ ${r.games}</span></li>`;
    }).join('')}</ol>`;
  }

  function voiceBlock() {
    if (!voice.supported) return '<p class="muted small">La voix n\'est pas disponible dans ce navigateur : ouvre le lien dans Chrome ou Safari.</p>';
    const on = voice.enabled();
    return `<div class="row"><button class="btn ${on ? '' : 'ghost'} grow" data-act="voiceToggle" aria-pressed="${on}">${on ? 'Activé sur ce téléphone' : 'Désactivé sur ce téléphone'}</button>
      <button class="btn ghost" data-act="voiceTest">Tester</button></div>`;
  }

  // Annonces à voix haute, une seule fois par phase.
  function narrate() {
    const g = S?.game;
    if (!g) return;
    const key = `${S.phase}:${S.phaseStartedAt}`;
    if (S.phase === 'night') {
      const n = g.night;
      if (!n.role) return voice.once(key, 'La nuit tombe sur le village. Tout le monde ferme les yeux.');
      const prev = n.index > 0 ? `${SLEEP[g.steps[n.index - 1]]} ` : '';
      return voice.once(key, `${prev}${WAKE[n.role]}.`);
    }
    if (S.phase === 'day') {
      const last = g.steps.length ? `${SLEEP[g.steps[g.steps.length - 1]]} ` : '';
      return voice.once(key, `${last}Le jour se lève, tout le monde ouvre les yeux ! Vous avez ${S.settings.discussionSec / 60} minutes pour démasquer les loups.`);
    }
    if (S.phase === 'vote') return voice.once(key, 'Le débat est terminé. À vous de voter !');
    if (S.phase === 'results') {
      const r = g.result;
      const teams = ['village', 'loups', 'tanneur'].filter((t) => r.teams[t]);
      const head = teams.length ? `Victoire ${teams.map((t) => WIN_SAY[t]).join(' et ')} !` : 'Personne ne gagne !';
      const dead = r.dead.map((id) => nameOf(id));
      const deaths = dead.length ? `${dead.join(' et ')} ${dead.length > 1 ? 'sont morts' : 'est mort'}.` : "Personne n'est mort.";
      return voice.once(key, `${head} ${deaths}`);
    }
    return undefined;
  }

  function spectatorNote() {
    return '<p class="waiting">Tu regardes cette partie. Tu joueras à la prochaine.</p>';
  }

  function reveal() {
    const m = S.game.me;
    if (!m) return `<section class="stack"><h2>Distribution des cartes</h2>${spectatorNote()}</section>`;
    const inGame = S.players.filter((p) => S.game.players.includes(p.id));
    const ready = inGame.filter((p) => p.ready).length;
    return `<section class="reveal stack">
      <h2>Ta carte</h2>
      <p class="muted">Cache ton écran, puis touche la carte pour la voir.</p>
      <button class="flip ${ui.shown ? 'shown' : ''}" data-act="flip" aria-label="${ui.shown ? 'Cacher ma carte' : 'Voir ma carte'}">
        <span class="face back">${cardBack()}</span><span class="face front">${roleCard(m.role)}</span>
      </button>
      ${me().ready
        ? `<p class="waiting">Prêt. En attente des autres… ${ready} / ${inGame.length}</p>`
        : `<button class="btn block" data-act="ready" ${ui.shown || ui.seen ? '' : 'disabled'}>J'ai vu ma carte</button>`}
      ${isHost() ? '<button class="btn ghost block small" data-act="forceNight">Lancer la nuit sans attendre</button>' : ''}
    </section>`;
  }

  const timerBar = (withText = true) => (S.phaseEndsAt
    ? `<div class="tbar" data-ends="${S.phaseEndsAt}" data-start="${S.phaseStartedAt}"><i></i></div>${withText ? `<p class="tleft" data-left="${S.phaseEndsAt}"></p>` : ''}`
    : '');

  const infoList = (m) => (m.info.length ? `<ul class="info">${m.info.map((t) => `<li>${frText(t)}</li>`).join('')}</ul>` : '');

  function night() {
    const n = S.game.night;
    const m = S.game.me;
    const mine = m && n.role && m.role === n.role;
    let body;
    if (!n.role) body = '<p class="lead">Posez vos téléphones, fermez les yeux…<br>La nuit tombe sur le village.</p>';
    else if (mine) body = actionPanel(m);
    else body = '<p class="muted">Garde les yeux fermés.<br>Fais semblant de toucher ton écran pour ne rien trahir.</p>';
    return `<section class="night">
      <div class="moon" aria-hidden="true"></div>
      <p class="kicker">${n.role ? `Réveil ${n.index + 1} sur ${n.total}` : 'La nuit'}</p>
      <h2>${n.role ? WAKE[n.role] : 'La nuit tombe'}</h2>
      ${timerBar()}
      ${voice.supported && voice.enabled() ? '<p class="muted small">Narration à voix haute sur ce téléphone.</p>' : ''}
      <div class="nbody">${body}</div>
    </section>`;
  }

  function actionPanel(m) {
    const a = m.action;
    if (!a) {
      return `<div class="mine"><p class="kicker you">C'est ton tour</p>${infoList(m) || '<p>Rien à faire cette fois.</p>'}<p class="muted small">Ferme les yeux quand tu as lu.</p></div>`;
    }
    const others = S.game.players.filter((id) => id !== S.you);
    const P = (id) => target(`p:${id}`, esc(nameOf(id)), 'joueur');
    const C = (i) => target(`c:${i}`, CENTER[i], 'centre');
    const centers = `<div class="targets three">${[0, 1, 2].map(C).join('')}</div>`;
    const players = `<div class="targets">${others.map(P).join('')}</div>`;
    const panels = {
      peekCenter: ['Regarde une carte du centre', centers, true],
      seer: ["Regarde la carte d'un joueur…", `${players}<p class="muted small">… ou deux cartes du centre</p>${centers}`, true],
      rob: ["Vole la carte d'un joueur", players, true],
      swap: ['Échange les cartes de deux joueurs', players, true],
      drunk: ['Prends une carte du centre, sans la regarder', centers, false],
    };
    const [title, html, canSkip] = panels[a];
    return `<div class="mine"><p class="kicker you">C'est ton tour</p>${infoList(m)}<h3>${title}</h3>${html}
      <div class="row"><button class="btn grow" data-act="confirm" ${canConfirm(a) ? '' : 'disabled'}>Valider</button>
      ${canSkip ? '<button class="btn ghost" data-act="skip">Passer</button>' : ''}</div></div>`;
  }

  const target = (key, label, kind) => `<button class="target ${ui.sel.includes(key) ? 'on' : ''}" data-act="pick" data-key="${esc(key)}" aria-pressed="${ui.sel.includes(key)}"><span class="tk">${kind}</span>${label}</button>`;

  function canConfirm(a) {
    const s = ui.sel;
    if (a === 'seer') return (s.length === 1 && s[0].startsWith('p:')) || (s.length === 2 && s.every((k) => k.startsWith('c:')));
    if (a === 'swap') return s.length === 2;
    return s.length === 1;
  }

  function day() {
    const m = S.game.me;
    const counts = {};
    for (const r of S.game.deck) counts[r] = (counts[r] || 0) + 1;
    return `<section class="stack center">
      <p class="kicker">Le jour se lève</p>
      <h2>Débattez, puis votez</h2>
      <div class="clock" data-ends="${S.phaseEndsAt}">${fmt(S.phaseEndsAt - serverNow())}</div>
      ${timerBar(false)}
      ${m ? recap(m) : spectatorNote()}
      <div class="section" style="text-align:start"><h3>Cartes en jeu</h3>
        <div class="deck">${META.order.filter((r) => counts[r]).map((r) => chip(r, counts[r])).join('')}</div>
        <p class="muted small">Trois de ces cartes dorment au centre.</p></div>
      ${isHost() ? '<button class="btn block" data-act="endDiscussion">Passer au vote maintenant</button>' : ''}
    </section>`;
  }

  function recap(m) {
    if (!ui.shown) return '<button class="peek" data-act="flip">Revoir ma carte et ce que j\'ai appris</button>';
    const R = role(m.role);
    return `<div class="recap" style="text-align:start">
      <div class="mini" data-team="${R.team}">${icon(m.role)}<div><p class="muted small">Ta carte au départ</p><b>${esc(R.name)}</b></div></div>
      ${m.info.length ? `<p class="muted small">Cette nuit</p>${infoList(m)}` : "<p class=\"muted small\">Tu n'as rien appris cette nuit.</p>"}
      <p class="muted small">Ta carte a peut-être changé pendant la nuit.</p>
      <button class="btn ghost small" data-act="flip">Cacher</button>
    </div>`;
  }

  function vote() {
    const m = S.game.me;
    const voters = S.players.filter((p) => S.game.players.includes(p.id));
    const done = voters.filter((p) => p.voted).length;
    const grid = m
      ? `<div class="targets vote">${S.game.players.filter((id) => id !== S.you).map((id) => `<button class="target ${m.vote === id ? 'on' : ''}" data-act="vote" data-id="${esc(id)}" aria-pressed="${m.vote === id}">${m.vote === id ? '<span class="tk">ton vote</span>' : ''}${esc(nameOf(id))}</button>`).join('')}</div>
         <p class="muted small center">${m.vote ? "Tu peux encore changer d'avis." : 'Touche le joueur que tu veux éliminer.'}</p>`
      : spectatorNote();
    return `<section class="stack">
      <p class="kicker center">Plus un mot !</p>
      <h2 class="center">Qui doit mourir ?</h2>
      ${timerBar()}
      ${grid}
      <p class="center"><b>${done} / ${voters.length}</b> ont voté</p>
      ${isHost() ? '<button class="btn ghost block small" data-act="closeVote">Clore le vote maintenant</button>' : ''}
    </section>`;
  }

  function results() {
    const r = S.game.result;
    const m = S.game.me;
    const winners = ['village', 'loups', 'tanneur'].filter((t) => r.teams[t]);
    const DE = { village: 'du village', loups: 'des <span class="nowrap">loups-garous</span>', tanneur: 'du Tanneur' };
    const headline = winners.length ? `Victoire ${winners.map((t) => DE[t]).join(' et ')}` : 'Personne ne gagne';
    const deadNames = r.dead.map((id) => esc(nameOf(id))).join(', ');
    const pill = (x) => chip(x);
    const rows = r.cards.map((c) => {
      const dead = r.dead.includes(c.id);
      const won = r.winners.includes(c.id);
      const votedFor = r.votes[c.id];
      return `<li class="rv ${dead ? 'dead' : ''}">
        <div class="spread"><b>${esc(nameOf(c.id))}${c.id === S.you ? ' <span class="tag you">toi</span>' : ''}</b><span class="${won ? 'win' : 'lose'}">${won ? 'gagne' : 'perd'}</span></div>
        <div class="roles">${pill(c.original)}${c.original !== c.final ? `<span class="arrow">→</span>${pill(c.final)}` : ''}</div>
        <p class="muted small">${r.tally[c.id]} voix · ${votedFor ? `a voté contre ${esc(nameOf(votedFor))}` : "n'a pas voté"}${dead ? ' · <b class="died">mort</b>' : ''}</p>
      </li>`;
    }).join('');
    const centers = [0, 1, 2].map((i) => `<div><b>${CENTER[i]}</b>${icon(r.center.final[i])}${esc(role(r.center.final[i]).name)}${r.center.original[i] !== r.center.final[i] ? `<span class="muted">au départ : ${esc(role(r.center.original[i]).name)}</span>` : ''}</div>`).join('');
    return `<section class="stack">
      <div class="banner" data-team="${winners[0] || ''}">
        <h2>${headline}</h2>
        ${m ? `<p class="outcome">${r.winners.includes(S.you) ? 'Tu as gagné !' : 'Tu as perdu.'}</p>` : ''}
        <p>${r.dead.length ? `${r.dead.length > 1 ? 'Morts' : 'Mort'} : ${deadNames}` : "Personne n'est mort."}</p>
      </div>
      ${isHost() ? '<button class="btn block" data-act="reset">Nouvelle partie</button>' : '<p class="waiting">L\'hôte peut relancer une partie.</p>'}
      ${resultExtras()}
      <div class="section"><div class="spread"><h3>Classement de la soirée</h3><span class="muted small">victoires / parties</span></div>${scoreboard(r.winners)}</div>
      <div class="section"><h3>Les cartes</h3><p class="muted small">Carte de départ → carte finale.</p><ul class="rvlist">${rows}</ul></div>
      <div class="section"><h3>Le centre</h3><div class="centers">${centers}</div></div>
      <div class="section"><h3>Ce qui s'est passé cette nuit</h3><ol class="log">${r.log.map((t) => `<li>${frText(t)}</li>`).join('') || '<li>Une nuit bien calme.</li>'}</ol></div>
    </section>`;
  }

  function screen() {
    switch (S.phase) {
      case 'lobby': return lobby();
      case 'reveal': return reveal();
      case 'night': return night();
      case 'day': return day();
      case 'vote': return vote();
      case 'results': return results();
      default: return '';
    }
  }

  function render() {
    if (!META) return;
    const keep = {};
    app.querySelectorAll('input[id]').forEach((el) => { keep[el.id] = el.value; });
    const focused = document.activeElement?.id;
    app.innerHTML = S
      ? `<header class="bar"><span class="brand"><i class="mark" aria-hidden="true"></i>Minuit</span><span class="code-chip">${esc(S.code)}</span>
          <button class="btn ghost small" data-act="sheet">Rôles</button>
          <button class="btn ghost small" data-act="leave">${ui.leaveArmed ? 'Sûr ?' : 'Quitter'}</button></header>${screen()}`
      : home();
    for (const [id, value] of Object.entries(keep)) { const el = document.getElementById(id); if (el) el.value = value; }
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
    if (ui.sheet) renderSheet();
    tick();
  }

  function renderSheet() {
    const inPlay = S?.game ? S.game.deck : S ? Object.keys(S.roles).filter((r) => S.roles[r]) : META.order;
    const list = [...META.night, ...META.order.filter((r) => !META.night.includes(r))].filter((r) => inPlay.includes(r));
    sheetEl.innerHTML = `<div class="sheet-body" role="dialog" aria-modal="true" aria-labelledby="sheet-t">
      <div class="spread"><h2 id="sheet-t">Les rôles</h2><button class="btn ghost small" data-act="closeSheet">Fermer</button></div>
      ${S ? `<div class="setting"><span>Narrateur vocal</span>${voiceBlock()}</div>` : ''}
      <p class="muted small">${S?.game ? 'Ceux de cette partie, ' : ''}dans l'ordre de réveil.</p>
      <ul class="sheet-list">${list.map((r) => `<li data-team="${role(r).team}">${icon(r)}<div><b>${esc(role(r).name)}</b><p>${esc(role(r).desc)}</p></div></li>`).join('')}</ul>
      ${rulesBlock(true)}</div>`;
    sheetEl.hidden = false;
  }

  function closeSheet() {
    ui.sheet = false;
    sheetEl.hidden = true;
    sheetEl.innerHTML = '';
  }

  // Comptes à rebours : mis à jour sans re-rendu.
  function tick() {
    const now = serverNow();
    for (const el of app.querySelectorAll('[data-ends]')) {
      const ends = Number(el.dataset.ends);
      const left = Math.max(0, ends - now);
      if (el.classList.contains('tbar')) {
        const total = Math.max(1, ends - Number(el.dataset.start));
        el.firstElementChild.style.width = `${(left / total) * 100}%`;
      } else {
        el.textContent = fmt(left);
      }
    }
    for (const el of app.querySelectorAll('[data-left]')) el.textContent = fmt(Math.max(0, Number(el.dataset.left) - now));
    if (S?.phase === 'day' && S.phaseEndsAt) {
      const left = S.phaseEndsAt - now;
      if (left <= 30000 && left > 20000) voice.once(`warn:${S.phaseStartedAt}`, 'Plus que trente secondes de débat !');
    }
  }
  setInterval(tick, 250);

  // ---------- actions ----------
  function readName() {
    const el = document.getElementById('name-in');
    const v = el?.value.trim();
    if (!v) { toast('Choisis un pseudo.'); el?.focus(); }
    return v;
  }

  function enterRoom(res, name) {
    session.set({ code: res.code, token: res.token, name });
    LS.set('minuit.name', name);
    if (location.pathname !== `/r/${res.code}`) history.replaceState(null, '', `/r/${res.code}`);
  }

  async function doCreate() {
    const name = readName();
    if (!name) return;
    const r = await send('room:create', { name });
    if (r.ok) { enterRoom(r, name); track('room_created'); }
  }

  async function doJoin(codeArg) {
    const name = readName();
    if (!name) return;
    const code = (codeArg || document.getElementById('code-in')?.value || '').trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return toast('Entre le code à 4 lettres.');
    const s = session.get();
    const r = await send('room:join', { code, name, token: s?.code === code ? s.token : undefined });
    if (r.ok) { enterRoom(r, name); track('player_joined', { via: codeArg ? 'invite' : 'code' }); }
  }

  async function rejoin(s, quiet) {
    const r = await send('room:join', { code: s.code, name: s.name, token: s.token }, { silent: true });
    if (r.ok) return session.set({ ...s, token: r.token });
    if (r.error.code === 'ROOM_NOT_FOUND') {
      session.clear();
      S = null;
      history.replaceState(null, '', PATH_CODE === s.code ? '/' : location.pathname);
      if (!quiet) toast("Cette partie n'existe plus.");
      render();
    }
  }

  function backHome() {
    session.clear();
    S = null;
    ui.leaveArmed = false;
    history.replaceState(null, '', '/');
    render();
  }

  async function share() {
    const url = inviteUrl();
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Minuit au Village', text: `Rejoins ma partie de loup-garou (code ${S.code})`, url });
        track('invite_shared', { method: 'share' });
        return;
      }
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(url);
      track('invite_shared', { method: 'copy' });
      toast('Lien copié !');
    } catch {
      toast(url);
    }
  }

  function pick(key) {
    const a = S.game.me.action;
    const had = ui.sel.includes(key);
    if (a === 'seer') {
      if (key.startsWith('p:')) ui.sel = had ? [] : [key];
      else ui.sel = (had ? ui.sel.filter((k) => k !== key) : [...ui.sel, key]).filter((k) => k.startsWith('c:')).slice(-2);
    } else if (a === 'swap') {
      ui.sel = (had ? ui.sel.filter((k) => k !== key) : [...ui.sel, key]).slice(-2);
    } else {
      ui.sel = had ? [] : [key];
    }
    render();
  }

  function buildAction(a) {
    const ids = ui.sel.filter((k) => k.startsWith('p:')).map((k) => k.slice(2));
    const cs = ui.sel.filter((k) => k.startsWith('c:')).map((k) => Number(k.slice(2)));
    if (a === 'seer') return ids.length ? { player: ids[0] } : { center: cs };
    if (a === 'rob') return { player: ids[0] };
    if (a === 'swap') return { players: ids };
    return { center: cs[0] };
  }

  const handlers = {
    create: () => doCreate(),
    join: (b) => doJoin(b.dataset.code),
    resume: () => rejoin(session.get(), false),
    share: () => share(),
    sheet: () => { ui.sheet = true; renderSheet(); },
    leave: async () => {
      if (!ui.leaveArmed) {
        ui.leaveArmed = true;
        render();
        setTimeout(() => { if (ui.leaveArmed) { ui.leaveArmed = false; if (S) render(); } }, 3000);
        return;
      }
      await send('room:leave');
      backHome();
    },
    kick: (b) => send('lobby:kick', { playerId: b.dataset.id }),
    role: (b) => {
      const r = b.dataset.role;
      const next = { ...S.roles, [r]: Math.max(0, (S.roles[r] || 0) + Number(b.dataset.d)) };
      send('lobby:setRoles', { roles: next });
    },
    autoRoles: () => send('lobby:autoRoles'),
    setting: (b) => send('lobby:setSettings', { settings: { [b.dataset.key]: Number(b.dataset.v) } }),
    start: () => send('game:start'),
    flip: () => { ui.shown = !ui.shown; if (ui.shown) ui.seen = true; render(); },
    ready: () => send('game:ready'),
    forceNight: () => send('game:forceNight'),
    pick: (b) => pick(b.dataset.key),
    confirm: () => { const a = S.game.me.action; if (canConfirm(a)) send('night:action', { action: buildAction(a) }); },
    skip: () => send('night:action', { action: { skip: true } }),
    endDiscussion: () => send('day:endDiscussion'),
    vote: (b) => send('vote:cast', { playerId: b.dataset.id }),
    closeVote: () => send('vote:close'),
    reset: () => send('game:reset'),
    resetScores: () => send('scores:reset'),
    voiceToggle: () => {
      voice.set(!voice.enabled());
      if (voice.enabled()) voice.speak('Narrateur activé.', { now: true });
      render();
    },
    voiceTest: () => {
      if (!voice.enabled()) voice.set(true);
      toast('Test de la voix…');
      voice.speak('Bienvenue à Minuit au Village. La nuit va bientôt tomber.', {
        now: true,
        onResult: (ok) => {
          if (!ok) toast('Aucun son : monte le volume, désactive le mode silencieux, ou ouvre le lien dans Safari ou Chrome (pas dans WhatsApp).');
        },
      });
      render();
    },
  };

  app.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    e.preventDefault();
    handlers[b.dataset.act]?.(b);
  });
  app.addEventListener('submit', (e) => {
    e.preventDefault();
    if (PATH_CODE) doJoin(PATH_CODE);
    else if (document.getElementById('code-in')?.value.trim()) doJoin();
    else doCreate();
  });
  sheetEl.addEventListener('click', (e) => {
    if (e.target === sheetEl || e.target.closest('[data-act=closeSheet]')) return closeSheet();
    const b = e.target.closest('[data-act=voiceToggle], [data-act=voiceTest]');
    if (b) handlers[b.dataset.act](b);
    return undefined;
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.sheet) closeSheet(); });

  // Écran allumé pendant la partie (si le navigateur le permet).
  let wakeLock = null;
  async function keepAwake() {
    if (wakeLock || !S || S.phase === 'lobby' || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* refusé : sans gravité */ }
  }
  document.addEventListener('click', keepAwake);
  // Après les boutons (phase de bouillonnement) : si un bouton a déjà fait parler, rien à débloquer.
  document.addEventListener('click', () => voice.unlock());
  document.addEventListener('visibilitychange', keepAwake);

  // ---------- temps réel ----------
  let connTimer = null;
  socket.on('connect', () => {
    clearTimeout(connTimer);
    connEl.hidden = true;
    const s = session.get();
    if (s && (S || s.code === PATH_CODE)) rejoin(s, !S);
  });
  socket.on('disconnect', () => {
    clearTimeout(connTimer);
    connTimer = setTimeout(() => { if (S) connEl.hidden = false; }, 1500);
  });

  socket.on('state', (st) => {
    clockOffset = st.now - Date.now();
    const prev = S;
    S = st;
    trackPhase(prev, st);
    if (!prev || prev.phase !== st.phase) {
      ui.shown = false;
      ui.seen = false;
      ui.sel = [];
      ui.leaveArmed = false;
      window.scrollTo(0, 0);
    }
    const key = st.game?.night ? `${st.game.night.index}` : '';
    if (key !== ui.stepKey) {
      ui.stepKey = key;
      ui.sel = [];
      if (st.game?.me && st.game.night?.role === st.game.me.role) navigator.vibrate?.([120, 80, 120]);
    }
    render();
    narrate();
  });

  socket.on('kicked', () => {
    toast("L'hôte t'a retiré de la partie.");
    backHome();
  });

  fetch('/api/roles')
    .then((r) => r.json())
    .then((data) => { META = data; render(); })
    .catch(() => { app.innerHTML = '<p class="boot">Impossible de charger le jeu. Recharge la page.</p>'; });
})();
