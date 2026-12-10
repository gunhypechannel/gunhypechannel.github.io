// dsp2.js - polyphonic note transcription, approximate stem separation (harmonic/percussive + bass/centre masks),
// instrument likelihoods, meter, chord timeline, time-stretch / pitch-shift, onset slicing and live pitch detection.
// Runs in the analysis worker and on the page.
'use strict';
const DSP2 = (() => {
  const IN_WORKER = typeof window === 'undefined';
  const tick = IN_WORKER ? () => Promise.resolve() : () => new Promise(r => setTimeout(r, 0));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  const midiOf = f => 69 + 12 * Math.log2(f / 440);

  // ---------- FFT ----------
  const T = {};
  function tables(n) {
    if (T[n]) return T[n];
    const bits = Math.log2(n), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0, x = i; for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), win = new Float32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = -Math.sin(2 * Math.PI * i / n); }
    for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    return (T[n] = { rev, cos, sin, win });
  }
  function fft(re, im, inverse) {
    const n = re.length, { rev, cos, sin } = tables(n), sg = inverse ? -1 : 1;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, s = sg * sin[k], tr = re[b] * cos[k] - im[b] * s, ti = re[b] * s + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  }

  // ---------- per-frame multi-pitch estimate (shared by file transcription and live input) ----------
  const LO = 28, HI = 100; // E1 .. E7
  // mag: magnitude spectrum (n/2 bins); returns [{m, s, f0ok}] strongest first
  function framePitches(mag, sr, n, opts = {}) {
    const bin = sr / n, maxVoices = opts.maxVoices || 6;
    // spectral peaks with parabolic interpolation (on log magnitude)
    let mx = 0; for (let k = 2; k < mag.length - 1; k++) if (mag[k] > mx) mx = mag[k];
    if (mx < (opts.floor || 1e-4)) return [];
    const thr = mx * (opts.peakRel || 0.015), peaks = [];
    const kHi = Math.min(mag.length - 2, Math.floor(5500 / bin));
    // tonal peaks only: a peak must stand well above the local average level (noise peaks rarely do)
    const W = 16, cs = new Float64Array(kHi + W + 2); for (let k = 0; k < kHi + W + 1; k++) cs[k + 1] = cs[k] + (mag[k] || 0);
    const tonal = opts.tonal ?? 2;
    for (let k = Math.max(2, Math.floor(45 / bin)); k < kHi; k++) {
      const v = mag[k]; if (v < thr || v < mag[k - 1] || v <= mag[k + 1]) continue;
      const a0 = Math.max(0, k - W), a1 = Math.min(kHi + W, k + W + 1), local = (cs[a1] - cs[a0]) / (a1 - a0);
      if (v < local * tonal) continue;
      const a = Math.log(mag[k - 1] + 1e-12), b = Math.log(v + 1e-12), c = Math.log(mag[k + 1] + 1e-12), d = 0.5 * (a - c) / (a - 2 * b + c || 1e-9);
      peaks.push({ f: (k + clamp(d, -0.5, 0.5)) * bin, a: v, used: 0 });
    }
    if (!peaks.length) return [];
    peaks.sort((p, q) => p.f - q.f);
    const fs = peaks.map(p => p.f);
    const find = (f, cents) => { // strongest peak within +-cents of f
      const lo = f * Math.pow(2, -cents / 1200), hi = f * Math.pow(2, cents / 1200);
      let L = 0, R = fs.length; while (L < R) { const M = (L + R) >> 1; if (fs[M] < lo) L = M + 1; else R = M; }
      let best = -1; for (let i = L; i < fs.length && fs[i] <= hi; i++) if (best < 0 || peaks[i].a > peaks[best].a) best = i;
      return best;
    };
    const out = [];
    const H = 8;
    for (let voice = 0; voice < maxVoices; voice++) {
      let bestM = -1, bestS = 0, bestF0 = false, bestAmps = null, bestIdx = null;
      for (let m = LO; m <= HI; m++) {
        const f0 = hz(m), amps = new Array(H + 2).fill(0), idx = new Array(H + 2).fill(-1); let cnt = 0;
        for (let h = 1; h <= H; h++) {
          const f = f0 * h; if (f > 5500) break;
          const i = find(f, h === 1 ? 45 : 35 + h * 3);
          if (i >= 0) { amps[h] = Math.max(0, peaks[i].a - peaks[i].used); idx[h] = i; if (amps[h] > 0) cnt++; }
        }
        if (!cnt) continue;
        // spectral smoothness: a harmonic far louder than its neighbours probably belongs to another note
        let s = 0, miss = 0;
        for (let h = 1; h <= H; h++) {
          const w = 1 / Math.pow(h, 0.55);
          if (!amps[h]) { if (h <= 4) miss += w; continue; }
          const nb = h === 1 ? amps[2] * 2.5 : Math.max(amps[h - 1], amps[h + 1]) * 1.6;
          s += w * Math.sqrt(h === 1 ? amps[1] : Math.min(amps[h], nb || amps[h] * 0.5));
        }
        const f0ok = amps[1] > 0;
        // a missing fundamental is acceptable only low in the range (pianos, basses); missing low harmonics count against octave errors
        if (!f0ok && m > 52) s *= 0.35; else if (!f0ok) s *= 0.7;
        s *= Math.max(0.2, 1 - 0.18 * miss);
        if (s > bestS) { bestS = s; bestM = m; bestF0 = f0ok; bestAmps = amps; bestIdx = idx; }
      }
      if (bestM < 0) break;
      if (!out.length) out.ref = bestS;
      if (bestS < (out.ref || bestS) * (opts.voiceRel || 0.32)) break;
      out.push({ m: bestM, s: bestS, f0ok: bestF0 });
      // explain away this note's harmonics, but only the part its smooth envelope predicts (shared partials keep the rest).
      // The prediction interpolates between neighbouring harmonics, so a partial boosted by another note sounding an
      // octave or a twelfth higher (common piano voicings) keeps its excess for that note. The prediction is kept a
      // little below the neighbours' average (measured: 1.15x hid quiet doubled notes; 0.9x found 2-5% more of them).
      for (let h = 1; h <= H; h++) {
        const i = bestIdx[h]; if (i < 0) continue; const a = bestAmps[h];
        const nb = h === 1 ? a : opts.explain === 'max' ? Math.max(bestAmps[h - 1], bestAmps[h + 1] || 0) * 1.6 : ((bestAmps[h - 1] || 0) + (bestAmps[h + 1] || bestAmps[h - 1] || 0)) / 2 * 0.9;
        peaks[i].used += Math.min(a, nb || a) * 0.92;
      }
    }
    return out;
  }

  // ---------- polyphonic transcription of a whole file ----------
  // x: mono samples at sr (22050 recommended). Returns notes in seconds: {t, d, p, v, conf}
  const NOCUT = false, MERGE_GAP = 0.15;
  async function transcribe(x, sr, progress = () => {}, opts = {}) {
    const n = 4096, hop = Math.round(sr * 0.0145), { win } = tables(n);
    const frames = Math.max(1, Math.floor(x.length / hop) + 1), NM = HI - LO + 1;
    const act = new Float32Array(frames * NM), energy = new Float32Array(frames);
    const re = new Float32Array(n), im = new Float32Array(n), half = n / 2, mag = new Float32Array(half);
    // Percussion suppression: each bin is limited to its median over 9 frames (about 130 ms), which removes
    // drum hits and other short broadband bursts but keeps sustained harmonics. Timing is restored later.
    const RING = opts.ring || 9, ring = Array.from({ length: RING }, () => new Float32Array(half)), med = new Float32Array(RING);
    const kTop = Math.min(half, Math.ceil(5600 / (sr / n)) + 2);
    const analyse = (f) => {
      for (let k = 0; k < kTop; k++) {
        for (let j = 0; j < RING; j++) med[j] = ring[j][k];
        for (let i = 1; i < RING; i++) { const v = med[i]; let j = i - 1; while (j >= 0 && med[j] > v) { med[j + 1] = med[j]; j--; } med[j + 1] = v; }
        const cur = ring[(f + RING) % RING][k]; mag[k] = Math.min(cur, med[RING >> 1] * 1.15);
      }
      for (let k = kTop; k < half; k++) mag[k] = 0;
      const ps = framePitches(mag, sr, n, opts);
      for (const p of ps) act[f * NM + (p.m - LO)] = p.s * (p.f0ok ? 1 : 0.85);
    };
    const H2 = RING >> 1;
    for (let f = 0; f < frames + H2; f++) {
      const slot = ring[f % RING];
      if (f < frames) {
        const o = f * hop - n / 2; let e = 0;
        for (let i = 0; i < n; i++) { const v = x[o + i] || 0; re[i] = v * win[i]; im[i] = 0; e += v * v; }
        energy[f] = Math.sqrt(e / n);
        fft(re, im);
        for (let k = 0; k < kTop; k++) slot[k] = Math.hypot(re[k], im[k]);
      } else slot.fill(0);
      if (f >= H2) analyse(f - H2);
      if (f % 400 === 0) { progress(f / frames * 0.85); await tick(); }
    }
    // frame index -> time at the window centre
    const tOf = f => f * hop / sr;
    // global scale
    const vals = []; for (let i = 0; i < act.length; i += 7) if (act[i] > 0) vals.push(act[i]);
    vals.sort((a, b) => a - b); const ref = vals.length ? vals[Math.floor(vals.length * 0.97)] : 1;
    const onT = ref * (opts.sens ?? 0.16), offT = onT * 0.45;
    const eRef = (() => { const s = Array.from(energy).sort((a, b) => a - b); return s[Math.floor(s.length * 0.95)] || 1; })();
    const notes = [];
    for (let m = 0; m < NM; m++) {
      let on = -1, peak = 0, sum = 0, minRecent = Infinity, low = 0;
      const close = (end) => {
        const d = tOf(end) - tOf(on);
        if (d >= 0.055) { const strength = sum / Math.max(1, end - on); notes.push({ t: +tOf(on).toFixed(4), d: +d.toFixed(4), p: m + LO, v: clamp(0.3 + 0.7 * Math.sqrt(peak / ref), 0.25, 1), conf: +clamp((strength / onT - 0.6) * 0.45 + Math.min(1, d / 0.25) * 0.35, 0.05, 0.99).toFixed(2), _peak: peak }); }
        on = -1; peak = 0; sum = 0;
      };
      for (let f = 0; f < frames; f++) {
        // light smoothing over three frames
        const a = (act[(f) * NM + m] * 2 + (f > 0 ? act[(f - 1) * NM + m] : 0) + (f + 1 < frames ? act[(f + 1) * NM + m] : 0)) / 4;
        if (on < 0) { if (a > onT) { on = f; peak = a; sum = a; minRecent = a; low = 0; } continue; }
        // re-attack: strong rise after a dip inside a held note
        minRecent = Math.min(minRecent * 1.02, a);
        if (a > peak * 0.9 && minRecent < peak * 0.2 && f - on > 10) { close(f); on = f; peak = a; sum = a; minRecent = a; continue; }
        if (a < Math.max(offT, peak * 0.12)) { if (++low >= 3) close(f - 2); continue; }
        low = 0; sum += a; if (a > peak) peak = a;
      }
      if (on >= 0) close(frames - 1);
    }
    // remove ghost octaves/fifths: a weak note fully covered by a much stronger note 12/19/24 semitones below
    notes.sort((a, b) => a.t - b.t || a.p - b.p);
    const GH = [12, 19, 24, 28, 31, 36];
    // Pianists double notes in octaves and twelfths all the time, so a higher note is only treated as an overtone
    // ghost when the lower one is far louder (measured: the old 1.8x / 1.3x limits dropped about a third of piano notes).
    const gk = opts.ghost ?? 3;
    const keep = notes.filter(nt => !notes.some(o => o !== nt && GH.includes(nt.p - o.p) && o._peak > nt._peak * (nt.p - o.p === 12 ? 1.8 : 1.3) * gk && o.t <= nt.t + 0.05 && o.t + o.d >= nt.t + nt.d * 0.7));
    // merge same-pitch fragments separated by tiny gaps
    keep.sort((a, b) => a.p - b.p || a.t - b.t);
    const merged = [];
    for (const nt of keep) { const l = merged[merged.length - 1]; if (l && l.p === nt.p && nt.t - (l.t + l.d) < MERGE_GAP && nt.v <= l.v * 1.15) { l.d = +(nt.t + nt.d - l.t).toFixed(4); l.conf = Math.max(l.conf, nt.conf); } else merged.push(nt); }
    merged.forEach(o => delete o._peak);
    progress(0.9, 'Refining note timing'); await tick();
    if (!opts.raw) refineTiming(x, sr, merged, opts.late ?? 0.2);
    merged.sort((a, b) => a.t - b.t || a.p - b.p);
    progress(1);
    return { notes: merged, frameSec: hop / sr };
  }

  // Long analysis windows blur timing, so each note's start and end are re-found on a short-window envelope
  // of its own first harmonics.
  const SHARE = [7, 12, 19, 24, 28, 31];
  function refineTiming(x, sr, notes, LATE = 0.2) {
    const n = 1024, hop = 64, { win } = tables(n), kMax = Math.floor(5200 / (sr / n)), frames = Math.floor(x.length / hop) + 1, bin = sr / n;
    const M = new Float32Array(frames * kMax), re = new Float32Array(n), im = new Float32Array(n);
    for (let f = 0; f < frames; f++) { const o = f * hop - n / 2; for (let i = 0; i < n; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; } fft(re, im); for (let k = 0; k < kMax; k++) M[f * kMax + k] = Math.hypot(re[k], im[k]); }
    // broadband onset strength (positive log-spectral change over ~23 ms), used to confirm re-attacks
    const flux = new Float32Array(frames); for (let f = 8; f < frames; f++) { let s = 0; for (let k = 2; k < kMax; k += 2) { const d = Math.log1p(1000 * M[f * kMax + k]) - Math.log1p(1000 * M[(f - 8) * kMax + k]); if (d > 0) s += d; } flux[f] = s; }
    const fluxRef = (() => { const v = []; for (let f = 0; f < frames; f += 3) v.push(flux[f]); v.sort((a, b) => a - b); return v[Math.floor(v.length * 0.97)] || 1; })();
    const fluxNear = (t) => { const c = Math.round(t * sr / hop); let m = 0; for (let f = Math.max(0, c - 6); f <= Math.min(frames - 1, c + 12); f++) m = Math.max(m, flux[f]); return m; };
    const envOf = (p, a, b, H = 4) => { const f0 = hz(p), ks = []; for (let h = 1; h <= H; h++) { const k = Math.round(f0 * h / bin); if (k > 1 && k < kMax - 1) ks.push(k); } const out = []; for (let f = a; f <= b; f++) { let s = 0; for (const k of ks) s += Math.max(M[f * kMax + k - 1] || 0, M[f * kMax + k] || 0, M[f * kMax + k + 1] || 0); out.push(Math.log(1e-6 + s)); } return out; };
    for (const nt of notes) {
      const fa = Math.max(1, Math.floor((nt.t - 0.15) * sr / hop)), fb = Math.min(frames - 2, Math.ceil((nt.t + 0.11) * sr / hop)), fx = Math.min(frames - 2, Math.ceil((nt.t + LATE) * sr / hop));
      if (fb <= fa + 2) continue;
      const e = envOf(nt.p, fa - 1, Math.max(fb, fx)), nb = fb - fa + 2; let best = -1, bi = -1, rise = 0;
      for (let i = 2; i < nb; i++) { const d = e[i] - e[i - 2]; if (d > best) { best = d; bi = i; } if (i >= 12) rise = Math.max(rise, e[i] - e[i - 12]); }
      nt._rise = rise;
      if (bi < 0 || best < 0.5) continue;
      // In fast passages the attack of the previous note (a burst across the spectrum) also lifts this note's
      // harmonic bins, so the steepest rise can be one step early. The note's own attack is the one that reaches
      // its loudest level: when a clearly louder attack follows, the note starts there, unless another note
      // sharing these harmonics (an octave, twelfth or fifth away) starts at that moment and explains it.
      if (LATE) {
        const top = (i, w) => { let m = -99; for (let k = i; k < Math.min(e.length, i + w); k++) m = Math.max(m, e[k]); return m; };
        const pk1 = top(bi, 16), tOf = j => (fa - 1 + j - 1) * hop / sr;
        const shared = j => notes.some(o => o !== nt && SHARE.includes(Math.abs(o.p - nt.p)) && Math.abs(o.t - tOf(j)) < 0.08);
        for (let j = bi + 20; j < e.length; j++) {
          if (e[j] - e[j - 4] < 1 || top(j, 16) < pk1 + 0.6 || shared(j)) continue;
          let bj = j, dj = -1; for (let i = j - 4; i <= Math.min(e.length - 1, j + 4); i++) { const d = e[i] - e[i - 2]; if (d > dj) { dj = d; bj = i; } }
          bi = bj; break;
        }
      }
      const newT = (fa - 1 + bi - 1) * hop / sr, end = nt.t + nt.d;
      // end: where the envelope has fallen well below its peak, searched around the coarse end
      const ea = Math.max(0, Math.floor((newT + 0.04) * sr / hop)), eb = Math.min(frames - 2, Math.ceil((end + 0.03) * sr / hop));
      let newEnd = end - 0.07;
      if (eb > ea + 2) { const ee = envOf(nt.p, ea, eb); const pk = Math.max(...ee.slice(0, Math.min(ee.length, 12))); for (let i = ee.length - 1; i >= 0; i--) if (ee[i] > pk - 2.3) { newEnd = (ea + i) * hop / sr; break; } }
      nt.t = +Math.max(0, newT).toFixed(4); nt.d = +Math.max(0.05, Math.min(newEnd, end) - nt.t).toFixed(4);
    }
    // repeated notes: a held note that is struck again shows a fresh sharp rise on its own harmonics
    const extra = [];
    for (const nt of notes) {
      if (nt.d < 0.3 || NOCUT) continue;
      const fa = Math.floor((nt.t + 0.1) * sr / hop), fb = Math.min(frames - 2, Math.ceil((nt.t + nt.d) * sr / hop)); if (fb <= fa + 4) continue;
      const e = envOf(nt.p, fa - 2, fb, nt.p >= 52 ? 1 : 2), top = Math.max(...e); let last = -99, cuts = [];
      for (let i = 12; i < e.length; i++) if (e[i] - e[i - 12] > 0.7 && e[i] > top - 1.6 && i - last > 30 && i + 16 < e.length && e[i + 16] > e[i - 12] + 0.55) { let j = i; while (j > i - 12 && e[j - 1] < e[j]) j--; cuts.push((fa - 2 + j + 4) * hop / sr); last = i; }
      cuts = cuts.filter(c => c < nt.t + nt.d - 0.1 && fluxNear(c) > fluxRef * 0.35); if (!cuts.length) continue;
      const end = nt.t + nt.d, starts = [nt.t, ...cuts];
      nt.d = +(cuts[0] - nt.t).toFixed(4);
      for (let j = 1; j < starts.length; j++) extra.push({ ...nt, t: +starts[j].toFixed(4), d: +((j + 1 < starts.length ? starts[j + 1] : end) - starts[j]).toFixed(4) });
    }
    notes.push(...extra);
    // a fragment with no attack of its own that starts just after the same pitch stopped is that note continuing
    notes.sort((a, b) => a.p - b.p || a.t - b.t);
    for (let i = notes.length - 1; i > 0; i--) {
      const a = notes[i - 1], b = notes[i];
      const gap = b.t - (a.t + a.d), weakAttack = b._rise != null && (b._rise < 0.6 || (b._rise < 1.3 && fluxNear(b.t) < fluxRef * 0.3));
      if (a.p === b.p && weakAttack && gap < 0.35 && b.t > a.t) { a.d = +(b.t + b.d - a.t).toFixed(4); a.conf = Math.max(a.conf, b.conf); notes.splice(i, 1); }
    }
    // a very short low "note" sitting on a broadband hit is a drum (kick, tom, snare body), not a pitch
    for (let i = notes.length - 1; i >= 0; i--) { const n = notes[i]; if (n.p < 52 && n.d < 0.16 && fluxNear(n.t) > fluxRef * 0.45) notes.splice(i, 1); }
    notes.forEach(n => delete n._rise);
  }

  // ---------- melody / bass / harmony parts from polyphonic notes ----------
  // Split by register and continuity: highest sustained line -> melody, lowest -> bass, the rest -> harmony.
  function splitParts(notes) {
    const mel = [], bass = [], harm = [];
    const sorted = notes.slice().sort((a, b) => a.t - b.t);
    // a quiet note an octave/twelfth/two octaves above a louder one is kept (pianists double notes) but is not
    // allowed to be the melody: as the top voice it would replace the real tune with its overtone
    const echo = (n, overl) => overl.some(o => [12, 19, 24].includes(n.p - o.p) && o.v > n.v * 1.25 && o.t <= n.t + 0.05);
    for (const n of sorted) {
      const overl = sorted.filter(o => o !== n && o.t < n.t + n.d * 0.6 && o.t + o.d > n.t + n.d * 0.4);
      const live = overl.filter(o => !echo(o, sorted.filter(q => q !== o && q.t < o.t + o.d * 0.6 && q.t + q.d > o.t + o.d * 0.4)));
      const above = live.filter(o => o.p > n.p).length, below = overl.filter(o => o.p < n.p).length;
      if (!above && n.p >= 55 && !echo(n, overl)) mel.push(n); else if (!below && n.p < 55) bass.push(n); else harm.push(n);
    }
    return { melody: mel, bass, harmony: harm };
  }

  // ---------- instrument likelihoods ----------
  // Uses note behaviour (decay, vibrato, polyphony, register) plus band/percussive energy from the analysis profile.
  // Nothing here can be certain from a mixed recording; every value is a likelihood 0..1 with the evidence named.
  function instruments({ x, sr, notes, drumsPerBar = 0, bassNotes = 0, lowRatio = 0, stereoCentre = null }) {
    const n = 2048, { win } = tables(n), re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2), bin = sr / n;
    const specAt = t => { const o = Math.max(0, Math.round(t * sr - n / 2)); for (let i = 0; i < n; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; } fft(re, im); for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]); return mag; };
    const peakNear = (f) => { const k = Math.round(f / bin); let b = k, v = 0; for (let j = k - 2; j <= k + 2; j++) if (mag[j] > v) { v = mag[j]; b = j; } const a = Math.log(mag[b - 1] + 1e-12), c = Math.log(mag[b] + 1e-12), d = Math.log(mag[b + 1] + 1e-12); const dd = 0.5 * (a - d) / (a - 2 * c + d || 1e-9); return { f: (b + clamp(dd, -0.5, 0.5)) * bin, a: v }; };
    const long = notes.filter(nt => nt.d > 0.32 && nt.conf > 0.3).sort((a, b) => b.d * b.v - a.d * a.v).slice(0, 60);
    const stats = { decay: [], vib: [], pluck: [] };
    for (const nt of long) {
      const f0 = hz(nt.p), steps = 6, amps = [], fr = [];
      for (let s = 0; s < steps; s++) { const t = nt.t + 0.04 + nt.d * 0.6 * s / (steps - 1); specAt(t); const pk = peakNear(f0 < 120 ? f0 * 2 : f0); amps.push(pk.a); fr.push(pk.f); }
      const first = Math.max(amps[0], amps[1]), last = amps[steps - 1];
      stats.decay.push(first > 0 ? last / first : 1);
      const cents = fr.map(f => 1200 * Math.log2(f / (f0 < 120 ? f0 * 2 : f0))), mc = cents.reduce((a, b) => a + b, 0) / cents.length;
      stats.vib.push(Math.sqrt(cents.reduce((s, c) => s + (c - mc) ** 2, 0) / cents.length));
    }
    const med = a => { if (!a.length) return null; const s = a.slice().sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
    const decay = med(stats.decay), vib = med(stats.vib);
    // polyphony and range
    let polySum = 0, polyN = 0; for (let i = 0; i < notes.length; i += Math.max(1, Math.floor(notes.length / 300))) { const nt = notes[i]; polySum += notes.filter(o => o.t <= nt.t + 0.02 && o.t + o.d > nt.t).length; polyN++; }
    const poly = polyN ? polySum / polyN : 0;
    const ps = notes.map(nt => nt.p), lo = ps.length ? Math.min(...ps) : 60, hi = ps.length ? Math.max(...ps) : 60, span = hi - lo;
    const tonal = decay == null ? 0.25 : clamp(long.length / 6, 0.3, 1); // little sustained pitched material -> weak tonal evidence
    // shares rather than one median, so a plucked part and a bowed part in the same mix are both seen
    const dn = stats.decay.length, plucked = dn ? clamp(stats.decay.filter(d => d < 0.45).length / dn * 1.8, 0, 1) : 0.3, sustained = (dn ? clamp(stats.decay.filter(d => d > 0.6).length / dn * 1.5, 0, 1) : 0.3) * tonal;
    const vibS = med(stats.vib.filter((v, i) => stats.decay[i] > 0.6));
    // strummed chords: notes of one chord start a few milliseconds apart (pianos strike together)
    const groups = []; notes.slice().sort((a, b) => a.t - b.t).forEach(nt => { const g = groups[groups.length - 1]; if (g && nt.t - g[0].t < 0.06) g.push(nt); else groups.push([nt]); });
    const spreads = groups.filter(g => g.length >= 3).map(g => g[g.length - 1].t - g[0].t).sort((a, b) => a - b);
    const strum = spreads.length >= 3 ? clamp((spreads[Math.floor(spreads.length / 2)] - 0.008) / 0.025, 0, 1) : 0;
    const vibrato = (vibS ?? vib) != null ? clamp(((vibS ?? vib) - 6) / 14, 0, 1) : 0;
    const res = [];
    const add = (id, name, like, why) => res.push({ id, name, like: +clamp(like, 0, 0.97).toFixed(2), why });
    add('drums', 'Drums / percussion', clamp((drumsPerBar - 1) / 7, 0, 1), `${drumsPerBar.toFixed(1)} detected drum hits per bar`);
    add('bass', 'Bass', clamp(bassNotes > 8 ? 0.35 + lowRatio * 2.2 : lowRatio * 1.2, 0, 1), `${bassNotes} low-register notes, ${Math.round(lowRatio * 100)}% of energy below 160 Hz`);
    add('piano', 'Piano', tonal * plucked * clamp((poly - 1.2) / 2, 0, 1) * clamp(span / 30, 0.3, 1) * (1 - vibrato * 0.8) * (1 - strum * 0.5) * (lo < 40 || hi > 88 || span > 36 ? 1 : 0.85), `notes decay after the attack (${decay == null ? '?' : Math.round(decay * 100) + '% left'}), ${poly.toFixed(1)} notes at a time, ${span} semitone range`);
    add('guitar', 'Guitar', tonal * plucked * clamp((poly - 1) / 2.5, 0, 1) * (lo >= 38 && hi <= 88 ? 0.85 : 0.35) * (1 - vibrato * 0.6) * (0.55 + 0.45 * strum), `plucked decay in guitar range${strum > 0.3 ? ', chords strummed' : ''}`);
    add('strings', 'Strings (violin / cello)', sustained * clamp(vibrato * 1.4 + 0.1, 0, 1), `sustained notes with ${vib == null ? '?' : Math.round(vib)} cents of pitch movement (vibrato)`);
    add('vocals', 'Vocals', (stereoCentre == null ? 0.5 : stereoCentre) * sustained * clamp(vibrato * 1.2, 0, 1) * (hi >= 60 ? 1 : 0.5), stereoCentre == null ? 'mono file: centre-panned check not possible' : `${Math.round(stereoCentre * 100)}% of mid-band energy is centre-panned`);
    add('synth', 'Synth / pad', sustained * (1 - vibrato) * 0.75, `sustained notes with very steady pitch`);
    add('winds', 'Winds / brass', sustained * clamp(vibrato, 0, 0.6) * 0.5, 'sustained tone with gentle vibrato (hard to tell from strings)');
    res.sort((a, b) => b.like - a.like);
    return { list: res, features: { decay, vibratoCents: vib, polyphony: +poly.toFixed(2), range: [lo, hi] } };
  }

  // ---------- meter: 3/4 vs 4/4 from beat accents ----------
  function meter(onset, fr, bpm, phase, duration) {
    const beat = 60 / bpm, acc = [];
    for (let t = phase; t < duration; t += beat) { const a = Math.floor((t - 0.03) * fr), b = Math.ceil((t + 0.05) * fr); let m = 0; for (let i = Math.max(0, a); i <= Math.min(onset.length - 1, b); i++) m = Math.max(m, onset[i]); acc.push(m); }
    if (acc.length < 16) return { beats: 4, conf: 0 };
    const mean = acc.reduce((s, v) => s + v, 0) / acc.length, v = acc.map(a => a - mean);
    const ac = lag => { let s = 0, c = 0; for (let i = 0; i + lag < v.length; i++) { s += v[i] * v[i + lag]; c++; } return c ? s / c : 0; };
    const s3 = ac(3) + 0.5 * ac(6), s4 = ac(4) + 0.5 * ac(8) + 0.25 * ac(2);
    const beats = s3 > s4 * 1.25 && s3 > 0 ? 3 : 4, conf = clamp(Math.abs(s3 - s4) / (Math.abs(s3) + Math.abs(s4) + 1e-9), 0, 1);
    return { beats, conf: +conf.toFixed(2) };
  }

  // ---------- chord timeline from notes (beats) ----------
  // notes in beats {b,l,p,v}; returns [{b, l, root, quality, conf}] per `step` beats, merged
  // Chords every `step` beats from notes: the melody counts less than the accompaniment, the lowest notes
  // count as bass, and Viterbi smoothing keeps chords from flickering. Neighbouring equal chords are merged.
  function chordTimeline(notes, totalBeats, step, key, meter = 4) {
    const segs = [];
    for (let b = 0; b < totalBeats; b += step) {
      const w = new Array(12).fill(0), bass = new Array(12).fill(0); let low = Infinity;
      for (const n of notes) { const ov = Math.min(n.b + n.l, b + step) - Math.max(n.b, b); if (ov > 0 && n.p < low) low = n.p; }
      for (const n of notes) {
        const ov = Math.min(n.b + n.l, b + step) - Math.max(n.b, b); if (ov <= 0) continue;
        const pc = ((n.p % 12) + 12) % 12, wt = ov * (n.v ?? 0.7) * (n.mel ? 0.35 : 1) * ((n.c ?? 1) > 0.3 ? 1 : 0.5);
        w[pc] += wt; if (n.p < 55 || n.p <= low + 4) bass[pc] += wt * (n.p <= low + 1 ? 1.5 : 1);
      }
      segs.push({ w, bass, barStart: (b % meter) < 1e-6 });
    }
    const seq = Theory.chordSeq(segs, key), out = [];
    seq.forEach((c, i) => {
      const b = i * step, l = Math.min(step, totalBeats - b), prev = out[out.length - 1];
      if (!c || c.conf < 0.02 && !segs[i].w.some(v => v > 0)) { if (prev && prev.nc) prev.l += l; else out.push({ b, l, nc: true }); return; }
      if (prev && !prev.nc && prev.root === c.root && prev.quality === c.quality) { prev.l += l; prev.conf = Math.max(prev.conf, +c.conf.toFixed(2)); }
      else out.push({ b, l, root: c.root, quality: c.quality, conf: +c.conf.toFixed(2) });
    });
    return out;
  }

  // ---------- approximate stem separation ----------
  // Harmonic/percussive split by median filtering (time vs frequency), then bass by a smooth crossover and a
  // centre-panned "vocal" mask in the voice band. The four stems add back up to the original.
  function median(a, n) { // small insertion sort median
    for (let i = 1; i < n; i++) { const v = a[i]; let j = i - 1; while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; } a[j + 1] = v; }
    return a[n >> 1];
  }
  async function separate(L, R, sr, progress = () => {}) {
    const n = sr > 30000 ? 2048 : 1024, hop = n / 4, half = n / 2 + 1, { win } = tables(n), MT = 9, MF = 9, HM = MT >> 1, HF = MF >> 1;
    const len = L.length, frames = Math.max(1, Math.ceil((len + n) / hop));
    const stereo = R && R !== L;
    const outs = { drums: [new Float32Array(len), new Float32Array(len)], bass: [new Float32Array(len), new Float32Array(len)], vocals: [new Float32Array(len), new Float32Array(len)], other: [new Float32Array(len), new Float32Array(len)] };
    const BLK = 256, bin = sr / n;
    const wb = new Float32Array(half), wv = new Float32Array(half);
    for (let k = 0; k < half; k++) { const f = k * bin; wb[k] = 1 / (1 + Math.pow(f / 170, 6)); wv[k] = (1 / (1 + Math.pow(140 / Math.max(f, 1), 6))) * (1 / (1 + Math.pow(f / 7500, 4))); }
    const frameAt = (sig, f, re, im) => { const o = f * hop - n; for (let i = 0; i < n; i++) { const j = o + i; re[i] = (j >= 0 && j < len ? sig[j] : 0) * win[i]; im[i] = 0; } fft(re, im); };
    const tmpR = new Float32Array(n), tmpI = new Float32Array(n), tmp2R = new Float32Array(n), tmp2I = new Float32Array(n), med = new Float32Array(Math.max(MT, MF));
    const spec = { drums: [], bass: [], vocals: [], other: [] }; for (const s in spec) spec[s] = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)]; // Lre Lim Rre Rim
    let centreE = 0, totalE = 0;
    for (let f0 = 0; f0 < frames; f0 += BLK) {
      const f1 = Math.min(frames, f0 + BLK), a = f0 - HM, b = f1 + HM, cnt = b - a;
      // spectra for the block plus margins
      const mag = new Float32Array(cnt * half), cL = [], cR = [];
      for (let f = a; f < b; f++) {
        const fi = f - a; frameAt(L, f, tmpR, tmpI);
        let lr = null, li = null; if (f >= f0 && f < f1) { lr = tmpR.slice(0, half); li = tmpI.slice(0, half); }
        if (stereo) { frameAt(R, f, tmp2R, tmp2I); for (let k = 0; k < half; k++) mag[fi * half + k] = Math.hypot(tmpR[k] + tmp2R[k], tmpI[k] + tmp2I[k]) * 0.5; if (lr) { cL.push([lr, li]); cR.push([tmp2R.slice(0, half), tmp2I.slice(0, half)]); } }
        else { for (let k = 0; k < half; k++) mag[fi * half + k] = Math.hypot(tmpR[k], tmpI[k]); if (lr) { cL.push([lr, li]); cR.push([lr, li]); } }
      }
      for (let f = f0; f < f1; f++) {
        const fi = f - a, [lr, li] = cL[f - f0], [rr, ri] = cR[f - f0];
        for (let k = 0; k < half; k++) {
          for (let j = 0; j < MT; j++) med[j] = mag[(fi - HM + j) * half + k]; const H = median(med, MT);
          for (let j = 0; j < MF; j++) { const kk = k - HF + j; med[j] = kk >= 0 && kk < half ? mag[fi * half + kk] : 0; } const P = median(med, MF);
          const h2 = H * H, p2 = P * P, mh = h2 / (h2 + p2 + 1e-18), mp = 1 - mh;
          let c = 0; if (stereo) { const dr = lr[k] - rr[k], di = li[k] - ri[k], d = Math.hypot(dr, di), s = Math.hypot(lr[k], li[k]) + Math.hypot(rr[k], ri[k]); c = s > 0 ? clamp(1 - d / s, 0, 1) : 0; c = c * c * c * c; }
          const mb = mh * wb[k], mv = stereo ? mh * (1 - wb[k]) * wv[k] * c : 0, mo = Math.max(0, mh * (1 - wb[k]) - mv);
          const e = mag[fi * half + k] ** 2; if (k * bin > 250 && k * bin < 4000) { totalE += e * mh; centreE += e * mh * (stereo ? c : 0); }
          const M = { drums: mp, bass: mb, vocals: mv, other: mo };
          for (const s in M) { const g = M[s], sp = spec[s]; sp[0][k] = lr[k] * g; sp[1][k] = li[k] * g; sp[2][k] = rr[k] * g; sp[3][k] = ri[k] * g; }
        }
        // inverse FFT each stem and overlap-add (Hann^2 at 75% overlap sums to 1.5)
        const o = f * hop - n;
        for (const s in spec) {
          const sp = spec[s];
          for (let ch = 0; ch < 2; ch++) {
            const re = sp[ch * 2], im = sp[ch * 2 + 1];
            for (let k = 1; k < half - 1; k++) { re[n - k] = re[k]; im[n - k] = -im[k]; }
            fft(re, im, true);
            const out = outs[s][ch];
            for (let i = 0; i < n; i++) { const j = o + i; if (j >= 0 && j < len) out[j] += re[i] * win[i] / 1.5; }
          }
        }
      }
      progress(f1 / frames); await tick();
    }
    return { stems: outs, sr, stereo, centreRatio: totalE ? centreE / totalE : 0 };
  }

  // ---------- onsets (for slicing) ----------
  function onsets(x, sr, sens = 1) {
    const n = 1024, hop = 256, { win } = tables(n), re = new Float32Array(n), im = new Float32Array(n);
    const frames = Math.max(1, Math.floor((x.length - n) / hop) + 1), flux = new Float32Array(frames); let prev = new Float32Array(n / 2);
    for (let f = 0; f < frames; f++) { for (let i = 0; i < n; i++) { re[i] = (x[f * hop + i] || 0) * win[i]; im[i] = 0; } fft(re, im); let s = 0; const cur = new Float32Array(n / 2); for (let k = 1; k < n / 2; k++) { cur[k] = Math.log1p(100 * Math.hypot(re[k], im[k])); const d = cur[k] - prev[k]; if (d > 0) s += d; } flux[f] = s; prev = cur; }
    const out = [], w = 8; let last = -1e9;
    for (let f = 1; f < frames - 1; f++) {
      let m = 0, c = 0; for (let j = Math.max(0, f - w); j <= Math.min(frames - 1, f + w); j++) { m += flux[j]; c++; } m /= c;
      if (flux[f] > flux[f - 1] && flux[f] >= flux[f + 1] && flux[f] > m * (1.4 / sens) + 0.5 && f - last > 6) { out.push((f * hop + n / 2) / sr); last = f; }
    }
    return out;
  }

  // ---------- WSOLA time-stretch (pitch kept) and pitch-shift ----------
  // WSOLA time-stretch. Frame positions are found once (coarse-to-fine search on a guide signal) and then
  // applied to every channel, so stereo costs little more than mono and the channels stay phase-locked.
  function stretchPlan(g, factor, sr, inOf, outLen0) {
    const N = Math.round(sr * 0.04) & ~1, Hs = N / 2, tol = Math.round(sr * 0.008), outLen = outLen0 || Math.round(g.length * factor), maxP = Math.max(0, g.length - N - 1), pos = [];
    let prevPos = 0;
    const corr = (a, b, step) => { let c = 0; for (let i = 0; i < N; i += step) c += g[a + i] * g[b + i]; return c; };
    for (let k = 0, outPos = 0; outPos < outLen; k++, outPos += Hs) {
      const ideal = Math.round(inOf ? inOf(outPos) : outPos / factor); let best = clamp(ideal, 0, maxP);
      if (k > 0) {
        const nat = prevPos + Hs; if (nat + N < g.length) {
          let bc = -Infinity, c0 = best; for (let d = -tol; d <= tol; d += 8) { const p = ideal + d; if (p < 0 || p > maxP) continue; const c = corr(nat, p, 8); if (c > bc) { bc = c; c0 = p; } }
          bc = -Infinity; for (let p = Math.max(0, c0 - 7); p <= Math.min(maxP, c0 + 7); p++) { const c = corr(nat, p, 2); if (c > bc) { bc = c; best = p; } }
        }
      }
      best = clamp(best, 0, maxP); prevPos = best; pos.push(best);
    }
    return { N, Hs, outLen, pos };
  }
  function stretchApply(x, plan) {
    const { N, Hs, outLen, pos } = plan, out = new Float32Array(outLen + N), wsum = new Float32Array(outLen + N);
    const w = new Float32Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    pos.forEach((p, k) => { const o = k * Hs; for (let i = 0; i < N; i++) { out[o + i] += (x[p + i] || 0) * w[i]; wsum[o + i] += w[i]; } });
    const res = new Float32Array(outLen); for (let i = 0; i < outLen; i++) res[i] = wsum[i] > 1e-3 ? out[i] / wsum[i] : 0;
    return res;
  }
  function stretch(x, factor, sr) { if (Math.abs(factor - 1) < 1e-3) return x.slice(); return stretchApply(x, stretchPlan(x, factor, sr)); }
  function stretchChannels(chs, factor, sr) {
    if (Math.abs(factor - 1) < 1e-3) return chs.map(c => c.slice());
    let g = chs[0]; if (chs.length > 1) { g = new Float32Array(chs[0].length); for (let i = 0; i < g.length; i++) g[i] = (chs[0][i] + chs[1][i]) * 0.5; }
    const plan = stretchPlan(g, factor, sr); return chs.map(c => stretchApply(c, plan));
  }
  // time-warp (pitch kept): anchors [[outSample, inSample], ...] increasing; between anchors time runs at the speed
  // that lands each input anchor on its output anchor. One continuous pass, so there are no joins to hear.
  function warpChannels(chs, anchors, sr) {
    const A = anchors.slice().sort((a, b) => a[0] - b[0]), outLen = Math.round(A[A.length - 1][0]);
    const inOf = o => { if (o <= A[0][0]) return A[0][1] + (o - A[0][0]); let lo = 0, hi = A.length - 1; if (o >= A[hi][0]) return A[hi][1] + (o - A[hi][0]); while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m][0] <= o) lo = m; else hi = m; } const f = (o - A[lo][0]) / Math.max(1, A[hi][0] - A[lo][0]); return A[lo][1] + f * (A[hi][1] - A[lo][1]); };
    let g = chs[0]; if (chs.length > 1) { g = new Float32Array(chs[0].length); for (let i = 0; i < g.length; i++) g[i] = (chs[0][i] + chs[1][i]) * 0.5; }
    const plan = stretchPlan(g, 1, sr, inOf, outLen); return chs.map(c => stretchApply(c, plan));
  }
  function resampleLinear(x, outLen) { const out = new Float32Array(outLen), r = (x.length - 1) / Math.max(1, outLen - 1); for (let i = 0; i < outLen; i++) { const p = i * r, k = p | 0, f = p - k; out[i] = x[k] * (1 - f) + (x[k + 1] ?? x[k]) * f; } return out; }
  function pitchShift(x, semis, sr) { if (!semis) return x.slice(); const r = Math.pow(2, semis / 12); return resampleLinear(stretch(x, r, sr), x.length); }

  // ---------- live pitch (monophonic YIN) for microphone input ----------
  function yin(buf, sr, thr = 0.12) {
    const half = buf.length >> 1, d = new Float32Array(half); let rms = 0; for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i]; rms = Math.sqrt(rms / buf.length); if (rms < 0.008) return { f: 0, conf: 0, rms };
    for (let tau = 1; tau < half; tau++) { let s = 0; for (let i = 0; i < half; i++) { const v = buf[i] - buf[i + tau]; s += v * v; } d[tau] = s; }
    let run = 0; d[0] = 1; for (let tau = 1; tau < half; tau++) { run += d[tau]; d[tau] = d[tau] * tau / (run || 1); }
    let tau = -1; for (let t = 2; t < half; t++) if (d[t] < thr) { while (t + 1 < half && d[t + 1] < d[t]) t++; tau = t; break; }
    if (tau < 0) return { f: 0, conf: 0, rms };
    const a = d[tau - 1], b = d[tau], c = d[tau + 1] ?? b, sh = (a - c) / (2 * (a - 2 * b + c) || 1);
    return { f: sr / (tau + sh), conf: clamp(1 - b, 0, 1), rms };
  }

  // Two transcribers checking each other: the trained model's notes (ml) and this file's notes (dsp). A note both found
  // keeps the dsp start time (measured from the attack itself) and gets more confidence; a note only the model found
  // stays; a note only dsp found stays when dsp was fairly sure (minConf). On generated test songs this found 87% of
  // notes against 80% (dsp) and 82% (model) alone.
  function fuse(ml, dsp, minConf = 0.7) {
    const used = new Set(), out = [], byP = new Map();
    dsp.forEach(q => { if (!byP.has(q.p)) byP.set(q.p, []); byP.get(q.p).push(q); });
    for (const n of ml) {
      const m = (byP.get(n.p) || []).find(q => !used.has(q) && Math.abs(q.t - n.t) < 0.08);
      if (m) { used.add(m); out.push({ ...n, t: m.t, d: +Math.max(0.03, n.d + n.t - m.t).toFixed(4), conf: +Math.min(0.99, Math.max(n.conf, m.conf) + 0.2).toFixed(2), by: 'both' }); }
      else out.push({ ...n, conf: +(n.conf * 0.85).toFixed(2), by: 'model' });
    }
    dsp.forEach(q => { if (!used.has(q) && q.conf >= minConf) out.push({ ...q, conf: +(q.conf * 0.8).toFixed(2), by: 'dsp' }); });
    return out.sort((a, b) => a.t - b.t || a.p - b.p);
  }
  // Remove what is almost certainly not a played note: an overtone (octave, twelfth, two octaves above) or an octave-
  // below ghost of a clearly louder note sounding at the same time, and weak notes only one of the two transcribers
  // heard. Tuned on the generated test songs so that real notes found stay within 3 points (precision 17-69% ->
  // 20-78%); the "More notes" detail keeps everything.
  function clean(notes) {
    const ns = notes.slice().sort((a, b) => a.t - b.t || a.p - b.p), keep = [];
    for (const n of ns) {
      if (n.by === 'both' && n.conf >= 0.9) { keep.push(n); continue; }
      if (n.by !== 'both' && n.conf < 0.45) continue;
      let ghost = false;
      for (const x of ns) {
        if (x === n || x.t > n.t + 0.06) { if (x.t > n.t + 0.06) break; continue; }
        if (n.t > x.t + x.d * 0.8 || n.t < x.t - 0.06) continue;
        const dp = n.p - x.p;
        if ((dp === 12 || dp === 19 || dp === 24 || dp === 28 || dp === -12 || dp === -24) && x.v > n.v * 1.5) { ghost = true; break; }
      }
      if (!ghost) keep.push(n);
    }
    return keep;
  }
  // sound-recognition likelihoods (YAMNet, trained on real recordings) blended with the note-behaviour ones above;
  // vocals rely mostly on the model since note behaviour alone can hardly tell a voice from a lead synth; drums and
  // bass rely mostly on the direct measurements (hits, low-frequency energy), which the model often misses on
  // electronic sounds. The model can raise a likelihood freely but lower a measured one only so far.
  const MODEL_W = { vocals: 0.75, drums: 0.25, bass: 0.2 }, MODEL_FLOOR = { vocals: 0.4, drums: 0.85, bass: 0.85 };
  function blendInstruments(own, yam) {
    if (!yam || !yam.length) return own;
    const Y = Object.fromEntries(yam.map(q => [q.id, q]));
    const list = own.list.map(i => {
      const y = Y[i.id]; if (!y) return i;
      const w = MODEL_W[i.id] ?? 0.5, like = clamp(Math.max(i.like * (1 - w) + y.like * w, i.like * (MODEL_FLOOR[i.id] ?? 0.7)), 0, 0.97);
      return { ...i, like: +like.toFixed(2), why: `${i.why}; ${y.why}`, model: y.like };
    }).sort((a, b) => b.like - a.like);
    return { ...own, list, model: 'yamnet' };
  }

  // ---------- self-check: do the found notes explain what is heard? ----------
  // Per bar, the recording's pitch-class energy (spectral peaks folded into 12 classes) is compared with the pitch
  // classes the notes would sound, overtones included. 1 = the notes account for the tonal sound in that bar; a low
  // score means notes are probably missing or wrong there. "unexplained" lists pitch classes heard but not written.
  function selfCheck(x, sr, notes, barSec, t0, duration) {
    const n = 4096, hop = 2048, { win } = tables(n), re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2), bin = sr / n;
    if (t0 > barSec) t0 -= Math.floor(t0 / barSec) * barSec;
    const nb = Math.max(1, Math.ceil((duration - t0) / barSec)), A = Array.from({ length: nb }, () => new Float64Array(12)), N = Array.from({ length: nb }, () => new Float64Array(12));
    const pcOf = new Int8Array(n / 2).fill(-1); for (let k = 2; k < n / 2 - 1; k++) { const f = k * bin; if (f >= 55 && f <= 2100) pcOf[k] = ((Math.round(12 * Math.log2(f / 440)) + 69) % 12 + 12) % 12; }
    for (let o = 0; o + n <= x.length; o += hop) {
      const b = Math.floor(((o + n / 2) / sr - t0) / barSec); if (b < 0 || b >= nb) continue;
      for (let i = 0; i < n; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; } fft(re, im);
      for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
      // spectral peaks only, so drum noise spread over every bin adds little
      for (let k = 2; k < n / 2 - 1; k++) if (pcOf[k] >= 0 && mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) A[b][pcOf[k]] += Math.sqrt(mag[k]);
    }
    for (const nt of notes) {
      const pc = nt.p % 12, w0 = nt.v ?? 0.8;
      for (let b = Math.max(0, Math.floor((nt.t - t0) / barSec)); b < nb; b++) {
        const s = t0 + b * barSec; if (s >= nt.t + nt.d) break;
        const ov = Math.min(nt.t + nt.d, s + barSec) - Math.max(nt.t, s); if (ov <= 0) continue;
        const w = ov * w0; N[b][pc] += w; N[b][(pc + 7) % 12] += 0.3 * w; N[b][(pc + 4) % 12] += 0.12 * w;
      }
    }
    const scores = [], unexplained = [];
    for (let b = 0; b < nb; b++) {
      const a = A[b], q = N[b], lo = Math.min(...a), aa = Array.from(a, v => v - lo), am = Math.max(...aa), qm = Math.max(...q);
      if (am <= 0) { scores.push(null); unexplained.push([]); continue; }
      if (qm <= 0) { scores.push(0); unexplained.push(aa.map((v, i) => [v, i]).filter(([v]) => v > am * 0.6).map(([, i]) => i)); continue; }
      let dot = 0, na = 0, nq = 0; for (let i = 0; i < 12; i++) { dot += aa[i] * q[i]; na += aa[i] * aa[i]; nq += q[i] * q[i]; }
      scores.push(+(dot / Math.sqrt(na * nq)).toFixed(2));
      unexplained.push(aa.map((v, i) => [v, i]).filter(([v, i]) => v > am * 0.6 && q[i] < qm * 0.08).map(([, i]) => i));
    }
    const valid = scores.filter(s => s != null);
    return { t0: +t0.toFixed(3), barSec: +barSec.toFixed(4), scores, unexplained, mean: valid.length ? +(valid.reduce((s, v) => s + v, 0) / valid.length).toFixed(2) : null };
  }

  // the whole note stage: transcription, parts, instruments, meter (worker or page)
  // j.mlNotes / j.mlInst: results of the trained models, run on the page before this (they need the GPU)
  async function analyseNotes(j, progress = () => {}) {
  const o = j.opts || {}, tr = await DSP2.transcribe(j.x22, 22050, p => progress('Transcribing notes', p * 0.85), o);
  const notes = j.mlNotes ? (o.detail === 'more' ? fuse(j.mlNotes, tr.notes, o.fuseConf ?? 0.7) : clean(fuse(j.mlNotes, tr.notes, o.fuseConf ?? 0.7))) : tr.notes;
  progress('Identifying instruments', 0.88);
  const parts = DSP2.splitParts(notes);
  let centre = null;
  if (j.L && j.R && j.L !== j.R) { let c = 0, t = 0; for (let i = 0; i < j.L.length; i++) { const m = j.L[i] + j.R[i], s = j.L[i] - j.R[i]; c += m * m; t += m * m + s * s; } centre = t ? Math.max(0, Math.min(1, (c / t - 0.5) * 2)) : null; }
  const own = DSP2.instruments({ x: j.x22, sr: 22050, notes, drumsPerBar: j.drumsPerBar, bassNotes: j.bassNotes, lowRatio: j.lowRatio, stereoCentre: centre });
  const instruments = blendInstruments(own, j.mlInst && j.mlInst.list);
  if (j.mlInst) instruments.timeline = j.mlInst.timeline;
  const meter = DSP2.meter(j.onset, j.fr, j.bpm, j.phase, j.duration);
  progress('Checking the notes against the recording', 0.95);
  let check = null; try { check = selfCheck(j.x22, 22050, notes, 60 / j.bpm * (meter.beats || 4), j.phase || 0, j.duration); } catch (e) { }
  progress('Done', 1);
  return { notes, parts, instruments, meter, check, version: 2, detail: o.detail || 'standard', engine: j.mlNotes ? 'model+dsp' : 'dsp' };
}


  return { warpChannels, analyseNotes, fuse, blendInstruments, selfCheck, fft, tables, framePitches, transcribe, splitParts, instruments, meter, chordTimeline, separate, onsets, stretch, stretchChannels, pitchShift, resampleLinear, yin, midiOf, hz, LO, HI };
})();
if (typeof self !== 'undefined' && typeof window === 'undefined') self.DSP2 = DSP2;
