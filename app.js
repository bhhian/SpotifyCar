'use strict';
const SCOPES = [
  'streaming', 'user-read-email', 'user-read-private',
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'playlist-read-private', 'playlist-read-collaborative',
  'user-library-read', 'user-library-modify', 'user-read-recently-played'
].join(' ');
const REDIRECT = location.origin + location.pathname;
const DEFAULT_BG = '#191414';                 // Spotify black, used when artwork colour is unavailable
const MAX_ITEMS = 20;                         // Spotify guideline: never more than 20 items per content set
const OPEN_URL = 'https://open.spotify.com';
const PREMIUM_MSG = 'Spotify Premium lets you play any track, podcast episode or audiobook, ad-free and with better audio quality. Go to spotify.com/premium to try it for free.';
const $ = s => document.querySelector(s);
const CLIENT_ID = (window.CLIENT_ID || '').trim();
const CFG = window.PLAYLISTS || {};
const ls = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} },
};

/* ---------- auth (PKCE, no backend) ---------- */
const rand = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'[b % 66]).join('');
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function startLogin() {
  const cid = CLIENT_ID || $('#cid').value.trim() || ls.get('cid');
  if (!cid) return ($('#loginErr').textContent = 'Enter your client ID first.');
  ls.set('cid', cid);
  const verifier = rand(96);
  ls.set('verifier', verifier);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const p = new URLSearchParams({
    client_id: cid, response_type: 'code', redirect_uri: REDIRECT,
    scope: SCOPES, code_challenge_method: 'S256', code_challenge: challenge,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function tokenRequest(body) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID || ls.get('cid'), ...body }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || 'Token error');
  ls.set('access', j.access_token);
  ls.set('expires', String(Date.now() + j.expires_in * 1000));
  if (j.refresh_token) ls.set('refresh', j.refresh_token);
}

async function getToken() {
  if (Date.now() > Number(ls.get('expires') || 0) - 60000) {
    const refresh = ls.get('refresh');
    if (!refresh) throw new Error('Not logged in');
    await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
  }
  return ls.get('access');
}

function clearAuth() { ['access', 'refresh', 'expires', 'verifier', 'scopes'].forEach(ls.del); }
function logout() { clearAuth(); location.href = REDIRECT; }

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const r = await fetch('https://api.spotify.com/v1' + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
  });
  if (r.status === 401) { logout(); throw new Error('Session expired'); }
  if (r.status === 204 || r.status === 202) return null;
  // Player endpoints may answer with an empty or non-JSON body; never let parsing break a successful call.
  const text = await r.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!r.ok) throw new Error(j?.error?.message || (text && text.length < 120 ? text : 'Spotify error ' + r.status));
  return j;
}

let toastT;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const safe = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

/* ---------- player state ---------- */
let sdkDevice = null, sdkPlayer = null, state = null, stateAt = 0, activated = false, me = null, tab = 'now';
// Spotify no longer sends the plan field to every app: unknown is treated as Premium, and real restrictions come from the player state.
const isFree = () => ['free', 'open'].includes(me?.product);
const disallowed = k => !!state?.actions?.disallows?.[k];   // Spotify Free restrictions
const curPos = () => (state?.progress_ms || 0) + (state?.is_playing ? Date.now() - stateAt : 0);

function loadSDK() {
  window.onSpotifyWebPlaybackSDKReady = () => {
    sdkPlayer = new Spotify.Player({
      name: 'Car player',
      getOAuthToken: cb => getToken().then(cb),
      volume: 0.8,
    });
    sdkPlayer.addListener('ready', ({ device_id }) => { sdkDevice = device_id; preloadLiked(); });
    sdkPlayer.addListener('player_state_changed', () => refreshState());
    sdkPlayer.addListener('account_error', () => toast(PREMIUM_MSG, 9000));
    sdkPlayer.connect();
  };
  const s = document.createElement('script');
  s.src = 'https://sdk.scdn.co/spotify-player.js';
  document.head.appendChild(s);
}

// Browsers block audio until a tap; do this on first interaction.
document.addEventListener('pointerdown', () => {
  if (!activated && sdkPlayer) { sdkPlayer.activateElement?.(); activated = true; }
}, { capture: true });

async function refreshState() {
  try { state = await api('/me/player?additional_types=episode'); } catch { return; }
  stateAt = Date.now();
  renderNow();
}

// A previous launch's "Car player" can linger as Spotify's last-active device with a dead id; always use this launch's SDK device instead.
const staleSelf = () => !!(sdkDevice && state?.device && state.device.name === 'Car player' && state.device.id !== sdkDevice);
const activeDevice = () => staleSelf() ? sdkDevice : (state?.device?.id || sdkDevice);
const q = () => { const d = activeDevice(); return d ? '?device_id=' + d : ''; };
const qa = () => q().replace('?', '&');

async function startPlay(body, shuffle = false) {
  const dev = activeDevice();
  if (!dev) throw new Error('No device ready yet — wait a moment or open Spotify elsewhere');
  // Premium plays in order (Liked Songs: most recently liked first) unless shuffle is requested; Free is shuffle-only.
  const wantShuffle = shuffle || isFree();
  await api(`/me/player/shuffle?state=${wantShuffle}&device_id=` + dev, { method: 'PUT' }).catch(() => {});
  await api('/me/player/play?device_id=' + dev, { method: 'PUT', body: JSON.stringify(body) });
  if (!wantShuffle) setTimeout(() => api(`/me/player/shuffle?state=false&device_id=${dev}`, { method: 'PUT' }).catch(() => {}).then(refreshState), 900);
  setTab('now');
  setTimeout(refreshState, 700);
}

// Restricted controls show the Spotify Free upgrade message instead of acting.
const restricted = key => { if (disallowed(key)) { toast(PREMIUM_MSG, 9000); return true; } return false; };

const act = {
  toggle: safe(async () => {
    if (!state?.device || staleSelf()) {
      if (!sdkDevice) throw new Error('Pick a playlist to start');
      await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [sdkDevice], play: true }) });
    } else if (state.is_playing) {
      if (restricted('pausing')) return;
      await api('/me/player/pause' + q(), { method: 'PUT' }); state.is_playing = false;
    } else {
      if (restricted('resuming')) return;
      await api('/me/player/play' + q(), { method: 'PUT' }); state.is_playing = true;
    }
    renderNow(); setTimeout(refreshState, 500);
  }),
  next: safe(async () => {
    if (restricted('skipping_next')) return;
    await api('/me/player/next' + q(), { method: 'POST' }); setTimeout(refreshState, 600);
  }),
  prev: safe(async () => {
    if (restricted('skipping_prev')) return;
    await api('/me/player/previous' + q(), { method: 'POST' }); setTimeout(refreshState, 600);
  }),
  shuffle: safe(async () => {
    if (restricted('toggling_shuffle')) return;
    const on = !state?.shuffle_state;
    await api(`/me/player/shuffle?state=${on}` + qa(), { method: 'PUT' });
    if (state) state.shuffle_state = on; renderNow();
  }),
  seek: ms => safe(async () => {   // podcasts and audiobooks: ±15 seconds
    if (!state?.item || restricted('seeking')) return;
    const pos = Math.max(0, Math.min(state.item.duration_ms - 500, curPos() + ms));
    await api(`/me/player/seek?position_ms=${Math.round(pos)}` + qa(), { method: 'PUT' });
    state.progress_ms = pos; stateAt = Date.now(); renderNow();
  }),
};

/* ---------- liking (stored by Spotify only; nothing saved here) ---------- */
let likedId = null, liked = false;
const trackIds = it => [...new Set([it.id, it.linked_from?.id].filter(Boolean))];   // relinked tracks keep the saved id in linked_from
const trackUris = ids => encodeURIComponent(ids.map(i => 'spotify:track:' + i).join(','));
async function isSaved(it) {
  const ids = trackIds(it);
  let res;
  try { res = await api('/me/library/contains?uris=' + trackUris(ids)); }
  catch { res = await api('/me/tracks/contains?ids=' + ids.join(',')); }
  return Array.isArray(res) && res.some(Boolean);
}
async function setSaved(it, on) {
  const method = on ? 'PUT' : 'DELETE';
  const ids = on ? [it.linked_from?.id || it.id] : trackIds(it);
  try { await api('/me/library?uris=' + trackUris(ids), { method }); }
  catch { await api('/me/tracks?ids=' + ids.join(','), { method }); }
}
function setLikeIcon() {
  $('#likeImg').src = liked ? 'assets/liked.svg' : 'assets/like.svg';
  $('#like').setAttribute('aria-pressed', String(liked));
  $('#like').setAttribute('aria-label', liked ? 'Remove from Liked Songs' : 'Add to Liked Songs');
}
let likeKnown = false, likeBusy = null;
async function syncLike(it) {
  const btn = $('#like');
  if (!it || it.type !== 'track') { btn.classList.add('hidden'); likedId = null; likeKnown = false; return; }
  btn.classList.remove('hidden');
  const id = it.id;
  if ((likedId === id && likeKnown) || likeBusy === id) return;
  likedId = id; likeKnown = false; liked = false; setLikeIcon(); likeBusy = id;
  try {
    const v = await isSaved(it);
    if (likedId === id) { liked = v; likeKnown = true; }   // on failure likeKnown stays false and the next refresh retries
  } catch {}
  if (likeBusy === id) likeBusy = null;
  if (likedId === id) setLikeIcon();
}

/* ---------- artwork colour for playing view background ---------- */
const colorCache = {};
let npColor = DEFAULT_BG, lastArt = '';
function artColor(url) {
  return new Promise(res => {
    if (!url) return res(DEFAULT_BG);
    if (colorCache[url]) return res(colorCache[url]);
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 16;
        const x = c.getContext('2d'); x.drawImage(im, 0, 0, 16, 16);
        const d = x.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0, n = d.length / 4;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        r /= n; g /= n; b /= n;
        const lum = .2126 * r + .7152 * g + .0722 * b;
        const k = lum > 60 ? 60 / lum : 1;        // keep it dark so white text and logo stay legible
        colorCache[url] = `rgb(${r * k | 0},${g * k | 0},${b * k | 0})`;
      } catch { colorCache[url] = DEFAULT_BG; }  // canvas tainted → fallback
      res(colorCache[url]);
    };
    im.onerror = () => res(DEFAULT_BG);
    im.src = url;
  });
}
const applyBg = () => document.documentElement.style.setProperty('--bg', tab === 'now' ? npColor : DEFAULT_BG);
const updateLink = () => { $('#openSpotify').href = (tab === 'now' && state?.item?.external_urls?.spotify) || OPEN_URL; };

/* ---------- render now playing ---------- */
const imgOf = o => (o.images || o.album?.images || [])[0]?.url || '';
const thumbOf = o => { const im = o.images || o.album?.images || []; return (im[1] || im[0])?.url || ''; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setDis = (el, on) => { el.classList.toggle('disabled', on); el.setAttribute('aria-disabled', String(on)); };

function renderNow() {
  const it = state?.item;
  const isEp = it?.type === 'episode';
  // Metadata exactly as provided by Spotify. Episodes: title, then show name.
  $('#title').textContent = it?.name || 'Nothing playing';
  $('#artist').textContent = it ? (isEp ? (it.show?.name || '') : it.artists.map(a => a.name).join(', ')) : 'Pick something from Playlists';
  $('#sub').classList.add('hidden');
  const url = it ? imgOf(it) || (it.show && imgOf(it.show)) : '';
  if (url !== lastArt) {
    lastArt = url;
    $('#art').src = url || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
    npColor = DEFAULT_BG; applyBg();
    artColor(url).then(c => { if (lastArt === url) { npColor = c; applyBg(); } });
  }
  $('#playUse').setAttribute('href', state?.is_playing ? '#i-pause' : '#i-play');
  $('#shuffle').classList.toggle('on', !!state?.shuffle_state);
  $('#seekRow').classList.toggle('hidden', !isEp);
  setDis($('#prev'), disallowed('skipping_prev'));
  setDis($('#next'), disallowed('skipping_next'));
  setDis($('#shuffle'), disallowed('toggling_shuffle'));
  setDis($('#play'), disallowed(state?.is_playing ? 'pausing' : 'resuming'));
  setDis($('#back15'), disallowed('seeking')); setDis($('#fwd15'), disallowed('seeking'));
  syncLike(it); updateLink(); tickProgress();
}

const fmt = ms => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function tickProgress() {
  if (!state?.item) { $('#fill').style.width = '0'; $('#tCur').textContent = '0:00'; $('#tLeft').textContent = '-0:00'; return; }
  const pos = Math.min(curPos(), state.item.duration_ms), dur = state.item.duration_ms;
  $('#fill').style.width = (pos / dur * 100) + '%';
  $('#tCur').textContent = fmt(pos); $('#tLeft').textContent = '-' + fmt(dur - pos);
}

/* ---------- library views ---------- */
const spotifyLink = () => {
  const a = document.createElement('a');
  a.className = 'linkrow'; a.href = OPEN_URL; a.target = '_blank'; a.rel = 'noopener';
  a.textContent = 'OPEN SPOTIFY'; a.style.gridColumn = '1/-1';
  return a;
};

const DJ_URI = 'spotify:playlist:37i9dQZF1EYkqdzj48dyYq';
let specials = {};

function iconTile(label, icon, onClick) {
  const b = document.createElement('button');
  b.className = 'tile';
  b.innerHTML = `<div class="ticon"><svg class="ic"><use href="#i-${icon}"/></svg></div><div>${esc(label)}</div>`;
  b.onclick = safe(onClick);
  return b;
}

// Discover Weekly and Release Radar are per-account, so they must come from the user's own library (never from search).
async function allPlaylists() {
  const out = [];
  for (let o = 0; o < 500; o += 50) {
    const r = await api(`/me/playlists?limit=50&offset=${o}`);
    const items = (r?.items || []).filter(Boolean);
    out.push(...items);
    if (!r?.next || !items.length) break;
  }
  return out;
}
const findOwn = (list, name) => list.find(p => p.owner?.id === 'spotify' && p.name.toLowerCase() === name);

// Spotify hides personal playlists (Discover Weekly, Release Radar) from this app, so the user pastes each link once.
const linkKey = k => 'plink_' + k;
function parsePlaylist(txt) {
  const t = String(txt || '').trim();
  const m = t.match(/playlist[\/:]([A-Za-z0-9]{22})/) || t.match(/^([A-Za-z0-9]{22})$/);
  return m ? 'spotify:playlist:' + m[1] : null;
}
function askLink(label) {
  const t = prompt(`Paste the link to your ${label}.\nIn Spotify: open it, tap ⋯, Share, Copy link.`);
  if (t === null) return null;
  const u = parsePlaylist(t);
  if (!u) throw new Error('That doesn’t look like a Spotify playlist link');
  return u;
}
async function playSaved(uri) {
  try { await startPlay({ context_uri: uri }, isFree()); }
  catch (e) { throw new Error(e.message + ' (wrong link? Tap ⋯ then Reset playlist links)'); }
}

async function playDiscovery() {
  let uri = specials.dw?.uri || ls.get(linkKey('dw')) || CFG.dw;
  if (!uri) { uri = askLink('Discover Weekly'); if (!uri) return; ls.set(linkKey('dw'), uri); }
  await playSaved(uri);
}

async function playNewReleases() {
  let uri = specials.rr?.uri || ls.get(linkKey('rr')) || CFG.rr;
  if (!uri && !ls.get(linkKey('rr_skip'))) {
    uri = askLink('Release Radar (Cancel to see general new releases instead)');
    if (uri) ls.set(linkKey('rr'), uri); else ls.set(linkKey('rr_skip'), '1');
  }
  if (uri) return playSaved(uri);
  return loadNewReleases();
}

async function playDJ() {
  const uri = specials.dj?.uri || ls.get(linkKey('dj')) || DJ_URI;
  try { await startPlay({ context_uri: uri }, isFree()); }
  catch (e) {
    const u = askLink('DJ playlist');
    if (!u) throw e;
    ls.set(linkKey('dj'), u);
    await playSaved(u);
  }
}

async function loadNewReleases() {
  let items;
  try { items = (await api('/browse/new-releases?limit=' + MAX_ITEMS)).albums.items; }
  catch {   // browse endpoints are closed to newer Spotify apps; fall back to search for recent releases
    items = (await api('/search?type=album&limit=10&q=' + encodeURIComponent('tag:new'))).albums.items;
  }
  items = (items || []).filter(Boolean);
  if (!items.length) throw new Error('No new releases available');
  const grid = $('#playlistGrid');
  grid.innerHTML = '';
  grid.appendChild(iconTile('Back to playlists', 'back', loadPlaylists));
  items.slice(0, MAX_ITEMS - 1).forEach(a => {
    const b = document.createElement('button');
    b.className = 'tile';
    b.innerHTML = `<img loading="lazy" alt="" src="${esc(thumbOf(a))}"><div>${esc(a.name)}</div><div class="sub">${esc((a.artists || []).map(x => x.name).join(', '))}</div>`;
    b.onclick = safe(() => startPlay({ context_uri: a.uri }, isFree()));
    grid.appendChild(b);
  });
  grid.appendChild(spotifyLink());
  $('#v-playlists').scrollTop = 0;
}

// Liked Songs request body. Premium: newest saved first, in order. Free: shuffle-only collection context.
async function likedBody() {
  if (isFree()) {
    if (!me) me = await api('/me');
    return { body: { context_uri: `spotify:user:${me.id}:collection` }, shuffle: true };
  }
  const pages = await Promise.all([0, 50].map(o => api('/me/tracks?limit=50&offset=' + o)));
  const uris = pages.flatMap(p => p?.items || []).map(i => i.track?.uri).filter(u => u?.startsWith('spotify:track:'));
  if (!uris.length) throw new Error('No liked songs found');
  return { body: { uris }, shuffle: false };
}

// On launch, load Liked Songs into the player without leaving it playing (muted play, then pause).
// Skipped when something is already loaded, so it never interrupts playback from another device.
async function preloadLiked() {
  await refreshState();
  if (state?.item || !sdkDevice) return;
  try {
    const { body, shuffle } = await likedBody();
    await sdkPlayer.setVolume(0);
    await api('/me/player/play?device_id=' + sdkDevice, { method: 'PUT', body: JSON.stringify(body) });
    await api('/me/player/shuffle?state=' + shuffle + '&device_id=' + sdkDevice, { method: 'PUT' }).catch(() => {});
    await new Promise(r => setTimeout(r, 600));
    await api('/me/player/pause?device_id=' + sdkDevice, { method: 'PUT' });
  } catch {} finally {
    try { await sdkPlayer.setVolume(0.8); } catch {}
    refreshState();
  }
}

async function loadPlaylists() {
  const grid = $('#playlistGrid');
  const all = await allPlaylists();
  specials = { dj: findOwn(all, 'dj'), dw: findOwn(all, 'discover weekly'), rr: findOwn(all, 'release radar') };
  grid.innerHTML = '';
  grid.appendChild(iconTile('DJ', 'dj', playDJ));
  grid.appendChild(iconTile('Discovery', 'discover', playDiscovery));
  grid.appendChild(iconTile('New releases', 'disc', playNewReleases));
  const lk = document.createElement('button');
  lk.className = 'tile';
  lk.innerHTML = `<img alt="" src="assets/liked.svg" style="background:transparent;padding:18%"><div>Liked Songs</div>`;
  lk.onclick = safe(async () => { const b = await likedBody(); await startPlay(b.body, b.shuffle); });
  grid.appendChild(lk);
  all.filter(p => ![specials.dj, specials.dw, specials.rr].includes(p)).slice(0, MAX_ITEMS - 5).forEach(p => {
    const b = document.createElement('button');
    b.className = 'tile';
    b.innerHTML = `<img loading="lazy" alt="" src="${esc(thumbOf(p))}"><div>${esc(p.name)}</div>`;
    b.onclick = safe(() => startPlay({ context_uri: p.uri }, isFree()));
    grid.appendChild(b);
  });
  grid.appendChild(spotifyLink());
}

/* ---------- views: Now playing <-> Playlists (single corner button) ---------- */
function setTab(name) {
  tab = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'v-' + name));
  $('#plUse').setAttribute('href', name === 'now' ? '#i-list' : '#i-music');
  $('#plBtn').setAttribute('aria-label', name === 'now' ? 'Playlists' : 'Now playing');
  applyBg(); updateLink();
  if (name === 'playlists') safe(loadPlaylists)();
}

/* ---------- diagnostics ---------- */
const BUILD = '20261220-0855';
async function raw(path) {
  try {
    const r = await fetch('https://api.spotify.com/v1' + path, { headers: { Authorization: 'Bearer ' + await getToken() } });
    return { status: r.status, body: await r.text() };
  } catch (e) { return { status: 'ERR', body: String(e.message) }; }
}
async function runDiagnostics() {
  const L = [], add = (k, v) => L.push(k + ': ' + v), json = t => { try { return JSON.parse(t); } catch { return null; } };
  add('build', BUILD); add('url', location.href);
  add('account', `${me?.product ?? 'unknown'} / ${me?.country ?? '?'}`);
  const st = await raw('/me/player?additional_types=episode'), s = json(st.body);
  add('/me/player', st.status);
  add('device', s?.device ? `${s.device.name} (${s.device.type})` : 'none active');
  add('this browser device', sdkDevice || 'not ready');
  add('shuffle', s?.shuffle_state); add('restrictions', JSON.stringify(s?.actions?.disallows || {}));
  add('playing', s?.item ? s.item.name + (s.item.linked_from ? ` [relinked from ${s.item.linked_from.id}]` : '') : 'nothing');
  const t = await raw('/me/tracks?limit=5');
  add('/me/tracks (newest first?)', t.status);
  (json(t.body)?.items || []).forEach((i, n) => add(`  ${n + 1}`, `${i.track?.name} | added ${i.added_at}`));
  if (!json(t.body)?.items) add('  body', t.body.slice(0, 160));
  if (s?.item?.type === 'track') {
    const ids = trackIds(s.item);
    const c1 = await raw('/me/library/contains?uris=' + trackUris(ids));
    const c2 = await raw('/me/tracks/contains?ids=' + ids.join(','));
    add('like check: library/contains', `${c1.status} ${c1.body.slice(0, 60)}`);
    add('like check: tracks/contains', `${c2.status} ${c2.body.slice(0, 60)}`);
  }
  try {
    const pl = await allPlaylists();
    add('playlists in library', pl.length);
    add('Spotify-owned in library', pl.filter(p => p.owner?.id === 'spotify').map(p => p.name).join(', ') || 'none');
    add('first playlists (name by owner)', pl.slice(0, 6).map(p => `${p.name} by ${p.owner?.id}`).join(' ; '));
  } catch (e) { add('playlists', 'ERROR ' + e.message); }
  const nr = await raw('/browse/new-releases?limit=1'); add('/browse/new-releases', `${nr.status} ${nr.body.slice(0, 70)}`);
  const se = await raw('/search?type=album&limit=1&q=' + encodeURIComponent('tag:new')); add('search tag:new', `${se.status} ${se.body.slice(0, 70)}`);
  return L.join('\n');
}

/* ---------- boot ---------- */
async function keepAwake() {
  try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch {}
}

async function boot() {
  $('#redir').textContent = REDIRECT;
  $('#cid').value = ls.get('cid') || '';
  if (CLIENT_ID || ls.get('cid')) $('#setup').classList.add('hidden');
  navigator.storage?.persist?.().catch(() => {});   // ask the browser not to evict the saved login
  $('#loginBtn').onclick = startLogin;

  if (location.hostname === 'localhost') {
    location.replace(location.href.replace('localhost', '127.0.0.1')); return; // Spotify requires loopback IP
  }

  const params = new URLSearchParams(location.search);
  if (params.get('error')) { history.replaceState({}, '', REDIRECT); showLogin('Login cancelled: ' + params.get('error')); return; }
  if (params.get('code')) {
    try {
      await tokenRequest({ grant_type: 'authorization_code', code: params.get('code'), redirect_uri: REDIRECT, code_verifier: ls.get('verifier') });
      ls.set('scopes', SCOPES);
    } catch (e) { history.replaceState({}, '', REDIRECT); showLogin(e.message); return; }
    history.replaceState({}, '', REDIRECT);
  }
  if (!ls.get('refresh')) return showLogin();
  if (ls.get('scopes') !== SCOPES) { clearAuth(); return showLogin('Permissions changed — please log in again.'); }

  try { me = await api('/me'); } catch {}
  $('#app').classList.remove('hidden');
  $('#play').onclick = act.toggle; $('#next').onclick = act.next; $('#prev').onclick = act.prev;
  $('#shuffle').onclick = act.shuffle;
  $('#back15').onclick = act.seek(-15000); $('#fwd15').onclick = act.seek(15000);
  $('#meta').onclick = () => $('#meta').classList.toggle('open');
  $('#like').onclick = safe(async () => {
    const it = state?.item; if (!it || it.type !== 'track') return;
    const on = !liked;
    await setSaved(it, on); liked = on; setLikeIcon();
    toast(on ? 'Added to Liked Songs' : 'Removed from Liked Songs');
  });
  const menu = $('#menu'), more = $('#more');
  const closeMenu = () => { menu.classList.add('hidden'); more.setAttribute('aria-expanded', 'false'); };
  more.onclick = e => {
    e.stopPropagation();
    const open = menu.classList.toggle('hidden') === false;
    more.setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('click', e => { if (!menu.contains(e.target)) closeMenu(); });
  if (!document.fullscreenEnabled) $('#mFull').classList.add('hidden');
  $('#mFull').onclick = () => { closeMenu(); document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.().catch(() => {}); };
  $('#mReload').onclick = () => { location.href = REDIRECT + '?r=' + Date.now(); };   // bypass cached copies
  $('#mLinks').onclick = () => { closeMenu(); ['dw', 'rr', 'rr_skip', 'dj'].forEach(k => ls.del(linkKey(k))); toast('Playlist links reset'); };
  $('#mDiag').onclick = async () => {
    closeMenu(); $('#diag').classList.remove('hidden'); $('#diagOut').textContent = 'Running checks…';
    try { $('#diagOut').textContent = await runDiagnostics(); } catch (e) { $('#diagOut').textContent = 'Diagnostics failed: ' + e.message; }
  };
  $('#diagClose').onclick = () => $('#diag').classList.add('hidden');
  $('#diagCopy').onclick = () => navigator.clipboard?.writeText($('#diagOut').textContent).then(() => toast('Copied'), () => toast('Select the text to copy'));
  $('#logout').onclick = () => { closeMenu(); if (confirm('Log out?')) logout(); };
  $('#backBtn').onclick = () => setTab('now');
  $('#plBtn').onclick = () => setTab(tab === 'now' ? 'playlists' : 'now');
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); refreshState(); } });

  keepAwake(); loadSDK(); refreshState();
  setInterval(refreshState, 4000);
  setInterval(tickProgress, 500);
}

function showLogin(err = '') {
  $('#login').classList.remove('hidden');
  $('#loginErr').textContent = err;
  if (err) $('#setup').classList.remove('hidden');
}

boot();
