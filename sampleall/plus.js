// plus.js - what makes SampleAll work as one: the PC helper kept awake, seamless game loops, songs prepared in the
// background, one Library drawer on every Create page, and a one-minute "check everything".
'use strict';

// ---------- the helper on this PC (server.ps1) stops after 3 idle hours; while SampleAll is open it is never idle ----------
const Helper = (() => {
  const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !IN_CLAUDE; let down = false;
  async function ping() { try { const r = await fetch('manifest.webmanifest?hb=' + Date.now(), { cache: 'no-store' }); return r.ok; } catch (e) { return false; } }
  function banner(show) {
    let b = document.getElementById('helperDown');
    if (!show) { if (b) b.remove(); return; }
    if (b) return; b = document.createElement('div'); b.id = 'helperDown'; b.className = 'helperdown';
    b.innerHTML = `<b>SampleAll's helper on this PC has stopped.</b> <span>Songs you have open keep working; opening, separating and saving new things need it. Close this window and open SampleAll from its shortcut, then press Try again.</span><button id="helperRetry">Try again</button>`;
    document.body.appendChild(b); b.querySelector('#helperRetry').onclick = async () => { if (await ping()) { down = false; banner(false); toast('The helper is back.'); } else toast('Still stopped: open SampleAll from its shortcut on your desktop.', 6000); };
  }
  async function beat() { const ok = await ping(); if (!ok && !down) { down = true; banner(true); } else if (ok && down) { down = false; banner(false); } }
  if (local) { setInterval(beat, 4 * 60 * 1000); document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); }); }
  return { ping, local, get down() { return down; } };
})();

// ---------- seamless loops for games and videos ----------
// Whole bars only; the audio just past the loop's end is blended into its start (so the join is continuous), a render's
// reverb tail wraps round into the start, and the level is set like finished game music (about -14 LUFS, peaks under -1 dB).
const GameLoop = (() => {
  function make(buf, o) {
    /* bar lines: from the song's tempo map when it has one (a drifting song's bars are not all the same length) */
    const M = o.meter || 4, barT = b => o.seq ? Song.beatToSec(o.seq, b * M) : (o.offset || 0) + b * M * 60 / (o.bpm || 120);
    const sr = buf.sampleRate, barS = M * 60 / (o.bpm || 120), a0 = Math.max(0, barT(o.startBar || 0)), tail = o.tail || 0;
    const avail = buf.duration - a0 - tail, n = o.bars ? Math.max(1, Math.min(o.bars, Math.floor(avail / barS + 0.25))) : Math.max(1, Math.round(avail / barS));
    const L = Math.round((barT((o.startBar || 0) + n) - barT(o.startBar || 0)) * sr), a = Math.round(a0 * sr), cf = Math.round(0.02 * sr), chs = [];
    /* the render's echo only wraps when the loop runs to the end of the music; a loop from the middle blends into what follows */
    const wrap = tail > 0 && a + L >= Math.round((buf.duration - tail) * sr) - Math.round(0.1 * sr), T = wrap ? tail : 0;
    for (let c = 0; c < 2; c++) {
      const x = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)), y = new Float32Array(L);
      for (let i = 0; i < L; i++) y[i] = x[a + i] || 0;
      // what follows the loop end: a render's tail wraps round whole (it is the echo of the last notes); a cut from inside
      // a song only crossfades for a moment (beyond that it is the next bar's music, not an echo)
      const after = Math.min(x.length - (a + L), T ? Math.round((T + 0.5) * sr) : cf);
      for (let i = 0; i < after && i < L; i++) { const w = T ? 1 : 1 - i / cf; y[i] = y[i] * (T ? 1 : i / cf) + x[a + L + i] * w; }
      /* nothing after the loop to blend from (a cut clip): a 3 ms fade at each end so the join cannot click */
      if (after < cf && !T) { const f = Math.min(Math.round(0.003 * sr), L >> 2); for (let i = 0; i < f; i++) { y[i] *= i / f; y[L - 1 - i] *= i / f; } }
      chs.push(y);
    }
    // level: RMS to about -15 dBFS, then a soft limit keeps peaks under -1 dBFS
    let e = 0, m = 0; for (const y of chs) for (let i = 0; i < y.length; i += 3) { e += y[i] * y[i]; m++; }
    const rms = Math.sqrt(e / Math.max(1, m)), g = o.gain != null ? o.gain : rms > 1e-5 ? Math.min(6, 0.178 / rms) : 1, lim = v => { const s = v * g, a2 = Math.abs(s); return a2 < 0.75 ? s : Math.sign(s) * (0.75 + 0.14 * Math.tanh((a2 - 0.75) / 0.14)); };
    for (const y of chs) for (let i = 0; i < y.length; i++) y[i] = lim(y[i]);
    const out = new AudioBuffer({ numberOfChannels: 2, length: L, sampleRate: sr }); out.copyToChannel(chs[0], 0); out.copyToChannel(chs[1], 1);
    return { buf: out, bars: n, secs: L / sr, gain: g };
  }
  function repeat(b, minSec) { const k = Math.max(1, Math.ceil(minSec / b.duration)), out = new AudioBuffer({ numberOfChannels: 2, length: b.length * k, sampleRate: b.sampleRate }); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c), y = new Float32Array(b.length * k); for (let r = 0; r < k; r++) y.set(x, r * b.length); out.copyToChannel(y, c); } return out; }
  // the dialog: how many bars and from where, hear it go round, then save it
  function open(buf, o) {
    const barS = (o.meter || 4) * 60 / (o.bpm || 120), total = Math.max(1, Math.round((buf.duration - (o.tail || 0) - (o.offset || 0)) / barS)); let cur = null, playing = false;
    const name = IO.safeName((o.name || 'loop') + ' game loop');
    Dialog.open(`<h2>Game loop</h2><p class="small muted">A loop that goes round without a gap or a click, levelled like game music. ${o.bpm ? `${Math.round(o.bpm)} BPM, ` : ''}${total} bar${total > 1 ? 's' : ''} available.</p>
      <div class="row"><label class="small muted" for="glBars">Length</label><select id="glBars"><option value="0">All of it</option>${[1, 2, 4, 8, 16, 32].filter(b => b < total).map(b => `<option value="${b}" ${b === (o.bars || 8) && total > b ? 'selected' : ''}>${b} bar${b > 1 ? 's' : ''}</option>`).join('')}</select>
        <label class="small muted" for="glFrom">from bar</label><input type="number" id="glFrom" min="1" max="${total}" value="${(o.startBar || 0) + 1}" style="width:70px"></div>
      <div class="row"><button class="primary" id="glPlay">▶ Hear it loop</button><span class="small mono muted" id="glInfo"></span></div>
      <div class="row"><button id="glWav">Download WAV (one loop, perfect join)</button><button id="glMp3">MP3 (for games and phones)</button></div>
      <p class="small muted">Use the WAV where you can: it joins perfectly. MP3s carry a tiny silence at the join, so the MP3 holds the loop several times over (about a minute) and the join comes round rarely.</p>
      <div class="row" style="justify-content:flex-end"><button id="glClose">Close</button></div>`, sh => {
      const q = id => sh.querySelector(id);
      const build = () => { const bars = +q('#glBars').value, from = Math.max(0, (+q('#glFrom').value || 1) - 1); cur = make(buf, { ...o, bars: bars || null, startBar: from }); q('#glInfo').textContent = `${cur.bars} bar${cur.bars > 1 ? 's' : ''} · ${cur.secs.toFixed(2)} s a time round`; return cur; };
      const stop = () => { if (playing) { Player.stop(); playing = false; q('#glPlay').textContent = '▶ Hear it loop'; } };
      build(); q('#glBars').onchange = () => { stop(); build(); }; q('#glFrom').onchange = () => { stop(); build(); };
      q('#glPlay').onclick = () => { if (playing) return stop(); build(); Player.play([{ buf: cur.buf }], { from: 0, loop: [0, cur.buf.duration] }); playing = true; q('#glPlay').textContent = '■ Stop'; };
      q('#glWav').onclick = () => { build(); IO.save(name + '.wav', IO.wav(cur.buf)); };
      q('#glMp3').onclick = async e => { build(); const b = e.currentTarget, was = b.textContent; b.disabled = true; try { IO.save(name + '.mp3', await IO.mp3(repeat(cur.buf, 55), 192, p => { b.textContent = `Encoding ${Math.round(p * 100)}%`; })); } catch (er) { toast('MP3 could not be made here: ' + esc(er.message || er), 6000); } finally { b.disabled = false; b.textContent = was; } };
      q('#glClose').onclick = () => { stop(); Dialog.close(); };
    });
  }
  /* the strongest stretch of a song (by bar loudness and movement), for a loop that sounds like the song at its best */
  function bestBars(buf, bpm, meter, bars = 8, offset = 0) {
    const barS = meter * 60 / bpm, sr = buf.sampleRate, x = buf.getChannelData(0), n = Math.floor((buf.duration - offset) / barS), e = [];
    for (let b = 0; b < n; b++) { const a = Math.round((offset + b * barS) * sr), z = Math.round((offset + (b + 1) * barS) * sr); let s2 = 0, c = 0; for (let i = a; i < z && i < x.length; i += 64) { s2 += x[i] * x[i]; c++; } e.push(Math.sqrt(s2 / Math.max(1, c))); }
    let best = 0, bs = -1; for (let b = 0; b + bars <= n; b += Math.min(4, bars)) { let m = 0; for (let k = 0; k < bars; k++) m += e[b + k]; if (m > bs) { bs = m; best = b; } } return best;
  }
  return { make, open, repeat, bestBars };
})();

// ---------- songs prepared in the background ----------
// While the PC is otherwise idle (nothing playing, nothing being worked on, no clicks or keys for a while), each song in
// the Library is split into its parts once and saved, so instrumentals, vocals and stems are ready instantly everywhere.
const Prep = (() => {
  let lastInput = Date.now(), cur = null, busy = false; const done = new Set(lsGet('prepDone', [])), failed = new Set(lsGet('prepFail', []));
  ['pointerdown', 'keydown', 'wheel'].forEach(ev => window.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true }));
  const on = () => lsGet('prep', true) !== false;
  const idle = () => !Player.playing && !S.busy && !(S.refs || []).some(r => r.sepP || r.trBusy || (r.analysis == null && !r.failed)) && !(S.bld && S.bld.busy) && !(S.fuse && S.fuse.busy) && Date.now() - lastInput > 45000;
  async function list() { const songs = await Store.listItems('song'); return songs.filter(s => s.hash && (s.duration || 0) <= 600); }
  async function isReady(it) { if (done.has(it.hash)) return true; if (failed.has(it.hash)) return false; const ok = await StemCache.has({ hash: it.hash }); if (ok) { done.add(it.hash); lsSet('prepDone', [...done]); } return ok; }
  async function tick() {
    if (busy || !on() || !StemCache.ok() || !idle()) return; busy = true;
    try {
      const songs = await list(); let next = null; for (const it of songs) { if (S.refs.some(x => x.hash === it.hash)) continue; if (!(await isReady(it)) && !failed.has(it.hash)) { next = it; break; } }
      if (!next) return;
      /* songs that are open get split on their own Song page, with progress shown there; here only closed ones, from a private copy */
      let r = null;
      { const blob = await Store.getBlob(next.id); if (!blob) { failed.add(next.hash); return; } r = { id: 'prep_' + next.id, name: next.name, hash: next.hash, buffer: await AC().decodeAudioData(await blob.arrayBuffer()), source: 'file', bg: true }; }
      cur = next.name; refreshUI();
      await Sections.studio.separate(r, 'bg');
      if (r.stemBufs && r.stemSaved) { done.add(next.hash); lsSet('prepDone', [...done]); }
      else if (r.sepErr) { failed.add(next.hash); lsSet('prepFail', [...failed]); }
      { r.buffer = null; r.stemBufs = null; r.instBuf = null; r.acapBuf = null; }
    } catch (e) { console.warn('background preparation', e); }
    finally { cur = null; busy = false; refreshUI(); }
  }
  setInterval(() => { tick(); }, 20000);
  async function status() { const songs = await list(); let ready = 0; for (const it of songs) if (await isReady(it)) ready++; return { total: songs.length, ready, current: cur, on: on() }; }
  function refreshUI() { document.querySelectorAll('[data-prep-status]').forEach(el => paint(el)); }
  async function paint(el) { const s = await status(); el.innerHTML = s.total ? `${s.on ? (s.current ? `Preparing <b>${esc(s.current.replace(/\.[^.]+$/, ''))}</b> · ` : '') : ''}${s.ready} of ${s.total} song${s.total > 1 ? 's' : ''} ready${s.ready < s.total ? (s.on ? (s.current ? '' : ' · the rest get done while the PC is idle') : ' · paused') : ' ✓'}` : 'No songs in your library yet'; }
  return { status, paint, isReady, tick, setOn: v => { lsSet('prep', !!v); refreshUI(); if (v) tick(); }, on, ready: hash => done.has(hash), forget: hash => { done.delete(hash); failed.delete(hash); lsSet('prepDone', [...done]); lsSet('prepFail', [...failed]); } };
})();

// ---------- the Library drawer: everything you have, on every Create page ----------
const Drawer = (() => {
  const PAGES = ['builder', 'fuse', 'sampler', 'remix', 'maker'];
  const st = () => S.drawer || (S.drawer = { open: false, tab: 'all', q: '', items: null, at: 0, playing: null });
  async function load() {
    const s = st(); s.at = S.clipsChanged || 0;
    const [songs, clips, samples, remixes] = await Promise.all(['song', 'clip', 'sample', 'remix'].map(k => Store.listItems(k)));
    const open = (S.refs || []).filter(r => r.buffer && r.source !== 'clip' && !songs.some(x => x.hash && x.hash === r.hash)).map(r => ({ v: 'ref:' + r.id, k: 'song', name: r.name, sub: `${fmtSec(r.buffer.duration)} · open now${r.source === 'demo' ? ' · example' : ''}` }));
    s.items = open.concat(
      songs.map(x => ({ v: 'lib:' + x.id, k: 'song', name: x.name, sub: `${fmtSec(x.duration || 0)}${Prep.ready(x.hash) ? ' · parts ready' : ''}`, hash: x.hash })),
      clips.map(x => ({ v: 'clip:' + x.id, k: 'clip', name: x.name, sub: `${fmtSec(x.duration || 0)}${x.bpm ? ' · ' + Math.round(x.bpm) + ' BPM' : ''}${x.key ? ' · ' + Theory.keyName(x.key) : ''}${x.label ? ' · ' + x.label : ''}`, dur: x.duration || 0 })),
      samples.map(x => ({ v: 'smp:' + x.id, k: 'sample', name: x.name, sub: `${fmtSec(x.duration || 0)}${x.bpm ? ' · ' + Math.round(x.bpm) + ' BPM' : ''}`, dur: x.duration || 0 })),
      remixes.map(x => ({ v: 'rmx:' + x.id, k: 'remix', name: x.name, sub: x.arrangement ? `${Math.ceil(x.arrangement.lengthBeats / (x.arrangement.meter || 4))} bars · ${Math.round(x.arrangement.bpm)} BPM` : '' })));
    paint();
  }
  // what each page can do with each kind of thing
  function actions(it) {
    const sec = S.section, k = it.k;
    if (sec === 'builder') return [['add', 'Add']];
    if (sec === 'fuse') return (k === 'song' || (it.dur || 99) >= 3) ? [['beat', 'Beat'], ['voc', 'Vocals']] : [];
    if (sec === 'sampler') return [['sample', 'Open']];
    if (sec === 'remix') return k === 'song' ? [['remix', 'Remix it']] : [];
    if (sec === 'maker') return k === 'song' ? [['make', 'Use']] : [];
    return [];
  }
  function html() {
    const s = st(), list = (s.items || []).filter(it => (s.tab === 'all' || it.k === s.tab) && (!s.q || it.name.toLowerCase().includes(s.q.toLowerCase())));
    return `<div class="dr-head"><b>Library</b><button class="icon ghost" id="drClose" aria-label="Close the library">✕</button></div>
      <input type="search" id="drQ" placeholder="Search your songs and clips" value="${esc(s.q)}">
      <div class="seg dr-tabs">${[['all', 'All'], ['song', 'Songs'], ['clip', 'Clips'], ['sample', 'Samples'], ['remix', 'Remixes']].map(([k, l]) => `<button data-drt="${k}" class="${s.tab === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="dr-list">${s.items == null ? '<p class="small muted">Loading…</p>' : list.length ? list.map(it => `<div class="dr-it" draggable="${S.section === 'builder'}" data-drv="${esc(it.v)}"><span class="dr-k ${it.k}">${it.k === 'song' ? '♪' : it.k === 'clip' ? '✂' : it.k === 'sample' ? '◉' : '⟲'}</span><span class="dr-t"><b title="${esc(it.name)}">${esc(it.name.replace(/\.[a-z0-9]{2,4}$/i, ''))}</b><small>${esc(it.sub)}</small></span>
        <button class="icon" data-drp="${esc(it.v)}" aria-label="Listen">${s.playing === it.v ? '■' : '▶'}</button>${actions(it).map(([a, l]) => `<button data-dra="${a}" data-drv2="${esc(it.v)}">${l}</button>`).join('')}</div>`).join('') : `<p class="small muted">${s.q ? 'Nothing matches.' : 'Nothing here yet.'}</p>`}</div>
      ${S.section === 'builder' ? '<p class="small muted">Drag anything onto a track to put it exactly there.</p>' : ''}
      <p class="small muted" data-prep-status></p>`;
  }
  function paint() {
    const s = st(); let tab = document.getElementById('drTab'), pane = document.getElementById('drPane'); const show = PAGES.includes(S.section);
    if (!tab) { tab = document.createElement('button'); tab.id = 'drTab'; tab.className = 'dr-tab'; tab.innerHTML = '<span>Library</span>'; tab.onclick = () => { s.open = !s.open; if (s.open && (s.items == null || s.at !== (S.clipsChanged || 0))) load(); paint(); }; document.body.appendChild(tab); }
    if (!pane) { pane = document.createElement('aside'); pane.id = 'drPane'; pane.className = 'dr-pane'; pane.setAttribute('aria-label', 'Library'); document.body.appendChild(pane); }
    tab.hidden = !show || s.open; pane.hidden = !show || !s.open; document.body.classList.toggle('dr-on', show && s.open);
    if (!show || !s.open) return;
    if (s.at !== (S.clipsChanged || 0) && s.items) { s.items = null; load(); }
    const q0 = document.activeElement && document.activeElement.id === 'drQ' ? document.activeElement.selectionStart : null;
    pane.innerHTML = html(); wire(pane); if (q0 != null) { const q = pane.querySelector('#drQ'); q.focus(); q.setSelectionRange(q0, q0); }
    const ps = pane.querySelector('[data-prep-status]'); if (ps) Prep.paint(ps);
  }
  async function bufOf(v) {
    const [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
    if (k === 'ref') { const r = S.refs.find(x => x.id === id); return r && r.buffer; }
    if (k === 'rmx') { const it = await Store.getItem(id); return it && it.arrangement ? Inst.render(JSON.parse(JSON.stringify(it.arrangement)), { tail: 1 }) : null; }
    const blob = await Store.getBlob(id); return blob ? AC().decodeAudioData(await blob.arrayBuffer()) : null;
  }
  function wire(p) {
    const s = st();
    p.querySelector('#drClose').onclick = () => { s.open = false; paint(); };
    p.querySelector('#drQ').oninput = e => { s.q = e.target.value; paint(); };
    p.querySelectorAll('[data-drt]').forEach(b => b.onclick = () => { s.tab = b.dataset.drt; paint(); });
    p.querySelectorAll('[data-drp]').forEach(b => b.onclick = async () => { const v = b.dataset.drp; if (s.playing === v) { Player.stop(); s.playing = null; return paint(); } b.textContent = '…'; const buf = await bufOf(v); if (!buf) { toast('That one could not be played here.'); return paint(); }
      if (S.bld) S.bld.playing = false; s.playing = v; paint(); await Player.play([{ buf }], { from: v.startsWith('lib:') || v.startsWith('ref:') ? Math.min(buf.duration * 0.3, 45) : 0, onEnd: () => { s.playing = null; paint(); } }); paint(); });
    p.querySelectorAll('[data-dra]').forEach(b => b.onclick = () => use(b.dataset.dra, b.dataset.drv2));
    p.querySelectorAll('.dr-it[draggable="true"]').forEach(el => el.ondragstart = e => { e.dataTransfer.setData('text/sa-item', el.dataset.drv); e.dataTransfer.effectAllowed = 'copy'; });
  }
  async function openSongV(v) { const [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)]; if (k === 'ref') { const r = S.refs.find(x => x.id === id); if (r) activate(r); return r; } const it = await Store.getItem(id); await Library.openSong(id, true); let r; for (let i = 0; i < 1200 && !(r = S.refs.find(x => x.hash === it.hash && x.analysis)); i++) await sleep(250); if (r) activate(r); return r; }
  async function use(a, v) {
    const s = st(); if (s.playing) { Player.stop(); s.playing = null; }
    if (a === 'add') return Sections.builder.drawerAdd(v);
    if (a === 'beat' || a === 'voc') return Sections.fuse.drawerUse(v, a);
    if (a === 'make') return Sections.maker.drawerUse(v);
    if (a === 'remix') { const r = await openSongV(v); if (r) { if (S.rmx) S.rmx._song = null; go('remix'); } return; }
    if (a === 'sample') {
      const [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)];
      if (k === 'lib' || k === 'ref') { const r = await openSongV(v); if (r) go('sampler', { samplerSource: 'song' }); return; }
      const buf = await bufOf(v); if (!buf) return; S.libBufs = S.libBufs || {}; S.libNames = S.libNames || {}; S.libBufs[id] = buf; S.libNames[id] = (await Store.getItem(id) || {}).name; go('sampler', { samplerSource: 'lib:' + id });
    }
  }
  return { paint, load, open: () => { const s = st(); s.open = true; load(); paint(); } };
})();

// ---------- check everything: a minute's test of what SampleAll needs, in plain words ----------
const SelfTest = (() => {
  async function run(out) {
    const rows = [], add = (ok, what, fix) => { rows.push({ ok, what, fix }); out(rows); };
    const T = async (what, fn, fix) => { try { const r = await fn(); add(r !== false, what + (typeof r === 'string' ? ': ' + r : ''), r === false ? fix : null); } catch (e) { add(false, what, (fix ? fix + ' ' : '') + '(' + (e.message || e) + ')'); } };
    await T('The helper on this PC', async () => Helper.local ? (await Helper.ping()) : 'not needed here', 'It has stopped. Close SampleAll and open it from its desktop shortcut.');
    await T('Saving to your library', async () => { const id = 'selftest_' + Date.now(); await Store.putItem({ id, type: 'selftest', name: 'test' }); const back = await Store.getItem(id); await Store.delItem(id); return !!(back && back.name === 'test'); }, 'Your library cannot save. Free some disk space, or check the browser is not in private mode.');
    await T('Sound', async () => { const ac = AC(); if (ac.state === 'suspended') await ac.resume(); const oc = new OfflineAudioContext(2, 4410, 44100), o = oc.createOscillator(); o.connect(oc.destination); o.start(); const b = await oc.startRendering(); return b.getChannelData(0).some(v => Math.abs(v) > 0.1) ? `${ac.sampleRate} Hz, ${ac.state}` : false; }, 'Sound could not be made. Check the volume and your output device.');
    await T('Playing', async () => { const b = AC().createBuffer(2, 4410, 44100); await Player.play([{ buf: b }], { from: 0 }); const ok = Player.playing; Player.stop(); return ok; }, 'The player did not start.');
    await T('Making WAV files', async () => { const b = AC().createBuffer(2, 4410, 44100), w = IO.wav(b); return (w.size || w.byteLength) > 1000; });
    await T('Making MP3 files', async () => { const b = AC().createBuffer(2, 44100, 44100); const m = await IO.mp3(b, 128); return (m.size || 0) > 100 ? 'ready' : false; }, 'The MP3 encoder did not load (vendor/lame.min.js). WAV still works.');
    await T('Reading tempo and key', async () => { const sr = 44100, b = AC().createBuffer(1, sr * 8, sr), x = b.getChannelData(0); for (let k = 0; k < 16; k++) { const i0 = Math.round(k * 0.5 * sr); for (let i = 0; i < 2000; i++) x[i0 + i] = Math.sin(i / 8) * Math.exp(-i / 400); } const a = await Work.analyze('selftest', b, () => {}); return a && a.grid && Math.abs(a.grid.bpm - 120) < 3 ? `${Math.round(a.grid.bpm)} BPM found (120 expected)` : false; }, 'The tempo reader gave a wrong answer.');
    await T('Graphics chip for the AI models', async () => { const i = await AIW.info(); return i.gpu ? 'found: the models run fast' : 'not found: the models use the CPU (slower, still works)'; });
    for (const [nm, url] of [['Note model', 'models/basic-pitch/model.json'], ['Sound model', 'models/yamnet/model.json'], ['Vocal separation model', 'models/mdx/manifest.json'], ['Instrument separation model', 'models/demucs/manifest.json'], ['Lyrics model', 'models/whisper/manifest.json'], ['AI engine', 'vendor/ort/ort.webgpu.min.js']])
      await T(nm, async () => { const c = new AbortController(), r = await fetch(url, { cache: 'no-store', signal: c.signal }); c.abort(); return r.ok ? (Helper.local ? 'on this PC' : 'available') : false; }, Helper.local ? `Missing from the SampleAll folder (${url}).` : `Could not be reached (${url}). Check the internet connection and try again.`);
    await T('Saving separated parts', async () => StemCache.ok() ? 'supported' : false, 'This browser cannot store separated parts (needs Chrome or Edge); they are made again each time.');
    await T('Songs prepared in the background', async () => { const s = await Prep.status(); return `${s.ready} of ${s.total} ready${s.on ? '' : ' (paused)'}`; });
    return rows;
  }
  function open() {
    Dialog.open(`<h2>Check everything</h2><p class="small muted">Tests what SampleAll needs on this PC. Takes under a minute.</p><div id="stRows" class="stack tight"><p class="small muted">Starting…</p></div><div class="row" style="justify-content:flex-end"><button id="stClose">Close</button></div>`, sh => {
      sh.querySelector('#stClose').onclick = () => Dialog.close();
      const box = sh.querySelector('#stRows');
      run(rows => { box.innerHTML = rows.map(r => `<div class="st-row ${r.ok ? 'ok' : 'bad'}"><b>${r.ok ? '✓' : '✕'}</b><span>${esc(r.what)}${r.fix ? `<small>${esc(r.fix)}</small>` : ''}</span></div>`).join(''); })
        .then(rows => { const bad = rows.filter(r => !r.ok).length; box.insertAdjacentHTML('beforeend', `<p class="${bad ? '' : 'small muted'}" style="margin-top:8px">${bad ? `<b>${bad} thing${bad > 1 ? 's' : ''} need${bad > 1 ? '' : 's'} attention</b> (above, with what to do).` : 'Everything works.'}</p>`); });
    });
  }
  return { run, open };
})();

// ---------- phones ----------
// iPhone: without this the ring/silent switch mutes everything SampleAll plays
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { }
const Phone = (() => {
  const ua = navigator.userAgent, ios = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1), android = /Android/.test(ua), hosted = location.protocol === 'https:' && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  // first visit on a phone: how to keep it on the home screen and how to bring the PC's library over
  function welcome() {
    if (!(ios || android) || lsGet('phoneHello', false)) return; if (document.getElementById('tipBub') || document.querySelector('.overlay')) return setTimeout(welcome, 4000); lsSet('phoneHello', true);
    Dialog.open(`<h2>SampleAll on your phone</h2>
      ${standalone() ? '' : `<p><b>Keep it on your home screen:</b> ${ios ? 'tap the Share button, then <b>Add to Home Screen</b>.' : 'tap the ⋮ menu, then <b>Add to Home screen</b> (or <b>Install app</b>).'} It then opens full screen and works offline.</p>`}
      <p><b>Your library from the PC:</b> on the PC open Library › Backups and choose a OneDrive or Google Drive folder for the daily backup. Here, open Library › Backups › Restore and pick the newest backup from that folder. Things you make here travel back the same way.</p>
      <p class="small muted">Separating vocals works here too, slower than on the PC. Use headphones for Sing and covers.${ios ? ' If you hear nothing, check the volume, not the silent switch: SampleAll plays even when it is on.' : ''}</p>
      <div class="row" style="justify-content:flex-end"><button class="primary" id="phOk">Got it</button></div>`, sh => { sh.querySelector('#phOk').onclick = () => Dialog.close(); });
  }
  if (hosted) setTimeout(welcome, 2500);
  return { ios, android, hosted, standalone, welcome };
})();
