// lyrics.js - Lyrics finder: listens to the separated vocals with a speech-recognition model (OpenAI Whisper base.en,
// MIT, int8 ONNX export by k2-fsa/sherpa-onnx) running on this device, then lines the words up with the song's
// published lyrics when they can be found (LRCLIB, a free community lyrics library) or pasted in.
// Two independent sources agreeing on a word is what makes it trustworthy: words both heard and in the published
// lyrics are marked confirmed; words only one source has are marked so they can be checked.
'use strict';
const Lyrics = (() => {
  const BASE = 'models/whisper/', CACHE = 'sampleall-whisper-v1';
  const SOT = 50257, EOT = 50256, TS0 = 50363, NO_SPEECH = 50361, NO_TS = 50362, SOT_PREV = 50360, VOCAB = 51864;
  const SR = 16000, CHUNK = SR * 30, NFRAMES = 3000, CTX = 448;
  let LAYERS = 6, DIM = 512, which = null;
  let man = null, model = null, loading = null;

  // ---------- model files (kept in the browser's cache after the first time) ----------
  async function manifest() {
    if (man) return man;
    const r = await fetch(BASE + 'manifest.json'); if (!r.ok) throw new Error('The lyrics model is not part of this copy of the app');
    return (man = await r.json());
  }
  const url = p => /^(https?:)?\//.test(p) ? p : BASE + p;
  const unb64 = s => { const b = atob(s.trim()), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
  async function getText(u) { for (let k = 0; k < 3; k++) { try { const r = await fetch(u); if (r.ok) return await r.text(); } catch (e) { if (k === 2) throw e; } await new Promise(r => setTimeout(r, 700 * (k + 1))); } throw new Error('model file missing: ' + u); }
  const models = () => man.models || { base: { name: 'Whisper base.en', layers: 6, dim: 512, files: man.files } };
  // the larger model hears sung words much better; it is used where the computer can run it in reasonable time
  function pick(pref) { const ms = models(); if (pref && ms[pref]) return pref; if (ms.small && self.crossOriginIsolated && (navigator.hardwareConcurrency || 2) >= 4) return 'small'; return 'base'; }
  async function file(key, onBytes) {
    const f = models()[which].files[key], ck = BASE + which + '-' + key + '.' + f.sha;
    let cache = null; try { cache = await caches.open(CACHE); } catch (e) { }
    if (cache) try { const hit = await cache.match(ck); if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if (b.length === f.bytes) { onBytes(f.bytes); return b; } } } catch (e) { }
    const out = new Uint8Array(f.bytes); let at = 0;
    for (const p of f.parts) { const b = unb64(await getText(url(p))); out.set(b, at); at += b.length; onBytes(b.length); }
    if (at !== f.bytes) throw new Error('lyrics model file incomplete');
    if (cache) try { await cache.put(ck, new Response(out, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (e) { }
    return out;
  }
  async function isCached() { try { await manifest(); const m = models()[pick()], c = await caches.open(CACHE); return !!(await c.match(BASE + pick() + '-decoder.' + m.files.decoder.sha)); } catch (e) { return false; } }
  function load(progress = () => {}, pref) {
    if (model && (!pref || pref === which)) return Promise.resolve(model);
    if (model && pref !== which) { model = null; loading = null; }
    if (loading) return loading;
    loading = (async () => {
      await manifest(); which = pick(pref); const md = models()[which]; LAYERS = md.layers; DIM = md.dim;
      const ort = await SEP.loadOrt();
      const total = md.files.encoder.bytes + md.files.decoder.bytes; let got = 0;
      const tick = n => { got += n; progress(`Loading ${md.name} (about ${Math.round(total / 1e6)} MB, first time only)`, got / total); };
      const encB = await file('encoder', tick), decB = await file('decoder', tick);
      const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
      const enc = await ort.InferenceSession.create(encB, opt), dec = await ort.InferenceSession.create(decB, opt);
      // token id -> bytes (byte-level BPE, so a word can span tokens and a token can hold part of a character)
      const toks = new Array(VOCAB); (await getText(url(man.tokens))).split('\n').forEach(l => { const sp = l.lastIndexOf(' '); if (sp > 0) toks[+l.slice(sp + 1)] = unb64(l.slice(0, sp)); });
      model = { ort, enc, dec, toks, name: md.name, which };
      return model;
    })().catch(e => { loading = null; throw e; });
    return loading;
  }

  // ---------- log-mel features, exactly as Whisper computes them ----------
  let dft = null, fb = null;
  function tables() {
    if (dft) return;
    const n = man.nfft, bins = n / 2 + 1; dft = { cos: new Float32Array(bins * n), sin: new Float32Array(bins * n), win: new Float32Array(n), bins };
    for (let i = 0; i < n; i++) dft.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); // periodic Hann
    for (let k = 0; k < bins; k++) for (let i = 0; i < n; i++) { const a = -2 * Math.PI * k * i / n; dft.cos[k * n + i] = Math.cos(a); dft.sin[k * n + i] = Math.sin(a); }
    fb = man.mel;
  }
  async function mel(seg) {
    tables();
    const n = man.nfft, hop = man.hop, pad = n / 2, L = CHUNK, x = new Float32Array(L + 2 * pad);
    x.set(seg.subarray(0, Math.min(seg.length, L)), pad);
    for (let i = 1; i <= pad; i++) { x[pad - i] = x[pad + i]; x[pad + L - 1 + i] = x[pad + L - 1 - i]; } // reflect
    const out = new Float32Array(80 * NFRAMES), fr = new Float32Array(n), pw = new Float32Array(dft.bins); let mx = -Infinity;
    for (let f = 0; f < NFRAMES; f++) {
      const o = f * hop; for (let i = 0; i < n; i++) fr[i] = x[o + i] * dft.win[i];
      for (let k = 0; k < dft.bins; k++) { let re = 0, im = 0; const b = k * n; for (let i = 0; i < n; i++) { re += fr[i] * dft.cos[b + i]; im += fr[i] * dft.sin[b + i]; } pw[k] = re * re + im * im; }
      for (let m = 0; m < 80; m++) { const [s, w] = fb[m]; let v = 0; for (let j = 0; j < w.length; j++) v += w[j] * pw[s + j]; v = Math.log10(Math.max(v, 1e-10)); out[m * NFRAMES + f] = v; if (v > mx) mx = v; }
      if (f % 300 === 299) await new Promise(r => setTimeout(r, 0));
    }
    for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], mx - 8) + 4) / 4;
    return out;
  }

  // ---------- decoding (greedy, with Whisper's timestamp rules) ----------
  const NON_SPEECH = new Set([1, 2, 7, 8, 9, 10, 14, 25, 26, 27, 28, 29, 31, 58, 59, 60, 61, 62, 63, 90, 91, 92, 93, 357, 366, 438, 532, 685, 705, 796, 930, 1058, 1220, 1267, 1279, 1303, 1343, 1377, 1391, 1635, 1782, 1875, 2162, 2361, 2488, 3467, 4008, 4211, 4600, 4808, 5299, 5855, 6329, 7203, 9609, 9959, 10563, 10786, 11420, 11709, 11907, 13163, 13697, 13700, 14808, 15306, 16410, 16791, 17992, 19203, 19510, 20724, 22305, 22935, 27007, 30109, 30420, 33409, 34949, 40283, 40493, 40549, 47282, 49146]);
  function logSoftmax(l) { let mx = -Infinity; for (let i = 0; i < l.length; i++) if (l[i] > mx) mx = l[i]; let s = 0; for (let i = 0; i < l.length; i++) s += Math.exp(l[i] - mx); const lz = mx + Math.log(s); const out = new Float32Array(l.length); for (let i = 0; i < l.length; i++) out[i] = l[i] - lz; return out; }
  async function decode(M, prompt, maxTs) {
    const { ort, enc, dec } = model;
    const eo = await enc.run({ mel: new ort.Tensor('float32', M, [1, 80, NFRAMES]) });
    const ck = eo.n_layer_cross_k, cv = eo.n_layer_cross_v;
    let sk = new ort.Tensor('float32', new Float32Array(LAYERS * CTX * DIM), [LAYERS, 1, CTX, DIM]), sv = new ort.Tensor('float32', new Float32Array(LAYERS * CTX * DIM), [LAYERS, 1, CTX, DIM]);
    const first = prompt && prompt.length ? [SOT_PREV, ...prompt.slice(-100), SOT] : [SOT];
    let off = 0, feed = first, noSpeech = 0;
    const seq = [], probs = [];
    for (let step = 0; step < 224 && off + feed.length < CTX; step++) {
      const o = await dec.run({ tokens: new ort.Tensor('int64', BigInt64Array.from(feed.map(BigInt)), [1, feed.length]), in_n_layer_self_k_cache: sk, in_n_layer_self_v_cache: sv, n_layer_cross_k: ck, n_layer_cross_v: cv, offset: new ort.Tensor('int64', BigInt64Array.from([BigInt(off)]), [1]) });
      off += feed.length; sk = o.out_n_layer_self_k_cache; sv = o.out_n_layer_self_v_cache;
      const all = o.logits.data, l = all.slice(all.length - VOCAB);
      if (step === 0) noSpeech = Math.exp(logSoftmax(l)[NO_SPEECH]);
      // suppressions
      for (let i = SOT; i < TS0; i++) l[i] = -Infinity;
      NON_SPEECH.forEach(i => { l[i] = -Infinity; });
      for (let i = TS0 + maxTs + 1; i < VOCAB; i++) l[i] = -Infinity;
      const last = seq.length ? seq[seq.length - 1] : -1, lastTs = last >= TS0, penTs = seq.length < 2 || seq[seq.length - 2] >= TS0;
      if (seq.length === 0) { for (let i = 0; i < TS0; i++) l[i] = -Infinity; for (let i = TS0 + 50 + 1; i < VOCAB; i++) l[i] = -Infinity; } // start with a timestamp within 1 s
      else if (lastTs) { if (penTs) for (let i = TS0; i < VOCAB; i++) l[i] = -Infinity; else for (let i = 0; i < EOT; i++) l[i] = -Infinity; }
      const tsSeen = seq.filter(t => t >= TS0); if (tsSeen.length) { const lim = lastTs && !penTs ? tsSeen[tsSeen.length - 1] : tsSeen[tsSeen.length - 1] + 1; for (let i = TS0; i < lim; i++) l[i] = -Infinity; }
      if (seq.length === 1) l[220] = -Infinity; // no blank as the first text token
      let lp = logSoftmax(l);
      { let tsM = -Infinity, s = 0; for (let i = TS0; i < VOCAB; i++) if (lp[i] > tsM) tsM = lp[i]; for (let i = TS0; i < VOCAB; i++) s += Math.exp(lp[i] - tsM); const tsLse = tsM + Math.log(s); let txM = -Infinity; for (let i = 0; i < TS0; i++) if (lp[i] > txM) txM = lp[i]; if (tsLse > txM) { for (let i = 0; i < TS0; i++) l[i] = -Infinity; lp = logSoftmax(l); } }
      let best = 0; for (let i = 1; i < VOCAB; i++) if (lp[i] > lp[best]) best = i;
      if (best === EOT || !isFinite(lp[best])) break;
      seq.push(best); probs.push(Math.exp(lp[best])); feed = [best];
      // a loop (the same few tokens again and again) is a hallucination: stop and cut it off
      const txt = seq.filter(t => t < EOT); if (txt.length > 24) { for (const w of [2, 3, 4, 5, 6, 8]) { const a = txt.slice(-w * 4); if (a.length === w * 4 && [1, 2, 3].every(r => a.slice(r * w, r * w + w).join() === a.slice(0, w).join())) { const cut = seq.length - w * 3; seq.length = cut; probs.length = cut; step = 999; break; } } }
    }
    return { seq, probs, noSpeech };
  }
  const bytesToStr = arrs => { let n = 0; arrs.forEach(a => n += a.length); const b = new Uint8Array(n); let o = 0; arrs.forEach(a => { b.set(a, o); o += a.length; }); return new TextDecoder().decode(b); };
  // tokens of one window -> segments [{t0, t1, words:[{w, c}]}] (times relative to the window)
  function segments(seq, probs) {
    const segs = []; let cur = null, words = [], wb = [], wp = [];
    const flushWord = () => { if (wb.length) { const w = bytesToStr(wb).trim(); if (w) words.push({ w, c: Math.min(...wp) }); } wb = []; wp = []; };
    seq.forEach((t, i) => {
      if (t >= TS0) { const ts = (t - TS0) * 0.02; if (!cur) { cur = { t0: ts }; words = []; } else { flushWord(); cur.t1 = ts; cur.words = words; if (words.length) segs.push(cur); cur = null; } return; }
      if (t >= EOT) return;
      const b = model.toks[t]; if (!b) return;
      if (b[0] === 32 && wb.length) flushWord();
      wb.push(b); wp.push(probs[i]);
    });
    if (cur) { flushWord(); cur.t1 = null; cur.words = words; if (words.length) segs.push(cur); }
    return segs;
  }

  // ---------- listening ----------
  function to16k(buf) {
    const x0 = buf.getChannelData(0), x1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : x0, r = buf.sampleRate / SR, n = Math.floor(buf.length / r), out = new Float32Array(n);
    // light low-pass by averaging the source samples that fall into each output sample, then mono
    for (let i = 0; i < n; i++) { const a = Math.floor(i * r), b = Math.max(a + 1, Math.floor((i + 1) * r)); let s = 0; for (let k = a; k < b && k < x0.length; k++) s += x0[k] + x1[k]; out[i] = s / (2 * (b - a)); }
    return out;
  }
  // where the voice is: RMS per 50 ms of the vocal stem against a level set by the song's own loud parts
  function activity(x) {
    const H = SR / 20, n = Math.floor(x.length / H), e = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let k = i * H; k < (i + 1) * H; k++) s += x[k] * x[k]; e[i] = Math.sqrt(s / H); }
    const sorted = Array.from(e).sort((a, b) => a - b), p95 = sorted[Math.floor(sorted.length * 0.95)] || 0, thr = Math.max(p95 * 0.12, 1e-4);
    const on = new Uint8Array(n); for (let i = 0; i < n; i++) on[i] = e[i] > thr ? 1 : 0;
    // close short gaps (breaths), drop blips
    for (let i = 0; i < n; i++) if (!on[i]) { let j = i; while (j < n && !on[j]) j++; if (i > 0 && j < n && j - i <= 8) for (let k = i; k < j; k++) on[k] = 1; i = j; }
    // voice frames: the stem's level against its own local floor (music that leaks into the vocals sits at a steady
    // level; a voice rises well above it), on the signal with the low end removed so bass and kick bleed count less
    const hp = new Float32Array(x.length); { let y = 0, px = 0; const a = Math.exp(-2 * Math.PI * 200 / SR); for (let i = 0; i < x.length; i++) { y = a * (y + x[i] - px); px = x[i]; hp[i] = y; } }
    const ev = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = i * H; k < (i + 1) * H; k++) s += hp[k] * hp[k]; ev[i] = Math.sqrt(s / H); }
    const sv = Array.from(ev).sort((a, b) => a - b), vp95 = sv[Math.floor(sv.length * 0.95)] || 0, voice = new Uint8Array(n), ratio = new Float32Array(n), W = 80;
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - W), b = Math.min(n, i + W), win = Array.from(ev.subarray(a, b)).sort((p, q) => p - q), floor = win[Math.floor(win.length * 0.15)]; ratio[i] = ev[i] / (floor || 1e-9); voice[i] = (ratio[i] > 4 && ev[i] > vp95 * 0.15) || ev[i] > vp95 * 0.4 ? 1 : 0; }
    for (let i = 0; i < n; i++) if (!voice[i]) { let j = i; while (j < n && !voice[j]) j++; if (i > 0 && j < n && j - i <= 5) for (let k = i; k < j; k++) voice[k] = 1; i = j; }
    for (let i = 0; i < n; i++) if (voice[i]) { let j = i; while (j < n && voice[j]) j++; if (j - i < 3) for (let k = i; k < j; k++) voice[k] = 0; i = j; }
    return { on, e, voice, ratio, ev, vp95, hop: 0.05, active: t => on[Math.min(n - 1, Math.max(0, Math.floor(t / 0.05)))] === 1, activeIn: (a, b) => { let c = 0, tot = 0; for (let k = Math.max(0, Math.floor(a / 0.05)); k < Math.min(n, Math.ceil(b / 0.05)); k++) { tot++; c += on[k]; } return tot ? c / tot : 0; } };
  }
  const HALLU = /^(thank you( (so much|very much|for watching|for listening))?|thanks( for watching| for listening)?|you|bye|okay|oh|please subscribe|subscribe|music|applause|silence|the end)( (bye|you|everyone|guys))?$/;
  async function listen(vocals, progress = () => {}, isStopped = () => false, pref) {
    await load(progress, pref);
    const x = to16k(vocals), act = activity(x), dur = x.length / SR;
    let peak = 0; for (let i = 0; i < x.length; i += 7) peak = Math.max(peak, Math.abs(x[i])); if (peak > 0) { const g = 0.7 / peak; for (let i = 0; i < x.length; i++) x[i] *= g; }
    const lines = []; let seek = 0, prompt = [];
    while (seek < x.length) {
      if (isStopped()) throw new Error('stopped');
      // skip straight to the next stretch of singing
      let s = seek / SR; while (s < dur && !act.active(s)) s += 0.05; if (s >= dur) break; seek = Math.max(seek, Math.floor((s - 0.3) * SR));
      const seg = x.subarray(seek, seek + CHUNK), segDur = seg.length / SR;
      progress('Listening to the vocals', Math.min(0.99, seek / x.length));
      const M = await mel(seg);
      const { seq, probs, noSpeech } = await decode(M, prompt, Math.min(1500, Math.floor(segDur / 0.02)));
      const segs = segments(seq, probs), avg = probs.length ? probs.reduce((a, b) => a + Math.log(b), 0) / probs.length : -9;
      const t0 = seek / SR;
      if (noSpeech > 0.6 && avg < -1) { seek += CHUNK; prompt = []; continue; }
      // where to look next: after the last complete segment (two timestamps in a row); text after it is
      // unfinished and is heard again from there. A window whose text ran to its end is used whole.
      const tsIdx = seq.map((t, i) => t >= TS0 ? i : -1).filter(i => i >= 0);
      const pairs = tsIdx.filter((i, k) => k > 0 && tsIdx[k - 1] === i - 1);
      const endsSingle = seq.length >= 2 && seq[seq.length - 1] >= TS0 && seq[seq.length - 2] < TS0;
      const adv = pairs.length && !endsSingle ? (seq[pairs[pairs.length - 1]] - TS0) * 0.02 : null;
      const keep = adv != null && adv > 1 && segDur >= 29 ? segs.filter(g => g.t1 != null && g.t1 <= adv + 0.001) : segs;
      keep.forEach(g => {
        const a = t0 + g.t0, b = t0 + (g.t1 ?? Math.min(segDur, g.t0 + g.words.length * 0.5)); if (act.activeIn(a, b) < 0.15) return;
        // Whisper's known inventions on music without a voice ("Thank you.", "Thanks for watching!"), and short lines
        // it is unsure of where the vocal stem hardly has a voice, are dropped
        const txt = g.words.map(w => w.w).join(' ').toLowerCase().replace(/[^a-z' ]/g, '').trim(), mc = g.words.reduce((q, w) => q + w.c, 0) / g.words.length;
        const voiced = (() => { let c = 0, n = 0; for (let k = Math.max(0, Math.floor((a - 1.5) / 0.05)); k < Math.ceil((b + 0.5) / 0.05) && k < act.voice.length; k++) { n++; c += act.voice[k]; } return n ? c / n : 0; })(); // a little wider: Whisper's times are loose
        if (g.words.length <= 6 && HALLU.test(txt) && (mc < 0.9 || voiced < 0.3)) return;
        if (g.words.length <= 3 && mc < 0.5 && voiced < 0.15) return;
        lines.push({ t: a, end: b, words: g.words });
      });
      seek += adv != null && adv > 1 && segDur >= 29 ? Math.floor(adv * SR) : CHUNK;
      const good = avg > -0.9; prompt = good ? seq.filter(t => t < EOT) : [];
    }
    progress('Listening to the vocals', 1);
    // word times: spread over each line by length, then pulled to the nearest vocal onset
    const on = act.e; const onsetsIn = (a, b) => { const out = []; for (let k = Math.max(1, Math.floor(a / 0.05)); k < Math.min(on.length - 1, Math.ceil(b / 0.05)); k++) if (on[k] > on[k - 1] * 1.6 && on[k] > on[k + 1] * 0.9 && act.on[k]) out.push(k * 0.05); return out; };
    // Whisper's own segment times drift in long instrumental gaps (a line can start seconds early), so each line
    // is pulled onto the frames where the voice is really there, and its words are spread over those frames only
    const V = act.voice, nV = V.length;
    lines.sort((a, b) => a.t - b.t);
    lines.forEach((L, li) => {
      const prevEnd = li ? lines[li - 1].end : 0, nextT = li + 1 < lines.length ? lines[li + 1].t : dur;
      const a = Math.max(0, Math.floor(Math.max(prevEnd, L.t - 0.3) / 0.05)), b = Math.min(nV, Math.ceil(Math.min(nextT + 1.5, L.end + 2.5) / 0.05));
      const fr = []; for (let k = a; k < b; k++) if (V[k]) fr.push(k);
      // the voiced run that best covers the line: start at the first voiced frame after the line's start, end where
      // the next line's voice would begin
      if (fr.length >= 4) { L.t = Math.max(L.t, fr[0] * 0.05, prevEnd); const lastIn = fr.filter(k => k * 0.05 <= Math.max(L.end, L.t + 0.5) + 1.5); L.end = Math.max(L.t + 0.3, ((lastIn.length ? lastIn[lastIn.length - 1] : fr[fr.length - 1]) + 1) * 0.05); L.vf = fr.filter(k => k * 0.05 >= L.t - 0.001 && k * 0.05 < L.end); }
    });
    lines.forEach((L, li) => { const nx = lines[li + 1]; if (nx && L.end > nx.t) L.end = Math.max(L.t + 0.2, nx.t); if (L.vf) L.vf = L.vf.filter(k => k * 0.05 < L.end); });
    lines.forEach(L => {
      const w = L.words, tot = w.reduce((s, x) => s + Math.max(2, x.w.length), 0), span = Math.max(0.2, L.end - L.t); let at = L.t;
      if (L.vf && L.vf.length >= w.length) { let acc = 0; w.forEach(x => { const share = Math.max(2, x.w.length) / tot, k0 = Math.floor(acc * L.vf.length), k1 = Math.max(k0 + 1, Math.floor((acc + share) * L.vf.length)); x.t = L.vf[Math.min(k0, L.vf.length - 1)] * 0.05; x.d = Math.max(0.1, (L.vf[Math.min(k1, L.vf.length) - 1] + 1) * 0.05 - x.t); acc += share; }); }
      else w.forEach(x => { x.t = at; x.d = span * Math.max(2, x.w.length) / tot; at += x.d; });
      delete L.vf;
      const ons = onsetsIn(L.t - 0.1, L.end); w.forEach(x => { const near = ons.filter(o => Math.abs(o - x.t) < 0.18).sort((a, b) => Math.abs(a - x.t) - Math.abs(b - x.t))[0]; if (near != null) x.t = near; });
      for (let i = 0; i < w.length; i++) { const nx = i + 1 < w.length ? w[i + 1].t : L.end; if (i && w[i].t <= w[i - 1].t) w[i].t = w[i - 1].t + 0.05; w[i].d = Math.max(0.08, nx - w[i].t); w[i].s = 'heard'; w[i].t = +w[i].t.toFixed(2); w[i].d = +w[i].d.toFixed(2); w[i].c = +w[i].c.toFixed(2); }
    });
    return lines.filter(L => L.words.length);
  }

  // ---------- published lyrics ----------
  function cleanName(name) {
    return String(name || '').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ').replace(/\((official|lyric|lyrics|audio|video|visualizer|hd|hq|remaster(ed)?)[^)]*\)|\[(official|lyric|lyrics|audio|video|hd|hq)[^\]]*\]/gi, '').replace(/\b(official (music )?video|lyrics?|audio|hq|hd)\b/gi, '').replace(/\s+/g, ' ').trim();
  }
  async function fetchJson(u, ms = 9000) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { const r = await fetch(u, { signal: ac.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } finally { clearTimeout(t); } }
  async function search(q, artist, title) {
    const path = title ? `api/search?track_name=${encodeURIComponent(title)}${artist ? '&artist_name=' + encodeURIComponent(artist) : ''}` : 'api/search?q=' + encodeURIComponent(q), errs = [];
    for (const base of ['https://lrclib.net/', /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? '/lrclib/' : null].filter(Boolean)) {
      try { const j = await fetchJson(base + path); if (Array.isArray(j)) return j; } catch (e) { errs.push(e.message || String(e)); }
    }
    const e = new Error('unreachable'); e.unreachable = true; e.detail = errs.join('; '); throw e;
  }
  const norm = w => w.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
  function rank(results, songName, dur) {
    const want = norm(cleanName(songName));
    return results.filter(r => !r.instrumental && (r.plainLyrics || r.syncedLyrics)).map(r => {
      const dd = r.duration ? Math.abs(r.duration - dur) : 30, nm = norm(r.trackName || ''), ar = norm(r.artistName || '');
      const nameHit = (nm && want.includes(nm) ? 1 : 0) + (ar && want.includes(ar) ? 0.6 : 0);
      return { r, score: nameHit * 2 - Math.min(dd, 60) / 6 + (r.syncedLyrics ? 0.5 : 0), dd };
    }).sort((a, b) => b.score - a.score);
  }
  function parseLyrics(text, synced) {
    const lines = [];
    if (synced) synced.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/); if (m && m[3].trim()) lines.push({ lt: +m[1] * 60 + +m[2], text: m[3].trim() }); });
    if (!lines.length) (text || '').split(/\r?\n/).forEach(l => { const s = l.replace(/^\s*\[[^\]]*\]\s*/, '').trim(); if (s && !/^\[.*\]$/.test(s)) lines.push({ lt: null, text: s }); });
    return lines;
  }

  // ---------- lining the two up ----------
  function lev(a, b) { if (a === b) return 0; const m = a.length, n = b.length; if (!m || !n) return Math.max(m, n); let prev = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; }
  const sim = (a, b) => { if (!a || !b) return 0; if (a === b) return 1; const d = lev(a, b), L = Math.max(a.length, b.length); return L >= 3 && d / L <= 0.34 ? 0.75 : d / L <= 0.5 && L >= 5 ? 0.4 : 0; };
  // Needleman-Wunsch on words: the published words in order against the heard words in order
  function alignWords(R, H) {
    const n = R.length, m = H.length, GAP = -0.45, W = m + 1, sc = new Float32Array((n + 1) * W), bk = new Uint8Array((n + 1) * W);
    for (let i = 1; i <= n; i++) { sc[i * W] = i * GAP; bk[i * W] = 1; } for (let j = 1; j <= m; j++) { sc[j] = j * GAP; bk[j] = 2; }
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
      const s = sim(R[i - 1].n, H[j - 1].n), d = sc[(i - 1) * W + j - 1] + (s > 0 ? s : -0.6), u = sc[(i - 1) * W + j] + GAP, l = sc[i * W + j - 1] + GAP;
      if (d >= u && d >= l) { sc[i * W + j] = d; bk[i * W + j] = 0; } else if (u >= l) { sc[i * W + j] = u; bk[i * W + j] = 1; } else { sc[i * W + j] = l; bk[i * W + j] = 2; }
    }
    const map = new Array(n).fill(-1); let i = n, j = m;
    while (i > 0 || j > 0) { const b = i > 0 && j > 0 ? bk[i * W + j] : i > 0 ? 1 : 2; if (b === 0) { if (sim(R[i - 1].n, H[j - 1].n) >= 0.75) map[i - 1] = j - 1; i--; j--; } else if (b === 1) i--; else j--; }
    return map;
  }
  function merge(heard, lyricLines, dur) {
    const H = []; heard.forEach(L => L.words.forEach(w => { const n = norm(w.w); if (n) H.push({ ...w, n }); }));
    const R = []; lyricLines.forEach((L, li) => L.text.split(/\s+/).forEach(w => { const n = norm(w); if (n) R.push({ w, n, li }); }));
    const map = alignWords(R, H);
    // synced (LRC) line times may be offset from this recording: measure the offset where words matched
    const offs = []; lyricLines.forEach((L, li) => { if (L.lt == null) return; const k = R.findIndex((r, x) => r.li === li && map[x] >= 0); if (k >= 0) offs.push(H[map[k]].t - L.lt); });
    offs.sort((a, b) => a - b); const lrcOff = offs.length >= 3 ? offs[offs.length >> 1] : null;
    const out = lyricLines.map(L => ({ t: null, end: null, words: [] }));
    R.forEach((r, x) => { const h = map[x] >= 0 ? H[map[x]] : null; out[r.li].words.push(h ? { w: r.w, t: h.t, d: h.d, s: 'both', c: Math.max(h.c, 0.9) } : { w: r.w, t: null, d: null, s: 'lyrics', c: 0.5 }); });
    // times for words that were not heard: the line's LRC time (offset-corrected), else between the neighbours
    const flat = []; out.forEach((L, li) => L.words.forEach(w => flat.push({ w, li })));
    out.forEach((L, li) => { const lt = lyricLines[li].lt; if (lt != null && lrcOff != null && L.words.length && L.words[0].t == null) L.words[0].t = +(lt + lrcOff).toFixed(2); });
    for (let k = 0; k < flat.length; k++) {
      if (flat[k].w.t != null) continue;
      let a = k - 1; while (a >= 0 && flat[a].w.t == null) a--; let b = k + 1; while (b < flat.length && flat[b].w.t == null) b++;
      const ta = a >= 0 ? flat[a].w.t + (flat[a].w.d || 0.3) : 0, tb = b < flat.length ? flat[b].w.t : Math.min(dur, ta + (b - k) * 0.4);
      const span = Math.max(0.05, tb - ta), steps = b - a; for (let q = a + 1; q < b; q++) { flat[q].w.t = +(ta + span * (q - a - 1) / Math.max(1, steps - 1)).toFixed(2); flat[q].w.d = +Math.max(0.1, span / Math.max(1, steps - 1)).toFixed(2); }
      k = b - 1;
    }
    out.forEach(L => { if (!L.words.length) return; L.t = L.words[0].t; const lw = L.words[L.words.length - 1]; L.end = +(lw.t + (lw.d || 0.3)).toFixed(2); });
    const matched = map.filter(v => v >= 0).length;
    return { lines: out.filter(L => L.words.length), matched, refWords: R.length, heardWords: H.length, heardMatched: matched / Math.max(1, H.length), lrcOff };
  }

  // ---------- exports ----------
  const ts = t => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`; };
  function toLrc(L, meta = {}) { return [meta.title ? `[ti:${meta.title}]` : null, meta.artist ? `[ar:${meta.artist}]` : null, '[re:SampleAll]', ...L.lines.map(l => `[${ts(l.t)}]${l.words.map(w => w.w).join(' ')}`)].filter(Boolean).join('\n') + '\n'; }
  function toText(L) { return L.lines.map(l => l.words.map(w => w.w).join(' ')).join('\n') + '\n'; }
  const choices = async () => { await manifest(); return Object.entries(models()).map(([k, v]) => ({ id: k, name: v.name, bytes: v.files.encoder.bytes + v.files.decoder.bytes, auto: k === pick() })); };
  // the time span of lines i..j: a breath before the first word, the last word let ring (up to the next line)
  function span(L, i, j, dur = Infinity) {
    const first = L.lines[i].words[0], lw = L.lines[j].words[L.lines[j].words.length - 1], next = L.lines[j + 1] && L.lines[j + 1].words[0];
    let a = Math.max(0, first.t - 0.3), b = lw.t + Math.max(0.3, lw.d || 0.4) + 0.5;
    if (next) b = Math.min(b, Math.max(lw.t + (lw.d || 0.3) + 0.1, next.t - 0.08));
    if (i > 0) { const pw = L.lines[i - 1].words[L.lines[i - 1].words.length - 1]; a = Math.max(a, Math.min(first.t - 0.05, pw.t + (pw.d || 0.3) + 0.05)); }
    return [+a.toFixed(3), +Math.min(dur, b).toFixed(3)];
  }
  return { span, load, isCached, listen, choices, modelName: () => model && model.name, search, rank, parseLyrics, merge, cleanName, toLrc, toText, norm, alignWords, activity, to16k, _segments: segments };
})();

// ---------- Lyrics page ----------
if (typeof document !== 'undefined') (() => {
  const st = () => S.lyr || (S.lyr = { song: null, busy: null, pct: 0, data: {}, paste: '', showPaste: false, playing: null, stop: false, cands: {}, loaded: {}, artist: {}, title: {}, model: 'auto', choices: null });
  // "Artist - Title.mp3" (the usual download name) gives both; anything else is taken as the title
  const guessNames = r => { const n = Lyrics.cleanName(r.name).replace(/\s*\((instrumental|fusion)\)\s*$/i, ''), m = n.split(/\s+[-–—]\s+/); return m.length >= 2 ? { artist: m[0].trim(), title: m.slice(1).join(' - ').trim() } : { artist: '', title: n.trim() }; };
  const songs = () => S.refs.filter(r => r.analysis && r.buffer && r.source !== 'clip');
  const key = r => 'lyrics:' + r.id;
  let unFrame = null, unState = null;
  async function loadSaved(r) { const s = st(); if (s.loaded[r.id]) return; s.loaded[r.id] = true; try { const it = await Store.getItem(key(r)); if (it && it.data && !s.data[r.id]) { s.data[r.id] = it.data; rerender(); if (S.section === 'instrumental' || S.section === 'studio') UI.refresh(); } } catch (e) { } }
  function save(r) { const d = st().data[r.id]; if (d) Store.putItem({ id: key(r), type: 'lyrics', name: r.name.replace(/\.[^.]+$/, '') + ' lyrics', data: d }); }
  const rerender = () => { if (S.section === 'lyrics') render(document.getElementById('main')); };
  const stage = (m, p) => { const s = st(); s.busy = m; if (p != null) s.pct = p; const el = document.getElementById('lyStage'); if (el) el.textContent = `${m}${p != null ? ' · ' + Math.round(p * 100) + '%' : ''}`; setStatus(m, p); };

  function stats(d) {
    const w = d.lines.flatMap(l => l.words), n = w.length || 1;
    const both = w.filter(x => x.s === 'both').length, lyr = w.filter(x => x.s === 'lyrics').length, unsure = w.filter(x => x.s === 'heard' && x.c < 0.6).length, edited = w.filter(x => x.s === 'edited').length;
    return { n: w.length, both, lyr, unsure, edited, conf: d.mode === 'merged' ? (both + edited) / n : w.filter(x => x.s === 'edited' || x.c >= 0.6).length / n };
  }

  async function find(r, opts = {}) {
    const s = st(); if (s.busy) return; s.stop = false; s.busy = 'Starting'; rerender();
    try {
      let d = s.data[r.id] || null;
      const pref = s.model && s.model !== 'auto' ? s.model : undefined;
      let heard = !opts.relisten && d && d.heard && (!pref || d.whisper === pref) ? d.heard : null, whisper = d && d.whisper;
      if (!heard) {
        stage(`Separating the vocals of ${r.name}`); await Sections.studio.ensureStems(r);
        if (!r.acapBuf) throw new Error('the vocals could not be separated');
        // the speech model runs in the background AI worker (the page stays smooth); on the page only if that fails
        const a = r.acapBuf, chs = [0, 1].map(c => a.getChannelData(Math.min(c, a.numberOfChannels - 1)).slice());
        try { const res = await AIW.listen(chs, a.sampleRate, pref, (m, p) => stage(m, p), () => st().stop); heard = res.lines; whisper = res.model; }
        catch (e) { if (e.message === 'stopped') throw e; console.warn('lyrics in worker failed, using the page', e); heard = await Lyrics.listen(r.acapBuf, (m, p) => stage(m, p), () => st().stop, pref); whisper = Lyrics.modelName(); }
      }
      const dur = r.buffer.duration;
      let lines = null, src = null, note = null;
      const pasted = (opts.paste ?? '').trim();
      if (pasted) { lines = Lyrics.parseLyrics(pasted, /^\s*\[\d+:\d+/m.test(pasted) ? pasted : null); src = { kind: 'pasted' }; }
      else if (opts.cand) { lines = Lyrics.parseLyrics(opts.cand.plainLyrics, opts.cand.syncedLyrics); src = { kind: 'lrclib', title: opts.cand.trackName, artist: opts.cand.artistName, id: opts.cand.id }; }
      else if (!opts.heardOnly) {
        stage('Looking up the published lyrics');
        try {
          const nm = guessNames(r), q = Lyrics.cleanName(r.name), res = Lyrics.rank(await Lyrics.search(q, s.artist[r.id] ?? nm.artist, s.title[r.id] ?? nm.title).then(x => x.length ? x : Lyrics.search(q)), r.name, dur);
          s.cands[r.id] = res.slice(0, 6).map(x => x.r);
          const top = res[0];
          if (top && (top.dd <= 12 || top.score > 0)) { lines = Lyrics.parseLyrics(top.r.plainLyrics, top.r.syncedLyrics); src = { kind: 'lrclib', title: top.r.trackName, artist: top.r.artistName, id: top.r.id }; }
          else note = res.length ? 'Lyrics were found, but none for a song of this length. Pick one below if it is the same song, or paste the lyrics.' : `No published lyrics found for “${q}”. Rename the song “Artist - Title” or paste the lyrics.`;
        } catch (e) { note = e.unreachable ? 'The lyrics library (lrclib.net) can’t be reached from here, so these are the words as heard. Paste the lyrics to confirm them word by word; in the installed app or on your PC the lookup is automatic.' : 'Lyrics lookup failed: ' + (e.message || e); }
      }
      let out;
      if (lines && lines.length) {
        const m = Lyrics.merge(heard, lines, dur), ok = m.refWords ? m.matched / m.refWords : 0;
        if (ok < 0.25 && heard.length) { out = { mode: 'heard', lines: heard, heard, src: null, note: `The lyrics ${src.kind === 'pasted' ? 'you pasted' : `found (${src.title} – ${src.artist})`} match only ${Math.round(ok * 100)}% of what is sung, so they are probably for another song or version. Showing the words as heard.`, rejected: src }; }
        else out = { mode: 'merged', lines: m.lines, heard, src, matched: m.matched, refWords: m.refWords, heardMatched: m.heardMatched, note };
      } else out = { mode: 'heard', lines: heard, heard, src: null, note };
      out.created = Date.now(); out.whisper = whisper || 'Whisper'; out.sepModel = r.stemModel || 'quick';
      s.data[r.id] = out; save(r); if (typeof Game !== 'undefined') Game.addXP(out.mode === 'merged' ? 20 : 10, 'Lyrics');
      setStatus(`${r.name}: lyrics ready`, 1);
    } catch (e) { if (e.message !== 'stopped') { console.error(e); toast('Lyrics failed: ' + esc(e.message || e), 8000); } else setStatus('Stopped', 1); }
    finally { s.busy = null; rerender(); }
  }

  function render(m) {
    const s = st(), list = songs();
    if (!list.length) { m.innerHTML = `<div class="stack"><div class="card stack"><h2>Lyrics</h2><p class="muted">Find the words of a song: the vocals are separated, listened to by a speech model on this device, and checked against the published lyrics. Add a song first.</p><div class="row"><label class="btn primary" for="addIn">Add a song</label></div></div></div>`; return; }
    if (!s.song || !list.find(r => r.id === s.song)) s.song = (S.song && list.find(r => r.id === S.song.id) || list[0]).id;
    const r = list.find(x => x.id === s.song), d = s.data[r.id], busy = !!s.busy;
    loadSaved(r);
    const opts = list.map(x => `<option value="${x.id}" ${x.id === s.song ? 'selected' : ''}>${esc(x.name.replace(/\.[^.]+$/, ''))}${x.source === 'demo' ? ' (example)' : ''}</option>`).join('');
    const cands = s.cands[r.id] || [];
    m.innerHTML = `<div class="stack">
      <div class="card stack">
        <div class="row between"><h2>Lyrics</h2><span class="pill">Heard on this device · checked against published lyrics</span></div>
        <select id="lySong" style="width:100%;min-width:0;max-width:100%">${opts}</select>
        <div class="row"><input type="text" id="lyArtist" placeholder="Artist" value="${esc(s.artist[r.id] ?? guessNames(r).artist)}" style="flex:1 1 140px;min-width:0" aria-label="Artist"><input type="text" id="lyTitle" placeholder="Song title" value="${esc(s.title[r.id] ?? guessNames(r).title)}" style="flex:2 1 180px;min-width:0" aria-label="Song title">${s.choices && s.choices.length > 1 ? `<select id="lyModel" aria-label="Accuracy"><option value="auto" ${!s.model || s.model === 'auto' ? 'selected' : ''}>Accuracy: automatic</option>${s.choices.map(c => `<option value="${c.id}" ${s.model === c.id ? 'selected' : ''}>${c.id === 'small' ? 'Most accurate (slower)' : 'Fast'}</option>`).join('')}</select>` : ''}</div>
        <div class="row">
          <button class="primary big" id="lyGo" ${busy ? 'disabled' : ''}>${busy ? 'Working…' : d ? 'Find again' : 'Find the lyrics'}</button>
          ${busy ? '<button id="lyStop">Stop</button>' : `<button class="ghost" id="lyPasteT">${s.showPaste ? 'Hide pasted lyrics' : 'Paste lyrics'}</button>`}
          <span class="small muted" id="lyStage">${busy ? esc(s.busy) + (s.pct ? ' · ' + Math.round(s.pct * 100) + '%' : '') : ''}</span>
        </div>
        ${s.showPaste && !busy ? `<div class="stack tight"><textarea id="lyPaste" rows="7" placeholder="Paste the lyrics here (plain text, or .lrc with [mm:ss] times). They are lined up with the singing; words the recording confirms are marked." style="width:100%;padding:8px 10px">${esc(s.paste)}</textarea><div class="row"><button id="lyUsePaste" class="primary">Line these up with the singing</button></div></div>` : ''}
        ${cands.length > 1 && !busy ? `<div class="row small"><span class="muted">Other matches:</span><select id="lyCand" style="min-width:0;max-width:100%"><option value="">Choose…</option>${cands.map((c, i) => `<option value="${i}">${esc(c.trackName)} – ${esc(c.artistName)}${c.duration ? ' (' + fmtSec(c.duration).replace(/\.\d$/, '') + ')' : ''}</option>`).join('')}</select></div>` : ''}
        <p class="small muted">The vocals are separated${Sections.studio.aiOK() ? ' with the trained model' : ' (quick split on this device)'}, then a speech model (Whisper, about 80 MB, downloaded once) listens to them here; nothing is uploaded. Only the song’s name is sent to the lyrics library to look the words up. Lyrics are copyrighted: use them for your own practice.</p>
      </div>
      ${d ? resultHtml(r, d) : ''}
    </div>`;
    wire(m, r);
  }
  function wordHtml(w, li, wi) {
    const cls = w.s === 'lyrics' ? 'ly-miss' : w.s === 'heard' && w.c < 0.6 ? 'ly-unsure' : w.s === 'both' ? 'ly-ok' : w.s === 'edited' ? 'ly-ed' : '';
    const tip = w.s === 'both' ? 'Heard and in the published lyrics' : w.s === 'lyrics' ? 'In the published lyrics, not clearly heard' : w.s === 'edited' ? 'Corrected by you' : `Heard (${Math.round(w.c * 100)}% sure)`;
    return `<span class="ly-w ${cls}" data-w="${li}:${wi}" title="${tip}">${esc(w.w)}</span>`;
  }
  function resultHtml(r, d) {
    const S2 = stats(d), pct = v => Math.round(v * 100) + '%', s = st();
    if (!S2.n) return `<div class="card stack"><div class="row between"><h2>${esc(r.name.replace(/\.[^.]+$/, ''))}</h2><span class="pill">No singing found</span></div><p class="small">No sung words were heard in this song. If it does have vocals (very quiet, heavily effected, or mixed far back), paste the lyrics and they will be lined up as well as the vocals allow.</p>${d.note && d.src ? `<p class="small" style="color:var(--warn)">${esc(d.note)}</p>` : ''}</div>`;
    const head = d.mode === 'merged'
      ? `<b>${pct(S2.conf)}</b> of the words are confirmed: heard in the recording and in the ${d.src.kind === 'pasted' ? 'lyrics you pasted' : 'published lyrics'}${S2.lyr ? `; ${S2.lyr} word${S2.lyr > 1 ? 's' : ''} only in the lyrics (dotted)` : ''}.`
      : `Words as heard. <b>${S2.unsure}</b> of ${S2.n} are uncertain (wavy underline); check them, or paste the lyrics to confirm every word.`;
    const sel = s.sel && s.sel.song === r.id ? s.sel.lines : null;
    const pl = k => `<button data-lyplay="${k}" class="${s.playing === k && Player.playing ? 'on' : ''}">${s.playing === k && Player.playing ? 'Stop' : k === 'song' ? 'Play song' : 'Vocals only'}</button>`;
    return `<div class="card stack">
      <div class="row between"><h2>${esc(r.name.replace(/\.[^.]+$/, ''))}</h2><span class="pill">${d.mode === 'merged' ? (d.src.kind === 'pasted' ? 'Pasted lyrics, lined up' : 'LRCLIB lyrics, lined up') : 'Heard only'}</span></div>
      <p class="small">${head}</p>
      ${d.note ? `<p class="small" style="color:var(--warn)">${esc(d.note)}</p>` : ''}
      ${d.mode === 'merged' && d.src.kind === 'lrclib' ? `<p class="small muted">Lyrics: ${esc(d.src.title)} – ${esc(d.src.artist)}, from lrclib.net (community-made).</p>` : ''}
      <div class="row">${pl('song')}${r.acapBuf ? pl('voc') : ''}<button id="lyLrc" class="ghost">Save .lrc</button><button id="lyTxt" class="ghost">Save .txt</button><button id="lyCopy" class="ghost">Copy</button></div>
      <p class="small muted">Tap a time to play from there; tap a word to correct it. <b>To clip lines:</b> tick the box of the first line, then the last; everything between is picked.</p>
      <div class="ly-lines" id="lyLines">${d.lines.map((l, li) => `<div class="ly-line${sel && li >= sel[0] && li <= sel[1] ? ' sel' : ''}" data-line="${li}"><button class="ly-pick" data-pick="${li}" aria-label="Pick this line" title="Pick lines to clip"></button><button class="ly-t mono" data-seek="${l.t}">${fmtSec(l.t).replace(/\.\d$/, '')}</button><span class="ly-text">${l.words.map((w, wi) => wordHtml(w, li, wi)).join(' ')}</span></div>`).join('')}</div>
      ${sel ? clipBarHtml(r, d, sel) : ''}
      <p class="small muted">Heard by ${esc(d.whisper || d.model || 'Whisper')} on ${/mdx/.test(d.sepModel || '') ? 'vocals separated by the vocal model' : 'roughly separated vocals'}. Sung words are harder than speech: fast rap, heavy effects and stacked harmonies are where it slips.</p>
    </div>`;
  }
  // ---------- clipping a group of lines ----------
  function clipBarHtml(r, d, sel) {
    const s = st(), [a, b] = Lyrics.span(d, sel[0], sel[1], r.buffer.duration), src = (s.clipSrc === 'acap' && !r.acapBuf) || (s.clipSrc === 'inst' && !r.instBuf) ? 'orig' : (s.clipSrc || 'orig'), DLI = '<svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
    const srcs = [['orig', 'Full song', true], ['acap', 'Vocals only', !!r.acapBuf], ['inst', 'Instrumental', !!r.instBuf]];
    return `<div class="ly-clipbar" id="lyClip">
      <div class="row between"><b>${sel[0] === sel[1] ? `Line ${sel[0] + 1}` : `Lines ${sel[0] + 1}–${sel[1] + 1}`} · ${fmtSec(a)}–${fmtSec(b)} <span class="muted">(${(b - a).toFixed(1)} s)</span></b><button class="icon" id="lyClipX" aria-label="Clear the picked lines" title="Clear"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="row"><div class="seg">${srcs.map(([k, l, ok]) => `<button data-csrc="${k}" class="${src === k ? 'on' : ''}" ${ok ? '' : 'disabled title="Remove the vocals first (Song → Instrumental)"'}>${l}</button>`).join('')}</div>
        <button id="lyClipPlay">${s.clipPlaying && Player.playing ? 'Stop' : 'Play'}</button><label class="chk small"><input type="checkbox" id="lyClipLoop" ${s.clipLoop ? 'checked' : ''}> Loop</label></div>
      <div class="row"><button class="primary" id="lyClipKeep">Save as clip</button><button data-lcdl="wav">${DLI}Download</button><button data-lcdl="mp3">${DLI}MP3</button><button class="ghost" id="lyClipWords">Copy the words</button>${!r.instBuf ? '<button class="ghost" id="lyClipInst">Remove vocals for an instrumental clip</button>' : ''}</div>
    </div>`;
  }
  function wireClip(m, r, d) {
    const s = st(), bar = m.querySelector('#lyClip'); if (!bar) return; const sel = s.sel.lines, [a, b] = Lyrics.span(d, sel[0], sel[1], r.buffer.duration), C = Sections.studio.cut;
    const src = () => { const k = s.clipSrc || 'orig'; return (k === 'acap' && !r.acapBuf) || (k === 'inst' && !r.instBuf) ? 'orig' : k; };
    const words = () => d.lines.slice(sel[0], sel[1] + 1).map(l => l.words.map(w => w.w).join(' ')).join(' / ');
    const stopTxt = () => { s.clipPlaying = false; const pb = m.querySelector('#lyClipPlay'); if (pb) pb.textContent = 'Play'; };
    const playIt = () => { s.playing = null; s.clipPlaying = true; C.playRange(C.srcBuf(r, src()), a, b, !!s.clipLoop, stopTxt); const pb = m.querySelector('#lyClipPlay'); if (pb) pb.textContent = 'Stop'; };
    bar.querySelector('#lyClipX').onclick = () => { s.sel = null; if (s.clipPlaying) Player.stop(); stopTxt(); render(m); };
    bar.querySelectorAll('[data-csrc]').forEach(x => x.onclick = () => { s.clipSrc = x.dataset.csrc; const was = s.clipPlaying && Player.playing; render(m); if (was) playIt(); });
    bar.querySelector('#lyClipPlay').onclick = () => { if (s.clipPlaying && Player.playing) { Player.stop(); stopTxt(); } else playIt(); };
    bar.querySelector('#lyClipLoop').onchange = e => { s.clipLoop = e.target.checked; if (s.clipPlaying && Player.playing) playIt(); };
    const nm = () => `${IO.safeName(r.name.replace(/\.[^.]+$/, ''))}_lines-${sel[0] + 1}-${sel[1] + 1}_${{ orig: 'song', acap: 'vocals', inst: 'instrumental' }[src()]}`;
    bar.querySelectorAll('[data-lcdl]').forEach(x => x.onclick = () => C.rightsInline(bar, () => C.downloadPart(x, C.cutBuf(C.srcBuf(r, src()), a, b), nm(), x.dataset.lcdl)));
    bar.querySelector('#lyClipKeep').onclick = async () => {
      const w = words(), name = await Dialog.prompt('Save clip', `“${w.slice(0, 48)}${w.length > 48 ? '…' : ''}” · ${{ orig: 'full mix', acap: 'vocals', inst: 'instrumental' }[src()]}`, 'Clip name'); if (!name) return;
      await C.keepClip(r, { t0: a, t1: b, src: src(), name, lyrics: w });
      toast(`Clip saved: ${esc(name)}. Find it in My Library → Clips, or put it in Song Builder.`, 6000);
    };
    bar.querySelector('#lyClipWords').onclick = async () => { try { await navigator.clipboard.writeText(words().replace(/ \/ /g, '\n')); toast('Words copied'); } catch (e) { toast('Copy is blocked here.'); } };
    const li = bar.querySelector('#lyClipInst'); if (li) li.onclick = () => { if (s.clipPlaying) Player.stop(); Sections.studio.quick(r, 'inst'); };
  }
  function wire(m, r) {
    const s = st();
    m.querySelector('#lySong').onchange = e => { s.song = e.target.value; Player.stop(); render(m); };
    m.querySelector('#lyArtist').oninput = e => { s.artist[r.id] = e.target.value; };
    m.querySelector('#lyTitle').oninput = e => { s.title[r.id] = e.target.value; };
    const ms = m.querySelector('#lyModel'); if (ms) ms.onchange = () => { s.model = ms.value; };
    if (!s.choices) Lyrics.choices().then(c => { s.choices = c; if (c.length > 1) render(m); }).catch(() => { s.choices = []; });
    m.querySelector('#lyGo').onclick = () => find(r, {}); // finding again reuses what was heard and redoes the lookup
    const stop = m.querySelector('#lyStop'); if (stop) stop.onclick = () => { s.stop = true; stage('Stopping…'); };
    const pt = m.querySelector('#lyPasteT'); if (pt) pt.onclick = () => { s.showPaste = !s.showPaste; render(m); };
    const pa = m.querySelector('#lyPaste'); if (pa) pa.oninput = () => { s.paste = pa.value; };
    const up = m.querySelector('#lyUsePaste'); if (up) up.onclick = () => { if (!s.paste.trim()) { toast('Paste the lyrics first.'); return; } s.showPaste = false; find(r, { paste: s.paste }); };
    const cs = m.querySelector('#lyCand'); if (cs) cs.onchange = () => { const c = (s.cands[r.id] || [])[+cs.value]; if (c) find(r, { cand: c }); };
    const d = s.data[r.id]; if (!d) return;
    m.querySelectorAll('[data-lyplay]').forEach(b => b.onclick = () => play(r, b.dataset.lyplay, 0));
    m.querySelectorAll('[data-seek]').forEach(b => b.onclick = () => play(r, s.playing && Player.playing ? s.playing : 'song', Math.max(0, +b.dataset.seek - 0.3), true));
    m.querySelector('#lyLrc').onclick = () => IO.save(r.name.replace(/\.[^.]+$/, '') + '.lrc', new Blob([Lyrics.toLrc(d, d.src && d.src.kind === 'lrclib' ? { title: d.src.title, artist: d.src.artist } : { title: r.name.replace(/\.[^.]+$/, '') })], { type: 'text/plain' }));
    m.querySelector('#lyTxt').onclick = () => IO.save(r.name.replace(/\.[^.]+$/, '') + ' lyrics.txt', new Blob([Lyrics.toText(d)], { type: 'text/plain' }));
    m.querySelector('#lyCopy').onclick = async () => { try { await navigator.clipboard.writeText(Lyrics.toText(d)); toast('Lyrics copied'); } catch (e) { toast('Copy is blocked here; use Save .txt.'); } };
    m.querySelectorAll('.ly-w').forEach(el => el.onclick = () => editWord(r, el));
    // tick the first line, then the last: everything between is picked; tick an end again to shrink, the only line to clear
    m.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => {
      const i = +b.dataset.pick, cur = s.sel && s.sel.song === r.id ? s.sel.lines : null; let a = i, z = i;
      if (cur) { const [p, q] = cur; if (p === q && p === i) { s.sel = null; render(m); return; } if (i < p) { a = i; z = q; } else if (i > q) { a = p; z = i; } else if (i === p) { a = p + 1; z = q; } else if (i === q) { a = p; z = q - 1; } else { a = p; z = i; } }
      s.sel = { song: r.id, lines: [a, z] }; if (s.clipPlaying) { Player.stop(); s.clipPlaying = false; } const keep = document.getElementById('lyLines')?.scrollTop; render(m); const ll = document.getElementById('lyLines'); if (ll && keep != null) ll.scrollTop = keep;
    });
    wireClip(m, r, d);
    if (unFrame) unFrame(); unFrame = Player.onFrame(t => highlight(t));
    if (unState) unState(); unState = Player.onState(() => { if (!Player.playing && S.section === 'lyrics') { m.querySelectorAll('[data-lyplay]').forEach(b => { b.classList.remove('on'); b.textContent = b.dataset.lyplay === 'song' ? 'Play song' : 'Vocals only'; }); } });
  }
  let lastNow = null;
  function highlight(t) {
    const s = st(), r = songs().find(x => x.id === s.song), d = r && s.data[r.id]; if (!d || S.section !== 'lyrics' || !s.playing) return;
    let hit = null; d.lines.forEach((l, li) => l.words.forEach((w, wi) => { if (t >= w.t && t < w.t + Math.max(0.15, w.d || 0.3)) hit = li + ':' + wi; }));
    if (hit === lastNow) return; const host = document.getElementById('lyLines'); if (!host) return;
    if (lastNow) { const o = host.querySelector(`[data-w="${lastNow}"]`); if (o) o.classList.remove('now'); }
    lastNow = hit; if (hit) { const el = host.querySelector(`[data-w="${hit}"]`); if (el) { el.classList.add('now'); const line = el.closest('.ly-line'); if (line && line.dataset.line !== host.dataset.cur) { host.dataset.cur = line.dataset.line; const rc = line.getBoundingClientRect(); if (rc.top < 80 || rc.bottom > innerHeight - 80) line.scrollIntoView({ block: 'center', behavior: 'smooth' }); } } }
  }
  async function play(r, k, from, keep) {
    const s = st();
    if (!keep && Player.playing && s.playing === k) { Player.stop(); s.playing = null; return; }
    const buf = k === 'voc' && r.acapBuf ? r.acapBuf : r.buffer; s.playing = k;
    await Player.play([{ buf }], { from, onEnd: () => { s.playing = null; } });
    document.querySelectorAll('[data-lyplay]').forEach(b => { const on = b.dataset.lyplay === k; b.classList.toggle('on', on); b.textContent = on ? 'Stop' : b.dataset.lyplay === 'song' ? 'Play song' : 'Vocals only'; });
  }
  function editWord(r, el) {
    const s = st(), d = s.data[r.id], [li, wi] = el.dataset.w.split(':').map(Number), w = d.lines[li].words[wi];
    const inp = document.createElement('input'); inp.type = 'text'; inp.value = w.w; inp.className = 'ly-edit'; inp.style.width = Math.max(4, w.w.length + 2) + 'ch';
    el.replaceWith(inp); inp.focus(); inp.select();
    let done = false; const fin = ok => { if (done) return; done = true; const v = inp.value.trim(); if (ok && v && v !== w.w) { const parts = v.split(/\s+/); const step = (w.d || 0.3) / parts.length; d.lines[li].words.splice(wi, 1, ...parts.map((p, i) => ({ w: p, t: +(w.t + i * step).toFixed(2), d: +step.toFixed(2), s: 'edited', c: 1 }))); save(r); } else if (ok && !v) { d.lines[li].words.splice(wi, 1); save(r); } rerender(); };
    inp.onkeydown = e => { if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); };
    inp.onblur = () => fin(true);
  }
  function leave() { if (unFrame) { unFrame(); unFrame = null; } if (unState) { unState(); unState = null; } }
  if (!document.getElementById('lyCss')) { const c = document.createElement('style'); c.id = 'lyCss'; c.textContent = `.ly-lines{display:flex;flex-direction:column;gap:6px;max-height:min(70vh,900px);overflow:auto;padding-right:4px}.ly-line{display:flex;gap:10px;align-items:baseline;line-height:1.55}.ly-t{min-height:28px;padding:0 8px;font-size:12px;flex:none;color:var(--muted)}.ly-text{flex:1;min-width:0;font-size:16px}.ly-w{cursor:pointer;border-radius:4px;padding:0 1px}.ly-w:hover{background:var(--panel3)}.ly-miss{color:var(--muted);text-decoration:underline dotted;text-underline-offset:3px}.ly-unsure{text-decoration:underline wavy var(--warn);text-underline-offset:3px}.ly-ed{color:var(--good)}.ly-w.now{background:color-mix(in srgb,var(--accent) 30%,transparent);color:var(--fg)}.ly-edit{min-height:26px!important;padding:0 4px!important;font-size:15px}`; document.head.appendChild(c); }
  Sections.lyrics = { dataFor: r => { loadSaved(r); return st().data[r.id] || null; }, render, leave, history: () => ({ undo: false, redo: false }), save: () => { const b = document.querySelector('#lyLrc'); if (b) b.click(); else toast('Find the lyrics first.'); }, _find: find };
})();
