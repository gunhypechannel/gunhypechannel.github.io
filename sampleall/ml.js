// ml.js - trained models that run in the browser with TensorFlow.js (loaded on first use):
//   notes: Spotify's Basic Pitch (Apache-2.0, models/basic-pitch), polyphonic notes for any instrument.
// The note decoding below is a port of basic-pitch's toMidi.ts (Copyright 2022 Spotify AB, Apache-2.0), rewritten
// on flat typed arrays so a whole song decodes in well under a second.
'use strict';
const ML = (() => {
  const TF_URL = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js';
  let tfP = null;
  function loadTf() {
    if (tfP) return tfP;
    tfP = new Promise((res, rej) => {
      if (self.tf) return res(self.tf);
      // the copy in the app folder first (works offline), the internet as a fallback
      SEP.loadScript([SEP.here('vendor/tf.min.js'), TF_URL], () => !!self.tf).then(async () => { try { await self.tf.ready(); res(self.tf); } catch (e) { rej(e); } }, e => rej(new Error('TensorFlow.js could not be loaded (' + e.message + ')')));
    }).catch(e => { tfP = null; throw e; });
    return tfP;
  }
  const models = {};
  // weight files are fetched one at a time with a retry, which is gentler on slow or flaky connections; they are
  // stored as base64 text (*.b64.txt) because the artifact host serves text but not raw binary files
  let chain = Promise.resolve();
  const unb64 = s => { const b = atob(s.trim()), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out.buffer; };
  const fetchOne = (u, init) => { const go = async () => { for (let k = 0; ; k++) { try { const r = await fetch(u, init); if (r.ok) return new Response(/\.b64\.txt(\?|$)/.test(String(u)) ? unb64(await r.text()) : await r.arrayBuffer(), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }); if (k >= 2) return r; } catch (e) { if (k >= 2) throw e; } await new Promise(r => setTimeout(r, 400 * (k + 1))); } }; const p = chain.then(go, go); chain = p.catch(() => {}); return p; };
  async function model(name, url) { const tf = await loadTf(); return models[name] || (models[name] = tf.loadGraphModel(url, { fetchFunc: fetchOne }).catch(e => { delete models[name]; throw e; })); }

  // ---------- Basic Pitch ----------
  const SR = 22050, HOP = 256, FPS = Math.floor(SR / HOP), WIN_N = SR * 2 - HOP, OVERLAP = 30 * HOP, STEP = WIN_N - OVERLAP, HALF = 15, NP = 88, ANNOT = FPS * 2;
  const WINDOW_OFFSET = (HOP / SR) * (ANNOT - WIN_N / HOP) + 0.0018;
  const frameToTime = f => f * HOP / SR - WINDOW_OFFSET * Math.floor(f / ANNOT);
  // raw model output for mono 22.05 kHz audio: frames (note sounding) and onsets (note starting), nFrames x 88
  async function bpRaw(x, progress = () => {}) {
    const tf = await loadTf(), m = await model('bp', 'models/basic-pitch/model.json');
    const padded = new Float32Array(OVERLAP / 2 + x.length); padded.set(x, OVERLAP / 2);
    const nWin = Math.max(1, Math.ceil(padded.length / STEP)), nOut = Math.floor(x.length * FPS / SR);
    const frames = new Float32Array(nOut * NP), onsets = new Float32Array(nOut * NP);
    let at = 0; const B = 4;
    for (let w0 = 0; w0 < nWin && at < nOut; w0 += B) {
      const nb = Math.min(B, nWin - w0), buf = new Float32Array(nb * WIN_N);
      for (let k = 0; k < nb; k++) { const o = (w0 + k) * STEP; buf.set(padded.subarray(o, Math.min(padded.length, o + WIN_N)), k * WIN_N); }
      const input = tf.tensor3d(buf, [nb, WIN_N, 1]);
      const outs = m.execute(input, ['Identity_1', 'Identity_2']); input.dispose();
      const [fr, on] = await Promise.all(outs.map(t => t.data())); const T = outs[0].shape[1]; outs.forEach(t => t.dispose());
      for (let k = 0; k < nb && at < nOut; k++) for (let t = HALF; t < T - HALF && at < nOut; t++, at++) { const src = (k * T + t) * NP; frames.set(fr.subarray(src, src + NP), at * NP); onsets.set(on.subarray(src, src + NP), at * NP); }
      progress(Math.min(1, (w0 + nb) / nWin)); await new Promise(r => setTimeout(r, 0));
    }
    return { frames, onsets, n: at };
  }
  // notes from the raw output (basic-pitch outputToNotesPoly with inferred onsets and the "melodia trick")
  function decode(raw, o = {}) {
    const { frames, onsets, n } = raw, onT = o.onset ?? 0.5, frT = o.frame ?? 0.3, minLen = o.minLen ?? 11, tol = o.tolerance ?? 11, loP = o.minMidi ?? 21, hiP = o.maxMidi ?? 108;
    // inferred onsets: rises in the frame activation (min of the 1- and 2-frame differences), scaled to the onsets' max
    const inf = new Float32Array(n * NP); let onMax = 0, dMax = 0;
    for (let i = 0; i < n * NP; i++) onMax = Math.max(onMax, onsets[i]);
    for (let t = 2; t < n; t++) for (let p = 0; p < NP; p++) { const v = frames[t * NP + p], d = Math.max(0, Math.min(v - frames[(t - 1) * NP + p], v - frames[(t - 2) * NP + p])); inf[t * NP + p] = d; if (d > dMax) dMax = d; }
    const sc = dMax ? onMax / dMax : 0;
    for (let i = 0; i < n * NP; i++) inf[i] = Math.max(onsets[i], inf[i] * sc);
    const starts = [];
    for (let p = loP - 21; p <= hiP - 21; p++) for (let t = 0; t < n; t++) { const v = inf[t * NP + p]; if (v > onT && (t === 0 || v > inf[(t - 1) * NP + p]) && (t === n - 1 || v > inf[(t + 1) * NP + p])) starts.push([t, p]); }
    starts.sort((a, b) => b[0] - a[0] || b[1] - a[1]); // latest first, as in basic-pitch
    const rem = frames.slice(), notes = [];
    const clear = (t, p) => { rem[t * NP + p] = 0; if (p < NP - 1) rem[t * NP + p + 1] = 0; if (p > 0) rem[t * NP + p - 1] = 0; };
    const amp = (a, b, p) => { let s = 0; for (let t = a; t < b; t++) s += frames[t * NP + p]; return s / Math.max(1, b - a); };
    for (const [t0, p] of starts) {
      if (t0 >= n - 1) continue;
      let i = t0 + 1, k = 0; while (i < n - 1 && k < tol) { k = rem[i * NP + p] < frT ? k + 1 : 0; i++; } i -= k;
      if (i - t0 <= minLen) continue;
      for (let t = t0; t < i; t++) clear(t, p);
      notes.push({ a: t0, b: i, p, amp: amp(t0, i, p), on: inf[t0 * NP + p] });
    }
    if (o.melodia !== false) {
      // leftover sustained energy without a clear attack becomes notes too, strongest first
      const cells = []; for (let i = 0; i < n * NP; i++) if (rem[i] > frT) { const p = i % NP; if (p >= loP - 21 && p <= hiP - 21) cells.push(i); }
      cells.sort((a, b) => rem[b] - rem[a]);
      for (const c of cells) {
        if (rem[c] <= frT) continue; const tm = Math.floor(c / NP), p = c % NP; rem[c] = 0;
        let i = tm + 1, k = 0; while (i < n - 1 && k < tol) { k = rem[i * NP + p] < frT ? k + 1 : 0; clear(i, p); i++; } const e = i - 1 - k;
        i = tm - 1; k = 0; while (i > 0 && k < tol) { k = rem[i * NP + p] < frT ? k + 1 : 0; clear(i, p); i--; } const s = i + 1 + k;
        if (e - s <= minLen) continue;
        notes.push({ a: s, b: e, p, amp: amp(s, e, p), on: 0 });
      }
    }
    return notes.map(q => {
      const t = frameToTime(q.a), d = frameToTime(q.b) - t;
      // confidence: how strongly the model heard the note sounding, plus a clear attack
      const conf = Math.max(0.05, Math.min(0.99, 0.15 + q.amp * 0.9 + (q.on > onT ? 0.15 : 0)));
      return { t: +Math.max(0, t).toFixed(4), d: +d.toFixed(4), p: q.p + 21, v: +Math.max(0.25, Math.min(1, 0.3 + q.amp)).toFixed(2), conf: +conf.toFixed(2) };
    }).sort((a, b) => a.t - b.t || a.p - b.p);
  }
  async function notes(x, progress, o) { const raw = await bpRaw(x, progress); return decode(raw, o); }

  // ---------- YAMNet (Google, AudioSet classes) ----------
  // Scores 521 sound classes every 0.48 s from 16 kHz audio. The app's instrument families are groups of those
  // classes (indices from yamnet_class_map.csv).
  const FAMILY = {
    drums: [156, 157, 158, 159, 160, 162, 163, 166, 167], bass: [137, 189], piano: [147, 148, 149, 150, 151, 152, 155],
    guitar: [134, 135, 136, 138, 139, 140], strings: [179, 184, 185, 186, 188], vocals: [24, 25, 29, 30, 31, 249],
    synth: [153], winds: [180, 181, 182, 183, 190, 191, 192, 193]
  };
  const FAMILY_NAME = { drums: 'Drums / percussion', bass: 'Bass', piano: 'Piano / keys', guitar: 'Guitar', strings: 'Strings (violin / cello)', vocals: 'Vocals', synth: 'Synth', winds: 'Winds / brass' };
  // x16: mono 16 kHz. Returns per-family scores for each 0.48 s step ({hop, fam: {id: Float32Array}}).
  async function yamRaw(x16, progress = () => {}) {
    const tf = await loadTf(), m = await model('yam', 'models/yamnet/model.json'), CH = 16000 * 30, steps = [];
    // 30 s pieces with a 0.96 s overlap so no window is cut in half
    for (let o = 0; o < x16.length; o += CH - 15360) {
      const seg = x16.subarray(o, Math.min(x16.length, o + CH)); if (seg.length < 15600) break;
      const out = tf.tidy(() => m.execute(tf.tensor1d(seg), 'Identity:0'));
      const sc = await out.data(), n = out.shape[0]; out.dispose();
      const first = o === 0 ? 0 : 2; for (let i = first; i < n; i++) steps.push(sc.subarray(i * 521, i * 521 + 521));
      progress(Math.min(1, (o + CH) / x16.length)); await new Promise(r => setTimeout(r, 0));
    }
    const fam = {}; for (const [id, cls] of Object.entries(FAMILY)) fam[id] = Float32Array.from(steps, s => Math.max(...cls.map(c => s[c])));
    return { hop: 0.48, fam, music: Float32Array.from(steps, s => s[132]) };
  }
  // song-level likelihood per family: how strongly and how much of the time the model hears it
  function yamSummary(raw) {
    const list = Object.entries(raw.fam).map(([id, v]) => {
      // class scores are independent 0..1 values; real instruments in a mix typically score 0.1-0.6, faint guesses ~0.01
      const s = Array.from(v).sort((a, b) => b - a), top = s.slice(0, Math.max(1, Math.ceil(s.length * 0.3))), mean = top.reduce((a, b) => a + b, 0) / top.length, frac = v.filter(q => q > 0.15).length / Math.max(1, v.length);
      const like = Math.max(0, Math.min(0.97, Math.min(1, Math.max(0, mean - 0.02) / 0.25) * 0.85 + frac * 0.15));
      return { id, name: FAMILY_NAME[id], like: +like.toFixed(2), frac: +frac.toFixed(2), why: `sound-recognition model hears it in ${Math.round(frac * 100)}% of the song` };
    });
    return list.sort((a, b) => b.like - a.like);
  }
  // what plays the lead: the sound model's specific classes (AudioSet ids), heard only while the lead plays
  const LEAD = { voice: [24, 29, 30], flute: [191], sax: [192], clarinet: [193], trumpet: [182], trombone: [183], horn: [181], violin: [186], cello: [188], harmonica: [203], accordion: [204], whistle: [35, 396], guitar: [135, 136, 138, 139], piano: [148, 149], organ: [150, 151, 152], synth: [153], bagpipes: [205], choir: [25] };
  async function leadInst(x16, spans) {
    const tf = await loadTf(), m = await model('yam', 'models/yamnet/model.json'), CH = 16000 * 30, steps = [];
    for (let o = 0; o < x16.length; o += CH - 15360) {
      const seg = x16.subarray(o, Math.min(x16.length, o + CH)); if (seg.length < 15600) break;
      const out = tf.tidy(() => m.execute(tf.tensor1d(seg), 'Identity:0')), sc = await out.data(), n = out.shape[0]; out.dispose();
      const first = o === 0 ? 0 : 2; for (let i = first; i < n; i++) steps.push({ t: o / 16000 + i * 0.48 + 0.48, s: sc.slice(i * 521, i * 521 + 521) });
    }
    const on = t => !spans || spans.some(([a, b]) => t >= a && t <= b), use = steps.filter(x => on(x.t)), src = use.length >= 4 ? use : steps;
    // "wind instrument" (190) backs up the specific wind classes; "brass" (180) the brass ones
    const scores = {}; for (const [k, ids] of Object.entries(LEAD)) { const v = src.map(x => Math.max(...ids.map(i => x.s[i])) + (['flute', 'clarinet', 'sax'].includes(k) ? 0.35 * x.s[190] : ['trumpet', 'trombone', 'horn'].includes(k) ? 0.35 * x.s[180] : 0)).sort((a, b) => b - a); const top = v.slice(0, Math.max(1, Math.ceil(v.length * 0.5))); scores[k] = +(top.reduce((a, b) => a + b, 0) / top.length).toFixed(3); }
    const best = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    return { best: best && best[1] > 0.04 ? best[0] : null, scores };
  }
  async function instruments(x16, progress) { const raw = await yamRaw(x16, progress); return { list: yamSummary(raw), timeline: { hop: raw.hop, fam: Object.fromEntries(Object.entries(raw.fam).map(([k, v]) => [k, Array.from(v, q => +q.toFixed(2))])) } }; }

  // Both models for one song. Needs a GPU (WebGL): on the plain CPU backend Basic Pitch takes minutes, so it is skipped
  // and the caller keeps its own transcriber. Any failure returns null for that part rather than stopping the song.
  let gpu = null;
  async function hasGpu() { if (gpu !== null) return gpu; try { const tf = await loadTf(); gpu = tf.getBackend() === 'webgl' || tf.getBackend() === 'webgpu'; } catch (e) { gpu = false; } return gpu; }
  async function analyse(x22, x16, progress = () => {}, o = {}) {
    const res = { notes: null, inst: null, errors: [] };
    if (!(await hasGpu())) { res.errors.push('no GPU for the trained models'); return res; }
    try { res.notes = decode(await bpRaw(x22, p => progress('Listening with the trained note model', p * 0.8)), { minLen: o.minLen ?? 7 }); } catch (e) { res.errors.push('note model: ' + e.message); }
    if (x16) try { res.inst = await instruments(x16, p => progress('Recognising instruments', 0.8 + p * 0.2)); } catch (e) { res.errors.push('instrument model: ' + e.message); }
    return res;
  }
  return { loadTf, model, hasGpu, analyse, bpRaw, decode, notes, yamRaw, yamSummary, instruments, leadInst, FAMILY };
})();
