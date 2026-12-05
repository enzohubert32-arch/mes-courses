// Mes courses — app web qui lit tes courses COROS via Strava.
// Tout reste dans le navigateur de ton iPhone : identifiants Strava, jetons et courses.
'use strict';

const STRAVA = 'https://www.strava.com';
const RUN_TYPES = new Set(['Run', 'TrailRun', 'VirtualRun']);
const KEYS = { config: 'mc.config', tokens: 'mc.tokens', runs: 'mc.runs', details: 'mc.details', demo: 'mc.demo', lastSync: 'mc.lastSync' };

// ---------- Stockage local ----------
const store = {
  get(key, fallback = null) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
  },
  set(key, value) { localStorage.setItem(key, JSON.stringify(value)); },
  del(key) { localStorage.removeItem(key); },
};

// ---------- Mise en forme (français) ----------
const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const pad = (n) => String(n).padStart(2, '0');
const num = (x, d = 1) => x.toFixed(d).replace('.', ',');

function fmtPace(secPerKm) {
  if (!isFinite(secPerKm) || secPerKm <= 0) return '–';
  const t = Math.round(secPerKm);
  return `${Math.floor(t / 60)}'${pad(t % 60)}"/km`;
}
function fmtDuration(sec) {
  const t = Math.round(sec);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h > 0 ? `${h}h${pad(m)}'${pad(s)}"` : `${m}'${pad(s)}"`;
}
const fmtKm = (km, d = 2) => `${num(km, d)} km`;
const fmtDate = (d) => `${JOURS[d.getDay()]} ${d.getDate()} ${MOIS[d.getMonth()]} ${d.getFullYear()} · ${pad(d.getHours())}h${pad(d.getMinutes())}`;
const fmtShort = (d) => `${d.getDate()} ${MOIS[d.getMonth()]}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- Courses ----------
// Strava donne la date locale sous forme "2026-12-05T08:30:00Z" (le Z est trompeur) : on la lit comme heure locale.
const localDate = (s) => new Date(String(s).replace(/Z$/, ''));

function toRun(a) {
  const km = a.distance / 1000;
  return {
    id: a.id,
    name: a.name,
    start: a.start_date_local,
    km,
    sec: a.moving_time,
    elapsed: a.elapsed_time,
    pace: km > 0 ? a.moving_time / km : 0,
    hr: a.average_heartrate || null,
    hrMax: a.max_heartrate || null,
    elev: a.total_elevation_gain || 0,
    poly: a.map?.summary_polyline || '',
    type: a.sport_type || a.type,
  };
}
const runDate = (r) => localDate(r.start);

// ---------- Statistiques ----------
function startOfWeek(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // lundi
  return x;
}
function totals(runs, from) {
  const list = runs.filter((r) => runDate(r) >= from);
  return { count: list.length, km: list.reduce((a, r) => a + r.km, 0), sec: list.reduce((a, r) => a + r.sec, 0) };
}
function weekly(runs, weeks = 12) {
  const cur = startOfWeek(new Date());
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const from = new Date(cur); from.setDate(cur.getDate() - i * 7);
    const to = new Date(from); to.setDate(from.getDate() + 7);
    const list = runs.filter((r) => { const d = runDate(r); return d >= from && d < to; });
    const km = list.reduce((a, r) => a + r.km, 0), sec = list.reduce((a, r) => a + r.sec, 0);
    out.push({ from, km, pace: km > 0 ? sec / km : 0, count: list.length });
  }
  return out;
}
const bestOver = (runs, minKm) => runs.filter((r) => r.km >= minKm && r.pace > 0).sort((a, b) => a.pace - b.pace)[0];
const longest = (runs) => [...runs].sort((a, b) => b.km - a.km)[0];

// ---------- Strava ----------
const redirectUri = () => location.origin + location.pathname;

function authorizeUrl(clientId) {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    approval_prompt: 'auto',
    scope: 'read,activity:read_all',
  });
  return `${STRAVA}/oauth/authorize?${p}`;
}

async function tokenRequest(params) {
  const cfg = store.get(KEYS.config);
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params });
  const res = await fetch(`${STRAVA}/oauth/token`, { method: 'POST', body });
  if (!res.ok) throw new Error(`Strava a refusé la connexion (${res.status}). Vérifie le Client ID et le Client Secret.`);
  const t = await res.json();
  store.set(KEYS.tokens, { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at });
}

async function accessToken() {
  const t = store.get(KEYS.tokens);
  if (!t) throw new Error('Pas connecté à Strava.');
  if (t.expires_at - 120 > Date.now() / 1000) return t.access_token;
  await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
  return store.get(KEYS.tokens).access_token;
}

async function api(path) {
  const res = await fetch(`${STRAVA}/api/v3${path}`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  if (res.status === 401) { store.del(KEYS.tokens); throw new Error('Connexion Strava expirée : reconnecte-toi dans les réglages.'); }
  if (res.status === 429) throw new Error('Strava limite le nombre de demandes : réessaie dans 15 minutes.');
  if (!res.ok) throw new Error(`Erreur Strava (${res.status}).`);
  return res.json();
}

// Récupère les nouvelles courses (ou tout l'historique si `full`).
async function sync(full = false) {
  let runs = full ? [] : store.get(KEYS.runs, []);
  const byId = new Map(runs.map((r) => [r.id, r]));
  // On repart d'un jour avant la dernière course connue, pour attraper les modifications récentes.
  let after = 0;
  if (runs.length) after = Math.floor(Math.max(...runs.map((r) => localDate(r.start).getTime())) / 1000) - 2 * 86400;
  for (let page = 1; page < 50; page++) {
    const list = await api(`/athlete/activities?per_page=200&page=${page}${after > 0 ? `&after=${after}` : ''}`);
    for (const a of list) {
      if (RUN_TYPES.has(a.sport_type || a.type)) byId.set(a.id, toRun(a));
    }
    if (list.length < 200) break;
  }
  runs = [...byId.values()].sort((a, b) => (a.start < b.start ? 1 : -1));
  store.set(KEYS.runs, runs);
  store.set(KEYS.lastSync, Date.now());
  return runs;
}

async function runDetail(id) {
  const cache = store.get(KEYS.details, {});
  if (cache[id]) return cache[id];
  const a = await api(`/activities/${id}`);
  const d = {
    calories: a.calories || null,
    splits: (a.splits_metric || []).map((s) => ({ km: s.distance / 1000, sec: s.moving_time, elev: s.elevation_difference })),
    best: (a.best_efforts || []).map((b) => ({ name: b.name, sec: b.moving_time, pr: b.pr_rank })),
  };
  cache[id] = d;
  store.set(KEYS.details, cache);
  return d;
}

// ---------- Tracé du parcours (sans carte, à partir du polyline Strava) ----------
function decodePolyline(str) {
  const pts = [];
  let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lng += delta;
    }
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}

function routeSvg(poly, size, stroke = 2) {
  if (!poly) return '';
  const pts = decodePolyline(poly);
  if (pts.length < 2) return '';
  const k = Math.cos((pts[0][0] * Math.PI) / 180);
  const xs = pts.map((p) => p[1] * k), ys = pts.map((p) => -p[0]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY) || 1;
  const m = stroke * 2, s = size - 2 * m;
  const ox = m + (s - ((maxX - minX) / span) * s) / 2, oy = m + (s - ((maxY - minY) / span) * s) / 2;
  const d = xs.map((x, j) => `${j ? 'L' : 'M'}${(ox + ((x - minX) / span) * s).toFixed(1)} ${(oy + ((ys[j] - minY) / span) * s).toFixed(1)}`).join('');
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${d}" fill="none" stroke="#FC5200" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

// ---------- Données d'exemple ----------
function demoRuns() {
  let seed = 7;
  const rand = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  const now = new Date();
  const names = ['Footing du matin', 'Sortie longue', 'Fractionné', 'Course du soir', 'Footing récup'];
  const runs = [];
  for (let i = 0; i < 45; i++) {
    const d = new Date(now); d.setDate(now.getDate() - Math.round(i * 2.2)); d.setHours(7 + Math.round(rand() * 11), Math.round(rand() * 59), 0, 0);
    const long = i % 6 === 2;
    const km = long ? 14 + rand() * 7 : 5 + rand() * 6;
    const pace = 335 - (45 - i) * 0.7 + rand() * 25;
    // petit parcours en boucle autour de Saint-Étienne, pour l'aperçu
    const pts = [];
    for (let a = 0; a <= 40; a++) {
      const t = (a / 40) * Math.PI * 2, r = 0.01 * (1 + 0.3 * Math.sin(3 * t + i));
      pts.push([45.44 + r * Math.sin(t), 4.39 + 1.4 * r * Math.cos(t)]);
    }
    runs.push({
      id: `demo-${i}`, name: long ? names[1] : names[(i * 7) % 5 === 1 ? 0 : (i * 7) % 5], start: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00Z`,
      km, sec: km * pace, elapsed: km * pace + 60, pace, hr: 140 + Math.round(rand() * 20), hrMax: 168 + Math.round(rand() * 12),
      elev: Math.round(km * (4 + rand() * 10)), poly: encodePolyline(pts), type: 'Run',
    });
  }
  return runs;
}
function encodePolyline(pts) {
  let out = '', pLat = 0, pLng = 0;
  const enc = (v) => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, ln] of pts) { const a = Math.round(la * 1e5), b = Math.round(ln * 1e5); out += enc(a - pLat) + enc(b - pLng); pLat = a; pLng = b; }
  return out;
}
function demoDetail(run) {
  const n = Math.floor(run.km);
  const splits = Array.from({ length: n }, (_, i) => ({ km: 1, sec: run.pace * (1.04 - 0.08 * Math.sin(i / 2)) }));
  return { calories: Math.round(run.km * 65), splits, best: [{ name: '1K', sec: run.pace * 0.92 }, { name: '5K', sec: run.pace * 5 * 0.97 }] };
}

// ---------- Interface ----------
const $ = (sel) => document.querySelector(sel);
const state = { tab: 'courses', runs: [] };
const isDemo = () => store.get(KEYS.demo) === true;
const isConnected = () => !!store.get(KEYS.tokens);

function setStatus(text, error = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('error', error);
}

function render() {
  const ready = isDemo() || isConnected();
  $('#tabs').hidden = !ready;
  $('#btn-settings').hidden = !ready;
  if (!ready) return renderSetup();
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  if (state.tab === 'courses') renderRuns(); else renderProgress();
}

function statsBlock(r) {
  return `<div class="stats3">
    <div class="stat"><div class="l">Distance</div><div class="v">${fmtKm(r.km)}</div></div>
    <div class="stat"><div class="l">Allure</div><div class="v">${fmtPace(r.pace)}</div></div>
    <div class="stat"><div class="l">Durée</div><div class="v">${fmtDuration(r.sec)}</div></div>
  </div>`;
}

function renderRuns() {
  const runs = state.runs;
  if (!runs.length) {
    $('#view').innerHTML = `<p class="empty">Aucune course pour l'instant.<br>Vérifie que l'app COROS envoie bien tes activités vers Strava (Profil › Applications tierces › Strava).</p>`;
    return;
  }
  $('#view').innerHTML = runs.map((r) => `
    <button class="card run" data-id="${esc(r.id)}">
      <div class="date">${fmtDate(runDate(r))}</div>
      <div class="name">${esc(r.name)}</div>
      <div class="run-line">${routeSvg(r.poly, 48, 2)}${statsBlock(r)}</div>
    </button>`).join('');
}

function barChart(bars, { invert = false } = {}) {
  const W = 320, H = 150, top = 16, bottom = 18, gap = 4;
  const vals = bars.map((b) => b.value).filter((v) => v > 0);
  const max = Math.max(0, ...vals), min = vals.length ? Math.min(...vals) : 0;
  const scale = (v) => (v <= 0 || max <= 0 ? 0 : !invert ? v / max : max === min ? 1 : 0.35 + 0.65 * ((max - v) / (max - min)));
  const bw = (W - gap * (bars.length - 1)) / bars.length, ch = H - top - bottom, last = bars.length - 1;
  let svg = '';
  bars.forEach((b, i) => {
    const h = b.value > 0 ? Math.max(3, scale(b.value) * ch) : 0;
    const x = i * (bw + gap), y = top + ch - h;
    svg += `<rect class="bar${i === last ? ' now' : ''}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>`;
    if (i % 3 === last % 3) svg += `<text x="${(i === last ? x + bw : x + bw / 2).toFixed(1)}" y="${H - 4}" text-anchor="${i === last ? 'end' : 'middle'}">${esc(b.label)}</text>`;
    if (i === last && b.value > 0) svg += `<text class="val" x="${Math.min(x + bw / 2, W - 30).toFixed(1)}" y="${(y - 4).toFixed(1)}" text-anchor="middle">${esc(b.display)}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${svg}</svg>`;
}

function renderProgress() {
  const runs = state.runs, now = new Date();
  const totalCard = (title, t) => `<div class="card"><div class="t">${title}</div><div class="big">${num(t.km)}</div><div class="muted">km</div>
    <div class="muted" style="margin-top:6px">${t.count} course${t.count > 1 ? 's' : ''}</div><div class="muted">${fmtDuration(t.sec)}</div></div>`;
  const weeks = weekly(runs, 12);
  const rec = (label, r, km) => `<div class="rec"><div class="l">${label}</div><div class="v">${r ? `${fmtPace(r.pace)} · ≈ ${fmtDuration(r.pace * km)} · ${fmtShort(runDate(r))}` : 'Pas encore de course assez longue'}</div></div>`;
  const far = longest(runs);
  $('#view').innerHTML = `
    <div class="totals">
      ${totalCard('Cette semaine', totals(runs, startOfWeek(now)))}
      ${totalCard('Ce mois', totals(runs, new Date(now.getFullYear(), now.getMonth(), 1)))}
      ${totalCard(String(now.getFullYear()), totals(runs, new Date(now.getFullYear(), 0, 1)))}
    </div>
    <div class="card"><h2>Kilomètres par semaine</h2><p class="sub">12 dernières semaines, la semaine en cours en orange</p>
      ${barChart(weeks.map((w) => ({ label: fmtShort(w.from), value: w.km, display: fmtKm(w.km, 1) })))}</div>
    <div class="card"><h2>Allure moyenne par semaine</h2><p class="sub">Plus la barre est haute, plus tu es rapide</p>
      ${barChart(weeks.map((w) => ({ label: fmtShort(w.from), value: w.pace, display: fmtPace(w.pace) })), { invert: true })}</div>
    <div class="card"><h2>Records</h2>
      ${rec('Meilleure allure sur 5 km et plus', bestOver(runs, 5), 5)}
      ${rec('Meilleure allure sur 10 km et plus', bestOver(runs, 10), 10)}
      ${rec('Meilleure allure sur semi et plus', bestOver(runs, 21.1), 21.1)}
      <div class="rec"><div class="l">Plus longue course</div><div class="v">${far ? `${fmtKm(far.km)} · ${fmtShort(runDate(far))}` : '–'}</div></div>
      <p class="note">Temps estimés à partir de l'allure moyenne de toute la course. Tes vrais meilleurs temps (1 km, 5 km…) s'affichent dans le détail de chaque course.</p>
    </div>`;
}

async function openRun(id) {
  const r = state.runs.find((x) => String(x.id) === String(id));
  if (!r) return;
  const dlg = $('#detail');
  const speed = r.sec > 0 ? r.km / (r.sec / 3600) : 0;
  const cell = (l, v) => `<div class="stat"><div class="l">${l}</div><div class="v">${v}</div></div>`;
  dlg.innerHTML = `<div class="sheet">
    <div class="sheet-head"><h2>${esc(r.name)}</h2><button class="link-btn" data-close>Fermer</button></div>
    <div class="muted">${fmtDate(runDate(r))}</div>
    ${r.poly ? `<div class="card" style="display:flex;justify-content:center">${routeSvg(r.poly, 220, 3)}</div>` : ''}
    <div class="card grid2">
      ${cell('Distance', fmtKm(r.km))}${cell('Temps en mouvement', fmtDuration(r.sec))}
      ${cell('Allure moyenne', fmtPace(r.pace))}${cell('Vitesse moyenne', `${num(speed)} km/h`)}
      ${cell('FC moyenne', r.hr ? `${Math.round(r.hr)} bpm` : '–')}${cell('FC max', r.hrMax ? `${Math.round(r.hrMax)} bpm` : '–')}
      ${cell('Dénivelé +', `${Math.round(r.elev)} m`)}${cell('Calories', '<span id="cal">…</span>')}
    </div>
    <div id="more" class="muted">Chargement des temps au kilomètre…</div>
  </div>`;
  dlg.showModal();
  try {
    const d = isDemo() ? demoDetail(r) : await runDetail(r.id);
    const cal = $('#cal'); if (cal) cal.textContent = d.calories ? `${Math.round(d.calories)} kcal` : '–';
    const full = d.splits.filter((s) => s.km > 0.05);
    const paces = full.map((s) => s.sec / s.km);
    const fastest = Math.min(...paces), slowest = Math.max(...paces);
    const splitsHtml = full.length ? `<div class="card"><h2>Temps au kilomètre</h2><table class="splits">${full.map((s, i) => {
      const p = paces[i];
      const w = slowest === fastest ? 100 : 40 + 60 * ((slowest - p) / (slowest - fastest));
      return `<tr><td>${s.km < 0.95 ? num(s.km, 2) : i + 1}</td><td class="barcell"><div class="pbar" style="width:${w.toFixed(0)}%"></div></td><td>${fmtPace(p)}</td></tr>`;
    }).join('')}</table></div>` : '';
    const bestHtml = d.best.length ? `<div class="card"><h2>Meilleurs efforts</h2>${d.best.map((b) => `<div class="rec"><div class="l">${esc(b.name)}${b.pr === 1 ? ' · record personnel 🏅' : ''}</div><div class="v">${fmtDuration(b.sec)}</div></div>`).join('')}</div>` : '';
    const more = $('#more'); if (more) more.outerHTML = splitsHtml + bestHtml;
  } catch (e) {
    const more = $('#more'); if (more) more.textContent = e.message;
  }
}

function renderSetup(pastedCode = null) {
  const cfg = store.get(KEYS.config, {});
  const host = location.hostname || 'localhost';
  $('#view').innerHTML = `<div class="card setup">
    <h2>Relier tes courses COROS</h2>
    <p class="muted">L'app lit tes courses sur Strava, où l'app COROS les envoie automatiquement. À faire une seule fois :</p>
    <ol>
      <li>Dans l'app <b>COROS</b> : Profil › Applications tierces › <b>Strava</b> › connecter.</li>
      <li>Sur <a href="https://www.strava.com/settings/api" target="_blank" rel="noopener">strava.com/settings/api</a>, crée une « application » (gratuit). Nom : Mes courses. Site web : n'importe lequel. <b>Domaine du rappel d'autorisation</b> : <code>${esc(host)}</code></li>
      <li>Recopie ci-dessous le <b>Client ID</b> et le <b>Client Secret</b> affichés par Strava.</li>
    </ol>
    <form id="setup-form">
      <label for="cid">Client ID</label><input id="cid" inputmode="numeric" autocomplete="off" value="${esc(cfg.clientId || '')}" required>
      <label for="csec">Client Secret</label><input id="csec" type="password" autocomplete="off" value="${esc(cfg.clientSecret || '')}" required>
      ${pastedCode ? `<input type="hidden" id="pcode" value="${esc(pastedCode)}">` : ''}
      <button class="btn primary" type="submit">${pastedCode ? 'Terminer la connexion' : 'Se connecter à Strava'}</button>
    </form>
    <p class="note">Ces codes restent uniquement sur ce téléphone.</p>
    <button class="btn secondary" id="btn-demo">Voir un aperçu avec des données d'exemple</button>
  </div>`;
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    store.set(KEYS.config, { clientId: $('#cid').value.trim(), clientSecret: $('#csec').value.trim() });
    const code = $('#pcode')?.value;
    if (code) await finishLogin(code);
    else location.href = authorizeUrl($('#cid').value.trim());
  });
  $('#btn-demo').addEventListener('click', () => { store.set(KEYS.demo, true); start(); });
}

function openSettings() {
  const dlg = $('#detail');
  const last = store.get(KEYS.lastSync);
  dlg.innerHTML = `<div class="sheet">
    <div class="sheet-head"><h2>Réglages</h2><button class="link-btn" data-close>Fermer</button></div>
    <div class="card">
      <p class="muted">${isDemo() ? 'Tu regardes des données d\'exemple.' : `Connecté à Strava. ${state.runs.length} courses enregistrées.${last ? ` Dernière mise à jour : ${fmtDate(new Date(last))}.` : ''}`}</p>
      ${isDemo() ? `<button class="btn primary" id="s-real">Relier mes vraies courses</button>` : `
        <button class="btn secondary" id="s-full">Tout recharger depuis Strava</button>
        <button class="btn danger" id="s-logout">Se déconnecter de Strava</button>`}
    </div>
  </div>`;
  dlg.showModal();
  $('#s-real')?.addEventListener('click', () => { store.del(KEYS.demo); dlg.close(); start(); });
  $('#s-full')?.addEventListener('click', async () => { dlg.close(); await refresh(true); });
  $('#s-logout')?.addEventListener('click', () => {
    [KEYS.tokens, KEYS.runs, KEYS.details, KEYS.lastSync].forEach(store.del);
    dlg.close(); start();
  });
}

async function refresh(full = false) {
  if (isDemo()) { state.runs = demoRuns(); render(); return; }
  if (!isConnected()) return;
  setStatus('Mise à jour depuis Strava…');
  try {
    state.runs = await sync(full);
    setStatus(`À jour · ${state.runs.length} courses`);
  } catch (e) {
    setStatus(e.message, true);
  }
  render();
}

async function finishLogin(code) {
  setStatus('Connexion à Strava…');
  try {
    await tokenRequest({ code, grant_type: 'authorization_code' });
    store.del(KEYS.demo);
    await start();
  } catch (e) {
    setStatus(e.message, true);
    renderSetup();
  }
}

async function start() {
  state.runs = isDemo() ? demoRuns() : store.get(KEYS.runs, []);
  setStatus(isDemo() ? 'Aperçu avec des données d\'exemple' : '');
  render();
  if (!isDemo() && isConnected()) await refresh();
}

// ---------- Démarrage ----------
document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) { state.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const run = e.target.closest('.run');
  if (run) { openRun(run.dataset.id); return; }
  if (e.target.closest('[data-close]')) { $('#detail').close(); return; }
  if (e.target.closest('#btn-settings')) openSettings();
});
// Toucher en dehors de la fiche la ferme.
$('#detail').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// Mise à jour automatique : à chaque fois que tu rouvres l'app.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

(async function boot() {
  const q = new URLSearchParams(location.search);
  const code = q.get('code'), err = q.get('error');
  if (code || err) history.replaceState(null, '', location.pathname);
  if (err) { setStatus('Connexion Strava annulée.', true); return start(); }
  if (code) {
    if (!q.get('scope')?.includes('activity:read')) {
      setStatus('Coche bien « Voir les données de tes activités » lors de la connexion Strava.', true);
      return start();
    }
    // Sur iPhone, l'app installée et Safari n'ont pas toujours le même stockage :
    // si les codes Strava ne sont pas ici, on les redemande pour finir la connexion.
    if (!store.get(KEYS.config)?.clientSecret) { setStatus('Encore une étape : saisis tes codes Strava.'); return renderSetup(code); }
    return finishLogin(code);
  }
  start();
})();
