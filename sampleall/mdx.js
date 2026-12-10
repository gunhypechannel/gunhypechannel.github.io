// mdx.js - vocal separation with an MDX-Net model (UVR "Kim_Vocal_2", run with ONNX Runtime), entirely in a
// background worker so the page stays responsive. Input: the song at 44.1 kHz, stereo. Output: the vocals; the
// instrumental is the song minus the vocals, so nothing else in the mix is altered. Loaded by ai-worker.js.
'use strict';
const MDX = (() => {
const CACHE = 'sampleall-mdx-v1';
let ort = null, session = null, ep = null, cfg = null;

// ---------- FFT for sizes 2^k * m (m small and odd: 7680 = 512 * 15, 6144 = 2048 * 3) ----------
function makeFFT(N) {
  let P = 1; while (N % (P * 2) === 0) P *= 2; const M = N / P, bits = Math.log2(P);
  const rev = new Uint32Array(P); for (let i = 0; i < P; i++) { let x = i, y = 0; for (let b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; } rev[i] = y; }
  const tr = new Float64Array(P / 2), ti = new Float64Array(P / 2); for (let k = 0; k < P / 2; k++) { tr[k] = Math.cos(-2 * Math.PI * k / P); ti[k] = Math.sin(-2 * Math.PI * k / P); }
  const WR = new Float64Array(P * M), WI = new Float64Array(P * M); for (let n2 = 0; n2 < P; n2++) for (let k1 = 0; k1 < M; k1++) { const a = -2 * Math.PI * n2 * k1 / N; WR[n2 * M + k1] = Math.cos(a); WI[n2 * M + k1] = Math.sin(a); }
  const DR = new Float64Array(M * M), DI = new Float64Array(M * M); for (let a = 0; a < M; a++) for (let b = 0; b < M; b++) { const ang = -2 * Math.PI * ((a * b) % M) / M; DR[a * M + b] = Math.cos(ang); DI[a * M + b] = Math.sin(ang); }
  const cr = new Float64Array(N), ci = new Float64Array(N); // columns: k1 * P + n2
  function fft2(off, inv) { // radix-2 in place on cr/ci[off .. off+P)
    for (let i = 0; i < P; i++) { const j = rev[i]; if (j > i) { let t = cr[off + i]; cr[off + i] = cr[off + j]; cr[off + j] = t; t = ci[off + i]; ci[off + i] = ci[off + j]; ci[off + j] = t; } }
    const sg = inv ? -1 : 1;
    for (let size = 2; size <= P; size *= 2) { const half = size / 2, step = P / size;
      for (let i = 0; i < P; i += size) for (let j = 0; j < half; j++) { const k = j * step, c = tr[k], s = ti[k] * sg, a = off + i + j, b = a + half; const orr = cr[b] * c - ci[b] * s, oi = cr[b] * s + ci[b] * c; cr[b] = cr[a] - orr; ci[b] = ci[a] - oi; cr[a] += orr; ci[a] += oi; } }
  }
  // xr/xi -> XR/XI (unnormalised; the inverse uses conjugate kernels, caller divides by N)
  return function (xr, xi, XR, XI, inv) {
    const sg = inv ? -1 : 1;
    for (let n2 = 0; n2 < P; n2++) for (let k1 = 0; k1 < M; k1++) {
      let sr = 0, si = 0; for (let n1 = 0; n1 < M; n1++) { const x0 = xr[P * n1 + n2], y0 = xi ? xi[P * n1 + n2] : 0, d = n1 * M + k1, c = DR[d], s = DI[d] * sg; sr += x0 * c - y0 * s; si += x0 * s + y0 * c; }
      const w = n2 * M + k1, c = WR[w], s = WI[w] * sg; cr[k1 * P + n2] = sr * c - si * s; ci[k1 * P + n2] = sr * s + si * c;
    }
    for (let k1 = 0; k1 < M; k1++) { fft2(k1 * P, inv); for (let k2 = 0; k2 < P; k2++) { XR[k1 + M * k2] = cr[k1 * P + k2]; XI[k1 + M * k2] = ci[k1 * P + k2]; } }
  };
}

// ---------- model ----------
const unb64 = s => { const b = atob(s.trim()), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
async function getText(u) { for (let k = 0; k < 3; k++) { try { const r = await fetch(u); if (r.ok) return await r.text(); } catch (e) { if (k === 2) throw e; } await new Promise(r => setTimeout(r, 700 * (k + 1))); } throw new Error('model file missing: ' + u); }
async function modelBytes(base, man, progress) {
  const ck = base + 'model.' + man.sha; let cache = null; try { cache = await caches.open(CACHE); } catch (e) { }
  if (cache) try { const hit = await cache.match(ck); if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); if (b.length === man.bytes) return b; } } catch (e) { }
  const out = new Uint8Array(man.bytes); let at = 0;
  for (const p of man.parts) { const b = unb64(await getText(/^(https?:)?\//.test(p) ? p : base + p)); out.set(b, at); at += b.length; progress('Loading the vocal model (about ' + Math.round(man.bytes / 1e6) + ' MB, first time only)', at / man.bytes); }
  if (at !== man.bytes) throw new Error('vocal model incomplete');
  if (cache) try { await cache.put(ck, new Response(out)); } catch (e) { }
  return out;
}
let BASE_URL = '';
async function load(base, progress) {
  BASE_URL = base;
  if (session) return;
  cfg = await (await fetch(base + 'manifest.json')).json();
  ort = await SEP.loadOrt(); const threads = ort.env.wasm.numThreads || 1;
  const bytes = await modelBytes(base, cfg, progress);
  let gpu = false; try { gpu = !!(self.navigator && navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { }
  if (gpu) { try { session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' }); ep = 'webgpu'; } catch (e) { session = null; } }
  if (!session) { session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); ep = 'cpu' + (threads > 1 ? ' x' + threads : ''); }
}

// ---------- separation ----------
async function separate(L, R, progress) {
  const NFFT = cfg.nfft, HOP = cfg.hop, DF = cfg.dimF, DT = cfg.dimT, COMP = cfg.compensate, BINS = NFFT / 2 + 1;
  const trim = NFFT / 2, chunk = HOP * (DT - 1), gen = chunk - 2 * trim, n = L.length, pad = gen - (n % gen);
  const total = trim + n + pad + trim, xs = [L, R].map(x => { const o = new Float32Array(total); o.set(x, trim); return o; });
  const outs = [new Float32Array(total), new Float32Array(total)];
  const fft = makeFFT(NFFT), win = new Float64Array(NFFT); for (let i = 0; i < NFFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT);
  const fr = new Float64Array(NFFT), Fr = new Float64Array(NFFT), Fi = new Float64Array(NFFT), zr = new Float64Array(NFFT), zi = new Float64Array(NFFT);
  const plane = DF * DT, inp = new Float32Array(4 * plane), padded = new Float32Array(chunk + NFFT), ola = new Float64Array(chunk + NFFT), wsum = new Float64Array(chunk + NFFT);
  const steps = Math.ceil((total - 2 * trim) / gen); let done = 0; const t0 = Date.now();
  for (let i = 0; i < total - 2 * trim; i += gen) {
    // a new song's analysis or lyrics (priority jobs) go first: wait here, between chunks, until they finish
    while (self.__prio) await self.__prio;
    // STFT of both channels (centered, reflect padding, periodic Hann), bins 0..DF-1
    for (let ch = 0; ch < 2; ch++) {
      const x = xs[ch], h = NFFT / 2;
      for (let j = 0; j < chunk; j++) padded[h + j] = x[i + j];
      for (let j = 1; j <= h; j++) { padded[h - j] = x[i + Math.min(j, chunk - 1)]; padded[h + chunk - 1 + j] = x[i + Math.max(0, chunk - 1 - j)]; }
      for (let f = 0; f < DT; f++) {
        const o = f * HOP; for (let j = 0; j < NFFT; j++) fr[j] = padded[o + j] * win[j];
        fft(fr, null, Fr, Fi, false);
        for (let b = 0; b < DF; b++) { inp[(ch * 2) * plane + b * DT + f] = Fr[b]; inp[(ch * 2 + 1) * plane + b * DT + f] = Fi[b]; }
      }
    }
    let res; try { res = await session.run({ input: new ort.Tensor('float32', inp, [1, 4, DF, DT]) }); }
    catch (e) { if (ep !== 'webgpu') throw e; // the graphics chip gave up (memory, driver): carry on with the CPU
      console.warn('vocal model: GPU failed, using the CPU', e); session = await ort.InferenceSession.create(await modelBytes(BASE_URL, cfg, () => {}), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); ep = 'cpu';
      res = await session.run({ input: new ort.Tensor('float32', inp, [1, 4, DF, DT]) }); }
    const o = res.output.data;
    // inverse STFT: Hermitian spectrum (zero above DF), overlap-add with window, normalised by the summed squared window
    for (let ch = 0; ch < 2; ch++) {
      ola.fill(0); wsum.fill(0);
      for (let f = 0; f < DT; f++) {
        zr.fill(0); zi.fill(0);
        for (let b = 0; b < DF; b++) { zr[b] = o[(ch * 2) * plane + b * DT + f]; zi[b] = o[(ch * 2 + 1) * plane + b * DT + f]; }
        for (let k = 1; k < NFFT - BINS + 1; k++) { zr[NFFT - k] = zr[k]; zi[NFFT - k] = -zi[k]; }
        fft(zr, zi, Fr, Fi, true);
        const off = f * HOP; for (let j = 0; j < NFFT; j++) { ola[off + j] += Fr[j] / NFFT * win[j]; wsum[off + j] += win[j] * win[j]; }
      }
      const out = outs[ch], h = NFFT / 2;
      for (let j = trim; j < trim + gen; j++) { const w = wsum[h + j]; out[i + j] = w > 1e-8 ? ola[h + j] / w * COMP : 0; }
    }
    done++; const el = (Date.now() - t0) / 1000;
    progress('Separating the vocals', done / steps, done > 1 ? Math.round(el / done * (steps - done)) : null);
  }
  return outs.map(x => x.slice(trim, trim + n));
}

return { load, separate, ep: () => ep, model: () => cfg && cfg.model };
})();
