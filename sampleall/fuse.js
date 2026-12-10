// fuse.js - Song Fuser: the beat of one song under the vocals of another (a mashup).
// The vocals are separated out, time-stretched to the beat's tempo (half or double time when closer), pitch-shifted to
// the shift whose chords fit the beat's chords best, and placed so the singing starts on a bar line of the beat.
'use strict';
(() => {
  const st = () => S.fuse || (S.fuse = { beat: null, voc: null, beatMode: 'inst', keyMode: 'auto', semis: 0, startBar: null, tempo: true, loop: true, vVol: 0, bVol: 0, duck: true, vocFrom: 'start', plan: null, result: null, busy: null, playing: null, nudge: 0 });
  const songs = () => S.refs.filter(r => r.analysis && r.buffer);
  const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const pcOf = (root, q) => { const iv = (Theory.QMAP[q] || Theory.QMAP['']).slice(0, 3); return iv.map(i => (root + i) % 12); };
  const minor = q => (q || '').startsWith('m') && !(q || '').startsWith('maj');
  const keyStr = k => Theory.keyName(k);

  // ---------- planning: tempo, start, key ----------
  // loudness of a buffer per beat of a song's grid (used for where vocals are and where the beat gets going)
  function beatEnergy(buf, q, nBeats) {
    const x0 = buf.getChannelData(0), x1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : x0, sr = buf.sampleRate, out = new Float32Array(nBeats);
    for (let b = 0; b < nBeats; b++) {
      const a = Math.max(0, Math.floor(Song.beatToSec(q, b) * sr)), e = Math.min(x0.length, Math.floor(Song.beatToSec(q, b + 1) * sr)); let s = 0, n = 0;
      for (let i = a; i < e; i += 16) { const v = (x0[i] + x1[i]) * 0.5; s += v * v; n++; } out[b] = n ? Math.sqrt(s / n) : 0;
    }
    return out;
  }
  const median = a => { const s = Array.from(a).filter(v => v > 0).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  function chordAt(q, b) { const c = q.chords.find(x => !x.nc && b >= x.b && b < x.b + x.l); return c || null; }
  // how well the vocal song's chords (shifted by `semis`) sit on the beat's chords while the voice is singing: 1 = same
  // chord, 0.6 = two shared notes, 0.25 = one, 0 = none
  function harmony(P, semis, startA) {
    const { qa, qb, m, vb, vThr, startB } = P; let sum = 0, n = 0;
    for (let bA = startA; bA < qa.lengthBeats; bA += 2) {
      const bB = startB + (bA - startA) / m; if (bB >= qb.lengthBeats) break; if (bB < 0) continue;
      if ((vb[Math.floor(bB)] || 0) < vThr) continue;
      const ca = chordAt(qa, bA + 0.5), cb = chordAt(qb, bB + 0.5 / m); if (!ca || !cb) continue;
      const A = pcOf(ca.root, ca.quality), B = pcOf((cb.root + semis + 12) % 12, cb.quality), shared = B.filter(p => A.includes(p)).length;
      sum += shared >= 3 ? 1 : shared === 2 ? 0.6 : shared === 1 ? 0.25 : 0; n++;
    }
    return n ? sum / n : null;
  }
  function keyFit(ka, kb, semis) {
    const t = (kb.tonic + semis + 12) % 12, relA = ka.mode === 'major' ? ka.tonic : (ka.tonic + 3) % 12, relB = kb.mode === 'major' ? t : (t + 3) % 12;
    if (relA === relB) return 1; const d = (relA - relB + 12) % 12; return d === 7 || d === 5 ? 0.5 : 0;
  }
  function plan(A, B, s) {
    const qa = Song.seq(A), qb = Song.seq(B), ma = qa.meter || 4, mb = qb.meter || 4;
    let m = 1; if (s.tempo) { let best = Infinity; for (const k of [0.5, 1, 2]) { const d = Math.abs(Math.log(qa.bpm / (qb.bpm * k))); if (d < best) { best = d; m = k; } } } else m = qa.bpm / qb.bpm;
    const F = s.tempo ? m * qb.bpm / qa.bpm : 1;
    // where the singing starts: the first bar with clear voice in it
    const nbB = Math.floor(qb.lengthBeats), vb = beatEnergy(B.acapBuf, qb, nbB), vMed = median(vb), vThr = vMed * 0.35;
    let entryBar = 0; for (let b = 0; b + mb <= nbB; b += mb) { let e = 0; for (let k = 0; k < mb; k++) e += vb[b + k]; if (e / mb > vMed * 0.5) { entryBar = b / mb; break; } }
    /* the best part of the singing: the 8 bars where the voice is strongest and most continuous (usually the chorus) */
    let bestVocBar = entryBar; { let best = -1; const W = 8 * mb; for (let b = 0; b + W <= nbB; b += mb) { let e = 0, on = 0; for (let k = 0; k < W; k++) { e += vb[b + k]; if (vb[b + k] > vThr) on++; } const sc = (e / W) * (0.4 + 0.6 * on / W); if (sc > best) { best = sc; bestVocBar = b / mb; } } }
    const startB = (s.vocFrom === 'best' ? bestVocBar : entryBar) * mb;
    // where the beat gets going: the first bar at least half as loud as its typical bar
    const beatBuf = s.beatMode === 'full' ? A.buffer : A.instBuf, nbA = Math.floor(qa.lengthBeats), ea = beatEnergy(beatBuf, qa, nbA), eMed = median(ea);
    let autoBar = 0; for (let b = 0; b + ma <= nbA; b += ma) { let e = 0; for (let k = 0; k < ma; k++) e += ea[b + k]; if (e / ma > eMed * 0.6) { autoBar = b / ma; break; } }
    const P = { qa, qb, m, F, vb, vThr, startB, entryBar, bestVocBar, ma, mb, beatBar: autoBar };
    /* where the voice goes in: every bar from where the beat gets going to 8 bars later, with every key shift, scored
       together on how the chords fit; a later start costs a little, so it only moves when the fit is clearly better */
    const scoreOf = (bar, k) => { const h = harmony(P, k, bar * ma), kf = keyFit(qa.key, qb.key, k); return (h == null ? 0.4 * kf : h + 0.15 * kf) - 0.025 * Math.abs(k) - 0.012 * (bar - autoBar); };
    let bestBar = autoBar; if (s.keyMode !== 'manual') { let best = -Infinity; const maxBar = Math.max(autoBar, Math.floor(qa.lengthBeats / ma) - 4); for (let bar = autoBar; bar <= Math.min(autoBar + 8, maxBar); bar++) for (const k of (s.keyMode === 'keep' ? [0] : [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5])) { const sc = scoreOf(bar, k); if (sc > best) { best = sc; bestBar = bar; } } }
    P.autoBar = bestBar;
    const startBar = s.startBar != null ? s.startBar : bestBar, startA = startBar * ma + (s.nudge || 0);
    // every shift from -6 to +5 semitones: chords fitting the beat count most, the keys agreeing helps, big shifts cost
    // (the voice starts to sound unnatural past about 3-4 semitones)
    const cands = []; for (let k = -6; k <= 5; k++) { const h = harmony(P, k, startA), kf = keyFit(qa.key, qb.key, k); cands.push({ semis: k, harmony: h, keyFit: kf, score: (h == null ? 0.4 * kf : h + 0.15 * kf) - 0.025 * Math.abs(k) }); }
    cands.sort((a, b) => b.score - a.score);
    const semis = s.keyMode === 'auto' ? cands[0].semis : s.keyMode === 'keep' ? 0 : s.semis;
    Object.assign(P, { warp: !!(s.tempo && (qa.tm || qb.tm)), startBar, startA, semis, cands, harmonyNow: harmony(P, semis, startA), harmonyNone: harmony(P, 0, startA) });
    return P;
  }

  /* before fusing: the shift the keys suggest (the chords refine it once the vocals are separated) */
  function keyGuess(A, B) { const qa = Song.seq(A), qb = Song.seq(B); let best = { semis: 0, sc: -1 }; for (let k = -6; k <= 5; k++) { const sc = keyFit(qa.key, qb.key, k) - 0.03 * Math.abs(k); if (sc > best.sc) best = { semis: k, sc }; } return best.semis; }
  /* ten seconds of the vocal song from where its singing gets going, at its own pitch or moved by `semis` */
  async function keyPreview(B, semis) {
    const sr = B.buffer.sampleRate, q = Song.seq(B), t0 = Math.min(Math.max(0, B.buffer.duration - 10), q && q.bpm ? Song.beatToSec(q, Math.min(q.lengthBeats - 1, 16 * (q.meter || 4))) : B.buffer.duration * 0.3), a = Math.round(t0 * sr), n = Math.min(Math.round(10 * sr), B.buffer.length - a);
    let chs = [0, 1].map(c => B.buffer.getChannelData(Math.min(c, B.buffer.numberOfChannels - 1)).slice(a, a + n));
    if (semis) { const Pf = Math.pow(2, semis / 12); chs = await Work.stretch(chs, Pf, sr); chs = chs.map(x => DSP2.resampleLinear(x, n)); }
    const b = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr }); b.copyToChannel(chs[0], 0); b.copyToChannel(chs[1], 1); return b;
  }

  // ---------- rendering ----------
  let vocCache = null; // stretched/shifted vocals, kept while only the mix changes
  async function shapedVocals(B, P, sr) {
    const key = [B.id, B.instFrom, P.F.toFixed(5), P.semis, sr, P.warp ? [P.startA, P.startB, P.m].join(',') : ''].join('|'); if (vocCache && vocCache.key === key) return vocCache.chs;
    const src = B.acapBuf; let chs = [0, 1].map(c => src.getChannelData(Math.min(c, src.numberOfChannels - 1)).slice());
    if (src.sampleRate !== sr) chs = chs.map(x => DSP2.resampleLinear(x, Math.round(x.length * sr / src.sampleRate)));
    const Pf = Math.pow(2, P.semis / 12), total = P.F * Pf, len = Math.round(chs[0].length * P.F);
    /* either song drifts in tempo: every beat of the voice is placed on its beat of the backing track (one continuous
       time-warp, pitch kept), so the singing stays on the beat to the end; the result is already on the mix's timeline */
    if (P.warp) {
      const A = [], dur = chs[0].length / sr; let lastO = 0, lastI = 0;
      for (let bB = Math.floor(P.startB) - 2; bB <= P.qb.lengthBeats + 1; bB++) { const o = Song.beatToSec(P.qa, P.startA + (bB - P.startB) * P.m), i = Song.beatToSec(P.qb, bB); if (o < 0 || i < 0 || i > dur || o <= lastO + 1e-3 || i <= lastI + 1e-3) continue; A.push([o * sr * Pf, i * sr]); lastO = o; lastI = i; }
      if (A.length >= 4) {
        const sp = (A[A.length - 1][0] - A[A.length - 2][0]) / Math.max(1, A[A.length - 1][1] - A[A.length - 2][1]); A.push([A[A.length - 1][0] + (dur * sr - A[A.length - 1][1]) * sp, dur * sr]);
        let w = await Work.warp(chs, A, sr); if (Math.abs(Pf - 1) > 1e-4) w = w.map(x => DSP2.resampleLinear(x, Math.max(1, Math.round(x.length / Pf))));
        w.abs = true; vocCache = { key, chs: w }; return w;
      }
    }
    if (Math.abs(total - 1) > 1e-3) chs = await Work.stretch(chs, total, sr);
    if (Math.abs(Pf - 1) > 1e-4) chs = chs.map(x => DSP2.resampleLinear(x, len));
    vocCache = { key, chs }; return chs;
  }
  const rmsOf = (chs, a = 0, b = chs[0].length) => { let s = 0, n = 0; for (let i = a; i < b; i += 32) { const v = (chs[0][i] + chs[1][i]) * 0.5; if (Math.abs(v) > 1e-4) { s += v * v; n++; } } return n ? Math.sqrt(s / n) : 0; };
  async function render(A, B, P, s) {
    const beatBuf = s.beatMode === 'full' ? A.buffer : A.instBuf, sr = beatBuf.sampleRate;
    const beat = [0, 1].map(c => beatBuf.getChannelData(Math.min(c, beatBuf.numberOfChannels - 1)));
    const voc = await shapedVocals(B, P, sr);
    // the vocal moment that starts the singing lands on the chosen bar of the beat (a warped voice is already in place)
    const tA = Song.beatToSec(P.qa, P.startA), tB = voc.abs ? tA : Song.beatToSec(P.qb, P.startB) * P.F, off = voc.abs ? 0 : Math.round((tA - tB) * sr);
    // voice from shortly before its entry (breaths, pickups) to the end
    const vFrom = Math.max(0, Math.round((tB - 0.6 * (Song.beatToSec(P.qa, P.startA + 1) - tA)) * sr)), vEnd = voc[0].length;
    const lastVoice = (() => { for (let i = vEnd - 1; i > vFrom; i -= 256) if (Math.abs(voc[0][i]) + Math.abs(voc[1][i]) > 0.01) return i; return vEnd; })();
    let n = beat[0].length; const needed = off + lastVoice + Math.round(1.5 * sr);
    // loop whole bars of the beat (from the bar the vocals start on) when the vocals run longer than the beat
    const lastBars = Math.max(0, Math.floor((Song.secToBeat(P.qa, beat[0].length / sr) - P.startA) / P.ma)), loopA = Math.round(tA * sr), loopB = Math.round(Song.beatToSec(P.qa, P.startA + lastBars * P.ma) * sr);
    if (s.loop && needed > n && loopB - loopA > sr) n = needed;
    const out = [new Float32Array(n), new Float32Array(n)];
    const looping = n > beat[0].length && loopB > loopA;
    for (let c = 0; c < 2; c++) {
      const o = out[c], x = beat[c];
      if (!looping) { o.set(x.subarray(0, Math.min(n, x.length))); continue; }
      o.set(x.subarray(0, loopB));
      // each repeat starts at the loop's first bar, cross-faded over 20 ms with what followed the loop's end
      const L = loopB - loopA, xf = Math.round(0.02 * sr);
      for (let i = loopB; i < n; i++) { const k = (i - loopB) % L, a = x[loopA + k]; o[i] = k < xf ? a * (k / xf) + (x[loopB + k] || 0) * (1 - k / xf) : a; }
    }
    // levels: the voice sits a little above the beat, then the user's trims
    const vr = rmsOf(voc, vFrom), br = rmsOf(out, Math.max(0, off + vFrom), Math.min(n, off + lastVoice)) || rmsOf(out);
    const vg = (vr > 0 ? (br * 1.12) / vr : 1) * Math.pow(10, s.vVol / 20), bg = Math.pow(10, s.bVol / 20);
    // a gentle duck of the beat while the voice is there (about 3 dB), smoothed so it breathes rather than pumps
    let duck = null;
    if (s.duck) { duck = new Float32Array(n); const w = Math.round(0.05 * sr); let env = 0; const a = Math.exp(-1 / (0.12 * sr)); for (let i = 0; i < n; i++) { const j = i - off; const v = j >= vFrom && j < vEnd ? Math.abs(voc[0][j] + voc[1][j]) * 0.5 * vg : 0; env = Math.max(v, env * a); duck[i] = env; } const ref = Math.max(1e-4, vr * vg * 1.4); for (let i = 0; i < n; i++) duck[i] = 1 - 0.29 * Math.min(1, duck[i] / ref); }
    let peak = 0;
    for (let c = 0; c < 2; c++) { const o = out[c], v = voc[c]; for (let i = 0; i < n; i++) { const j = i - off; let y = o[i] * bg * (duck ? duck[i] : 1); if (j >= vFrom && j < vEnd) y += v[j] * vg; o[i] = y; const ay = Math.abs(y); if (ay > peak) peak = ay; } }
    // keep it out of clipping: scale to -1 dBFS, with a soft knee for the rare loud peaks
    const target = 0.89, g = peak > 0 ? Math.min(1.6, target / Math.max(peak * 0.85, 1e-6)) : 1;
    for (let c = 0; c < 2; c++) { const o = out[c]; for (let i = 0; i < n; i++) { let y = o[i] * g; if (Math.abs(y) > 0.8) y = Math.sign(y) * (0.8 + 0.2 * Math.tanh((Math.abs(y) - 0.8) / 0.2)); o[i] = y; } }
    const buf = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: sr }); buf.copyToChannel(out[0], 0); buf.copyToChannel(out[1], 1);
    return { buf, vocalsAt: (off + vFrom) / sr, looped: looping };
  }

  // ---------- running it ----------
  async function fuse(m) {
    const s = st(), A = S.refs.find(r => r.id === s.beat), B = S.refs.find(r => r.id === s.voc);
    if (!A || !B || A === B) return;
    s.busy = 'Separating'; s.result = null; rerender(m);
    try {
      const stage = (msg) => { s.busy = msg; const el = document.getElementById('fuStage'); if (el) el.textContent = msg; };
      if (s.beatMode === 'inst') { stage(`Taking the vocals out of ${A.name}`); await Sections.studio.ensureStems(A); }
      stage(`Taking the vocals out of ${B.name}`); await Sections.studio.ensureStems(B);
      if (!B.acapBuf) throw new Error('no vocals were found in ' + B.name);
      stage('Matching tempo, key and bars'); await new Promise(r => setTimeout(r, 30));
      s.plan = plan(A, B, s); if (s.startBar == null) s.startBar = s.plan.startBar;
      stage('Mixing'); await new Promise(r => setTimeout(r, 30));
      s.result = await render(A, B, s.plan, s); s.from = { a: A.id, b: B.id, instA: A.instFrom, instB: B.instFrom };
      setStatus('Fused', 1);
    } catch (e) { console.error(e); toast('Fusing failed: ' + esc(e.message || e), 7000); }
    s.busy = null; rerender(m);
  }
  // after a change to the start, key or levels: re-plan and re-mix without separating again
  let remixT = 0;
  function remixSoon(m) { clearTimeout(remixT); remixT = setTimeout(async () => { const s = st(), A = S.refs.find(r => r.id === s.beat), B = S.refs.find(r => r.id === s.voc); if (!s.result || !A || !B || !B.acapBuf) return; const was = s.playing && Player.playing, at = Player.pos(); s.plan = plan(A, B, s); s.result = await render(A, B, s.plan, s); rerender(m); if (was) { s.playing = 'mix'; Player.play([{ buf: s.result.buf }], { from: Math.min(at, s.result.buf.duration - 0.5), onEnd: () => { s.playing = null; rerender(m); } }); } }, 120); }

  // ---------- page ----------
  function rerender(m) { if (S.section === 'fuse') renderPage(m || document.getElementById('main')); }
  // ---------- everything in your library can go in: songs not open yet, clips, samples and remixes ----------
  // (each is opened as a song for this session, analysed like any song, without being added to your Songs)
  async function loadLib() { const s = st(); s.libAt = S.clipsChanged || 0; const [songs0, clips, samples, remixes] = await Promise.all(['song', 'clip', 'sample', 'remix'].map(k => Store.listItems(k)));
    s.lib = { songs: songs0, clips: clips.filter(c => (c.duration || 0) >= 3), samples: samples.filter(c => (c.duration || 0) >= 3), remixes }; if (S.section === 'fuse') rerender(); }
  const libFresh = () => { const s = st(); if ((!s.lib || s.libAt !== (S.clipsChanged || 0)) && !s.libL) { s.libL = 1; loadLib().finally(() => { s.libL = 0; }); } };
  function libOpts() {
    const L = st().lib; if (!L) return ''; const open = songs(), nm = x => esc(x.name.replace(/\.[^.]+$/, ''));
    const g = (label, k, list, extra) => list.length ? `<optgroup label="${label}">${list.map(x => `<option value="${k}:${x.id}">${nm(x)}${extra ? extra(x) : ''}</option>`).join('')}</optgroup>` : '';
    return g('Songs in your library', 'lib', L.songs.filter(x => !open.some(r => r.hash && r.hash === x.hash)))
      + g('Your clips', 'clip', L.clips.filter(x => !open.some(r => r.fromItem === x.id)), x => ` · ${fmtSec(x.duration || 0)}${x.label ? ' · ' + esc(x.label) : ''}`)
      + g('Your samples', 'smp', L.samples.filter(x => !open.some(r => r.fromItem === x.id)), x => ` · ${fmtSec(x.duration || 0)}`)
      + g('Your remixes', 'rmx', L.remixes.filter(x => !open.some(r => r.fromItem === x.id)));
  }
  async function bringIn(v) {
    const s = st(), [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)], prev = S.ref;
    if (k === 'lib') { const it = await Store.getItem(id); await Library.openSong(id, true); let r; for (let i = 0; i < 1200 && !(r = S.refs.find(x => x.hash === it.hash && x.analysis)); i++) { if (S.refs.some(x => x.hash === it.hash && x.failed)) break; await sleep(250); } return r ? r.id : null; }
    const it = await Store.getItem(id); if (!it) return null; let buf;
    if (k === 'rmx') { const a = JSON.parse(JSON.stringify(it.arrangement)); buf = await Inst.render(a, { tail: 1, progress: p => setStatus('Rendering ' + it.name, p) }); if (typeof Remix !== 'undefined' && Remix.withOriginal) buf = Remix.level(await Remix.withOriginal(a, buf)); }
    else { const blob = await Store.getBlob(id); if (!blob) { toast('The audio of this item is missing on this device.'); return null; } buf = await AC().decodeAudioData(await blob.arrayBuffer()); }
    const r = { name: it.name, buffer: buf, hash: 'item:' + id, fromItem: id, info: { format: k === 'clip' ? 'Clip' : k === 'smp' ? 'Sample' : 'Remix', size: 0 }, source: 'clip' };
    await addReference(r); for (let i = 0; i < 1200 && !r.analysis && !r.failed; i++) await sleep(250);
    if (prev && S.ref !== prev && typeof activate === 'function') activate(prev); /* the song you had open stays the open song */
    return r.analysis ? r.id : null;
  }
  async function pickFrom(k, v, m) {
    const s = st(); if (!/^(lib|clip|smp|rmx):/.test(v)) { s[k] = v; s.result = null; s.plan = null; s.startBar = null; s.nudge = 0; rerender(m); return; }
    s.busy = 'Opening it'; rerender(m); let id = null; try { id = await bringIn(v); } finally { s.busy = null; }
    if (!id) { toast('That one could not be opened for a mashup.'); rerender(m); return; }
    s[k] = id; s.result = null; s.plan = null; s.startBar = null; s.nudge = 0; libFresh(); rerender(m);
  }
  function songOpts(sel, other) { return `<optgroup label="Open now">${songs().map(r => `<option value="${r.id}" ${r.id === sel ? 'selected' : ''} ${r.id === other ? 'disabled' : ''}>${esc(r.name.replace(/\.[^.]+$/, ''))}${r.source === 'demo' ? ' (example)' : r.fromItem ? ' (from your library)' : ''}</option>`).join('')}</optgroup>${libOpts()}`; }
  function renderPage(m) {
    const s = st(), list = songs(); libFresh();
    if (!s.beat || !list.find(r => r.id === s.beat)) s.beat = (list[0] || {}).id || null;
    if (!s.voc || !list.find(r => r.id === s.voc) || s.voc === s.beat) s.voc = (list.find(r => r.id !== s.beat) || {}).id || null;
    if (s.result && s.from && (s.from.a !== s.beat || s.from.b !== s.voc)) { s.result = null; s.plan = null; s.startBar = null; }
    const A = S.refs.find(r => r.id === s.beat), B = S.refs.find(r => r.id === s.voc), ai = Sections.studio.aiOK();
    if (list.length < 2) {
      m.innerHTML = `<div class="stack"><div class="card stack"><h2>Song Fuser</h2><p class="muted">Put the vocals of one song over the beat of another. Add at least two songs first: they appear here once they have been analysed.</p><div class="row"><label class="btn primary" for="addIn">Add a song</label>${libOpts() ? `<select id="fuLibIn" aria-label="Bring in from My Library"><option value="">…or use one from My Library (songs, clips, samples, remixes)</option>${libOpts()}</select>` : ''}<span class="small muted">${list.length} of 2 songs ready${S.refs.some(r => !r.analysis && !r.failed) ? ' · analysing…' : ''}</span></div></div></div>`;
      const li = m.querySelector('#fuLibIn'); if (li) li.onchange = async e => { const v = e.target.value; if (!v) return; li.disabled = true; const sp = m.querySelector('.small.muted'); if (sp) sp.textContent = 'Opening it and finding its tempo and key…'; const id = await bringIn(v); if (!id) toast('That one could not be opened for a mashup.'); libFresh(); rerender(m); };
      return;
    }
    const qa = Song.seq(A), qb = Song.seq(B), P = s.plan, res = s.result, busy = !!s.busy;
    const tempoTxt = (() => { const mm = s.tempo ? [0.5, 1, 2].reduce((b, k) => Math.abs(Math.log(qa.bpm / (qb.bpm * k))) < Math.abs(Math.log(qa.bpm / (qb.bpm * b))) ? k : b, 1) : 1, f = s.tempo ? mm * qb.bpm / qa.bpm : 1, pct = Math.round((1 / f - 1) * 100); return { mm, f, pct }; })();
    const warnTempo = Math.abs(tempoTxt.pct) > 25;
    m.innerHTML = `<div class="stack">
      <div class="card stack">
        <div class="row between"><h2>Song Fuser</h2><span class="small muted">Beat of one song, vocals of another</span></div>
        <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))">
          <div class="stack tight" style="min-width:0"><h3>Beat from</h3><select id="fuBeat" style="width:100%;min-width:0;max-width:100%">${songOpts(s.beat, s.voc)}</select><span class="small muted mono">${qa.bpm} BPM · ${esc(keyStr(qa.key))}</span>
            <div class="seg"><button data-bm="inst" class="${s.beatMode === 'inst' ? 'on' : ''}">Without its vocals</button><button data-bm="full" class="${s.beatMode === 'full' ? 'on' : ''}">Whole song</button></div></div>
          <div class="stack tight" style="min-width:0"><h3>Vocals from</h3><select id="fuVoc" style="width:100%;min-width:0;max-width:100%">${songOpts(s.voc, s.beat)}</select><span class="small muted mono">${qb.bpm} BPM · ${esc(keyStr(qb.key))}</span>
            <button id="fuSwap" class="ghost" style="align-self:flex-start">⇅ Swap songs</button></div>
        </div>
        <div class="stack tight small">
          <label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="fuTempo" ${s.tempo ? 'checked' : ''}> <span>Match tempo${s.tempo ? `: vocals ${tempoTxt.pct === 0 ? 'already fit' : `${tempoTxt.pct > 0 ? 'sped up' : 'slowed down'} ${Math.abs(tempoTxt.pct)}% (${qb.bpm} → ${+(qb.bpm / tempoTxt.f).toFixed(1)} BPM)`}${tempoTxt.mm === 2 ? `, each vocal beat lasting two beats of the ${qa.bpm} BPM beat (half-time feel)` : tempoTxt.mm === 0.5 ? `, two vocal beats to each beat of the ${qa.bpm} BPM beat (double-time feel)` : ''}` : ''}</span></label>
          ${warnTempo && s.tempo ? `<span class="small" style="color:var(--warn)">That is a big tempo change; the voice will sound ${tempoTxt.pct > 0 ? 'rushed' : 'dragged'}. Songs within about 15% of each other fuse best.</span>` : ''}
          <label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="fuLoop" ${s.loop ? 'checked' : ''}> <span>Loop the beat if the vocals run longer</span></label>
          <div class="row"><span class="muted">Vocals start at</span><div class="seg"><button data-vf="start" class="${s.vocFrom !== 'best' ? 'on' : ''}">Their beginning</button><button data-vf="best" class="${s.vocFrom === 'best' ? 'on' : ''}">The best part</button></div></div>
        </div>
        ${!res && !busy ? (() => { const g = keyGuess(A, B); return `<div class="row small"><span class="muted">Key: ${g ? `the vocals will probably move <b>${g > 0 ? 'up' : 'down'} ${Math.abs(g)}</b> semitone${Math.abs(g) > 1 ? 's' : ''} (${esc(keyStr(qb.key))} → ${esc(keyStr({ tonic: (qb.key.tonic + g + 12) % 12, mode: qb.key.mode }))})` : `the keys already agree (${esc(keyStr(qb.key))})`}</span>${g ? `<button data-kp="0">▶ As it is</button><button data-kp="${g}">▶ Moved</button>` : ''}</div>`; })() : ''}
        <div class="row"><button class="primary big" id="fuGo" ${busy ? 'disabled' : ''}>${busy ? 'Working…' : res ? 'Fuse again' : 'Fuse songs'}</button><span class="small muted" id="fuStage">${busy ? esc(s.busy) : ''}</span></div>
        <p class="small muted">${ai ? 'Vocals are separated with the trained model (HTDemucs) on this device; it takes about as long as each song on a laptop the first time, then it is instant.' : 'This device can\'t run the trained separator, so the quick split is used: expect some of the beat song\'s singing to remain and some backing music in the vocals. On a computer with Chrome or Edge the trained model separates far more cleanly.'} Use songs you own or have the rights to.</p>
      </div>
      ${res && P ? resultHtml(s, P, res, qa, qb) : ''}
    </div>`;
    wire(m);
  }
  function resultHtml(s, P, res, qa, qb) {
    const pct = v => v == null ? '—' : Math.round(v * 100) + '%', key2 = { tonic: (qb.key.tonic + P.semis + 12) % 12, mode: qb.key.mode };
    const top = P.cands.slice(0, 4).map(c => `<button data-semis="${c.semis}" class="chip ${c.semis === P.semis && s.keyMode !== 'auto' ? 'on' : ''}">${c.semis > 0 ? '+' : ''}${c.semis} · ${pct(c.harmony)}</button>`).join('');
    const btn = (k, l) => `<button data-fplay="${k}" class="${s.playing === k && Player.playing ? 'on' : ''}">${s.playing === k && Player.playing ? 'Stop' : l}</button>`;
    return `<div class="card stack">
      <div class="row between"><h2>Your fusion</h2><span class="pill mono">${fmtSec(res.buf.duration)}${res.looped ? ' · beat looped' : ''}</span></div>
      <div class="row">${btn('mix', 'Play fusion')}${btn('voc', 'Vocals only')}${btn('beat', 'Beat only')}${btn('orig', 'Before: vocals as they were')}</div>
      <div class="statrow">
        <div class="stat"><b class="mono">${qa.bpm}</b><span>BPM, from the beat</span></div>
        <div class="stat"><b>${esc(keyStr(key2))}</b><span>vocals ${P.semis ? `moved ${P.semis > 0 ? 'up' : 'down'} ${Math.abs(P.semis)} semitone${Math.abs(P.semis) > 1 ? 's' : ''} from ${esc(keyStr(qb.key))}` : `kept in ${esc(keyStr(qb.key))}`}</span></div>
        <div class="stat"><b class="mono">${pct(P.harmonyNow)}</b><span>chords fit${P.harmonyNone != null && P.semis ? ` (was ${pct(P.harmonyNone)})` : ''}</span></div>
        <div class="stat"><b class="mono">bar ${P.startBar + 1}</b><span>singing starts at ${fmtSec(res.vocalsAt)}</span></div>
      </div>
      <div class="stack tight"><h3>Key</h3>
        <div class="row"><div class="seg"><button data-km="auto" class="${s.keyMode === 'auto' ? 'on' : ''}">Best fit</button><button data-km="keep" class="${s.keyMode === 'keep' ? 'on' : ''}">Original key</button><button data-km="manual" class="${s.keyMode === 'manual' ? 'on' : ''}">Manual</button></div>
        ${s.keyMode === 'manual' ? `<button data-sd="-1" class="icon" aria-label="Down a semitone">−</button><span class="mono">${P.semis > 0 ? '+' : ''}${P.semis}</span><button data-sd="1" class="icon" aria-label="Up a semitone">+</button>` : ''}</div>
        <div class="chips"><span class="small muted">Best shifts (chord fit):</span>${top}</div>
        <p class="small muted hint">Every shift from −6 to +5 semitones is tried against the beat's chords while the voice sings; small shifts are preferred because a voice moved more than 3 or 4 semitones starts to sound unnatural.</p></div>
      <div class="stack tight"><h3>Start</h3>
        <div class="row"><button data-bar="-1" aria-label="Bar earlier">◀ Bar</button><span class="mono">Vocals enter at bar ${P.startBar + 1}</span><button data-bar="1" aria-label="Bar later">Bar ▶</button>${P.startBar !== P.autoBar || s.nudge ? '<button data-bar="auto" class="ghost">Back to auto</button>' : ''}</div>
        <div class="row small"><span class="muted">Nudge</span><button data-nudge="-1" aria-label="One beat earlier">◀ Beat</button><span class="mono">${s.nudge ? (s.nudge > 0 ? '+' : '') + s.nudge + ' beat' + (Math.abs(s.nudge) > 1 ? 's' : '') : 'on the bar'}</span><button data-nudge="1" aria-label="One beat later">Beat ▶</button></div>
        <p class="small muted">Singing in ${esc(qb.name || '')} starts in its bar ${P.entryBar + 1}; it is placed on a bar line of the beat. Moving it by 4 bars keeps the phrases lined up with the beat's sections. If the singing feels a beat early or late (it happens when the app misjudges where a bar starts in a sparse song), nudge it by single beats.</p></div>
      <div class="stack tight"><h3>Mix</h3>
        <div class="slider"><label for="fuV">Vocals</label><input type="range" id="fuV" min="-12" max="12" step="1" value="${s.vVol}"><output>${s.vVol > 0 ? '+' : ''}${s.vVol} dB</output></div>
        <div class="slider"><label for="fuB">Beat</label><input type="range" id="fuB" min="-12" max="12" step="1" value="${s.bVol}"><output>${s.bVol > 0 ? '+' : ''}${s.bVol} dB</output></div>
        <label class="small" style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="fuDuck" ${s.duck ? 'checked' : ''}> <span>Turn the beat down slightly while the voice sings</span></label></div>
      <div class="row"><button data-fsave="wav">Save WAV</button><button data-fsave="mp3">Save MP3</button><button class="primary" id="fuAdd">Add as a song</button><button id="fuSamp">Sample it</button></div>
      <p class="small muted hint">"Add as a song" puts the fusion in My Library, so the Piano Teacher, Remix Lab and Sampler can use it like any song.</p>
    </div>`;
  }
  function wire(m) {
    const s = st(), $m = q => m.querySelector(q);
    const set = (k, v, redoAll) => { s[k] = v; if (redoAll) { s.result = null; s.plan = null; s.startBar = null; s.nudge = 0; } rerender(m); };
    if ($m('#fuBeat')) $m('#fuBeat').onchange = e => pickFrom('beat', e.target.value, m);
    if ($m('#fuVoc')) $m('#fuVoc').onchange = e => pickFrom('voc', e.target.value, m);
    if ($m('#fuSwap')) $m('#fuSwap').onclick = () => { const a = s.beat; s.beat = s.voc; s.voc = a; s.result = null; s.plan = null; s.startBar = null; rerender(m); };
    m.querySelectorAll('[data-bm]').forEach(b => b.onclick = () => { s.beatMode = b.dataset.bm; if (s.result) { s.startBar = null; remixAll(m); } else rerender(m); });
    if ($m('#fuTempo')) $m('#fuTempo').onchange = e => { s.tempo = e.target.checked; if (s.result) remixAll(m); else rerender(m); };
    if ($m('#fuLoop')) $m('#fuLoop').onchange = e => { s.loop = e.target.checked; if (s.result) remixSoon(m); };
    if ($m('#fuGo')) $m('#fuGo').onclick = () => fuse(m);
    m.querySelectorAll('[data-vf]').forEach(b => b.onclick = () => { s.vocFrom = b.dataset.vf; s.startBar = null; s.nudge = 0; if (s.result) remixSoon(m); else rerender(m); });
    m.querySelectorAll('[data-kp]').forEach(b => b.onclick = async () => { const B = S.refs.find(r => r.id === s.voc), k = +b.dataset.kp; if (Player.playing && s.playing === 'kp' + k) { Player.stop(); s.playing = null; return rerender(m); } b.textContent = '…'; const buf = await keyPreview(B, k); s.playing = 'kp' + k; Player.play([{ buf }], { from: 0, onEnd: () => { s.playing = null; rerender(m); } }); b.textContent = '■ Stop'; });
    m.querySelectorAll('[data-km]').forEach(b => b.onclick = () => { s.keyMode = b.dataset.km; if (s.keyMode === 'manual' && s.plan) s.semis = s.plan.semis; remixSoon(m); });
    m.querySelectorAll('[data-sd]').forEach(b => b.onclick = () => { s.semis = Math.max(-6, Math.min(6, (s.plan ? s.plan.semis : 0) + +b.dataset.sd)); remixSoon(m); });
    m.querySelectorAll('[data-semis]').forEach(b => b.onclick = () => { s.keyMode = 'manual'; s.semis = +b.dataset.semis; remixSoon(m); });
    m.querySelectorAll('[data-bar]').forEach(b => b.onclick = () => { if (!s.plan) return; if (b.dataset.bar === 'auto') { s.startBar = s.plan.autoBar; s.nudge = 0; } else s.startBar = Math.max(0, s.plan.startBar + +b.dataset.bar); remixSoon(m); });
    m.querySelectorAll('[data-nudge]').forEach(b => b.onclick = () => { if (!s.plan) return; s.nudge = Math.max(-3, Math.min(3, (s.nudge || 0) + +b.dataset.nudge)); remixSoon(m); });
    const sl = (id, k) => { const el = $m(id); if (el) el.oninput = e => { s[k] = +e.target.value; const o = el.parentElement.querySelector('output'); if (o) o.textContent = `${s[k] > 0 ? '+' : ''}${s[k]} dB`; remixSoon(m); }; };
    sl('#fuV', 'vVol'); sl('#fuB', 'bVol');
    if ($m('#fuDuck')) $m('#fuDuck').onchange = e => { s.duck = e.target.checked; remixSoon(m); };
    m.querySelectorAll('[data-fplay]').forEach(b => b.onclick = async () => {
      const k = b.dataset.fplay, A = S.refs.find(r => r.id === s.beat), B = S.refs.find(r => r.id === s.voc);
      if (Player.playing && s.playing === k) { Player.stop(); s.playing = null; rerender(m); return; }
      let buf = s.result.buf;
      if (k === 'voc') { const chs = await shapedVocals(B, s.plan, buf.sampleRate); buf = new AudioBuffer({ numberOfChannels: 2, length: chs[0].length, sampleRate: buf.sampleRate }); buf.copyToChannel(chs[0], 0); buf.copyToChannel(chs[1], 1); }
      if (k === 'beat') buf = s.beatMode === 'full' ? A.buffer : A.instBuf;
      let from = k === 'voc' && s.result && vocCache && vocCache.chs.abs ? Math.max(0, s.result.vocalsAt - 0.3) : 0; if (k === 'orig') { buf = B.acapBuf; from = Math.max(0, Song.beatToSec(s.plan.qb, s.plan.startB) - 0.5); }
      s.playing = k; await Player.play([{ buf }], { from, onEnd: () => { s.playing = null; rerender(m); } }); rerender(m);
    });
    const nm = () => { const A = S.refs.find(r => r.id === s.beat), B = S.refs.find(r => r.id === s.voc); return `${B.name.replace(/\.[^.]+$/, '')} x ${A.name.replace(/\.[^.]+$/, '')}`; };
    m.querySelectorAll('[data-fsave]').forEach(b => b.onclick = async () => {
      if (!(await IO.rightsOK())) return; const fn = IO.safeName(nm() + ' (fusion)');
      if (b.dataset.fsave === 'wav') return IO.save(fn + '.wav', IO.wav(s.result.buf));
      setStatus('Encoding MP3', 0.1); const blob = await IO.mp3(s.result.buf, 256, p => setStatus('Encoding MP3', p)); setStatus('MP3 ready', 1); IO.save(fn + '.mp3', blob);
    });
    if ($m('#fuAdd')) $m('#fuAdd').onclick = async () => { const name = nm() + ' (fusion).wav'; if (S.refs.some(r => r.name === name)) { toast('That fusion is already in your songs.'); return; } $m('#fuAdd').disabled = true; toast('Adding the fusion as a new song; it is analysed like any song you add.', 5000); await importFiles([new File([IO.wav(s.result.buf)], name, { type: 'audio/wav' })]); };
    if ($m('#fuSamp')) $m('#fuSamp').onclick = () => { const A = S.refs.find(r => r.id === s.beat); A.fusionBuf = s.result.buf; activate(A); go('sampler', { samplerSource: 'stem:fusion' }); };
  }
  function remixAll(m) { const s = st(), A = S.refs.find(r => r.id === s.beat); if (s.beatMode === 'inst' && A && !A.instBuf) { fuse(m); return; } remixSoon(m); }
  Player.onState(() => { const s = st(); if (!Player.playing && s.playing) { s.playing = null; if (S.section === 'fuse') rerender(); } });
  /* from the Library drawer or the guided maker: put something in as the beat or the vocals */
  async function drawerUse(v, role, auto) {
    const s = st(), k = role === 'beat' ? 'beat' : 'voc', m = document.getElementById('main'), val = v.startsWith('ref:') ? v.slice(4) : v;
    if (S.section !== 'fuse') go('fuse');
    const other = k === 'beat' ? 'voc' : 'beat'; if (s[other] === val && s[k]) { s[other] = s[k]; s[k] = val; s.result = null; s.plan = null; s.startBar = null; s.nudge = 0; rerender(); }
    else await pickFrom(k, val, S.section === 'fuse' ? document.getElementById('main') : m);
    if (auto && s.beat && s.voc && s.beat !== s.voc) await fuse(document.getElementById('main'));
  }
  Sections.fuse = { drawerUse, fuse: () => fuse(document.getElementById('main')), render: renderPage, history: () => ({ undo: false, redo: false }), save: () => { const b = document.querySelector('#fuAdd'); if (b) b.click(); else toast('Fuse two songs first.'); }, _plan: plan, _render: render };
})();
