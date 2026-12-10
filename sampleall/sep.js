// sep.js - trained stem separation (HTDemucs by Meta AI, MIT) in the browser with onnxruntime-web on WebGPU.
// Model: the mixed-precision 21-piece browser export by monteslu (MIT, models/demucs), stored as base64 text parts
// because the artifact host serves text but not raw binary. The STFT / iSTFT / overlap-add around the network is a
// port of demucs-web by timcsy (MIT, https://github.com/timcsy/demucs-web).
// Everything runs on this device: the audio is never uploaded. Needs WebGPU (a recent desktop browser).
'use strict';
const SEP = (() => {
  const ORT_V = '1.22.0', ORT_DIST = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_V}/dist/`;
  const BASE = 'models/demucs/', CACHE = 'sampleall-demucs-v1';
  const SR = 44100, NFFT = 4096, HOP = 1024, SEG = 343980, BINS = 2048, FRAMES = 336, OVERLAP = 0.25, TRACKS = ['drums', 'bass', 'other', 'vocals'];
  // piece 0's input normalisation gives NaN in fp16 on WebGPU, so those nodes run on the CPU (per the model card)
  const CPU_NODES = ['/ReduceMean', '/Sub', '/Pow', '/ReduceMean_1', '/Clip', '/Sqrt', '/Add', '/Div', '/ReduceMean_2', '/Sub_1', '/Pow_1', '/ReduceMean_3', '/Clip_1', '/Sqrt_1', '/Add_1', '/Div_1'];

  const available = () => typeof navigator !== 'undefined' && !!navigator.gpu;
  // loads the first script that works: the copy in the app folder, then the internet as a fallback
  const here = p => new URL(p, self.location.href).href;
  function loadScript(urls, ok) {
    return new Promise((res, rej) => {
      const errs = []; let i = 0;
      const next = () => {
        if (ok()) return res(); if (i >= urls.length) return rej(new Error(errs.join('; ')));
        const u = urls[i++];
        if (typeof document === 'undefined') { try { importScripts(u); } catch (e) { errs.push(u.replace(/^.*\/\/([^/]+).*$/, '$1') + ': ' + (e.message || e)); } return next(); }
        const s = document.createElement('script'); s.src = u; s.async = true; s.onload = next; s.onerror = () => { errs.push((/^https?:\/\/(?!localhost)/.test(u) ? u.split('/')[2] : 'app folder') + ': blocked or offline'); s.remove(); next(); }; document.head.appendChild(s);
      };
      next();
    });
  }
  let ortP = null;
  function loadOrt() {
    if (ortP) return ortP;
    ortP = new Promise((res, rej) => {
      // several CPU threads when the page is cross-origin isolated (the PC app's server sends the headers for it)
      const done = () => { const ort = self.ort; ort.env.wasm.wasmPaths = local ? { mjs: here('vendor/ort/ort-wasm-simd-threaded.jsep.js'), wasm: here('vendor/ort/ort-wasm-simd-threaded.jsep.wasm') } : ORT_DIST; ort.env.wasm.numThreads = self.crossOriginIsolated && typeof document !== 'undefined' ? Math.max(1, Math.min(8, ((self.navigator && navigator.hardwareConcurrency) || 4) - 1)) : 1; /* in a background worker the multi-threaded engine never finishes starting (seen on Windows/Chrome): one thread there; the graphics chip does the heavy work */ res(ort); };
      let local = true;
      if (self.ort) return done();
      loadScript([here('vendor/ort/ort.webgpu.min.js')], () => !!self.ort).then(done, e1 => { local = false;
        loadScript([ORT_DIST + 'ort.webgpu.min.js'], () => !!self.ort).then(done, e2 => rej(new Error('ONNX Runtime could not be loaded (' + e1.message + '; ' + e2.message + ')'))); });
    }).catch(e => { ortP = null; throw e; });
    return ortP;
  }

  // ---------- model download (kept in the browser's cache after the first time) ----------
  const unb64 = s => { const b = atob(s.trim()), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
  async function openCache() { try { return await caches.open(CACHE); } catch (e) { return null; } }
  async function piece(cache, p) {
    const key = BASE + p.file;
    if (cache) try { const hit = await cache.match(key); if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if (b.length === p.bytes) return b; } } catch (e) { }
    const out = new Uint8Array(p.bytes); let at = 0;
    for (const part of p.parts) {
      let txt = null; for (let k = 0; k < 3 && txt == null; k++) { try { const r = await fetch(BASE + part); if (r.ok) txt = await r.text(); } catch (e) { if (k === 2) throw e; } if (txt == null) await new Promise(r => setTimeout(r, 600 * (k + 1))); }
      if (txt == null) throw new Error('model file missing: ' + part);
      const b = unb64(txt); out.set(b, at); at += b.length;
    }
    if (at !== p.bytes) throw new Error('model file incomplete: ' + p.file);
    if (cache) try { await cache.put(key, new Response(out, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (e) { }
    return out;
  }
  async function isCached() { const c = await openCache(); if (!c) return false; try { return !!(await c.match(BASE + 'htdemucs_p13.onnx')); } catch (e) { return false; } }

  let model = null;
  async function load(progress = () => {}) {
    if (model) return model;
    if (!available()) throw new Error('This browser has no WebGPU, which the trained separator needs');
    const ort = await loadOrt(), man = await (await fetch(BASE + 'manifest.json')).json(), cache = await openCache();
    const total = man.pieces.reduce((s, p) => s + p.bytes, 0); let got = 0;
    const sessions = [];
    for (let i = 0; i < man.pieces.length; i++) {
      const p = man.pieces[i], bytes = await piece(cache, p);
      sessions.push(await ort.InferenceSession.create(bytes, i === 0
        ? { executionProviders: [{ name: 'webgpu', forceCpuNodeNames: CPU_NODES }], graphOptimizationLevel: 'all' }
        : { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' }));
      got += p.bytes; progress('Loading the separation model', got / total);
    }
    return (model = { ort, man, sessions });
  }

  // ---------- STFT (Hann window, scaled by 1/sqrt(n), as Demucs expects) ----------
  const tw = (() => { const re = new Float64Array(NFFT / 2), im = new Float64Array(NFFT / 2); for (let k = 0; k < NFFT / 2; k++) { re[k] = Math.cos(-2 * Math.PI * k / NFFT); im[k] = Math.sin(-2 * Math.PI * k / NFFT); } return { re, im }; })();
  const rev = (() => { const bits = Math.log2(NFFT), r = new Uint32Array(NFFT); for (let i = 0; i < NFFT; i++) { let x = i, y = 0; for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; } r[i] = y; } return r; })();
  const hann = (() => { const w = new Float32Array(NFFT); for (let i = 0; i < NFFT; i++) w[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / NFFT)); return w; })();
  const fr = new Float64Array(NFFT), fi = new Float64Array(NFFT);
  // in place on fr/fi; inverse uses conjugate twiddles and 1/n
  function fft(inv) {
    for (let i = 0; i < NFFT; i++) { const j = rev[i]; if (j > i) { let t = fr[i]; fr[i] = fr[j]; fr[j] = t; t = fi[i]; fi[i] = fi[j]; fi[j] = t; } }
    const sg = inv ? -1 : 1;
    for (let size = 2; size <= NFFT; size *= 2) {
      const half = size / 2, step = NFFT / size;
      for (let i = 0; i < NFFT; i += size) for (let j = 0; j < half; j++) {
        const k = j * step, c = tw.re[k], s = tw.im[k] * sg, a = i + j, b = a + half;
        const orr = fr[b] * c - fi[b] * s, oi = fr[b] * s + fi[b] * c;
        fr[b] = fr[a] - orr; fi[b] = fi[a] - oi; fr[a] += orr; fi[a] += oi;
      }
    }
    if (inv) for (let i = 0; i < NFFT; i++) { fr[i] /= NFFT; fi[i] /= NFFT; }
  }
  function reflectPad(x, l, r) { const n = x.length, o = new Float32Array(l + n + r); for (let i = 0; i < l; i++) o[i] = x[Math.min(l - i, n - 1)]; o.set(x, l); for (let i = 0; i < r; i++) o[l + n + i] = x[Math.max(0, n - 2 - i)]; return o; }
  // model spectrogram input: channels [Lre, Lim, Rre, Rim] x BINS x FRAMES
  function specInput(segL, segR) {
    const pad = (HOP >> 1) * 3, padR = pad + Math.ceil(SEG / HOP) * HOP - SEG, mag = new Float32Array(4 * BINS * FRAMES), sc = 1 / Math.sqrt(NFFT), plane = BINS * FRAMES;
    [segL, segR].forEach((seg, ch) => {
      const x = reflectPad(reflectPad(seg, pad, padR), NFFT / 2, NFFT / 2);
      for (let f = 0; f < FRAMES; f++) {
        const o = (f + 2) * HOP; for (let i = 0; i < NFFT; i++) { fr[i] = x[o + i] * hann[i]; fi[i] = 0; } fft(false);
        for (let b = 0; b < BINS; b++) { mag[(ch * 2) * plane + b * FRAMES + f] = fr[b] * sc; mag[(ch * 2 + 1) * plane + b * FRAMES + f] = fi[b] * sc; }
      }
    });
    return mag;
  }
  // frequency-branch output of one track and channel back to a waveform of SEG samples
  function ispec(x, t, ch) {
    const plane = BINS * FRAMES, base = t * 4 * plane, nF = FRAMES + 4, len = (nF - 1) * HOP + NFFT, out = new Float32Array(len), wsum = new Float32Array(len), sc = Math.sqrt(NFFT);
    for (let f = 0; f < nF; f++) {
      const sf = f - 2; fr.fill(0); fi.fill(0);
      if (sf >= 0 && sf < FRAMES) for (let b = 0; b < BINS; b++) { fr[b] = x[base + (ch * 2) * plane + b * FRAMES + sf]; fi[b] = x[base + (ch * 2 + 1) * plane + b * FRAMES + sf]; }
      for (let k = 1; k < NFFT / 2; k++) { fr[NFFT - k] = fr[k]; fi[NFFT - k] = -fi[k]; }
      fft(true);
      const o = f * HOP; for (let i = 0; i < NFFT; i++) { out[o + i] += fr[i] * hann[i] * sc; wsum[o + i] += hann[i] * hann[i]; }
    }
    const off = NFFT / 2 + (HOP >> 1) * 3, res = new Float32Array(SEG);
    for (let i = 0; i < SEG; i++) { const w = wsum[off + i]; res[i] = w > 1e-8 ? out[off + i] / w : 0; }
    return res;
  }

  async function runPieces(m, mixData, magData) {
    const { ort, man, sessions } = m, map = { mix: new ort.Tensor('float32', mixData, [1, 2, SEG]), mag: new ort.Tensor('float32', magData, [1, 4, BINS, FRAMES]) };
    for (let i = 0; i < sessions.length; i++) {
      const p = man.pieces[i], feeds = {}; p.inputs.forEach(n => feeds[n] = map[n]);
      const out = await sessions[i].run(feeds); Object.assign(map, out);
    }
    return { x: map[man.outputs.freq].data, xt: map[man.outputs.time].data };
  }

  // L, R: 44.1 kHz channels. Returns { drums: [L, R], bass, other, vocals } at 44.1 kHz.
  async function separate(L, R, progress = () => {}) {
    const m = await load((msg, p) => progress(msg, p * 0.3));
    const n = L.length, stride = Math.floor(SEG * (1 - OVERLAP)), nSeg = Math.max(1, Math.ceil(Math.max(0, n - SEG) / stride) + 1);
    const outs = TRACKS.map(() => [new Float32Array(n), new Float32Array(n)]), wts = new Float32Array(n);
    let si = 0;
    for (let start = 0; start < n; start += stride) {
      const len = Math.min(SEG, n - start), sL = new Float32Array(SEG), sR = new Float32Array(SEG);
      sL.set(L.subarray(start, start + len)); sR.set(R.subarray(start, start + len));
      const mix = new Float32Array(2 * SEG); mix.set(sL, 0); mix.set(sR, SEG);
      const { x, xt } = await runPieces(m, mix, specInput(sL, sR));
      // linear fades over half a stride at both ends so neighbouring segments cross-fade
      const fade = i => Math.min(1, i / (stride * 0.5), (len - i) / (stride * 0.5));
      for (let t = 0; t < 4; t++) for (let ch = 0; ch < 2; ch++) {
        const fq = ispec(x, t, ch), o = outs[t][ch], tb = (t * 2 + ch) * SEG;
        for (let i = 0; i < len; i++) o[start + i] += (xt[tb + i] + fq[i]) * fade(i);
      }
      for (let i = 0; i < len; i++) wts[start + i] += fade(i);
      si++; progress('Separating with the trained model', 0.3 + 0.7 * si / nSeg);
      await new Promise(r => setTimeout(r, 0));
      if (start + SEG >= n) break;
    }
    for (const [a, b] of outs) for (let i = 0; i < n; i++) if (wts[i] > 0) { a[i] /= wts[i]; b[i] /= wts[i]; }
    return Object.fromEntries(TRACKS.map((k, t) => [k, outs[t]]));
  }
  return { loadScript, here, available, isCached, load, loadOrt, separate, SR, SIZE_MB: 126 };
})();
