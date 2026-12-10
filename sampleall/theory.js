// theory.js - shared music theory: note names, keys, chords, seeded randomness, quantizing, hands and fingering.
'use strict';
const Theory = (() => {
  const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10];
  const pc = m => ((Math.round(m) % 12) + 12) % 12;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // Flat keys (by major-relative tonic) spell with flats.
  const FLAT_KEYS = new Set([5, 10, 3, 8, 1, 6]);
  function usesFlats(key) { if (!key) return false; const maj = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic; return FLAT_KEYS.has(maj); }
  function pcName(p, key) { return (usesFlats(key) ? FLAT : SHARP)[pc(p)]; }
  function name(m, key) { return pcName(m, key) + (Math.floor(Math.round(m) / 12) - 1); }
  const isBlack = m => [1, 3, 6, 8, 10].includes(pc(m));
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  function scale(key) { return (key && key.mode === 'minor' ? MINOR : MAJOR).map(i => (i + (key ? key.tonic : 0)) % 12); }
  function inKey(m, key) { return scale(key).includes(pc(m)); }
  function snapToKey(m, key) { if (inKey(m, key)) return m; for (const d of [-1, 1, -2, 2]) if (inKey(m + d, key)) return m + d; return m; }
  function keyName(key) { return key ? pcName(key.tonic, key) + (key.mode === 'minor' ? ' minor' : ' major') : '—'; }

  // ---------- seeded randomness (reproducible variations) ----------
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    r.pick = arr => arr[Math.floor(r() * arr.length)];
    r.chance = p => r() < p;
    r.range = (a, b) => a + r() * (b - a);
    r.int = (a, b) => a + Math.floor(r() * (b - a + 1));
    r.shuffle = arr => { const o = arr.slice(); for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; } return o; };
    r.weighted = (items, w) => { const s = w.reduce((x, y) => x + y, 0); let v = r() * s; for (let i = 0; i < items.length; i++) { v -= w[i]; if (v <= 0) return items[i]; } return items[items.length - 1]; };
    return r;
  }
  const newSeed = () => Math.floor(Math.random() * 900000) + 100000;
  function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  // ---------- chords ----------
  const QUAL = [
    { q: '', iv: [0, 4, 7], bias: 0.06 }, { q: 'm', iv: [0, 3, 7], bias: 0.06 },
    { q: '7', iv: [0, 4, 7, 10], bias: 0 }, { q: 'maj7', iv: [0, 4, 7, 11], bias: 0 }, { q: 'm7', iv: [0, 3, 7, 10], bias: 0 },
    { q: 'sus4', iv: [0, 5, 7], bias: -0.02 }, { q: 'sus2', iv: [0, 2, 7], bias: -0.03 },
    { q: 'dim', iv: [0, 3, 6], bias: -0.03 }, { q: 'aug', iv: [0, 4, 8], bias: -0.05 }, { q: 'm7b5', iv: [0, 3, 6, 10], bias: -0.03 }
  ];
  const QMAP = Object.fromEntries(QUAL.map(x => [x.q, x.iv]));
  // weights: 12-vector of pitch-class energy; bassPc optional lowest sounding pitch class
  function detectChord(weights, bassPc, key) {
    const tot = weights.reduce((a, b) => a + b, 0); if (tot <= 1e-9) return null;
    const w = weights.map(v => v / tot); let best = null, second = -9;
    for (let r = 0; r < 12; r++) for (const { q, iv, bias } of QUAL) {
      let inS = 0; const set = new Set(iv.map(i => (r + i) % 12));
      for (let i = 0; i < 12; i++) if (set.has(i)) inS += w[i];
      const miss = iv.reduce((s, i) => s + (w[(r + i) % 12] < 0.04 ? 1 : 0), 0);
      let sc = inS - (1 - inS) * 0.9 - miss * 0.12 + bias + (w[r] > 0.08 ? 0.04 : 0);
      if (bassPc != null && bassPc === r) sc += 0.08;
      if (key && iv.every(i => inKey(r + i, key))) sc += 0.04;
      if (!best || sc > best.sc) { if (best) second = Math.max(second, best.sc); best = { root: r, q, sc }; } else if (sc > second) second = sc;
    }
    return { root: best.root, quality: best.q, conf: clamp((best.sc - second) * 4 + best.sc * 0.5, 0, 1) };
  }
  // Chord sequence from per-segment pitch-class weights (w) and bass weights (bass), with key-aware scoring and
  // Viterbi smoothing so chords only change when the evidence does. segs: [{ w:[12], bass:[12], barStart:bool }]
  const KS_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], KS_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function chordSeq(segs, key, opts = {}) {
    const C = []; for (let r = 0; r < 12; r++) { C.push({ root: r, q: '', iv: [0, 4, 7] }); C.push({ root: r, q: 'm', iv: [0, 3, 7] }); }
    const norm = a => { const t = a ? a.reduce((x, y) => x + Math.max(0, y), 0) : 0; return t > 1e-9 ? a.map(v => Math.max(0, v) / t) : null; };
    const emit = segs.map(sg => {
      const w = norm(sg.w), b = norm(sg.bass);
      return C.map(c => {
        if (!w && !b) return 0;
        const pcs = c.iv.map(i => (c.root + i) % 12); let sc = 0;
        if (w) { const inn = pcs.reduce((s, p) => s + w[p], 0); sc += w[pcs[0]] * 1.0 + w[pcs[1]] * 0.9 + w[pcs[2]] * 0.7 - (1 - inn) * 0.6; if (w[pcs[1]] < 0.03) sc -= 0.15; }
        if (b) { sc += b[pcs[0]] * 0.55 + (b[pcs[1]] + b[pcs[2]]) * 0.12 - (1 - pcs.reduce((s, p) => s + b[p], 0)) * 0.25; }
        if (key && c.iv.every(i => inKey(c.root + i, key))) sc += 0.07;
        if (key && c.root === key.tonic && (c.q === 'm') === (key.mode === 'minor')) sc += 0.03;
        return sc;
      });
    });
    const n = segs.length; if (!n) return [];
    const stay = opts.stay ?? 0.1, mid = opts.midChange ?? 0.22;
    let prev = emit[0].slice(); const back = [];
    for (let i = 1; i < n; i++) {
      const pen = segs[i].barStart === false ? mid : stay, cur = new Array(C.length), bk = new Array(C.length);
      let bestPrev = 0; for (let j = 1; j < C.length; j++) if (prev[j] > prev[bestPrev]) bestPrev = j;
      for (let j = 0; j < C.length; j++) { const st = prev[j], ch = prev[bestPrev] - pen; if (st >= ch) { cur[j] = st + emit[i][j]; bk[j] = j; } else { cur[j] = ch + emit[i][j]; bk[j] = bestPrev; } }
      back.push(bk); prev = cur;
    }
    let j = 0; for (let k = 1; k < C.length; k++) if (prev[k] > prev[j]) j = k;
    const path = new Array(n); path[n - 1] = j; for (let i = n - 1; i > 0; i--) { j = back[i - 1][j]; path[i - 1] = j; }
    return path.map((ci, i) => {
      const c = C[ci], w = norm(segs[i].w), e = emit[i].slice().sort((x, y) => y - x);
      if (!w && !norm(segs[i].bass)) return null;
      let q = c.q; // add a seventh only when it is clearly there
      if (w) { const m7 = w[(c.root + 10) % 12], M7 = w[(c.root + 11) % 12]; if (m7 > 0.14 && m7 > M7) q = c.q === 'm' ? 'm7' : '7'; else if (M7 > 0.16 && c.q === '') q = 'maj7'; }
      return { root: c.root, quality: q, conf: clamp((e[0] - e[1]) * 3 + Math.max(0, e[0]) * 0.4, 0, 1) };
    });
  }
  // Key from overall pitch-class weight, bass weight and the chords found with it: the key whose scale holds the
  // most chord time and whose tonic chord appears (especially at the start and end) wins.
  function keyFrom(chroma, bassHist, chordsOf, wt = {}) {
    const W = { ks: 1, dia: 0.5, ton: 0.45, edge: 0.12, ...wt };
    const cn = norm1(chroma), bn = norm1(bassHist), res = [];
    for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor']) {
      const prof = mode === 'major' ? KS_MAJ : KS_MIN, v = Array.from({ length: 12 }, (_, i) => (cn ? cn[i] : 0) + 0.6 * (bn ? bn[i] : 0));
      res.push({ tonic: t, mode, ks: corr12(v, Array.from({ length: 12 }, (_, i) => prof[(i - t + 12) % 12])) });
    }
    res.sort((a, b) => b.ks - a.ks);
    const top = res.slice(0, 6), isMinorQ = q => (q || '').startsWith('m') && !(q || '').startsWith('maj');
    top.forEach(k => {
      const ch = chordsOf ? chordsOf(k).filter(Boolean) : []; let dia = 0, ton = 0, tot = 0;
      const tonic = c => c && c.root === k.tonic && isMinorQ(c.quality) === (k.mode === 'minor');
      ch.forEach(c => { const iv = (QMAP[c.quality] || QMAP['']).slice(0, 3); tot++; if (iv.every(x => inKey(c.root + x, k))) dia++; if (tonic(c)) ton++; });
      k.dia = tot ? dia / tot : 0; k.ton = tot ? ton / tot : 0; k.edge = (tonic(ch[0]) ? 1 : 0) + (tonic(ch[ch.length - 1]) ? 0.7 : 0);
      k.score = W.ks * k.ks + W.dia * k.dia + W.ton * k.ton + W.edge * k.edge;
    });
    top.sort((a, b) => b.score - a.score);
    return { tonic: top[0].tonic, mode: top[0].mode, confidence: +clamp((top[0].score - top[1].score) * 3 + top[0].ks * 0.4, 0, 1).toFixed(2), alt: top[1], cands: top.map(k => [k.tonic, k.mode, +k.ks.toFixed(2), +k.dia.toFixed(2), +k.ton.toFixed(2), k.edge, +k.score.toFixed(2)]) };
  }
  function norm1(a) { if (!a) return null; const t = Array.from(a).reduce((x, y) => x + Math.max(0, y), 0); return t > 1e-9 ? Array.from(a, v => Math.max(0, v) / t) : null; }
  function corr12(a, b) { const ma = a.reduce((x, y) => x + y, 0) / 12, mb = b.reduce((x, y) => x + y, 0) / 12; let s = 0, va = 0, vb = 0; for (let i = 0; i < 12; i++) { s += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return va && vb ? s / Math.sqrt(va * vb) : 0; }
  function chordName(c, key) { if (!c) return 'N.C.'; return pcName(c.root, key) + (c.quality || '') + (c.bass != null && c.bass !== c.root ? '/' + pcName(c.bass, key) : ''); }
  function chordPcs(c) { return (QMAP[c.quality] || QMAP['']).map(i => (c.root + i) % 12); }
  // Close voicing of a chord with its lowest note at or above `lo`.
  function voicing(c, lo, opts = {}) {
    const iv = (QMAP[c.quality] || QMAP['']).slice(); let notes = iv.map(i => c.root + i);
    let base = lo + ((pc(notes[0]) - pc(lo) + 12) % 12); notes = iv.map(i => base + i);
    if (opts.inversion) for (let k = 0; k < opts.inversion; k++) { const n = notes.shift(); notes.push(n + 12); }
    if (opts.spread) notes = notes.map((n, i) => n + (i === 1 && notes.length > 2 ? 12 : 0)).sort((a, b) => a - b);
    if (opts.limit) notes = notes.slice(0, opts.limit);
    return notes;
  }
  // Voice-leading: choose the inversion closest to the previous voicing
  function voiceLead(c, prev, lo, hi) {
    const cands = [];
    for (let base = lo - 12; base <= hi; base++) {
      if (pc(base) !== pc(c.root)) continue;
      for (let inv = 0; inv < 3; inv++) { const v = voicing(c, base, { inversion: inv }); if (v[0] >= lo && v[v.length - 1] <= hi) cands.push(v); }
    }
    if (!cands.length) return voicing(c, lo);
    if (!prev || !prev.length) return cands.sort((a, b) => Math.abs(mean(a) - (lo + hi) / 2) - Math.abs(mean(b) - (lo + hi) / 2))[0];
    const pm = mean(prev);
    return cands.sort((a, b) => Math.abs(mean(a) - pm) - Math.abs(mean(b) - pm))[0];
  }
  function mean(a) { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; }

  // Diatonic chord on scale degree d (0-based)
  function diatonic(key, d) {
    const sc = (key.mode === 'minor' ? MINOR : MAJOR), root = (key.tonic + sc[d % 7]) % 12;
    const third = (sc[(d + 2) % 7] - sc[d % 7] + 12) % 12, fifth = (sc[(d + 4) % 7] - sc[d % 7] + 12) % 12;
    return { root, quality: third === 3 ? (fifth === 6 ? 'dim' : 'm') : '' };
  }
  // Simple reharmonisation moves, ordered from mild to bold
  function substitute(c, key, r, level) {
    const opts = [];
    if (level >= 1) { opts.push({ ...c, quality: c.quality === 'm' ? 'm7' : c.quality === '' ? (r.chance(0.5) ? 'maj7' : 'sus2') : c.quality }); }
    if (level >= 1 && c.quality === '') opts.push({ root: (c.root + 9) % 12, quality: 'm7' }); // relative minor
    if (level >= 2 && c.quality === 'm') opts.push({ root: (c.root + 3) % 12, quality: 'maj7' }); // relative major
    if (level >= 2) opts.push({ ...c, quality: 'sus4' });
    if (level >= 3 && c.quality === '7') opts.push({ root: (c.root + 6) % 12, quality: '7' }); // tritone sub
    if (level >= 3) opts.push({ root: (c.root + 5) % 12, quality: c.quality === 'm' ? 'm7' : 'maj7' });
    return opts.length ? r.pick(opts) : c;
  }

  // ---------- quantising ----------
  function quantize(notes, grid = 0.25, opts = {}) {
    const out = notes.map(n => { const b = Math.round(n.b / grid) * grid; let e = Math.round((n.b + n.l) / grid) * grid; if (e <= b) e = b + grid; return { ...n, b, l: e - b }; });
    if (opts.mono) { out.sort((a, b) => a.b - b.b || b.p - a.p); for (let i = 0; i < out.length - 1; i++) if (out[i].b + out[i].l > out[i + 1].b && out[i + 1].b > out[i].b) out[i].l = out[i + 1].b - out[i].b; }
    return out;
  }
  // Keep only the highest note at each onset and trim overlaps (a singable line)
  function monophonic(notes) {
    const by = new Map(); notes.forEach(n => { const k = Math.round(n.b * 100); if (!by.has(k) || by.get(k).p < n.p) by.set(k, n); });
    const out = [...by.values()].sort((a, b) => a.b - b.b).map(n => ({ ...n }));
    for (let i = 0; i < out.length - 1; i++) if (out[i].b + out[i].l > out[i + 1].b) out[i].l = Math.max(0.0625, out[i + 1].b - out[i].b);
    return out;
  }
  // Move a set of notes by octaves so its median lands inside [lo, hi]
  function fitRange(notes, lo, hi) {
    if (!notes.length) return notes;
    const ps = notes.map(n => n.p).sort((a, b) => a - b), med = ps[Math.floor(ps.length / 2)], mid = (lo + hi) / 2;
    const shift = Math.round((mid - med) / 12) * 12;
    return notes.map(n => { let p = n.p + shift; while (p < lo) p += 12; while (p > hi) p -= 12; return { ...n, p }; });
  }
  function transposeNotes(notes, semis) { return notes.map(n => ({ ...n, p: n.p + semis })); }
  // Bring a key to the nearest "easy" key (C major / A minor) and say by how much
  function easyShift(key) { const target = key.mode === 'minor' ? 9 : 0; let d = ((target - key.tonic) % 12 + 12) % 12; if (d > 6) d -= 12; return d; }

  // ---------- hands and fingering ----------
  // Split a polyphonic set at a moving point: melody-ish top notes to the right hand.
  function splitHands(notes, split = 60) {
    return notes.map(n => ({ ...n, hand: n.hand || (n.p >= split ? 'R' : 'L') }));
  }
  // Comfortable semitone spans between finger pairs (right hand, ascending from finger a to finger b > a)
  const SPAN = { '1-2': [-5, 10], '1-3': [-4, 12], '1-4': [-3, 14], '1-5': [-1, 15], '2-3': [1, 4], '2-4': [3, 6], '2-5': [4, 8], '3-4': [1, 3], '3-5': [2, 6], '4-5': [1, 4] };
  function pairCost(f1, p1, f2, p2, hand) {
    // mirror the left hand so ascending pitch maps to descending fingers
    let d = p2 - p1; if (hand === 'L') d = -d;
    if (f1 === f2) return d === 0 ? 0 : 6 + Math.abs(d) * 0.6;
    const a = Math.min(f1, f2), b = Math.max(f1, f2), dd = f1 < f2 ? d : -d, [lo, hi] = SPAN[a + '-' + b];
    let c = 0; if (dd < lo) c += (lo - dd) * 2; if (dd > hi) c += (dd - hi) * 2;
    if (a === 1 && dd < 0) c += 1.2; // thumb crossing
    if ((a === 3 && b === 4) || (a === 4 && b === 5)) c += 0.6; // weak finger pairs
    const ideal = (b - a) * 2; c += Math.abs(dd - ideal) * 0.15;
    if (isBlack(p2) && (f2 === 1 || f2 === 5)) c += 1.2; // thumb/pinky on black keys
    return c;
  }
  // notes: one hand, any polyphony. Writes n.f (1-5). Chords are fingered by position; lines by dynamic programming.
  function finger(notes, hand) {
    const groups = []; const sorted = notes.slice().sort((a, b) => a.b - b.b || a.p - b.p);
    sorted.forEach(n => { const g = groups[groups.length - 1]; if (g && Math.abs(g[0].b - n.b) < 0.02) g.push(n); else groups.push([n]); });
    // chords
    groups.forEach(g => { if (g.length < 2) return; g.sort((a, b) => a.p - b.p); const span = g[g.length - 1].p - g[0].p, k = g.length;
      const fs = k >= 5 ? [1, 2, 3, 4, 5] : k === 4 ? [1, 2, 3, 5] : k === 3 ? (span > 7 ? [1, 3, 5] : [1, 2, 4]) : (span > 7 ? [1, 5] : span > 4 ? [1, 4] : [1, 3]);
      // right hand: lowest note gets the thumb; left hand mirrors (lowest note gets the little finger)
      // more than five notes in one hand (a dense transcribed chord): the five fingers go to the outer notes and
      // evenly between; the notes left over get no finger number (no hand can press them all)
      if (k > 5) { const pick = new Map([0, 1, 2, 3, 4].map(j => [Math.round(j * (k - 1) / 4), j + 1])); g.forEach((n, i) => { const f = pick.get(i); if (f) n.f = hand === 'R' ? f : 6 - f; else delete n.f; }); return; }
      g.forEach((n, i) => n.f = hand === 'R' ? fs[i] : 6 - fs[i]);
    });
    // lines: DP over single-note groups, with chords as fixed anchors
    const seq = groups.map(g => g.length === 1 ? { p: g[0].p, n: g[0] } : { p: hand === 'R' ? g[g.length - 1].p : g[0].p, chord: true, fixed: (hand === 'R' ? g[g.length - 1].f : g[0].f) || 3 });
    let start = 0;
    while (start < seq.length) {
      let end = start; while (end < seq.length && !seq[end].chord) end++;
      const seg = seq.slice(start, end);
      if (seg.length) {
        const prev = start > 0 ? seq[start - 1] : null;
        const cost = [], back = [];
        for (let i = 0; i < seg.length; i++) {
          cost.push(new Array(6).fill(Infinity)); back.push(new Array(6).fill(0));
          for (let f = 1; f <= 5; f++) {
            if (i === 0) { cost[0][f] = prev ? pairCost(prev.fixed || prev.f || 3, prev.p, f, seg[0].p, hand) : (isBlack(seg[0].p) && (f === 1 || f === 5) ? 1.2 : 0) + Math.abs(f - 2) * 0.1; continue; }
            for (let g = 1; g <= 5; g++) { const c = cost[i - 1][g] + pairCost(g, seg[i - 1].p, f, seg[i].p, hand); if (c < cost[i][f]) { cost[i][f] = c; back[i][f] = g; } }
          }
        }
        let f = 1; for (let g = 2; g <= 5; g++) if (cost[seg.length - 1][g] < cost[seg.length - 1][f]) f = g;
        for (let i = seg.length - 1; i >= 0; i--) { seg[i].n.f = f; seg[i].f = f; f = back[i][f] || f; }
      }
      start = end + 1;
    }
    return notes;
  }
  // Plain-language hand position for a phrase: where the thumb sits
  function handPosition(notes, hand, key) {
    if (!notes.length) return '';
    const withF = notes.filter(n => n.f), thumb = withF.find(n => n.f === 1);
    const lo = Math.min(...notes.map(n => n.p)), hi = Math.max(...notes.map(n => n.p));
    const anchor = thumb ? thumb.p - 0 : (hand === 'R' ? lo : hi);
    const thumbNote = thumb ? name(thumb.p, key) : name(hand === 'R' ? lo : hi, key);
    return `${hand === 'R' ? 'Right' : 'Left'} hand: thumb on ${thumbNote}. Notes span ${name(lo, key)} to ${name(hi, key)}${hi - lo > 7 ? ', so the hand moves during this phrase' : ', all within one hand position'}.`;
  }

  // ---------- durations for notation ----------
  // beats -> list of tied note values from {4,3,2,1.5,1,0.75,0.5,0.375,0.25}
  const VALUES = [[4, 'whole', 0], [3, 'half', 1], [2, 'half', 0], [1.5, 'quarter', 1], [1, 'quarter', 0], [0.75, 'eighth', 1], [0.5, 'eighth', 0], [0.375, '16th', 1], [0.25, '16th', 0], [0.1875, '32nd', 1], [0.125, '32nd', 0]];
  // triplets: three in the time of two (beats per note)
  const TVALUES = [[2 / 3, 'quarter'], [1 / 3, 'eighth'], [1 / 6, '16th']];
  // Rhythm for sheet music: each beat gets the grid that fits its notes best (straight 8ths/16ths/32nds or triplets),
  // with a small cost for busier grids so a slightly loose straight rhythm is not written as triplets.
  // Grace notes (o: 'grace') are not timed: they ride on the next note.
  function quantizeSmart(notes) {
    const timed = notes.filter(n => n.o !== 'grace'), beats = new Map();
    timed.forEach(n => { [n.b, n.b + n.l].forEach((x, i) => { const k = Math.floor(x + 1e-6 - (i ? 1e-3 : 0)); if (!beats.has(k)) beats.set(k, []); beats.get(k).push(x); }); });
    const grid = new Map();
    // per beat, the plainest grid that fits: a played (transcribed) rhythm is never exactly on any grid, so the finest
    // grid always fits best; it is only used when the coarser ones clearly miss and the beat is busy enough for it
    beats.forEach((xs, k) => { const mx = g => Math.max(...xs.map(x => { const r = x - k; return Math.abs(r - Math.round(r / g) * g); })), n = new Set(xs.map(x => Math.round((x - k) * 48))).size;
      const cost = g => { let err = 0; xs.forEach(x => { const r = x - k; err += Math.abs(r - Math.round(r / g) * g); }); return mx(g) * 0.6 + err / xs.length * 0.4; };
      const g = mx(1 / 2) <= 0.06 ? 1 / 2 : mx(1 / 4) <= 0.07 ? 1 / 4 : mx(1 / 3) <= 0.06 ? 1 / 3 : n >= 4 && mx(1 / 6) <= 0.035 ? 1 / 6 : n >= 4 && mx(1 / 8) <= 0.035 ? 1 / 8 : cost(1 / 3) + 0.012 < cost(1 / 4) ? 1 / 3 : 1 / 4;
      grid.set(k, g); });
    const snap = x => { const k = Math.floor(x + 1e-6), g = grid.get(k) || 0.25, r = Math.round((x - k) / g) * g; return k + r; };
    const out = timed.map(n => { const b = snap(n.b); let e = snap(n.b + n.l); if (e <= b + 1e-6) e = b + (grid.get(Math.floor(b + 1e-6)) || 0.25); return { ...n, b, l: e - b }; });
    // graces: attached to the timed note that follows them
    notes.filter(n => n.o === 'grace').forEach(g => { const nx = out.filter(n => n.b >= snap(g.b) - 1e-6 && n.b - g.b < 1).sort((a, b) => a.b - b.b)[0]; if (nx) (nx.graces || (nx.graces = [])).push(g.p); });
    return out;
  }
  // a length that starts at beat position b: triplet values when it sits on the triplet grid, straight values otherwise
  function splitDurAt(b, l) {
    const tri = x => Math.abs(x * 3 - Math.round(x * 3)) < 1e-6 || Math.abs(x * 6 - Math.round(x * 6)) < 1e-6, str = x => Math.abs(x * 8 - Math.round(x * 8)) < 1e-6;
    if (!str(l) || !str(b - Math.floor(b + 1e-6))) if (tri(l) && tri(b - Math.floor(b + 1e-6))) {
      const out = []; let r = l, x = b;
      // whole beats inside a triplet run are written straight (a quarter), the rest as triplets
      while (r > 1e-6) { const intoBeat = x - Math.floor(x + 1e-6); if (intoBeat < 1e-6 && r >= 1 - 1e-6) { const q = splitDur(Math.floor(r + 1e-6)); out.push(...q); x += Math.floor(r + 1e-6); r -= Math.floor(r + 1e-6); continue; }
        const left = Math.min(r, 1 - intoBeat), v = TVALUES.find(t => t[0] <= left + 1e-6) || TVALUES[TVALUES.length - 1]; out.push({ beats: v[0], type: v[1], dots: 0, tup: 3 }); x += v[0]; r -= v[0]; }
      return out;
    }
    return splitDur(l);
  }
  function splitDur(l) { const out = []; let r = Math.round(l * 8) / 8; while (r > 0.0001) { const v = VALUES.find(x => x[0] <= r + 1e-6) || VALUES[VALUES.length - 1]; out.push({ beats: v[0], type: v[1], dots: v[2] }); r -= v[0]; } return out; }

  // ---------- General MIDI programs ----------
  const GM = { piano: 0, epiano: 4, harpsichord: 6, celesta: 8, glock: 9, vibes: 11, organ: 19, nylon: 24, guitar: 25, eguitar: 27, bass: 32, ebass: 33, upright: 32, synthbass: 38, violin: 40, viola: 41, cello: 42, contrabass: 43, harp: 46, timpani: 47, strings: 48, choir: 52, trumpet: 56, horn: 60, sax: 65, oboe: 68, clarinet: 71, flute: 73, synthlead: 81, synthpad: 89, warmpad: 89, bells: 14, pluck: 81 };

  return { quantizeSmart, splitDurAt, TVALUES, SHARP, FLAT, MAJOR, MINOR, pc, clamp, pcName, name, isBlack, hz, scale, inKey, snapToKey, keyName, usesFlats, rng, newSeed, hashStr, QUAL, QMAP, detectChord, chordSeq, keyFrom, chordName, chordPcs, voicing, voiceLead, diatonic, substitute, quantize, monophonic, fitRange, transposeNotes, easyShift, splitHands, finger, handPosition, splitDur, GM, mean };
})();
if (typeof self !== 'undefined' && typeof window === 'undefined') self.Theory = Theory;
