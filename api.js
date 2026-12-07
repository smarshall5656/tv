// iPad version of the desktop app's main process (src/main.js): the same `api` calls the screens use,
// with streams coming only from a Torrentio link set up for TorBox. Torrentio's links play in the browser,
// or in VLC; TorBox's own API can't be called from a web page, so this version never talks to it.
/* global Cinemeta, Scoring */

// Tiny localStorage store with the desktop Store's get/set shape. Private browsing can block
// storage; the page still works then, it just asks for the Torrentio link again after a reload.
function makeStore(name, defaults) {
  const keyName = `tbs.${name}`;
  let data = { ...defaults };
  try {
    data = { ...defaults, ...JSON.parse(localStorage.getItem(keyName) || '{}') };
  } catch {
    // unreadable or blocked: keep defaults
  }
  return {
    get: (key) => (key ? data[key] : data),
    set(patch) {
      data = { ...data, ...patch };
      try { localStorage.setItem(keyName, JSON.stringify(data)); } catch { /* storage unavailable */ }
      return data;
    },
  };
}

const settings = makeStore('settings', { torrentio: '', relay: '' });
const state = makeStore('state', { taste: {}, likes: {}, watched: {}, watchlist: [] });

// "https://torrentio.strem.fun/torbox=…/manifest.json" (or stremio://…, or …/configure) → its base URL.
const TORRENTIO = /^(?:https|stremio):\/\/torrentio\.strem\.fun\/(.*?)\/?(?:manifest\.json|configure)?\/?$/i;
function torrentioBase(link) {
  const m = String(link || '').trim().match(TORRENTIO);
  return m && /torbox=/i.test(m[1]) ? `https://torrentio.strem.fun/${m[1]}` : null;
}

// Mask the TorBox key inside the link wherever it's shown back.
const maskLink = (link) => String(link || '').replace(/(torbox=)([^|/]+)/i, (_m, p, key) => `${p}••••${key.slice(-4)}`);

function quality(text) {
  const t = text.toLowerCase();
  if (/2160p|\b4k\b|uhd/.test(t)) return '4K';
  if (/1080p/.test(t)) return '1080p';
  if (/720p/.test(t)) return '720p';
  if (/480p|\bsd\b/.test(t)) return '480p';
  return '';
}

function sizeOf(text) {
  const m = text.match(/💾\s*([\d.]+)\s*(GB|MB)/i);
  if (!m) return { size: '', bytes: 0 };
  const bytes = Number(m[1]) * (m[2].toUpperCase() === 'GB' ? 1024 ** 3 : 1024 ** 2);
  return { size: `${m[1]} ${m[2].toUpperCase()}`, bytes };
}

// How likely a file plays without trouble: small MP4/x264 files play almost anywhere, big HEVC/HDR
// remuxes are the hardest. Away from an iPhone/iPad (where VLC plays any sound) files usually play in the
// browser, which can't play Dolby or DTS sound, so those rank lower there.
const PLAYS_IN_VLC = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function easyToPlay(name, bytes) {
  const n = name.toLowerCase();
  let score = 0;
  if (/\.mp4$|\bmp4\b/.test(n)) score += 2;
  if (/x264|h\.?264|avc/.test(n)) score += 2;
  if (/x265|h\.?265|hevc|10.?bit/.test(n)) score -= 1;
  if (/\bhdr|dolby.?vision|\bdv\b|remux/.test(n)) score -= 2;
  if (bytes && bytes > 20 * 1024 ** 3) score -= 2;
  if (!PLAYS_IN_VLC) {
    if (/\bdts|truehd|atmos/.test(n)) score -= 2;
    else if (/\bddp?(\+|\d|\b)|e-?ac-?3|\bac-?3/.test(n)) score -= 1;
    if (/\baac/.test(n)) score += 1;
  }
  return score;
}

// Recorded in a cinema (CAM, TeleSync, TeleCine): poor picture and sound. Torrentio names them so;
// the file name says so too. These are all there is while a movie is still in theaters.
const THEATER = /\b(hd-?)?cam(-?rip)?\b|\btele-?sync\b|\b(hd-?)?ts(-?rip)?\b|\btele-?cine\b|\bhd-?tc\b|\bscr(eener)?\b|\bmd\b/i;
function theaterRecording(streamName, fileName) {
  return /\b(cam|telesync|telecine|scr)\b/i.test(streamName) || THEATER.test(fileName.replace(/[._]/g, ' '));
}

// Dubbed into another language only: Torrentio lists the audio languages as flags; no English flag (or a
// Cyrillic-only name with no flags) means no English sound. Dual/multi-audio copies usually keep English.
function notEnglish(details, fileName) {
  if (/dual audio|multi audio/i.test(details) || /\b(multi|dual)/i.test(fileName)) return false; // usually keeps the English track
  const flags = details.match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) || [];
  if (flags.length) return !flags.some((f) => f === '🇬🇧' || f === '🇺🇸');
  return /[Ѐ-ӿ]/.test(fileName) && !/\beng|multi/i.test(fileName);
}

async function listStreams(type, id) {
  const base = torrentioBase(settings.get('torrentio'));
  if (!base) return { streams: [], errors: [], hasSources: false };
  const res = await fetch(`${base}/stream/${type}/${encodeURIComponent(id)}.json`).catch(() => null);
  if (!res || !res.ok) return { streams: [], errors: [`Torrentio didn’t respond${res ? ` (${res.status})` : ''}. Check your internet connection and try again.`], hasSources: true };
  const body = await res.json();
  // Problems (a wrong key, an expired plan) come back as one placeholder stream that links to a video
  // of the message, rather than as an error.
  const notices = (body.streams || []).filter((s) => /\/videos\//.test(s.url || ''));
  if (notices.length && notices.length === (body.streams || []).length) {
    const why = String(notices[0].title || '').split('\n')[0];
    return { streams: [], errors: [`Torrentio says: ${why} Ask for a new Torrentio link.`], hasSources: true };
  }
  const streams = (body.streams || []).filter((s) => s.url && !/\/videos\//.test(s.url)).map((s) => {
    const lines = String(s.title || '').split('\n');
    const fileName = lines[0] || '';
    const { size, bytes } = sizeOf(s.title || '');
    const seeders = (String(s.title || '').match(/👤\s*(\d+)/) || [])[1];
    return {
      // Torrentio starts the name with [TB+] when the file is already on TorBox, [TB download] when not.
      cached: /^\[TB\+\]/.test(s.name || ''),
      quality: quality(`${s.name} ${fileName}`),
      theater: theaterRecording(String(s.name || ''), fileName),
      foreign: notEnglish(lines.slice(1).join(' '), fileName),
      title: fileName,
      source: (lines.find((l) => l.includes('⚙️')) || '').replace(/.*⚙️\s*/, '') || 'Torrentio',
      size,
      sizeBytes: bytes,
      seeders: seeders ? Number(seeders) : null,
      friendly: easyToPlay(`${fileName} ${s.behaviorHints?.filename || ''}`, bytes),
      url: s.url,
    };
  });
  const rank = { '1080p': 4, '720p': 3, '4K': 2, '480p': 1, '': 0 };
  streams.sort((a, b) => b.cached - a.cached || ((a.theater * 2 + a.foreign) - (b.theater * 2 + b.foreign)) || b.friendly - a.friendly || rank[b.quality] - rank[a.quality] || (b.seeders || 0) - (a.seeders || 0));
  return { streams, errors: [], hasSources: true };
}

// Torrentio sometimes marks a file "on TorBox" ([TB+]) when TorBox still has to download it. Its link
// then leads VLC to a 30-second "downloading" clip instead of the video. A page can't read where the
// link redirects (neither Torrentio's clip nor TorBox's API allows it), but a <video> element may load
// it, so load just the metadata and look at the length: the clip is 30 s, a real title runs far longer.
// Answers 'downloading', 'ok', or 'unknown' (timed out; or the browser can't open the file, e.g. MKV,
// which means it isn't the MP4 clip).
const PLACEHOLDER_MAX_SECONDS = 120;
function probeStream(url, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    let timer;
    const done = (answer) => {
      clearTimeout(timer);
      v.onloadedmetadata = v.onerror = null;
      v.removeAttribute('src');
      v.load(); // stop downloading
      resolve(answer);
    };
    v.muted = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) && v.duration > 0 && v.duration < PLACEHOLDER_MAX_SECONDS ? 'downloading' : 'ok');
    v.onerror = () => done('ok');
    timer = setTimeout(() => done('unknown'), timeoutMs);
    v.src = url;
    v.load();
  });
}

// The music relay link: "https://torbox-music-relay.<name>.workers.dev/<code>" (anything after the code is dropped).
function relayBase(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1') return null; // plain http only for a local test relay
  const parts = u.pathname.split('/').filter(Boolean);
  if (!parts.length || parts[0].length < 16) return null;
  return `${u.origin}/${parts[0]}`;
}
const maskRelay = (link) => { const b = relayBase(link); return b ? b.replace(/\/([^/]+)$/, (_m, c) => `/••••${c.slice(-4)}`) : ''; };

// eslint-disable-next-line no-unused-vars
const api = {
  getSettings: async () => ({
    torrentio: maskLink(settings.get('torrentio')), hasTorrentio: Boolean(torrentioBase(settings.get('torrentio'))),
    relay: maskRelay(settings.get('relay')), hasRelay: Boolean(relayBase(settings.get('relay'))),
  }),
  async setTorrentio(link) {
    // A copied stream link (…/resolve/torbox/<key>/…) carries the key too: turn it into the setup link.
    const fromStream = String(link || '').trim().match(/^https:\/\/torrentio\.strem\.fun\/resolve\/torbox\/([A-Za-z0-9-]{20,})\//);
    if (fromStream) link = `https://torrentio.strem.fun/torbox=${fromStream[1]}/manifest.json`;
    if (!torrentioBase(link)) throw new Error('That isn’t a Torrentio link set up for TorBox. It should start with https://torrentio.strem.fun/torbox=');
    settings.set({ torrentio: link.trim() });
    return maskLink(link);
  },
  // Confirms the link answers, using a well-known title.
  async testTorrentio() {
    const { streams, errors } = await listStreams('movie', 'tt0111161');
    if (errors.length) throw new Error(errors[0]);
    return { total: streams.length, ready: streams.filter((s) => s.cached).length };
  },

  async getHome() {
    const catalogs = await Cinemeta.homeCatalogs();
    const home = Scoring.buildHome(catalogs, state.get('taste'));
    const recent = Object.values(state.get('watched'))
      .sort((a, b) => b.at - a.at)
      .slice(0, 20)
      .map((w) => ({ ...w.item, videoId: w.videoId, videoName: w.videoName }));
    const saved = state.get('watchlist') || [];
    if (saved.length) home.rows.unshift({ id: 'watchlist', title: 'Your Watchlist', items: saved.slice(0, 20) });
    if (recent.length) home.rows.unshift({ id: 'continue', title: 'Recently Watched', items: recent });
    return home;
  },
  search: (q) => Cinemeta.search(q),

  // ---------- Music & Audiobooks (through the relay; TorBox itself refuses this page) ----------
  // A personal link that sets up another device in one tap. The part after # never leaves the browser.
  setupLink() {
    const p = new URLSearchParams();
    if (torrentioBase(settings.get('torrentio'))) p.set('t', settings.get('torrentio'));
    if (relayBase(settings.get('relay'))) p.set('r', settings.get('relay'));
    return p.toString() ? `${location.origin}${location.pathname}#setup?${p}` : null;
  },
  isSetupLink: (text) => String(text || '').includes('#setup?'),
  async applySetupLink(text) {
    const p = new URLSearchParams(String(text).slice(String(text).indexOf('#setup?') + 7).trim());
    const done = [];
    if (p.get('t')) { await this.setTorrentio(p.get('t')); done.push('Movies & TV'); }
    if (p.get('r')) { await this.setRelay(p.get('r')); done.push('Music & Audiobooks'); }
    if (!done.length) throw new Error('That setup link is empty.');
    return done;
  },
  async setRelay(link) {
    if (!relayBase(link)) throw new Error('That isn’t a music library link. It should look like https://torbox-music-relay.…workers.dev/…');
    settings.set({ relay: link.trim() });
    return maskRelay(link);
  },
  async testRelay() {
    const { items } = await this.getAudioLibrary();
    return { music: items.filter((i) => i.kind === 'music').length, books: items.filter((i) => i.kind === 'audiobook').length };
  },
  // fresh: the refresh button (skip caches). recentIds: torrents added here lately, which TorBox's
  // full list takes a few minutes to include, so the relay looks them up directly.
  async getAudioLibrary(fresh = false, recentIds = []) {
    const base = relayBase(settings.get('relay'));
    if (!base) return { items: [], needsRelay: true };
    const q = new URLSearchParams();
    if (fresh) q.set('fresh', '1');
    if (recentIds.length) q.set('ids', recentIds.join(','));
    const res = await fetch(`${base}/library${q.toString() ? `?${q}` : ''}`).catch(() => null);
    if (!res) throw new Error('The music library link didn’t respond. Check your internet connection.');
    if (res.status === 404) throw new Error('The music library link isn’t right any more. Ask for a new one.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The music library answered ${res.status}.`);
    return body;
  },
  async searchAudio(query, kind) {
    const base = relayBase(settings.get('relay'));
    if (!base) throw new Error('Paste the music library link in Settings first.');
    const res = await fetch(`${base}/search?${new URLSearchParams({ q: query, kind })}`).catch(() => null);
    if (!res) throw new Error('The music library link didn’t respond. Check your internet connection.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `The search answered ${res.status}.`);
    return body;
  },
  // Album covers Apple lacks come from Deezer, which only answers through the relay.
  async coverSearch(query) {
    const base = relayBase(settings.get('relay'));
    if (!base) return [];
    const res = await fetch(`${base}/covers?${new URLSearchParams({ q: query })}`).catch(() => null);
    return res && res.ok ? res.json() : [];
  },
  async addAudio(hash, title) {
    const base = relayBase(settings.get('relay'));
    const res = await fetch(`${base}/add`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hash, title }) }).catch(() => null);
    if (!res) throw new Error('The music library link didn’t respond.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Adding failed (${res.status}).`);
    return body;
  },
  // The relay answers with a redirect to a fresh TorBox link, so this address works straight in <audio>.
  audioUrl: async (source, id, fileId) => `${relayBase(settings.get('relay'))}/play/${source}/${id}/${fileId}`,
  getMeta: (type, id) => Cinemeta.meta(type, id),
  listStreams,
  probeStream,

  // Watchlist: titles saved to watch later, newest first (kept in this browser).
  getWatchlist: async () => state.get('watchlist') || [],
  onWatchlist: async (id) => (state.get('watchlist') || []).some((e) => e.id === id),
  async toggleWatchlist(item) {
    const list = state.get('watchlist') || [];
    if (list.some((e) => e.id === item.id)) {
      state.set({ watchlist: list.filter((e) => e.id !== item.id) });
      return false;
    }
    if (!item || !item.id || !item.type) return false;
    state.set({ watchlist: [{ ...item, addedAt: Date.now() }, ...list] });
    return true;
  },
  async removeFromWatchlist(id) {
    state.set({ watchlist: (state.get('watchlist') || []).filter((e) => e.id !== id) });
    return state.get('watchlist');
  },

  // Remembers what was sent to VLC so it shows under Recently Watched.
  async markWatched(item, videoId, videoName) {
    const watched = { ...state.get('watched'), [item.id]: { item, videoId, videoName, at: Date.now() } };
    state.set({ watched });
  },

  async tasteEvent(item, kind) {
    const delta = { play: 1, like: 2, dislike: -2 }[kind];
    if (!delta) return;
    const taste = Scoring.updateTaste(state.get('taste'), item, delta);
    const likes = { ...state.get('likes') };
    if (kind === 'like') likes[item.id] = 1;
    if (kind === 'dislike') likes[item.id] = -1;
    state.set({ taste, likes });
    return likes[item.id] || 0;
  },
  resetTaste: async () => state.set({ taste: {}, likes: {} }) && true,
  getLike: async (id) => state.get('likes')[id] || 0,
};
