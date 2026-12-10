// dsp.js - analysis engine: STFT features, tempo, key, drums, bass, melody, chords, sections, effects.
'use strict';
const DSP = (() => {
  // In a worker there is no UI to keep responsive, so yielding is skipped.
  const IN_WORKER = typeof window === 'undefined';
  const tick = IN_WORKER ? () => Promise.resolve() : () => new Promise(r => setTimeout(r, 0));
  const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midiHz = m => 440 * Math.pow(2, (m - 69) / 12);
  const noteName = m => NOTE[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pct = (arr, p) => { const s = Array.from(arr).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
  const mean = a => { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; };

  // ---------- FFT ----------
  const cache = {};
  function tables(n) {
    if (cache[n]) return cache[n];
    const bits = Math.log2(n), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0, x = i; for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), win = new Float32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    return (cache[n] = { rev, cos, sin, win });
  }
  function fft(re, im) {
    const n = re.length, { rev, cos, sin } = tables(n);
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  async function stft(x, n, hop, onFrame, progress) {
    const { win } = tables(n), re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2), norm = 4 / n;
    const frames = Math.max(1, Math.floor((x.length - n) / hop) + 1);
    for (let f = 0; f < frames; f++) {
      const o = f * hop;
      for (let i = 0; i < n; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * norm;
      onFrame(f, mag);
      if (f % 500 === 0) { progress && progress(f / frames); await tick(); }
    }
    return frames;
  }
  function centre(a, frames, stride) { const k = frames * stride; a.copyWithin(k, 0, a.length - k); a.fill(0, 0, k); }
  async function resample(buffer, sr) {
    const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * sr)), sr);
    const src = ctx.createBufferSource(); src.buffer = buffer; src.connect(ctx.destination); src.start();
    return (await ctx.startRendering()).getChannelData(0);
  }

  // ---------- frame features (22.05 kHz, n=1024, hop=256) ----------
  const SR = 22050, N = 1024, HOP = 256, FR = SR / HOP, BIN = SR / N;
  const NB = 24, BAND_EDGES = Array.from({ length: NB + 1 }, (_, i) => 30 * Math.pow(11000 / 30, i / NB));
  const bandOfBin = new Int16Array(N / 2).map((_, k) => { const f = k * BIN; for (let b = 0; b < NB; b++) if (f >= BAND_EDGES[b] && f < BAND_EDGES[b + 1]) return b; return -1; });
  const pcOfBin = new Int8Array(N / 2).map((_, k) => { const f = k * BIN; return f < 200 || f > 2500 ? -1 : ((Math.round(12 * Math.log2(f / 440)) + 69) % 12 + 12) % 12; });
  const SPEC_ROWS = 96;
  const specRowOfBin = new Int16Array(N / 2).map((_, k) => { const f = k * BIN; if (f < 40) return -1; return clamp(Math.floor(SPEC_ROWS * Math.log(f / 40) / Math.log(11000 / 40)), 0, SPEC_ROWS - 1); });
  const binRange = (lo, hi) => [Math.max(1, Math.round(lo / BIN)), Math.min(N / 2 - 1, Math.round(hi / BIN))];
  const DSP_BANDS_300 = BAND_EDGES.findIndex(e => e >= 300);
  const RANGES = { kick: binRange(40, 125), kickWide: binRange(40, 300), snareLo: binRange(1200, 1200), snareHi: binRange(1200, 5000), hat: binRange(7000, 11000) };

  // Profile = everything both the reference and a reconstruction need for comparison.
  async function profile(buffer, progress) { return profileX(await resample(buffer, SR), buffer.duration, progress); }
  async function profileX(x, duration, progress) {
    const est = Math.max(1, Math.floor((x.length - N) / HOP) + 1);
    const bands = new Float32Array(est * NB), chroma = new Float32Array(est * 12), spec = new Uint8Array(est * SPEC_ROWS);
    const flux = { full: new Float32Array(est), kick: new Float32Array(est), snare: new Float32Array(est), hat: new Float32Array(est) };
    const rms = new Float32Array(est), flat = new Float32Array(est), kflat = new Float32Array(est);
    let prev = new Float32Array(N / 2);
    const lg = new Float32Array(N / 2);
    const frames = await stft(x, N, HOP, (f, mag) => {
      const bo = f * NB, co = f * 12, so = f * SPEC_ROWS;
      let full = 0, k = 0, sn = 0, h = 0;
      for (let i = 1; i < N / 2; i++) {
        const m = mag[i], e = m * m, b = bandOfBin[i];
        if (b >= 0) bands[bo + b] += e;
        const pc = pcOfBin[i]; if (pc >= 0) chroma[co + pc] += m;
        const r = specRowOfBin[i]; if (r >= 0) { const v = clamp((20 * Math.log10(m + 1e-9) + 80) / 80 * 255, 0, 255); if (v > spec[so + r]) spec[so + r] = v; }
        lg[i] = Math.log1p(1000 * m);
        const d = lg[i] - prev[i];
        if (d > 0) {
          full += d;
          if (i >= RANGES.kick[0] && i <= RANGES.kick[1]) k += d;
          if ((i >= RANGES.snareLo[0] && i <= RANGES.snareLo[1]) || (i >= RANGES.snareHi[0] && i <= RANGES.snareHi[1])) sn += d;
          if (i >= RANGES.hat[0] && i <= RANGES.hat[1]) h += d;
        }
      }
      // broadband rise in the snare band: a noise hit (snare, clap) lifts nearly every bin at once,
      // a tonal attack (pluck, bell, keys) lifts only its harmonics
      let up = 0; for (let i = RANGES.snareHi[0]; i <= RANGES.snareHi[1]; i++) if (lg[i] - prev[i] > 0.7) up++;
      flat[f] = up / (RANGES.snareHi[1] - RANGES.snareHi[0] + 1);
      // the same for the kick band: a kick drum lifts the whole low end at once, a bass note only its own harmonics
      let ku = 0; for (let i = RANGES.kick[0]; i <= RANGES.kickWide[1]; i++) if (lg[i] - prev[i] > 0.5) ku++;
      kflat[f] = ku / (RANGES.kickWide[1] - RANGES.kick[0] + 1);
      let t = 0; for (let b = 0; b < NB; b++) t += bands[bo + b];
      rms[f] = Math.sqrt(t);
      flux.full[f] = full; flux.kick[f] = k / (RANGES.kick[1] - RANGES.kick[0] + 1); flux.snare[f] = sn / 80; flux.hat[f] = h / (RANGES.hat[1] - RANGES.hat[0] + 1);
      const tmp = prev; prev = Float32Array.from(lg); lg.set(tmp);
    }, progress);
    // Frame f is centred at f*HOP + N/2: shift by N/2/HOP frames so index*HOP is the event time.
    const L = N / 2 / HOP;
    for (const a of [flux.full, flux.kick, flux.snare, flux.hat, rms, flat, kflat]) centre(a, L, 1);
    centre(bands, L, NB); centre(chroma, L, 12);
    return { frames, fr: FR, bands, chroma, spec, flux, rms, flat, kflat, duration };
  }

  // ---------- pitch features (11.025 kHz, n=2048, hop=256) ----------
  const PSR = 11025, PN = 2048, PHOP = 256, PFR = PSR / PHOP, PBIN = PSR / PN;
  const BASS_LO = 28, BASS_HI = 55, LEAD_LO = 55, LEAD_HI = 88;
  function salienceTable(lo, hi, harmonics) {
    return Array.from({ length: hi - lo + 1 }, (_, i) => { const f = midiHz(lo + i); return Array.from({ length: harmonics }, (_, h) => (f * (h + 1)) / PBIN).filter(b => b < PN / 2 - 1); });
  }
  const bassTab = salienceTable(BASS_LO, BASS_HI, 5), leadTab = salienceTable(LEAD_LO, LEAD_HI, 4);
  const LOW_BINS = 60;
  async function pitchX(x, progress) {
    const est = Math.max(1, Math.floor((x.length - PN) / PHOP) + 1);
    const bass = new Float32Array(est * bassTab.length), lead = new Float32Array(est * leadTab.length);
    const lowE = new Float32Array(est), midE = new Float32Array(est), low = new Float32Array(est * LOW_BINS);
    const lo250 = Math.round(250 / PBIN), lo35 = Math.round(35 / PBIN), m400 = Math.round(400 / PBIN), m2k = Math.round(2500 / PBIN);
    const at = (mag, b) => { const i = Math.floor(b), fr = b - i; return mag[i] * (1 - fr) + mag[i + 1] * fr; };
    const frames = await stft(x, PN, PHOP, (f, mag) => {
      let le = 0, me = 0;
      for (let i = lo35; i <= lo250; i++) le += mag[i] * mag[i];
      for (let i = m400; i <= m2k; i++) me += mag[i] * mag[i];
      lowE[f] = le; midE[f] = me;
      for (let i = 0; i < LOW_BINS; i++) low[f * LOW_BINS + i] = mag[i];
      bassTab.forEach((hs, m) => { let s = 0; hs.forEach((b, h) => { s += at(mag, b) * Math.pow(0.75, h); }); if (hs.length) s *= at(mag, hs[0]) > 0.15 * s ? 1 : 0.5; bass[f * bassTab.length + m] = s; });
      leadTab.forEach((hs, m) => { let s = 0; hs.forEach((b, h) => { s += at(mag, b) * Math.pow(0.7, h); }); if (hs.length) s *= at(mag, hs[0]) > 0.2 * s ? 1 : 0.4; lead[f * leadTab.length + m] = s; });
    }, progress);
    const L = PN / 2 / PHOP;
    centre(bass, L, bassTab.length); centre(lead, L, leadTab.length); centre(lowE, L, 1); centre(midE, L, 1); centre(low, L, LOW_BINS);
    return { frames, fr: PFR, bass, lead, lowE, midE, low, bassN: bassTab.length, leadN: leadTab.length, bin: PBIN, lowBins: LOW_BINS };
  }

  // ---------- helpers ----------
  function envAt(env, fr, t) { const p = t * fr, i = Math.floor(p); if (i < 0 || i + 1 >= env.length) return 0; return env[i] + (env[i + 1] - env[i]) * (p - i); }
  function envMax(env, fr, t0, t1) { let m = 0; const a = Math.max(0, Math.floor(t0 * fr)), b = Math.min(env.length - 1, Math.ceil(t1 * fr)); for (let i = a; i <= b; i++) if (env[i] > m) m = env[i]; return m; }
  function envArgMax(env, fr, t0, t1) { let m = -1, mi = 0; const a = Math.max(0, Math.floor(t0 * fr)), b = Math.min(env.length - 1, Math.ceil(t1 * fr)); for (let i = a; i <= b; i++) if (env[i] > m) { m = env[i]; mi = i; } return mi / fr; }
  function detrend(env, fr) {
    const w = Math.round(fr * 0.4), out = new Float32Array(env.length); let s = 0;
    for (let i = 0; i < env.length; i++) { s += env[i]; if (i >= w) s -= env[i - w]; const m = s / Math.min(i + 1, w); out[i] = Math.max(0, env[i] - m); }
    return out;
  }
  function corr(a, b) {
    const n = Math.min(a.length, b.length); if (n < 2) return 0;
    let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
    let s = 0, sa = 0, sb = 0; for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; s += x * y; sa += x * x; sb += y * y; }
    return sa && sb ? s / Math.sqrt(sa * sb) : 0;
  }

  // ---------- tempo & grid ----------
  function tempo(prof) {
    const e = detrend(prof.flux.full, prof.fr), fr = prof.fr, n = e.length;
    const minLag = Math.floor(fr * 60 / 200), maxLag = Math.ceil(fr * 60 / 60);
    const ac = new Float32Array(maxLag * 2 + 3);
    for (let lag = minLag - 1; lag <= Math.min(maxLag * 2 + 1, n - 2); lag++) { let s = 0; for (let i = 0; i + lag < n; i++) s += e[i] * e[i + lag]; ac[lag] = s / (n - lag); }
    let best = -1, bestLag = minLag;
    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = 60 * fr / lag, prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.9, 2));
      const s = (ac[lag] + 0.5 * (ac[2 * lag] || 0)) * prior;
      if (s > best) { best = s; bestLag = lag; }
    }
    let bpm0 = 60 * fr / bestLag;
    // Fine search: comb over the whole song, max over phase.
    const dur = prof.duration;
    let bestBpm = bpm0, bestPhase = 0, bestScore = -1;
    const scan = (lo, hi, step) => {
      for (let bpm = lo; bpm <= hi; bpm += step) {
        const beat = 60 / bpm;
        for (let ph = 0; ph < beat; ph += beat / 48) {
          let s = 0, c = 0; for (let t = ph; t < dur; t += beat) { s += envAt(e, fr, t); c++; }
          s /= c || 1; if (s > bestScore) { bestScore = s; bestBpm = bpm; bestPhase = ph; }
        }
      }
    };
    scan(bpm0 * 0.96, bpm0 * 1.04, 0.1);
    const coarse = bestBpm; scan(coarse - 0.12, coarse + 0.12, 0.02);
    let snapped = false;
    if (Math.abs(bestBpm - Math.round(bestBpm)) < 0.3) { bestBpm = Math.round(bestBpm); snapped = true; }
    // re-fit phase at final bpm
    const beat = 60 / bestBpm; bestScore = -1;
    for (let ph = 0; ph < beat; ph += beat / 96) { let s = 0, c = 0; for (let t = ph; t < dur; t += beat) { s += envAt(e, fr, t); c++; } s /= c || 1; if (s > bestScore) { bestScore = s; bestPhase = ph; } }
    const offScore = (() => { let s = 0, c = 0; for (let t = bestPhase + beat / 2; t < dur; t += beat) { s += envAt(e, fr, t); c++; } return s / (c || 1); })();
    const confidence = clamp((bestScore - offScore) / (bestScore + 1e-9), 0, 1);
    return { bpm: bestBpm, phase: bestPhase, confidence, snapped, raw: coarse };
  }
  // a tempo the user chose (half or double of what was detected): only the beat phase is fitted
  function tempoAt(prof, bpm) {
    const e = detrend(prof.flux.full, prof.fr), fr = prof.fr, dur = prof.duration, beat = 60 / bpm; let bestScore = -1, bestPhase = 0;
    for (let ph = 0; ph < beat; ph += beat / 96) { let s = 0, c = 0; for (let t = ph; t < dur; t += beat) { s += envAt(e, fr, t); c++; } s /= c || 1; if (s > bestScore) { bestScore = s; bestPhase = ph; } }
    let off = 0, c = 0; for (let t = bestPhase + beat / 2; t < dur; t += beat) { off += envAt(e, fr, t); c++; } off /= c || 1;
    return { bpm, phase: bestPhase, confidence: clamp((bestScore - off) / (bestScore + 1e-9), 0, 1), snapped: false, raw: bpm, forced: true };
  }
  // ---------- tempo map: where each beat really falls ----------
  // A live band drifts: a song that starts at 92 BPM may be at 95 by the last chorus, so a single fixed grid slides off
  // the beat. Each beat is looked for near where the previous ones predict it (the strongest onset within 7% of a beat),
  // the period adapts slowly, the result is smoothed over 9 beats (no jitter), and it is only kept when it differs from
  // the fixed grid by more than 25 ms somewhere (songs made on a computer grid keep their exact fixed grid).
  function beatTrack(prof, tp, offset, at) {
    const e = detrend(prof.flux.full, prof.fr), fr = prof.fr, dur = prof.duration, P0 = 60 / tp.bpm;
    let mean = 0; for (let i = 0; i < e.length; i++) mean += Math.max(0, e[i]); mean /= Math.max(1, e.length);
    /* the fixed grid's beat 1 can sit a little off the real beat (it is a compromise over the whole song): first put it on
       the strongest nearby onset pattern, then follow each beat; after a few beats with nothing clear, look wider to catch up */
    /* a tapped bar line (at): tracking starts there, the onset within a quarter beat of the tap */
    const ca = at != null ? at : offset, span = at != null ? 0.25 : 0.45;
    let start = ca, bsc = -Infinity; for (let d = -P0 * span; d <= P0 * span; d += 1 / fr) { let sc = 0; for (let k = 0; k < 4; k++) sc += envAt(e, fr, ca + d + k * P0); sc -= Math.abs(d) * 0.001; if (sc > bsc) { bsc = sc; start = ca + d; } }
    let miss = 0;
    const step = (t, dir, P) => { const pred = t + dir * P, w = P * (miss >= 3 ? 0.4 : 0.16); let best = pred, bs = -Infinity; for (let d = -w; d <= w; d += 1 / fr) { const v = envAt(e, fr, pred + d) * Math.exp(-0.5 * Math.pow(d / (w * 0.55), 2)); if (v > bs) { bs = v; best = pred + d; } } if (bs > mean * 1.2) { miss = 0; return best; } miss++; return pred; };
    const fwd = [start]; let P = P0, t = start; while (t + P < dur - 0.02) { const nt = step(t, 1, P); P = clamp(0.88 * P + 0.12 * (nt - t), P0 * 0.9, P0 * 1.1); t = nt; fwd.push(t); }
    const back = []; P = P0; t = start; miss = 0; while (t - P > -0.001) { const nt = step(t, -1, P); P = clamp(0.88 * P + 0.12 * (t - nt), P0 * 0.9, P0 * 1.1); t = Math.max(0, nt); back.unshift(t); if (t <= 0) break; }
    /* beats are numbered so a bar line is beat 0: the tapped beat, or the downbeat, falls on a multiple of the bar */
    const raw = back.concat(fwd), n = raw.length, b0 = at != null ? -(back.length % 4) : -back.length; if (n < 16) return null;
    // smooth: a straight line through the 9 beats around each beat
    const sm = raw.map((_, i) => { const a = Math.max(0, i - 4), z = Math.min(n - 1, i + 4); let sx = 0, sy = 0, sxx = 0, sxy = 0, c = 0; for (let j = a; j <= z; j++) { sx += j; sy += raw[j]; sxx += j * j; sxy += j * raw[j]; c++; } const k = (c * sxy - sx * sy) / Math.max(1e-9, c * sxx - sx * sx); return sy / c + k * (i - sx / c); });
    // compare with the fixed grid through the same beats
    let sx = 0, sy = 0, sxx = 0, sxy = 0; for (let i = 0; i < n; i++) { sx += i; sy += sm[i]; sxx += i * i; sxy += i * sm[i]; } const k = (n * sxy - sx * sy) / (n * sxx - sx * sx), c0 = (sy - k * sx) / n;
    let dev = 0; for (let i = 0; i < n; i++) dev = Math.max(dev, Math.abs(sm[i] - (c0 + k * i)));
    if (dev < 0.025 || Math.abs(k / P0 - 1) > 0.04) return null;
    return { t: sm.map(v => +v.toFixed(4)), b0, dev: +dev.toFixed(3) };
  }
  // Bar starts: kick on beat 1 with snare on 2 and 4, plus harmony, since chords and bass notes usually change on
  // the first beat of a bar. Each cue is standardised so a song without drums is decided by its harmony.
  function downbeat(prof, tp) {
    const beat = 60 / tp.bpm, bar = beat * 4, fr = prof.fr, k = detrend(prof.flux.kick, fr), s = detrend(prof.flux.snare, fr);
    const chromaAt = (t0, t1) => { const c = new Float32Array(12), a = Math.max(0, Math.floor(t0 * fr)), b = Math.min(prof.frames, Math.floor(t1 * fr)); for (let f = a; f < b; f++) for (let i = 0; i < 12; i++) c[i] += prof.chroma[f * 12 + i]; const mn = Math.min(...c); return Array.from(c, v => v - mn); };
    const cos = (x, y) => { let d = 0, a = 0, b = 0; for (let i = 0; i < 12; i++) { d += x[i] * y[i]; a += x[i] * x[i]; b += y[i] * y[i]; } return a && b ? d / Math.sqrt(a * b) : 1; };
    const K = [], H = [], E = [];
    for (let j = 0; j < 4; j++) {
      let sc = 0, hc = 0, ec = 0, n = 0;
      for (let t = tp.phase + j * beat; t < prof.duration - beat; t += bar) {
        sc += envMax(k, fr, t - 0.03, t + 0.03) + 0.6 * (envMax(s, fr, t + beat - 0.03, t + beat + 0.03) + envMax(s, fr, t + 3 * beat - 0.03, t + 3 * beat + 0.03));
        if (t - beat * 2 >= 0) { hc += 1 - cos(chromaAt(t - beat * 2, t), chromaAt(t, t + beat * 2)); n++; }
        ec += envMax(prof.rms, fr, t, t + 0.08) - envMax(prof.rms, fr, t - 0.12, t - 0.02);
      }
      K.push(sc); H.push(n ? hc / n : 0); E.push(ec);
    }
    const z = a => { const m = a.reduce((x, y) => x + y, 0) / a.length, sd = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); return a.map(v => sd > 1e-9 ? (v - m) / sd : 0); };
    const spread = a => { const m = Math.max(...a), mn = Math.min(...a); return m > 1e-9 ? (m - mn) / m : 0; };
    const zk = z(K), zh = z(H), ze = z(E), wk = 0.4 + 1.6 * clamp(spread(K) * 2, 0, 1), wh = 1.4, we = 0.3;
    let bj = 0, best = -Infinity; for (let j = 0; j < 4; j++) { const sc = wk * zk[j] + wh * zh[j] + we * ze[j]; if (sc > best) { best = sc; bj = j; } }
    let t0 = tp.phase + bj * beat; while (t0 - bar >= -0.02) t0 -= bar; if (t0 < 0) t0 = Math.max(0, t0);
    return t0;
  }

  // ---------- drums ----------
  function drums(prof, grid, opts = {}) {
    const { offset, bpm, bars } = grid, stepDur = 60 / bpm / 4, fr = prof.fr;
    const sens = Object.assign({ kick: 0.45, snare: 0.5, hat: 0.25 }, opts.sens || {});
    const env = { kick: detrend(prof.flux.kick, fr), snare: detrend(prof.flux.snare, fr), hat: detrend(prof.flux.hat, fr) };
    // swing from hats on off-16ths
    let swing = opts.swing;
    if (swing == null) {
      // delay of strong onsets on off-16ths, from all drum bands
      const nk = pct(env.kick, 0.99) || 1, ns = pct(env.snare, 0.99) || 1, nh = pct(env.hat, 0.99) || 1; // computed once: sorting inside the loop made long songs take minutes
      const all = new Float32Array(env.kick.length); for (let i = 0; i < all.length; i++) all[i] = env.kick[i] / nk + env.snare[i] / ns + env.hat[i] / nh;
      const dl = [];
      for (let b = 0; b < bars; b++) for (let s = 1; s < 16; s += 2) {
        const t = offset + (b * 16 + s) * stepDur, v = envMax(all, fr, t - stepDur * 0.2, t + stepDur * 0.6);
        if (v > 0) dl.push([envArgMax(all, fr, t - stepDur * 0.2, t + stepDur * 0.6) - t, v]);
      }
      const p = pct(dl.map(d => d[1]), 0.6), strong = dl.filter(d => d[1] >= p);
      swing = strong.length > 8 ? clamp(mean(strong.map(d => d[0])) / stepDur, 0, 0.5) : 0;
      if (swing < 0.06) swing = 0;
    }
    const stepTime = (b, s) => offset + (b * 16 + s) * stepDur + (s % 2 ? swing * stepDur : 0);
    const vals = {}; for (const r of ['kick', 'snare', 'hat']) vals[r] = [];
    for (let b = 0; b < bars; b++) for (let s = 0; s < 16; s++) { const t = stepTime(b, s); for (const r of ['kick', 'snare', 'hat']) vals[r].push(envMax(env[r], fr, t - stepDur * 0.25, t + stepDur * 0.4)); }
    const p90 = {}; for (const r in vals) p90[r] = pct(vals[r], 0.92) || 1e-9;
    const globalMax = Math.max(...Object.values(p90));
    const kbs = []; if (prof.kflat) for (let b = 0; b < bars; b++) for (let s = 0; s < 16; s++) { const t = stepTime(b, s); kbs.push(envMax(prof.kflat, fr, t - stepDur * 0.15, t + stepDur * 0.35)); }
    const KB = Math.max(0.05, pct(kbs, 0.9) || 0.3); // breadth of a typical kick in this song
    const out = { kick: [], snare: [], hat: [] }, from = opts.fromBar ?? 0, to = opts.toBar ?? bars;
    for (let b = 0; b < bars; b++) {
      for (const r in out) out[r][b] = (opts.existing && (b < from || b >= to)) ? opts.existing[r][b].slice() : new Array(16).fill(0);
      if (opts.existing && (b < from || b >= to)) continue;
      for (let s = 0; s < 16; s++) {
        const i = b * 16 + s, kn = vals.kick[i] / p90.kick, sn = vals.snare[i] / p90.snare, hn = vals.hat[i] / p90.hat;
        const t = stepTime(b, s), kb = prof.kflat ? envMax(prof.kflat, fr, t - stepDur * 0.15, t + stepDur * 0.35) : 1;
        if (p90.kick > globalMax * 0.02 && kn * (0.35 + 1.3 * Math.min(1, kb / KB)) > sens.kick) out.kick[b][s] = clamp(0.35 + 0.65 * kn, 0.35, 1);
        const fl = prof.flat ? envMax(prof.flat, fr, t - stepDur * 0.1, t + stepDur * 0.35) : 1;
        if (p90.snare > globalMax * 0.02 && sn > sens.snare && fl > 0.3 && (sn > 0.9 * kn || kn < sens.kick)) out.snare[b][s] = clamp(0.35 + 0.65 * sn, 0.35, 1);
        if (p90.hat > globalMax * 0.02 && hn > sens.hat) out.hat[b][s] = clamp(0.3 + 0.7 * hn, 0.3, 1);
      }
    }
    return { pattern: out, swing };
  }

  // ---------- pitched parts ----------
  function bassline(pf, prof, grid, key) {
    const { offset, bpm, bars } = grid, stepDur = 60 / bpm / 4, kEnv = detrend(prof.flux.kick, prof.fr);
    const steps = []; const nb = pf.bassN;
    for (let i = 0; i < bars * 16; i++) {
      const t0 = offset + i * stepDur, a = Math.floor(t0 * pf.fr), b = Math.max(a, Math.floor((t0 + stepDur * 0.9) * pf.fr));
      const sal = new Float32Array(nb); let e = 0, c = 0;
      for (let f = a; f <= b && f < pf.frames; f++) { e += pf.lowE[f]; c++; for (let m = 0; m < nb; m++) sal[m] += pf.bass[f * nb + m]; }
      let bm = 0; for (let m = 1; m < nb; m++) if (sal[m] > sal[bm]) bm = m;
      const srt = Array.from(sal).sort((x, y) => y - x);
      steps.push({ e: c ? e / c : 0, m: bm + BASS_LO, conf: srt[0] ? (srt[0] - srt[1]) / srt[0] : 0, onset: envMax(kEnv, prof.fr, t0 - stepDur * 0.25, t0 + stepDur * 0.4), sn: sal.map(v => srt[0] ? v / srt[0] : 0) });
    }
    // Smooth the pitch path: re-deciding every 16th lets a held note flicker between candidates (octave, the
    // chord's bottom note, a kick's boom) and chops it into many short notes. The Viterbi path changes pitch only
    // when the new pitch is clearly stronger for long enough to beat the switching cost.
    {
      const BPv = (typeof self !== 'undefined' && self.BASS_P) || {}, SW = BPv.sw ?? 0.9, HP = BPv.hp ?? 1.2;
      if (!BPv.noVit) {
        let cost = new Float32Array(nb), back = [];
        steps.forEach((s, i) => {
          const nc = new Float32Array(nb), bk = new Int16Array(nb);
          let bestPrev = 0; for (let m = 1; m < nb; m++) if (cost[m] < cost[bestPrev]) bestPrev = m;
          for (let m = 0; m < nb; m++) { const stay = cost[m], move = cost[bestPrev] + SW; if (i === 0 || stay <= move) { nc[m] = stay; bk[m] = m; } else { nc[m] = move; bk[m] = bestPrev; } nc[m] += 1 - s.sn[m] + HP * Math.max(0, m + BASS_LO - 47) / 8; }
          cost = nc; back.push(bk);
        });
        let m = 0; for (let k = 1; k < nb; k++) if (cost[k] < cost[m]) m = k;
        for (let i = steps.length - 1; i >= 0; i--) { steps[i].m = m + BASS_LO; m = back[i][m]; }
      }
    }
    // low-end attack with the short (46 ms) analysis window: a repeated bass note dips and rises again here even
    // when the long pitch window smears the gap away. A kick lifts the whole low end at once (kflat), a bass
    // re-attack mostly its own harmonics, so a kick-like rise needs to be much bigger to count.
    const LB = DSP_BANDS_300, lowDb = new Float32Array(prof.frames);
    for (let f = 0; f < prof.frames; f++) { let e = 0; for (let b = 0; b < LB; b++) e += prof.bands[f * NB + b]; lowDb[f] = 10 * Math.log10(e + 1e-10); }
    const at = t => Math.max(0, Math.min(prof.frames - 1, Math.round(t * prof.fr)));
    steps.forEach((s, i) => {
      const t0 = offset + i * stepDur; let mx = -999, mn = 999, kf = 0;
      for (let f = at(t0 - 0.012); f <= at(t0 + 0.05); f++) { mx = Math.max(mx, lowDb[f]); kf = Math.max(kf, prof.kflat[f] || 0); }
      for (let f = at(t0 - 0.07); f <= at(t0 - 0.005); f++) mn = Math.min(mn, lowDb[f]);
      s.lowRise = mx - mn; s.kf = kf;
    });
    const kfThr = pct(steps.map(s => s.kf), 0.9) * ((typeof self !== 'undefined' && self.BASS_P && self.BASS_P.kft) ?? 0.5);
    const BP = (typeof self !== 'undefined' && self.BASS_P) || {};
    const reattack = s => BP.old ? false : s.lowRise >= (s.kf > kfThr ? (BP.kdb ?? 6) : (BP.db ?? 2.2));
    const thr = pct(steps.map(s => s.e), 0.85) * 0.12, onThr = pct(steps.map(s => s.onset), 0.9) * 0.45;
    const notes = []; let cur = null, prevE = 0;
    steps.forEach((s, i) => {
      const on = s.e > thr && s.e > 0, rise = s.e > prevE * 1.12; prevE = s.e;
      if (!on) { cur = null; return; }
      // same pitch continues unless the low end is struck again (a drum hit alone is not a new bass note)
      if (cur && cur.p === s.m && !((s.onset >= onThr && (rise || s.onset >= onThr * 2.2)) || (BP.newRe && s.kf <= kfThr && s.lowRise >= (BP.db ?? 5)))) { cur.len++; cur.confSum += s.conf; return; }
      // a one-step blip to another pitch inside a held note is a measuring wobble, not a note
      if (cur && cur.p !== s.m && !rise && s.conf < 0.25 && i + 1 < steps.length && steps[i + 1].m === cur.p) { cur.len++; return; }
      cur = { s: i, len: 1, p: s.m, v: 0.85, confSum: s.conf }; notes.push(cur);
    });
    // a one-step note under a kick, straight followed by a held note of another pitch, is the kick's boom:
    // the held note really starts on that step
    if (!BP.noAbsorb) for (let k = notes.length - 2; k >= 0; k--) { const n = notes[k], nx = notes[k + 1]; if (n.len === 1 && nx.s === n.s + 1 && nx.p !== n.p && nx.len >= 2 && steps[n.s].kf > kfThr && !reattack(steps[nx.s])) { nx.s = n.s; nx.len++; notes.splice(k, 1); } }
    return notes.map(n => ({ s: n.s, len: n.len, p: n.p, v: n.v, conf: +(clamp(n.confSum / n.len * 3, 0, 1) * (inKey(n.p, key) ? 1 : 0.6)).toFixed(2) }));
  }
  function melody(pf, grid, key) {
    const { offset, bpm, bars } = grid, stepDur = 60 / bpm / 4, nl = pf.leadN;
    const steps = [];
    for (let i = 0; i < bars * 16; i++) {
      const t0 = offset + i * stepDur, a = Math.floor(t0 * pf.fr), b = Math.max(a, Math.floor((t0 + stepDur * 0.9) * pf.fr));
      const sal = new Float32Array(nl); let e = 0, c = 0;
      for (let f = a; f <= b && f < pf.frames; f++) { e += pf.midE[f]; c++; for (let m = 0; m < nl; m++) sal[m] += pf.lead[f * nl + m]; }
      let top = 0; for (let m = 1; m < nl; m++) if (sal[m] > sal[top]) top = m;
      // melody is usually the top voice: take the highest local peak that is close to the strongest one
      let bm = top; for (let m = nl - 2; m > top; m--) if (sal[m] >= 0.6 * sal[top] && sal[m] >= sal[m - 1] && sal[m] >= sal[m + 1]) { bm = m; break; }
      const med = pct(sal, 0.5); const prom = sal[bm] ? (sal[bm] - med) / sal[bm] : 0;
      steps.push({ e: c ? e / c : 0, m: bm + LEAD_LO, prom, peak: c ? sal[bm] / c : 0 });
    }
    const thr = pct(steps.map(s => s.e), 0.8) * 0.2;
    const notes = []; let cur = null, prevPeak = 0;
    steps.forEach((s, i) => {
      const on = s.e > thr && s.prom > 0.55 && s.e > 0;
      if (!on) { cur = null; prevPeak = 0; return; }
      const reattack = s.peak > prevPeak * 1.6; prevPeak = s.peak;
      if (cur && cur.p === s.m && !reattack) { cur.len++; cur.c += s.prom; return; }
      cur = { s: i, len: 1, p: s.m, v: 0.75, c: s.prom }; notes.push(cur);
    });
    return notes.filter(n => n.len >= 1).map(n => ({ s: n.s, len: n.len, p: n.p, v: n.v, conf: +(clamp((n.c / n.len - 0.55) * 2.2, 0, 1) * (inKey(n.p, key) ? 1 : 0.5)).toFixed(2) }));
  }
  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const SCALE = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
  function inKey(m, key) { return !key || SCALE[key.mode].includes(((m - key.tonic) % 12 + 12) % 12); }
  function keyOf(chromaSum) {
    const res = [];
    for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', MAJOR], ['minor', MINOR]]) res.push({ tonic: t, mode, r: corr(chromaSum, Array.from({ length: 12 }, (_, i) => prof[(i - t + 12) % 12])) });
    res.sort((a, b) => b.r - a.r);
    return { tonic: res[0].tonic, mode: res[0].mode, confidence: +clamp((res[0].r - res[1].r) * 4 + res[0].r * 0.4, 0, 1).toFixed(2), alt: res[1] };
  }
  function barChroma(prof, grid, b) {
    const barDur = 240 / grid.bpm, a = Math.floor((grid.offset + b * barDur) * prof.fr), z = Math.floor((grid.offset + (b + 1) * barDur) * prof.fr);
    const c = new Float32Array(12); for (let f = a; f < z && f < prof.frames; f++) for (let i = 0; i < 12; i++) c[i] += prof.chroma[f * 12 + i];
    return c;
  }
  // per-bar harmony evidence: spectral chroma (minus its floor, with the melody notes turned down) plus the bass notes
  function chordSegs(prof, grid, bassNotes = [], leadNotes = []) {
    const segs = [];
    for (let b = 0; b < grid.bars; b++) {
      const c = barChroma(prof, grid, b), mn = Math.min(...c), w = Array.from(c, x => x - mn), tot = w.reduce((x, y) => x + y, 0) || 1;
      const lead = new Array(12).fill(0); leadNotes.forEach(n => { const ov = Math.min(n.s + n.len, (b + 1) * 16) - Math.max(n.s, b * 16); if (ov > 0) lead[n.p % 12] += ov / 16; });
      for (let i = 0; i < 12; i++) w[i] = Math.max(0, w[i] - 0.35 * lead[i] * tot / 3);
      const bass = new Array(12).fill(0); bassNotes.forEach(n => { const ov = Math.min(n.s + n.len, (b + 1) * 16) - Math.max(n.s, b * 16); if (ov > 0) bass[n.p % 12] += ov * (n.s >= b * 16 && n.s < b * 16 + 2 ? 1.5 : 1); });
      segs.push({ w, bass, barStart: true });
    }
    return segs;
  }
  function chords(prof, grid, key, segs) {
    const seq = Theory.chordSeq(segs || chordSegs(prof, grid), key);
    return seq.map((c, b) => { c = c || { root: key.tonic, quality: key.mode === 'minor' ? 'm' : '', conf: 0 }; const q = c.quality === 'm7' ? 'm' : c.quality === '7' || c.quality === 'maj7' ? '' : c.quality; return { bar: b, root: c.root, quality: q, name: NOTE[c.root] + q, conf: +c.conf.toFixed(2) }; });
  }
  function chordNotes(ch) { const root = 48 + ch.root + (ch.root > 6 ? -12 : 0) + 12; return (ch.quality === 'm' ? [0, 3, 7] : [0, 4, 7]).map(i => root + i); }

  // ---------- per-bar profile, sections ----------
  function barStats(prof, grid) {
    const barDur = 240 / grid.bpm, out = [];
    for (let b = 0; b < grid.bars; b++) {
      const a = Math.floor((grid.offset + b * barDur) * prof.fr), z = Math.min(prof.frames, Math.floor((grid.offset + (b + 1) * barDur) * prof.fr));
      const bands = new Float32Array(NB); let r = 0, c = 0;
      for (let f = a; f < z; f++) { for (let i = 0; i < NB; i++) bands[i] += prof.bands[f * NB + i]; r += prof.rms[f] * prof.rms[f]; c++; }
      out.push({ bandsDb: Array.from(bands, v => 10 * Math.log10(v / (c || 1) + 1e-10)), rmsDb: 10 * Math.log10(r / (c || 1) + 1e-10), chroma: barChroma(prof, grid, b) });
    }
    return out;
  }
  function sections(stats) {
    const n = stats.length; if (!n) return [];
    const block = 4, blocks = [];
    for (let b = 0; b < n; b += block) { const s = stats.slice(b, b + block); blocks.push({ bar: b, e: mean(s.map(x => x.rmsDb)), v: Array.from({ length: 8 }, (_, g) => mean(s.map(x => mean(x.bandsDb.slice(g * 3, g * 3 + 3))))) }); }
    const nov = blocks.map((bl, i) => i === 0 ? Infinity : Math.sqrt(bl.v.reduce((s, v, j) => s + (v - blocks[i - 1].v[j]) ** 2, 0)));
    const finite = nov.filter(isFinite), thr = mean(finite) + 0.4 * Math.sqrt(mean(finite.map(x => (x - mean(finite)) ** 2)));
    const segs = []; blocks.forEach((bl, i) => { if (i === 0 || nov[i] > thr) segs.push({ bar: bl.bar, es: [bl.e] }); else segs[segs.length - 1].es.push(bl.e); });
    const es = segs.map(s => mean(s.es)), hi = Math.max(...es), lo = Math.min(...es);
    return segs.map((s, i) => {
      const rel = hi > lo ? (es[i] - lo) / (hi - lo) : 1;
      let label = rel > 0.75 ? 'Hook' : rel > 0.4 ? 'Verse' : 'Break';
      if (i === 0 && rel < 0.6) label = 'Intro'; if (i === segs.length - 1 && segs.length > 2 && rel < 0.6) label = 'Outro';
      return { bar: s.bar, label, energy: +rel.toFixed(2) };
    });
  }

  // ---------- timbre features for sound matching ----------
  // Features measured identically on the reference (at detected hits) and on candidate sounds.
  const ROLE_BANDS = { kick: [0, 9], snare: [15, 23], hat: [19, 24] };
  function hitFeatures(prof, t, role) {
    const f0 = Math.max(0, Math.round(t * prof.fr)), [lo, hi] = ROLE_BANDS[role];
    const eAt = f => { let s = 0; for (let b = lo; b < hi; b++) s += prof.bands[f * NB + b] || 0; return s; };
    let peakF = f0, pk = 0; for (let f = f0; f < Math.min(prof.frames, f0 + 4); f++) { const e = eAt(f); if (e > pk) { pk = e; peakF = f; } }
    // decay is measured above the level just before the hit, so sustained parts in the mix don't stretch it
    const base = Math.min(eAt(Math.max(0, f0 - 2)), eAt(Math.max(0, f0 - 1)));
    let decayF = 0; for (let f = peakF; f < Math.min(prof.frames, peakF + Math.round(prof.fr * 0.8)); f++) { if (eAt(f) - base < (pk - base) * 0.08) break; decayF++; }
    let cw = 0, cs = 0; for (let f = peakF; f < Math.min(prof.frames, peakF + 3); f++) for (let b = lo; b < hi; b++) { const e = prof.bands[f * NB + b] || 0; const fc = Math.sqrt(BAND_EDGES[b] * BAND_EDGES[b + 1]); cw += e * Math.log2(fc); cs += e; }
    return { decay: decayF / prof.fr, centroid: cs ? Math.pow(2, cw / cs) : 0 };
  }
  function kickPitch(pf, t) {
    const f = Math.min(pf.frames - 1, Math.round((t + 0.06) * pf.fr)); let bi = 0, bv = 0;
    for (let i = Math.round(35 / pf.bin); i < Math.min(pf.lowBins, Math.round(140 / pf.bin)); i++) { const v = pf.low[f * pf.lowBins + i]; if (v > bv) { bv = v; bi = i; } }
    return bi * pf.bin;
  }
  function refTimbre(prof, pf, grid, pattern, bassNotes = []) {
    const stepDur = 60 / grid.bpm / 4, out = {};
    const bassAt = st => bassNotes.some(n => st >= n.s - 1 && st < n.s + n.len + 2);
    for (const role of ['kick', 'snare', 'hat']) {
      const hits = [];
      pattern[role].forEach((bar, b) => bar.forEach((v, s) => { if (v) hits.push({ t: grid.offset + (b * 16 + s) * stepDur + (s % 2 ? grid.swing * stepDur : 0), v, clean: !bassAt(b * 16 + s) }); }));
      hits.sort((a, b) => b.v - a.v);
      // kicks measured over a ringing 808 look long and bassy: use kicks with no bass note under them when there are some
      const clean = role === 'kick' ? hits.filter(h => h.clean) : [];
      const top = (clean.length >= 2 ? clean : hits).slice(0, 16);
      if (!top.length) { out[role] = null; continue; }
      const fs = top.map(h => hitFeatures(prof, h.t, role));
      out[role] = { decay: +mean(fs.map(f => f.decay)).toFixed(3), centroid: Math.round(mean(fs.map(f => f.centroid))), count: hits.length };
      if (role === 'kick' && pf) out.kick.pitch = Math.round(pct(top.map(h => kickPitch(pf, h.t)), 0.5));
    }
    return out;
  }

  // ---------- effects / mix estimates ----------
  // L and R may be decimated copies of the channels (every k-th sample); the estimates are statistical.
  function channelSample(buffer, max = 400000) {
    const step = Math.max(1, Math.floor(buffer.length / max)), n = Math.floor(buffer.length / step);
    const pick = d => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = d[i * step]; return o; };
    const L = pick(buffer.getChannelData(0)); return { L, R: buffer.numberOfChannels > 1 ? pick(buffer.getChannelData(1)) : L.slice() };
  }
  function mixEstimates(L, R, prof, grid, pattern) {
    let m = 0, s = 0, peak = 0, sq = 0; const step = 1;
    for (let i = 0; i < L.length; i += step) { const a = L[i], b = R[i]; m += (a + b) ** 2; s += (a - b) ** 2; sq += (a * a + b * b) / 2; peak = Math.max(peak, Math.abs(a), Math.abs(b)); }
    const cnt = Math.ceil(L.length / step), rmsDb = 10 * Math.log10(sq / cnt + 1e-12), peakDb = 20 * Math.log10(peak + 1e-12);
    const width = m ? Math.sqrt(s / m) : 0;
    // reverb: snare-band tail energy 150-400 ms after snare hits relative to the hit
    const stepDur = 60 / grid.bpm / 4, tails = [];
    pattern.snare.forEach((bar, b) => bar.forEach((v, st) => { if (!v) return; const t = grid.offset + (b * 16 + st) * stepDur; const f = Math.round(t * prof.fr); let hit = 0, tail = 0; for (let k = 0; k < 3; k++) for (let x = 12; x < 20; x++) hit += prof.bands[(f + k) * NB + x] || 0; for (let k = Math.round(0.15 * prof.fr); k < Math.round(0.3 * prof.fr); k++) for (let x = 12; x < 20; x++) tail += prof.bands[(f + k) * NB + x] || 0; if (hit) tails.push(10 * Math.log10(tail / hit + 1e-9)); }));
    const tailDb = tails.length ? pct(tails, 0.5) : -30;
    const crest = peakDb - rmsDb;
    return {
      rmsDb: +rmsDb.toFixed(1), peakDb: +peakDb.toFixed(1), crestDb: +crest.toFixed(1), width: +width.toFixed(2),
      reverb: +clamp((tailDb + 24) / 20, 0, 1).toFixed(2), tailDb: +tailDb.toFixed(1),
      compression: crest < 9 ? 'heavy' : crest < 13 ? 'moderate' : 'light'
    };
  }

  // ---------- full reference analysis ----------
  async function analyze(buffer, progress) {
    const [x22, x11] = await Promise.all([resample(buffer, SR), resample(buffer, PSR)]);
    return analyzeX({ x22, x11, duration: buffer.duration, ...channelSample(buffer) }, progress);
  }
  // Pure part of the analysis: takes pre-resampled mono signals, so it can run in a Web Worker.
  async function analyzeX({ x22, x11, duration, L, R, opts }, progress = () => {}) {
    progress('Measuring spectrum and onsets', 0);
    const prof = await profileX(x22, duration, p => progress('Measuring spectrum and onsets', p * 0.45));
    progress('Tracking pitch', 0.45);
    const pf = await pitchX(x11, p => progress('Tracking pitch', 0.45 + p * 0.35));
    progress('Detecting tempo and downbeat', 0.8); await tick();
    const tp = opts && opts.bpm ? tempoAt(prof, opts.bpm) : tempo(prof);
    /* bar 1 set by the user (tapped on the Song page): the first downbeat at or after the start, in that bar's phase */
    const offset = opts && opts.bar1 != null ? ((opts.bar1 % (240 / tp.bpm)) + 240 / tp.bpm) % (240 / tp.bpm) : downbeat(prof, tp);
    const bars = Math.max(1, Math.floor((duration - offset) / (240 / tp.bpm) + 0.1));
    const grid = { bpm: tp.bpm, offset, bars, swing: 0 };
    try { const tm = beatTrack(prof, tp, offset, opts && opts.bar1At != null ? opts.bar1At : null); if (tm) { grid.tm = tm; if (opts && opts.bar1At != null) grid.offset = tm.t[-tm.b0]; } } catch (e) { }
    progress('Transcribing drums', 0.85); await tick();
    const dr = drums(prof, grid); grid.swing = dr.swing;
    progress('Estimating key, chords, bass and melody', 0.9); await tick();
    const cs = new Float32Array(12); for (let f = 0; f < prof.frames; f++) for (let i = 0; i < 12; i++) cs[i] += prof.chroma[f * 12 + i];
    // Key: spectral chroma plus a histogram of the bass notes (bass roots are strongly tonal).
    const bass0 = bassline(pf, prof, grid, null), bh = new Array(12).fill(0);
    bass0.forEach(n => bh[n.p % 12] += n.len);
    // Key and chords are decided together: each candidate key is tried with the chords it implies.
    const segs = chordSegs(prof, grid, bass0);
    const neutral = Theory.chordSeq(segs, null); // chords without a key preference, so they can vote fairly
    const key = Theory.keyFrom(cs, bh, () => neutral);
    const bass = bassline(pf, prof, grid, key), lead = melody(pf, grid, key), chs = chords(prof, grid, key, chordSegs(prof, grid, bass, lead));
    const stats = barStats(prof, grid), secs = sections(stats);
    const timbre = refTimbre(prof, pf, grid, dr.pattern, bass), mix = mixEstimates(L, R, prof, grid, dr.pattern);
    progress('Done', 1);
    return { prof, pf, tempo: tp, grid, key, drums: dr.pattern, swing: dr.swing, bass, lead, chords: chs, stats, sections: secs, timbre, mix };
  }

  // ---------- comparison ----------
  function compare(refA, recProf, grid, fromBar = 0, toBar = grid.bars) {
    const ref = refA.prof, fr = ref.fr, barDur = 240 / grid.bpm;
    const t0 = grid.offset + fromBar * barDur, t1 = grid.offset + toBar * barDur;
    const a0 = Math.floor(t0 * fr), a1 = Math.min(ref.frames, recProf.frames, Math.floor(t1 * fr));
    const slice = (e) => detrend(e, fr).slice(a0, a1);
    // rhythm: best-lag correlation of onset envelopes within +-50 ms
    const ra = slice(ref.flux.full), rb = slice(recProf.flux.full); let rBest = -1, lagBest = 0;
    for (let lag = -4; lag <= 4; lag++) { const c = corr(lag >= 0 ? ra.slice(lag) : ra, lag >= 0 ? rb : rb.slice(-lag)); if (c > rBest) { rBest = c; lagBest = lag; } }
    const perDrum = {}; for (const r of ['kick', 'snare', 'hat']) perDrum[r] = Math.round(clamp(corr(slice(ref.flux[r]), slice(recProf.flux[r])), 0, 1) * 100);
    const recStats = barStats(recProf, grid), refStats = refA.stats;
    const range = []; for (let b = fromBar; b < Math.min(toBar, refStats.length, recStats.length); b++) range.push(b);
    const cos = (x, y) => { let s = 0, a = 0, c = 0; for (let i = 0; i < 12; i++) { s += x[i] * y[i]; a += x[i] * x[i]; c += y[i] * y[i]; } return a && c ? s / Math.sqrt(a * c) : 0; };
    const harmony = mean(range.map(b => cos(refStats[b].chroma, recStats[b].chroma)));
    // spectral / timbre: per-band level difference after removing overall gain
    const bandDiff = new Array(NB).fill(0);
    range.forEach(b => refStats[b].bandsDb.forEach((v, i) => bandDiff[i] += (recStats[b].bandsDb[i] - v) / range.length));
    const gain = mean(bandDiff), spectral = mean(bandDiff.map(d => Math.abs(d - gain)));
    const timbre = 100 * Math.exp(-spectral / 7);
    const dyn = corr(range.map(b => refStats[b].rmsDb), range.map(b => recStats[b].rmsDb));
    const arrangement = range.length > 3 ? clamp((dyn + 1) / 2, 0, 1) : 1;
    const scores = {
      rhythm: Math.round(clamp(rBest, 0, 1) * 100), melody: Math.round(clamp((harmony - 0.5) / 0.5, 0, 1) * 100),
      instrumentation: Math.round(timbre), arrangement: Math.round(arrangement * 100), loudness: Math.round(100 * Math.exp(-Math.abs(gain) / 6))
    };
    scores.overall = Math.round(scores.rhythm * 0.3 + scores.melody * 0.25 + scores.instrumentation * 0.25 + scores.arrangement * 0.1 + scores.loudness * 0.1);
    // largest differences
    const diffs = [];
    bandDiff.forEach((d, i) => { const rel = d - gain; if (Math.abs(rel) > 3) diffs.push({ size: Math.abs(rel), text: `${rel > 0 ? 'Too much' : 'Not enough'} energy around ${fmtHz(Math.sqrt(BAND_EDGES[i] * BAND_EDGES[i + 1]))} (${rel > 0 ? '+' : ''}${rel.toFixed(1)} dB)` }); });
    for (const r in perDrum) if (perDrum[r] < 55) diffs.push({ size: (60 - perDrum[r]) / 4, text: `${r[0].toUpperCase() + r.slice(1)} timing only matches ${perDrum[r]}%` });
    if (Math.abs(lagBest) >= 2) diffs.push({ size: 4, text: `Reconstruction is offset by about ${Math.round(lagBest / fr * 1000)} ms` });
    const perBar = range.map(b => ({ bar: b, chroma: cos(refStats[b].chroma, recStats[b].chroma), level: recStats[b].rmsDb - refStats[b].rmsDb }));
    perBar.filter(p => p.chroma < 0.7).sort((a, b) => a.chroma - b.chroma).slice(0, 3).forEach(p => diffs.push({ size: (0.8 - p.chroma) * 12, text: `Harmony in bar ${p.bar + 1} differs (pitch match ${Math.round(p.chroma * 100)}%)` }));
    diffs.sort((a, b) => b.size - a.size);
    return { scores, perDrum, bandDiff: bandDiff.map(d => d - gain), gain, lagMs: lagBest / fr * 1000, diffs: diffs.slice(0, 8), perBar };
  }
  const fmtHz = f => f >= 1000 ? (f / 1000).toFixed(1) + ' kHz' : Math.round(f) + ' Hz';

  return { beatTrack, analyze, analyzeX, profile, profileX, resample, channelSample, drums, bassline, melody, chords, barStats, compare, hitFeatures, chordNotes, noteName, midiHz, NOTE, SCALE, inKey, BAND_EDGES, NB, SPEC_ROWS, fmtHz, clamp, mean, pct, corr, tick };
})();
