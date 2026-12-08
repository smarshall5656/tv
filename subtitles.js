// English subtitles for any movie or episode, from OpenSubtitles through Stremio's free subtitles add-on.
// The same file runs in the desktop app and on the web page (copy it to the tv repo unchanged).
/* exported Subtitles */
const Subtitles = (() => {
  const SOURCE = 'https://opensubtitles-v3.strem.io/subtitles';
  const PREF = 'tbs.subtitles'; // 'on' (the default) or 'off', remembered for the next video
  const cache = new Map();

  const pref = () => { try { return localStorage.getItem(PREF) !== 'off'; } catch { return true; } };
  const setPref = (on) => { try { localStorage.setItem(PREF, on ? 'on' : 'off'); } catch { /* storage unavailable */ } };

  // Words in a release name, for matching a subtitle to the video file (same release, same timing).
  const words = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/^(19|20)\d\d$/.test(w)));

  // English subtitles for a movie ('movie', 'tt…') or an episode ('series', 'tt…:season:episode'),
  // the best match for the file name first. Never throws: no subtitles is just an empty list.
  async function list(type, videoId, fileName = '') {
    const key = `${type}/${videoId}`;
    if (!cache.has(key)) {
      cache.set(key, fetch(`${SOURCE}/${type}/${videoId}.json`)
        .then((r) => (r.ok ? r.json() : { subtitles: [] }))
        .then((d) => (d.subtitles || []).filter((s) => s.lang === 'eng' && s.url))
        .catch(() => { cache.delete(key); return []; }));
    }
    const subs = await cache.get(key);
    const mine = words(fileName);
    const score = (s) => {
      let n = 0;
      for (const w of words(`${s.subtitleFileName || ''} ${s.movieReleaseName || ''} ${s.releaseGroup || ''}`)) if (mine.has(w)) n++;
      return n;
    };
    return subs
      .map((s, i) => ({ url: s.url, name: String(s.subtitleFileName || s.movieReleaseName || `English ${i + 1}`).replace(/\.(srt|vtt|sub)$/i, ''), score: score(s), i }))
      .filter((s, i, all) => all.findIndex((t) => t.url === s.url) === i)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, 8);
  }
  const best = async (type, videoId, fileName) => (await list(type, videoId, fileName))[0] || null;

  // SRT (or WebVTT) text → [{ start, end, text }] in seconds.
  const seconds = (t) => {
    const m = String(t).trim().replace(',', '.').match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.:](\d{1,3})/);
    return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`) : NaN;
  };
  function parse(text) {
    const cues = [];
    for (const block of String(text).replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n{2,}/)) {
      const lines = block.split('\n');
      const at = lines.findIndex((l) => l.includes('-->'));
      if (at < 0) continue;
      const [a, b] = lines[at].split('-->');
      const start = seconds(a);
      const end = seconds(String(b).trim().split(/\s+/)[0]);
      const body = lines.slice(at + 1).join('\n')
        .replace(/\{\\[^}]*\}/g, '') // styling codes from converted .ass files
        .replace(/<(?!\/?[biu]>)[^>]*>/gi, '') // keep only <b>, <i>, <u>
        .trim();
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && body) cues.push({ start, end, text: body });
    }
    return cues;
  }
  async function download(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Subtitles didn’t download (${res.status}).`);
    return res.text();
  }

  // Puts cues on the video, shifted by `offset` seconds (positive shows them later). One track per video.
  function show(video, cues, offset = 0) {
    let track = video.__tbsSubs;
    if (!track) {
      track = video.addTextTrack('subtitles', 'English', 'en');
      video.__tbsSubs = track;
    }
    track.mode = 'hidden'; // cues are only reachable while the track isn't disabled
    while (track.cues && track.cues.length) track.removeCue(track.cues[0]);
    for (const c of cues) {
      const start = c.start + offset;
      if (start + (c.end - c.start) <= 0) continue;
      track.addCue(new VTTCue(Math.max(0, start), c.end + offset, c.text));
    }
    track.mode = cues.length ? 'showing' : 'disabled';
  }

  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else if (k === 'html') n.innerHTML = v;
      else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.filter((k) => k != null));
    return n;
  };
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10.2a2.4 2.4 0 1 0 0 3.6M17 10.2a2.4 2.4 0 1 0 0 3.6" stroke-linecap="round"/></svg>';

  // A subtitles button and menu for a player bar: Off, the English choices, and a timing fix.
  // Starts with the best match on when subtitles were on last time. Returns { el, current(), toggle() }.
  function control(video, { type, videoId, fileName = '' }) {
    let choices = null;
    let chosen = null; // the selected subtitle, or null for off
    let cues = [];
    let offset = 0;
    let seq = 0;
    const btn = el('button', { class: 'icon-btn subs-btn', title: 'Subtitles (C)', 'aria-label': 'Subtitles', 'aria-haspopup': 'true', 'aria-expanded': 'false', html: ICON });
    const panel = el('div', { class: 'subs-panel', role: 'menu', hidden: true });
    const wrap = el('div', { class: 'subs' }, btn, panel);
    const status = el('p', { class: 'subs-status' });
    const timing = el('span', {}, '');

    const paint = () => {
      btn.classList.toggle('on', Boolean(chosen));
      const opt = (label, sub) => el('button', {
        class: `subs-opt${(sub ? chosen && chosen.url === sub.url : !chosen) ? ' on' : ''}`, role: 'menuitemradio', title: label,
        'aria-checked': String(sub ? Boolean(chosen && chosen.url === sub.url) : !chosen), onclick: () => pick(sub),
      }, label);
      timing.textContent = offset ? `${offset > 0 ? '+' : ''}${offset.toFixed(1)} s` : 'In sync';
      panel.replaceChildren(
        el('b', { class: 'subs-head' }, 'Subtitles'),
        opt('Off', null),
        ...(choices || []).map((s, i) => opt(`English${choices.length > 1 ? ` ${i + 1}` : ''} · ${s.name}`, s)),
        status,
        chosen ? el('div', { class: 'subs-timing' }, 'Out of sync?',
          el('button', { class: 'btn small', onclick: () => shift(-0.5) }, 'Earlier'), timing,
          el('button', { class: 'btn small', onclick: () => shift(0.5) }, 'Later')) : null);
    };
    const shift = (by) => { offset = Math.round((offset + by) * 10) / 10; show(video, cues, offset); paint(); };
    async function pick(sub, remember = true) {
      const mine = ++seq;
      if (remember) setPref(Boolean(sub));
      chosen = sub;
      offset = 0;
      if (!sub) { cues = []; show(video, cues); status.textContent = ''; return paint(); }
      status.textContent = 'Loading subtitles…';
      paint();
      try {
        const parsed = parse(await download(sub.url));
        if (mine !== seq) return;
        cues = parsed;
        show(video, cues, offset);
        status.textContent = cues.length ? '' : 'That subtitle file was empty. Try another.';
      } catch (err) {
        if (mine !== seq) return;
        status.textContent = err.message;
      }
      paint();
    }
    async function ready() {
      if (choices) return choices;
      status.textContent = 'Finding English subtitles…';
      choices = await list(type, videoId, fileName);
      status.textContent = choices.length ? '' : 'No English subtitles found for this one.';
      paint();
      return choices;
    }
    const open = (on) => {
      panel.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      if (on) { paint(); ready(); }
    };
    btn.addEventListener('click', (e) => { e.stopPropagation(); open(panel.hidden); });
    panel.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => open(false));
    const toggle = async () => {
      if (chosen) return pick(null);
      const all = await ready();
      if (all[0]) pick(all[0]);
    };
    if (pref()) ready().then((all) => { if (all[0] && !chosen) pick(all[0], false); });
    paint();
    return { el: wrap, current: () => chosen, toggle };
  }

  return { list, best, parse, control, pref, setPref, download };
})();
if (typeof module !== 'undefined') module.exports = Subtitles; // for tests
