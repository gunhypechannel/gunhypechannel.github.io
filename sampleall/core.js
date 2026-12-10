// core.js - shared services for the new sections: playback transport, note input (screen, computer keys, MIDI,
// microphone), song model, library storage (this device + account sync), import/export, dialogs and history.
'use strict';
const esc2 = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const yieldUI = () => new Promise(r => setTimeout(r, 0));
const fmtSec = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
const uid = (p = 'id') => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const lsGet = (k, d) => { try { const v = localStorage.getItem('sa:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem('sa:' + k, JSON.stringify(v)); } catch (e) { } };
const IN_CLAUDE = !!window.claude;

// ---------- playback transport for the new sections ----------
const Player = (() => {
  let srcs = [], t0 = 0, startPos = 0, rate = 1, loop = null, playing = false, onEnd = null, raf = 0, dur = 0;
  const listeners = new Set(), keyed = new Map(); // keyed: one listener per drawing (redraws replace it, page changes clear them)
  function frame() { if (!playing) return; const p = pos(); listeners.forEach(f => { try { f(p); } catch (e) { console.error(e); } }); raf = requestAnimationFrame(frame); }
  function pos() {
    if (!playing) return startPos;
    let t = startPos + Math.max(0, (AC().currentTime - t0)) * rate;
    if (loop) { const [a, b] = loop; if (t >= b) t = a + ((t - a) % (b - a)); }
    return t;
  }
  // everything the player plays passes one master bus with an analyser, for the visuals that move with the music
  function master(ctx) { if (!ctx.__master) { const m = ctx.createGain(), an = ctx.createAnalyser(); an.fftSize = 256; an.smoothingTimeConstant = 0.7; m.connect(ctx.destination); m.connect(an); ctx.__master = m; ctx.__an = an; ctx.__bins = new Uint8Array(an.frequencyBinCount); } return ctx.__master; }
  // loudness 0..1 in three bands (low, mid, high) right now
  function level() { const ctx = AC(), an = ctx.__an; if (!an || !playing) return null; an.getByteFrequencyData(ctx.__bins); const b = ctx.__bins, n = b.length, avg = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += b[i]; return s / ((z - a) * 255); }; return { low: avg(1, 6), mid: avg(6, 40), high: avg(40, n) }; }
  // the raw spectrum (0-255 per band, low to high) while something plays; null when silent
  function bins() { const ctx = AC(), an = ctx.__an; if (!an || !playing) return null; an.getByteFrequencyData(ctx.__bins); return ctx.__bins; }
  function stopSrcs() { srcs.forEach(s => { try { s.src.onended = null; s.src.stop(); } catch (e) { } }); srcs = []; }
  // buffers: [{buf, gain, key}] all aligned at time 0
  async function play(buffers, opts = {}) {
    if (typeof stop === 'function' && P.playing) stop(); // the beat-rebuild transport
    const ctx = AC(); await ctx.resume(); stopSrcs(); cancelAnimationFrame(raf);
    rate = opts.rate || 1; loop = opts.loop || null; onEnd = opts.onEnd || null;
    let from = opts.from || 0; dur = Math.max(...buffers.map(b => b.buf.duration));
    if (loop && (from < loop[0] || from >= loop[1])) from = loop[0];
    if (!loop && from >= dur - 0.02) from = 0;
    const when = ctx.currentTime + 0.035;
    buffers.forEach(({ buf, gain = 1, key, dest }) => {
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = buf; src.playbackRate.value = rate; g.gain.value = gain;
      src.connect(g).connect(dest || master(ctx));
      if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = Math.min(loop[1], buf.duration); }
      src.start(when, Math.min(from, Math.max(0, buf.duration - 0.01)));
      srcs.push({ src, g, key, buf });
    });
    if (!loop && srcs.length) { const longest = srcs.reduce((a, b) => a.buf.duration >= b.buf.duration ? a : b); longest.src.onended = () => { if (playing) { playing = false; startPos = 0; setPlayIcon(false); notify(); onEnd && onEnd(); } }; }
    t0 = when; startPos = from; playing = true; setPlayIcon(true); notify(); raf = requestAnimationFrame(frame);
  }
  function stopP() { if (!playing) return; startPos = pos(); stopSrcs(); playing = false; cancelAnimationFrame(raf); setPlayIcon(false); notify(); }
  function seek(t) { startPos = Math.max(0, t); listeners.forEach(f => f(startPos)); }
  function setGain(key, g) { const t = AC().currentTime; srcs.filter(s => s.key === key).forEach(s => s.g.gain.setTargetAtTime(g, t, 0.01)); }
  const stateFns = new Set(); function notify() { stateFns.forEach(f => f(playing)); }
  return { play, stop: stopP, pos, seek, setGain, level, bins, onFrame(f, key) { if (key) { const old = keyed.get(key); if (old) listeners.delete(old); keyed.set(key, f); } listeners.add(f); return () => { listeners.delete(f); if (key && keyed.get(key) === f) keyed.delete(key); }; }, clearKeyed() { keyed.forEach(f => listeners.delete(f)); keyed.clear(); }, onState(f) { stateFns.add(f); return () => stateFns.delete(f); }, get playing() { return playing; }, get rate() { return rate; }, clearFrames() { listeners.clear(); }, get duration() { return dur; } };
})();

// ---------- note input: on-screen keys, computer keyboard, MIDI, microphone ----------
const Input = (() => {
  const subs = new Set(), down = new Set();
  let sustain = false; const held = new Set();
  function emit(e) { if (e.type === 'on') down.add(e.p); else down.delete(e.p); subs.forEach(f => { try { f(e); } catch (er) { console.error(er); } }); }
  // ---------- the computer keyboard as a piano ----------
  // Physical key positions (e.code), so it works on any keyboard layout. Two ready layouts plus your own.
  const LAYOUTS = {
    rows: { name: 'Two rows: Z row and Q row', hint: 'Z X C V B N M = white keys from C3, S D G H J = black keys; Q W E R T Y U I O P = white keys from C4, 2 3 5 6 7 9 0 = black keys',
      map: { KeyZ: 48, KeyS: 49, KeyX: 50, KeyD: 51, KeyC: 52, KeyV: 53, KeyG: 54, KeyB: 55, KeyH: 56, KeyN: 57, KeyJ: 58, KeyM: 59, Comma: 60, KeyL: 61, Period: 62, Semicolon: 63, Slash: 64,
        KeyQ: 60, Digit2: 61, KeyW: 62, Digit3: 63, KeyE: 64, KeyR: 65, Digit5: 66, KeyT: 67, Digit6: 68, KeyY: 69, Digit7: 70, KeyU: 71, KeyI: 72, Digit9: 73, KeyO: 74, Digit0: 75, KeyP: 76 } },
    home: { name: 'One row: A S D F (easiest)', hint: 'A S D F G H J K L ; \' = white keys from C4; W E T Y U O P = black keys. Easiest for one hand at a time',
      map: { KeyA: 60, KeyW: 61, KeyS: 62, KeyE: 63, KeyD: 64, KeyF: 65, KeyT: 66, KeyG: 67, KeyY: 68, KeyH: 69, KeyU: 70, KeyJ: 71, KeyK: 72, KeyO: 73, KeyL: 74, KeyP: 75, Semicolon: 76, Quote: 77 } }
  };
  const KS = (() => { try { return JSON.parse(localStorage.getItem('sa:keypiano') || 'null'); } catch (e) { return null; } })() || { layout: 'rows', custom: null, octave: 0 };
  const saveKS = () => { try { localStorage.setItem('sa:keypiano', JSON.stringify(KS)); } catch (e) { } keyWatch.forEach(f => { try { f(); } catch (er) { } }); };
  const keyWatch = new Set();
  const mapNow = () => KS.layout === 'custom' && KS.custom ? KS.custom : (LAYOUTS[KS.layout] || LAYOUTS.rows).map;
  const LBL = { Comma: ',', Period: '.', Semicolon: ';', Slash: '/', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Backslash: '\\' };
  const labelOf = code => LBL[code] || (code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : code);
  let keysOn = false, learnCb = null; const downCodes = new Map(); // code -> pitch it started (so an octave change never leaves a note stuck)
  window.addEventListener('keydown', e => {
    if (!keysOn || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (learnCb && e.code !== 'Escape') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) learnCb(e.code); return; }
    if (e.repeat) { if (mapNow()[e.code] != null) e.preventDefault(); return; }
    if (e.code === 'BracketLeft' && mapNow().BracketLeft == null) { KS.octave = Math.max(-3, KS.octave - 1); saveKS(); toast(`Computer keys: octave ${KS.octave >= 0 ? '+' : ''}${KS.octave}`); e.preventDefault(); return; }
    if (e.code === 'BracketRight' && mapNow().BracketRight == null) { KS.octave = Math.min(3, KS.octave + 1); saveKS(); toast(`Computer keys: octave ${KS.octave >= 0 ? '+' : ''}${KS.octave}`); e.preventDefault(); return; }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { setSustain(true); return; }
    const base = mapNow()[e.code]; if (base == null) return;
    e.preventDefault(); e.stopPropagation(); const p = base + KS.octave * 12; downCodes.set(e.code, p);
    emit({ type: 'on', p, v: 0.8, src: 'keys' });
  }, true);
  window.addEventListener('keyup', e => {
    if (!keysOn) return;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { setSustain(false); return; }
    const p = downCodes.get(e.code); if (p == null) return; downCodes.delete(e.code);
    if (sustain) { held.add(p); return; } emit({ type: 'off', p, src: 'keys' });
  }, true);
  window.addEventListener('blur', () => { downCodes.forEach(p => emit({ type: 'off', p, src: 'keys' })); downCodes.clear(); setSustain(false); });
  function setSustain(on) { if (sustain === on) return; sustain = on; if (!on) { held.forEach(p => { if (![...downCodes.values()].includes(p)) emit({ type: 'off', p, src: 'keys' }); }); held.clear(); } keyWatch.forEach(f => { try { f(); } catch (er) { } }); }
  const keyApi = {
    LAYOUTS, get layout() { return KS.layout; }, setLayout(id) { KS.layout = id; if (id === 'custom' && !KS.custom) KS.custom = { ...LAYOUTS.rows.map }; saveKS(); },
    get octave() { return KS.octave; }, setOctave(o) { const v = Math.max(-3, Math.min(3, o | 0)); if (v !== KS.octave) { KS.octave = v; saveKS(); } },
    map: () => ({ ...mapNow() }),
    // the computer key for a piano note right now (with the octave shift), or ''
    label(p) { const m = mapNow(), want = p - KS.octave * 12; let best = ''; for (const [c, v] of Object.entries(m)) if (v === want) { const l = labelOf(c); if (!best || (/^[A-Z]$/.test(l) && !/^[A-Z]$/.test(best))) best = l; } return best; },
    range() { const v = Object.values(mapNow()); return v.length ? [Math.min(...v) + KS.octave * 12, Math.max(...v) + KS.octave * 12] : [60, 72]; },
    // custom layout: the next key pressed is assigned to pitch p (Escape cancels)
    learn(p, done) { if (KS.layout !== 'custom') { KS.custom = { ...mapNow() }; KS.layout = 'custom'; } learnCb = code => { learnCb = null; const want = p - KS.octave * 12; Object.keys(KS.custom).forEach(c => { if (KS.custom[c] === want) delete KS.custom[c]; }); KS.custom[code] = want; saveKS(); done && done(labelOf(code)); }; },
    cancelLearn() { learnCb = null; }, get learning() { return !!learnCb; },
    resetCustom() { KS.custom = { ...LAYOUTS.rows.map }; saveKS(); },
    watch(f) { keyWatch.add(f); return () => keyWatch.delete(f); }, get sustain() { return sustain; }, labelOf
  };
  // Web MIDI
  let midi = null, midiState = 'off';
  async function enableMidi() {
    if (!navigator.requestMIDIAccess) { midiState = 'unsupported'; return midiState; }
    try {
      midi = await navigator.requestMIDIAccess({ sysex: false });
      const bind = () => { midi.inputs.forEach(inp => inp.onmidimessage = onMidi); };
      bind(); midi.onstatechange = bind;
      midiState = midi.inputs.size ? 'connected' : 'no-device';
    } catch (e) { midiState = 'blocked'; }
    return midiState;
  }
  function onMidi(ev) {
    const [st, d1, d2] = ev.data, cmd = st & 0xf0;
    if (cmd === 0x90 && d2 > 0) { held.delete(d1); emit({ type: 'on', p: d1, v: d2 / 127, src: 'midi' }); }
    else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) { if (sustain) held.add(d1); else emit({ type: 'off', p: d1, src: 'midi' }); }
    else if (cmd === 0xb0 && d1 === 64) { sustain = d2 >= 64; if (!sustain) { held.forEach(p => emit({ type: 'off', p, src: 'midi' })); held.clear(); } subs.forEach(f => f({ type: 'pedal', on: sustain, src: 'midi' })); }
  }
  // Microphone: polyphonic peaks on a 4096-point spectrum, ~20 times a second, with on/off hysteresis
  let mic = null;
  async function startMic(opts = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('unsupported');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const ctx = AC(); await ctx.resume();
    const srcN = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0; srcN.connect(an);
    const n = an.fftSize, db = new Float32Array(n / 2), mag = new Float32Array(n / 2), time = new Float32Array(n), active = new Map();
    let noise = 1e-4, level = 0;
    const timer = setInterval(() => {
      an.getFloatTimeDomainData(time); let r = 0; for (let i = 0; i < n; i++) r += time[i] * time[i]; r = Math.sqrt(r / n); level = r;
      if (r < noise * 2.5) noise = noise * 0.95 + r * 0.05;
      an.getFloatFrequencyData(db); for (let k = 0; k < n / 2; k++) mag[k] = Math.pow(10, db[k] / 20);
      const gate = r > Math.max(0.006, noise * 3);
      const ps = gate ? DSP2.framePitches(mag, ctx.sampleRate, n, { maxVoices: opts.poly ? 4 : 1, voiceRel: 0.45 }) : [];
      const now = performance.now(), seen = new Set();
      ps.forEach((p, i) => { seen.add(p.m); const a = active.get(p.m); if (!a) { active.set(p.m, { since: now, hits: 1, on: false }); } else { a.hits++; a.last = now; if (!a.on && a.hits >= 2) { a.on = true; emit({ type: 'on', p: p.m, v: Math.min(1, r * 8), src: 'mic', conf: Math.min(1, p.s / (ps.ref || p.s)) * (i ? 0.7 : 1) }); } } });
      for (const [m, a] of active) if (!seen.has(m)) { a.miss = (a.miss || 0) + 1; if (a.miss >= 3) { if (a.on) emit({ type: 'off', p: m, src: 'mic' }); active.delete(m); } } else if (active.get(m)) active.get(m).miss = 0;
    }, 50);
    mic = { stream, timer, an, get level() { return level; }, get noise() { return noise; } };
    return mic;
  }
  function stopMic() { if (!mic) return; clearInterval(mic.timer); mic.stream.getTracks().forEach(t => t.stop()); mic = null; }
  return { on(f) { subs.add(f); return () => subs.delete(f); }, emit, enableMidi, get midiState() { return midiState; }, startMic, stopMic, get mic() { return mic; }, keys: keyApi, setKeys(on) { keysOn = on; }, get down() { return down; }, get KEYMAP() { return keyApi.map(); } };
})();

// ---------- device ----------
// What kind of computer this is, for the few places that behave differently. A touchscreen alone does not make a
// phone: Chromebooks and touch laptops have one, and they are as capable as any laptop.
const Device = (() => {
  const ua = navigator.userAgent || '', plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  const mac = /Mac/i.test(plat) && !(navigator.maxTouchPoints > 1), ipad = /Mac/i.test(plat) && navigator.maxTouchPoints > 1 || /iPad/.test(ua);
  const chromeos = /CrOS/.test(ua) || /Chrome OS/i.test(plat), safari = /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg\//.test(ua);
  const touchOnly = matchMedia('(pointer: coarse) and (hover: none)').matches, short = Math.min(screen.width || 9999, screen.height || 9999);
  const phone = /Android.+Mobile|iPhone|iPod/.test(ua) || (touchOnly && short < 600 && !chromeos);
  const mem = navigator.deviceMemory || null; // Chrome only: GB of RAM, rounded (4 on many Chromebooks)
  return { mac, ipad, chromeos, safari, phone, tablet: !phone && (ipad || (touchOnly && !chromeos)), mem, lowMem: mem != null && mem <= 4, mod: mac || ipad ? '⌘' : 'Ctrl+' };
})();

// ---------- recording (microphone) ----------
const Recorder = (() => {
  let rec = null, chunks = [], stream = null, t0 = 0;
  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const types = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg'];
    const mimeType = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); chunks = []; rec.ondataavailable = e => e.data.size && chunks.push(e.data); rec.start(500); t0 = performance.now();
  }
  function stopRec() {
    return new Promise(res => { if (!rec) return res(null); rec.onstop = () => { const type = (rec.mimeType || 'audio/webm').split(';')[0]; const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'; const f = new File(chunks, `Recording ${new Date().toLocaleString().replace(/[/:]/g, '-')}.${ext}`, { type }); stream.getTracks().forEach(t => t.stop()); rec = null; res(f); }; rec.stop(); });
  }
  return { start, stop: stopRec, get recording() { return !!rec; }, get elapsed() { return rec ? (performance.now() - t0) / 1000 : 0; } };
})();

// ---------- dialogs (the artifact frame blocks alert/confirm) ----------
const Dialog = {
  open(html, wire) {
    const host = document.getElementById('overlayHost'); host.innerHTML = `<div class="overlay" role="dialog" aria-modal="true"><div class="sheet">${html}</div></div>`;
    const ov = host.firstChild; ov.addEventListener('click', e => { if (e.target === ov) Dialog.close(); });
    wire && wire(ov.querySelector('.sheet')); const f = ov.querySelector('button,input,select'); f && f.focus();
    return ov;
  },
  close() { document.getElementById('overlayHost').innerHTML = ''; },
  confirm(title, body, okLabel = 'Continue', danger) {
    return new Promise(res => Dialog.open(`<h2>${esc2(title)}</h2><p class="muted">${body}</p><div class="row" style="justify-content:flex-end"><button id="dlgNo">Cancel</button><button id="dlgOk" class="${danger ? '' : 'primary'}" ${danger ? 'style="background:var(--bad);color:#fff"' : ''}>${esc2(okLabel)}</button></div>`, s => { s.querySelector('#dlgNo').onclick = () => { Dialog.close(); res(false); }; s.querySelector('#dlgOk').onclick = () => { Dialog.close(); res(true); }; }));
  },
  prompt(title, value = '', label = 'Name') {
    return new Promise(res => Dialog.open(`<h2>${esc2(title)}</h2><label class="small muted" for="dlgIn">${esc2(label)}</label><input type="text" id="dlgIn" value="${esc2(value)}"><div class="row" style="justify-content:flex-end"><button id="dlgNo">Cancel</button><button id="dlgOk" class="primary">Save</button></div>`, s => { const i = s.querySelector('#dlgIn'); i.select(); const ok = () => { Dialog.close(); res(i.value.trim() || value); }; s.querySelector('#dlgOk').onclick = ok; i.onkeydown = e => { if (e.key === 'Enter') ok(); }; s.querySelector('#dlgNo').onclick = () => { Dialog.close(); res(null); }; }));
  }
};

// ---------- undo history for the new sections ----------
const Hist = (() => {
  const st = {};
  const get = k => st[k] || (st[k] = { u: [], r: [] });
  return {
    commit(k, obj) { const h = get(k); h.u.push(JSON.stringify(obj)); if (h.u.length > 80) h.u.shift(); h.r = []; Library.autosaveSoon(); },
    undo(k, cur) { const h = get(k); if (!h.u.length) return null; h.r.push(JSON.stringify(cur)); return JSON.parse(h.u.pop()); },
    redo(k, cur) { const h = get(k); if (!h.r.length) return null; h.u.push(JSON.stringify(cur)); return JSON.parse(h.r.pop()); },
    can(k) { const h = get(k); return { undo: h.u.length > 0, redo: h.r.length > 0 }; },
    clear(k) { st[k] = { u: [], r: [] }; }
  };
})();

// ---------- storage: IndexedDB on this device, JSON items optionally synced to the account ----------
const Store = (() => {
  let dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res) => {
      try {
        const rq = indexedDB.open('sampleall', 1);
        rq.onupgradeneeded = () => { const d = rq.result; ['blobs', 'items', 'cache'].forEach(s => { if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); }); };
        rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); rq.onblocked = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }
  async function op(store, mode, fn) { const d = await open(); if (!d) return null; return new Promise((res) => { try { const tx = d.transaction(store, mode), s = tx.objectStore(store), r = fn(s); tx.oncomplete = () => res(r && 'result' in r ? r.result : true); tx.onerror = () => res(null); tx.onabort = () => res(null); } catch (e) { res(null); } }); }
  const put = (store, k, v) => op(store, 'readwrite', s => s.put(v, k));
  const get = (store, k) => op(store, 'readonly', s => s.get(k));
  const del = (store, k) => op(store, 'readwrite', s => s.delete(k));
  async function all(store) { const d = await open(); if (!d) return []; return new Promise(res => { try { const out = [], tx = d.transaction(store, 'readonly'); tx.objectStore(store).openCursor().onsuccess = e => { const c = e.target.result; if (c) { out.push(c.value); c.continue(); } else res(out); }; tx.onerror = () => res(out); } catch (e) { res([]); } }); }
  // account sync (claude.ai db capability, signed-in viewers only)
  const cloud = { db: null, uid: null, ready: null };
  cloud.ready = (async () => { try { if (!window.claude || !claude.use) return false; const [db, user] = await Promise.all([claude.use('db'), claude.use('user')]); if (!db || !user) return false; const id = await user.id(); if (!id) return false; cloud.db = db; cloud.uid = id; return true; } catch (e) { return false; } })();
  const SYNC = new Set(['lesson', 'remix', 'progress', 'project', 'sample-meta']);
  async function pushCloud(item) {
    if (!(await cloud.ready) || !SYNC.has(item.type)) return false;
    const body = JSON.stringify(item); if (body.length > 230000) return false;
    try { await cloud.db.collection('data/users/' + cloud.uid).doc(item.id).set({ type: item.type, name: item.name || '', updated: item.updated || Date.now(), json: body }); return true; } catch (e) { return false; }
  }
  async function delCloud(id) { if (!(await cloud.ready)) return; try { await cloud.db.collection('data/users/' + cloud.uid).doc(id).delete(); } catch (e) { } }
  async function pullCloud() {
    if (!(await cloud.ready)) return 0; let n = 0;
    try { const snap = await cloud.db.collection('data/users/' + cloud.uid).limit(500).get(); for (const d of snap.docs) { const v = d.data(); if (!v || !v.json) continue; const local = await get('items', d.id); if (!local || (local.updated || 0) < (v.updated || 0)) { try { await put('items', d.id, JSON.parse(v.json)); n++; } catch (e) { } } } } catch (e) { }
    return n;
  }
  return {
    open, putBlob: (k, v) => put('blobs', k, v), getBlob: k => get('blobs', k), delBlob: k => del('blobs', k),
    async putItem(item) { item.updated = Date.now(); const ok = await put('items', item.id, item); pushCloud(item); if (typeof S !== 'undefined' && S && /^(song|clip|sample|remix|build)$/.test(item.type)) S.clipsChanged = Date.now(); return ok; },
    getItem: k => get('items', k), async delItem(k) { await del('items', k); delCloud(k); if (typeof S !== 'undefined' && S && !/^(auto|selftest|fix:|bldauto)/.test(k)) S.clipsChanged = Date.now(); },
    async listItems(type) { const a = await all('items'); return (type ? a.filter(i => i.type === type) : a).sort((x, y) => (y.updated || 0) - (x.updated || 0)); },
    cacheGet: k => get('cache', k), cachePut: (k, v) => put('cache', k, v), cacheDel: k => del('cache', k),
    cloud, pullCloud, async estimate() { try { return await navigator.storage.estimate(); } catch (e) { return null; } },
    async available() { return !!(await open()); }
  };
})();

// ---------- separated stems, kept per song so a song is only ever separated once ----------
// Stored compressed (Opus 160 kb/s through the browser's own encoder, about 1.2 MB a minute per stem). Opus adds a
// fixed 312-sample (6.5 ms) start delay, removed again on loading so the stems stay sample-aligned with the song.
const StemCache = (() => {
  const OK = () => typeof AudioEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined', SR = 48000, PRESKIP = 312, V = 2;
  async function toRate(buf, sr, len) { const oc = new OfflineAudioContext(2, len || Math.ceil(buf.duration * sr), sr), s = oc.createBufferSource(); s.buffer = buf; s.connect(oc.destination); s.start(); return oc.startRendering(); }
  async function encode(buf) {
    const b = await toRate(buf, SR), chunks = []; let err = null;
    const enc = new AudioEncoder({ output: c => { const d = new Uint8Array(c.byteLength); c.copyTo(d); chunks.push([c.timestamp, c.duration || 0, d]); }, error: e => { err = e; } });
    enc.configure({ codec: 'opus', sampleRate: SR, numberOfChannels: 2, bitrate: 160000 });
    const F = 9600, a = b.getChannelData(0), c2 = b.getChannelData(1);
    for (let i = 0; i < b.length; i += F) { const m = Math.min(F, b.length - i), d = new Float32Array(m * 2); d.set(a.subarray(i, i + m), 0); d.set(c2.subarray(i, i + m), m); enc.encode(new AudioData({ format: 'f32-planar', sampleRate: SR, numberOfFrames: m, numberOfChannels: 2, timestamp: Math.round(i / SR * 1e6), data: d })); if (enc.encodeQueueSize > 40) await new Promise(r => setTimeout(r, 5)); }
    await enc.flush(); enc.close(); if (err) throw err;
    return { chunks, frames: b.length };
  }
  async function decode(rec, sr, len) {
    const parts = []; let err = null;
    const dec = new AudioDecoder({ output: a => { const m = a.numberOfFrames, x = new Float32Array(m), y = new Float32Array(m); a.copyTo(x, { planeIndex: 0, format: 'f32-planar' }); a.copyTo(y, { planeIndex: 1, format: 'f32-planar' }); parts.push([x, y]); a.close(); }, error: e => { err = e; } });
    dec.configure({ codec: 'opus', sampleRate: SR, numberOfChannels: 2 });
    rec.chunks.forEach(([t, d, data]) => dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: t, duration: d || undefined, data })));
    await dec.flush(); dec.close(); if (err) throw err;
    const b48 = new AudioBuffer({ numberOfChannels: 2, length: rec.frames, sampleRate: SR }), X = new Float32Array(rec.frames), Y = new Float32Array(rec.frames);
    let at = -PRESKIP; for (const [x, y] of parts) { for (let i = 0; i < x.length; i++) { const j = at + i; if (j >= 0 && j < rec.frames) { X[j] = x[i]; Y[j] = y[i]; } } at += x.length; }
    b48.copyToChannel(X, 0); b48.copyToChannel(Y, 1);
    return toRate(b48, sr, len);
  }
  async function save(r) {
    if (!OK() || !r.hash || !r.stemBufs) return false;
    try {
      const rec = { v: V, model: r.stemModel, ep: r.stemEp || null, leftover: r.leftover || null, at: Date.now(), stems: {} };
      for (const [k, b] of Object.entries(r.stemBufs)) rec.stems[k] = await encode(b);
      await Store.cachePut('stems:' + r.hash, rec); return true;
    } catch (e) { console.warn('stems not saved', e); return false; }
  }
  async function load(r) {
    if (!OK() || !r.hash) return false;
    try {
      const rec = await Store.cacheGet('stems:' + r.hash); if (!rec || rec.v !== V) return false;
      const out = {}; for (const [k, e] of Object.entries(rec.stems)) out[k] = await decode(e, r.buffer.sampleRate, r.buffer.length);
      return { stems: out, model: rec.model, ep: rec.ep, leftover: rec.leftover || null };
    } catch (e) { console.warn('saved stems unreadable', e); return false; }
  }
  async function has(r) { try { const rec = r.hash && await Store.cacheGet('stems:' + r.hash); return !!(rec && rec.v === V); } catch (e) { return false; } }
  return { save, load, has, ok: OK };
})();

// ---------- import / export ----------
const IO = (() => {
  const scripts = {};
  function loadScript(url) { if (scripts[url]) return scripts[url]; scripts[url] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = url; s.onload = res; s.onerror = () => { delete scripts[url]; rej(new Error('Could not load ' + url)); }; document.head.appendChild(s); }); return scripts[url]; }
  async function save(name, blob) {
    if (typeof caps !== 'undefined' && caps.downloads) {
      try { const r = await caps.downloads.save({ filename: name, data: blob }); toast(r && r.status === 'delivered' ? 'Sent ' + esc2(name) : 'Saved ' + esc2(name)); return true; }
      catch (e) { if (e && e.code === 'declined') return false; toast(e && e.code === 'rate_limited' ? 'Another save is still waiting for your answer.' : 'Could not save: ' + esc2((e && (e.message || e.code)) || e), 6000); return false; }
    }
    if (!IN_CLAUDE) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); toast('Saved ' + esc2(name)); return true; }
    toast('Saving files is not available in this view. Open SampleAll in the Claude app or on claude.ai, or use the installed app.', 7000); return false;
  }
  // one-time reminder about rights before exporting audio derived from an imported recording
  async function rightsOK() {
    if (lsGet('rightsOK', false)) return true;
    const ok = await Dialog.confirm('Export audio you have rights to', 'Remixes, samples and stems made from a song still contain that song. Export and share them only if you own the recording or have permission to use it (or your use is otherwise allowed where you live). Practice material for your own use is generally fine.', 'I understand');
    if (ok) lsSet('rightsOK', true); return ok;
  }
  function wav(buffer, bits = 16) {
    const ch = buffer.numberOfChannels, len = buffer.length, sr = buffer.sampleRate, bps = bits / 8, size = len * ch * bps, out = new DataView(new ArrayBuffer(44 + size));
    const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); out.setUint32(4, 36 + size, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
    out.setUint32(24, sr, true); out.setUint32(28, sr * ch * bps, true); out.setUint16(32, ch * bps, true); out.setUint16(34, bits, true); w(36, 'data'); out.setUint32(40, size, true);
    const data = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c)); let o = 44;
    for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); if (bits === 24) { const s = Math.round(v < 0 ? v * 0x800000 : v * 0x7fffff); out.setUint8(o, s & 255); out.setUint8(o + 1, (s >> 8) & 255); out.setUint8(o + 2, (s >> 16) & 255); o += 3; } else { out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; } }
    return new Blob([out.buffer], { type: 'audio/wav' });
  }
  // try each pinned copy of a library in turn (CDNs differ in what they carry)
  async function loadAny(urls, test) { let err; for (const u of urls) { if (test()) return; try { await loadScript(u); if (test()) return; } catch (e) { err = e; } } if (!test()) throw err || new Error('Library unavailable'); }
  async function mp3(buffer, kbps = 192, progress) {
    await loadAny(['vendor/lame.min.js', 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js', 'https://unpkg.com/lamejs@1.2.1/lame.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/lamejs/1.2.1/lame.min.js'], () => typeof lamejs !== 'undefined');
    const ch = Math.min(2, buffer.numberOfChannels), sr = buffer.sampleRate, enc = new lamejs.Mp3Encoder(ch, sr, kbps), out = [], N = 1152;
    const conv = d => { const o = new Int16Array(d.length); for (let i = 0; i < d.length; i++) { const v = Math.max(-1, Math.min(1, d[i])); o[i] = v < 0 ? v * 0x8000 : v * 0x7fff; } return o; };
    const L = conv(buffer.getChannelData(0)), R = ch > 1 ? conv(buffer.getChannelData(1)) : null;
    for (let i = 0; i < L.length; i += N) { const b = ch > 1 ? enc.encodeBuffer(L.subarray(i, i + N), R.subarray(i, i + N)) : enc.encodeBuffer(L.subarray(i, i + N)); if (b.length) out.push(new Uint8Array(b)); if ((i / N) % 400 === 0) { progress && progress(i / L.length); await yieldUI(); } }
    const e = enc.flush(); if (e.length) out.push(new Uint8Array(e));
    return new Blob(out, { type: 'audio/mpeg' });
  }
  // ---------- MIDI (type 1) ----------
  const PPQ = 480, vlq = n => { const b = [n & 0x7f]; while ((n >>= 7)) b.unshift((n & 0x7f) | 0x80); return b; }, str = s => [...new TextEncoder().encode(s)];
  function trackBytes(name, evs) { evs.sort((a, b) => a.tick - b.tick || a.o - b.o); const bytes = [0, 0xff, 0x03, ...vlq(str(name).length), ...str(name)]; let last = 0; evs.forEach(e => { bytes.push(...vlq(Math.max(0, e.tick - last)), ...e.d); last = e.tick; }); bytes.push(0, 0xff, 0x2f, 0); const L = bytes.length; return [0x4d, 0x54, 0x72, 0x6b, (L >>> 24) & 255, (L >>> 16) & 255, (L >>> 8) & 255, L & 255, ...bytes]; }
  function midiWrite(seq) {
    const us = Math.round(60000000 / (seq.bpm || 120)), meter = seq.meter || 4, key = seq.key || { tonic: 0, mode: 'major' };
    const maj = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic, sf = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }[maj];
    const cond = [{ tick: 0, o: 0, d: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] }, { tick: 0, o: 0, d: [0xff, 0x58, 4, meter, 2, 24, 8] }, { tick: 0, o: 0, d: [0xff, 0x59, 2, sf & 255, key.mode === 'minor' ? 1 : 0] }];
    (seq.markers || []).forEach(m => { const t = str(m.label); cond.push({ tick: Math.round(m.b * PPQ), o: 0, d: [0xff, 0x06, ...vlq(t.length), ...t] }); });
    const tracks = [trackBytes((seq.name || 'SampleAll') + ' tempo', cond)]; let chan = 0;
    seq.parts.forEach(p => {
      if (!p.notes.length) return;
      const drums = Inst.isDrum(p.inst), c = drums ? 9 : (chan === 9 ? ++chan : chan) % 16; if (!drums) chan++;
      const evs = drums ? [] : [{ tick: 0, o: 0, d: [0xc0 | c, Theory.GM[p.inst] ?? 0] }];
      p.notes.forEach(n => { const t = Math.max(0, Math.round(n.b * PPQ)), e = Math.max(t + 1, Math.round((n.b + n.l) * PPQ) - 1), v = Math.max(1, Math.min(127, Math.round((n.v ?? 0.8) * 127))), pp = Math.max(0, Math.min(127, Math.round(n.p))); evs.push({ tick: t, o: 1, d: [0x90 | c, pp, v] }, { tick: e, o: 0, d: [0x80 | c, pp, 0] }); });
      tracks.push(trackBytes(p.name || Inst.info(p.inst).name, evs));
    });
    return new Blob([new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (tracks.length >> 8) & 255, tracks.length & 255, (PPQ >> 8) & 255, PPQ & 255, ...tracks.flat()])], { type: 'audio/midi' });
  }
  function midiRead(ab, name = 'MIDI') {
    const d = new DataView(ab); let o = 0; const u32 = () => { const v = d.getUint32(o); o += 4; return v; }, u16 = () => { const v = d.getUint16(o); o += 2; return v; };
    if (u32() !== 0x4d546864) throw new Error('Not a MIDI file'); const hl = u32(); u16(); const nt = u16(), div = u16(); o = 8 + hl;
    if (div & 0x8000) throw new Error('SMPTE-timed MIDI files are not supported');
    let bpm = 120, meter = 4, key = null; const tempos = []; const parts = [];
    for (let t = 0; t < nt && o < d.byteLength; t++) {
      if (u32() !== 0x4d54726b) break; const len = u32(), end = o + len; let tick = 0, run = 0, tname = '', prog = {}; const on = {}, notesBy = {};
      const rv = () => { let v = 0, b; do { b = d.getUint8(o++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
      while (o < end) {
        tick += rv(); let st = d.getUint8(o);
        if (st & 0x80) { o++; if (st < 0xf0) run = st; } else st = run;
        if (st === 0xff) { const ty = d.getUint8(o++), l = rv(); if (ty === 0x51) { const us = (d.getUint8(o) << 16) | (d.getUint8(o + 1) << 8) | d.getUint8(o + 2); tempos.push({ tick, bpm: 60000000 / us }); } if (ty === 0x58) meter = d.getUint8(o); if (ty === 0x59) { const sf = d.getInt8(o), mi = d.getUint8(o + 1); const tonic = ((sf * 7) % 12 + 12) % 12; key = { tonic: mi ? (tonic + 9) % 12 : tonic, mode: mi ? 'minor' : 'major' }; } if (ty === 0x03) tname = new TextDecoder().decode(new Uint8Array(ab, o, l)); o += l; continue; }
        if (st === 0xf0 || st === 0xf7) { o += rv(); continue; }
        const cmd = st & 0xf0, ch = st & 15, a = d.getUint8(o++), b = (cmd === 0xc0 || cmd === 0xd0) ? 0 : d.getUint8(o++);
        if (cmd === 0xc0) prog[ch] = a;
        if (cmd === 0x90 && b > 0) on[ch + ':' + a] = { tick, v: b / 127 };
        if (cmd === 0x80 || (cmd === 0x90 && b === 0)) { const s = on[ch + ':' + a]; if (s) { (notesBy[ch] = notesBy[ch] || []).push({ b: s.tick / div, l: Math.max(0.05, (tick - s.tick) / div), p: a, v: s.v }); delete on[ch + ':' + a]; } }
      }
      o = end;
      for (const ch in notesBy) { const drums = +ch === 9, pr = prog[ch] ?? 0; parts.push({ name: tname || (drums ? 'Drums' : 'Track ' + (parts.length + 1)), inst: drums ? 'kit-pop' : gmToInst(pr), notes: notesBy[ch].sort((x, y) => x.b - y.b) }); }
    }
    if (tempos.length) bpm = tempos.sort((a, b) => a.tick - b.tick)[0].bpm;
    return { name, bpm: +bpm.toFixed(2), meter, key, parts };
  }
  function gmToInst(p) { if (p < 8) return 'piano'; if (p < 16) return p >= 8 && p < 10 ? 'celesta' : p === 12 ? 'marimba' : 'bells'; if (p < 24) return 'organ'; if (p < 26) return p === 24 ? 'nylon' : 'guitar'; if (p < 32) return 'eguitar'; if (p < 40) return p === 32 ? 'upright' : p >= 38 ? 'synthbass' : 'ebass'; if (p === 40) return 'violin'; if (p === 41) return 'viola'; if (p === 42) return 'cello'; if (p === 43) return 'contrabass'; if (p === 46) return 'harp'; if (p === 47) return 'timpani'; if (p < 52) return 'strings'; if (p < 56) return 'choir'; if (p < 64) return 'horn'; if (p < 72) return 'clarinet'; if (p < 80) return 'flute'; if (p < 88) return 'synthlead'; if (p < 96) return 'synthpad'; return 'pluck'; }
  // ---------- MusicXML (partwise) ----------
  const STEP = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
  const STEPF = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];
  function musicxml(seq, opts = {}) {
    const meter = seq.meter || 4, key = seq.key || { tonic: 0, mode: 'major' }, flats = Theory.usesFlats(key), DIV = 24; // 24 per beat: 32nds (3) and triplets (8, 4) are whole numbers
    const maj = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic, fifths = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }[maj];
    const parts = seq.parts.filter(p => p.notes.length && !Inst.isDrum(p.inst));
    const total = Math.max(meter, ...parts.flatMap(p => p.notes.map(n => n.b + n.l)));
    const measures = Math.ceil(total / meter);
    const pitchXml = m => { const [s, alt] = (flats ? STEPF : STEP)[((m % 12) + 12) % 12]; const oct = Math.floor(m / 12) - 1 + (flats && s === 'C' && alt === -1 ? 0 : 0); return `<pitch><step>${s}</step>${alt ? `<alter>${alt}</alter>` : ''}<octave>${oct}</octave></pitch>`; };
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0"><work><work-title>${esc2(seq.name || 'SampleAll')}</work-title></work><identification><encoding><software>SampleAll</software></encoding></identification><part-list>`;
    parts.forEach((p, i) => xml += `<score-part id="P${i + 1}"><part-name>${esc2(p.name || Inst.info(p.inst).name)}</part-name><score-instrument id="P${i + 1}-I1"><instrument-name>${esc2(Inst.info(p.inst).name)}</instrument-name></score-instrument><midi-instrument id="P${i + 1}-I1"><midi-program>${(Theory.GM[p.inst] ?? 0) + 1}</midi-program></midi-instrument></score-part>`);
    xml += `</part-list>`;
    parts.forEach((p, pi) => {
      const grand = opts.grand && p.inst === 'piano' && p.notes.some(n => n.hand) || (p.inst === 'piano' && p.notes.some(n => n.p < 55) && p.notes.some(n => n.p >= 60));
      const staffOf = n => grand ? ((n.hand ? n.hand === 'R' : n.p >= 60) ? 1 : 2) : 1;
      const clef = Inst.info(p.inst).clef;
      const q = Theory.quantizeSmart ? Theory.quantizeSmart(p.notes) : Theory.quantize(p.notes, 0.25);
      xml += `<part id="P${pi + 1}">`;
      for (let m = 0; m < measures; m++) {
        xml += `<measure number="${m + 1}">`;
        if (m === 0) xml += `<attributes><divisions>${DIV}</divisions><key><fifths>${fifths}</fifths><mode>${key.mode}</mode></key><time><beats>${meter}</beats><beat-type>4</beat-type></time>${grand ? '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>' : clef === 'bass' || clef === 'bass8' ? '<clef><sign>F</sign><line>4</line></clef>' : clef === 'alto' ? '<clef><sign>C</sign><line>3</line></clef>' : '<clef><sign>G</sign><line>2</line></clef>'}</attributes>${m === 0 ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(seq.bpm || 120)}</per-minute></metronome></direction-type><sound tempo="${Math.round(seq.bpm || 120)}"/></direction>` : ''}`;
        for (const staff of grand ? [1, 2] : [1]) {
          if (staff === 2) xml += `<backup><duration>${meter * DIV}</duration></backup>`;
          const ms = m * meter, me = ms + meter;
          // one voice per staff: chords by onset, durations cut at the next onset, ties across bar lines
          const ns = q.filter(n => staffOf(n) === staff && n.b < me && n.b + n.l > ms).map(n => ({ ...n, s: Math.max(n.b, ms), e: Math.min(n.b + n.l, me), tieIn: n.b < ms, tieOut: n.b + n.l > me }));
          const onsets = [...new Set(ns.map(n => n.s))].sort((a, b) => a - b);
          let cur = ms;
          const TM = v => v.tup ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : '';
          const tk = x => Math.round(x * DIV); // durations from rounded positions, so a bar always adds up exactly
          const emitRest = (at, len) => { let x = at; Theory.splitDurAt(at, len).forEach(v => { const d = tk(x + v.beats) - tk(x); x += v.beats; xml += `<note><rest/><duration>${d}</duration><voice>${staff}</voice><type>${v.type}</type>${v.dots ? '<dot/>' : ''}${TM(v)}${grand ? `<staff>${staff}</staff>` : ''}</note>`; }); };
          onsets.forEach((s, i) => {
            if (s < cur - 1e-6) return;
            if (s > cur + 1e-6) emitRest(cur, s - cur);
            const next = onsets[i + 1] ?? me, grp = ns.filter(n => n.s === s), end = Math.min(next, Math.max(...grp.map(n => n.e)));
            const pieces = Theory.splitDurAt(s, end - s);
            // grace notes come first, small and slashed, with no time of their own
            [...new Set(grp.flatMap(n => n.graces || []))].forEach(gp => { xml += `<note><grace slash="yes"/>${pitchXml(Math.round(gp))}<voice>${staff}</voice><type>eighth</type>${grand ? `<staff>${staff}</staff>` : ''}</note>`; });
            let px = s; const pd = pieces.map(v => { const d = tk(px + v.beats) - tk(px); px += v.beats; return d; });
            pieces.forEach((v, pj) => grp.forEach((n, gi) => {
              const tieStart = pj < pieces.length - 1 || (n.tieOut && end >= n.e - 1e-6), tieStop = pj > 0 || n.tieIn;
              xml += `<note>${gi ? '<chord/>' : ''}${pitchXml(Math.round(n.p))}<duration>${pd[pj]}</duration>${tieStop ? '<tie type="stop"/>' : ''}${tieStart ? '<tie type="start"/>' : ''}<voice>${staff}</voice><type>${v.type}</type>${v.dots ? '<dot/>' : ''}${TM(v)}${grand ? `<staff>${staff}</staff>` : ''}${pj === 0 && n.o === 'trill' ? '<notations><ornaments><trill-mark/></ornaments></notations>' : ''}${pj === 0 && n.o === 'slide' ? '<notations><articulations><scoop/></articulations></notations>' : ''}${tieStart || tieStop || n.f ? `<notations>${tieStop ? '<tied type="stop"/>' : ''}${tieStart ? '<tied type="start"/>' : ''}${n.f && pj === 0 ? `<technical><fingering>${n.f}</fingering></technical>` : ''}</notations>` : ''}</note>`;
            }));
            cur = end;
          });
          if (cur < me - 1e-6) emitRest(cur, me - cur);
        }
        xml += `</measure>`;
      }
      xml += `</part>`;
    });
    xml += `</score-partwise>`;
    return new Blob([xml], { type: 'application/vnd.recordare.musicxml+xml' });
  }
  async function pdf(pages, title) { // pages: canvases
    await loadAny(['https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js', 'https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js'], () => window.jspdf && window.jspdf.jsPDF);
    const { jsPDF } = window.jspdf, doc = new jsPDF({ unit: 'pt', format: 'letter' }), W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    pages.forEach((cv, i) => { if (i) doc.addPage(); const r = Math.min((W - 60) / cv.width, (H - 80) / cv.height); doc.setFontSize(10); doc.text(`${title} — page ${i + 1} of ${pages.length}`, 30, 30); doc.addImage(cv.toDataURL('image/png'), 'PNG', 30, 44, cv.width * r, cv.height * r); });
    return doc.output('blob');
  }
  // a file name: long song names keep their start and their end (the end says which remix, which bars or which part), so two exports
  // of one song never come out with the same name
  const safeName = s => { const n = String(s || 'SampleAll').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'SampleAll'; return n.length <= 90 ? n : n.slice(0, 40).replace(/_+$/, '') + '_' + n.slice(-49).replace(/^_+/, ''); };
  return { loadScript, save, rightsOK, wav, mp3, midiWrite, midiRead, musicxml, pdf, safeName, gmToInst };
})();

// ---------- locking audio to a steady beat ----------
// beatT: the times (s) of the beats in some audio (from a tempo map). The audio is time-warped so its beats fall exactly
// every spb seconds (pitch kept); what comes before the first beat and after the last is left at its own speed.
const TempoWarp = {
  needed(beatT, tol = 0.008) { if (!beatT || beatT.length < 3) return false; const n = beatT.length, k = (beatT[n - 1] - beatT[0]) / (n - 1); return beatT.some((t, i) => Math.abs(t - (beatT[0] + i * k)) > tol); },
  anchors(beatT, dur, spb, sr, outScale = 1) {
    const lead = beatT[0], A = [[0, 0]]; beatT.forEach((t, i) => A.push([(lead + i * spb) * sr * outScale, t * sr]));
    const n = beatT.length; A.push([(lead + (n - 1) * spb + Math.max(0, dur - beatT[n - 1]) * (spb / ((beatT[n - 1] - beatT[0]) / (n - 1)))) * sr * outScale, dur * sr]); return A;
  },
  async lock(chs, sr, beatT, spb, outScale = 1) { const dur = chs[0].length / sr; return Work.warp(chs, TempoWarp.anchors(beatT, dur, spb, sr, outScale), sr); }
};

// ---------- song model: analysis + transcription as a beat-based multi-part sequence ----------
const ROLE_COLOR = { melody: '#6fb6ff', harmony: '#f4a640', bass: '#b18cf0', drums: '#e9724c', all: '#e9edf2' };
const Song = (() => {
  // pick a plausible playback instrument for each part from the instrument likelihoods
  function guessInst(tr, role) {
    const L = Object.fromEntries((tr && tr.instruments ? tr.instruments.list : []).map(i => [i.id, i.like]));
    const best = (opts) => opts.sort((a, b) => (L[b[0]] || 0) - (L[a[0]] || 0))[0];
    if (role === 'melody') { const b = best([['piano', 'piano'], ['strings', 'violin'], ['vocals', 'flute'], ['synth', 'synthlead'], ['guitar', 'guitar'], ['winds', 'flute']]); return (L[b[0]] || 0) > 0.15 ? b[1] : 'piano'; }
    if (role === 'harmony') { const b = best([['piano', 'piano'], ['guitar', 'guitar'], ['strings', 'strings'], ['synth', 'synthpad']]); return (L[b[0]] || 0) > 0.15 ? b[1] : 'piano'; }
    if (role === 'bass') return (L.synth || 0) > 0.6 ? 'synthbass' : (L.strings || 0) > 0.5 && (L.drums || 0) < 0.3 ? 'cello' : (L.piano || 0) > 0.6 && (L.drums || 0) < 0.3 ? 'piano' : 'ebass';
    return 'kit-pop';
  }
  // a real bass instrument (bass guitar, synth bass, cello...) rather than the left hand of a piano: on solo piano the
  // bass tracker's lowest-pitch guesses would steer the chords wrong
  const hasBass = tr => { const L = ((tr.instruments && (tr.instruments.list || tr.instruments)) || []).find(x => x.id === 'bass'); return !L || L.like >= 0.55; };
  function build(r) {
    const a = r.analysis, tr = r.tr; if (!a) return null;
    const bpm = a.grid.bpm, off = a.grid.offset, spb = 60 / bpm, meter = (tr && tr.meter && tr.meter.beats) || 4, tm = a.grid.tm || null;
    const toB = t => secToBeat({ offset: off, bpm, tm }, t);
    const kickT = []; a.drums.kick.forEach((bar, b) => bar.forEach((v, s) => { if (v) kickT.push(off + (b * 16 + s) * spb / 4); }));
    const near = t => kickT.some(k => Math.abs(k - t) < 0.04);
    const conv = ns => ns.filter(n => !(n.p < 40 && n.d < 0.35 && near(n.t))).map(n => ({ b: +toB(n.t).toFixed(3), l: +Math.max(0.0625, n.d / spb).toFixed(3), p: n.p, v: +(n.v ?? 0.8).toFixed(2), c: n.conf ?? 0.5, ...(n.orn ? { o: n.orn, w: n.with } : {}), ...(n.vib ? { vib: n.vib } : {}) })).filter(n => n.b > -0.25);
    let parts;
    if (tr && tr.parts) {
      parts = [
        { id: 'melody', name: tr.lead ? tr.lead.name + ' (melody)' : 'Melody', role: 'melody', inst: tr.lead ? tr.lead.inst : guessInst(tr, 'melody'), lead: tr.lead ? tr.lead.kind : undefined, notes: conv(tr.parts.melody) },
        { id: 'harmony', name: 'Harmony / chords', role: 'harmony', inst: guessInst(tr, 'harmony'), notes: conv(tr.parts.harmony) },
        // the dedicated bass tracker (lowest strong pitch, smoothed) beats the general transcriber on the bass line
        // of a full mix; with trained-model stems the transcriber hears a clean bass and keeps its notes
        { id: 'bass', name: 'Bass', role: 'bass', inst: guessInst(tr, 'bass'), notes: tr.detail !== 'stems' && a.bass && a.bass.length >= 4 && hasBass(tr) ? a.bass.map(n => ({ b: n.s / 4, l: Math.max(0.0625, n.len / 4 - 0.02), p: n.p, v: n.v ?? 0.85, c: n.conf ?? 0.5 })) : conv(tr.parts.bass) }
      ];
    } else {
      // fallback: the beat-rebuild transcription (melody, bass, chords on the 16th grid)
      const st = n => ({ b: n.s / 4, l: n.len / 4, p: n.p, v: n.v, c: n.conf ?? 0.4 });
      parts = [
        { id: 'melody', name: 'Melody', role: 'melody', inst: 'piano', notes: a.lead.map(st) },
        { id: 'harmony', name: 'Harmony / chords', role: 'harmony', inst: 'piano', notes: chordsToNotes(a.chords).map(n => ({ b: n.s / 4, l: n.len / 4, p: n.p, v: n.v, c: 0.4 })) },
        { id: 'bass', name: 'Bass', role: 'bass', inst: 'ebass', notes: a.bass.map(st) }
      ];
    }
    const dn = []; const MAP = { kick: 36, snare: 38, hat: 42 };
    for (const r2 of ['kick', 'snare', 'hat']) a.drums[r2].forEach((bar, b) => bar.forEach((v, s) => { if (v) dn.push({ b: b * 4 + s / 4 + (s % 2 ? a.swing / 4 : 0), l: 0.25, p: MAP[r2], v, c: 0.6 }); }));
    parts.push({ id: 'drums', name: 'Drums', role: 'drums', inst: 'kit-pop', notes: dn.sort((x, y) => x.b - y.b) });
    parts.forEach(p => { p.color = ROLE_COLOR[p.role]; p.vol = 0; p.pan = 0; p.verb = p.role === 'drums' ? 0.08 : 0.2; p.mute = false; p.solo = false; });
    const lengthBeats = Math.max(4, Math.ceil(secToBeat({ offset: off, bpm, tm }, r.buffer.duration)));
    let key = { tonic: a.key.tonic, mode: a.key.mode };
    const all = parts.filter(p => p.role !== 'drums').flatMap(p => p.notes.map(n => p.role === 'melody' ? { ...n, mel: true } : n));
    if (tr && tr.parts) key = keyFromNotes(all, parts.find(p => p.role === 'bass').notes, lengthBeats, meter) || key;
    const fx = r.fix || {}; if (fx.key) key = { tonic: fx.key.tonic, mode: fx.key.mode, fixed: true };
    const chords = DSP2.chordTimeline(all, lengthBeats, meter >= 4 ? 2 : meter, key, meter);
    if (fx.chords) Object.entries(fx.chords).forEach(([b, c]) => { const ch = chords.find(x => Math.abs(x.b - +b) < 1e-6); if (ch) { delete ch.nc; ch.root = c.root; ch.quality = c.quality; ch.conf = 1; ch.fixed = true; } });
    const markers = a.sections.map(s => ({ b: s.bar * 4, label: s.label }));
    return { name: r.name.replace(/\.[^.]+$/, ''), bpm, meter, key, offset: off, tm, lengthBeats, parts, chords, markers, source: 'song', songId: r.id };
  }
  // key from the transcribed notes: how long each pitch class sounds, the bass notes, and the chords they make
  function keyFromNotes(all, bassNotes, lengthBeats, meter) {
    const ch = new Array(12).fill(0), bh = new Array(12).fill(0);
    all.forEach(n => { if ((n.c ?? 1) > 0.25) ch[((n.p % 12) + 12) % 12] += n.l * (n.v ?? 0.7) * (n.mel ? 0.6 : 1); });
    bassNotes.forEach(n => bh[((n.p % 12) + 12) % 12] += n.l);
    if (ch.every(v => v === 0)) return null;
    const neutral = DSP2.chordTimeline(all, lengthBeats, meter >= 4 ? 2 : meter, null, meter).filter(c => !c.nc);
    const weighted = []; neutral.forEach(c => { for (let k = 0; k < Math.max(1, Math.round(c.l / 2)); k++) weighted.push(c); });
    const k = Theory.keyFrom(ch, bh, () => weighted, { ks: 0.5, dia: 1, ton: 0.6, edge: 0.15 }); Song._lastKey = k;
    return { tonic: k.tonic, mode: k.mode };
  }
  function seq(r) { if (!r) return null; if (!r.seq || r.seq._ver !== (r.tr ? 2 : 1)) { r.seq = build(r); if (r.seq) r.seq._ver = r.tr ? 2 : 1; } return r.seq; }
  // with a tempo map (s.tm: the time of each beat, from beat s.tm.b0) beats follow the song's real timing; past its ends
  // and without one, the fixed grid
  function beatToSec(s, b) {
    const m = s.tm; if (!m || !m.t || m.t.length < 2) return (s.offset || 0) + b * 60 / s.bpm;
    const t = m.t, n = t.length, i = b - m.b0;
    if (i <= 0) return t[0] + i * (t[Math.min(8, n - 1)] - t[0]) / Math.min(8, n - 1);
    if (i >= n - 1) return t[n - 1] + (i - n + 1) * (t[n - 1] - t[Math.max(0, n - 9)]) / Math.min(8, n - 1);
    const k = Math.floor(i); return t[k] + (i - k) * (t[k + 1] - t[k]);
  }
  function secToBeat(s, x) {
    const m = s.tm; if (!m || !m.t || m.t.length < 2) return (x - (s.offset || 0)) * s.bpm / 60;
    const t = m.t, n = t.length;
    if (x <= t[0]) return m.b0 + (x - t[0]) / ((t[Math.min(8, n - 1)] - t[0]) / Math.min(8, n - 1));
    if (x >= t[n - 1]) return m.b0 + n - 1 + (x - t[n - 1]) / ((t[n - 1] - t[Math.max(0, n - 9)]) / Math.min(8, n - 1));
    let lo = 0, hi = n - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= x) lo = mid; else hi = mid; }
    return m.b0 + lo + (x - t[lo]) / (t[lo + 1] - t[lo]);
  }
  // the beat times inside [t0, t1) of a song, relative to t0 (a clip cut from it keeps them, so it can be locked to a beat later)
  function beatTimes(s, t0, t1) { if (!s.tm) return null; const out = []; for (let b = Math.ceil(secToBeat(s, t0) - 1e-6); ; b++) { const t = beatToSec(s, b); if (t >= t1 - 1e-4) break; out.push(+(t - t0).toFixed(4)); } return out.length >= 2 ? out : null; }
  function barBeat(s, b) { const m = s.meter || 4; if (b < 0) return '0.0'; return `${Math.floor(b / m) + 1}.${Math.floor(b % m) + 1}`; }
  // notes of the given parts inside [fromB, toB), shifted to start at 0
  function slice(s, fromB, toB) { const out = JSON.parse(JSON.stringify(s)); delete out.tm; out.parts.forEach(p => p.notes = p.notes.filter(n => n.b >= fromB - 0.01 && n.b < toB).map(n => ({ ...n, b: +(n.b - fromB).toFixed(3), l: Math.min(n.l, toB - n.b) }))); out.chords = (s.chords || []).filter(c => c.b + c.l > fromB && c.b < toB).map(c => ({ ...c, b: Math.max(0, c.b - fromB), l: Math.min(c.b + c.l, toB) - Math.max(c.b, fromB) })); const mk = (s.markers || []).slice().sort((a, b) => a.b - b.b), before = mk.filter(m => m.b <= fromB + 1e-6).pop(); out.markers = (before ? [{ ...before, b: 0 }] : []).concat(mk.filter(m => m.b > fromB + 1e-6 && m.b < toB).map(m => ({ ...m, b: +(m.b - fromB).toFixed(3) }))); out.lengthBeats = toB - fromB; out.offset = 0; out.fromBeat = fromB; return out; }
  function stats(p) { const ns = p.notes; if (!ns.length) return { n: 0 }; const ps = ns.map(n => n.p); return { n: ns.length, lo: Math.min(...ps), hi: Math.max(...ps), conf: ns.reduce((s, n) => s + (n.c ?? 0.5), 0) / ns.length }; }
  return { seq, build, beatToSec, secToBeat, beatTimes, barBeat, slice, stats, guessInst };
})();

// ---------- small canvas helpers ----------
// Sharp canvases on Retina/HiDPI screens, but never bigger than Safari allows (about 16.7 million pixels and 16384 px
// per side): a canvas over the limit draws nothing in Safari, and in any browser costs 4 bytes per pixel of memory.
const CANVAS_MAX_PX = 16e6, CANVAS_MAX_SIDE = 16384;
function hiDPI(cv, w, h) {
  let dpr = Math.min(3, window.devicePixelRatio || 1);
  dpr = Math.min(dpr, Math.sqrt(CANVAS_MAX_PX / Math.max(1, w * h)), CANVAS_MAX_SIDE / Math.max(1, w), CANVAS_MAX_SIDE / Math.max(1, h));
  cv.style.width = w + 'px'; cv.style.height = h + 'px'; cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr));
  const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); return c;
}
function confPill(c) { if (c == null) return ''; const k = c > 0.66 ? 'lk-hi' : c > 0.4 ? 'lk-mid' : 'lk-lo'; return `<span class="pill ${k}">${c > 0.66 ? 'High' : c > 0.4 ? 'Medium' : 'Low'} confidence · ${Math.round(c * 100)}%</span>`; }
function likeWord(l) { return l > 0.6 ? 'Likely' : l > 0.3 ? 'Possible' : l > 0.1 ? 'Unlikely' : 'Not found'; }
// shared waveform peaks (per buffer, per width)
const PeakCache = new WeakMap();
function bufPeaks(buf, w, from = 0, to = buf.duration) {
  const key = w + ':' + from.toFixed(3) + ':' + to.toFixed(3); let m = PeakCache.get(buf); if (!m) PeakCache.set(buf, m = new Map()); if (m.has(key)) return m.get(key);
  const sr = buf.sampleRate, a = Math.floor(from * sr), b = Math.min(buf.length, Math.ceil(to * sr)), per = (b - a) / w, chs = Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, c) => buf.getChannelData(c));
  const mn = new Float32Array(w), mx = new Float32Array(w), rms = new Float32Array(w), stride = Math.max(1, Math.floor(per / 128));
  for (let x = 0; x < w; x++) { let lo = 0, hi = 0, s = 0, c = 0; const e = Math.min(b, Math.floor(a + (x + 1) * per)); for (let i = Math.floor(a + x * per); i < e; i += stride) for (const d of chs) { const v = d[i]; if (v < lo) lo = v; if (v > hi) hi = v; s += v * v; c++; } mn[x] = lo; mx[x] = hi; rms[x] = Math.sqrt(s / (c || 1)); }
  const r = { mn, mx, rms }; if (m.size > 30) m.clear(); m.set(key, r); return r;
}
function drawPeaks(c, pk, x0, y0, w, h, col, colRms) {
  const mid = y0 + h / 2;
  c.fillStyle = col; for (let x = 0; x < w; x++) { const t = Math.max(pk.mx[x], -pk.mn[x]); c.fillRect(x0 + x, mid - t * h / 2, 1, Math.max(1, t * h)); }
  if (colRms) { c.fillStyle = colRms; for (let x = 0; x < w; x++) { const t = Math.min(1, pk.rms[x] * 1.6); c.fillRect(x0 + x, mid - t * h / 2, 1, Math.max(1, t * h)); } }
}

// holo waveform: violet-to-cyan gradient, a soft additive glow behind (drawn once per redraw, never per frame)
function drawPeaksHolo(c, pk, x0, y0, w, h) {
  const g = c.createLinearGradient(x0, 0, x0 + w, 0); g.addColorStop(0, '#9b8cff'); g.addColorStop(0.5, '#6fb6ff'); g.addColorStop(1, '#4fd6e8');
  const gr = c.createLinearGradient(x0, 0, x0 + w, 0); gr.addColorStop(0, 'rgba(155,140,255,.35)'); gr.addColorStop(1, 'rgba(79,214,232,.35)');
  c.save(); c.globalCompositeOperation = 'lighter'; c.filter = 'blur(5px)'; c.globalAlpha = 0.7; drawPeaks(c, pk, x0, y0, w, h, gr); c.restore();
  drawPeaks(c, pk, x0, y0, w, h, gr, g);
}

// ---------- section registry ----------
const Sections = {};
const SECTION_ORDER = ['studio', 'instrumental', 'stems', 'piano', 'maker', 'gamekit', 'builder', 'sampler', 'remix', 'fuse', 'lyrics', 'teacher', 'sing', 'explorer', 'library', 'rebuild'];
const SECTION_META = {
  studio: { label: 'Studio', icon: '<svg viewBox="0 0 24 24"><path d="M4 15V9M8 18V6M12 21V3M16 17V7M20 14v-4"/></svg>' },
  piano: { label: 'Free play', icon: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v8M12 5v8M16 5v8"/></svg>' },
  instrumental: { label: 'Instrumental', icon: '<svg viewBox="0 0 24 24"><path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path d="M3 4l18 16"/></svg>' },
  stems: { label: 'Stems', icon: '<svg viewBox="0 0 24 24"><path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path d="M2 21h20"/></svg>' },
  sampler: { label: 'Sampler', icon: '<svg viewBox="0 0 24 24"><path d="M3 12h3l2-6 3 12 3-9 2 3h5"/></svg>' },
  remix: { label: 'Remix Lab', icon: '<svg viewBox="0 0 24 24"><path d="M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3"/><path d="m18 4 2 3-2 3M18 14l2 3-2 3"/></svg>' },
  fuse: { label: 'Song Fuser', icon: '<svg viewBox="0 0 24 24"><circle cx="8" cy="12" r="5"/><circle cx="16" cy="12" r="5"/></svg>' },
  maker: { label: 'Make a track', icon: '<svg viewBox="0 0 24 24"><path d="M5 19 19 5M15 5h4v4"/><path d="M5 8l1.5-3L8 8l3 1.5L8 11l-1.5 3L5 11 2 9.5z"/></svg>' },
  gamekit: { label: 'Game music', icon: '<svg viewBox="0 0 24 24"><rect x="2.5" y="7" width="19" height="11" rx="5"/><path d="M7 10.5v4M5 12.5h4"/><circle cx="15.5" cy="11.5" r="1"/><circle cx="18" cy="13.5" r="1"/></svg>' },
  builder: { label: 'Song Builder', icon: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="7" height="5" rx="1"/><rect x="12" y="5" width="9" height="5" rx="1"/><rect x="7" y="14" width="10" height="5" rx="1"/></svg>' },
  lyrics: { label: 'Lyrics', icon: '<svg viewBox="0 0 24 24"><path d="M4 6h11M4 11h11M4 16h7"/><circle cx="18" cy="17" r="2.5"/><path d="M20.5 17V7l-3 1"/></svg>' },
  sing: { label: 'Sing', icon: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>' },
  teacher: { label: 'Piano Teacher', icon: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v8M12 5v14M16 5v8"/></svg>' },
  explorer: { label: 'Instruments', icon: '<svg viewBox="0 0 24 24"><circle cx="8" cy="17" r="3"/><path d="M11 17V5l9-2v12"/><circle cx="17" cy="15" r="3"/></svg>' },
  library: { label: 'My Library', icon: '<svg viewBox="0 0 24 24"><path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5 3.5-1 3 15-3.5 1z"/></svg>' },
  rebuild: { label: 'Beat Rebuild', icon: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>' }
};
// four groups in the main navigation; each remembers the page last opened in it
const SECTION_GROUPS = [
  { id: 'song', label: 'Song', secs: ['studio', 'instrumental', 'explorer', 'lyrics'], more: ['stems', 'rebuild'], icon: '<svg viewBox="0 0 24 24" class="glyph"><path class="g-frame" d="M12 2.6l8.1 4.7v9.4L12 21.4l-8.1-4.7V7.3z"/><path d="M7.5 12v0M9.5 10v4M12 8v8M14.5 10.5v3M16.5 11.5v1"/><circle class="g-node" cx="12" cy="2.6" r=".9"/><circle class="g-node" cx="12" cy="21.4" r=".9"/></svg>' },
  { id: 'create', label: 'Create', secs: ['maker', 'gamekit', 'builder', 'sampler', 'remix', 'fuse'], icon: '<svg viewBox="0 0 24 24" class="glyph"><circle class="g-frame" cx="12" cy="12" r="9.2"/><path d="M12 5.5l1.6 4.9 4.9 1.6-4.9 1.6L12 18.5l-1.6-4.9L5.5 12l4.9-1.6z"/><circle class="g-node" cx="19.6" cy="6.8" r=".9"/><circle class="g-node" cx="4.4" cy="17.2" r=".9"/></svg>' },
  { id: 'learn', label: 'Learn', secs: ['teacher', 'sing', 'piano'], icon: '<svg viewBox="0 0 24 24" class="glyph"><path class="g-frame" d="M12 2.6l8.1 4.7v9.4L12 21.4l-8.1-4.7V7.3z"/><path d="M7.5 8.5h9v7h-9zM10.5 8.5v4M13.5 8.5v4M12 12.5v3"/><circle class="g-node" cx="20.1" cy="7.3" r=".9"/></svg>' },
  { id: 'library', label: 'Library', secs: ['library'], icon: '<svg viewBox="0 0 24 24" class="glyph"><ellipse class="g-frame" cx="12" cy="17" rx="8" ry="3"/><ellipse cx="12" cy="12" rx="8" ry="3"/><ellipse cx="12" cy="7" rx="8" ry="3"/><circle class="g-node" cx="12" cy="7" r=".9"/></svg>' }
];
const SUB_LABEL = { sing: 'Sing', maker: 'Make a track', gamekit: 'Game music', teacher: 'Lessons', piano: 'Free play', studio: 'Overview', instrumental: 'Parts', stems: 'Stems mixer', explorer: 'Notes', lyrics: 'Lyrics', builder: 'Build', sampler: 'Sample', remix: 'Remix', fuse: 'Mashup', rebuild: 'Beat analysis' };
// height of the phone's bottom dock (player + tabs), 0 where they are not fixed to the bottom
const dockH = () => { let d = 0; [document.querySelector('.row2'), document.getElementById('sections')].forEach(el => { if (el && getComputedStyle(el).position === 'fixed') d = Math.max(d, innerHeight - el.getBoundingClientRect().top); }); return d; };
const groupOf = sec => SECTION_GROUPS.find(g => g.secs.includes(sec) || (g.more || []).includes(sec)) || SECTION_GROUPS[0];
function go(section, opts) {
  if (section !== S.section) S.navAt = Date.now();
  if (section !== S.section) Player.clearKeyed();
  if (section === 'rebuild' && S.reconStale && typeof markDirty === 'function') setTimeout(() => markDirty(true), 0); const prev = Sections[S.section]; if (section !== S.section && prev && prev.leave) prev.leave(); if (Player.playing && section !== S.section) Player.stop(); if (S.section === 'rebuild' && section !== 'rebuild') stop(); S.section = section; if (opts) Object.assign(S, opts); UI.refresh(); window.scrollTo({ top: 0 }); try { if (location.hash !== '#' + section) history.replaceState(null, '', '#' + section); } catch (e) { } }
