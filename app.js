'use strict';
const SCOPES = [
  'streaming', 'user-read-email', 'user-read-private',
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'playlist-read-private', 'playlist-read-collaborative',
  'user-library-read', 'user-read-recently-played'
].join(' ');
const REDIRECT = location.origin + location.pathname;
const $ = s => document.querySelector(s);
const ls = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} },
};

/* ---------- auth (PKCE, no backend) ---------- */
const rand = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'[b % 66]).join('');
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function startLogin() {
  const cid = $('#cid').value.trim() || ls.get('cid');
  if (!cid) return ($('#loginErr').textContent = 'Enter your Spotify client ID first.');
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
    body: new URLSearchParams({ client_id: ls.get('cid'), ...body }),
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

function logout() {
  ['access', 'refresh', 'expires', 'verifier'].forEach(ls.del);
  location.href = REDIRECT;
}

/* ---------- API ---------- */
async function api(path, opts = {}) {
  const r = await fetch('https://api.spotify.com/v1' + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
  });
  if (r.status === 401) { logout(); throw new Error('Session expired'); }
  if (r.status === 204 || r.status === 202) return null;
  const text = await r.text();
  const j = text ? JSON.parse(text) : null;
  if (!r.ok) throw new Error(j?.error?.message || 'Spotify error ' + r.status);
  return j;
}

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2800);
}
const safe = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

/* ---------- player ---------- */
let sdkDevice = null, sdkPlayer = null, state = null, stateAt = 0, activated = false;

function loadSDK() {
  window.onSpotifyWebPlaybackSDKReady = () => {
    sdkPlayer = new Spotify.Player({
      name: 'Car player',
      getOAuthToken: cb => getToken().then(cb),
      volume: 0.8,
    });
    sdkPlayer.addListener('ready', ({ device_id }) => { sdkDevice = device_id; });
    sdkPlayer.addListener('player_state_changed', () => refreshState());
    sdkPlayer.addListener('account_error', () => toast('Spotify Premium is needed to play in this browser'));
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

const activeDevice = () => state?.device?.id || sdkDevice;
const q = () => { const d = activeDevice(); return d ? '?device_id=' + d : ''; };

// Start playback; if no device is active, use this browser.
async function startPlay(body) {
  const dev = activeDevice();
  if (!dev) throw new Error('No device ready yet — wait a moment or open Spotify elsewhere');
  await api('/me/player/play?device_id=' + dev, { method: 'PUT', body: JSON.stringify(body) });
  setTab('now');
  setTimeout(refreshState, 700);
}

const act = {
  toggle: safe(async () => {
    if (!state?.device) {
      if (!sdkDevice) throw new Error('Pick a playlist to start');
      await api('/me/player', { method: 'PUT', body: JSON.stringify({ device_ids: [sdkDevice], play: true }) });
    } else if (state.is_playing) { await api('/me/player/pause' + q(), { method: 'PUT' }); state.is_playing = false; }
    else { await api('/me/player/play' + q(), { method: 'PUT' }); state.is_playing = true; }
    renderNow(); setTimeout(refreshState, 500);
  }),
  next: safe(async () => { await api('/me/player/next' + q(), { method: 'POST' }); setTimeout(refreshState, 600); }),
  prev: safe(async () => { await api('/me/player/previous' + q(), { method: 'POST' }); setTimeout(refreshState, 600); }),
  shuffle: safe(async () => {
    const on = !state?.shuffle_state;
    await api(`/me/player/shuffle?state=${on}` + q().replace('?', '&'), { method: 'PUT' });
    if (state) state.shuffle_state = on; renderNow();
  }),
  vol: d => safe(async () => {
    const cur = state?.device?.volume_percent ?? 50;
    const v = Math.max(0, Math.min(100, cur + d));
    await api(`/me/player/volume?volume_percent=${v}` + q().replace('?', '&'), { method: 'PUT' });
    if (state?.device) state.device.volume_percent = v;
    toast('Volume ' + v + '%');
  }),
};

function renderNow() {
  const it = state?.item;
  $('#title').textContent = it?.name || 'Nothing playing';
  $('#artist').textContent = it
    ? (it.artists?.map(a => a.name).join(', ') || it.show?.name || '')
    : 'Pick something from Playlists';
  const img = (it?.album?.images || it?.images || it?.show?.images || [])[0]?.url;
  $('#art').src = img || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
  $('#play').textContent = state?.is_playing ? '⏸' : '▶';
  $('#shuffle').classList.toggle('on', !!state?.shuffle_state);
  tickProgress();
}

function tickProgress() {
  if (!state?.item) { $('#fill').style.width = '0'; return; }
  const pos = state.progress_ms + (state.is_playing ? Date.now() - stateAt : 0);
  $('#fill').style.width = Math.min(100, pos / state.item.duration_ms * 100) + '%';
}

/* ---------- library views ---------- */
const imgOf = o => (o.images || o.album?.images || [])[0]?.url || '';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function trackRow(t, onClick) {
  const b = document.createElement('button');
  b.className = 'row';
  b.innerHTML = `<img loading="lazy" src="${esc(t.album?.images?.slice(-1)[0]?.url || '')}" alt=""><div class="t"><b>${esc(t.name)}</b><i>${esc(t.artists.map(a => a.name).join(', '))}</i></div>`;
  b.onclick = safe(onClick);
  return b;
}

let loaded = {};
async function loadPlaylists(more) {
  const grid = $('#playlistGrid');
  if (!more) {
    grid.innerHTML = '';
    loaded.pl = 0;
    const lk = document.createElement('button');
    lk.className = 'tile';
    lk.innerHTML = `<img alt="" src="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#1ed760"/><text x="5" y="7" font-size="6" text-anchor="middle">💚</text></svg>')}"><div>Liked songs (shuffle)</div>`;
    lk.onclick = safe(async () => {
      const me = await api('/me');
      await api('/me/player/shuffle?state=true' + q().replace('?', '&'), { method: 'PUT' }).catch(() => {});
      await startPlay({ context_uri: `spotify:user:${me.id}:collection` });
    });
    grid.appendChild(lk);
  }
  const r = await api(`/me/playlists?limit=30&offset=${loaded.pl}`);
  r.items.filter(Boolean).forEach(p => {
    const b = document.createElement('button');
    b.className = 'tile';
    b.innerHTML = `<img loading="lazy" alt="" src="${esc(imgOf(p))}"><div>${esc(p.name)}</div>`;
    b.onclick = safe(() => startPlay({ context_uri: p.uri }));
    grid.appendChild(b);
  });
  grid.querySelector('.more')?.remove();
  loaded.pl += r.items.length;
  if (r.next) {
    const m = document.createElement('button');
    m.className = 'more'; m.textContent = 'Load more'; m.style.gridColumn = '1/-1';
    m.onclick = safe(() => loadPlaylists(true));
    grid.appendChild(m);
  }
}

async function loadTrackList(el, tracks) {
  el.innerHTML = '';
  if (!tracks.length) { el.innerHTML = '<div class="empty">Nothing here yet</div>'; return; }
  const uris = tracks.map(t => t.uri);
  tracks.forEach((t, i) => el.appendChild(trackRow(t, () => startPlay({ uris, offset: { position: i } }))));
}

const loadLiked = async () => {
  const r = await api('/me/tracks?limit=50');
  await loadTrackList($('#likedList'), r.items.map(i => i.track).filter(Boolean));
};
const loadRecent = async () => {
  const r = await api('/me/player/recently-played?limit=50');
  const seen = new Set();
  const tracks = r.items.map(i => i.track).filter(t => t && !seen.has(t.uri) && seen.add(t.uri));
  await loadTrackList($('#recentList'), tracks);
};

/* ---------- tabs ---------- */
const loaders = { playlists: () => loadPlaylists(false), liked: loadLiked, recent: loadRecent };
function setTab(name) {
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('hidden', v.id !== 'v-' + name));
  if (loaders[name]) safe(loaders[name])();
}

/* ---------- boot ---------- */
async function keepAwake() {
  try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch {}
}

async function boot() {
  $('#redir').textContent = REDIRECT;
  $('#cid').value = ls.get('cid') || '';
  if (ls.get('cid')) $('#setup').classList.add('hidden');
  $('#loginBtn').onclick = startLogin;

  if (location.hostname === 'localhost') {
    location.replace(location.href.replace('localhost', '127.0.0.1')); return; // Spotify requires loopback IP
  }

  const params = new URLSearchParams(location.search);
  if (params.get('error')) { history.replaceState({}, '', REDIRECT); showLogin('Login cancelled: ' + params.get('error')); return; }
  if (params.get('code')) {
    try {
      await tokenRequest({ grant_type: 'authorization_code', code: params.get('code'), redirect_uri: REDIRECT, code_verifier: ls.get('verifier') });
    } catch (e) { history.replaceState({}, '', REDIRECT); showLogin(e.message); return; }
    history.replaceState({}, '', REDIRECT);
  }
  if (!ls.get('refresh')) return showLogin();

  $('#app').classList.remove('hidden');
  $('#play').onclick = act.toggle; $('#next').onclick = act.next; $('#prev').onclick = act.prev;
  $('#shuffle').onclick = act.shuffle; $('#volUp').onclick = act.vol(10); $('#volDown').onclick = act.vol(-10);
  $('#logout').onclick = () => confirm('Log out?') && logout();
  document.querySelectorAll('.tabs [data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));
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
