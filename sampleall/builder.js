// builder.js - Song Builder: put saved clips together on a timeline to make a new song. Every clip is matched to the
// song's tempo (time-stretched, pitch kept) and, if wanted, to its key (shifted by the smallest step), then mixed.
'use strict';
(() => {
  const TRACKS = 4, LANE_C = ['#9b8cff', '#4fd6e8', '#f6a35e', '#7ee081'];
  const st = () => S.bld || (S.bld = { proj: newProj(), sel: null, clips: null, bufs: {}, shaped: {}, feat: {}, mix: null, mixKey: '', busy: null, zoom: 22, playing: false, loop: false, pos: 0 });
  function newProj() { return { id: uid('bld'), name: 'My song', bpm: null, key: null, meter: 4, matchKey: true, master: 'clean', tracks: Array.from({ length: TRACKS }, (_, i) => ({ name: 'Track ' + (i + 1), vol: 1, mute: false, solo: false })), items: [] }; }
  const dB = v => v > 0 ? (20 * Math.log10(v)).toFixed(1) : '-inf';
  const keyName = k => k ? Theory.keyName(k) : '–';
  const pcOf = k => (k.mode === 'minor' ? (k.tonic + 3) % 12 : k.tonic); // compare keys through their relative major
  const semisTo = (from, to) => { if (!from || !to) return 0; let d = (pcOf(to) - pcOf(from) + 12) % 12; if (d > 6) d -= 12; return d; };
  const rerender = () => { if (S.section === 'builder') render(document.getElementById('main')); };

  async function loadClips() { const s = st(); s.clipsAt = S.clipsChanged || 0; s.clips = await Store.listItems('clip'); rerender(); }
  // ---------- everything else you can build with, turned into a clip when you add it ----------
  // (a clip is audio plus its tempo, key and length in beats; samples, remixes, parts of songs and your own files become one)
  async function loadSources() { const s = st(); s.srcAt = S.clipsChanged || 0; const [samples, remixes, songs] = await Promise.all([Store.listItems('sample'), Store.listItems('remix'), Store.listItems('song')]); const open = S.refs.filter(r => r.buffer && r.source !== 'clip' && !songs.some(x => x.hash && x.hash === r.hash)).map(r => ({ id: 'ref:' + r.id, name: r.name, hash: r.hash, ref: r.id })); s.src = { samples, remixes, songs: open.concat(songs) }; rerender(); } /* the songs open now, then the rest of your library */
  async function saveAsClip(buf, meta) {
    const id = uid('clip'), item = { id, type: 'clip', bpm: 120, meter: 4, key: null, tracks: ['song'], parts: [], chords: [], created: Date.now(), ...meta, duration: buf.duration };
    item.beats = +(meta.beats || buf.duration * item.bpm / 60).toFixed(3);
    await Store.putBlob(id, IO.wav(buf)); await Store.putItem(item); st().bufs[id] = buf; return item;
  }
  async function useClip(item, at, track) { await loadClips(); return addClip(item, track, at); }
  async function fromSample(id, at, track) {
    const it = (st().src.samples || []).find(x => x.id === id); if (!it) return; const blob = await Store.getBlob(id); if (!blob) { toast('The audio of this sample is missing on this device.'); return; }
    const buf = await AC().decodeAudioData(await blob.arrayBuffer());
    let meta = { name: it.name, label: 'sample' }; if (it.bpm && it.beats) meta = { ...meta, bpm: it.bpm, beats: it.beats, key: it.key || null }; else meta = { ...meta, ...(await guessTempo(buf, it.name)) };
    useClip(await saveAsClip(buf, meta), at, track);
  }
  async function fromRemix(id, at, track) {
    const it = (st().src.remixes || []).find(x => x.id === id); if (!it || !it.arrangement) return; const v = JSON.parse(JSON.stringify(it.arrangement));
    st().busy = 'Rendering ' + it.name; rerender(); setStatus('Rendering ' + it.name, 0.1);
    try { let buf = await Inst.render(v, { tail: 0.3, progress: p => setStatus('Rendering ' + it.name, p) }); if (typeof Remix !== 'undefined' && Remix.withOriginal) buf = Remix.level(await Remix.withOriginal(v, buf));
      const parts = v.parts.filter(p => !p.mute).map(p => ({ role: p.role, name: p.name, inst: p.inst, notes: p.notes }));
      useClip(await saveAsClip(buf, { name: it.name, label: 'remix', bpm: v.bpm, meter: v.meter, key: v.key, beats: v.lengthBeats, parts, chords: v.chords || [] }), at, track); setStatus('Remix added', 1);
    } finally { st().busy = null; rerender(); }
  }
  // a stretch of one of your songs (all of it, the instrumental or the vocals), cut right here
  async function songRef(id) {
    const it = (st().src.songs || []).find(x => x.id === id); if (!it) return null; let r = it.ref ? S.refs.find(x => x.id === it.ref) : S.refs.find(x => x.hash === it.hash && x.buffer);
    if (r && !r.analysis) for (let k = 0; k < 600 && !r.analysis; k++) await sleep(500);
    if (!r) { setStatus('Opening ' + it.name, 0.1); await Library.openSong(id, true); for (let k = 0; k < 600 && !(r = S.refs.find(x => x.hash === it.hash && x.buffer && x.analysis)); k++) await sleep(500); }
    return r && r.analysis ? r : null;
  }
  async function fromSong(dropAt, dropTrack) {
    const s = st(), f = s.pick || {}; if (!f.song) { toast('Pick a song first.'); return; }
    s.busy = 'Opening the song'; rerender(); try {
      const r = await songRef(f.song); if (!r) { toast('That song could not be opened here.'); return; }
      const q = Song.seq(r), M = q.meter, bars = Math.ceil(q.lengthBeats / M), a = Math.max(1, Math.min(bars, +f.a || 1)), b = Math.max(a, Math.min(bars, +f.b || bars));
      const src = f.part === 'inst' || f.part === 'acap' ? f.part : 'orig';
      // its instrumental or vocals: made now if they aren't yet (or loaded if they were made before)
      if (src !== 'orig' && !(src === 'inst' ? r.instBuf : r.acapBuf)) { s.busy = 'Separating the vocals (once per song)'; rerender(); await Sections.studio.ensureStems(r); if (!(src === 'inst' ? r.instBuf : r.acapBuf)) { toast('The vocals could not be separated for this song.', 7000); return; } }
      const t0 = Song.beatToSec(q, (a - 1) * M), t1 = Math.min(r.buffer.duration, Song.beatToSec(q, b * M));
      const name = `${q.name} · ${a === 1 && b === bars ? 'whole song' : `bars ${a}-${b}`}${src === 'inst' ? ' · instrumental' : src === 'acap' ? ' · vocals' : ''}`;
      const item = await Sections.studio.cut.keepClip(r, { t0, t1, src, name }); if (item) useClip(item, dropAt, dropTrack);
    } finally { s.busy = null; rerender(); }
  }
  // your own audio files: their tempo and key are worked out so they fit with the rest
  async function guessTempo(buf, name) {
    const p = st().proj; if (buf.duration < 6) { const bpm = p.bpm || 120; return { bpm, beats: Math.max(1, Math.round(buf.duration * bpm / 60)), key: null }; }
    try { const a = await Work.analyze(uid('f'), buf, (m, q) => setStatus(`${name}: ${m}`, q)); setStatus('Ready', 1); let bpm = +a.grid.bpm.toFixed(2); if (p.bpm) { while (bpm / p.bpm > 1.41) bpm /= 2; while (p.bpm / bpm > 1.41) bpm *= 2; } /* half or double time: the one nearest your song */
      /* a file that drifts in tempo keeps its beat times, so it can be locked to the beat */
      let beatT = null; const tm = a.grid.tm; if (tm) { const ratio = bpm / a.grid.bpm; let ts = tm.t.slice(); if (ratio < 0.75) ts = ts.filter((_, i) => ((i + tm.b0) % 2 + 2) % 2 === 0); else if (ratio > 1.4) ts = ts.flatMap((t, i) => i < ts.length - 1 ? [t, (t + ts[i + 1]) / 2] : [t]); ts = ts.filter(t => t >= 0 && t < buf.duration); if (ts.length > 2 && TempoWarp.needed(ts)) beatT = ts; }
      return { bpm, beats: +(buf.duration * bpm / 60).toFixed(3), key: a.key ? { tonic: a.key.tonic, mode: a.key.mode } : null, ...(beatT ? { beatT } : {}) }; }
    catch (e) { console.warn(e); const bpm = p.bpm || 120; return { bpm, beats: +(buf.duration * bpm / 60).toFixed(3), key: null }; }
  }
  async function fromFiles(files) {
    const s = st(); s.busy = 'Reading your files'; rerender();
    try { for (const f of files) { try { const buf = await AC().decodeAudioData(await f.arrayBuffer()); const nm = f.name.replace(/\.[^.]+$/, ''); useClip(await saveAsClip(buf, { name: nm, label: 'your file', ...(await guessTempo(buf, nm)) })); } catch (e) { toast(`"${esc(f.name)}" could not be read as audio.`, 6000); } } }
    finally { s.busy = null; rerender(); }
  }
  async function clipBuf(id) {
    const s = st(); if (s.bufs[id]) return s.bufs[id];
    const blob = await Store.getBlob(id); if (!blob) throw new Error('clip audio missing');
    return (s.bufs[id] = await AC().decodeAudioData(await blob.arrayBuffer()));
  }
  // the clip at the song's tempo and key; kept until the tempo or key changes
  async function shaped(clip) {
    const s = st(), p = s.proj, semis = p.matchKey ? semisTo(clip.key, p.key) : 0, key = [clip.id, p.bpm, semis, clip.beatT && lsGet('bldLock', true) !== false ? 'L' : ''].join('|');
    if (s.shaped[key]) return s.shaped[key];
    const b = await clipBuf(clip.id), sr = b.sampleRate, F = clip.bpm && p.bpm ? clip.bpm / p.bpm : 1, Pf = Math.pow(2, semis / 12), total = F * Pf, len = Math.max(1, Math.round(b.length * F));
    let chs = [0, 1].map(c => b.getChannelData(Math.min(c, b.numberOfChannels - 1)).slice());
    /* locked to the beat: a clip from a song that drifts is warped beat by beat onto the project's steady beat */
    if (clip.beatT && p.bpm && lsGet('bldLock', true) !== false) { chs = await TempoWarp.lock(chs, sr, clip.beatT, 60 / p.bpm, Pf); if (Math.abs(Pf - 1) > 1e-4) chs = chs.map(x => DSP2.resampleLinear(x, Math.max(1, Math.round(x.length / Pf)))); }
    else {
      if (Math.abs(total - 1) > 1e-3) chs = await Work.stretch(chs, total, sr);
      if (Math.abs(Pf - 1) > 1e-4) chs = chs.map(x => DSP2.resampleLinear(x, len));
    }
    const out = new AudioBuffer({ numberOfChannels: 2, length: chs[0].length, sampleRate: sr }); out.copyToChannel(chs[0], 0); out.copyToChannel(chs[1], 1);
    return (s.shaped[key] = { buf: out, semis });
  }
  const spb = () => 60 / st().proj.bpm;
  const endBeat = () => { const p = st().proj; return p.items.reduce((m, it) => Math.max(m, it.at + it.len), 0); };
  async function renderMix() {
    const s = st(), p = s.proj; if (!p.items.length) return null;
    const sig = JSON.stringify([p.bpm, p.matchKey, p.key, p.master, p.tracks, p.items.map(i => [i.clip, i.at, i.track, i.vol, i.off, i.len, i.fi, i.fo, i.shift, i.loopLen])]); if (s.mix && s.mixKey === sig) return s.mix;
    s.busy = 'Matching tempo and key'; setStatus('Building the mix', 0.2);
    try {
      const clips = Object.fromEntries((s.clips || []).map(c => [c.id, c])), sr = 44100, B = spb(), dur = endBeat() * B + 1.5, solo = p.tracks.some(t => t.solo);
      const oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr), bus = oc.createGain(), comp = oc.createDynamicsCompressor();
      if (p.master === 'off') bus.connect(oc.destination); else { comp.threshold.value = p.master === 'loud' ? -14 : -6; comp.knee.value = 6; comp.ratio.value = p.master === 'loud' ? 3 : 4; comp.attack.value = 0.005; comp.release.value = 0.15; bus.connect(comp).connect(oc.destination); }
      let n = 0; for (const it of p.items) {
        const c = clips[it.clip], tr = p.tracks[it.track]; if (!c || tr.mute || (solo && !tr.solo)) continue;
        setStatus('Building the mix', 0.2 + 0.6 * (n++ / p.items.length));
        const sh = await shaped(c), src = oc.createBufferSource(), g = oc.createGain(), v = (it.vol ?? 1) * tr.vol; src.buffer = sh.buf;
        const t0 = Math.max(0, it.at * B + (it.shift || 0)), off = Math.max(0, (it.off || 0) * B - Math.min(0, it.at * B + (it.shift || 0))), loopL = it.loopLen ? it.loopLen * B : 0, len = Math.max(0.05, loopL ? it.len * B : Math.min(sh.buf.duration - off, it.len * B)); if (len <= 0.05) continue;
        if (loopL) { src.loop = true; src.loopStart = off; src.loopEnd = Math.min(sh.buf.duration, off + loopL); } /* dragged longer than the clip: its part repeats */
        // every clip eases in and out (no clicks where clips meet); fades are optional and longer
        const fi = Math.max(0.012, (it.fi || 0) * B), fo = Math.max(0.025, (it.fo || 0) * B);
        g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(v, t0 + Math.min(fi, len / 2)); g.gain.setValueAtTime(v, t0 + len - Math.min(fo, len / 2)); g.gain.linearRampToValueAtTime(0, t0 + len + 0.02);
        src.connect(g).connect(bus); src.start(t0, off, len + 0.02);
      }
      setStatus('Mastering', 0.85); const out = await oc.startRendering();
      // 'loud': brought up to a full, even level like a finished track; every setting: never above -0.2 dBFS (a soft limit, not a clip)
      const X = [out.getChannelData(0), out.getChannelData(1)];
      if (p.master === 'loud') { let e = 0, m = 0; for (const x of X) for (let i = 0; i < x.length; i += 4) { e += x[i] * x[i]; m++; } const rms = Math.sqrt(e / Math.max(1, m)), g = rms > 1e-5 ? Math.min(4, 0.2 / rms) : 1; for (const x of X) for (let i = 0; i < x.length; i++) { const y = x[i] * g; x[i] = Math.abs(y) < 0.8 ? y : Math.sign(y) * (0.8 + 0.177 * Math.tanh((Math.abs(y) - 0.8) / 0.177)); } }
      let pk = 0; for (const x of X) for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; }
      if (pk > 0.977) for (const x of X) { const g = 0.977 / pk; for (let i = 0; i < x.length; i++) x[i] *= g; }
      s.mix = out; s.mixKey = sig; setStatus('Mix ready', 1); return out;
    } finally { s.busy = null; }
  }
  async function play(from) {
    const s = st(); if (s.playing) { if (Player.playing) s.pos = Player.pos(); Player.stop(); s.playing = false; rerender(); return; }
    if (!st().proj.items.length) { toast('Add a clip first.'); return; }
    s.playing = true; rerender(); let mix;
    try { mix = await renderMix(); } catch (e) { console.error(e); s.playing = false; rerender(); toast('The mix could not be built: ' + esc(e.message === 'clip audio missing' ? 'one clip has lost its audio on this device (remove it and add it again)' : (e.message || e)), 8000); return; }
    if (!mix || !s.playing) { s.playing = false; rerender(); return; }
    let at = from ?? s.pos ?? 0; if (!(at >= 0) || at >= mix.duration - 0.25) at = 0;
    await Player.play([{ buf: mix }], { from: at, loop: s.loop ? [0, endBeat() * spb()] : null, onEnd: () => { s.playing = false; s.pos = 0; rerender(); } }); rerender();
  }
  function invalidate() { const s = st(); s.mix = null; commit(); if (Player.playing && s.playing) { const at = Player.pos(); Player.stop(); s.playing = false; setTimeout(() => play(at), 30); } }
  const snap = () => JSON.stringify(st().proj);
  function commit() { const s = st(), j = snap(); s.hist = s.hist || [j]; if (s.hist[s.hist.length - 1] === j) return; s.hist.push(j); if (s.hist.length > 120) s.hist.shift(); s.fut = []; histUI(); autosave(); }
  function histUI() { const h = history(), u = document.getElementById('undo'), r = document.getElementById('redo'); if (S.section === 'builder') { if (u) u.disabled = !h.undo; if (r) r.disabled = !h.redo; } }
  const history = () => { const s = st(); return { undo: !!(s.hist && s.hist.length > 1), redo: !!(s.fut && s.fut.length) }; };
  function restoreTo(j) { const s = st(); s.proj = JSON.parse(j); s.mix = null; if (s.sel && !s.proj.items.some(i => i.id === s.sel)) s.sel = null; if (s.playing) { Player.stop(); s.playing = false; } rerender(); histUI(); autosave(); }
  function undo() { const s = st(); if (!s.hist || s.hist.length < 2) return; s.fut = s.fut || []; s.fut.push(s.hist.pop()); restoreTo(s.hist[s.hist.length - 1]); toast('Undone'); }
  function redo() { const s = st(); if (!s.fut || !s.fut.length) return; const j = s.fut.pop(); s.hist.push(j); restoreTo(j); toast('Redone'); }
  let asT = 0; function autosave() { clearTimeout(asT); asT = setTimeout(() => { const p = st().proj; if (!p.items.length) return; Store.putItem({ id: 'autosave_builder', type: 'bldauto', name: p.name, proj: JSON.parse(JSON.stringify(p)), at: Date.now() }).catch(() => {}); }, 800); }
  // the song being built comes back as it was when SampleAll was closed
  async function restoreAuto() { const s = st(); if (s.autoChecked) return; s.autoChecked = true; if (s.proj.items.length) return; try { const a = await Store.getItem('autosave_builder'); if (a && a.proj && a.proj.items && a.proj.items.length) { s.proj = a.proj; s.hist = [snap()]; s.fut = []; rerender(); toast(`Picked up where you left off: "${esc(a.proj.name)}".`, 6000, () => { s.proj = newProj(); s.hist = [snap()]; rerender(); }, 'Start fresh'); } } catch (e) { } }
  // ---------- listening to each clip, per beat: loudness, its chords (12 pitch classes), how busy it is ----------
  async function feat(clip) {
    const s = st(), sh = await shaped(clip), key = [clip.id, s.proj.bpm, sh.semis].join('|'); if (s.feat[key]) return s.feat[key];
    const b = sh.buf, sr = b.sampleRate, x0 = b.getChannelData(0), x1 = b.getChannelData(1), sp = spb() * sr, nB = Math.max(1, Math.floor(b.length / sp + 0.25)), N = 4096;
    const re = new Float64Array(N), im = new Float64Array(N), win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const lo = Math.ceil(55 / sr * N), hi = Math.floor(2000 / sr * N), pcs = new Int8Array(hi + 1); for (let k = lo; k <= hi; k++) pcs[k] = ((Math.round(69 + 12 * Math.log2(k * sr / N / 440)) % 12) + 12) % 12;
    const rms = new Float32Array(nB), flux = new Float32Array(nB), chroma = []; let prev = null;
    for (let j = 0; j < nB; j++) {
      const a = Math.floor(j * sp), e = Math.min(b.length, Math.floor((j + 1) * sp)); let q = 0, m = 0; for (let i = a; i < e; i += 8) { const v = (x0[i] + x1[i]) * 0.5; q += v * v; m++; } rms[j] = Math.sqrt(q / Math.max(1, m));
      const c = new Float32Array(12), mags = new Float32Array(hi + 1), o = Math.round((j + 0.5) * sp - N / 2);
      for (let i = 0; i < N; i++) { const k = o + i, v = k >= 0 && k < b.length ? (x0[k] + x1[k]) * 0.5 : 0; re[i] = v * win[i]; im[i] = 0; } DSP2.fft(re, im);
      let fl = 0; for (let k = lo; k <= hi; k++) { const mg = Math.log1p(Math.hypot(re[k], im[k]) * 10); mags[k] = mg; c[pcs[k]] += mg; if (prev) fl += Math.max(0, mg - prev[k]); }
      const cn = Math.hypot(...c) || 1; for (let k = 0; k < 12; k++) c[k] /= cn; chroma.push(c); flux[j] = fl; prev = mags;
    }
    return (s.feat[key] = { rms, flux, chroma, n: nB });
  }
  const norm = a => { const m = Math.max(...a, 1e-9); return Array.from(a, v => v / m); };
  // the clip's best stretch of a given length: loud, full and busy (where a chorus or drop usually is), starting on a bar
  async function bestPart(it, beats) {
    const p = st().proj, c = clipOfItem(it), f = await feat(c), M = p.meter, L = Math.min(beats, Math.floor(f.n / M) * M || f.n), R = norm(f.rms), F = norm(f.flux); let best = 0, bs = -1;
    for (let a = 0; a + L <= f.n; a += M) { let sc = 0; for (let j = a; j < a + L; j++) sc += R[j] + 0.35 * F[j]; sc /= L; if (sc > bs + 1e-9) { bs = sc; best = a; } }
    return { off: best, len: L, score: bs };
  }
  // where a clip fits best against everything already playing: tries every bar it could start on and every bar of the clip it
  // could start from, and scores how well its chords sit with the others (and that it lands while they play)
  async function autoSync(it) {
    const s = st(), p = s.proj, c = clipOfItem(it), fi = await feat(c), M = p.meter, others = p.items.filter(o => o !== it && clipOfItem(o) && !p.tracks[o.track].mute);
    if (!others.length) { const bp = await bestPart(it, it.len); return { at: it.at, off: bp.off, len: bp.len, why: 'its best part' }; }
    const of = {}; for (const o of others) of[o.id] = await feat(clipOfItem(o));
    const end = Math.max(...others.map(o => o.at + o.len)), L = Math.min(it.len, Math.floor(fi.n / M) * M || it.len);
    const under = t => { const v = new Float32Array(12); let w = 0; for (const o of others) { if (t < o.at || t >= o.at + o.len) continue; const k = Math.floor(t - o.at + (o.off || 0)), F = of[o.id]; if (k < 0 || k >= F.n) continue; const g = F.rms[k] * (o.vol ?? 1); for (let i = 0; i < 12; i++) v[i] += F.chroma[k][i] * g; w += g; } return w > 1e-6 ? v : null; };
    const U = Array.from({ length: Math.ceil(end) + 1 }, (_, t) => under(t));
    let best = null;
    for (let at = 0; at <= Math.max(0, end - M); at += M) for (let off = 0; off + L <= fi.n; off += M) {
      let h = 0, n = 0, cov = 0; for (let j = 0; j < L; j++) { const u = U[at + j]; if (!u) continue; cov++; const ci = fi.chroma[off + j]; let d = 0, nu = 0; for (let i = 0; i < 12; i++) { d += ci[i] * u[i]; nu += u[i] * u[i]; } h += d / (Math.sqrt(nu) || 1) * (0.5 + fi.rms[off + j] / (Math.max(...fi.rms) || 1)); n++; }
      if (!n) continue; const sc = h / n * (0.6 + 0.4 * cov / L); if (!best || sc > best.sc) best = { at, off, len: L, sc };
    }
    if (!best) { const bp = await bestPart(it, it.len); return { at: Math.ceil(end / M) * M, off: bp.off, len: bp.len, why: 'its best part, after the others' }; }
    const fit = (at, off, len) => { let h = 0, n = 0; for (let j = 0; j < len; j++) { const u = U[Math.floor(at + j)], k = Math.floor(j + off); if (!u || k >= fi.n) continue; let d = 0, nu = 0; for (let i = 0; i < 12; i++) { d += fi.chroma[k][i] * u[i]; nu += u[i] * u[i]; } h += d / (Math.sqrt(nu) || 1); n++; } return n ? h / n : 0; };
    return { ...best, why: 'where its chords fit the others best', match: Math.round(fit(best.at, best.off, best.len) * 100), was: Math.round(fit(it.at, it.off || 0, it.len) * 100) };
  }
  // even volumes: every clip as loud as the others where it plays
  async function evenOut() {
    const p = st().proj; const L = [];
    for (const it of p.items) { const c = clipOfItem(it); if (!c) continue; const f = await feat(c), a = Math.floor(it.off || 0), b = Math.min(f.n, a + Math.ceil(it.len)); let e = 0, n = 0; for (let j = a; j < b; j++) { e += f.rms[j] * f.rms[j]; n++; } if (n) L.push([it, Math.sqrt(e / n)]); }
    if (L.length < 2) { toast('Add two or more clips to even them out.'); return; }
    const tgt = L.map(x => x[1]).sort((a, b) => a - b)[L.length >> 1];
    L.forEach(([it, l]) => { it.vol = +Math.max(0.2, Math.min(2.5, tgt / Math.max(1e-4, l))).toFixed(2); });
    invalidate(); rerender(); toast(`Volumes evened out: ${L.map(([it]) => `${esc((clipOfItem(it) || {}).name || '')} ${Math.round(it.vol * 100)}%`).join(', ')}`, 7000);
  }
  const clipOfItem = it => (st().clips || []).find(c => c.id === it.clip);
  // a small picture of the sound inside each clip on the timeline (only the part of the clip that is used)
  async function drawWaves(m) {
    const s = st(), p = s.proj;
    for (const cv of m.querySelectorAll('canvas.bld-wave')) {
      const it = p.items.find(i => i.id === cv.dataset.w), c = it && clipOfItem(it); if (!c) continue; let b; try { b = await clipBuf(c.id); } catch (e) { continue; }
      const W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) continue; cv.width = W * devicePixelRatio; cv.height = H * devicePixelRatio; const g = cv.getContext('2d'); g.scale(devicePixelRatio, devicePixelRatio);
      const x = b.getChannelData(0), a = Math.floor((it.off || 0) / c.beats * x.length), e = Math.min(x.length, Math.floor(((it.off || 0) + it.len) / c.beats * x.length)), step = Math.max(1, (e - a) / W), v = Math.min(1.6, (it.vol ?? 1));
      g.fillStyle = 'rgba(255,255,255,.55)'; for (let px = 0; px < W; px++) { let mx = 0; const i0 = Math.floor(a + px * step), i1 = Math.min(e, Math.floor(i0 + step)); for (let i = i0; i < i1; i += 4) { const q = Math.abs(x[i]); if (q > mx) mx = q; } const h = Math.min(H, mx * H * v); g.fillRect(px, (H - h) / 2, 1, Math.max(1, h)); }
    }
  }
  function addClip(c, track, atBeat) {
    const s = st(), p = s.proj, first = !p.items.length;
    if (!p.bpm) { p.bpm = c.bpm; p.key = c.key; p.meter = c.meter || 4; }
    const t = track ?? (s.sel ? (p.items.find(i => i.id === s.sel) || { track: 0 }).track : 0);
    const after = Math.ceil(p.items.filter(i => i.track === t).reduce((m, i) => Math.max(m, i.at + i.len), 0) / p.meter) * p.meter;
    const it = { id: uid('it'), clip: c.id, track: t, at: atBeat != null ? Math.max(0, Math.round(atBeat / p.meter) * p.meter) : after, len: c.beats, vol: 1 };
    p.items.push(it); s.sel = it.id; invalidate(); rerender();
    lineUp(it, true);
    // the second clip and on: laid over what is already there, where it fits best (dropped clips stay where they were dropped)
    if (!first && atBeat == null && lsGet('bldStack', true) !== false) {
      s.busy = 'Finding where it fits'; rerender();
      autoSync(it).then(r => { const before = { at: it.at, off: 0, len: it.len, track: it.track }; it.at = r.at; it.off = r.off; it.len = r.len; placeFree(it); invalidate(); rerender();
        toast(`Added "${esc(c.name)}" over the others at bar ${it.at / p.meter + 1} on ${esc(p.tracks[it.track].name)}, ${r.why}${r.match != null ? ` (chords match ${r.match}%)` : ''}.`, 9000, () => { Object.assign(it, before); invalidate(); rerender(); }, 'Put it after instead');
      }).catch(e => { console.warn(e); toast(`Added "${esc(c.name)}".`); }).finally(() => { s.busy = null; rerender(); });
    } else toast(`Added "${esc(c.name)}"${first ? '' : ` at bar ${it.at / p.meter + 1}`}.`, 3500);
    return it;
  }
  // never on top of another clip on its own track: it moves to a free track if it has to
  function placeFree(i) { const p = st().proj, clash = tr => p.items.some(o => o !== i && o.track === tr && o.at < i.at + i.len - 1e-6 && i.at < o.at + o.len - 1e-6); if (clash(i.track)) { const free = [...Array(TRACKS).keys()].find(tr => !clash(tr)); if (free != null) i.track = free; } }
  // ---------- lining up the beat: a file's first beat is often not at its very start; the clip is shifted (by a fraction of a
  // beat) so its beats land on the song's beats ----------
  async function beatPhase(c) {
    const s = st(), k = 'ph|' + c.id; if (s.feat[k] != null) return s.feat[k];
    const b = await clipBuf(c.id), sr = b.sampleRate, x = b.getChannelData(0), hop = 256, n = Math.floor(x.length / hop), env = new Float32Array(n); let prev = 0;
    for (let i = 0; i < n; i++) { let e = 0; for (let j = i * hop; j < (i + 1) * hop; j += 2) e += x[j] * x[j]; e = Math.log1p(e * 1e4); env[i] = Math.max(0, e - prev); prev = e; }
    /* the kick drum counts most: a low-passed (about 120 Hz) onset envelope is added, weighted by how strong it is */
    { const a = Math.exp(-2 * Math.PI * 120 / sr); let lp = 0, pv = 0; const kick = new Float32Array(n); let km = 0, em = 0;
      for (let i = 0; i < n; i++) { let e = 0; for (let j = i * hop; j < (i + 1) * hop; j++) { lp = lp * a + (1 - a) * x[j]; e += lp * lp; } e = Math.log1p(e * 1e5); kick[i] = Math.max(0, e - pv); pv = e; km += kick[i]; em += env[i]; }
      if (km > 0 && em > 0) { const w = 1.5 * em / km; for (let i = 0; i < n; i++) env[i] += kick[i] * w; } }
    const beat = 60 / (c.bpm || 120) * sr / hop, steps = 48; let best = 0, bs = -1;
    for (let q = 0; q < steps; q++) { const ph = q / steps * beat; let sc = 0; for (let t2 = ph; t2 < n; t2 += beat) { const i = Math.round(t2); sc += (env[i] || 0) + 0.5 * ((env[i - 1] || 0) + (env[i + 1] || 0)); } if (sc > bs) { bs = sc; best = ph; } }
    let sec = best * hop / sr; if (sec > 30 / (c.bpm || 120)) sec -= 60 / (c.bpm || 120); // the nearer way: a little earlier or a little later
    return (s.feat[k] = sec);
  }
  async function lineUp(it, quiet) {
    const p = st().proj, c = clipOfItem(it); if (!c) return; try { const ph = await beatPhase(c), F = c.bpm && p.bpm ? c.bpm / p.bpm : 1, sh = +(-ph * F).toFixed(4);
      if (Math.abs(sh) < 0.012) { if (!quiet) toast('It is already on the beat.'); if (it.shift) { it.shift = 0; invalidate(); rerender(); } return; }
      const was = it.shift || 0; it.shift = sh; invalidate(); rerender(); if (!quiet || Math.abs(sh) > 0.03) toast(`Lined up "${esc(c.name)}" with the beat (moved ${Math.round(Math.abs(sh) * 1000)} ms ${sh < 0 ? 'earlier' : 'later'}).`, 6000, () => { it.shift = was; invalidate(); rerender(); });
    } catch (e) { console.warn(e); } }
  async function save() { const p = st().proj; await Store.putItem({ id: p.id, type: 'build', name: p.name, proj: JSON.parse(JSON.stringify(p)), bpm: p.bpm, beats: endBeat(), created: p.created || (p.created = Date.now()) }); toast('Song saved in My Library'); if (typeof Game !== 'undefined') { const first = !p._xp; p._xp = true; Game.count('builds'); if (first) Game.addXP(40, 'Song built'); } }
  async function exportAs(kind) {
    const p = st().proj, mix = await renderMix(); if (!mix) return;
    if (kind === 'wav') return IO.save(IO.safeName(p.name) + '.wav', IO.wav(mix));
    if (kind === 'mp3') { setStatus('Encoding MP3', 0.1); const b = await IO.mp3(mix, 256, q => setStatus('Encoding MP3', q)); setStatus('MP3 ready', 1); return IO.save(IO.safeName(p.name) + '.mp3', b); }
    if (kind === 'song') { toast('Adding it as a song: it is analysed like any song you add.', 5000); return importFiles([new File([IO.wav(mix)], p.name + '.wav', { type: 'audio/wav' })]); }
  }

  function render(m) {
    const s = st(), p = s.proj; restoreAuto(); if (!s.hist) s.hist = [snap()]; if (!s.clips || s.clipsAt !== (S.clipsChanged || 0)) { if (!s.loadingC) { s.loadingC = 1; loadClips().finally(() => { s.loadingC = 0; }); } } if (!s.src || s.srcAt !== (S.clipsChanged || 0)) { if (!s.loadingS) { s.loadingS = 1; loadSources().finally(() => { s.loadingS = 0; }); } }
    const clips = s.clips || [], byId = Object.fromEntries(clips.map(c => [c.id, c])), sel = p.items.find(i => i.id === s.sel);
    const beats = Math.max(endBeat() + p.meter * 8, p.meter * 32), pxb = s.zoom, W = beats * pxb;
    const bars = Math.ceil(beats / p.meter);
    m.innerHTML = `<div class="stack">
      <div class="card stack">
        <div class="row between"><h2>Song Builder</h2><div class="row"><button id="bNew" class="ghost">New</button><button id="bOpen" class="ghost">Open…</button><button id="bSave">Save</button></div></div>
        <div class="row"><input type="text" id="bName" value="${esc(p.name)}" aria-label="Song name" style="flex:1 1 200px;min-width:0;font-weight:600">
          <label class="small muted" for="bBpm">BPM</label><input id="bBpm" type="number" min="40" max="220" step="0.5" value="${p.bpm ?? ''}" placeholder="auto" style="width:84px">
          <label class="small muted" for="bKey">Key</label><select id="bKey">${Array.from({ length: 24 }, (_, i) => ({ tonic: i % 12, mode: i < 12 ? 'major' : 'minor' })).map(k => `<option value="${k.tonic}:${k.mode}" ${p.key && p.key.tonic === k.tonic && p.key.mode === k.mode ? 'selected' : ''}>${esc(Theory.keyName(k))}</option>`).join('')}</select>
          <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="bMatch" ${p.matchKey ? 'checked' : ''}><span>Match keys</span></label></div>
        <div class="row"><button class="primary" id="bPlay" ${p.items.length ? '' : 'disabled'}>${s.playing ? (s.busy ? 'Building…' : 'Stop') : 'Play'}</button><button id="bLoop" class="${s.loop ? 'on' : ''}">Loop</button><span class="small mono muted" id="bNow">${endBeat() ? `${Math.ceil(endBeat() / p.meter)} bars · ${fmtSec(endBeat() * 60 / (p.bpm || 120))}` : 'Empty'}</span><span class="sep"></span>
          <button id="bMake" ${p.items.length && !s.busy ? '' : 'disabled'} title="Lay your clips out as a whole song: intro, verses, choruses, a bridge and an outro">♫ Make a song</button>
          <button id="bWav">Save WAV</button>
          <details class="moremenu" id="bMore"${s.moreOpen ? ' open' : ''}><summary>More</summary><div class="mm-pop">
            <button id="bEven" ${p.items.length > 1 ? '' : 'disabled'} title="Make every clip about as loud as the others">Even out volumes</button>
            <label class="mm-row" for="bMaster"><span>Finish</span><select id="bMaster" title="The finish on the whole song"><option value="clean" ${(p.master || 'clean') === 'clean' ? 'selected' : ''}>Clean</option><option value="loud" ${p.master === 'loud' ? 'selected' : ''}>Loud & full</option><option value="off" ${p.master === 'off' ? 'selected' : ''}>As it is</option></select></label>
            <button id="bMp3">Save MP3</button><button id="bLoopX" title="A seamless loop for games and videos">Game loop</button><button id="bSong">Add as a song</button>
            <label class="mm-row"><input type="checkbox" id="bLockB" ${lsGet('bldLock', true) !== false ? 'checked' : ''}><span>Lock clips to the beat <small>(clips from songs that drift are kept on the beat)</small></span></label>
            <label class="mm-row"><input type="checkbox" id="bStackB" ${lsGet('bldStack', true) !== false ? 'checked' : ''}><span>Lay new clips over the others where they fit</span></label>
          </div></details></div>
        <div class="bld-tl" id="bTl"><div style="width:${W}px" class="bld-lanes">
          <div class="bld-ruler" id="bRuler" title="Tap to start playing from here">${Array.from({ length: bars }, (_, i) => `<span style="left:${i * p.meter * pxb + 3}px">${i + 1}</span>`).join('')}</div>
          ${p.tracks.map((t, ti) => `<div class="bld-lane" data-lane="${ti}"><span class="lname">${esc(t.name)}${t.mute ? ' (muted)' : ''}</span>
            ${p.items.filter(i => i.track === ti).map(i => { const c = byId[i.clip], v = i.vol ?? 1; return `<div role="button" tabindex="0" class="bld-item${i.id === s.sel ? ' on' : ''}${t.mute || (p.tracks.some(x => x.solo) && !t.solo) ? ' off' : ''}" data-item="${i.id}" style="--c:${LANE_C[ti]};left:${i.at * pxb}px;width:${Math.max(24, i.len * pxb - 2)}px" title="${esc(c ? c.name : 'missing clip')} · drag to move, drag an edge to trim"><canvas class="bld-wave" data-w="${i.id}"></canvas><span class="bld-nm">${esc(c ? c.name : 'missing clip')}</span>${Math.abs(v - 1) > 0.005 ? `<span class="bld-vol">${Math.round(v * 100)}%</span>` : ''}${i.fi ? '<i class="bld-fi"></i>' : ''}${i.fo ? '<i class="bld-fo"></i>' : ''}${i.loopLen ? Array.from({ length: Math.max(0, Math.ceil(i.len / i.loopLen) - 1) }, (_, k) => `<i class="bld-rep" style="left:${(k + 1) * i.loopLen * pxb}px"></i>`).join('') + `<span class="bld-vol" style="right:auto;left:10px;top:auto;bottom:2px">⟳ ×${(i.len / i.loopLen).toFixed(i.len % i.loopLen ? 1 : 0)}</span>` : ''}<b class="bld-h l"></b><b class="bld-h r" title="Drag to trim; drag past the end of the clip to repeat it"></b></div>`; }).join('')}
          </div>`).join('')}
          <div class="bld-ph" id="bPh" style="left:${(s.pos || 0) / (60 / (p.bpm || 120)) * pxb}px"></div></div></div>
        <div class="row small muted hint">Drag a clip to move it; drag an edge to trim it, or drag the right edge past its end to repeat it (bars; Shift for beats). Drop things from the Library here. Tap the bar numbers to play from there. Space plays, Ctrl+Z undoes.</div>
        ${sel ? (() => { const c = byId[sel.clip]; const semis = c && p.matchKey ? semisTo(c.key, p.key) : 0, v = sel.vol ?? 1, M = p.meter, cb = c ? c.beats : 0; return `<div class="bld-sel stack tight">
          <div class="row"><b class="small">${esc(c ? c.name : '')}</b><span class="small muted">${c ? `${Math.round(c.bpm)} → ${p.bpm} BPM${semis ? ` · ${semis > 0 ? '+' : ''}${semis} semitones` : ''} · uses bars ${Math.floor((sel.off || 0) / M) + 1}–${Math.ceil(((sel.off || 0) + sel.len) / M)} of ${Math.ceil(cb / M)}` : ''}</span></div>
          <div class="row"><span class="small muted">Volume</span><button id="bVDn" aria-label="Quieter">−</button><input type="range" id="bIVol" min="0" max="2" step="0.01" value="${v}" style="width:150px" aria-label="Volume"><button id="bVUp" aria-label="Louder">+</button><span class="small mono" id="bVTxt" style="min-width:92px">${Math.round(v * 100)}% · ${dB(v)} dB</span><button id="bV1" class="ghost" ${Math.abs(v - 1) < 0.005 ? 'disabled' : ''}>100%</button>
            <span class="sep"></span><button id="bFi" class="${sel.fi ? 'on' : ''}" title="Fade in over its first bar">Fade in</button><button id="bFo" class="${sel.fo ? 'on' : ''}" title="Fade out over its last bar">Fade out</button><button id="bLine" title="Shift it by a fraction of a beat so its beats land on the song's beats">Line up the beat${sel.shift ? ` · ${sel.shift > 0 ? '+' : ''}${Math.round(sel.shift * 1000)} ms` : ''}</button>${sel.loopLen ? '<button id="bNoRep" class="ghost">Stop repeating</button>' : ''}</div>
          <div class="row"><button class="primary" id="bSync" ${s.busy ? 'disabled' : ''} title="Find where this clip fits best with the others: the bar it starts on and the part of it that is used">✦ Auto-sync</button>
            <button id="bBest" ${s.busy ? 'disabled' : ''} title="Use the strongest stretch of this clip (loud, full, busy)">★ Best part</button><select id="bBestLen" aria-label="Length of the best part">${[[0, 'same length'], [4, '1 bar'], [8, '2 bars'], [16, '4 bars'], [32, '8 bars'], [64, '16 bars']].map(([k, l]) => `<option value="${k}" ${(s.bestLen || 0) === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
            ${(sel.off || 0) > 0 || sel.len < cb - 0.01 ? '<button id="bFull" class="ghost">Use all of it</button>' : ''}
            <span class="sep"></span><button id="bDup">Duplicate</button><button id="bUp" aria-label="Move up a track">↑</button><button id="bDn" aria-label="Move down a track">↓</button><button id="bDel" class="ghost">Remove</button></div></div>`; })() : `<p class="small muted hint">Tap a clip on the timeline for its volume, fades, Auto-sync and Best part.</p>`}
        <div class="bld-tracks">${p.tracks.map((t, ti) => `<div class="bld-trk" style="--c:${LANE_C[ti]}"><b>${esc(t.name)}</b><button data-tmute="${ti}" class="${t.mute ? 'on' : ''}" title="Mute">M</button><button data-tsolo="${ti}" class="${t.solo ? 'on' : ''}" title="Solo: hear only this track">S</button><input type="range" data-tvol="${ti}" min="0" max="1.5" step="0.01" value="${t.vol ?? 1}" aria-label="${esc(t.name)} volume"><span class="small mono">${Math.round((t.vol ?? 1) * 100)}%</span></div>`).join('')}</div>
      </div>
      <div class="card stack" id="bAdd">
        <div class="row between"><h2>Add to your song</h2>${s.busy ? `<span class="pill">${esc(s.busy)}…</span>` : ''}</div>
        <div class="seg" role="tablist">${[['clips', 'Clips', clips.length], ['samples', 'Samples', (s.src && s.src.samples || []).length], ['remixes', 'Remixes', (s.src && s.src.remixes || []).length], ['song', 'Part of a song', (s.src && s.src.songs || []).length], ['file', 'From your computer', '']].map(([k, l, n]) => `<button data-btab="${k}" class="${(s.tab || 'clips') === k ? 'on' : ''}">${l}${n !== '' ? ` <span class="small muted">${n}</span>` : ''}</button>`).join('')}</div>
        ${addPanel(s, clips)}
      </div>
    </div>`;
    wire(m);
  }
  function addPanel(s, clips) {
    const tab = s.tab || 'clips', src = s.src || { samples: [], remixes: [], songs: [] }, card = (nm, sub, btns) => `<div class="clip"><b title="${esc(nm)}">${esc(nm)}</b><span>${sub}</span><div class="row" style="margin-top:4px">${btns}</div></div>`, grid = h => `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${h}</div>`;
    if (tab === 'clips') return clips.length ? grid(clips.map(c => card(c.name, `${(c.beats / (c.meter || 4)).toFixed(c.beats % (c.meter || 4) ? 1 : 0)} bars · ${Math.round(c.bpm)} BPM · ${esc(keyName(c.key))}${c.label ? ' · ' + esc(c.label) : ''}`, `<button class="primary" data-addclip="${c.id}">Add</button><button data-prevclip="${c.id}">▶</button><button class="ghost" data-delclip="${c.id}" aria-label="Delete clip">✕</button>`)).join(''))
      : `<p class="muted">No clips yet. You can make one right here: pick <b>Part of a song</b> above (all of a song, its instrumental or its vocals, any bars), or add a sample, a saved remix or a file from your computer.</p><div class="row"><button class="primary" data-btab="song">Use part of a song</button><button data-btab="file">Add a file</button></div>`;
    if (tab === 'samples') return src.samples.length ? grid(src.samples.map(x => card(x.name, `${fmtSec(x.duration || 0)}${x.bpm ? ` · ${Math.round(x.bpm)} BPM` : ''}${x.key ? ' · ' + esc(keyName(x.key)) : ''}`, `<button class="primary" data-fromsmp="${x.id}">Add</button>`)).join('')) : `<p class="muted">No samples yet. In the Sampler, select part of a song and press Save sample.</p><div class="row"><button data-go="sampler">Open the Sampler</button></div>`;
    if (tab === 'remixes') return src.remixes.length ? grid(src.remixes.map(x => card(x.name, `${x.arrangement ? Math.ceil(x.arrangement.lengthBeats / (x.arrangement.meter || 4)) + ' bars · ' + Math.round(x.arrangement.bpm) + ' BPM' : ''}${x.instruments ? ' · ' + esc(x.instruments.slice(0, 3).join(', ')) : ''}`, `<button class="primary" data-fromrmx="${x.id}" ${s.busy ? 'disabled' : ''}>Add</button>`)).join('')) : `<p class="muted">No saved remixes yet. In the Remix Lab, open a variation and press Save to library.</p><div class="row"><button data-go="remix">Open the Remix Lab</button></div>`;
    if (tab === 'song') { const f = s.pick || (s.pick = {}); if (!f.song && src.songs.length) { const cur = curSong(), m = cur && src.songs.find(x => x.ref === cur.id || (x.hash && x.hash === cur.hash)); f.song = (m || src.songs[0]).id; }
      if (!src.songs.length) return `<p class="muted">No songs yet. Add one on the Song page first.</p><div class="row"><button data-go="studio">Add a song</button></div>`;
      const it = src.songs.find(x => x.id === f.song), r = it && (it.ref ? S.refs.find(x => x.id === it.ref && x.analysis) : S.refs.find(x => x.hash === it.hash && x.analysis)), q = r ? Song.seq(r) : null, bars = q ? Math.ceil(q.lengthBeats / q.meter) : null, split = r && r.instBuf;
      return `<div class="row"><label class="small muted" for="bpSong">Song</label><select id="bpSong">${src.songs.map(x => `<option value="${x.id}" ${x.id === f.song ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
          <label class="small muted" for="bpPart">Part</label><select id="bpPart"><option value="orig">Everything (as it sounds)</option><option value="inst" ${f.part === 'inst' ? 'selected' : ''}>Instrumental (no vocals)</option><option value="acap" ${f.part === 'acap' ? 'selected' : ''}>Vocals only</option></select></div>
        <div class="row"><label class="small muted" for="bpA">Bars</label><input type="number" id="bpA" min="1" ${bars ? `max="${bars}"` : ''} value="${f.a || 1}" style="width:72px"><span>to</span><input type="number" id="bpB" min="1" ${bars ? `max="${bars}"` : ''} value="${f.b || bars || ''}" placeholder="end" style="width:72px"><span class="small muted">${bars ? `of ${bars} · ${q.bpm} BPM · ${esc(keyName(q.key))}` : 'the song opens when you add it'}</span>
          <button class="primary" id="bpGo" ${s.busy ? 'disabled' : ''}>Add to the song</button></div>
        ${f.part && f.part !== 'orig' && r && !split ? `<p class="small muted hint">The vocals get separated first when you add it (once per song; a few minutes on this PC).</p>` : ''}`; }
    return `<p class="hint muted">Add WAV, MP3 or other audio files: a beat, a loop, a recording. Their tempo and key are worked out so they line up with the rest of your song.</p><div class="row"><label class="btn primary" style="cursor:pointer">Choose files<input type="file" id="bFiles" accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac" multiple hidden></label></div>`;
  }
  function wire(m) {
    const s = st(), p = s.proj, set = (fn) => { fn(); invalidate(); rerender(); };
    m.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    m.querySelector('#bName').onchange = e => { p.name = e.target.value.trim() || 'My song'; };
    m.querySelector('#bBpm').onchange = e => { const v = +e.target.value; if (v >= 40 && v <= 220) set(() => { p.bpm = v; }); };
    m.querySelector('#bKey').onchange = e => { const [t, md] = e.target.value.split(':'); set(() => { p.key = { tonic: +t, mode: md }; }); };
    m.querySelector('#bMatch').onchange = e => set(() => { p.matchKey = e.target.checked; });
    m.querySelector('#bPlay').onclick = () => play();
    m.querySelector('#bEven').onclick = () => evenOut();
    m.querySelector('#bMake').onclick = () => makeSong();
    { const mm = m.querySelector('#bMore'); mm.ontoggle = () => { s.moreOpen = mm.open; }; m.querySelector('#bLockB').onchange = e => { lsSet('bldLock', e.target.checked); s.shaped = {}; s.mix = null; toast(e.target.checked ? 'Clips are locked to the beat.' : 'Clips play at their own timing.'); };
      m.querySelector('#bStackB').onchange = e => lsSet('bldStack', e.target.checked); }
    m.querySelector('#bLoopX').onclick = async () => { const mix = await renderMix(); if (mix) GameLoop.open(mix, { bpm: p.bpm, meter: p.meter, name: p.name, tail: 1.5 }); };
    m.querySelector('#bMaster').onchange = e => set(() => { p.master = e.target.value; });
    m.querySelector('#bRuler').onclick = e => { const r = e.currentTarget.getBoundingClientRect(), beat = Math.max(0, Math.round((e.clientX - r.left) / s.zoom)), at = beat * spb(); s.pos = at; m.querySelector('#bPh').style.left = beat * s.zoom + 'px'; if (s.playing) { Player.stop(); s.playing = false; play(at); } else play(at); };
    m.querySelector('#bLoop').onclick = () => { s.loop = !s.loop; invalidate(); rerender(); };
    m.querySelector('#bWav').onclick = () => exportAs('wav'); m.querySelector('#bMp3').onclick = () => exportAs('mp3'); m.querySelector('#bSong').onclick = () => exportAs('song');
    m.querySelector('#bSave').onclick = save;
    m.querySelector('#bNew').onclick = async () => { if (p.items.length && !(await Dialog.confirm('Start a new song?', 'Save this one first if you want to keep it.', 'New song'))) return; Player.stop(); s.proj = newProj(); s.sel = null; s.mix = null; rerender(); };
    m.querySelector('#bOpen').onclick = async () => {
      const list = await Store.listItems('build'); if (!list.length) { toast('No saved songs yet.'); return; }
      Dialog.open(`<h2>Open a song</h2><div class="stack">${list.map(it => `<button data-openb="${it.id}" style="text-align:left">${esc(it.name)} <span class="small muted">· ${Math.ceil((it.beats || 0) / 4)} bars · ${it.bpm || ''} BPM</span></button>`).join('')}</div><div class="row" style="justify-content:flex-end"><button id="bClose">Close</button></div>`, sh => {
        sh.querySelectorAll('[data-openb]').forEach(b => b.onclick = () => { const it = list.find(x => x.id === b.dataset.openb); Player.stop(); s.proj = JSON.parse(JSON.stringify(it.proj)); s.sel = null; s.mix = null; Dialog.close(); rerender(); });
        sh.querySelector('#bClose').onclick = () => Dialog.close();
      });
    };
    m.querySelectorAll('[data-btab]').forEach(b => b.onclick = () => { s.tab = b.dataset.btab; rerender(); });
    m.querySelectorAll('[data-fromsmp]').forEach(b => b.onclick = () => fromSample(b.dataset.fromsmp));
    m.querySelectorAll('[data-fromrmx]').forEach(b => b.onclick = () => fromRemix(b.dataset.fromrmx));
    const bp = id => m.querySelector(id), pk = () => s.pick || (s.pick = {});
    if (bp('#bpSong')) { bp('#bpSong').onchange = e => { s.pick = { song: e.target.value, part: pk().part }; rerender(); }; bp('#bpPart').onchange = e => { pk().part = e.target.value; rerender(); }; bp('#bpA').onchange = e => { pk().a = +e.target.value; }; bp('#bpB').onchange = e => { pk().b = +e.target.value; }; bp('#bpGo').onclick = () => { pk().a = +bp('#bpA').value || 1; pk().b = +bp('#bpB').value || null; fromSong(); }; }
    const fi = bp('#bFiles'); if (fi) fi.onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) fromFiles(fs); };
    m.querySelectorAll('[data-addclip]').forEach(b => b.onclick = () => { const c = s.clips.find(x => x.id === b.dataset.addclip); if (c) addClip(c); });
    m.querySelectorAll('[data-prevclip]').forEach(b => b.onclick = async () => { s.playing = false; Player.play([{ buf: await clipBuf(b.dataset.prevclip) }], { from: 0 }); });
    m.querySelectorAll('[data-delclip]').forEach(b => b.onclick = async () => { const c = s.clips.find(x => x.id === b.dataset.delclip); if (!c) return; const used = p.items.some(i => i.clip === c.id); if (!(await Dialog.confirm(`Delete the clip "${c.name}"?`, used ? 'It is used in this song and will be removed from it.' : 'It cannot be undone.', 'Delete', true))) return; await Store.delItem(c.id); await Store.delBlob(c.id); p.items = p.items.filter(i => i.clip !== c.id); invalidate(); loadClips(); });
    m.querySelectorAll('[data-tmute]').forEach(b => b.onclick = () => set(() => { const t = p.tracks[+b.dataset.tmute]; t.mute = !t.mute; }));
    m.querySelectorAll('[data-tsolo]').forEach(b => b.onclick = () => set(() => { const t = p.tracks[+b.dataset.tsolo]; t.solo = !t.solo; }));
    m.querySelectorAll('[data-tvol]').forEach(r => { r.oninput = () => { r.nextElementSibling.textContent = Math.round(r.value * 100) + '%'; }; r.onchange = () => set(() => { p.tracks[+r.dataset.tvol].vol = +r.value; }); });
    const selIt = () => p.items.find(i => i.id === s.sel);
    const dup = m.querySelector('#bDup'); if (dup) dup.onclick = () => { const i = selIt(); const n = { ...i, id: uid('it'), at: i.at + Math.ceil(i.len / p.meter) * p.meter }; set(() => { p.items.push(n); s.sel = n.id; }); };
    const del = m.querySelector('#bDel'); if (del) del.onclick = () => set(() => { p.items = p.items.filter(i => i.id !== s.sel); s.sel = null; });
    const up = m.querySelector('#bUp'); if (up) up.onclick = () => set(() => { const i = selIt(); i.track = Math.max(0, i.track - 1); });
    const dn = m.querySelector('#bDn'); if (dn) dn.onclick = () => set(() => { const i = selIt(); i.track = Math.min(TRACKS - 1, i.track + 1); });
    const iv = m.querySelector('#bIVol'), vt = m.querySelector('#bVTxt');
    const setVol = v => { const i = selIt(); if (!i) return; i.vol = +Math.max(0, Math.min(2, v)).toFixed(2); invalidate(); rerender(); };
    if (iv) { iv.oninput = () => { vt.textContent = `${Math.round(iv.value * 100)}% · ${dB(+iv.value)} dB`; }; iv.onchange = () => setVol(+iv.value); }
    const vb = (id, fn) => { const b = m.querySelector(id); if (b) b.onclick = fn; };
    vb('#bVDn', () => setVol((selIt().vol ?? 1) / 1.189)); vb('#bVUp', () => setVol((selIt().vol ?? 1) * 1.189)); vb('#bV1', () => setVol(1)); /* steps of 1.5 dB */
    vb('#bFi', () => set(() => { const i = selIt(); i.fi = i.fi ? 0 : p.meter; })); vb('#bFo', () => set(() => { const i = selIt(); i.fo = i.fo ? 0 : p.meter; }));
    vb('#bLine', () => lineUp(selIt()));
    vb('#bNoRep', () => set(() => { const i = selIt(); i.len = Math.min(i.len, i.loopLen); i.loopLen = 0; }));
    vb('#bFull', () => set(() => { const i = selIt(), c = clipOfItem(i); i.off = 0; i.len = c ? c.beats : i.len; }));
    const bl = m.querySelector('#bBestLen'); if (bl) bl.onchange = () => { s.bestLen = +bl.value; };
    vb('#bBest', async () => { const i = selIt(), before = { off: i.off || 0, len: i.len }; s.busy = 'Listening for the best part'; rerender(); try { const r = await bestPart(i, s.bestLen || i.len); i.off = r.off; i.len = r.len; toast(`Using bars ${r.off / p.meter + 1}–${(r.off + r.len) / p.meter} of the clip: its strongest stretch.`, 7000, () => { Object.assign(i, before); invalidate(); rerender(); }); } catch (e) { console.error(e); toast('Could not listen to that clip: ' + esc(e.message || e), 6000); } finally { s.busy = null; invalidate(); rerender(); } });
    vb('#bSync', async () => { const i = selIt(); s.busy = 'Finding where it fits best'; rerender(); try { const r = await autoSync(i);
        const before = { at: i.at, off: i.off || 0, len: i.len, track: i.track }; i.at = r.at; i.off = r.off; i.len = r.len;
        // never on top of another clip on its own track: it moves to a free track if it has to
        const clash = tr => p.items.some(o => o !== i && o.track === tr && o.at < i.at + i.len - 1e-6 && i.at < o.at + o.len - 1e-6); if (clash(i.track)) { const free = [...Array(TRACKS).keys()].find(tr => !clash(tr)); if (free != null) i.track = free; }
        const undo = () => { const j = p.items.find(x => x.id === i.id); if (!j) return; Object.assign(j, before); invalidate(); rerender(); };
        toast(`Moved to bar ${i.at / p.meter + 1}${i.track !== before.track ? ` on ${esc(p.tracks[i.track].name)}` : ''}, using bars ${i.off / p.meter + 1}–${(i.off + i.len) / p.meter} of the clip: ${r.why}${r.match != null ? ` (chords match ${r.match}%, was ${r.was}%)` : ''}.`, 9000, undo);
      } catch (e) { console.error(e); toast('Auto-sync could not listen to the clips: ' + esc(e.message || e), 6000); } finally { s.busy = null; invalidate(); rerender(); } });
    // dragging clips on the timeline
    m.querySelectorAll('[data-item]').forEach(el => {
      el.onpointerdown = e => {
        const it = p.items.find(i => i.id === el.dataset.item); if (!it) return; s.sel = it.id; try { el.setPointerCapture(e.pointerId); } catch (x) { }
        const x0 = e.clientX, y0 = e.clientY, at0 = it.at, tr0 = it.track, off0 = it.off || 0, len0 = it.len, c = clipOfItem(it), cb = c ? c.beats : len0; let moved = false;
        const rx = e.clientX - el.getBoundingClientRect().left, edge = rx < 9 ? 'l' : rx > el.offsetWidth - 9 ? 'r' : null;
        el.onpointermove = ev => {
          const dx = ev.clientX - x0, dy = ev.clientY - y0; if (Math.abs(dx) + Math.abs(dy) > 4) moved = true; if (!moved) return;
          const q = ev.shiftKey ? 1 : p.meter, d = Math.round(dx / s.zoom / q) * q;
          if (edge === 'r') { const room = cb - off0, base = it.loopLen || Math.min(len0, room); it.len = Math.max(1, Math.min(base * 32, len0 + d)); it.loopLen = it.len > room + 1e-6 || (it.loopLen && it.len > it.loopLen) ? base : 0; el.style.width = Math.max(24, it.len * s.zoom - 2) + 'px'; return; }
          if (edge === 'l') { const dd = Math.max(-off0, Math.min(len0 - 1, d, -at0 + 1e9)); const d2 = Math.max(dd, -at0); it.at = at0 + d2; it.off = off0 + d2; it.len = len0 - d2; el.style.left = it.at * s.zoom + 'px'; el.style.width = Math.max(24, it.len * s.zoom - 2) + 'px'; return; }
          it.at = Math.max(0, Math.round((at0 + dx / s.zoom) / q) * q); it.track = Math.max(0, Math.min(TRACKS - 1, tr0 + Math.round(dy / 64)));
          el.style.left = it.at * s.zoom + 'px'; el.style.transform = `translateY(${(it.track - tr0) * 64}px)`;
        };
        el.onpointerup = () => { el.onpointermove = null; el.onpointerup = null; if (moved) invalidate(); rerender(); };
      };
    });
    m.querySelectorAll('[data-lane]').forEach(ln => { ln.ondragover = e => { if (e.dataTransfer.types.includes('text/sa-item')) { e.preventDefault(); ln.classList.add('drop'); } }; ln.ondragleave = () => ln.classList.remove('drop');
      ln.ondrop = e => { ln.classList.remove('drop'); const v = e.dataTransfer.getData('text/sa-item'); if (!v) return; e.preventDefault(); const r = ln.getBoundingClientRect(), beat = Math.max(0, (e.clientX - r.left) / s.zoom); drawerAdd(v, beat, +ln.dataset.lane); }; });
    const ph = m.querySelector('#bPh');
    Player.onFrame(t => { if (!s.playing) return; s.pos = t; ph.style.left = (t / spb()) * s.zoom + 'px'; }, 'builder');
    drawWaves(m);
  }
  // ---------- "Make a song": the clips laid out as a whole song ----------
  // The loudest, fullest clip is the chorus, the next the verse, quieter stretches open, bridge and close it; clips of
  // vocals go over the top where they fit. Undo puts the timeline back.
  async function makeSong() {
    const s = st(), p = s.proj, M = p.meter; const used = [...new Set(p.items.map(i => i.clip))].map(id => (s.clips || []).find(c => c.id === id)).filter(Boolean);
    if (!used.length) return; s.busy = 'Making a song'; rerender(); const before = snap();
    try {
      const info = []; for (const c of used) { const f = await feat(c), voc = /vocal|acap/i.test((c.label || '') + ' ' + c.name) || (c.tracks && c.tracks.length === 1 && c.tracks[0] === 'vocals'); const R = norm(f.rms); info.push({ c, f, voc, loud: R.reduce((a, b) => a + b, 0) / R.length * Math.max(...f.rms) }); }
      const beds = info.filter(x => !x.voc).sort((a, b) => b.loud - a.loud), vox = info.filter(x => x.voc); const main = beds[0] || info[0], second = beds[1] || main;
      const part = async (x, L, mode) => { const f = x.f, R = norm(f.rms), F = norm(f.flux), n = f.n, Lb = Math.min(L, Math.floor(n / M) * M || n); let best = 0, bs = mode === 'quiet' ? Infinity : -Infinity;
        for (let a = 0; a + Lb <= n; a += M) { let sc = 0; for (let j = a; j < a + Lb; j++) sc += R[j] + 0.35 * F[j]; sc /= Lb; if (mode === 'quiet' ? sc < bs && sc > 0.12 : sc > bs) { bs = sc; best = a; } } return { off: best, len: Lb }; };
      const plan = [['Intro', main, 4 * M, 'quiet', { fi: M }], ['Verse', second, 8 * M, 'loud'], ['Chorus', main, 8 * M, 'loud'], ['Verse', second, 8 * M, 'loud'], ['Chorus', main, 8 * M, 'loud'], ['Bridge', beds[2] || second, 4 * M, 'quiet'], ['Chorus', main, 8 * M, 'loud'], ['Outro', main, 4 * M, 'quiet', { fo: 2 * M }]];
      const items = []; let at = 0, marks = [];
      for (const [name, x, L, mode, extra] of plan) { const pt = await part(x, L, mode); /* a clip shorter than its section repeats to fill it (whole bars, so it stays on the beat) */ const fill = pt.len < L && pt.len >= M; items.push({ id: uid('it'), clip: x.c.id, track: 0, at, off: pt.off, len: fill ? L : pt.len, loopLen: fill ? pt.len : 0, vol: 1, ...(extra || {}) }); marks.push(`${name} ${at / M + 1}`); at += fill ? L : pt.len; }
      p.items = items; s.sel = null;
      // vocals: over each verse and chorus, the stretch of them that fits best
      for (const v of vox) for (const base of items.filter((_, k) => /Verse|Chorus/.test(plan[k][0]))) { const it = { id: uid('it'), clip: v.c.id, track: 1, at: base.at, off: 0, len: Math.min(base.len, v.f.n), vol: 1 }; p.items.push(it); const r = await autoSync(it); it.at = base.at; it.off = r.off; it.len = Math.min(r.len, base.len); placeFree(it); }
      invalidate(); rerender(); toast(`Made a ${Math.ceil(at / M)}-bar song: ${marks.join(' · ')}${vox.length ? ', with the vocals over the verses and choruses' : ''}.`, 10000, () => restoreTo((s.hist.push(before), before)));
    } catch (e) { console.error(e); toast('Could not make the song: ' + esc(e.message || e), 7000); } finally { s.busy = null; rerender(); }
  }
  // the Library drawer adds things here: a clip, a sample, a remix or a whole song (dropped on a lane, or after the rest)
  async function drawerAdd(v, at, track) {
    const [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)]; await loadClips(); await loadSources(); const s = st();
    if (k === 'clip') { const c = s.clips.find(x => x.id === id); if (c) addClip(c, track, at); return; }
    if (k === 'smp') return fromSample(id, at, track); if (k === 'rmx') return fromRemix(id, at, track);
    if (k === 'lib' || k === 'ref') { s.pick = { song: k === 'ref' ? 'ref:' + id : id, part: 'orig' }; return fromSong(at, track); }
  }
  /* the guided maker hands over clips cut from one song: a fresh song is laid out from them in one go */
  async function fromClips(list, name) {
    await loadClips(); const s = st(); if (s.playing) { Player.stop(); s.playing = false; }
    s.proj = newProj(); if (name) s.proj.name = name; s.sel = null; s.mix = null; s.hist = [snap()]; s.fut = [];
    list.forEach((c, i) => { const cc = (s.clips || []).find(x => x.id === c.id) || c; addClip(cc, Math.min(i, TRACKS - 1), 0); });
    await makeSong();
  }
  Sections.builder = { render, toggle: () => play(), history, undo, redo, save, drawerAdd, fromClips, makeSong, _add: addClip, _mix: renderMix };
})();
