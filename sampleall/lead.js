// lead.js - follows ONE melodic line (a lead vocal, flute, sax, violin solo...) in a separated part and turns it into
// notes. Built for what trips up chord-style note detectors: wide vibrato, breath noise, slides and ornaments.
//   1. pitch per frame: YIN difference function (via FFT), several candidates per frame
//   2. Viterbi path over the candidates: smooth through vibrato, no octave flips
//   3. notes: a slow pitch centre (vibrato averaged out) with hysteresis; re-tongued repeats split on loudness
//   4. ornaments: trills folded into one note, grace notes and slides marked rather than counted as wrong notes
// Works in a worker or on the page. Input: mono Float32Array; output times in seconds.
'use strict';
const Lead = (() => {
  // ---------- small FFT (radix-2) ----------
  const tabs = {};
  function tables(n) { if (tabs[n]) return tabs[n]; const rev = new Uint32Array(n), b = Math.log2(n); for (let i = 0; i < n; i++) { let x = i, y = 0; for (let k = 0; k < b; k++) { y = (y << 1) | (x & 1); x >>= 1; } rev[i] = y; } const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2); for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); } return (tabs[n] = { rev, cos, sin }); }
  function fft(re, im, inv) {
    const n = re.length, { rev, cos, sin } = tables(n), sg = inv ? 1 : -1;
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) { const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) { const c = cos[k], s = sg * sin[k], a = i + j, b2 = a + half, tr = re[b2] * c - im[b2] * s, ti = re[b2] * s + im[b2] * c; re[b2] = re[a] - tr; im[b2] = im[a] - ti; re[a] += tr; im[a] += ti; } }
  }
  const m2hz = m => 440 * Math.pow(2, (m - 69) / 12), hz2m = f => 69 + 12 * Math.log2(f / 440);

  // ---------- 1. candidates per frame ----------
  function frames(x, sr, o) {
    const W = o.win || 1024, hop = o.hop || 256, N = 2 * W, tauMin = Math.max(2, Math.floor(sr / o.fmax)), tauMax = Math.min(W - 2, Math.ceil(sr / o.fmin));
    const nF = Math.max(0, Math.floor((x.length - W) / hop) + 1), out = new Array(nF), re = new Float64Array(N), im = new Float64Array(N), d = new Float64Array(tauMax + 2), cs = new Float64Array(W + 1);
    for (let f = 0; f < nF; f++) {
      const s = f * hop; let e = 0;
      for (let i = 0; i < W; i++) { const v = x[s + i]; re[i] = v; cs[i + 1] = cs[i] + v * v; e += v * v; }
      re.fill(0, W); im.fill(0);
      fft(re, im, false); for (let k = 0; k < N; k++) { re[k] = re[k] * re[k] + im[k] * im[k]; im[k] = 0; } fft(re, im, true);
      const rms = Math.sqrt(e / W), L = W - tauMax; // autocorrelation over the first L samples (YIN's window)
      // YIN difference d(tau) = sum (x_j - x_{j+tau})^2 over j < L, from energies and the autocorrelation
      // (the FFT autocorrelation spans the whole frame; the correction keeps it close to the windowed version)
      d[0] = 0; let run = 0; const cand = [];
      for (let tau = 1; tau <= tauMax + 1 && tau < W; tau++) { const ac = re[tau] / N; const e1 = cs[W - tau], e2 = cs[W] - cs[tau]; d[tau] = Math.max(0, e1 + e2 - 2 * ac); run += d[tau]; d[tau] = run > 0 ? d[tau] * tau / run : 1; }
      for (let tau = tauMin + 1; tau <= tauMax; tau++) {
        if (d[tau] < d[tau - 1] && d[tau] <= d[tau + 1] && d[tau] < 0.45) {
          const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c, sh = den > 0 ? 0.5 * (a - c) / den : 0;
          cand.push({ m: hz2m(sr / (tau + sh)), q: Math.max(0, 1 - Math.max(0, b - Math.max(0, sh * (a - c) / 4))) });
        }
      }
      // an undertone (an octave / twelfth / two octaves below a nearly-as-clear pitch) is what YIN tends to fall into:
      // the higher pitch wins unless the lower one is clearly better
      // (any whole multiple of a shorter period, not just the octave: a pure, high note shows a dip at every multiple and
      // those can crowd the real pitch out of the shortlist)
      for (const c of cand) for (const h of cand) { const iv = h.m - c.m; if (iv < 11.5) continue; const r = Math.pow(2, iv / 12), k = Math.round(r); if (k >= 2 && k <= 16 && Math.abs(12 * Math.log2(r / k)) < 0.4 && h.q >= c.q - 0.12) { c.q -= 0.3; break; } }
      cand.sort((p, q) => q.q - p.q);
      out[f] = { rms, c: cand.slice(0, 5) };
    }
    return { fr: out, hop, sr };
  }
  // ---------- 2. best path ----------
  function path(F, o) {
    const n = F.length, U = -1; if (!n) return [];
    // energy gate relative to the loud parts of this track
    const rs = F.map(f => f.rms).filter(v => v > 0).sort((a, b) => a - b), loud = rs.length ? rs[Math.floor(rs.length * 0.95)] : 0, gate = Math.max(1e-4, loud * Math.pow(10, -(o.gateDb || 38) / 20));
    const states = F.map(f => { const s = f.rms < gate ? [] : f.c.filter(c => c.m >= o.mmin && c.m <= o.mmax); return s; });
    const obs = (f, c) => -Math.log(Math.max(1e-3, c.q)) * 1.0 + (c.q < 0.55 ? 1.2 : 0);
    const obsU = f => { const best = f.c.length ? f.c[0].q : 0, quiet = f.rms < gate * 3 ? 0 : 1.2; return -Math.log(Math.max(1e-3, 1 - best)) * 0.9 + quiet; };
    const jump = (a, b) => { const dm = Math.abs(a - b); return dm < 0.6 ? dm * 0.3 : dm < 2.5 ? 0.25 + dm * 0.6 : dm < 11.5 ? 1.6 + dm * 0.35 : 6 + (dm - 11.5) * 0.3; };
    const SW = 2.2;
    let prevS = [{ m: U }], prevC = [obsU(F[0])], back = [];
    for (let k = 0; k < (states[0] || []).length; k++) { prevS.push(states[0][k]); prevC.push(obs(F[0], states[0][k])); }
    for (let f = 1; f < n; f++) {
      const cur = [{ m: U }].concat(states[f]), cost = new Array(cur.length), bp = new Int16Array(cur.length);
      for (let j = 0; j < cur.length; j++) {
        let best = Infinity, bi = 0; const cj = cur[j];
        for (let i = 0; i < prevS.length; i++) { const pi = prevS[i]; const t = (cj.m === U && pi.m === U) ? 0 : (cj.m === U || pi.m === U) ? SW : jump(pi.m, cj.m); const v = prevC[i] + t; if (v < best) { best = v; bi = i; } }
        cost[j] = best + (cj.m === U ? obsU(F[f]) : obs(F[f], cj)); bp[j] = bi;
      }
      back.push({ s: prevS, bp }); prevS = cur; prevC = cost;
    }
    let j = prevC.indexOf(Math.min(...prevC)); const res = new Array(n); res[n - 1] = prevS[j];
    for (let f = n - 1; f >= 1; f--) { const b = back[f - 1]; j = b.bp[j]; res[f - 1] = b.s[j]; }
    return res.map((s, f) => s.m === U ? null : { m: s.m, q: s.q, rms: F[f].rms });
  }
  // ---------- 3. notes ----------
  function notes(P, hop, sr, o) {
    const dt = hop / sr, n = P.length, out = [];
    // tuning: how far this recording sits from A440, so a sharp or flat instrument still lands on the right notes
    // (a circular average: a recording a quarter-tone off would otherwise flip between both neighbours). The song's own
    // tuning, measured on the whole mix, wins when given: a lead's vibrato can sit a little off the band's pitch.
    let tune = 0;
    if (o.tune != null) tune = o.tune;
    else { let cs = 0, sn = 0, c = 0; P.forEach(p => { if (p && p.q > 0.75) { const a = 2 * Math.PI * p.m; cs += Math.cos(a); sn += Math.sin(a); c++; } }); tune = c > 50 ? Math.atan2(sn, cs) / (2 * Math.PI) : 0; }
    const m = P.map(p => p ? p.m - tune : null);
    // the pitch centre: average over ~one vibrato cycle (vibrato is 4-8 Hz)
    const wHalf = Math.max(2, Math.round((o.vibWin || 0.16) / dt / 2)), ctr = new Array(n).fill(null);
    // (a median, not a mean: a mean turns a clean step between two notes into a ramp that lingers on the note between)
    const win = [];
    for (let i = 0; i < n; i++) { if (m[i] == null) continue; win.length = 0; for (let k = i - wHalf; k <= i + wHalf; k++) if (k >= 0 && k < n && m[k] != null) win.push(m[k]); win.sort((a, b) => a - b); const h = win.length >> 1; ctr[i] = win.length % 2 ? win[h] : (win[h - 1] + win[h]) / 2; }
    const db = P.map(p => p ? 20 * Math.log10(p.rms + 1e-9) : -120);
    let i = 0;
    while (i < n) {
      if (ctr[i] == null) { i++; continue; }
      let j = i; while (j < n && ctr[j] != null) j++; // one voiced run [i, j)
      // walk the run: hold a note until the centre settles on another semitone for 45 ms, or the note is re-tongued
      let cur = Math.round(ctr[i]), start = i, pend = null, pendAt = 0, lowDb = db[i];
      const hold = Math.max(2, Math.round(0.045 / dt));
      const push = (a, b, p) => { if (b > a) out.push({ a, b, p }); };
      for (let k = i; k < j; k++) {
        const r = Math.round(ctr[k]);
        if (Math.abs(ctr[k] - cur) > 0.62 && r !== cur) { if (pend !== r) { pend = r; pendAt = k; } else if (k - pendAt >= hold) { push(start, pendAt, cur); start = pendAt; cur = r; pend = null; lowDb = db[k]; } }
        else pend = null;
        // same pitch played again: loudness dips then rises 6 dB within 60 ms
        lowDb = Math.min(lowDb, db[k]); if (k - start > Math.round(0.12 / dt) && db[k] - lowDb > 7 && db[k - 2] - lowDb < 3) { push(start, k - 2, cur); start = k - 2; lowDb = db[k]; }
        if (k - start > Math.round(0.08 / dt)) lowDb = Math.max(lowDb, db[k] - 12);
      }
      push(start, j, cur);
      i = j;
    }
    // pitch, length, confidence for each piece
    let N = out.map(s => { const ms = [], qs = []; for (let k = s.a; k < s.b; k++) { if (m[k] != null) ms.push(m[k]); if (P[k]) qs.push(P[k].q); } ms.sort((a, b) => a - b);
      const med = ms[ms.length >> 1], body = ms.slice(Math.floor(ms.length * 0.2), Math.ceil(ms.length * 0.8)), mean = body.length ? body.reduce((t, v) => t + v, 0) / body.length : med, p = Math.round(o.pitchBy === 'median' ? med : mean), dev = ms.length ? Math.sqrt(ms.reduce((t, v) => t + (v - med) * (v - med), 0) / ms.length) : 1;
      const q = qs.reduce((a, b) => a + b, 0) / Math.max(1, qs.length), loud = Math.max(...P.slice(s.a, s.b).map(x => x ? x.rms : 0));
      // a trill held inside one piece (too fast to split: the centre sits between the two notes): the pitch spends its
      // time on two neighbouring semitones and keeps switching between them -> the lower note, marked as a trill
      if (dev > 0.45 && ms.length >= 8) {
        const h = {}; let sw = 0, last = null, flat = 0; for (let k = s.a; k < s.b; k++) { if (m[k] == null) continue; const r = Math.round(m[k]); h[r] = (h[r] || 0) + 1; if (Math.abs(m[k] - r) < 0.3) flat++; if (last != null && r !== last) sw++; last = r; }
        const lv = Object.entries(h).sort((x, y) => y[1] - x[1]), a = lv[0] && +lv[0][0], b = lv[1] && +lv[1][0];
        if (lv.length > 1 && Math.abs(a - b) <= 2 && lv[1][1] >= ms.length * 0.25 && lv[0][1] + lv[1][1] >= ms.length * 0.75 && sw >= 4 && sw / ((s.b - s.a) * dt) >= 5 && flat >= ms.length * 0.6) // (sitting on the notes, not a wide vibrato swinging across the line between them)
          return { t: s.a * dt + (o.t0 || 0), d: (s.b - s.a) * dt, p: Math.min(a, b), v: loud, conf: 0.8, orn: 'trill', with: Math.max(a, b) };
      }
      return { t: s.a * dt + (o.t0 || 0), d: (s.b - s.a) * dt, p, v: loud, conf: Math.max(0, Math.min(1, q * (dev < 0.9 ? 1 : 0.8))), vib: dev > 0.18 && dev < 0.9 ? +dev.toFixed(2) : 0 }; });
    // a split-second leftover of the previous note at a change (one frame either side of a gap) joins its neighbour
    N = N.filter((x, k) => { if (x.d > 0.035) return true; const a = N[k - 1], b = N[k + 1]; if (a && a.p === x.p && x.t - (a.t + a.d) < 0.03) { a.d = x.t + x.d - a.t; return false; } if (b && b.p === x.p && b.t - (x.t + x.d) < 0.03) { b.d += b.t - x.t; b.t = x.t; return false; } return x.d > 0.025; });
    // ---------- 4. ornaments ----------
    // trills: quick back-and-forth between two neighbouring notes -> one note with a trill mark
    const res = [];
    for (let k = 0; k < N.length; k++) {
      let z = k; while (z + 1 < N.length && N[z + 1].t - (N[z].t + N[z].d) < 0.03 && N[z + 1].d < 0.13 && N[z].d < 0.13 && Math.abs(N[z + 1].p - N[z].p) <= 2 && (z === k || N[z + 1].p === N[z - 1].p)) z++;
      if (z - k >= 3) { const a = N[k], b = N[z], ps = N.slice(k, z + 1).map(x => x.p), lo = Math.min(...ps), hi = Math.max(...ps); res.push({ t: a.t, d: b.t + b.d - a.t, p: N[k].p, v: Math.max(...N.slice(k, z + 1).map(x => x.v)), conf: 0.8, orn: 'trill', with: lo === N[k].p ? hi : lo }); k = z; continue; }
      res.push(N[k]);
    }
    N = res;
    // grace notes: a very short note right before a longer one on a neighbouring pitch
    // slides: the pitch glides into the note (a voiced, rising or falling approach) -> mark it, keep one note
    for (let k = 0; k < N.length; k++) {
      const a = N[k], b = N[k + 1];
      if (b && a.d < 0.11 && b.d > a.d * 2.5 && b.t - (a.t + a.d) < 0.03 && Math.abs(b.p - a.p) <= 4 && a.p !== b.p) a.orn = 'grace';
    }
    for (let k = 1; k < N.length; k++) {
      const a = N[k - 1], b = N[k]; if (a.orn === 'grace' || b.orn) continue;
      const i0 = Math.round(b.t / dt), look = Math.round(0.12 / dt); let glide = 0, cnt = 0;
      for (let q = Math.max(1, i0 - look); q < i0 + 2 && q < m.length; q++) if (m[q] != null && m[q - 1] != null) { const st = m[q] - m[q - 1]; if (Math.abs(st) < 0.8) glide += st; cnt++; } // a jump is a new note, not a glide
      if (cnt >= look * 0.8 && Math.abs(glide) >= 1.2 && Math.sign(glide) === Math.sign(b.p - a.p)) b.orn = 'slide';
    }
    // very short, unsure pieces are breath noise, not notes
    N = N.filter(x => x.orn || x.d >= (o.minDur || 0.07) || x.conf > 0.85 && x.d >= 0.05);
    return { notes: N, tune };
  }
  // the whole thing: mono samples in, notes out. The lead's range is guessed from the track itself.
  function track(x, sr, opts = {}) {
    const o = Object.assign({ fmin: 70, fmax: 2100, win: 1024, hop: 256 }, opts); if (o.t0 == null) o.t0 = (o.win / 2) / sr; // a frame's time is the middle of its window
    o.mmin = o.mmin || hz2m(o.fmin); o.mmax = o.mmax || hz2m(o.fmax);
    const F = frames(x, sr, o);
    let P = path(F.fr, o), r = notes(P, F.hop, sr, o);
    // second pass inside the range this part actually plays in (long, clear notes count most): stray low notes from
    // other instruments bleeding into the part, and leftover octave slips, fall outside it
    if (!opts.mmin && r.notes.length > 20) {
      const ws = []; r.notes.forEach(n => { if (n.conf > 0.6) ws.push([n.p, n.d * n.conf]); }); ws.sort((a, b) => a[0] - b[0]);
      const tot = ws.reduce((t, w) => t + w[1], 0), at = q => { let c = 0; for (const w of ws) { c += w[1]; if (c >= q * tot) return w[0]; } return ws[ws.length - 1][0]; };
      const lo = at(0.1) - (o.loPad ?? 5), hi = at(0.99) + 5;
      if (hi - lo >= 12) { o.mmin = Math.max(o.mmin, lo); o.mmax = Math.min(o.mmax, hi); P = path(F.fr, o); r = notes(P, F.hop, sr, o); }
    }
    const voiced = P.filter(Boolean).length / Math.max(1, P.length);
    // how "melodic" the part is: share of frames with a clear single pitch
    const clear = P.filter(p => p && p.q > 0.8).length / Math.max(1, P.length);
    return { notes: r.notes, tune: r.tune, voiced, clear, hop: F.hop / sr, f0: opts.keepF0 ? P.map(p => p ? +p.m.toFixed(2) : 0) : undefined };
  }
  // how far a recording sits from A440, in semitones (-0.5..0.5): strong spectral peaks every ~0.25 s, each one's
  // offset from the nearest semitone averaged on a circle (so +0.5 and -0.5 agree), weighted by loudness
  function tuning(x, sr) {
    const N = 8192, hop = Math.max(N, Math.floor(sr * 0.25)), re = new Float64Array(N), im = new Float64Array(N), w = new Float64Array(N);
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    let cs = 0, sn = 0, tot = 0; const bin = sr / N, k0 = Math.ceil(100 / bin), k1 = Math.floor(4000 / bin);
    for (let s0 = 0; s0 + N <= x.length; s0 += hop) {
      for (let i = 0; i < N; i++) { re[i] = x[s0 + i] * w[i]; im[i] = 0; } fft(re, im, false);
      const mag = new Float64Array(k1 + 2); let mx = 0; for (let k = k0 - 1; k <= k1 + 1; k++) { mag[k] = Math.hypot(re[k], im[k]); if (mag[k] > mx) mx = mag[k]; }
      if (mx < 1e-3) continue;
      for (let k = k0; k <= k1; k++) {
        const a = mag[k - 1], b = mag[k], c = mag[k + 1]; if (!(b > a && b >= c && b > mx * 0.1)) continue;
        const la = Math.log(a + 1e-12), lb = Math.log(b), lc = Math.log(c + 1e-12), den = la - 2 * lb + lc, sh = den < 0 ? 0.5 * (la - lc) / den : 0;
        const m = hz2m((k + sh) * bin), ang = 2 * Math.PI * m, wt = b / mx; cs += Math.cos(ang) * wt; sn += Math.sin(ang) * wt; tot += wt;
      }
    }
    if (tot < 5) return 0;
    const t = Math.atan2(sn, cs) / (2 * Math.PI), strength = Math.hypot(cs, sn) / tot; // strength: how consistent the peaks are
    return strength > 0.15 ? +t.toFixed(3) : 0;
  }
  return { track, tuning, frames, path, notes, hz2m, m2hz };
})();
if (typeof self !== 'undefined' && typeof window === 'undefined') self.Lead = Lead;
if (typeof module !== 'undefined') module.exports = Lead;
