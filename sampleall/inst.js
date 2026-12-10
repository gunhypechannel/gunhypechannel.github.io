// inst.js - instrument library. Every voice is synthesised into a note buffer (cached), then mixed with Web Audio,
// offline for renders and live for the virtual piano. Additive piano, wavetable bowed strings and winds,
// Karplus-Strong plucked strings, band-limited synths and synthesized drum kits.
'use strict';
const Inst = (() => {
  const SR = 44100, TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  const lg2 = Math.log2;

  // ---------- small DSP kit ----------
  function noiseGen(seed) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) / 4294967296) * 2 - 1; }; }
  function biquad(type, f, q, sr, gainDb = 0) {
    const w = TAU * clamp(f, 10, sr * 0.49) / sr, cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q), A = Math.pow(10, gainDb / 40);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'lp') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
    else if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
    else if (type === 'bp') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
    else { b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; } // peak
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
  }
  function bq(c, x) { const y = c.b0 * x + c.b1 * c.x1 + c.b2 * c.x2 - c.a1 * c.y1 - c.a2 * c.y2; c.x2 = c.x1; c.x1 = x; c.y2 = c.y1; c.y1 = y; return y; }
  function filt(arr, c) { for (let i = 0; i < arr.length; i++) arr[i] = bq(c, arr[i]); return arr; }
  // band-limited single-cycle table from harmonic amplitudes amps[h-1]
  function table(amps, N = 2048) {
    const t = new Float32Array(N + 1);
    amps.forEach((a, i) => { if (!a) return; const h = i + 1; for (let k = 0; k < N; k++) t[k] += a * Math.sin(TAU * h * k / N); });
    let mx = 0; for (let k = 0; k < N; k++) mx = Math.max(mx, Math.abs(t[k])); for (let k = 0; k < N; k++) t[k] /= mx || 1; t[N] = t[0];
    return t;
  }
  const harmCount = (f, top = 16000) => Math.max(1, Math.min(64, Math.floor(top / f)));
  const sawAmps = (f, roll = 1) => Array.from({ length: harmCount(f, 15000) }, (_, i) => 1 / Math.pow(i + 1, roll));
  // log-frequency resonance bumps: [[centreHz, widthOctaves, gain], ...]
  const bumps = (f, list) => list.reduce((s, [c, w, g]) => s + g * Math.exp(-Math.pow(lg2(f / c) / w, 2)), 0);
  // ADSR-ish amplitude envelope sampled per sample
  function envAR(i, sr, a, d, s, len, r) { const t = i / sr; if (t < a) return t / a; if (t < a + d) return 1 - (1 - s) * (t - a) / d; if (t < len) return s; const rt = t - len; return rt < r ? s * (1 - rt / r) : 0; }

  // ---------- voices ----------
  // Every generator returns {L, R} Float32Arrays at SR. `dur` is the held length in seconds.
  function piano(m, vel, dur, seed) {
    const f0 = hz(m), noise = noiseGen(seed);
    const B = clamp(0.00012 * Math.pow(2, (m - 60) / 14), 3e-5, 2e-3);
    const Tbase = clamp(14 * Math.pow(2, -(m - 21) / 15), 0.5, 15);
    const len = Math.floor(SR * Math.min(Tbase * 0.9 + 0.2, 9)), L = new Float32Array(len), R = new Float32Array(len);
    const N = Math.min(28, Math.floor(17000 / f0)), k = 1.45 - 0.75 * vel;
    const strings = m >= 48 ? 3 : m >= 33 ? 2 : 1;
    let norm = 0; const parts = [];
    for (let h = 1; h <= N; h++) {
      const fh = f0 * h * Math.sqrt(1 + B * h * h); if (fh > 19000) break;
      const a = Math.pow(h, -k) * (0.3 + 0.7 * Math.abs(Math.sin(Math.PI * h * 0.118))) * (fh > 5000 ? Math.exp(-(fh - 5000) / 4000) : 1);
      const Th = Tbase / (1 + 0.11 * (h - 1) * (1 + fh / 2500));
      parts.push({ fh, a, t1: Th * 0.06, t2: Th / 6.9 }); norm += a * a;
    }
    norm = 1.15 / Math.sqrt(norm || 1);
    const pan = clamp((m - 64) / 44, -0.6, 0.6), gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
    for (const p of parts) {
      for (let s = 0; s < strings; s++) {
        const det = strings === 1 ? 0 : (s - (strings - 1) / 2) * (0.9 + (seed % 7) * 0.08) * (p.fh < 2000 ? 1 : 0.5), f = p.fh * Math.pow(2, det / 1200);
        const w = TAU * f / SR, c = Math.cos(w), sn = Math.sin(w); let x = 0, y = 1 * Math.sin(s * 1.7);
        x = Math.cos(s * 1.7); y = Math.sin(s * 1.7);
        const d1 = Math.exp(-1 / (p.t1 * SR)), d2 = Math.exp(-1 / (p.t2 * SR));
        let e1 = 0.62, e2 = 0.38; const amp = p.a * norm / strings, stereo = s === 0 ? [1.1, 0.9] : s === 1 ? [0.9, 1.1] : [1, 1];
        for (let i = 0; i < len; i++) {
          const v = y * (e1 + e2) * amp; const nx = x * c - y * sn; y = x * sn + y * c; x = nx; e1 *= d1; e2 *= d2;
          L[i] += v * gl * stereo[0]; R[i] += v * gr * stereo[1];
          if (e1 + e2 < 1e-4) break;
        }
      }
    }
    // hammer knock
    const hl = Math.floor(SR * 0.012), lp = biquad('lp', 1200 + vel * 3500, 0.7, SR);
    for (let i = 0; i < hl; i++) { const v = bq(lp, noise()) * 0.1 * vel * Math.exp(-i / (SR * 0.003)); L[i] += v; R[i] += v; }
    for (let i = 0; i < 44; i++) { L[i] *= i / 44; R[i] *= i / 44; }
    return { L, R, decays: true };
  }
  function epiano(m, vel, dur) {
    const f = hz(m), T = clamp(4 * Math.pow(2, -(m - 48) / 24), 0.8, 5), len = Math.floor(SR * Math.min(T + 0.2, 6)), L = new Float32Array(len), R = new Float32Array(len);
    let pc = 0, pm = 0, pb = 0; const idx0 = 1.2 + vel * 2.2;
    for (let i = 0; i < len; i++) {
      const t = i / SR, env = Math.exp(-t / (T / 4)) * (1 - Math.exp(-t / 0.002));
      const idx = idx0 * Math.exp(-t / 0.35);
      pm += TAU * f / SR; pc += TAU * f / SR; pb += TAU * f * 14.3 / SR;
      const v = (Math.sin(pc + idx * Math.sin(pm)) + 0.12 * vel * Math.sin(pb) * Math.exp(-t / 0.04)) * env * 0.42;
      const trem = 1 + 0.18 * Math.sin(TAU * 4.5 * t);
      L[i] = v * trem; R[i] = v * (2 - trem);
    }
    return { L, R, decays: true };
  }
  // bowed strings: band-limited table shaped by a body response, vibrato, bow noise
  const BODY = {
    violin: { res: [[280, 0.25, 0.9], [460, 0.3, 0.7], [2900, 0.7, 1.1]], roll: 6000, vib: 0.22, att: 0.07 },
    viola: { res: [[220, 0.3, 0.9], [380, 0.3, 0.6], [2200, 0.7, 0.9]], roll: 4500, vib: 0.2, att: 0.08 },
    cello: { res: [[110, 0.35, 0.9], [210, 0.35, 0.8], [1600, 0.8, 0.6]], roll: 3500, vib: 0.17, att: 0.09 },
    contrabass: { res: [[60, 0.4, 0.9], [110, 0.4, 0.8], [800, 0.8, 0.5]], roll: 2000, vib: 0.12, att: 0.11 }
  };
  function bowed(kind, m, vel, dur, seed, voices = 1, spread = 0) {
    const b = BODY[kind], f0 = hz(m), rel = 0.22, held = Math.max(0.12, dur), len = Math.floor(SR * (held + rel + 0.05));
    const amps = Array.from({ length: harmCount(f0, 14000) }, (_, i) => { const fh = f0 * (i + 1); return (1 / (i + 1)) * (0.35 + bumps(fh, b.res)) / (1 + Math.pow(fh / b.roll, 4)) * (0.6 + 0.5 * vel); });
    const tb = table(amps), N = tb.length - 1, L = new Float32Array(len), R = new Float32Array(len), noise = noiseGen(seed);
    const att = b.att * (voices > 1 ? 2.6 : 1) * (1.3 - vel * 0.5);
    for (let v = 0; v < voices; v++) {
      const det = voices === 1 ? 0 : (v - (voices - 1) / 2) * 9, rate = 5.3 + v * 0.31 + (seed % 5) * 0.05, ph0 = v * 0.37;
      const pan = voices === 1 ? 0 : (v / (voices - 1) * 2 - 1) * spread, gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
      let ph = (seed * 0.13 + v * 0.29) % 1;
      const depth = b.vib * (voices > 1 ? 0.6 : 1);
      for (let i = 0; i < len; i++) {
        const t = i / SR, vibAmt = held > 0.35 ? clamp((t - 0.18) / 0.35, 0, 1) * depth : depth * 0.15;
        const f = f0 * Math.pow(2, (det + vibAmt * 100 * Math.sin(TAU * rate * t + ph0)) / 1200);
        ph += f / SR; if (ph >= 1) ph -= 1;
        const x = ph * N, k = x | 0, s = tb[k] + (tb[k + 1] - tb[k]) * (x - k);
        const env = t < att ? Math.pow(t / att, 1.5) : t < held ? 1 - 0.08 * Math.min(1, (t - att) / 1.5) : Math.max(0, (1 - 0.08) * (1 - (t - held) / rel));
        const out = s * env * 0.32 / voices * (voices > 1 ? 1.7 : 1);
        L[i] += out * gl; R[i] += out * gr;
      }
    }
    // bow noise on the attack and a little through the note
    const hp = biquad('bp', Math.min(f0 * 6, 6000), 0.8, SR);
    for (let i = 0; i < len; i++) { const t = i / SR, e = (t < att * 1.5 ? 0.06 : 0.012) * (t < held ? 1 : Math.max(0, 1 - (t - held) / rel)); const v = bq(hp, noise()) * e; L[i] += v; R[i] += v; }
    return { L, R, decays: false };
  }
  // wind / brass / choir / organ: shaped tables with breath and vibrato
  function wind(kind, m, vel, dur, seed) {
    const f0 = hz(m), held = Math.max(0.1, dur), noise = noiseGen(seed);
    const S = {
      flute: { amps: [1, 0.22, 0.09, 0.04, 0.02], att: 0.06, rel: 0.12, vib: 0.12, breath: 0.07, nb: 2.2 },
      clarinet: { amps: Array.from({ length: harmCount(f0, 9000) }, (_, i) => (i % 2 === 0 ? 1 / (i + 1) : 0.04 / (i + 1))), att: 0.04, rel: 0.1, vib: 0.03, breath: 0.02, nb: 3 },
      horn: { amps: Array.from({ length: harmCount(f0, 6000) }, (_, i) => { const fh = f0 * (i + 1); return Math.pow(i + 1, -0.6) * (0.3 + bumps(fh, [[700, 0.6, 1]])) / (1 + Math.pow(fh / (1200 + vel * 1500), 3)); }), att: 0.09, rel: 0.18, vib: 0.05, breath: 0.01, nb: 4 },
      choir: { amps: Array.from({ length: harmCount(f0, 7000) }, (_, i) => { const fh = f0 * (i + 1); return (1 / (i + 1)) * (0.08 + bumps(fh, [[730, 0.25, 1], [1100, 0.25, 0.6], [2600, 0.2, 0.25]])); }), att: 0.3, rel: 0.4, vib: 0.18, breath: 0.03, nb: 5, voices: 3 },
      organ: { amps: (() => { const a = new Array(harmCount(f0, 9000)).fill(0); [[1, 1], [2, 0.75], [3, 0.5], [4, 0.35], [6, 0.2], [8, 0.15]].forEach(([h, g]) => { if (h <= a.length) a[h - 1] = g; }); return a; })(), att: 0.012, rel: 0.06, vib: 0, breath: 0, nb: 1, sub: 0.45, leslie: true }
    }[kind];
    const tb = table(S.amps), N = tb.length - 1, len = Math.floor(SR * (held + S.rel + 0.03)), L = new Float32Array(len), R = new Float32Array(len);
    const voices = S.voices || 1, bp = biquad('bp', Math.min(f0 * S.nb, 8000), 1.2, SR);
    for (let v = 0; v < voices; v++) {
      let ph = (seed * 0.07 + v * 0.31) % 1, sp = 0; const det = voices > 1 ? (v - 1) * 7 : 0, rate = 5 + v * 0.4;
      const pan = voices > 1 ? (v - 1) * 0.5 : 0, gl = Math.cos((pan + 1) * Math.PI / 4), gr = Math.sin((pan + 1) * Math.PI / 4);
      for (let i = 0; i < len; i++) {
        const t = i / SR, va = held > 0.3 ? clamp((t - 0.2) / 0.3, 0, 1) * S.vib : 0;
        const f = f0 * Math.pow(2, (det + va * 100 * Math.sin(TAU * rate * t)) / 1200);
        ph += f / SR; if (ph >= 1) ph -= 1; const x = ph * N, k = x | 0; let s = tb[k] + (tb[k + 1] - tb[k]) * (x - k);
        if (S.sub) { sp += f / 2 / SR; if (sp >= 1) sp -= 1; s += S.sub * Math.sin(TAU * sp); s *= 0.7; }
        const env = t < S.att ? t / S.att : t < held ? 1 : Math.max(0, 1 - (t - held) / S.rel);
        let o = s * env * 0.3 / Math.sqrt(voices) * (0.7 + 0.3 * vel);
        if (S.leslie) { const lfo = Math.sin(TAU * 5.7 * t); L[i] += o * (1 + 0.15 * lfo); R[i] += o * (1 - 0.15 * lfo); continue; }
        L[i] += o * gl; R[i] += o * gr;
      }
    }
    if (S.breath) for (let i = 0; i < len; i++) { const t = i / SR, env = (t < S.att * 2 ? 2.2 : 1) * (t < held ? 1 : Math.max(0, 1 - (t - held) / S.rel)); const v = bq(bp, noise()) * S.breath * env; L[i] += v; R[i] += v; }
    return { L, R, decays: false };
  }
  // plucked strings: extended Karplus-Strong
  const PLUCK = {
    guitar: { bright: 0.62, damp: 0.996, body: [[100, 6, 4], [205, 5, 3], [2800, 1.5, 2]], T: 4, pos: 0.18 },
    nylon: { bright: 0.42, damp: 0.995, body: [[95, 5, 4], [190, 5, 3]], T: 3.4, pos: 0.22 },
    eguitar: { bright: 0.7, damp: 0.9975, body: [[1800, 1.5, 3]], T: 5, pos: 0.12, chorus: true },
    harp: { bright: 0.55, damp: 0.9975, body: [[250, 2, 2]], T: 5, pos: 0.5 },
    harpsichord: { bright: 0.95, damp: 0.994, body: [[1500, 1, 3]], T: 2.6, pos: 0.08 },
    upright: { bright: 0.35, damp: 0.988, body: [[70, 4, 5], [140, 3, 3]], T: 1.5, pos: 0.25 },
    ebass: { bright: 0.5, damp: 0.994, body: [[90, 2, 3]], T: 2.4, pos: 0.15 }
  };
  function pluck(kind, m, vel, dur, seed) {
    const P = PLUCK[kind], f0 = hz(m), noise = noiseGen(seed);
    const T = clamp(P.T * Math.pow(2, -(m - 52) / 30), 0.6, 7), len = Math.floor(SR * Math.min(T + 0.1, 8)), out = new Float32Array(len);
    const period = SR / f0, D = Math.floor(period - 0.5), frac = period - 0.5 - D, ap = (1 - frac) / (1 + frac);
    // excitation: the string's displacement when released (a triangle peaking at the pluck point) plus a little noise,
    // smoothed by a brightness filter; this gives the smooth harmonic rolloff of a real pluck
    const buf = new Float32Array(D + 2), Lb = buf.length, pk = Math.max(1, Math.round(P.pos * Lb));
    for (let i = 0; i < Lb; i++) buf[i] = (i < pk ? i / pk : (Lb - i) / (Lb - pk)) + noise() * 0.08;
    let mean = 0; for (let i = 0; i < Lb; i++) mean += buf[i]; mean /= Lb; for (let i = 0; i < Lb; i++) buf[i] -= mean;
    const lpA = Math.exp(-TAU * (500 + 7000 * P.bright * (0.45 + vel * 0.6)) / SR);
    for (let pass = 0; pass < 2; pass++) { let z = buf[Lb - 1]; for (let i = 0; i < Lb; i++) { z = buf[i] * (1 - lpA) + z * lpA; buf[i] = z; } }
    // loop gain per period so the note dies in about T seconds, lower notes ring longer
    const g = Math.pow(10, -3 / (T * f0)) ;
    let idx = 0, prev = 0, apz = 0, apx = 0; const s = 0.5 + 0.45 * P.bright * 0.5;
    for (let i = 0; i < len; i++) {
      const cur = buf[idx]; const nxt = buf[(idx + 1) % buf.length];
      let y = (cur * s + nxt * (1 - s)) * g;
      // fractional delay all-pass
      const a = ap * (y - apz) + apx; apx = y; apz = a; y = a;
      buf[idx] = y; idx = (idx + 1) % buf.length; out[i] = cur; prev = cur;
    }
    // body resonances
    const res = P.body.map(([f, q, gdb]) => biquad('peak', f, q, SR, gdb));
    for (let i = 0; i < len; i++) { let v = out[i]; for (const c of res) v = bq(c, v); out[i] = v; }
    let mx = 0; for (let i = 0; i < Math.min(len, 4000); i++) mx = Math.max(mx, Math.abs(out[i]));
    const gain = 0.5 / (mx || 1);
    const L = new Float32Array(len), R = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / SR, v = out[i] * gain * (i < 30 ? i / 30 : 1);
      if (P.chorus) { const j = Math.max(0, i - Math.floor(SR * (0.006 + 0.002 * Math.sin(TAU * 0.8 * t)))); L[i] = v; R[i] = (out[j] * gain + v) * 0.5; }
      else { L[i] = v; R[i] = v; }
    }
    return { L, R, decays: true };
  }
  // mallets and bells: inharmonic modes
  function mallet(kind, m, vel) {
    const f0 = hz(m), S = { celesta: { r: [1, 2, 3.01, 4.02], a: [1, 0.25, 0.08, 0.04], T: 1.4 }, bells: { r: [1, 2.0, 2.99, 4.18, 5.41, 6.8], a: [1, 0.6, 0.5, 0.35, 0.2, 0.15], T: 3.2 }, marimba: { r: [1, 3.93, 9.2], a: [1, 0.35, 0.08], T: 0.7 }, timpani: { r: [1, 1.5, 1.99, 2.44, 2.89], a: [1, 0.8, 0.6, 0.4, 0.25], T: 2.2 } }[kind];
    const T = S.T * clamp(Math.pow(2, -(m - 72) / 30), 0.4, 2.5), len = Math.floor(SR * Math.min(T * 1.2 + 0.1, 6)), L = new Float32Array(len), R = new Float32Array(len);
    S.r.forEach((r, j) => { const f = f0 * r; if (f > 18000) return; const w = TAU * f / SR, d = Math.exp(-1 / ((T / (1 + j * 0.8)) * SR / 6.9)); let e = S.a[j] * (j ? 0.6 + vel * 0.6 : 1) * 0.3, x = 1, y = 0; const c = Math.cos(w), s = Math.sin(w);
      for (let i = 0; i < len; i++) { const v = y * e; L[i] += v; R[i] += v * (j % 2 ? 0.9 : 1.05); const nx = x * c - y * s; y = x * s + y * c; x = nx; e *= d; if (e < 1e-5) break; } });
    if (kind === 'timpani') { const n = noiseGen(m), lp = biquad('lp', 400, 0.7, SR); for (let i = 0; i < SR * 0.05; i++) { const v = bq(lp, n()) * 0.25 * Math.exp(-i / (SR * 0.012)); L[i] += v; R[i] += v; } }
    for (let i = 0; i < 30; i++) { L[i] *= i / 30; R[i] *= i / 30; }
    return { L, R, decays: true };
  }
  // synths: band-limited saw tables, filter envelopes
  function synth(kind, m, vel, dur, seed) {
    const f0 = hz(m), held = Math.max(0.06, dur);
    const S = {
      synthlead: { g: 1.5, det: [-7, 7], att: 0.01, dec: 0.3, sus: 0.75, rel: 0.15, cut: [6500, 2600], ct: 0.3, q: 1.2, vib: 0.12, sub: 0 },
      synthpad: { det: [-14, -5, 5, 14], att: 0.6, dec: 0.5, sus: 0.85, rel: 0.9, cut: [1500, 1900], ct: 1.2, q: 0.9, vib: 0, sub: 0, wide: 0.9 },
      pluck: { det: [-6, 6], att: 0.003, dec: 0.35, sus: 0, rel: 0.12, cut: [7000, 500], ct: 0.18, q: 2.5, vib: 0, sub: 0, g: 2 },
      synthbass: { det: [0], att: 0.004, dec: 0.25, sus: 0.8, rel: 0.08, cut: [2600, 420], ct: 0.16, q: 2, vib: 0, sub: 0.6 }
    }[kind];
    const tb = table(sawAmps(f0)), N = tb.length - 1, len = Math.floor(SR * (held + S.rel + 0.02)), L = new Float32Array(len), R = new Float32Array(len);
    const nv = S.det.length;
    const fl = [biquad('lp', S.cut[0], S.q, SR), biquad('lp', S.cut[0], S.q, SR)];
    const phs = S.det.map((_, i) => ((seed * 0.11) + i * 0.27) % 1); let sp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / SR, va = S.vib && t > 0.3 ? S.vib * Math.sin(TAU * 5.5 * t) : 0;
      let l = 0, r = 0;
      for (let v = 0; v < nv; v++) { phs[v] += f0 * Math.pow(2, (S.det[v] + va * 100) / 1200) / SR; if (phs[v] >= 1) phs[v] -= 1; const x = phs[v] * N, k = x | 0, s = tb[k] + (tb[k + 1] - tb[k]) * (x - k); const pan = nv > 1 ? (v / (nv - 1) * 2 - 1) * (S.wide || 0.4) : 0; l += s * (1 - pan) * 0.5; r += s * (1 + pan) * 0.5; }
      if (S.sub) { sp += f0 / 2 / SR; if (sp >= 1) sp -= 1; const sq = sp < 0.5 ? 1 : -1; l += S.sub * Math.sin(TAU * sp) * 0.8 + sq * 0.1; r += S.sub * Math.sin(TAU * sp) * 0.8 + sq * 0.1; }
      if ((i & 31) === 0) { const c = S.cut[1] + (S.cut[0] - S.cut[1]) * Math.exp(-t / S.ct) * (0.6 + vel * 0.4) + (kind === 'synthpad' ? 300 * Math.sin(TAU * 0.3 * t) : 0); const n0 = biquad('lp', c, S.q, SR); for (const f of fl) { f.b0 = n0.b0; f.b1 = n0.b1; f.b2 = n0.b2; f.a1 = n0.a1; f.a2 = n0.a2; } }
      const env = S.sus === 0
        ? (t < S.att ? t / S.att : Math.exp(-(t - S.att) / S.dec)) * (t < held ? 1 : Math.max(0, 1 - (t - held) / S.rel))
        : envAR(i, SR, S.att, S.dec, S.sus, held, S.rel);
      const g = 0.24 * (S.g || 1) / Math.sqrt(nv) * env;
      L[i] = bq(fl[0], l) * g; R[i] = bq(fl[1], r) * g;
    }
    return { L, R, decays: kind === 'pluck' };
  }
  // retro game sound chips: pulse waves (NES/Game Boy/GBA square channels), the NES triangle bass, a 4-bit 'wave'
  // channel and a 16-bit (SNES-style) brass lead; volumes step like a sound chip's, vibrato arrives late like the music of the era
  function chip(kind, m, vel, dur) {
    const f0 = hz(m), held = Math.max(0.05, dur), P = { pulse: { duty: 0.5, rel: 0.03, vib: 0.18, g: 0.17 }, pulse25: { duty: 0.25, rel: 0.03, vib: 0.18, g: 0.17 }, triangle: { tri: true, rel: 0.02, vib: 0, g: 0.42 }, wave: { wave: true, rel: 0.05, vib: 0.12, g: 0.3 }, snesbrass: { brass: true, rel: 0.12, vib: 0.22, g: 0.3 } }[kind];
    const len = Math.floor(SR * (held + P.rel + 0.01)), L = new Float32Array(len), R = new Float32Array(len); let ph = 0;
    const W4 = [0, 2, 5, 8, 11, 13, 15, 15, 14, 12, 9, 6, 3, 1, 0, 0].map(v => v / 7.5 - 1);
    const lp = biquad('lp', P.brass ? 3200 : 9000, 0.7, SR), lp2 = biquad('lp', P.brass ? 3200 : 9000, 0.7, SR);
    for (let i = 0; i < len; i++) {
      const t = i / SR, va = P.vib && t > 0.25 ? P.vib * Math.sin(TAU * 6 * t) * Math.min(1, (t - 0.25) / 0.2) : 0; ph += f0 * Math.pow(2, va / 12) / SR; if (ph >= 1) ph -= 1;
      let x; if (P.tri) x = Math.round((ph < 0.5 ? 4 * ph - 1 : 3 - 4 * ph) * 7.5) / 7.5; else if (P.wave) x = W4[(ph * 16) | 0]; else if (P.brass) { const sw = 2 * ph - 1, sq = ph < 0.5 ? 1 : -1; x = 0.6 * sw + 0.4 * sq * Math.min(1, t * 8); } else x = ph < P.duty ? 1 : -1;
      let env = t < held ? (P.brass ? Math.min(1, t / 0.03) * (0.75 + 0.25 * Math.exp(-t / 0.2)) : 1 - Math.min(0.5, t / Math.max(0.4, held * 2)) ) : Math.max(0, 1 - (t - held) / P.rel);
      if (!P.brass) env = Math.ceil(env * 15) / 15;
      const y = x * env * P.g * (0.55 + vel * 0.45); L[i] = P.brass ? bq(lp, y) : bq(lp, y); R[i] = P.brass ? bq(lp2, y) : L[i];
    }
    return { L, R };
  }
  // drum kits: GM note numbers
  function drum(kit, note, vel, seed) {
    const n = noiseGen(seed + note * 31), out = (sec) => { const len = Math.floor(SR * sec); return [new Float32Array(len), len]; };
    const soft = kit === 'kit-soft' || kit === 'kit-brush', cine = kit === 'kit-cine', elec = kit === 'kit-electro';
    let L, len;
    /* chip drums: the noise channel (short = hats, longer and lower = snare) and a pitch-dropping square kick */
    if (kit === 'kit-chip') {
      const cd = (sec, f, sweep, noise, g) => { const ln = Math.floor(SR * sec), y = new Float32Array(ln); let ph = 0, hold = 0, nv = 0; const per = Math.max(1, Math.round(SR / (noise || 8000))); for (let i = 0; i < ln; i++) { const t = i / SR, e = Math.ceil(Math.exp(-t / (sec / 4)) * 15) / 15; if (noise) { if (hold-- <= 0) { nv = n() > 0 ? 1 : -1; hold = per; } y[i] = nv * e * g; } else { ph += (f * Math.exp(-t / sweep) + 40) / SR; if (ph >= 1) ph -= 1; y[i] = (ph < 0.5 ? 1 : -1) * e * g; } } return y; };
      L = note === 35 || note === 36 ? cd(0.18, 220, 0.03, 0, 0.5) : note === 38 || note === 40 || note === 39 ? cd(0.16, 0, 0, 3500, 0.32) : note === 42 || note === 44 ? cd(0.04, 0, 0, 14000, 0.16) : note === 46 ? cd(0.2, 0, 0, 14000, 0.14) : note === 49 || note === 57 ? cd(0.8, 0, 0, 9000, 0.14) : note >= 41 && note <= 50 ? cd(0.2, 160 + (note - 41) * 18, 0.08, 0, 0.35) : cd(0.08, 0, 0, 6000, 0.2);
      len = L.length; const g = 0.5 + vel * 0.5; for (let i = 0; i < len; i++) L[i] *= g; return { L, R: L.slice(), decays: true };
    }
    const kick = (f1, f2, sweep, dec, click) => { [L, len] = out(dec * 1.3 + 0.05); let ph = 0; for (let i = 0; i < len; i++) { const t = i / SR, f = f2 + (f1 - f2) * Math.exp(-t / sweep); ph += TAU * f / SR; L[i] = Math.sin(ph) * Math.exp(-t / (dec / 3.5)) * 0.9; } const hp = biquad('hp', 2500, 0.7, SR); for (let i = 0; i < SR * 0.01; i++) L[i] += bq(hp, n()) * click * Math.exp(-i / (SR * 0.002)); };
    const noiseHit = (dec, f, type, q, g, tone) => { [L, len] = out(dec * 1.6 + 0.02); const c = biquad(type, f, q, SR); for (let i = 0; i < len; i++) { const t = i / SR; L[i] = bq(c, n()) * Math.exp(-t / (dec / 4)) * g; if (tone) L[i] += Math.sin(TAU * tone * t) * Math.exp(-t / 0.04) * g * 0.6; } };
    const metal = (dec, g) => { [L, len] = out(dec * 1.4); const hp = biquad('hp', 6000, 0.7, SR); const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21]; const ph = ratios.map(() => 0); for (let i = 0; i < len; i++) { const t = i / SR; let s = 0; ratios.forEach((r, j) => { ph[j] += 160 * r * 2.3 / SR; s += (ph[j] % 1) < 0.5 ? 1 : -1; }); L[i] = bq(hp, s * 0.15 + n() * 0.5) * Math.exp(-t / (dec / 4)) * g; } };
    switch (note) {
      case 35: case 36: if (cine) kick(90, 38, 0.08, 1.6, 0.3); else if (soft) kick(110, 50, 0.04, 0.35, 0.15); else if (elec) kick(160, 44, 0.05, 0.7, 0.4); else kick(150, 50, 0.045, 0.45, 0.6); break;
      case 37: noiseHit(0.05, 2200, 'bp', 2, 0.6, 600); break;
      case 38: case 40: if (kit === 'kit-brush') { [L, len] = out(0.35); const c = biquad('bp', 3500, 0.6, SR); for (let i = 0; i < len; i++) { const t = i / SR; L[i] = bq(c, n()) * (t < 0.02 ? t / 0.02 : Math.exp(-(t - 0.02) / 0.08)) * 0.45; } } else if (cine) noiseHit(0.5, 1500, 'bp', 0.6, 0.6, 140); else noiseHit(soft ? 0.12 : 0.2, elec ? 2500 : 1800, 'hp', 0.7, soft ? 0.35 : 0.55, 190); break;
      case 39: [L, len] = out(0.25); { const c = biquad('bp', 1300, 1.2, SR); for (let i = 0; i < len; i++) { const t = i / SR, b = [0, 0.01, 0.02].reduce((s, o) => s + (t >= o ? Math.exp(-(t - o) / (o === 0.02 ? 0.06 : 0.004)) : 0), 0); L[i] = bq(c, n()) * b * 0.6; } } break;
      case 42: case 44: if (soft) noiseHit(0.05, 8000, 'hp', 0.7, 0.18); else metal(elec ? 0.04 : 0.06, 0.35); break;
      case 46: metal(0.35, 0.3); break;
      case 49: case 57: metal(1.8, 0.3); break;
      case 51: case 59: [L, len] = out(1.6); { const ratios = [1, 1.41, 1.84, 2.33, 2.97]; const hp = biquad('hp', 3000, 0.7, SR); for (let i = 0; i < len; i++) { const t = i / SR; let s = 0; ratios.forEach(r => s += Math.sin(TAU * 980 * r * t)); L[i] = bq(hp, s * 0.12 + n() * 0.08) * Math.exp(-t / 0.45) * (kit === 'kit-brush' ? 0.35 : 0.3); } } break;
      case 41: case 43: case 45: case 47: case 48: case 50: { const f = { 41: 75, 43: 90, 45: 110, 47: 130, 48: 150, 50: 175 }[note]; kick(f * 1.5, f, 0.06, cine ? 1.2 : 0.5, 0.2); } break;
      case 70: case 82: [L, len] = out(0.12); { const hp = biquad('hp', 5500, 0.7, SR); for (let i = 0; i < len; i++) { const t = i / SR; L[i] = bq(hp, n()) * Math.sin(Math.PI * Math.min(1, t / 0.09)) * 0.25; } } break;
      case 54: noiseHit(0.15, 7000, 'hp', 0.7, 0.3); break;
      case 75: case 76: case 77: noiseHit(0.06, 2500, 'bp', 4, 0.5, 1800); break;
      default: noiseHit(0.1, 3000, 'bp', 1, 0.3);
    }
    const g = 0.4 + vel * 0.6; for (let i = 0; i < len; i++) L[i] *= g;
    const pan = { 42: 0.25, 44: 0.25, 46: 0.25, 51: -0.3, 49: -0.35, 70: 0.35, 45: -0.2, 48: 0.15, 50: 0.3 }[note] || 0;
    const R = L.slice(); const gl = Math.cos((pan + 1) * Math.PI / 4) * 1.41, gr = Math.sin((pan + 1) * Math.PI / 4) * 1.41;
    for (let i = 0; i < len; i++) { R[i] *= gr; L[i] *= gl; }
    return { L, R, decays: true };
  }

  // ---------- catalogue ----------
  // range: playable range; comfort: where the arranger likes to put a melody/part; roles: what it can do in an arrangement
  const LIST = [
    ['piano', 'Grand Piano', 'keys', [21, 108], [55, 88], ['melody', 'chords', 'bass', 'counter'], '#e8d6a8', 'grand', (m, v, d, s) => piano(m, v, d, s)],
    ['epiano', 'Electric Piano', 'keys', [28, 103], [52, 84], ['chords', 'melody'], '#d9a36a', 'grand', (m, v, d) => epiano(m, v, d)],
    ['organ', 'Organ', 'keys', [36, 96], [48, 79], ['chords', 'pad'], '#c99652', 'grand', (m, v, d, s) => wind('organ', m, v, d, s)],
    ['harpsichord', 'Harpsichord', 'keys', [29, 89], [53, 84], ['chords', 'melody', 'counter'], '#bfa070', 'grand', (m, v, d, s) => pluck('harpsichord', m, v, d, s)],
    ['celesta', 'Celesta', 'keys', [60, 108], [72, 96], ['melody', 'counter'], '#f1e7c4', 'treble', (m, v) => mallet('celesta', m, v)],
    ['bells', 'Bells', 'perc-tonal', [60, 96], [67, 91], ['melody', 'counter'], '#f6e3a0', 'treble', (m, v) => mallet('bells', m, v)],
    ['marimba', 'Marimba', 'perc-tonal', [45, 96], [55, 84], ['melody', 'chords', 'counter'], '#d58b5a', 'grand', (m, v) => mallet('marimba', m, v)],
    ['harp', 'Harp', 'strings', [24, 103], [48, 88], ['chords', 'melody', 'counter'], '#e4c38c', 'grand', (m, v, d, s) => pluck('harp', m, v, d, s)],
    ['guitar', 'Acoustic Guitar', 'guitar', [40, 84], [48, 76], ['chords', 'melody', 'counter'], '#d9a35f', 'treble8', (m, v, d, s) => pluck('guitar', m, v, d, s)],
    ['nylon', 'Nylon Guitar', 'guitar', [40, 84], [50, 76], ['chords', 'melody', 'counter'], '#cf9c6c', 'treble8', (m, v, d, s) => pluck('nylon', m, v, d, s)],
    ['eguitar', 'Clean Electric Guitar', 'guitar', [40, 88], [50, 79], ['chords', 'melody', 'counter'], '#8fb8d8', 'treble8', (m, v, d, s) => pluck('eguitar', m, v, d, s)],
    ['ebass', 'Electric Bass', 'bass', [28, 60], [31, 52], ['bass'], '#b18cf0', 'bass8', (m, v, d, s) => pluck('ebass', m, v, d, s)],
    ['upright', 'Upright Bass', 'bass', [28, 57], [31, 50], ['bass'], '#a681d6', 'bass8', (m, v, d, s) => pluck('upright', m, v, d, s)],
    ['synthbass', 'Synth Bass', 'bass', [24, 55], [28, 48], ['bass'], '#9d7cf7', 'bass', (m, v, d, s) => synth('synthbass', m, v, d, s)],
    ['violin', 'Violin', 'strings', [55, 100], [64, 91], ['melody', 'counter', 'pad'], '#e9724c', 'treble', (m, v, d, s) => bowed('violin', m, v, d, s)],
    ['viola', 'Viola', 'strings', [48, 88], [55, 79], ['counter', 'melody', 'pad'], '#d9644a', 'alto', (m, v, d, s) => bowed('viola', m, v, d, s)],
    ['cello', 'Cello', 'strings', [36, 76], [43, 67], ['bass', 'counter', 'melody'], '#c0573f', 'bass', (m, v, d, s) => bowed('cello', m, v, d, s)],
    ['contrabass', 'Double Bass (bowed)', 'strings', [28, 60], [31, 50], ['bass'], '#9b4634', 'bass8', (m, v, d, s) => bowed('contrabass', m, v, d, s)],
    ['strings', 'String Ensemble', 'strings', [36, 96], [48, 84], ['pad', 'chords', 'melody', 'counter'], '#ef8e5f', 'grand', (m, v, d, s) => bowed(m < 55 ? (m < 43 ? 'cello' : 'viola') : 'violin', m, v, d, s, 3, 0.7)],
    ['choir', 'Choir', 'voice', [48, 79], [53, 74], ['pad', 'chords', 'melody'], '#e7c6d8', 'grand', (m, v, d, s) => wind('choir', m, v, d, s)],
    ['flute', 'Flute', 'winds', [60, 96], [67, 91], ['melody', 'counter'], '#8fd3d6', 'treble', (m, v, d, s) => wind('flute', m, v, d, s)],
    ['clarinet', 'Clarinet', 'winds', [50, 89], [55, 79], ['melody', 'counter'], '#6fc0c4', 'treble', (m, v, d, s) => wind('clarinet', m, v, d, s)],
    ['horn', 'French Horn', 'brass', [41, 77], [48, 70], ['counter', 'pad', 'melody'], '#e8c547', 'treble', (m, v, d, s) => wind('horn', m, v, d, s)],
    ['synthlead', 'Synth Lead', 'synth', [48, 96], [60, 86], ['melody', 'counter'], '#7ee081', 'treble', (m, v, d, s) => synth('synthlead', m, v, d, s)],
    ['synthpad', 'Synth Pad', 'synth', [36, 84], [48, 76], ['pad', 'chords'], '#5fb6a0', 'grand', (m, v, d, s) => synth('synthpad', m, v, d, s)],
    ['pluck', 'Synth Pluck', 'synth', [48, 96], [55, 84], ['chords', 'counter', 'melody'], '#9be37a', 'treble', (m, v, d, s) => synth('pluck', m, v, d, s)],
    ['brass', 'Brass Section', 'brass', [40, 84], [53, 77], ['melody', 'counter', 'pad', 'chords'], '#f0b840', 'treble', (m, v, d, s) => { const a = wind('horn', m, v, d, s), b = chip('snesbrass', m + 12 > 84 ? m : m, v, d); const n = Math.max(a.L.length, b.L.length), L = new Float32Array(n), R = new Float32Array(n); for (let i = 0; i < n; i++) { L[i] = (a.L[i] || 0) * 0.8 + (b.L[i] || 0) * 0.5; R[i] = (a.R[i] || 0) * 0.8 + (b.R[i] || 0) * 0.5; } return { L, R }; }],
    ['pulse', 'Chip Pulse (8-bit)', 'chip', [36, 96], [60, 84], ['melody', 'counter', 'chords'], '#7fd6ff', 'treble', (m, v, d) => chip('pulse', m, v, d)],
    ['pulse25', 'Chip Pulse Thin (8-bit)', 'chip', [36, 96], [55, 84], ['chords', 'counter', 'melody'], '#6fc2f0', 'treble', (m, v, d) => chip('pulse25', m, v, d)],
    ['triangle', 'Chip Triangle Bass (8-bit)', 'chip', [24, 72], [33, 55], ['bass', 'counter'], '#5aa8e0', 'bass', (m, v, d) => chip('triangle', m, v, d)],
    ['wave', 'Chip Wave (Game Boy/GBA)', 'chip', [36, 90], [48, 79], ['melody', 'counter', 'bass', 'chords'], '#4fe0c8', 'treble', (m, v, d) => chip('wave', m, v, d)],
    ['snesbrass', '16-bit Brass Lead', 'chip', [40, 88], [55, 79], ['melody', 'counter'], '#ffcc66', 'treble', (m, v, d) => chip('snesbrass', m, v, d)],
    ['timpani', 'Timpani', 'perc-tonal', [36, 57], [38, 55], ['bass'], '#a07d5b', 'bass', (m, v) => mallet('timpani', m, v)],
    ['kit-pop', 'Drum Kit', 'drums', [35, 82], [35, 82], ['drums'], '#e9724c', 'perc', null],
    ['kit-soft', 'Soft Percussion', 'drums', [35, 82], [35, 82], ['drums'], '#f2c14e', 'perc', null],
    ['kit-brush', 'Jazz Brushes', 'drums', [35, 82], [35, 82], ['drums'], '#d0b46a', 'perc', null],
    ['kit-electro', 'Electronic Drums', 'drums', [35, 82], [35, 82], ['drums'], '#c86cf0', 'perc', null],
    ['kit-cine', 'Cinematic Percussion', 'drums', [35, 82], [35, 82], ['drums'], '#c46a4a', 'perc', null],
    ['kit-chip', 'Chip Drums (8-bit)', 'drums', [35, 82], [35, 82], ['drums'], '#7fd6ff', 'perc', null]
  ];
  const BY = {}; LIST.forEach(([id, name, family, range, comfort, roles, color, clef, gen]) => BY[id] = { id, name, family, range, comfort, roles, color, clef, gen, drums: family === 'drums' });
  const isDrum = id => !!(BY[id] && BY[id].drums);
  const DRUM_NAMES = { 35: 'Kick', 36: 'Kick', 37: 'Rim', 38: 'Snare', 39: 'Clap', 40: 'Snare', 41: 'Low tom', 42: 'Closed hat', 43: 'Low tom', 44: 'Pedal hat', 45: 'Mid tom', 46: 'Open hat', 47: 'Mid tom', 48: 'High tom', 49: 'Crash', 50: 'High tom', 51: 'Ride', 54: 'Tambourine', 57: 'Crash', 59: 'Ride', 70: 'Shaker', 75: 'Claves', 76: 'Wood block', 77: 'Wood block', 82: 'Shaker' };

  // ---------- note buffer cache ----------
  const cache = new Map(); let cacheSamples = 0; const CACHE_MAX = 24e6;
  const vb = v => Math.round(clamp(v, 0.05, 1) * 4) / 4 || 0.25;
  function key(id, m, v, d) { const I = BY[id]; const sustained = I && !I.drums && I.gen && !decaysById[id]; return `${id}|${m}|${vb(v)}|${sustained ? Math.round(Math.min(d, 8) * 10) / 10 : 0}`; }
  const decaysById = { piano: 1, epiano: 1, harpsichord: 1, celesta: 1, bells: 1, marimba: 1, harp: 1, guitar: 1, nylon: 1, eguitar: 1, ebass: 1, upright: 1, timpani: 1, pluck: 1 };
  // ---------- sampled instruments ----------
  // Recordings of real instruments (samples/, see samples/CREDITS.txt): the Salamander Grand Piano and the Fluid R3
  // General MIDI set, one recording every three semitones, re-pitched in between. Each instrument downloads the first
  // time it is used; until then (or offline) the synthesized voice above plays instead. Drums stay synthesized.
  const SMP = { on: true, index: null, sets: {}, loading: {} };
  try { SMP.on = localStorage.getItem('sampleall-synth-only') !== '1'; } catch (e) { }
  const smpIndex = () => SMP.index || (SMP.index = fetch('samples/index.json').then(r => r.json()).catch(() => { SMP.index = null; return {}; }));
  function loadSamples(id) {
    if (SMP.sets[id]) return Promise.resolve(true);
    if (!SMP.on || !BY[id] || BY[id].drums) return Promise.resolve(false);
    return SMP.loading[id] || (SMP.loading[id] = (async () => {
      const e = (await smpIndex())[id]; if (!e) return false;
      // one file per instrument: { notes: { midi: base64 mp3 } } (the artifact host limits how many files it holds)
      const pack = await (await fetch(`samples/${id}.json`)).json();
      const ctx = new OfflineAudioContext(2, 1, SR), notes = new Map(), piano = id === 'piano';
      const bytes = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
      await Promise.all(e.notes.filter(m => pack.notes[m]).map(async m => {
        try {
          const b = await ctx.decodeAudioData(bytes(pack.notes[m]));
          const L0 = b.getChannelData(0), R0 = b.numberOfChannels > 1 ? b.getChannelData(1) : L0;
          // skip the encoder's leading silence so notes start on time
          let pk = 0; for (let i = 0; i < L0.length; i++) pk = Math.max(pk, Math.abs(L0[i]));
          let s = 0; while (s < L0.length && Math.abs(L0[s]) < pk * 0.03) s++; s = Math.max(0, s - 12);
          // piano recordings ring for up to 25 s: keep a few seconds (longer in the bass) to save memory, fading the end
          const keep = piano ? Math.floor(SR * (3.5 + 3 * (108 - m) / 87)) : L0.length - s, n = Math.min(L0.length - s, keep);
          const L = L0.slice(s, s + n), R = R0.slice(s, s + n);
          { const f = Math.min(n, Math.floor(SR * (piano ? 0.6 : 0.05))); for (let i = 0; i < f; i++) { const g = 1 - i / f; L[n - f + i] *= g; R[n - f + i] *= g; } }
          notes.set(m, { L, R });
        } catch (err) { }
      }));
      if (!notes.size) return false;
      // match the loudness of the synthesized voice so mixes keep their balance
      const keys = [...notes.keys()].sort((a, b) => a - b), mid = keys.reduce((a, k) => Math.abs(k - 64) < Math.abs(a - 64) ? k : a, keys[0]);
      const rms = (x, n) => { let s = 0; n = Math.min(n, x.length); for (let i = 0; i < n; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, n)); };
      const syn = BY[id].gen(mid, 0.75, 1, 1), gain = clamp(rms(syn.L, SR) / Math.max(1e-6, rms(notes.get(mid).L, SR)), 0.3, 25);
      SMP.sets[id] = { notes, keys, gain };
      for (const k of [...cache.keys()]) if (k.startsWith(id + '|')) { cacheSamples -= cache.get(k).length * 2; cache.delete(k); }
      return true;
    })().catch(() => false).then(ok => { if (!ok) delete SMP.loading[id]; return ok; }));
  }
  const sampled = id => SMP.on && !!SMP.sets[id];
  const loadAll = (ids, ms = 20000) => Promise.race([Promise.all([...new Set(ids)].map(loadSamples)), new Promise(r => setTimeout(r, ms))]);
  function setSampled(on) { SMP.on = !!on; try { localStorage.setItem('sampleall-synth-only', on ? '0' : '1'); } catch (e) { } cache.clear(); cacheSamples = 0; }
  // one note from the nearest recording: re-pitched, looped if held longer than the recording, softer notes darker
  function sampleNote(id, m, v, d) {
    const S = SMP.sets[id], k = S.keys.reduce((a, q) => Math.abs(q - m) < Math.abs(a - m) ? q : a, S.keys[0]), src = S.notes.get(k), r = Math.pow(2, (m - k) / 12);
    const decays = !!decaysById[id], rel = decays ? 0 : (BY[id].family === 'keys' ? 0.08 : 0.25);
    const outLen = decays ? Math.floor(src.L.length / r) : Math.floor(SR * (Math.max(0.08, d) + rel));
    let L = src.L, R = src.R;
    const need = Math.ceil(outLen * r) + 4;
    if (need > L.length) {
      // sustained recordings are ~3 s long: repeat their steady middle with crossfades
      const ls = Math.floor(L.length * 0.35), le = L.length - Math.floor(SR * 0.15), seg = le - ls, xf = Math.min(Math.floor(SR * 0.12), seg >> 2);
      const EL = new Float32Array(need), ER = new Float32Array(need); EL.set(L.subarray(0, le)); ER.set(R.subarray(0, le));
      let w = le;
      while (w < need) {
        for (let i = 0; i < seg && w + i - xf < need; i++) {
          const o = w + i - xf; if (o < 0) continue; const a = ls + i;
          if (i < xf) { const g = i / xf, c = Math.sqrt(1 - g), s = Math.sqrt(g); EL[o] = EL[o] * c + L[a] * s; ER[o] = ER[o] * c + R[a] * s; } else { EL[o] = L[a]; ER[o] = R[a]; }
        }
        w += seg - xf;
      }
      L = EL; R = ER;
    }
    const OL = new Float32Array(outLen), OR = new Float32Array(outLen), g = S.gain;
    // brightness by velocity (a one-pole low-pass), for struck and plucked sounds
    const cut = decays ? 1800 + 16000 * Math.pow(clamp(v, 0.1, 1), 1.5) : 20000, a = Math.exp(-TAU * Math.min(cut, SR * 0.45) / SR);
    let yl = 0, yr = 0;
    for (let i = 0; i < outLen; i++) {
      const p = i * r, j = p | 0, f = p - j; if (j + 1 >= L.length) break;
      const xl = (L[j] + (L[j + 1] - L[j]) * f) * g, xr = (R[j] + (R[j + 1] - R[j]) * f) * g;
      if (cut < 19000) { yl = xl + (yl - xl) * a; yr = xr + (yr - xr) * a; OL[i] = yl; OR[i] = yr; } else { OL[i] = xl; OR[i] = xr; }
    }
    if (rel) { const n = Math.min(outLen, Math.floor(SR * rel)); for (let i = 0; i < n; i++) { const q = 1 - i / n; OL[outLen - n + i] *= q * q; OR[outLen - n + i] *= q * q; } }
    return { L: OL, R: OR, decays };
  }

  function noteBuffer(id, m, v, d) {
    const k = key(id, m, v, d) + (sampled(id) ? '|s' : ''); let b = cache.get(k); if (b) { cache.delete(k); cache.set(k, b); return b; }
    const I = BY[id] || BY.piano, seed = Theory.hashStr(k);
    if (!I.drums && SMP.on && !SMP.sets[I.id]) loadSamples(I.id);
    const res = I.drums ? drum(id, m, vb(v), seed) : sampled(I.id) ? sampleNote(I.id, m, vb(v), Math.min(d, 8)) : I.gen(m, vb(v), Math.min(d, 8), seed);
    b = new AudioBuffer({ numberOfChannels: 2, length: res.L.length, sampleRate: SR }); b.copyToChannel(res.L, 0); b.copyToChannel(res.R, 1); b.decays = res.decays;
    cache.set(k, b); cacheSamples += res.L.length * 2;
    while (cacheSamples > CACHE_MAX && cache.size > 1) { const [k0, b0] = cache.entries().next().value; cache.delete(k0); cacheSamples -= b0.length * 2; }
    return b;
  }
  // a convolution reverb impulse: decorrelated noise, exponential decay, darker as it decays
  const irCache = {};
  function ir(ctx, secs = 2.2, damp = 0.5) {
    const k = ctx.sampleRate + '|' + secs + '|' + damp; if (irCache[k]) return irCache[k];
    const sr = ctx.sampleRate, len = Math.floor(sr * secs), b = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: sr });
    for (let ch = 0; ch < 2; ch++) { const d = new Float32Array(len), n = noiseGen(ch + 7); let lp = 0; for (let i = 0; i < len; i++) { const t = i / len, a = Math.exp(-6.9 * t * 1.05), c = 0.9 - damp * 0.75 * t; lp = lp * (1 - c) + n() * c; d[i] = lp * a * (i < sr * 0.012 ? i / (sr * 0.012) : 1); } [Math.floor(sr * 0.011), Math.floor(sr * 0.019), Math.floor(sr * 0.027)].forEach((o, j) => { if (o < len) d[o + ch * 13] += 0.35 / (j + 1); }); b.copyToChannel(d, ch); }
    return (irCache[k] = b);
  }

  // ---------- playing ----------
  const dbg = db => Math.pow(10, db / 20);
  // one note into `dest` at time t (context seconds). Returns a stopper for live playing.
  function schedule(ctx, dest, id, m, v, t, d) {
    const buf = noteBuffer(id, m, v, d), src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = buf;
    const lvl = 0.25 + 0.75 * clamp(v, 0, 1); g.gain.value = lvl; src.connect(g).connect(dest); src.start(t);
    const I = BY[id];
    if (buf.decays && !I.drums && d != null && isFinite(d)) { const off = t + Math.max(0.03, d); const rel = id === 'piano' ? (m > 88 ? 0.5 : 0.11) : id === 'harp' || id === 'celesta' || id === 'bells' ? 0.6 : 0.09; g.gain.setValueAtTime(lvl, off); g.gain.setTargetAtTime(0, off, rel / 3); src.stop(off + rel * 3 + 0.05); }
    return { src, g, stop(at) { const tt = Math.max(at ?? ctx.currentTime, ctx.currentTime); try { g.gain.cancelScheduledValues(tt); g.gain.setValueAtTime(g.gain.value, tt); g.gain.setTargetAtTime(0, tt, (id === 'piano' ? 0.1 : 0.12) / 3); src.stop(tt + 0.4); } catch (e) { } } };
  }
  // A live channel for the virtual piano: dry + reverb into the destination.
  function liveBus(ctx, id = 'piano', verb = 0.18) {
    const inp = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain(), conv = ctx.createConvolver(); conv.buffer = ir(ctx, 2.0, 0.55);
    inp.connect(dry).connect(ctx.destination); inp.connect(conv).connect(wet).connect(ctx.destination); wet.gain.value = verb; dry.gain.value = 0.9; inp.gain.value = 0.9;
    return { input: inp, id, setVerb(v) { wet.gain.value = v; } };
  }
  // seq: {bpm, parts:[{inst, notes:[{b,l,p,v}], vol, pan, mute, solo, verb}]}; renders [fromBeat, toBeat)
  async function render(seq, opts = {}) {
    const bpm = (seq.bpm || 120) * (opts.tempoScale || 1), spb = 60 / bpm, from = opts.fromBeat ?? 0;
    const parts = seq.parts.filter(p => !p.mute && (!seq.parts.some(x => x.solo) || p.solo) && (!opts.only || opts.only.includes(p.id)));
    if (SMP.on) { opts.progress && opts.progress(0.02); await loadAll(parts.map(p => p.inst)); }
    let lastBeat = 0; parts.forEach(p => p.notes.forEach(n => { if (n.b + n.l > lastBeat) lastBeat = n.b + n.l; }));
    const to = Math.min(opts.toBeat ?? lastBeat, lastBeat), tail = opts.tail ?? 2.5;
    const length = Math.max(0.5, (to - from) * spb + tail);
    const ctx = new OfflineAudioContext(2, Math.ceil(length * SR), SR);
    const master = ctx.createGain(); master.gain.value = dbg(opts.masterDb ?? -2);
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 2.5; comp.attack.value = 0.008; comp.release.value = 0.2; comp.knee.value = 8;
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -2; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08; lim.knee.value = 0;
    master.connect(comp).connect(lim).connect(ctx.destination);
    const conv = ctx.createConvolver(); conv.buffer = ir(ctx, opts.verbSecs || 2.4, 0.5); const wet = ctx.createGain(); wet.gain.value = 0.9; conv.connect(wet).connect(master);
    let count = 0;
    for (const p of parts) {
      const g = ctx.createGain(); g.gain.value = dbg(p.vol ?? 0); const pan = ctx.createStereoPanner(); pan.pan.value = p.pan ?? 0;
      g.connect(pan).connect(master); if ((p.verb ?? 0.2) > 0) { const s = ctx.createGain(); s.gain.value = p.verb ?? 0.2; pan.connect(s).connect(conv); }
      // the part is mixed here in code and enters the mixer as one stereo source (a node per note inside a
      // song-length render gets slower with every note and every second)
      const len = Math.ceil(length * SR), TL = new Float32Array(len), TR = new Float32Array(len), I = BY[p.inst] || BY.piano;
      for (const n of p.notes) {
        if (n.b + n.l <= from || n.b >= to) continue;
        const t = Math.max(0, (n.b - from) * spb + (n.dt || 0)), d = Math.max(0.05, (Math.min(n.b + n.l, to + 4) - Math.max(n.b, from)) * spb), v = n.v ?? 0.8;
        const buf = noteBuffer(p.inst, n.p, v, d), L = buf.getChannelData(0), R = buf.getChannelData(1), lvl = 0.25 + 0.75 * clamp(v, 0, 1), o = Math.round(t * SR);
        let end = Math.min(L.length, len - o), relAt = Infinity, relK = 1;
        if (buf.decays && !I.drums && isFinite(d)) { const rel = p.inst === 'piano' ? (n.p > 88 ? 0.5 : 0.11) : p.inst === 'harp' || p.inst === 'celesta' || p.inst === 'bells' ? 0.6 : 0.09; relAt = Math.round(Math.max(0.03, d) * SR); relK = Math.exp(-3 / (rel * SR)); end = Math.min(end, relAt + Math.round((rel * 3 + 0.05) * SR)); }
        let gn = lvl; for (let i = 0; i < end; i++) { if (i >= relAt) gn *= relK; TL[o + i] += L[i] * gn; TR[o + i] += R[i] * gn; }
        if (++count % 120 === 0) { opts.progress && opts.progress(Math.min(0.9, count / 2000)); await new Promise(r => setTimeout(r, 0)); }
      }
      const pb = ctx.createBuffer(2, len, SR); pb.copyToChannel(TL, 0); pb.copyToChannel(TR, 1);
      const ps = ctx.createBufferSource(); ps.buffer = pb; ps.connect(g); ps.start(0);
    }
    opts.progress && opts.progress(0.95);
    return ctx.startRendering();
  }
  // warm the cache for a list of notes so live playback starts instantly
  async function prepare(id, notes) { await loadAll([id], 12000); let i = 0; for (const n of notes) { noteBuffer(id, n.p, n.v ?? 0.8, n.d ?? 1); if (++i % 20 === 0) await new Promise(r => setTimeout(r, 0)); } }

  return { SR, LIST: LIST.map(l => BY[l[0]]), BY, isDrum, DRUM_NAMES, loadSamples, setSampled, sampledOn: () => SMP.on, isSampled: sampled, noteBuffer, schedule, liveBus, render, prepare, ir, info: id => BY[id] || BY.piano, biquad, bq, filt, noiseGen };
})();
