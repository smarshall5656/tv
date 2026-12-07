/* global api */
const view = document.getElementById('view');
const playerEl = document.getElementById('player');
const toastEl = document.getElementById('toast');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

let heroTimer = null;
let homeCache = null;
let renderId = 0; // bumps on every navigation so slow loads can't paint over a newer screen
const stale = (id) => id !== renderId;

// ---------- helpers ----------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const ICON = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 18l-6-6 6-6"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15l13-7.5z"/></svg>',
  info: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2zm0-8h-2V7h2z"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M7 10v11H3V10zm2 11V10l5-8c1.7 0 2.6 1.3 2.2 3L15.4 9H20a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21z"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M17 14V3h4v11zm-2-11v11l-5 8c-1.7 0-2.6-1.3-2.2-3l.8-4H4a2 2 0 0 1-2-2.3l1.4-8A2 2 0 0 1 5.4 3z"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 5l-7 7 7 7"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
  exitFullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  ext: '<svg viewBox="0 0 24 24"><path d="M14 3h7v7h-2V6.4l-9.3 9.3-1.4-1.4L17.6 5H14zM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg>',
};
const iconEl = (name) => h('span', { html: ICON[name], style: 'display:inline-flex' });

function toast(msg, ms = 4000) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), ms);
}

function genres(item) {
  return item.genres || item.genre || [];
}

function facts(item) {
  const out = [];
  if (item.imdbRating) out.push(h('span', { class: 'chip' }, `IMDb ${item.imdbRating}`));
  if (item.releaseInfo || item.year) out.push(h('span', {}, item.releaseInfo || item.year));
  if (item.runtime) out.push(h('span', {}, item.runtime));
  const g = genres(item).slice(0, 3).join(', ');
  if (g) out.push(h('span', {}, g));
  out.push(h('span', {}, item.type === 'series' ? 'Series' : 'Movie'));
  return out;
}

function posterImg(src, alt, cls = 'poster') {
  const img = h('img', { class: `${cls} skeleton`, alt: alt || '', loading: 'lazy', src: src || '' });
  img.addEventListener('load', () => img.classList.remove('skeleton'));
  img.addEventListener('error', () => img.classList.remove('skeleton'));
  return img;
}

function slimItem(item) {
  return {
    id: item.id, type: item.type, name: item.name, poster: item.poster, background: item.background,
    genres: genres(item), imdbRating: item.imdbRating, releaseInfo: item.releaseInfo || item.year,
  };
}

// ---------- router ----------
// Screens visited this session (current last), and where each one was scrolled when left,
// so Back returns to the previous screen exactly as it was.
const navStack = [];
const screenState = new Map(); // hash -> { top, rows: [scrollLeft per row] }
let restoring = null; // saved state for the screen being shown, when arriving by Back

function saveScreen(hash) {
  screenState.set(hash, { top: view.scrollTop, rows: [...view.querySelectorAll('.scroller')].map((s) => s.scrollLeft) });
}

// Renderers call this once their content is in place.
function restoreScreen() {
  const s = restoring;
  restoring = null;
  if (!s) return;
  view.querySelectorAll('.scroller').forEach((el, i) => {
    if (s.rows[i] == null) return;
    el.style.scrollBehavior = 'auto';
    el.scrollLeft = s.rows[i];
    el.style.scrollBehavior = '';
  });
  view.scrollTop = s.top;
}

function goBack() {
  if (navStack.length > 1) history.back();
  else location.hash = '#/';
}

function backButton() {
  return h('button', { class: 'back-btn', title: 'Back', 'aria-label': 'Back', html: ICON.back, onclick: goBack });
}

function route() {
  // A setup link: save it, then drop it from the address bar and history.
  if (api.isSetupLink(location.hash)) {
    const link = location.hash;
    history.replaceState(null, '', `${location.pathname}${location.search}#/`);
    useSetupLink(link).then(route);
    return;
  }
  renderId++;
  const hash = location.hash || '#/';
  const prev = navStack[navStack.length - 1];
  if (prev !== undefined && prev !== hash) saveScreen(prev);
  const goingBack = navStack.length > 1 && navStack[navStack.length - 2] === hash;
  if (goingBack) navStack.pop();
  else if (prev !== hash) navStack.push(hash);
  restoring = goingBack ? screenState.get(hash) || null : null;
  clearInterval(heroTimer);
  const [, page, type, id] = location.hash.split('/');
  document.querySelectorAll('.rail a').forEach((a) => a.classList.toggle('active', a.dataset.nav === ({ album: 'audio' }[page] || page || 'home')));
  view.scrollTop = 0;
  if (page === 'search') return renderSearch();
  if (page === 'audio') return renderAudio(type);
  if (page === 'album') return renderAlbum(decodeURIComponent(type));
  if (page === 'settings') return renderSettings();
  if (page === 'watchlist') return renderWatchlist();
  if (page === 'title') return renderDetails(type, decodeURIComponent(id));
  return renderHome();
}
window.addEventListener('hashchange', route);

const openTitle = (item, videoId) =>
  (location.hash = `#/title/${item.type}/${encodeURIComponent(item.id)}${videoId ? `?v=${encodeURIComponent(videoId)}` : ''}`);

// ---------- home ----------
async function renderHome() {
  const id = renderId;
  view.replaceChildren(h('div', { class: 'hero skeleton' }));
  let home = homeCache;
  try {
    if (!home) home = homeCache = await api.getHome();
  } catch (err) {
    if (stale(id)) return;
    view.replaceChildren(
      h('div', { class: 'page' }, h('h1', {}, 'Can’t load the catalog'),
        h('p', { class: 'empty' }, `The Stremio catalog didn’t respond (${err.message}). Check your internet connection, then try again.`),
        h('button', { class: 'btn primary', onclick: () => { homeCache = null; renderHome(); } }, 'Try again')));
    return;
  }
  const { hasTorrentio } = await api.getSettings();
  if (stale(id)) return;
  const setup = hasTorrentio ? null : h('div', { class: 'setup' },
    h('p', {}, 'To play anything, paste the Torrentio link you were sent into Settings.'),
    h('a', { class: 'btn primary small', href: '#/settings' }, 'Open settings'));
  view.replaceChildren(setup, renderHero(home.hero), h('div', { class: 'rows' }, home.rows.map(renderRow)));
  restoreScreen();
}

function renderHero(items) {
  if (!items.length) return h('div');
  let index = 0;
  const bgA = h('div', { class: 'hero-bg' });
  const bgB = h('div', { class: 'hero-bg', style: 'opacity:0' });
  const body = h('div', { class: 'hero-body' });
  const reel = h('div', { class: 'hero-reel', role: 'tablist', 'aria-label': 'Featured titles' });
  let front = bgA;

  const show = (i) => {
    index = (i + items.length) % items.length;
    const item = items[index];
    const back = front === bgA ? bgB : bgA;
    back.style.backgroundImage = `url("${item.background.replace('/medium/', '/large/')}")`;
    back.style.opacity = 1;
    front.style.opacity = 0;
    front = back;

    const title = h('h1', { class: 'hero-title' }, item.name);
    const logo = item.logo ? h('img', { class: 'hero-logo', src: item.logo, alt: item.name }) : null;
    if (logo) {
      title.hidden = true;
      logo.addEventListener('error', () => { logo.remove(); title.hidden = false; });
    }
    body.replaceChildren(
      logo, title,
      h('div', { class: 'hero-facts' }, item.reasons.filter((r) => !r.endsWith('IMDb')).map((r) => h('span', { class: 'chip teal' }, r)), facts(item)),
      h('p', { class: 'hero-desc' }, item.description),
      h('div', { class: 'hero-actions' },
        h('button', { class: 'btn primary', onclick: () => openTitle(item, item.type === 'movie' ? 'autoplay' : null) }, iconEl('play'), item.type === 'movie' ? 'Play' : 'Episodes'),
        h('button', { class: 'btn ghost', onclick: () => openTitle(item) }, iconEl('info'), 'Details'))
    );
    [...reel.children].forEach((b, n) => { b.classList.toggle('on', n === index); b.setAttribute('aria-selected', n === index); });
  };

  items.forEach((item, n) =>
    reel.append(h('button', { role: 'tab', 'aria-label': item.name, title: item.name, style: `background-image:url("${item.background}")`, onclick: () => { show(n); restart(); } })));

  const restart = () => {
    clearInterval(heroTimer);
    if (!reducedMotion) heroTimer = setInterval(() => show(index + 1), 9000);
  };
  const hero = h('section', { class: 'hero', onmouseenter: () => clearInterval(heroTimer), onmouseleave: restart }, bgA, bgB, body, reel);
  show(0);
  restart();
  return hero;
}

function renderRow(row) {
  const wide = row.id === 'continue';
  const scroller = h('div', { class: 'scroller' }, row.items.map((item) => renderCard(item, wide)));
  const nudge = (dir) => scroller.scrollBy({ left: dir * scroller.clientWidth * 0.85 });
  return h('section', { class: 'row' },
    h('h2', {}, row.title),
    h('div', { class: 'row-wrap' },
      h('button', { class: 'row-arrow left', 'aria-label': 'Scroll left', onclick: () => nudge(-1) }, '‹'),
      scroller,
      h('button', { class: 'row-arrow right', 'aria-label': 'Scroll right', onclick: () => nudge(1) }, '›')));
}

function renderCard(item, wide = false) {
  const why = item.videoName || (item.reasons && item.reasons[0]) || item.releaseInfo || '';
  const src = wide ? item.background || item.poster : item.poster;
  return h('button', { class: `card${wide ? ' wide' : ''}`, title: (item.reasons || []).join(', ') || item.name, onclick: () => openTitle(item, item.videoId) },
    posterImg(src, item.name),
    item.progress ? h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(item.progress * 100)}%` })) : null,
    h('div', { class: 'name' }, item.name),
    h('div', { class: 'why' }, why));
}

// ---------- search ----------
let searchSeq = 0;
const lastSearch = { q: '', items: null }; // kept so Back (or the Search tab) shows the same results
function renderSearch() {
  const results = h('div', { class: 'grid' });
  const status = h('p', { class: 'empty' }, 'Search movies and shows by title.');
  let t;
  const input = h('input', {
    class: 'search-box', type: 'search', placeholder: 'Search movies and shows', 'aria-label': 'Search',
    oninput: () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2) { results.replaceChildren(); status.textContent = 'Search movies and shows by title.'; lastSearch.q = ''; lastSearch.items = null; return; }
        status.textContent = 'Searching…';
        const mine = ++searchSeq;
        try {
          const items = await api.search(q);
          if (mine !== searchSeq) return; // a newer search started; drop this stale result
          lastSearch.q = q;
          lastSearch.items = items;
          status.textContent = items.length ? '' : `No titles match “${q}”.`;
          results.replaceChildren(...items.map((i) => renderCard(i)));
        } catch (err) {
          if (mine !== searchSeq) return;
          status.textContent = `Search failed: ${err.message}`;
        }
      }, 350);
    },
  });
  view.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Search'), input, status, results));
  if (lastSearch.items) {
    input.value = lastSearch.q;
    status.textContent = lastSearch.items.length ? '' : `No titles match “${lastSearch.q}”.`;
    results.replaceChildren(...lastSearch.items.map((i) => renderCard(i)));
  }
  // Coming back to results: keep the place in the list rather than jumping to the box.
  if (restoring) restoreScreen();
  else input.focus({ preventScroll: true });
}

// ---------- details ----------
async function renderDetails(type, rawId) {
  const rid = renderId;
  const [id, query] = rawId.split('?');
  const wanted = new URLSearchParams(query || '').get('v');
  view.replaceChildren(backButton(), h('div', { class: 'page' }, h('div', { class: 'spinner' })));
  const page = await buildTitle(type, id, wanted, () => stale(rid));
  if (page) view.replaceChildren(backButton(), page);
}

// The title page body: info, like and watchlist buttons, episodes and streams.
// Used full-page and, with compact, inside the watchlist page. Returns null once isStale() is true.
async function buildTitle(type, id, wanted, isStale, { compact = false, onWatchlistChange } = {}) {
  let meta;
  try {
    meta = await api.getMeta(type, id);
  } catch (err) {
    if (isStale()) return null;
    return h('div', { class: compact ? '' : 'page' }, h('h1', {}, 'Can’t open this title'), h('p', { class: 'empty' }, err.message));
  }
  meta.type = meta.type || type;
  let like = await api.getLike(meta.id);
  let saved = await api.onWatchlist(meta.id);
  if (isStale()) return null;

  const wlBtn = h('button', {});
  const paintSaved = () => {
    wlBtn.className = `btn small${saved ? ' saved' : ' primary'}`;
    wlBtn.replaceChildren(iconEl(saved ? 'check' : 'plus'), saved ? 'On your watchlist' : 'Add to watchlist');
    wlBtn.title = saved ? 'Remove from your watchlist' : 'Save to watch later';
  };
  wlBtn.onclick = async () => {
    saved = await api.toggleWatchlist(slimItem(meta));
    paintSaved();
    homeCache = null;
    toast(saved ? `Added ${meta.name} to your watchlist.` : `Removed ${meta.name} from your watchlist.`);
    if (onWatchlistChange) onWatchlistChange(saved, meta);
  };
  paintSaved();

  const upBtn = h('button', { class: 'icon-btn', title: 'More like this', 'aria-label': 'More like this', html: ICON.up });
  const downBtn = h('button', { class: 'icon-btn', title: 'Less like this', 'aria-label': 'Less like this', html: ICON.down });
  const paintLike = () => { upBtn.classList.toggle('on', like === 1); downBtn.classList.toggle('on', like === -1); };
  upBtn.onclick = async () => { like = await api.tasteEvent(slimItem(meta), 'like'); paintLike(); homeCache = null; toast('Got it. You’ll see more like this.'); };
  downBtn.onclick = async () => { like = await api.tasteEvent(slimItem(meta), 'dislike'); paintLike(); homeCache = null; toast('Got it. You’ll see less like this.'); };
  paintLike();

  const trailer = (meta.trailerStreams || [])[0];
  const streamsPanel = h('div', { class: 'panel' });
  const info = h('div', {},
    h('h1', {}, meta.name),
    h('div', { class: 'facts' }, facts(meta)),
    h('p', { class: 'desc' }, meta.description),
    meta.cast && meta.cast.length ? h('div', { class: 'cast' }, `Starring ${meta.cast.slice(0, 4).join(', ')}`) : null,
    h('div', { class: 'actions' },
      wlBtn, upBtn, downBtn,
      trailer ? h('button', { class: 'btn ghost small', onclick: () => window.open(`https://www.youtube.com/watch?v=${trailer.ytId}`) }, iconEl('ext'), 'Watch trailer') : null));

  const page = h('div', {},
    !compact && meta.background ? h('div', { class: 'details-bg', style: `background-image:url("${meta.background.replace('/medium/', '/large/')}")` }) : null,
    h('div', { class: `details${compact ? ' compact' : ''}` }, posterImg(meta.poster, meta.name), info));

  if (meta.type === 'series') {
    const videos = (meta.videos || []).filter((v) => Number(v.season) > 0);
    const seasons = [...new Set(videos.map((v) => Number(v.season)))].sort((a, b) => a - b);
    const epList = h('div', { class: 'episodes' });
    const wantedVideo = videos.find((v) => v.id === wanted);
    const select = h('select', { 'aria-label': 'Season', onchange: () => paint(Number(select.value)) },
      seasons.map((s) => h('option', { value: s }, `Season ${s}`)));
    const paint = (season, selectId) => {
      const eps = videos.filter((v) => Number(v.season) === season).sort((a, b) => Number(a.episode || a.number) - Number(b.episode || b.number));
      epList.replaceChildren(...eps.map((v) => {
        const epNo = v.episode || v.number;
        const b = h('button', { class: `ep${v.id === selectId ? ' on' : ''}`, onclick: () => {
          epList.querySelectorAll('.ep').forEach((e) => e.classList.remove('on'));
          b.classList.add('on');
          loadStreams(streamsPanel, meta, v.id, `S${season} E${epNo} · ${v.name || v.title || ''}`);
        } },
          posterImg(v.thumbnail, ''),
          h('div', {}, h('b', {}, `${epNo}. ${v.name || v.title || `Episode ${epNo}`}`), h('span', {}, v.overview || v.description || (v.released ? `Aired ${new Date(v.released).toLocaleDateString()}` : ''))));
        return b;
      }));
    };
    const startSeason = wantedVideo ? Number(wantedVideo.season) : seasons[0];
    select.value = startSeason;
    paint(startSeason, wantedVideo && wantedVideo.id);
    info.append(h('div', { class: 'two-col' },
      h('div', { class: 'panel' }, h('div', { class: 'episodes-head' }, h('h3', { style: 'margin:0' }, 'Episodes'), select), epList),
      streamsPanel));
    if (wantedVideo) loadStreams(streamsPanel, meta, wantedVideo.id, `S${wantedVideo.season} E${wantedVideo.episode || wantedVideo.number} · ${wantedVideo.name || ''}`);
    else streamsPanel.replaceChildren(h('h3', {}, 'Streams'), h('p', { class: 'note' }, 'Pick an episode to see its streams.'));
  } else {
    info.append(streamsPanel);
    loadStreams(streamsPanel, meta, meta.id, null, wanted === 'autoplay');
  }
  return page;
}

// ---------- watchlist ----------
// Saved titles on the left; the selected one's details, episodes and streams on the right.
const watchView = { id: null, filter: 'all' }; // kept so coming back shows the same title
async function renderWatchlist() {
  const rid = renderId;
  view.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Watchlist'), h('div', { class: 'spinner' })));
  let list = await api.getWatchlist();
  if (stale(rid)) return;

  if (!list.length) {
    view.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Watchlist'),
      h('p', { class: 'empty' }, 'Nothing saved yet. Open any movie or show and press “Add to watchlist” to keep it here for later.'),
      h('a', { class: 'btn primary', href: '#/search' }, 'Find something')));
    return;
  }

  const listEl = h('div', { class: 'watch-items' });
  const pane = h('section', { class: 'watch-pane' });
  const count = h('span', { class: 'watch-count' });
  let paneSeq = 0;

  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Show' }, [['all', 'All'], ['movie', 'Movies'], ['series', 'Shows']].map(([key, label]) =>
    h('button', { role: 'tab', 'data-key': key, onclick: () => { watchView.filter = key; paintList(); } }, label)));

  const shown = () => list.filter((e) => watchView.filter === 'all' || e.type === watchView.filter);

  const removeItem = async (item) => {
    list = await api.removeFromWatchlist(item.id);
    homeCache = null;
    toast(`Removed ${item.name} from your watchlist.`);
    if (!list.length) return renderWatchlist();
    if (watchView.id === item.id) watchView.id = null;
    paintList();
  };

  const select = async (item) => {
    watchView.id = item.id;
    listEl.querySelectorAll('.watch-item').forEach((el) => el.classList.toggle('on', el.dataset.id === item.id));
    const mine = ++paneSeq;
    pane.replaceChildren(h('div', { class: 'spinner' }));
    const body = await buildTitle(item.type, item.id, null, () => stale(rid) || mine !== paneSeq, {
      compact: true,
      // The title's own watchlist button: keep the list beside it in step.
      onWatchlistChange: (on, meta) => {
        list = on ? [{ ...slimItem(meta), addedAt: Date.now() }, ...list.filter((e) => e.id !== meta.id)] : list.filter((e) => e.id !== meta.id);
        paintList(false);
      },
    });
    if (body) pane.replaceChildren(body);
  };

  const paintList = (reselect = true) => {
    tabs.querySelectorAll('button').forEach((b) => { const on = b.dataset.key === watchView.filter; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    const items = shown();
    count.textContent = `${list.length} saved`;
    listEl.replaceChildren(...(items.length ? items.map((item) =>
      h('div', { class: `watch-item${item.id === watchView.id ? ' on' : ''}`, 'data-id': item.id },
        h('button', { class: 'watch-open', onclick: () => select(item) },
          posterImg(item.poster, item.name, 'thumb'),
          h('div', { class: 'watch-text' },
            h('b', {}, item.name),
            h('span', {}, [item.releaseInfo, item.type === 'series' ? 'Show' : 'Movie'].filter(Boolean).join(' · ')))),
        h('button', { class: 'watch-remove', title: `Remove ${item.name}`, 'aria-label': `Remove ${item.name} from watchlist`, html: ICON.close, onclick: () => removeItem(item) })))
      : [h('p', { class: 'note' }, watchView.filter === 'movie' ? 'No movies saved.' : 'No shows saved.')]));
    if (!reselect) return;
    const current = items.find((e) => e.id === watchView.id) || items[0];
    if (current) select(current);
    else pane.replaceChildren(h('p', { class: 'note' }, 'Pick a title to see its streams.'));
  };

  view.replaceChildren(h('div', { class: 'page watch-page' },
    h('div', { class: 'watch-head' }, h('h1', {}, 'Watchlist'), count, tabs),
    h('div', { class: 'watch-layout' }, h('aside', { class: 'watch-list' }, listEl), pane)));
  paintList();
  restoreScreen();
}


async function loadStreams(panel, meta, videoId, videoName, autoplay = false) {
  const heading = h('h3', {}, videoName ? `Streams for ${videoName}` : 'Streams');
  panel.replaceChildren(heading, h('div', { class: 'spinner' }));
  const { streams, errors, hasSources } = await api.listStreams(meta.type, videoId);
  const body = [];
  if (!hasSources) {
    body.push(h('p', { class: 'note' }, 'Paste your Torrentio link in Settings to see streams.'),
      h('a', { class: 'btn primary small', href: '#/settings' }, 'Open settings'));
  } else if (!streams.length && !errors.length) {
    body.push(h('p', { class: 'note' }, 'No streams found for this title.'));
  }
  for (const e of errors) body.push(h('p', { class: 'note err' }, e));

  const ready = streams.filter((s) => s.cached);
  const later = streams.filter((s) => !s.cached);
  const row = (s) => h('button', { class: 'stream', title: s.title, onclick: () => play(meta, videoId, videoName, s, s.cached ? ready : []) },
    h('span', { class: `q${s.theater ? ' cam' : ''}` }, s.theater ? 'CAM' : s.quality || 'SD'),
    h('div', { style: 'min-width:0' },
      h('div', { class: 't' }, s.title),
      h('div', { class: 'm' }, [s.source, s.size, s.seeders != null ? `${s.seeders} seeders` : null].filter(Boolean).join('  ·  '))),
    h('span', { class: `state${s.cached ? ' instant' : ''}` }, s.cached ? (s.theater ? 'Ready · filmed in a cinema' : s.foreign ? 'Ready · not in English' : s.friendly > 0 ? (DEVICE === 'ios' ? 'Ready · best for iPad' : 'Ready · easy to play') : 'Ready') : 'Needs download'));
  if (ready.length) {
    // No proper English copy yet (usually because it's still in theaters): say so up front.
    if (ready.some((s) => s.theater) && !ready.some((s) => !s.theater && !s.foreign)) {
      body.push(h('p', { class: 'note warn' }, ready.every((s) => s.theater)
        ? 'Every copy of this one was filmed with a camera in a cinema, so the picture and sound will be poor (it’s probably still in theaters). A proper copy usually turns up once it’s out to rent or stream.'
        : 'There’s no proper English copy of this one yet: the copies are either filmed with a camera in a cinema (poor picture and sound) or dubbed into another language. It’s probably still in theaters; a proper copy usually turns up once it’s out to rent or stream.'));
    }
    body.push(h('p', { class: 'note' }, DEVICE === 'ios' ? 'Ready streams are already on TorBox. The ones at the top play best on an iPad.' : 'Ready streams are already on TorBox. The ones at the top are the easiest to play.'),
      h('div', { class: 'streams' }, ready.slice(0, 60).map(row)));
  } else if (streams.length) {
    body.push(h('p', { class: 'note' }, 'Nothing for this title is on TorBox yet, so these may not play.'));
  }
  if (later.length) {
    body.push(h('details', { class: 'more' },
      h('summary', {}, `${later.length} more that need downloading first`),
      h('div', { class: 'streams' }, later.slice(0, 40).map(row))));
  }
  panel.replaceChildren(heading, ...body);
  if (autoplay && ready[0]) play(meta, videoId, videoName, ready[0], ready, true);
  else if (autoplay && streams.length) toast('Nothing is ready for this title yet. Pick a stream below.');
}

// ---------- playing ----------
// iPhone/iPad (iPadOS reports itself as a Mac, but with a touch screen), Android, or a computer.
const DEVICE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ? 'ios' : /Android/i.test(navigator.userAgent) ? 'android' : 'desktop';
const ON_MAC = /Mac/.test(navigator.platform);
// On iPhone/iPad, VLC and Infuse open through their x-callback links (VLC played these links when pasted
// in but not via vlc://). Android's VLC opens through an intent link. Computers have no link that opens
// VLC, so there the link is copied and pasted into VLC.
const playLinks = {
  vlc: (url, sub) => `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}${sub ? `&sub=${encodeURIComponent(sub)}` : ''}`,
  infuse: (url) => `infuse://x-callback-url/play?url=${encodeURIComponent(url)}`,
  android: (url, sub) => `intent:${url.replace(/^https?:/, '')}#Intent;scheme=https;package=org.videolan.vlc;type=video/*;${sub ? `S.subtitles_location=${encodeURIComponent(sub)};` : ''}end`,
};
const GET_VLC = {
  ios: { href: 'https://apps.apple.com/app/vlc-media-player/id650377962', label: 'Get VLC on the App Store' },
  android: { href: 'https://play.google.com/store/apps/details?id=org.videolan.vlc', label: 'Get VLC on Google Play' },
  desktop: { href: 'https://www.videolan.org/vlc/', label: 'Get VLC from videolan.org' },
}[DEVICE];
// How to paste a copied link into VLC on this device.
function vlcSteps(copyBtn) {
  if (DEVICE === 'ios') {
    return [h('li', {}, 'Tap ', copyBtn, '.'),
      h('li', {}, 'In VLC, tap ', h('b', {}, 'Browse'), ' in the tabs along the top, then ', h('b', {}, 'Open Network Stream'), '.'),
      h('li', {}, 'Paste the link and tap ', h('b', {}, 'Open Network Stream'), '.')];
  }
  if (DEVICE === 'android') {
    return [h('li', {}, 'Tap ', copyBtn, '.'),
      h('li', {}, 'In VLC, open ', h('b', {}, 'More'), ', then ', h('b', {}, 'New stream'), '.'),
      h('li', {}, 'Paste the link and start it.')];
  }
  return [h('li', {}, 'Click ', copyBtn, '.'),
    ON_MAC
      ? h('li', {}, 'In VLC, choose ', h('b', {}, 'File → Open Network'), ' (Cmd+N).')
      : h('li', {}, 'In VLC, choose ', h('b', {}, 'Media → Open Network Stream'), ' (Ctrl+N).'),
    h('li', {}, 'Paste the link and click ', h('b', {}, ON_MAC ? 'Open' : 'Play'), '.')];
}

// A tiny VLC playlist (.xspf) holding the stream link: opening it starts the video in VLC, no pasting.
// .xspf rather than .m3u because Macs open .m3u in the Music app.
const vlcFileName = (title) => `${title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video'}.xspf`;
function saveVlcFile(title, url) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<playlist xmlns="http://xspf.org/ns/0/" version="1">\n  <trackList>\n    <track>\n      <location>${esc(url)}</location>\n      <title>${esc(title)}</title>\n    </track>\n  </trackList>\n</playlist>\n`;
  const a = h('a', { href: URL.createObjectURL(new Blob([xml], { type: 'application/xspf+xml' })), download: vlcFileName(title) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// Files Torrentio called ready that turned out to be still downloading on TorBox, and files this browser
// couldn't play (this visit only).
const notReadyUrls = new Set();
const cantPlayHere = new Set();
let playSeq = 0;
// `ready` is the title's list of Ready streams, used to offer (or, when autoplaying, jump to) the next
// one if this file turns out to be still downloading.
function play(meta, videoId, videoName, stream, ready = [], autoplay = false, { showSteps = false } = {}) {
  const mine = ++playSeq;
  const title = videoName ? `${meta.name} · ${videoName}` : meta.name;
  const status = h('p', { class: 'note', role: 'status' });
  const nextReady = () => ready.find((s) => s !== stream && !notReadyUrls.has(s.url));
  const check = h('p', { class: 'note check' }, 'Checking that TorBox has this file ready…');
  api.probeStream(stream.url).then((answer) => {
    if (mine !== playSeq || playerEl.hidden) return; // sheet closed or another stream picked
    if (answer !== 'downloading') { check.remove(); return; }
    notReadyUrls.add(stream.url);
    const next = nextReady();
    if (autoplay && next) {
      toast('That file is still downloading on TorBox. Picked the next ready one.');
      play(meta, videoId, videoName, next, ready, true);
      return;
    }
    check.className = 'note err';
    check.replaceChildren(DEVICE === 'ios' ? 'TorBox is still downloading this file, so VLC would only show a “downloading” message. ' : 'TorBox is still downloading this file, so it would only show a “downloading” message. ',
      next
        ? h('button', { class: 'btn small', onclick: () => play(meta, videoId, videoName, next, ready) }, 'Try the next ready stream')
        : 'Try again in a few minutes, or pick another stream.');
  });
  const linkBox = h('textarea', { class: 'link-box', id: 'stream-link', readonly: true, rows: 2, 'aria-label': 'Stream link' });
  linkBox.value = stream.url;
  const remember = () => {
    api.markWatched(slimItem(meta), videoId, videoName);
    api.tasteEvent(slimItem(meta), 'play');
    homeCache = null;
  };
  const steps = h('details', { class: 'more' });
  const copyBtn = h('button', { class: 'btn small' }, 'Copy link');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(stream.url);
      status.textContent = 'Copied. Now switch to VLC.';
    } catch {
      linkBox.focus();
      linkBox.select();
      status.textContent = DEVICE === 'desktop' ? 'Press Ctrl+C (Cmd+C on a Mac) to copy it, then switch to VLC.' : 'Tap Copy in the menu that appears, then switch to VLC.';
    }
    copyBtn.textContent = 'Copied';
    remember();
  };
  copyBtn.onclick = copy;

  const playHere = h('button', {
    class: `btn big${DEVICE === 'ios' ? '' : ' primary'}`,
    onclick: () => { remember(); close(); watchHere(meta, videoId, videoName, stream, ready); },
  }, iconEl('play'), DEVICE === 'ios' ? 'Play here in the browser' : 'Play here');
  let actions;
  let vlcLink = null;
  if (DEVICE === 'ios') {
    vlcLink = h('a', { class: 'btn primary big', href: playLinks.vlc(stream.url), onclick: remember }, iconEl('play'), 'Play in VLC');
    actions = [vlcLink, h('a', { class: 'btn big', href: playLinks.infuse(stream.url), onclick: remember }, 'Play in Infuse')];
  } else if (DEVICE === 'android') {
    vlcLink = h('a', { class: 'btn big', href: playLinks.android(stream.url), onclick: remember }, 'Play in VLC');
    actions = [playHere, vlcLink];
  } else {
    // A computer's VLC has no link that opens it, so hand it a small playlist file to open instead.
    actions = [playHere, h('button', { class: 'btn big', onclick: () => { remember(); saveVlcFile(title, stream.url); vlcHelp.hidden = false; } }, 'Open in VLC')];
  }
  const subToggle = h('input', { type: 'checkbox' });
  subToggle.checked = Subtitles.pref();
  const subNote = h('span', { class: 'note' });
  let subUrl = null;
  const saveSubsBtn = h('button', { class: 'btn small', hidden: true }, 'Save the subtitles file');
  const updateSubs = async () => {
    subUrl = null;
    if (vlcLink) vlcLink.href = DEVICE === 'ios' ? playLinks.vlc(stream.url) : playLinks.android(stream.url);
    saveSubsBtn.hidden = true;
    if (!subToggle.checked) { subNote.textContent = ''; return; }
    subNote.textContent = 'Finding English subtitles…';
    const best = await Subtitles.best(meta.type, videoId, stream.title);
    if (mine !== playSeq || !subToggle.checked) return;
    subUrl = best ? best.url : null;
    if (vlcLink && subUrl) vlcLink.href = DEVICE === 'ios' ? playLinks.vlc(stream.url, subUrl) : playLinks.android(stream.url, subUrl);
    saveSubsBtn.hidden = !subUrl;
    subNote.textContent = !best ? 'No English subtitles found for this one.'
      : DEVICE === 'ios' ? 'They’ll show in VLC. (Infuse can find subtitles itself.)'
      : 'They’ll show when you play it here. You can switch them in the player.';
  };
  subToggle.addEventListener('change', () => { Subtitles.setPref(subToggle.checked); updateSubs(); });
  updateSubs();
  saveSubsBtn.onclick = async () => {
    try {
      const text = await Subtitles.download(subUrl);
      const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/x-subrip' })), download: vlcFileName(title).replace(/\.xspf$/, '.en.srt') });
      document.body.append(a);
      a.click();
      a.remove();
      saveSubsBtn.textContent = 'Saved. Drag it onto the VLC window.';
    } catch (err) {
      saveSubsBtn.textContent = err.message;
    }
  };
  const subsRow = h('label', { class: 'subs-switch' }, subToggle, 'English subtitles', subNote);

  const vlcHelp = h('div', { class: 'vlc-help', hidden: true },
    h('p', {}, h('b', {}, 'Now open the file that just downloaded'), ' (“', vlcFileName(title), '”). It starts the video in VLC.'),
    h('p', { class: 'note' }, 'The first time, your computer may ask which app to use: pick ', h('b', {}, 'VLC'), ' and tick ', h('b', {}, 'Always'), '. After that, Open in VLC is one click and then open the download. Don’t have VLC? ', h('a', { class: 'link', href: GET_VLC.href, target: '_blank', rel: 'noopener' }, 'Get it free'), '.'),
    h('p', { class: 'note' }, 'For subtitles in VLC, save the subtitles file and drag it onto the VLC window: ', saveSubsBtn));
  steps.append(
    h('summary', {}, DEVICE === 'desktop' ? 'Or paste the link into VLC yourself' : 'Play button not working? Paste the link instead'),
    h('ol', { class: 'steps' }, vlcSteps(copyBtn)),
    status,
    linkBox);
  if (showSteps) steps.open = true;

  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => {
    document.removeEventListener('keydown', onKey);
    playerEl.hidden = true;
    playerEl.replaceChildren();
  };
  document.addEventListener('keydown', onKey);
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' },
    h('div', { class: 'sheet-head' },
      h('h2', { id: 'sheet-title' }, title),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', html: ICON.close, onclick: close })),
    h('p', { class: 'sheet-file' }, h('b', {}, [stream.quality, stream.size].filter(Boolean).join(' · ') || 'Stream'), ' ', stream.title),
    check,
    h('div', { class: 'sheet-actions' }, actions),
    subsRow,
    DEVICE === 'desktop' ? vlcHelp : null,
    h('p', { class: 'note' }, DEVICE === 'ios'
      ? 'Not playing after a minute? Come back and pick another Ready stream, ideally an MP4 or x264 one.'
      : 'No picture or no sound? Pick another Ready stream (the “easy to play” ones work best), or use VLC.'),
    steps);
  playerEl.onclick = (e) => { if (e.target === playerEl) close(); };
  playerEl.replaceChildren(sheet);
  playerEl.hidden = false;
  (showSteps ? copyBtn : actions[0]).focus();
}

// ---------- the player in the page ----------
// Plays the file right in the browser. Browsers play H.264 video with ordinary (AAC) sound well; Dolby or
// DTS sound, and some HEVC/HDR files, don't play, so the player watches for that and offers another
// stream or VLC instead.
const POSITIONS_KEY = 'tbs.positions';
function readPositions() {
  try { return JSON.parse(localStorage.getItem(POSITIONS_KEY) || '{}'); } catch { return {}; }
}
function savePosition(videoId, seconds, duration) {
  const all = readPositions();
  if (!duration || seconds < 30 || duration - seconds < 90) delete all[videoId];
  else all[videoId] = { t: Math.floor(seconds), at: Date.now() };
  const newest = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
  try { localStorage.setItem(POSITIONS_KEY, JSON.stringify(Object.fromEntries(newest))); } catch { /* storage unavailable */ }
}
const clock = (s) => {
  const t = Math.floor(s);
  const hh = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(hh ? 2 : 1, '0');
  return `${hh ? `${hh}:` : ''}${mm}:${String(t % 60).padStart(2, '0')}`;
};

let watchSeq = 0;
function watchHere(meta, videoId, videoName, stream, ready = []) {
  const mine = ++watchSeq;
  const title = videoName ? `${meta.name} · ${videoName}` : meta.name;
  const video = h('video', { controls: true, playsinline: true, preload: 'auto' });
  const msg = h('div', { class: 'player-msg' }, h('div', { class: 'spinner' }), h('p', {}, 'Starting…'));
  const note = h('div', { class: 'player-note', role: 'status', hidden: true });
  const fsBtn = h('button', { class: 'icon-btn', 'aria-label': 'Full screen', title: 'Full screen (F)', html: ICON.fullscreen });
  const backBtn = h('button', { class: 'icon-btn', 'aria-label': 'Close the player', title: 'Close (Esc)', html: ICON.back });
  const shell = h('div', { class: 'player', role: 'dialog', 'aria-label': title },
    h('div', { class: 'player-bar' }, backBtn, h('div', { class: 'ttl' }, title), fsBtn), video, msg, note);
  const subs = Subtitles.control(video, { type: meta.type, videoId, fileName: stream.title });
  fsBtn.before(subs.el);

  const nextStream = () => ready.find((s) => s !== stream && !notReadyUrls.has(s.url) && !cantPlayHere.has(s.url));
  const choices = () => {
    const next = nextStream();
    return h('div', { class: 'player-choices' },
      next ? h('button', { class: 'btn primary small', onclick: () => { close(); watchHere(meta, videoId, videoName, next, ready); } }, 'Try the next ready stream') : null,
      h('button', { class: 'btn small', onclick: () => { close(); play(meta, videoId, videoName, stream, ready, false, { showSteps: true }); } }, 'Play in VLC instead'),
      h('button', { class: 'btn small', onclick: () => close() }, 'Close'));
  };
  const problem = (text) => {
    if (mine !== watchSeq) return;
    video.pause();
    note.hidden = true;
    msg.replaceChildren(h('p', {}, text), choices());
    msg.hidden = false;
  };

  let saveTimer = 0;
  let idleTimer = 0;
  let checkedSound = false;
  const wake = () => {
    shell.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (!video.paused) shell.classList.add('idle'); }, 3000);
  };
  const fullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  const toggleFullscreen = () => {
    if (fullscreenEl()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    if (shell.requestFullscreen) return shell.requestFullscreen().catch(() => {});
    if (shell.webkitRequestFullscreen) return shell.webkitRequestFullscreen();
    if (video.webkitEnterFullscreen) return video.webkitEnterFullscreen(); // iPhone
  };
  const onFullscreen = () => {
    const on = Boolean(fullscreenEl());
    fsBtn.innerHTML = on ? ICON.exitFullscreen : ICON.fullscreen;
    fsBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
  };
  const onKey = (e) => {
    if (e.target instanceof HTMLButtonElement && (e.key === ' ' || e.key === 'Enter')) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { if (!fullscreenEl()) close(); return; }
    if (k === 'f') toggleFullscreen();
    else if (k === 'c') subs.toggle();
    else if (k === ' ' || k === 'k') { if (e.target === video) return; video.paused ? video.play() : video.pause(); }
    else if (k === 'arrowright' && e.target !== video) video.currentTime += 10;
    else if (k === 'arrowleft' && e.target !== video) video.currentTime -= 10;
    else return;
    e.preventDefault();
    wake();
  };
  function close() {
    if (mine === watchSeq) watchSeq++;
    if (video.currentTime) savePosition(videoId, video.currentTime, video.duration);
    clearInterval(saveTimer);
    clearTimeout(idleTimer);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('fullscreenchange', onFullscreen);
    document.removeEventListener('webkitfullscreenchange', onFullscreen);
    if (fullscreenEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    video.pause();
    video.removeAttribute('src');
    video.load(); // stop downloading
    shell.remove();
  }

  backBtn.onclick = close;
  fsBtn.onclick = toggleFullscreen;
  shell.addEventListener('mousemove', wake);
  shell.addEventListener('touchstart', wake, { passive: true });
  document.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onFullscreen);
  document.addEventListener('webkitfullscreenchange', onFullscreen);

  const slow = setTimeout(() => {
    if (mine === watchSeq && video.readyState < 1) problem('This is taking a long time to start. TorBox may be slow right now, or this browser can’t open the file.');
  }, 30000);
  video.addEventListener('loadedmetadata', () => {
    clearTimeout(slow);
    if (Number.isFinite(video.duration) && video.duration < PLACEHOLDER_MAX_SECONDS) {
      notReadyUrls.add(stream.url);
      problem('TorBox is still downloading this file, so it only has a short “downloading” clip. Try another ready stream, or come back in a few minutes.');
      return;
    }
    const saved = readPositions()[videoId];
    if (saved && saved.t < video.duration - 90) {
      video.currentTime = saved.t;
      toast(`Picking up where you left off, at ${clock(saved.t)}.`);
    }
  });
  video.addEventListener('playing', () => {
    msg.hidden = true;
    wake();
    if (checkedSound) return;
    checkedSound = true;
    // Give it a few seconds, then check that there's a picture and sound.
    setTimeout(() => {
      if (mine !== watchSeq || video.paused) { checkedSound = false; return; }
      if (video.videoWidth === 0) {
        cantPlayHere.add(stream.url);
        problem('This browser can play this file’s sound but not its picture (it’s probably HEVC or HDR).');
        return;
      }
      const silent = ('webkitAudioDecodedByteCount' in video && video.webkitAudioDecodedByteCount === 0)
        || video.mozHasAudio === false
        || (video.audioTracks && video.audioTracks.length === 0);
      if (silent) {
        note.replaceChildren(
          h('p', {}, 'No sound? This file’s sound is probably Dolby or DTS, which browsers can’t play.'),
          choices(),
          h('button', { class: 'icon-btn note-close', 'aria-label': 'Dismiss', html: ICON.close, onclick: () => { note.hidden = true; } }));
        note.hidden = false;
      }
    }, 4000);
  });
  video.addEventListener('waiting', () => { if (msg.hidden && video.currentTime === 0) msg.hidden = false; });
  video.addEventListener('pause', () => shell.classList.remove('idle'));
  video.addEventListener('ended', () => savePosition(videoId, 0, 0));
  video.addEventListener('error', () => {
    clearTimeout(slow);
    const code = video.error && video.error.code;
    if (code === 2) return problem('Lost the connection to TorBox. Check your internet connection and try again.');
    cantPlayHere.add(stream.url);
    problem('This browser can’t play this file. MP4 or x264 files (marked “easy to play”) work best in a browser.');
  });
  saveTimer = setInterval(() => { if (!video.paused) savePosition(videoId, video.currentTime, video.duration); }, 5000);

  document.body.append(shell);
  video.src = stream.url;
  video.play().catch(() => { if (mine === watchSeq && !video.error) msg.hidden = true; }); // autoplay blocked: the play button is right there
  video.focus();
}

// ---------- settings ----------
async function renderSettings() {
  const rid = renderId;
  const s = await api.getSettings();
  if (stale(rid)) return;
  const input = h('input', { id: 'torrentio-link', type: 'url', placeholder: 'https://torrentio.strem.fun/torbox=…/manifest.json', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const note = h('span', { class: 'note' }, s.hasTorrentio ? `Saved: ${s.torrentio}` : 'No link saved yet.');
  const save = async () => {
    note.className = 'note';
    if (api.isSetupLink(input.value)) {
      if (await useSetupLink(input.value)) renderSettings();
      return;
    }
    try {
      const masked = await api.setTorrentio(input.value);
      input.value = '';
      note.textContent = `Saved: ${masked}. Checking it…`;
      const r = await api.testTorrentio();
      note.textContent = `Working. ${r.ready} of ${r.total} streams for a test movie are ready on TorBox.`;
      homeCache = null;
    } catch (err) {
      note.textContent = err.message;
      note.className = 'note err';
    }
  };

  const relayInput = h('input', { id: 'relay-link', type: 'url', placeholder: 'https://torbox-music-relay.…workers.dev/…', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const relayNote = h('span', { class: 'note' }, s.hasRelay ? `Saved: ${s.relay}` : 'No link saved yet.');
  const saveRelay = async () => {
    relayNote.className = 'note';
    try {
      const masked = await api.setRelay(relayInput.value);
      relayInput.value = '';
      relayNote.textContent = `Saved: ${masked}. Checking it…`;
      const r = await api.testRelay();
      relayNote.textContent = `Working. ${r.music} music and ${r.books} audiobook ${r.books === 1 ? 'title' : 'titles'} found.`;
    } catch (err) {
      relayNote.textContent = err.message;
      relayNote.className = 'note err';
    }
  };

  const setupNote = h('span', { class: 'note' });
  const copySetup = async () => {
    const link = api.setupLink();
    if (!link) { setupNote.textContent = 'Save a link above first.'; return; }
    try {
      await navigator.clipboard.writeText(link);
      setupNote.textContent = 'Copied. Send it only to yourself or someone you trust: it carries your TorBox access.';
    } catch {
      setupNote.textContent = 'Couldn’t copy it in this browser.';
    }
  };

  view.replaceChildren(h('div', { class: 'page' },
    h('h1', {}, 'Settings'),
    h('div', { class: 'field' },
      h('label', { for: 'torrentio-link' }, 'Torrentio link'),
      h('p', {}, 'Paste the Torrentio link or setup link you were sent. It connects this page to TorBox and is kept only in ' + (DEVICE === 'ios' ? 'Safari on this iPad.' : 'this browser.')),
      input,
      h('div', { class: 'inline' }, h('button', { class: 'btn primary small', onclick: save }, 'Save and test'), note)),
    h('div', { class: 'field' },
      h('label', { for: 'relay-link' }, 'Music & Audiobooks link'),
      h('p', {}, 'Paste the music library link you were sent. It lets this page list the music and audiobooks in TorBox. Kept only in ' + (DEVICE === 'ios' ? 'Safari on this iPad.' : 'this browser.')),
      relayInput,
      h('div', { class: 'inline' }, h('button', { class: 'btn primary small', onclick: saveRelay }, 'Save and test'), relayNote)),
    h('div', { class: 'field' },
      h('label', {}, 'Set up another device'),
      h('p', {}, 'Copies a personal link with everything saved above. Open it once on a new device or browser (or paste it into the Torrentio link box) and it’s ready, nothing else to paste.'),
      h('div', { class: 'inline' }, h('button', { class: 'btn small', onclick: copySetup }, 'Copy setup link'), setupNote)),
    h('div', { class: 'field' },
      h('label', {}, 'Player'),
      h('p', {}, DEVICE === 'ios'
        ? 'Videos play in VLC, a free app.'
        : 'Videos play right here in the browser. For files whose sound or picture won’t play, use VLC, a free app.'),
      h('a', { class: 'link', href: GET_VLC.href, target: '_blank', rel: 'noopener' }, GET_VLC.label)),
    h('div', { class: 'field' },
      h('label', {}, 'Your picks'),
      h('p', {}, 'Featured picks learn from what you watch and rate. Reset to start fresh.'),
      h('button', { class: 'btn small', onclick: async () => { await api.resetTaste(); homeCache = null; toast('Picks reset.'); } }, 'Reset my picks'))));
}

async function useSetupLink(text) {
  try {
    const done = await api.applySetupLink(text);
    homeCache = null;
    toast(`All set: ${done.join(' and ')} ${done.length > 1 ? 'are' : 'is'} connected on this ${DEVICE === 'desktop' ? 'browser' : 'device'}.`, 6000);
    return true;
  } catch (err) {
    toast(`That setup link didn’t work: ${err.message}`, 8000);
    return false;
  }
}
route();
