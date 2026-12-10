// nav.js - finding things: a search box (Ctrl+K) that jumps to any page or runs an action by plain words,
// and three first-time tips that point at the main controls once and never come back after "Got it".
'use strict';
const Nav = (() => {
  const curR = () => (S.song && S.song.analysis) ? S.song : null;
  const needSong = f => () => { const r = curR(); if (!r) { toast('Add a song first: press "Add song" at the top.'); go('studio'); return; } f(r); };
  const quick = k => () => { const r = curR(); if (!r) { go('instrumental'); return; } Sections.studio.quick(r, k); };
  const G = {
    inst: '<path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path class="g-frame" d="M3 4l18 16"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path class="g-frame" d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    stems: '<path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path class="g-frame" d="M2 21h20"/>',
    page: '<rect x="4" y="3" width="16" height="18" rx="2"/><path class="g-frame" d="M8 8h8M8 12h8M8 16h5"/>',
    song: '<circle cx="12" cy="12" r="8"/><circle class="g-frame" cx="12" cy="12" r="3"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path class="g-frame" d="m16 16 4.5 4.5"/>'
  };
  function commands() {
    const C = [
      ['Make instrumental', 'Take the vocals out of the song, then download or keep it', 'instrumental karaoke remove vocals no vocals without vocals backing track beat download', 'inst', quick('inst')],
      ['Vocals only', 'Just the singing (a cappella)', 'acapella a cappella vocal isolate voice singing singer', 'mic', quick('vocals')],
      ['Split instruments', 'Stems mixer: vocals, drums, bass, the rest', 'stems separate split drums bass guitar mixer solo mute volume download', 'stems', () => go('stems')],
      ['Find lyrics', 'The words, timed to the song', 'lyrics words text karaoke sing along', 'page', () => go('lyrics')],
      ['See notes and chords', 'Every part, its notes and sheet music', 'notes chords sheet music score midi musicxml transcription tabs melody bass', 'page', () => go('explorer')],
      ['Learn on piano', 'Falling notes and lessons', 'learn piano lesson teach practice play keys falling notes', 'page', () => go('teacher')],
      ['Free play piano', 'Play with your computer keyboard, mouse or MIDI; record it', 'free play piano keyboard computer keys typing play keys letters record jam instrument', 'page', () => go('piano')],
      ['Change my computer keys', 'Pick which letter plays which note', 'keys keyboard mapping letters assign layout custom', 'page', () => { go('piano'); setTimeout(() => document.getElementById('kpEdit')?.click(), 150); }],
      ['Daily challenge', 'Two bars to clear today for +75 XP', 'daily challenge today mission', 'star', () => Game.startDaily()],
      ['Cut a sample or loop', 'Crop, loop, slice into pads', 'sample cut crop trim loop slice chop pads', 'page', () => go('sampler')],
      ['Change tempo or pitch', 'Slow down, speed up or change key (in the Sampler)', 'slow down speed up faster slower tempo bpm key transpose pitch shift', 'page', () => go('sampler')],
      ['Remix the style', 'Piano, strings, synthwave and more', 'remix style arrangement cover piano strings synthwave lofi jazz', 'page', () => go('remix')],
      ['Build a song', 'Put clips together on a timeline', 'build arrange combine clips timeline make a song', 'page', () => go('builder')],
      ['Mashup two songs', 'Vocals of one song over the beat of another', 'mashup fuse fuser combine two songs blend', 'page', () => go('fuse')],
      ['Song overview', 'Tempo, key, chords and the song map', 'overview home song tempo key bpm chords map info', 'song', () => go('studio')],
      ['Beat analysis (advanced)', 'Kick, snare, hats, bass and swing in detail', 'beat analysis rebuild drums kick snare hihat swing advanced export midi', 'page', () => go('rebuild')],
      ['Add a song', 'Open an audio, video or MIDI file', 'add upload import open file song mp3 wav flac midi video', 'plus', () => document.getElementById('addIn').click()],
      ['Record from the microphone', 'Sing or play, then analyse it', 'record microphone mic voice capture', 'mic', () => { go('studio'); setTimeout(() => { const b = document.getElementById('sRec'); if (b) { b.scrollIntoView({ block: 'center' }); b.click(); } }, 150); }],
      ['My library', 'Songs, clips, built songs, samples, remixes', 'library saved files clips songs samples remixes my stuff', 'page', () => go('library')],
      ['Back up my library', 'Download everything you made', 'backup back up export save all download', 'page', () => { go('library'); setTimeout(() => document.getElementById('libBackup')?.click(), 200); }],
      ['Visualizer', 'Full-screen lightshow for the music', 'visualizer visualiser lights lightshow fullscreen', 'star', () => Game.openViz()],
      ['My level and achievements', 'XP, day streak, stars, achievements', 'xp level streak progress achievements stars rewards', 'star', () => document.getElementById('hud')?.click()]
    ].map(([t, d, k, g, run]) => ({ t, d, k, g, run }));
    (S.refs || []).filter(r => r.analysis).forEach(r => C.push({ t: 'Open ' + r.name.replace(/\.[a-z0-9]{2,4}$/i, ''), d: 'Song', k: 'open song ' + r.name.toLowerCase(), g: 'song', run: () => { if (S.song !== r) { Player.stop(); activate(r); } go('studio'); } }));
    return C;
  }
  function score(c, q) {
    if (!q) return 1; const toks = q.toLowerCase().split(/\s+/).filter(Boolean), t = c.t.toLowerCase(), all = t + ' ' + c.d.toLowerCase() + ' ' + c.k;
    let s = 0;
    for (const w of toks) { const words = all.split(/[^a-z0-9]+/); if (t.startsWith(w)) s += 5; else if (words.some(x => x.startsWith(w))) s += t.includes(w) ? 3 : 2; else if (all.includes(w)) s += 1; else return 0; }
    return s;
  }
  let pal = null;
  function open() {
    if (pal) return; const o = document.createElement('div'); o.className = 'pal'; o.id = 'pal';
    o.innerHTML = `<div class="pal-box card" role="dialog" aria-label="Search"><div class="pal-in"><svg class="glyph" viewBox="0 0 24 24">${G.search}</svg><input type="text" id="palQ" placeholder="What do you want to do? Try 'instrumental' or 'slow down'" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div><div class="pal-list" id="palList" role="listbox"></div></div>`;
    document.body.appendChild(o); pal = { o, sel: 0, items: [] };
    const q = o.querySelector('#palQ'), list = o.querySelector('#palList');
    const draw = () => {
      const all = commands(), v = q.value.trim(); pal.items = all.map(c => ({ c, s: score(c, v) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 9).map(x => x.c);
      if (!v) pal.items = all.slice(0, 8); pal.sel = Math.min(pal.sel, Math.max(0, pal.items.length - 1));
      list.innerHTML = pal.items.length ? pal.items.map((c, i) => `<button class="pal-it${i === pal.sel ? ' on' : ''}" data-i="${i}" role="option"><svg class="glyph" viewBox="0 0 24 24">${G[c.g] || G.page}</svg><span><b>${esc(c.t)}</b><small>${esc(c.d)}</small></span></button>`).join('') : `<p class="small muted" style="padding:12px">Nothing matches "${esc(v)}". Try other words, like "drums", "lyrics" or "loop".</p>`;
    };
    const run = i => { const c = pal.items[i]; if (!c) return; close(); setTimeout(() => c.run(), 0); };
    q.oninput = () => { pal.sel = 0; draw(); };
    q.onkeydown = e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); pal.sel = Math.min(pal.items.length - 1, pal.sel + 1); draw(); list.children[pal.sel]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); pal.sel = Math.max(0, pal.sel - 1); draw(); list.children[pal.sel]?.scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter') { e.preventDefault(); run(pal.sel); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
      e.stopPropagation();
    };
    list.onclick = e => { const b = e.target.closest('[data-i]'); if (b) run(+b.dataset.i); };
    o.onclick = e => { if (e.target === o) close(); };
    draw(); setTimeout(() => q.focus(), 0); dismissTip('search');
  }
  function close() { if (!pal) return; pal.o.remove(); pal = null; }
  function mountButton() {
    const host = document.querySelector('#top .actions'); if (!host || document.getElementById('palBtn')) return;
    const b = document.createElement('button'); b.id = 'palBtn'; b.className = 'palbtn'; b.title = 'Search (Ctrl+K)'; b.setAttribute('aria-label', 'Search: find any tool or action');
    b.innerHTML = `<svg class="glyph" viewBox="0 0 24 24">${G.search}</svg><span>Search</span><kbd>Ctrl K</kbd>`; b.onclick = open; host.insertBefore(b, host.firstChild);
  }
  document.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '') || (e.target && e.target.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); pal ? close() : open(); return; }
    if (e.key === '/' && !typing && !pal && !document.getElementById('viz')) { e.preventDefault(); open(); }
  }, true);

  // ---------- first-time tips ----------
  const TIPS = [
    ['actions', '#quickCard', 'Start here', 'Pick what you want to do. <b>Make instrumental</b> takes the vocals out in one click.'],
    ['search', '#palBtn', 'Find anything', (matchMedia('(pointer: coarse)').matches ? 'Tap here' : 'Press <b>Ctrl+K</b>') + ' and type what you want, like "slow down", "drums" or "lyrics".'],
    ['hud', '#hud', 'Your progress', 'Your level, day streak and today\'s challenge live here.']
  ];
  const seen = () => lsGet('tips', {}) || {};
  function dismissTip(id) { const s = seen(); if (s[id]) return; s[id] = Date.now(); lsSet('tips', s); const t = document.getElementById('tipBub'); if (t && t.dataset.id === id) t.remove(); }
  function showTip() {
    if (document.getElementById('tipBub') || document.querySelector('.overlay,.celebrate,.pal,.viz,#hudPop')) return;
    const s = seen(), tip = TIPS.find(([id, sel]) => !s[id] && document.querySelector(sel)); if (!tip) return;
    const [id, sel, title, text] = tip, el = document.querySelector(sel), r = el.getBoundingClientRect(); if (!r.width || r.top > innerHeight - 60 || r.bottom < 0) return;
    const b = document.createElement('div'); b.id = 'tipBub'; b.className = 'tipbub'; b.dataset.id = id;
    b.innerHTML = `<b>${title}</b><p>${text}</p><div class="row" style="justify-content:space-between"><span class="tiny muted">${TIPS.findIndex(t => t[0] === id) + 1} of ${TIPS.length}</span><button class="primary" id="tipOk">Got it</button></div>`;
    document.body.appendChild(b);
    const bw = b.offsetWidth, x = Math.max(12, Math.min(innerWidth - bw - 12, r.left + r.width / 2 - bw / 2)), below = r.bottom + 12 + b.offsetHeight < innerHeight;
    b.style.left = x + 'px'; b.style.top = (below ? r.bottom + 12 : Math.max(12, r.top - b.offsetHeight - 12)) + 'px'; b.style.setProperty('--ax', (r.left + r.width / 2 - x) + 'px'); b.classList.add(below ? 'down' : 'up');
    el.classList.add('tip-glow'); const done = () => { el.classList.remove('tip-glow'); dismissTip(id); setTimeout(showTip, 600); };
    b.querySelector('#tipOk').onclick = done;
  }
  let tT = 0; const tipSoon = () => { clearTimeout(tT); tT = setTimeout(showTip, 1400); };
  function mount() {
    mountButton(); const m = document.getElementById('main'); if (m) new MutationObserver(tipSoon).observe(m, { childList: true }); tipSoon();
    addEventListener('resize', () => { const t = document.getElementById('tipBub'); if (t) { t.remove(); tipSoon(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else setTimeout(mount, 0);
  return { open, close, commands, score, showTip, resetTips() { lsSet('tips', {}); } };
})();
