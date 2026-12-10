// app.js - state, project model, import, playback, undo, render scheduling.
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const deep = o => JSON.parse(JSON.stringify(o));
let actx = null;
// iPhone: without a "playback" audio session, Web Audio is silent while the ring/silent switch is on silent.
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* not supported */ }
// 'interactive' keeps the delay between pressing a key and hearing it short (Mac and Chromebook audio stacks add a lot in
// 'playback' mode, which made the Piano Teacher feel laggy)
document.addEventListener('DOMContentLoaded', () => { if (Device.mac || Device.ipad) document.querySelectorAll('[title*="Ctrl+"]').forEach(el => el.title = el.title.replace('Ctrl+Y', '⌘⇧Z').replace(/Ctrl\+/g, '⌘')); });
const AC = () => actx || (actx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' }));
// Safari only lets audio start inside a click or key press. If a button first waits for something (rendering a remix,
// preparing a lesson) the later start is not allowed, so the audio engine is woken on the very first press anywhere,
// and again whenever the system paused it (another app took the audio, the Mac slept, the tab was hidden).
(() => {
  const wake = () => { try { const c = AC(); if (c.state !== 'running') { c.resume(); const b = c.createBuffer(1, 1, c.sampleRate), s = c.createBufferSource(); s.buffer = b; s.connect(c.destination); s.start(0); } } catch (e) { } };
  ['pointerdown', 'keydown', 'touchend'].forEach(t => addEventListener(t, wake, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && actx && actx.state !== 'running') actx.resume().catch(() => { }); });
})();
const ICON = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="1.5"/></svg>'
};
function setPlayIcon(playing) { const b = $('#play'); if (!b) return; b.innerHTML = playing ? ICON.stop : ICON.play; b.setAttribute('aria-label', playing ? 'Stop' : 'Play'); b.classList.toggle('on', playing); }

const S = {
  refs: [], ref: null, analysis: null, project: null, recon: null, reconProf: null, cmp: null, cmpRange: null,
  undo: [], redo: [], tab: 'Analysis', selBar: 0, prRole: 'bass', loop: { on: false, from: 0, to: 4 },
  ab: 'ref', volMatch: true, matches: {}, chat: [], busy: false, history: [], demoTruth: null, onFrame: null,
  section: 'studio', song: null
};
const caps = {};
(async () => { try { if (window.claude && claude.use) { caps.downloads = await claude.use('downloads'); caps.sample = await claude.use('sample'); UI.refresh(); } } catch (e) { /* capabilities unavailable */ } })();

function setStatus(msg, p) { $('#msg').textContent = msg; if (p != null) $('#prog').style.width = Math.round(DSP.clamp(p, 0, 1) * 100) + '%'; }
let toastTimer;
function toast(html, ms = 3500, onUndo, label = 'Undo') {
  const t = $('#toast'); t.innerHTML = `<span>${html}</span>` + (onUndo ? `<button id="toastUndo">${esc(label)}</button>` : '');
  t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms);
  if (onUndo) $('#toastUndo').onclick = () => { onUndo(); t.hidden = true; };
}

// share of energy below ~160 Hz (bands 0-7 of the 24-band profile)
function lowRatio(a) { let lo = 0, tot = 0; for (const st of a.stats) st.bandsDb.forEach((d, i) => { const e = Math.pow(10, d / 10); tot += e; if (i < 8) lo += e; }); return tot ? lo / tot : 0; }
const transcribeJob = (j, p) => DSP2.analyseNotes(j, p);

// ---------- background analysis worker (falls back to the UI thread if it can't start) ----------
const Work = (() => {
  let w = null, seq = 0; const pending = new Map();
  const ready = new Promise(res => {
    try {
      w = new Worker('worker.js');
      w.onmessage = e => { const m = e.data, p = pending.get(m.id); if (!p) return; if (m.progress) return p.onProgress && p.onProgress(...m.progress); pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); };
      w.onerror = () => { w = null; res(false); };
      call({ op: 'ping' }).then(() => res(true));
      setTimeout(() => res(!!w && false), 4000);
    } catch (e) { w = null; res(false); }
  }).then(ok => { if (!ok) w = null; Work.mode = ok ? 'worker' : 'main thread'; return ok; });
  function call(msg, transfer = [], onProgress) {
    return new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject, onProgress }); w.postMessage({ ...msg, id }, transfer); });
  }
  const Work = {
    mode: 'starting',
    async analyze(ref, buffer, progress, opts) {
      const [x22, x11] = await Promise.all([DSP.resample(buffer, 22050), DSP.resample(buffer, 11025)]);
      const { L, R } = DSP.channelSample(buffer), job = { x22, x11, duration: buffer.duration, L, R, opts: opts || null };
      if (!(await ready) || !w) return DSP.analyzeX(job, progress);
      return call({ op: 'analyze', ref, ...job }, [x22.buffer, x11.buffer, L.buffer, R.buffer], progress);
    },
    async compare(ref, analysis, buffer, grid, from, to) {
      const x22 = await DSP.resample(buffer, 22050);
      if (!(await ready) || !w) return DSP.compare(analysis, await DSP.profileX(x22, buffer.duration), grid, from, to);
      return call({ op: 'compare', ref, x22, duration: buffer.duration, grid, from, to }, [x22.buffer]);
    },
    async drop(ref) { if (await ready) call({ op: 'drop', ref }); },
    // time-stretch (WSOLA) off the UI thread; the arrays passed in are handed over to the worker (pass copies)
    async lead(x, sr, o) { if (!(await ready) || !w) return Lead.track(x, sr, o); return call({ op: 'lead', x, sr, o }, [x.buffer]); },
    async tuning(x, sr) { if (!(await ready) || !w) return Lead.tuning(x, sr); return call({ op: 'tuning', x: x.slice(), sr }, []); },
    async warp(chs, anchors, sr) { if (!(await ready) || !w) return DSP2.warpChannels(chs, anchors, sr); return call({ op: 'warp', chs, anchors, sr }, chs.map(x => x.buffer)); },
    async stretch(chs, factor, sr) { if (!(await ready) || !w) return DSP2.stretchChannels(chs, factor, sr); return call({ op: 'stretch', chs, factor, sr }, chs.map(x => x.buffer)); },
    // second stage: polyphonic notes, parts, instruments, meter (DSP2)
    async transcribe(r, progress, opts) {
      // with trained-model stems, notes can be taken from bass + other + vocals (no drums)
      let src = r.buffer;
      if (opts && opts.noDrums && r.stemModel && r.stemBufs) {
        const ks = ['bass', 'other'].concat(opts.noVocals ? [] : ['vocals']).filter(k => r.stemBufs[k]), b0 = r.stemBufs[ks[0]], ctx = new OfflineAudioContext(2, b0.length, b0.sampleRate);
        ks.forEach(k => { const s = ctx.createBufferSource(); s.buffer = r.stemBufs[k]; s.connect(ctx.destination); s.start(); });
        src = await ctx.startRendering();
      }
      let x22 = await DSP.resample(src, 22050); const { L, R } = DSP.channelSample(src, 200000);
      // a recording that sits between two notes (old tape speed, a detuned band) is first brought onto A440: otherwise
      // every note detector splits its notes between the two neighbouring semitones
      let tune = 0; try { tune = await Work.tuning(x22, 22050); } catch (e) { }
      const k = Math.abs(tune) >= 0.1 ? Math.pow(2, tune / 12) : 1;
      if (k !== 1) x22 = slowBy(x22, k);
      const a = r.analysis, kick = a.prof.flux.kick, job = { opts, x22, duration: r.buffer.duration, L, R, bpm: a.grid.bpm, phase: a.tempo.phase, drumsPerBar: (['kick', 'snare', 'hat'].reduce((s, k) => s + a.drums[k].flat().filter(Boolean).length, 0)) / Math.max(1, a.grid.bars), bassNotes: a.bass.length, lowRatio: lowRatio(a), onset: Float32Array.from(a.prof.flux.full), fr: a.prof.fr };
      // the trained models run here on the page (GPU) before the rest goes to the worker; without them the
      // worker's own transcriber does everything as before
      let p0 = 0;
      if (typeof ML !== 'undefined' && !(opts && opts.noModel)) {
        const ml = await AIW.ml(x22, await DSP.resample(r.buffer, 16000), (m, p) => progress(m, p * 0.45), { minLen: opts && opts.mlMinLen }).catch(e => ({ errors: [e.message] }));
        if (ml.notes) job.mlNotes = ml.notes; if (ml.inst) job.mlInst = ml.inst;
        if (ml.errors && ml.errors.length) console.warn('trained models:', ml.errors.join('; '));
        if (ml.notes || ml.inst) p0 = 0.45;
      }
      const prog = p0 ? (m, p) => progress(m, p0 + p * (1 - p0)) : progress;
      const res = (!(await ready) || !w) ? await transcribeJob(job, prog) : await call({ op: 'transcribe', ...job }, [x22.buffer, job.onset.buffer], prog);
      // back to the recording's own timeline (the notes were read from the slowed copy)
      if (k !== 1) { const seen = new Set(), fix = n => { if (seen.has(n)) return; seen.add(n); n.t /= k; n.d /= k; }; (res.notes || []).forEach(fix); if (res.parts) Object.values(res.parts).forEach(a => Array.isArray(a) && a.forEach(fix)); }
      res.tuning = tune;
      return res;
    },
    async separate(buffer, progress, rate) {
      const sr = rate || (buffer.duration > 150 ? 22050 : 44100), ctx = new OfflineAudioContext(2, Math.ceil(buffer.duration * sr), sr), src = ctx.createBufferSource(); src.buffer = buffer; src.connect(ctx.destination); src.start();
      const b = await ctx.startRendering(), L = b.getChannelData(0).slice(), R = buffer.numberOfChannels > 1 ? b.getChannelData(1).slice() : L.slice();
      const stereo = buffer.numberOfChannels > 1;
      if (!(await ready) || !w) return DSP2.separate(L, stereo ? R : L, sr, p => progress && progress(p));
      return call({ op: 'separate', L, R: stereo ? R : null, sr }, stereo ? [L.buffer, R.buffer] : [L.buffer], (m, p) => progress && progress(p));
    }
  };
  return Work;
})();

// ---------- project model ----------
const stepDur = () => 60 / S.project.bpm / 4;
const barDur = () => 240 / S.project.bpm;
function chordsToNotes(chs) {
  const out = []; chs.forEach(c => DSP.chordNotes(c).forEach(p => out.push({ s: c.bar * 16, len: 16, p, v: 0.6 }))); return out;
}
// ---------- user corrections: tempo (half / double), key, single chords ----------
function saveFix(r) { if (!r.hash) return; Store.putItem({ id: 'fix:' + r.hash, type: 'fix', name: r.name + ' corrections', data: r.fix || {} }); }
async function fixTempo(r, bpm) {
  r.fix = { ...(r.fix || {}), bpm: +bpm.toFixed(2), chords: {} }; saveFix(r);
  setStatus(`${r.name}: re-measuring at ${r.fix.bpm} BPM`, 0);
  try { r.analysis = await Work.analyze(r.id, r.buffer, (m, p) => setStatus(`${r.name}: ${m}`, p), { bpm: r.fix.bpm, bar1: r.fix.bar1, bar1At: r.fix.bar1At }); r.seq = null; setStatus(`${r.name}: tempo set to ${r.fix.bpm} BPM`, 1); }
  catch (e) { toast('Could not re-measure: ' + esc(e.message || e), 6000); }
  UI.refresh();
}
// bar 1 set by tapping along: every bar line moves to the tapped downbeat; the notes found stay
async function fixBar1(r, t, at) {
  r.fix = { ...(r.fix || {}), bar1: +t.toFixed(4), bar1At: at != null ? +at.toFixed(4) : undefined, chords: {} }; saveFix(r);
  setStatus(`${r.name}: moving the bar lines`, 0);
  try { r.analysis = await Work.analyze(r.id, r.buffer, (m, p) => setStatus(`${r.name}: ${m}`, p), { bpm: r.fix.bpm || r.analysis.grid.bpm, bar1: r.fix.bar1, bar1At: r.fix.bar1At }); r.seq = null; setStatus(`${r.name}: bar 1 set`, 1); toast('Bar lines moved to where you tapped. Every page uses them now.', 5000); }
  catch (e) { toast('Could not move the bar lines: ' + esc(e.message || e), 6000); }
  UI.refresh();
}
function fixKey(r, key) { r.fix = { ...(r.fix || {}), key: key ? { tonic: key.tonic, mode: key.mode } : null }; saveFix(r); r.seq = null; UI.refresh(); }
function fixChord(r, b, ch) { r.fix = { ...(r.fix || {}) }; r.fix.chords = { ...(r.fix.chords || {}) }; if (ch) r.fix.chords[b] = { root: ch.root, quality: ch.quality }; else delete r.fix.chords[b]; saveFix(r); r.seq = null; UI.refresh(); }
// After the full transcription, the rebuild's key, chords and melody come from it (it hears the melody and the
// chord thirds far more reliably than the quick first pass). Only applied while the rebuild is still untouched.
const NOTE_PC = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
function upgradeFromTranscription(r, p = S.project) {
  if (!r || !r.tr || r.tr.fromMidi || !r.analysis || !p) return false;
  const q = Song.seq(r); if (!q || (q.meter || 4) !== 4) return false;
  const a = r.analysis, bars = p.bars, simple = c => (c.quality || '').startsWith('m') && !(c.quality || '').startsWith('maj') ? 'm' : '';
  // chord per bar: the one covering most of the bar
  const chords = [];
  for (let b = 0; b < bars; b++) {
    const cover = new Map(); q.chords.forEach(c => { if (c.nc) return; const ov = Math.min(c.b + c.l, b * 4 + 4) - Math.max(c.b, b * 4); if (ov > 0) { const k = c.root + simple(c); cover.set(k, (cover.get(k) || 0) + ov); } });
    let best = null, bv = 0; cover.forEach((v, k) => { if (v > bv) { bv = v; best = k; } });
    const prev = chords[b - 1] || a.chords[b];
    if (best == null) { chords.push({ ...(prev || { root: q.key.tonic, quality: '' }), bar: b }); continue; }
    const root = parseInt(best, 10), quality = String(best).replace(/^\d+/, '');
    chords.push({ bar: b, root, quality, name: NOTE_PC[root] + quality, conf: 0.8 });
  }
  const mel = q.parts.filter(x => x.role === 'melody').flatMap(x => x.notes).filter(n => (n.c ?? 1) > 0.3);
  const lead = mel.map(n => ({ s: Math.round(n.b * 4), len: Math.max(1, Math.round(n.l * 4)), p: n.p, v: +Math.min(1, 0.55 + 0.4 * (n.v ?? 0.7)).toFixed(2) })).filter(n => n.s >= 0 && n.s < bars * 16)
    .sort((x, y) => x.s - y.s).filter((n, i, arr) => !arr[i + 1] || arr[i + 1].s !== n.s || arr[i + 1].p < n.p); // one note per step, the highest
  lead.forEach((n, i) => { const nx = lead[i + 1]; if (nx && n.s + n.len > nx.s) n.len = Math.max(1, nx.s - n.s); });
  a.key = { ...a.key, tonic: q.key.tonic, mode: q.key.mode }; a.chords = chords; if (lead.length >= 4) a.lead = lead.map(n => ({ ...n, conf: 0.7 }));
  p.key = { tonic: q.key.tonic, mode: q.key.mode }; p.notes.chords = chordsToNotes(chords); if (lead.length >= 4) p.notes.lead = lead;
  return true;
}
function newProject(a, name) {
  const channels = {};
  Engine.ROLES.forEach(r => channels[r] = {
    vol: r === 'chords' ? -6 : r === 'lead' ? -3 : 0, pan: r === 'hat' ? 0.15 : r === 'lead' ? -0.1 : 0, mute: false, solo: false,
    preset: Engine.PRESETS[r][0].id, drive: 0, cutoff: 18000,
    verb: r === 'snare' ? +(a.mix.reverb * 0.6).toFixed(2) : (r === 'lead' || r === 'chords') ? a.mix.reverb : 0
  });
  return {
    name, bpm: a.grid.bpm, offset: a.grid.offset, bars: a.grid.bars, swing: a.swing, key: { tonic: a.key.tonic, mode: a.key.mode },
    drums: deep(a.drums), notes: { bass: a.bass.map(({ s, len, p, v }) => ({ s, len, p, v })), lead: a.lead.map(({ s, len, p, v }) => ({ s, len, p, v })), chords: chordsToNotes(a.chords) },
    sections: a.sections.map(s => ({ bar: s.bar, label: s.label })), channels,
    master: { eq: { low: 0, lowMid: 0, highMid: 0, high: 0 }, gain: 0, compress: a.mix.compression !== 'light' }, nudgeMs: 0
  };
}
function commit() { if (!S.project) return; S.undo.push(JSON.stringify(S.project)); if (S.undo.length > 150) S.undo.shift(); S.redo = []; syncHeader(); }
function undo() { if (!S.undo.length) return; S.redo.push(JSON.stringify(S.project)); S.project = JSON.parse(S.undo.pop()); afterChange(); toast('Undone'); }
function redo() { if (!S.redo.length) return; S.undo.push(JSON.stringify(S.project)); S.project = JSON.parse(S.redo.pop()); afterChange(); toast('Redone'); }
function afterChange(noRefresh) { syncHeader(); markDirty(); if (!noRefresh) UI.refresh(); }

// ---------- demo reference (generated, so the app opens in a working state) ----------
function demoTruth() {
  const prog = [{ r: 9, b: 33 }, { r: 5, b: 29 }, { r: 0, b: 36 }, { r: 7, b: 31 }]; // Am F C G
  const bars = 12, d = { kick: [], snare: [], hat: [] }, bass = [], lead = [], chords = [];
  const motifs = [[76, 74, 72, 74, 69], [77, 76, 72, 69, 72], [76, 72, 67, 72, 74], [74, 71, 67, 71, 74]];
  for (let b = 0; b < bars; b++) {
    const full = b >= 4, c = prog[b % 4];
    d.kick[b] = new Array(16).fill(0); d.snare[b] = new Array(16).fill(0); d.hat[b] = new Array(16).fill(0);
    (full ? [0, 7, 10] : b % 2 ? [] : [0]).forEach(s => d.kick[b][s] = s === 0 ? 1 : 0.85);
    if (full) [4, 12].forEach(s => d.snare[b][s] = 1);
    for (let s = 0; s < 16; s += 2) d.hat[b][s] = s % 4 ? 0.6 : 0.9;
    if (full && b % 4 === 3) [13, 15].forEach(s => d.hat[b][s] = 0.55);
    if (full) { bass.push({ s: b * 16, len: 6, p: c.b, v: 0.9 }, { s: b * 16 + 7, len: 3, p: c.b, v: 0.85 }, { s: b * 16 + 10, len: 4, p: c.b, v: 0.85 }); if (b % 4 === 3) bass.push({ s: b * 16 + 14, len: 2, p: c.b + 12, v: 0.8 }); }
    if (full) [0, 3, 6, 8, 10].forEach((s, i) => lead.push({ s: b * 16 + s, len: i === 4 ? 4 : 2, p: motifs[b % 4][i], v: 0.8 }));
    DSP.chordNotes({ root: c.r, quality: c.r === 9 ? 'm' : '' }).forEach(p => chords.push({ s: b * 16, len: 16, p, v: 0.55 }));
  }
  const channels = {}; const pre = { kick: 'k-trap', snare: 's-clap', hat: 'h-808', bass: 'b-808d', lead: 'l-pluck', chords: 'c-keys' };
  Engine.ROLES.forEach(r => channels[r] = { vol: { kick: 0, snare: -2, hat: -6, bass: -2, lead: -6, chords: -9 }[r], pan: r === 'hat' ? 0.2 : 0, mute: false, solo: false, preset: pre[r], drive: 0, verb: r === 'snare' || r === 'lead' ? 0.3 : 0, cutoff: 16000 });
  return { name: 'Demo', bpm: 94, offset: 0.25, bars, swing: 0.1, key: { tonic: 9, mode: 'minor' }, drums: d, notes: { bass, lead, chords }, sections: [{ bar: 0, label: 'Intro' }, { bar: 4, label: 'Hook' }], channels, master: { eq: { low: 0, lowMid: 0, highMid: 0, high: 0 }, gain: 0, compress: true }, nudgeMs: 0 };
}
async function loadDemo() {
  setStatus('Preparing the example song', 0.05);
  S.demoTruth = demoTruth();
  // A short piano piece (A minor, Am-F-C-G) with bass, drums and strings entering after the intro,
  // so every tool has something real to work on before you add your own music.
  const prog = [[9, 'm'], [5, ''], [0, ''], [7, '']], bars = 12, M = 4;
  const motifs = [[[76, 0, 1], [74, 1, 0.5], [72, 1.5, 0.5], [74, 2, 1], [69, 3, 1]], [[77, 0, 1], [76, 1, 0.5], [72, 1.5, 0.5], [69, 2, 2]], [[76, 0, 1], [72, 1, 1], [67, 2, 0.5], [72, 2.5, 0.5], [74, 3, 1]], [[74, 0, 1.5], [71, 1.5, 0.5], [67, 2, 1], [71, 3, 1]]];
  const mel = [], lh = [], bass = [], pad = [], drums = [];
  for (let b = 0; b < bars; b++) {
    const [r, q] = prog[b % 4], root = { 9: 45, 5: 41, 0: 48, 7: 43 }[r], third = root + (q === 'm' ? 3 : 4), fifth = root + 7;
    [root, fifth, third + 12, fifth].forEach((p, i) => [0, 2].forEach(h => lh.push({ b: b * M + h + i * 0.5, l: i ? 0.5 : 1, p, v: i ? 0.5 : 0.62 })));
    if (b >= 2) motifs[b % 4].forEach(([p, o, l]) => mel.push({ b: b * M + o, l, p: b >= 8 && o === 0 ? p : p, v: o === 0 ? 0.85 : 0.72 }));
    if (b >= 4) { bass.push({ b: b * M, l: 1.5, p: root - 12, v: 0.85 }, { b: b * M + 2, l: 1, p: root - 12, v: 0.75 }, { b: b * M + 3, l: 1, p: fifth - 12, v: 0.7 }); [0, 1.75, 2.5].forEach(o => drums.push({ b: b * M + o, l: 0.25, p: 36, v: 0.9 })); [1, 3].forEach(o => drums.push({ b: b * M + o, l: 0.25, p: 38, v: 0.85 })); for (let k = 0; k < 8; k++) drums.push({ b: b * M + k / 2, l: 0.25, p: 42, v: k % 2 ? 0.45 : 0.65 }); }
    if (b >= 8) pad.push(...[third + 12, fifth + 12].map(p => ({ b: b * M, l: M, p, v: 0.5 })));
  }
  const seq = { bpm: 94, parts: [{ id: 'm', inst: 'piano', notes: mel, vol: 0 }, { id: 'l', inst: 'piano', notes: lh, vol: -5 }, { id: 'b', inst: 'ebass', notes: bass, vol: -3 }, { id: 'd', inst: 'kit-pop', notes: drums, vol: -8, verb: 0.08 }, { id: 'p', inst: 'strings', notes: pad, vol: -11, verb: 0.4 }] };
  const buf = await Inst.render(seq, { tail: 2.5, progress: p => setStatus('Preparing the example song', p * 0.5) });
  if (S.refs.some(r => r.source !== 'demo')) return; // you added a song while the example was being made
  await addReference({ name: 'Example song (generated)', buffer: buf, info: { format: 'Generated in browser', size: null, bitDepth: '32-bit float' }, source: 'demo' });
}

// ---------- import ----------
function wavBitDepth(bytes) { const v = new DataView(bytes); if (v.byteLength < 36 || v.getUint32(0, false) !== 0x52494646) return null; for (let o = 12; o + 8 < v.byteLength;) { const id = v.getUint32(o, false), len = v.getUint32(o + 4, true); if (id === 0x666d7420) return v.getUint16(o + 22, true); o += 8 + len + (len & 1); } return null; }
const FORMATS = { mp3: 'MP3', wav: 'WAV', flac: 'FLAC', ogg: 'Ogg Vorbis', oga: 'Ogg', m4a: 'AAC / M4A', aac: 'AAC', opus: 'Opus', webm: 'WebM', aif: 'AIFF', aiff: 'AIFF', caf: 'CAF', mp4: 'MP4 (audio track)', mov: 'QuickTime (audio track)', m4v: 'M4V (audio track)', '3gp': '3GP', amr: 'AMR' };
async function hashBytes(bytes) { try { const h = await crypto.subtle.digest('SHA-256', bytes); return [...new Uint8Array(h)].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join(''); } catch (e) { const u = new Uint8Array(bytes); let h = 2166136261; for (let i = 0; i < u.length; i += 97) { h ^= u[i]; h = Math.imul(h, 16777619); } return (h >>> 0).toString(16) + '_' + u.length; } }
async function importMidi(f) {
  const bytes = await f.arrayBuffer(), seq = IO.midiRead(bytes, f.name.replace(/\.[^.]+$/, ''));
  if (!seq.parts.length) return toast('That MIDI file has no notes.');
  // no key signature in the file: pick the major scale that covers the most note time
  seq.key = seq.key || (() => { const w = new Array(12).fill(0); seq.parts.forEach(p => !Inst.isDrum(p.inst) && p.notes.forEach(n => w[n.p % 12] += n.l)); let best = -1, bi = 0; for (let t = 0; t < 12; t++) { const sc = [0, 2, 4, 5, 7, 9, 11].reduce((a, i) => a + w[(t + i) % 12], 0) + w[t] * 0.5; if (sc > best) { best = sc; bi = t; } } return { tonic: bi, mode: 'major' }; })();
  seq.parts.forEach((p, i) => { p.id = 'm' + i; p.role = Inst.isDrum(p.inst) ? 'drums' : 'all'; p.color = Inst.info(p.inst).color; p.vol = 0; p.pan = 0; p.verb = 0.2; p.mute = false; p.solo = false; p.notes.forEach(n => n.c = 1); });
  seq.offset = 0; seq.lengthBeats = Math.ceil(Math.max(...seq.parts.flatMap(p => p.notes.map(n => n.b + n.l)))); seq.source = 'midi';
  const nonDrum = seq.parts.filter(p => !Inst.isDrum(p.inst)).flatMap(p => p.notes);
  seq.chords = DSP2.chordTimeline(nonDrum, seq.lengthBeats, (seq.meter || 4) >= 4 ? 2 : seq.meter, seq.key); seq.markers = [];
  setStatus(`Rendering ${f.name}`, 0.2);
  const buffer = await Inst.render(seq, { tail: 1.5 });
  await addReference({ name: f.name, buffer, info: { format: 'MIDI (rendered with built-in instruments)', size: f.size, bitDepth: 'n/a' }, source: 'midi', midiSeq: seq, hash: await hashBytes(bytes) });
}
async function importFiles(files, source = 'file') {
  for (const f of files) {
    if (/\.midi?$/i.test(f.name) || /midi/.test(f.type)) { try { await importMidi(f); } catch (e) { console.error(e); toast(`Could not read ${esc(f.name)}: ${esc(e.message)}`, 6000); } continue; }
    if (/\.json$/i.test(f.name)) { try { await Library.importProject(f); } catch (e) { toast(`Could not open ${esc(f.name)}: ${esc(e.message)}`, 6000); } continue; }
    // Phones often hand over files with an empty or generic type, so anything not clearly a document or image goes to the decoder.
    if (/^(image|text)\//.test(f.type) || /\.(pdf|docx?|txt|jpe?g|png|gif|zip)$/i.test(f.name)) { toast(`${esc(f.name)} is not an audio or video file`); continue; }
    setStatus(`Decoding ${f.name}`, 0.02);
    try {
      const bytes = await f.arrayBuffer(), ext = (f.name.split('.').pop() || '').toLowerCase();
      const bitDepth = wavBitDepth(bytes);
      const buffer = await AC().decodeAudioData(bytes.slice(0));
      if (buffer.duration < 2) { toast('That recording is shorter than 2 seconds. Import at least a few bars.'); continue; }
      Pick.note(`Decoded ${f.name}: ${buffer.duration.toFixed(1)} s`);
      const hash = await hashBytes(bytes);
      Library.storeSong({ hash, name: f.name, type: f.type, size: f.size, bytes, duration: buffer.duration });
      await addReference({ name: f.name, buffer, hash, info: { format: FORMATS[ext] || f.type || ext.toUpperCase(), size: f.size, bitDepth: bitDepth ? bitDepth + '-bit PCM' : (ext === 'wav' ? 'unknown' : 'compressed / decoded to 32-bit float') }, source });
    } catch (e) { Pick.note(`Could not decode ${f.name}: ${e && e.message || e}`); setStatus('Decode failed', 0); { const ext2 = (f.name.split('.').pop() || '').toLowerCase(), safariFmt = Device.safari && /^(ogg|oga|opus|webm|weba|mka)$/.test(ext2);
        toast(safariFmt ? `Safari can't open .${esc(ext2)} audio. Convert ${esc(f.name)} to MP3, M4A or WAV, or open SampleAll in Chrome or Edge, which can.` : `Could not read the sound in ${esc(f.name)}. It may be protected (bought from a store with copy protection) or in a format this browser can't decode; try MP3, M4A or WAV.`, 8000); } }
  }
}
async function addReference(r) {
  r.id = 'ref' + Date.now() + Math.random().toString(36).slice(2, 6);
  S.refs.push(r); UI.refresh();
  if (S.busy) return;
  S.busy = true;
  try {
    let next;
    for (;;) {
      next = S.refs.find(x => !x.analysis && !x.failed);
      if (!next) {
        // every song is analyzed: find notes, the active song first, and the example only when it is in use
        const t = (S.song && !S.song.tr && !S.song.trFailed) ? S.song : S.refs.find(x => x.analysis && !x.tr && !x.trFailed && x.source !== 'demo' && x.source !== 'clip'); /* (a clip brought into the Mashup needs no notes) */
        if (!t) break; await transcribeRef(t); if (!t.tr) t.trFailed = true; continue;
      }
      const t0 = performance.now();
      // corrections the user made to this song before (tempo, key, chords) come back with it
      if (next.hash && !next.fix) { try { const it = await Store.getItem('fix:' + next.hash); if (it && it.data) next.fix = it.data; } catch (e) { } }
      try { next.analysis = await Work.analyze(next.id, next.buffer, (m, p) => { setStatus(`${next.name}: ${m}`, p); const el = document.getElementById('pendPct'); if (el) el.textContent = Math.round(p * 100) + '%'; }, next.fix && (next.fix.bpm || next.fix.bar1 != null) ? { bpm: next.fix.bpm, bar1: next.fix.bar1, bar1At: next.fix.bar1At } : null); }
      catch (e) { next.failed = true; console.error(e); toast(`Analysis of ${esc(next.name)} failed: ${esc(e.message)}`, 6000); continue; }
      next.analysisMs = Math.round(performance.now() - t0);
      if (!S.ref || (next.source !== 'demo' && next.source !== 'clip' && (S.ref.source === 'demo' || next === S.refs[S.refs.length - 1]))) activate(next); else UI.refresh(); /* a clip opened for the Mashup never becomes the open song */
    }
  } finally { S.busy = false; UI.refresh(); } // lets the waiting background jobs (the instrument split) start
}
// "More notes" detail: more sensitive, shorter drum filter (catches fast runs), octave doublings kept even when quiet,
// a copy played k times slower: pitch drops by 12*log2(k) semitones (used to bring a detuned recording onto A440)
function slowBy(x, k) { const n = Math.floor(x.length * k), y = new Float32Array(n); for (let i = 0; i < n; i++) { const s = i / k, a = Math.floor(s), f = s - a; y[i] = (x[a] || 0) * (1 - f) + (x[a + 1] || 0) * f; } return y; }
// shorter notes accepted from the trained model and less-sure notes kept from the second transcriber.
// "Stems" detail: notes taken from the trained separator's stems with the drums left out (drum hits otherwise cause
// false notes; on generated test songs this raised the share of real notes from 77% to 83%).
const TR_DETAIL = { standard: {}, more: { detail: 'more', ghost: 6, sens: 0.12, ring: 7, mlMinLen: 5, fuseConf: 0.5 }, stems: { detail: 'stems', noDrums: true, noVocals: true } };
// cache key carries the transcriber generation (tr8 = tr7 plus overtone / ghost-note cleanup) so songs transcribed by older versions are redone
const trKey = (r, detail = 'standard') => 'tr9:' + r.hash + (detail === 'standard' ? '' : ':' + detail);
// ---------- the lead line ----------
// Once a song is split, its lead part (the vocal model puts singing AND lead instruments such as flute, sax or a
// violin solo there) is followed by the single-line tracker: vibrato, slides and ornaments come out as clean notes.
// The sound model names the instrument. Those notes become the Melody; the old guesses they duplicate are dropped.
const LEAD_INST = { voice: 'flute', flute: 'flute', sax: 'clarinet', clarinet: 'clarinet', trumpet: 'horn', trombone: 'horn', horn: 'horn', violin: 'violin', cello: 'cello', harmonica: 'synthlead', accordion: 'organ', whistle: 'flute', guitar: 'eguitar', piano: 'piano', organ: 'organ', synth: 'synthlead', bagpipes: 'synthlead', choir: 'choir' };
async function addLead(r, progress = () => {}, force) {
  const v = r.stemBufs && r.stemBufs.vocals; if (!v || !r.tr || r.tr.fromMidi) return;
  progress('Following the lead melody', 0.1);
  const x = await DSP.resample(v, 22050), o = { tune: r.tr.tuning || 0 };
  if (r.fix && r.fix.lead && r.fix.lead.range) Object.assign(o, r.fix.lead.range);
  const res = await Work.lead(x, 22050, o);
  if (!res.notes.length || !force && (res.notes.length < 8 || res.clear < 0.12)) { r.tr.lead = null; return; }
  let inst = null; progress('Naming the lead instrument', 0.7);
  try { inst = await AIW.leadInst(await DSP.resample(v, 16000), res.notes.map(n => [n.t, n.t + n.d])); } catch (e) { console.warn('lead instrument', e); }
  const pick = r.fix && r.fix.lead && r.fix.lead.inst; // the user's answer to "what plays the melody?" wins
  const kind = pick || (inst && inst.best) || 'voice', mx = Math.max(...res.notes.map(n => n.v), 1e-6);
  r.tr.lead = { kind, name: LEAD_NAME[kind] || 'Lead', inst: LEAD_INST[kind] || 'flute', scores: inst && inst.scores, picked: !!pick, clear: +res.clear.toFixed(2), voiced: +res.voiced.toFixed(2),
    notes: res.notes.map(n => ({ t: +n.t.toFixed(3), d: +n.d.toFixed(3), p: n.p, v: +(0.55 + 0.45 * n.v / mx).toFixed(2), conf: +n.conf.toFixed(2), orn: n.orn || undefined, with: n.with, vib: n.vib || undefined, lead: true })) };
  mergeLead(r.tr); r.seq = null;
  // the lead goes to the top of the instrument list, named by the sound model on its own part
  const L = r.tr.instruments && r.tr.instruments.list; if (L && inst && inst.scores) { const sc = inst.scores[kind] || 0; r.tr.instruments.list = [{ id: 'lead', name: r.tr.lead.name + ' (lead)', like: +Math.min(0.97, 0.5 + sc * 0.6).toFixed(2), frac: +res.voiced.toFixed(2), why: `heard on its own in the separated lead part${pick ? ' (you chose it)' : ''}` }].concat(L.filter(i => i.id !== 'lead')); }
  // instruments of the accompaniment, heard without the lead covering them, over time
  const oth = r.stemBufs.other; if (oth) { progress('Listening to the other instruments', 0.85); try { r.tr.otherInst = await AIW.inst(await DSP.resample(oth, 16000)); } catch (e) { console.warn('accompaniment instruments', e); } }
  progress('Lead melody ready', 1);
}
// "What plays the melody?": the user's answer (instrument and/or register) is kept with the song's corrections and
// the lead is followed again with it; the transcript cache is updated so the answer sticks next time too
const LEAD_RANGE = { low: { mmin: 38, mmax: 67 }, mid: { mmin: 52, mmax: 81 }, high: { mmin: 64, mmax: 98 } };
async function pickLead(r, inst, range) {
  if (!r || !r.tr || r.trBusy || !(r.stemBufs && r.stemBufs.vocals)) return;
  r.fix = { ...(r.fix || {}), lead: { inst: inst || null, rangeName: range || null, range: LEAD_RANGE[range] || null } }; saveFix(r);
  r.trBusy = true; UI.refresh();
  const prev = r.tr.lead;
  try { await addLead(r, (m, p) => setStatus(`${r.name}: ${m}`, p), true); if (r.hash && r.tr.detail) Store.cachePut(trKey(r, r.tr.detail), r.tr); toast(r.tr.lead ? `Melody: ${r.tr.lead.name}, ${r.tr.lead.notes.length} notes${prev ? ` (was ${prev.notes.length})` : ''}` : 'No clear single melody line was found in the lead part', 6000); }
  catch (e) { console.error(e); toast('Could not follow the melody again: ' + esc(e.message || e), 6000); }
  finally { r.trBusy = false; r.seq = null; markDirty(true); UI.refresh(); }
}
const LEAD_NAME = { voice: 'Vocals', flute: 'Flute', sax: 'Saxophone', clarinet: 'Clarinet', trumpet: 'Trumpet', trombone: 'Trombone', horn: 'French horn', violin: 'Violin', cello: 'Cello', harmonica: 'Harmonica', accordion: 'Accordion', whistle: 'Whistle', guitar: 'Guitar', piano: 'Piano', organ: 'Organ', synth: 'Synth lead', bagpipes: 'Bagpipes', choir: 'Choir' };
// the lead's notes become the melody; other notes that only echo it (same pitch, a semitone off from a detuned
// split, or an octave/twelfth overtone) are dropped; real counter-lines stay as harmony
function mergeLead(tr) {
  const L = tr.lead.notes, ov = (a, b) => Math.max(0, Math.min(a.t + a.d, b.t + b.d) - Math.max(a.t, b.t));
  const dup = n => L.some(l => ov(n, l) >= 0.5 * n.d && [0, 1, 12, 19, 24].includes(Math.abs(n.p - l.p)));
  const near = n => L.some(l => l.t < n.t + n.d + 1 && l.t + l.d > n.t - 1);
  const P = tr.parts || { melody: [], harmony: [], bass: [] }, mel = (P.melody || []).filter(n => !n.lead && !dup(n));
  tr.parts = { melody: L.concat(mel.filter(n => !near(n))).sort((a, b) => a.t - b.t), harmony: (P.harmony || []).filter(n => !dup(n)).concat(mel.filter(near)).sort((a, b) => a.t - b.t), bass: P.bass || [] };
  tr.notes = tr.parts.melody.concat(tr.parts.harmony, tr.parts.bass).sort((a, b) => a.t - b.t);
}
async function transcribeRef(r, detail = 'standard', force = false) {
  if ((r.tr && !force) || !r.analysis) return;
  if (r.midiSeq) { r.tr = { fromMidi: true, version: 2, instruments: { list: [] }, meter: { beats: r.midiSeq.meter || 4, conf: 1 } }; r.seq = r.midiSeq; r.seq._ver = 2; UI.refresh(); return; }
  try {
    const cached = r.hash && await Store.cacheGet(trKey(r, detail));
    r.trCached = !!(cached && cached.version === 2);
    if (r.trCached) r.tr = cached;
    else {
      const t0 = performance.now();
      r.tr = await Work.transcribe(r, (m, p) => { setStatus(`${r.name}: ${m}`, p); const el = document.getElementById('pendPct'); if (el) el.textContent = Math.round(p * 100) + '%'; }, TR_DETAIL[detail]);
      r.trMs = Math.round(performance.now() - t0);
      if (detail === 'stems') await addLead(r, (m, p) => setStatus(`${r.name}: ${m}`, p));
      if (r.hash) Store.cachePut(trKey(r, detail), r.tr);
      if (r.source !== 'demo' && typeof Game !== 'undefined') { Game.count('songs'); Game.addXP(20, 'New song'); }
    }
    r.seq = null; setStatus(`${r.name}: ${r.tr.notes.length} notes transcribed`, 1);
    if (detail === 'standard' && r.stemBufs && /mdx/.test(r.stemModel || '')) setTimeout(() => retranscribe(r, 'stems'), 0); // split before the notes were ready
    if (S.ref === r && S.project && !S.undo.length && upgradeFromTranscription(r)) { syncHeader(); markDirty(true); }
  } catch (e) { console.error(e); r.trFailed = true; toast('Note transcription failed: ' + esc(e.message || e), 6000); }
  UI.refresh();
}
// Re-transcribe the song at another detail level; Undo brings back the previous notes and any edits made to them.
async function retranscribe(r, detail) {
  if (!r || !r.analysis || r.midiSeq || r.trBusy) return;
  const prev = { tr: r.tr, seq: r.seq }, count = tr => tr ? tr.notes.length : 0;
  r.trBusy = true; UI.refresh();
  try { await transcribeRef(r, detail, true); } finally { r.trBusy = false; }
  if (!r.tr || r.tr === prev.tr) { r.tr = prev.tr; r.seq = prev.seq; UI.refresh(); return; }
  r.seq = null; UI.refresh();
  if (detail === 'stems' && r.trCached) return; // the song was opened again: its notes from the parts were read before, no news
  toast(`${count(r.tr)} notes now (was ${count(prev.tr)})${detail === 'more' ? '. Extra notes are shown faint when unsure.' : ''}`, 7000, () => { r.tr = prev.tr; r.seq = prev.seq; UI.refresh(); toast('Previous notes restored'); });
}
function detailRow(r) {
  if (!r || r.midiSeq || !r.tr) return '';
  if (r.tr.detail === 'stems') return `<div class="row between" style="background:var(--panel2);border-radius:10px;padding:10px 12px"><span class="small"><b>Notes from the separated stems</b> <span class="muted">Transcribed with the drums removed by the trained separator, which avoids false notes from drum hits.</span></span>
    <button data-detail="standard" ${r.trBusy ? 'disabled' : ''}>${r.trBusy ? 'Transcribing…' : 'Use the full mix'}</button></div>`;
  const more = r.tr.detail === 'more';
  return `<div class="row between" style="background:var(--panel2);border-radius:10px;padding:10px 12px"><span class="small"><b>Missing notes?</b> <span class="muted">${more ? 'Showing the extra-sensitive transcription: it finds quiet, fast and doubled notes but adds some wrong ones.' : 'Run a more sensitive pass for quiet inner notes, fast runs and octave doublings.'}</span></span>
    <button class="${more ? '' : 'primary'}" data-detail="${more ? 'standard' : 'more'}" ${r.trBusy ? 'disabled' : ''}>${r.trBusy ? 'Transcribing…' : more ? 'Back to standard' : 'Find more notes'}</button></div>`;
}
function wireDetail(m, r) { m.querySelectorAll('[data-detail]').forEach(b => b.onclick = () => retranscribe(r, b.dataset.detail)); }
function activate(r) {
  // a new song resets what the lesson, explorer and remix tools are working from
  if (S.song !== r) { if (S.tch) { S.tch.src = null; S.tch.range = null; S.tch.lesson = null; } if (S.exp) S.exp.source = 'song'; S.lessonFrom = null; }
  if (r.hash && r.source !== 'demo' && r.source !== 'midi') lsSet('lastSong', r.hash);
  S.ref = r; S.song = r; S.analysis = r.analysis; S.project = newProject(r.analysis, r.name.replace(/\.[^.]+$/, ''));
  S.undo = []; S.redo = []; S.matches = {}; S.cmp = null; S.history = []; S.selBar = r.analysis.sections[1]?.bar ?? 0;
  S.loop = { on: false, from: S.selBar, to: Math.min(S.project.bars, S.selBar + 4) };
  stop(); P.pos = r.analysis.grid.offset;
  setStatus(`Analyzed ${r.name} in ${(r.analysisMs / 1000).toFixed(1)} s`, 1);
  syncHeader(); markDirty(true); UI.refresh();
}

// ---------- AI worker: the trained models (notes, instruments, stem separation) off the UI thread ----------
const AIW = (() => {
  let w = null, broken = false, seq = 0, info = null; const pend = new Map();
  function get() {
    if (w || broken) return w;
    try {
      w = new Worker('ai-worker.js');
      w.onmessage = e => { const m = e.data, p = pend.get(m.id); if (!p) return; if (m.progress) return p.progress && p.progress(...m.progress); pend.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); };
      w.onerror = e => { console.error('AI worker', e.message || e); broken = true; pend.forEach(p => p.reject(new Error('the AI worker stopped'))); pend.clear(); try { w.terminate(); } catch (x) { } w = null; };
    } catch (e) { broken = true; w = null; }
    return w;
  }
  function call(msg, transfer = [], progress) { const wk = get(); if (!wk) return Promise.reject(new Error('no AI worker')); return new Promise((resolve, reject) => { const id = ++seq; pend.set(id, { resolve, reject, progress }); wk.postMessage({ ...msg, id }, transfer); }); }
  return {
    call, get ok() { return !broken; },
    async info() { if (!info) info = await call({ op: 'info' }).catch(() => ({ gpu: false, isolated: false, threads: 1 })); return info; },
    // notes + instruments; falls back to the page when the worker cannot (no worker, or no GPU inside it)
    async ml(x22, x16, progress, o) {
      try { const x16c = x16.slice(); const r = await call({ op: 'ml', x22: x22.slice(), x16: x16c, o }, [x16c.buffer], (m, p) => progress(m, p)); if (r && r.notes) return r; if (typeof ML !== 'undefined') return ML.analyse(x22, null, progress, o); return r; }
      catch (e) { return typeof ML !== 'undefined' ? ML.analyse(x22, null, progress, o) : { errors: [e.message] }; }
    },
    mdx: (L, R, progress) => call({ op: 'mdx', base: new URL('models/mdx/', location.href).href, L, R }, [L.buffer, R.buffer], progress),
    demucs: (L, R, progress) => call({ op: 'demucs', L, R }, [L.buffer, R.buffer], progress),
    leadInst: (x16, spans) => call({ op: 'leadInst', x16, spans }, [x16.buffer]),
    inst: (x16, progress) => call({ op: 'inst', x16 }, [x16.buffer], progress),
    listen(chs, sr, pref, progress, isStopped) {
      const wk = get(); if (!wk) return Promise.reject(new Error('no AI worker'));
      const poll = setInterval(() => { if (isStopped && isStopped()) wk.postMessage({ op: 'stopListen' }); }, 300);
      return call({ op: 'listen', chs, sr, pref: pref || null }, chs.map(x => x.buffer), progress).finally(() => clearInterval(poll));
    }
  };
})();

// ---------- reconstruction render + comparison ----------
let renderToken = 0, dirtyTimer = null;
function markDirty(now) { clearTimeout(dirtyTimer); dirtyTimer = setTimeout(renderRecon, now ? 0 : 450); }
async function renderRecon() {
  if (!S.project) return;
  // the reconstruction is only for Beat Rebuild: built when that page is open, not in the background everywhere
  if (S.section !== 'rebuild') { S.reconStale = true; return; }
  S.reconStale = false;
  const token = ++renderToken;
  setStatus('Rendering reconstruction', 0.3);
  const buf = await Engine.render(S.project);
  if (token !== renderToken) return;
  const wasPlaying = P.playing, pos = curPos();
  S.recon = buf; rmsCache.delete(buf);
  if (wasPlaying) start(pos);
  setStatus('Scoring against reference', 0.7);
  const cmp = await Work.compare(S.ref.id, S.analysis, buf, S.analysis.grid);
  if (token !== renderToken) return;
  S.cmp = cmp;
  setStatus(`Reconstruction ready · overall resemblance ${S.cmp.scores.overall}`, 1);
  UI.onRecon();
}

// ---------- playback ----------
const P = { playing: false, srcs: [], t0: 0, startPos: 0, pos: 0 };
const rmsCache = new WeakMap();
function rmsOf(buf) {
  if (rmsCache.has(buf)) return rmsCache.get(buf);
  let s = 0, n = 0; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i += 16) { s += d[i] * d[i]; n++; } }
  const r = Math.sqrt(s / (n || 1)) || 1e-6; rmsCache.set(buf, r); return r;
}
function loopSecs() { const p = S.project; return [p.offset + S.loop.from * barDur(), p.offset + S.loop.to * barDur()]; }
function gainFor(key, buf) {
  const sel = S.ab === key ? 1 : 0; if (!S.volMatch || !S.ref || !S.recon) return sel;
  const target = Math.min(rmsOf(S.ref.buffer), rmsOf(S.recon));
  return sel * target / rmsOf(buf);
}
function stopSources() { P.srcs.forEach(({ src }) => { try { src.stop(); } catch (e) { } }); P.srcs = []; }
async function start(pos) {
  if (!S.ref) return;
  const ctx = AC(); await ctx.resume(); stopSources();
  let loop = S.loop.on ? loopSecs() : null;
  if (loop && (pos < loop[0] || pos >= loop[1])) pos = loop[0];
  if (!loop && pos >= S.ref.buffer.duration - 0.05) pos = 0;
  const when = ctx.currentTime + 0.04;
  for (const [key, buf] of [['ref', S.ref.buffer], ['rec', S.recon]]) {
    if (!buf) continue;
    const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = buf; g.gain.value = gainFor(key, buf);
    src.connect(g).connect(ctx.destination);
    if (loop) { src.loop = true; src.loopStart = loop[0]; src.loopEnd = loop[1]; }
    src.start(when, Math.min(pos, buf.duration - 0.01));
    if (key === 'ref' && !loop) src.onended = () => { if (P.srcs.some(s => s.src === src)) stop(); };
    P.srcs.push({ key, src, g, buf });
  }
  P.t0 = when; P.startPos = pos; P.playing = true; setPlayIcon(true);
  requestAnimationFrame(frame);
}
function stop() { if (P.playing) P.pos = curPos(); stopSources(); P.playing = false; setPlayIcon(false); }
function curPos() {
  if (!P.playing || !actx) return P.pos;
  let t = P.startPos + Math.max(0, actx.currentTime - P.t0);
  if (S.loop.on && S.project) { const [a, b] = loopSecs(); if (t >= b) t = a + ((t - a) % (b - a)); }
  return t;
}
function seek(t) { P.pos = Math.max(0, t); if (P.playing) start(P.pos); else drawClock(); }
function setAB(k) {
  S.ab = k; const t = actx ? actx.currentTime : 0;
  P.srcs.forEach(s => s.g.gain.setTargetAtTime(gainFor(s.key, s.buf), t, 0.008));
  $('#abRef').className = k === 'ref' ? 'sel-ref' : ''; $('#abRec').className = k === 'rec' ? 'sel-rec' : '';
}
function drawClock() {
  const t = curPos(); if (!S.project) return;
  const rel = t - S.project.offset, sd = stepDur();
  const step = Math.floor(rel / sd), txt = rel < 0 ? '0.0.0' : `${Math.floor(step / 16) + 1}.${Math.floor(step % 16 / 4) + 1}.${step % 4 + 1}`;
  if (S.section === 'rebuild' && txt !== drawClock.last) { clockEl.textContent = txt; drawClock.last = txt; } // touch the DOM only when the text changes
  S.onFrame && S.onFrame(t);
}
const clockEl = $('#clock');
function frame() { drawClock(); if (P.playing) requestAnimationFrame(frame); }

// ---------- header controls ----------
const KEYS = []; DSP.NOTE.forEach((n, i) => { KEYS.push({ v: i + ':minor', t: n + ' minor' }); KEYS.push({ v: i + ':major', t: n + ' major' }); });
$('#keySel').innerHTML = KEYS.map(k => `<option value="${k.v}">${k.t}</option>`).join('');
function syncHeader() {
  const p = S.project; if (!p || S.section !== 'rebuild') return;
  $('#bpm').value = p.bpm; $('#keySel').value = p.key.tonic + ':' + p.key.mode; $('#swing').value = p.swing;
  $('#loopFrom').value = S.loop.from + 1; $('#loopTo').value = S.loop.to + 1; $('#loopBtn').classList.toggle('on', S.loop.on);
  $('#undo').disabled = !S.undo.length; $('#redo').disabled = !S.redo.length;
}
function transposeKey(tonic, mode) {
  const p = S.project, d0 = ((tonic - p.key.tonic) % 12 + 12) % 12, d = d0 > 6 ? d0 - 12 : d0;
  if (d) ['bass', 'lead', 'chords'].forEach(r => p.notes[r].forEach(n => n.p += d));
  p.key = { tonic, mode };
}
// the PC app's server sends the headers that let the AI models use every CPU core; an older server still running
// after an update does not, so say once what finishes the update
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port === '47830' && !self.crossOriginIsolated && !sessionStorage.getItem('sa:isoTip')) {
  try { sessionStorage.setItem('sa:isoTip', '1'); } catch (e) { }
  setTimeout(() => toast('SampleAll was updated. Restart your computer once (or leave SampleAll closed for 3 hours) so the faster version can start.', 12000), 2500);
}
$('#play').onclick = () => { if (S.section === 'rebuild') return P.playing ? stop() : start(P.pos); const sec = Sections[S.section]; if (sec && sec.toggle) sec.toggle(); else if (Player.playing) Player.stop(); };
$('#abRef').onclick = () => setAB('ref'); $('#abRec').onclick = () => setAB('rec');
$('#loopBtn').onclick = () => { S.loop.on = !S.loop.on; syncHeader(); if (P.playing) start(curPos()); };
const setLoopFromInputs = () => { if (!S.project) return; const a = DSP.clamp(+$('#loopFrom').value - 1, 0, S.project.bars - 1), b = DSP.clamp(+$('#loopTo').value - 1, a + 1, S.project.bars); S.loop.from = a; S.loop.to = b; syncHeader(); if (P.playing) start(curPos()); UI.refresh(); };
$('#loopFrom').onchange = setLoopFromInputs; $('#loopTo').onchange = setLoopFromInputs;
$('#bpm').onchange = e => { const v = +e.target.value; if (!(v >= 40 && v <= 240)) return syncHeader(); commit(); S.project.bpm = v; afterChange(); };
$('#keySel').onchange = e => { const [t, m] = e.target.value.split(':'); commit(); transposeKey(+t, m); afterChange(); toast(`Key set to ${DSP.NOTE[+t]} ${m}. Pitched parts moved to match.`, 3500, undo); };
$('#swing').onchange = e => { commit(); S.project.swing = +e.target.value; afterChange(); };
$('#undo').onclick = () => { const sec = Sections[S.section]; if (S.section !== 'rebuild' && sec && sec.undo) sec.undo(); else undo(); };
$('#redo').onclick = () => { const sec = Sections[S.section]; if (S.section !== 'rebuild' && sec && sec.redo) sec.redo(); else redo(); };
// File-picker diagnostics: some in-app views block the system picker silently, so tell the viewer what happened.
const Pick = { log: [], note(m) { this.log.push(new Date().toLocaleTimeString() + ' ' + m); if (this.log.length > 12) this.log.shift(); const el = document.getElementById('pickLog'); if (el) el.textContent = this.log.join('\n'); } };
function watchPicker(input) {
  let opened = false, timer;
  const sawLeave = () => { opened = true; };
  input.addEventListener('click', () => {
    opened = false; Pick.note('Tapped "' + (input.labels[0]?.textContent || input.id) + '"');
    window.addEventListener('blur', sawLeave, { once: true }); document.addEventListener('visibilitychange', sawLeave, { once: true });
    clearTimeout(timer);
    timer = setTimeout(() => { if (!opened && !input.files.length) { Pick.note('The file picker did not open'); S.pickBlocked = true; S.tab = 'Import'; UI.refresh(); } }, 2500);
  });
  input.addEventListener('cancel', () => { clearTimeout(timer); Pick.note('Picker closed without a file'); });
  input.addEventListener('change', () => { clearTimeout(timer); S.pickBlocked = false; const n = input.files.length; Pick.note(n ? `Got ${n} file${n > 1 ? 's' : ''}: ${[...input.files].map(f => `${f.name} (${f.type || 'no type'}, ${(f.size / 1048576).toFixed(1)} MB)`).join(', ')}` : 'Picker returned no file'); if (n) toast(`Loading ${esc(input.files[0].name)}${n > 1 ? ` and ${n - 1} more` : ''}…`, 5000); }, true);
}
$('#addIn').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return; if (S.section === 'rebuild') S.tab = 'Import'; else if (S.section === 'instrumental') S.instAuto = S.refs.map(x => x.id); else go('studio'); importFiles(fs); };
watchPicker($('#addIn'));
$('#saveTop').onclick = () => { const sec = Sections[S.section]; if (S.section === 'rebuild') { S.tab = 'Export'; UI.refresh(); } else if (sec && sec.save) sec.save(); else go('library'); };
$('#moreBtn').onclick = () => { const open = $('#top').classList.toggle('open'); $('#moreBtn').setAttribute('aria-expanded', open); $('#moreBtn').classList.toggle('on', open); };
document.addEventListener('keydown', e => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? $('#redo').click() : $('#undo').click(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); $('#redo').click(); }
  else if (e.code === 'Space') { e.preventDefault(); $('#play').click(); }
  else if (S.section !== 'rebuild') { const sec = Sections[S.section]; sec && sec.key && sec.key(e); }
  else if (e.key === 'a' || e.key === 'b') setAB(e.key === 'a' ? 'ref' : 'rec');
  else if (e.key === 'l') $('#loopBtn').click();
  else if (e.key === 'Tab' && e.shiftKey === false && e.altKey) { /* reserved */ }
});
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files.length && !e.defaultPrevented2) { if (S.section === 'rebuild') { S.tab = 'Import'; UI.refresh(); } else if (S.section === 'instrumental') S.instAuto = S.refs.map(x => x.id); else if (S.section !== 'sampler' && S.section !== 'studio') go('studio'); importFiles([...e.dataTransfer.files]); } });

window.addEventListener('load', () => {
  setPlayIcon(false);
  const h = (location.hash || '').slice(1); if (SECTION_ORDER.includes(h)) S.section = h;
  UI.init();
  // reopen the song you were last working on; the example song is only made when there is none
  (async () => {
    try { await Library.init(); } catch (e) { console.error(e); }
    const last = lsGet('lastSong', null);
    if (last && !S.refs.length) { try { setStatus('Reopening your last song', 0.05); if (await Library.openSong('song:' + last, true)) return; } catch (e) { console.error(e); } }
    if (!S.refs.some(r => r.source !== 'demo')) await loadDemo();
  })().catch(e => { console.error(e); setStatus('Demo failed: ' + e.message, 0); });
});
window.addEventListener('hashchange', () => { const h = (location.hash || '').slice(1); if (SECTION_ORDER.includes(h) && h !== S.section) go(h); });
