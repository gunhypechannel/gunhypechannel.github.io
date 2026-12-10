// arrange.js - the arranging engine behind Remix Lab and Piano Teacher.
// It reads a passage as melody + chord timeline + bass + groove, then writes new parts for chosen instruments:
// melody (kept or varied), counter-lines, bass styles, accompaniment figures and percussion, all fitted to each
// instrument's range. Every random choice comes from a seed, so a variation can be reproduced exactly.
'use strict';
const Arranger = (() => {
  const T = Theory, clamp = T.clamp;
  // ---------- reading the source ----------
  function readSource(seq, exact) {
    const nonDrum = seq.parts.filter(p => !Inst.isDrum(p.inst));
    const byRole = r => nonDrum.filter(p => p.role === r).flatMap(p => p.notes);
    let melody = byRole('melody'), bass = byRole('bass');
    const others = nonDrum.filter(p => p.role !== 'melody' && p.role !== 'bass').flatMap(p => p.notes);
    if (!melody.length) melody = T.monophonic(nonDrum.flatMap(p => p.notes).filter(n => n.p >= 55));
    /* exact: the singer's own timing (pushes, swing, held notes) instead of the nearest sixteenth */
    const mel0 = melody.filter(n => (n.c ?? 1) > 0.15);
    melody = cleanMelody(T.monophonic(exact ? mel0.map(n => ({ ...n })) : T.quantize(mel0, 0.25)).filter(n => n.l > 0.05), seq.key || { tonic: 0, mode: 'major' });
    const len = Math.max(seq.meter || 4, Math.ceil(seq.lengthBeats || Math.max(...seq.parts.flatMap(p => p.notes.map(n => n.b + n.l)), 4)));
    const key = seq.key || { tonic: 0, mode: 'major' }, meter = seq.meter || 4;
    // chords: given timeline or computed from all pitched notes; gaps inherit the previous chord
    let chords = (seq.chords && seq.chords.length ? seq.chords : DSP2.chordTimeline(nonDrum.flatMap(p => p.notes), len, meter >= 4 ? 2 : meter, key)).map(c => ({ ...c }));
    chords = chords.filter(c => c.b < len).sort((a, b) => a.b - b.b);
    const filled = []; let last = { root: key.tonic, quality: key.mode === 'minor' ? 'm' : '' };
    for (const c of chords) { if (c.nc) { const p = filled[filled.length - 1]; if (p) p.l += c.l; else filled.push({ b: c.b, l: c.l, root: last.root, quality: last.quality }); continue; } filled.push({ b: c.b, l: c.l, root: c.root, quality: c.quality }); last = c; }
    if (!filled.length) filled.push({ b: 0, l: len, root: last.root, quality: last.quality });
    smoothChords(filled, meter);
    filled[0].l += filled[0].b; filled[0].b = 0; const tail = filled[filled.length - 1]; tail.l = Math.max(tail.l, len - tail.b);
    // bass: given or chord roots
    if (!bass.length) bass = filled.map(c => ({ b: c.b, l: c.l, p: 36 + ((c.root - 0 + 12) % 12), v: 0.8 }));
    bass = T.monophonic(T.quantize(bass, 0.25));
    const drums = seq.parts.filter(p => Inst.isDrum(p.inst)).flatMap(p => p.notes);
    // sections (verse / chorus / break...) shape how full each part of the arrangement is
    const sections = (seq.markers || []).filter(m => m.b < len).map(m => ({ b: Math.max(0, m.b), label: m.label, lift: /hook|chorus|drop|refrain/i.test(m.label) ? 1 : /intro|outro|break|bridge|quiet/i.test(m.label) ? -1 : 0 })).sort((a, b) => a.b - b.b);
    return { melody, bass, chords: filled, others, drums, len, key, meter, bpm: seq.bpm || 120, name: seq.name || 'Song', sections };
  }
  // Clean notes in, better music out: re-detected fragments of one held note are joined, stray octave jumps are
  // put back, unsure notes outside the key are moved onto it, and crumbs too short to matter are dropped.
  function cleanMelody(mel, key) {
    const m = mel.map(n => ({ ...n })).sort((a, b) => a.b - b.b), out = [];
    for (const n of m) { const p = out[out.length - 1]; if (p && p.p === n.p && n.b - (p.b + p.l) < 0.13 && !n.o) { p.l = n.b + n.l - p.b; continue; } out.push(n); }
    for (let i = 0; i < out.length; i++) {
      const a = out[i - 1], n = out[i], z = out[i + 1]; if (!a || !z) continue;
      if (Math.abs(n.p - a.p) >= 10 && Math.abs(n.p - z.p) >= 10 && n.b - (a.b + a.l) < 1 && z.b - (n.b + n.l) < 1) { const s = n.p > a.p ? -12 : 12; if (Math.abs(n.p + s - a.p) <= 5 || Math.abs(n.p + s - z.p) <= 5) n.p += s; }
    }
    const sc = T.scale(key);
    out.forEach(n => { if (!n.o && (n.c ?? 1) < 0.5 && !sc.includes(T.pc(n.p))) n.p = T.snapToKey(n.p, key); });
    return out.filter(n => n.o || n.l >= 0.12 || (n.c ?? 1) > 0.8);
  }
  // chords that change for less than a beat are guesses between two real chords: they join their neighbour
  function smoothChords(ch, meter) {
    for (let i = ch.length - 1; i >= 1; i--) { const c = ch[i], p = ch[i - 1]; if (c.l < 1 - 1e-6 || (c.root === p.root && c.quality === p.quality)) { p.l += c.l; ch.splice(i, 1); } }
    if (ch.length > 1 && ch[0].l < 1 - 1e-6) { ch[1].b = 0; ch[1].l += ch[0].l; ch.splice(0, 1); }
  }
  const chordAt = (src, b) => src.chords.find(c => b >= c.b - 1e-6 && b < c.b + c.l) || src.chords[src.chords.length - 1];
  const tonesOf = c => T.chordPcs(c);
  const nearestPc = (p, pcs, dir = 0) => { for (let d = 0; d < 12; d++) for (const s of dir ? [dir] : [1, -1]) { const q = p + d * s; if (pcs.includes(T.pc(q))) return q; } return p; };
  const fitTo = (notes, I, shift = 0) => { const [lo, hi] = I.comfort; return T.fitRange(notes, lo, hi).map(n => { let p = n.p + shift; while (p < I.range[0]) p += 12; while (p > I.range[1]) p -= 12; return { ...n, p }; }); };
  const vel = (set, base = 0.75) => clamp(base * [0.72, 0.9, 1.1][set.energy], 0.2, 1);

  // ---------- melody ----------
  function genMelody(src, set, r, I, opts = {}) {
    let mel = src.melody.map(n => ({ ...n }));
    if (!mel.length) mel = src.chords.flatMap(c => [{ b: c.b, l: Math.min(c.l, 2), p: 72 + T.pc(c.root + (c.quality.startsWith('m') ? 3 : 4)), v: 0.7 }]);
    const keep = set.preserve / 100;
    // beginner: fewer, longer notes
    if (set.complexity === 0) { mel = T.quantize(mel, 0.5, { mono: true }).filter((n, i, a) => n.l >= 0.5 || i === a.length - 1 || a[i + 1].b - n.b >= 0.5); mel = T.monophonic(mel); }
    const out = [];
    mel.forEach((n, i) => {
      const nx = mel[i + 1], c = chordAt(src, n.b), pcs = tonesOf(c);
      let p = n.p;
      // lower preservation: some notes move to nearby chord tones (keeps the contour, changes the line)
      if (r() > keep && r() < 0.5 && !pcs.includes(T.pc(p))) p = nearestPc(p, pcs);
      if (set.creativity === 2 && r() > keep + 0.2 && n.l >= 1) p += r.pick([12, -12, 0]);
      out.push({ b: n.b, l: n.l, p, v: vel(set, n.v ?? 0.8) });
      // embellishments between notes: passing tones and turns, more with complexity and less preservation
      const room = nx ? nx.b - n.b : 0, gap = nx ? nx.p - p : 0;
      const want = (1 - keep) * (0.25 + set.complexity * 0.25) + (set.creativity - 1) * 0.08;
      if (nx && room >= 1 && n.l >= 0.75 && Math.abs(gap) >= 3 && Math.abs(gap) <= 7 && r() < want) {
        const last = out[out.length - 1]; last.l = room / 2; const step = Math.sign(gap), sc = T.scale(src.key);
        let q = p + step; while (!sc.includes(T.pc(q))) q += step;
        if (Math.abs(nx.p - q) >= 1) out.push({ b: n.b + room / 2, l: room / 2, p: q, v: vel(set, 0.65) });
      } else if (nx && room >= 1 && n.l >= 1 && set.complexity === 2 && r() < want * 0.6) {
        const last = out[out.length - 1]; last.l = room * 0.5; const sc = T.scale(src.key); let up = p + 1; while (!sc.includes(T.pc(up))) up++;
        out.push({ b: n.b + room * 0.5, l: room * 0.25, p: up, v: vel(set, 0.6) }, { b: n.b + room * 0.75, l: room * 0.25, p, v: vel(set, 0.6) });
      }
    });
    let res = fitTo(out, I, opts.octave ? opts.octave * 12 : 0);
    // legato for bowed/blown instruments: hold to the next note when the gap is small
    if (opts.legato) res = res.map((n, i) => { const nx = res[i + 1]; return nx && nx.b - (n.b + n.l) < 0.75 ? { ...n, l: nx.b - n.b } : n; });
    if (opts.detached) res = res.map(n => ({ ...n, l: Math.max(0.2, n.l * 0.85) }));
    // phrase shaping: a little louder toward the middle of each 4-bar phrase
    const ph = src.meter * 4; res.forEach(n => { const x = (n.b % ph) / ph; n.v = clamp(n.v * (0.9 + 0.2 * Math.sin(Math.PI * x)), 0.2, 1); });
    return res;
  }
  // ---------- counter-lines ----------
  function genCounter(src, set, r, I, style, melody) {
    const out = [], sc = T.scale(src.key), [lo, hi] = I.comfort;
    if (style === 'thirds') {
      melody.forEach(n => { if (n.l < 0.5) return; const c = chordAt(src, n.b), pcs = tonesOf(c); let q = n.p - 3; while (!(sc.includes(T.pc(q)) && (pcs.includes(T.pc(q)) || r() < 0.4))) q--; if (n.p - q > 9) q = n.p - 8; out.push({ b: n.b, l: n.l, p: q, v: vel(set, 0.55) }); });
      return fitTo(out, I);
    }
    if (style === 'octave') return fitTo(melody.map(n => ({ ...n, p: n.p - 12, v: n.v * 0.8 })), I);
    if (style === 'answer') {
      // fill gaps in the melody with short arpeggio fragments
      const ends = melody.map(n => n.b + n.l);
      for (let i = 0; i < melody.length; i++) { const e = ends[i], nb = melody[i + 1] ? melody[i + 1].b : src.len; if (nb - e < 1.5) continue; const c = chordAt(src, e), pcs = tonesOf(c); let base = nearestPc(Math.round((lo + hi) / 2), pcs); const steps = Math.min(4, Math.floor((nb - e) / 0.5)); for (let k = 0; k < steps; k++) { out.push({ b: e + 0.5 * k, l: 0.5, p: base, v: vel(set, 0.5) }); base = nearestPc(base + 2, pcs, 1); } }
      return fitTo(out, I);
    }
    // 'sustain': guide tones (third / seventh) held through each chord, voice-led
    let prev = Math.round((lo + hi) / 2);
    src.chords.forEach(c => { const iv = T.QMAP[c.quality] || [0, 4, 7], pcs = [iv[1], iv[iv.length - 1]].map(i => T.pc(c.root + i)); const p = nearestPc(prev, pcs); prev = clamp(p, lo, hi); out.push({ b: c.b, l: c.l, p: prev, v: vel(set, 0.5) }); });
    return fitTo(out, I);
  }
  // ---------- bass ----------
  function genBass(src, set, r, I, style) {
    const out = [], [lo, hi] = I.comfort, M = src.meter, root = c => { let p = lo + T.pc(c.root - lo); if (p > hi - 5) p -= 12; return p; };
    if (style === 'original') return fitTo(src.bass.map(n => ({ ...n, v: vel(set, 0.8) })), I);
    src.chords.forEach((c, ci) => {
      const R = root(c), F = R + 7 <= I.range[1] ? R + 7 : R - 5, end = c.b + c.l, nxt = src.chords[ci + 1];
      if (style === 'root' || style === 'pedal') { const p = style === 'pedal' ? lo + T.pc(src.key.tonic - lo) : R; for (let b = c.b; b < end - 1e-6; b += Math.min(M, end - b)) out.push({ b, l: Math.min(M, end - b), p, v: vel(set, 0.75) }); return; }
      if (style === 'rootfifth') { for (let b = c.b; b < end - 1e-6; b += M / 2) { const half = Math.round((b - c.b) / (M / 2)) % 2; out.push({ b, l: Math.min(M / 2, end - b) * 0.95, p: half ? F : R, v: vel(set, half ? 0.7 : 0.8) }); } return; }
      if (style === 'pulse8') { for (let b = c.b; b < end - 1e-6; b += 0.5) out.push({ b, l: 0.42, p: (Math.round((b - c.b) * 2) % 4 === 3 && set.complexity > 0) ? R + 12 : R, v: vel(set, (b % 1) ? 0.62 : 0.8) }); return; }
      if (style === 'arp') { const seqp = [R, F, R + 12, F]; let k = 0; for (let b = c.b; b < end - 1e-6; b += 0.5) out.push({ b, l: 0.45, p: seqp[k++ % 4], v: vel(set, 0.7) }); return; }
      if (style === 'walking') {
        const iv = T.QMAP[c.quality] || [0, 4, 7], tones = [0, iv[1], iv[2], iv[3] ?? 12].map(i => R + i);
        for (let b = c.b, k = 0; b < end - 1e-6; b += 1, k++) {
          let p = k === 0 ? R : tones[k % tones.length];
          if (b + 1 >= end - 1e-6 && nxt) { const nr = root(nxt); p = nr + (r() < 0.5 ? -1 : 1); } // chromatic approach to the next root
          else if (k > 0 && r() < 0.3) p = T.snapToKey(p + r.pick([2, -2]), src.key);
          while (p > hi) p -= 12; while (p < lo) p += 12;
          out.push({ b, l: 0.92, p, v: vel(set, k === 0 ? 0.82 : 0.7) });
        }
        return;
      }
    });
    return out;
  }
  // ---------- accompaniment ----------
  function genChords(src, set, r, I, style, opts = {}) {
    const out = [], [lo, hi] = opts.range || I.comfort, M = src.meter;
    let prev = null; const strumDt = 0.012 * src.bpm / 60; // 12 ms between strings, in beats
    const simplify = c => set.simplify || set.complexity === 0 ? { ...c, quality: c.quality.startsWith('m') && c.quality !== 'maj7' ? (c.quality === 'm7b5' ? 'dim' : 'm') : ['dim', 'aug'].includes(c.quality) ? c.quality : c.quality === 'sus4' || c.quality === 'sus2' ? c.quality : '' } : c;
    const enrich = c => set.complexity === 2 && !opts.noExt ? { ...c, quality: c.quality === '' ? (r() < 0.5 ? 'maj7' : '') : c.quality === 'm' ? 'm7' : c.quality } : c;
    src.chords.forEach(c0 => {
      const c = enrich(simplify(c0)), end = c0.b + c0.l;
      const v = T.voiceLead(c, prev, lo, Math.min(hi, lo + 19)); prev = v;
      const add = (b, l, ps, vv, spread = 0) => ps.forEach((p, i) => { if (b < end - 1e-6) out.push({ b: b + i * spread, l: Math.max(0.1, Math.min(l, end - b) - i * spread), p, v: vel(set, vv) }); });
      if (style === 'block' || style === 'pad') { for (let b = c0.b; b < end - 1e-6; b += style === 'pad' ? c0.l : Math.min(M, end - b)) add(b, style === 'pad' ? c0.l : Math.min(M, end - b), v, style === 'pad' ? 0.5 : 0.62); return; }
      if (style === 'halves') { for (let b = c0.b; b < end - 1e-6; b += M / 2) add(b, M / 2 * 0.95, v, (b - c0.b) % M ? 0.5 : 0.62); return; }
      if (style === 'broken') { // Alberti: low, high, middle, high
        const [a, b2, c2] = [v[0], v[v.length - 1], v[1]], pat = [a, b2, c2, b2];
        for (let b = c0.b, k = 0; b < end - 1e-6; b += 0.5, k++) add(b, 0.5, [pat[k % 4]], k % 4 ? 0.48 : 0.6); return; }
      if (style === 'arpUp' || style === 'arp16') { const step = style === 'arp16' || set.energy === 2 ? 0.25 : 0.5, up = v.concat(v.map(p => p + 12)).filter(p => p <= I.range[1]); for (let b = c0.b, k = 0; b < end - 1e-6; b += step, k++) add(b, step * (opts.ring ? 2.5 : 0.95), [up[k % up.length]], k % 4 ? 0.48 : 0.6); return; }
      if (style === 'strum') { // guitar strumming: down on beats, up on off-beats, energy adds sixteenths
        const voicing = T.voicing(c, Math.max(I.range[0], 40), { spread: false }).concat(T.voicing(c, 52)).filter((p, i, a) => a.indexOf(p) === i && p <= 76).sort((x, y) => x - y).slice(0, 6);
        const pattern = set.energy === 0 ? [[0, 'D']] : set.energy === 1 ? [[0, 'D'], [1, 'D'], [1.5, 'U'], [2.5, 'U'], [3, 'D'], [3.5, 'U']] : [[0, 'D'], [0.5, 'U'], [1, 'D'], [1.5, 'U'], [2, 'D'], [2.5, 'U'], [3, 'D'], [3.5, 'U']];
        for (let bar = c0.b; bar < end - 1e-6; bar += M) pattern.forEach(([o, d]) => { const b = bar + o * M / 4; if (b >= end - 1e-6) return; const ps = d === 'D' ? voicing : voicing.slice().reverse().slice(0, 4); add(b, d === 'D' ? 1 : 0.5, ps, d === 'D' ? 0.62 : 0.48, strumDt); });
        return; }
      if (style === 'jazz') { // rootless shell voicings on a Charleston-like rhythm
        const iv = T.QMAP[c.quality.length ? (c.quality === '' ? 'maj7' : c.quality) : 'maj7'] || [0, 4, 7, 11], shell = [iv[1], iv[iv.length - 1], 14].map(i => c.root + i);
        let vv = T.fitRange(shell.map(p => ({ p })), lo, Math.min(hi, lo + 14)).map(n => n.p).sort((a, b) => a - b);
        for (let bar = c0.b; bar < end - 1e-6; bar += M) [[0, 1.2], [1.5, 0.6], [3.5, 0.4]].forEach(([o, l], i) => { if (r() < 0.25 && i) return; add(bar + o, l, vv, i ? 0.5 : 0.58); });
        return; }
      if (style === 'pulse') { for (let b = c0.b; b < end - 1e-6; b += 0.5) add(b, 0.4, v, (b % 1) ? 0.45 : 0.55); return; }
      if (style === 'waltz') { for (let b = c0.b; b < end - 1e-6; b += 1) { const k = Math.round(b - c0.b) % M; if (k) add(b, 0.9, v, 0.45); } return; }
    });
    return out;
  }
  // piano left hand: bass note + figure in one hand
  function genLeftHand(src, set, r, style) {
    const out = [], M = src.meter;
    src.chords.forEach(c => {
      const R = 36 + T.pc(c.root - 36) < 41 ? 36 + T.pc(c.root - 36) + 12 : 36 + T.pc(c.root - 36), end = c.b + c.l, v = T.voicing(c, R).filter(p => p - R <= 16);
      if (style === 'roots') { for (let b = c.b; b < end - 1e-6; b += M) out.push({ b, l: Math.min(M, end - b), p: R, v: vel(set, 0.6) }); }
      else if (style === 'rootfifth') { for (let b = c.b; b < end - 1e-6; b += M) { out.push({ b, l: Math.min(M, end - b), p: R, v: vel(set, 0.6) }); if (b + M / 2 < end - 1e-6) out.push({ b: b + M / 2, l: Math.min(M / 2, end - b - M / 2), p: R + 7, v: vel(set, 0.5) }); } }
      else if (style === 'block') { for (let b = c.b; b < end - 1e-6; b += M) v.forEach(p => out.push({ b, l: Math.min(M, end - b), p, v: vel(set, 0.55) })); }
      else { // broken: root-fifth-tenth pattern in eighths
        const pat = [R, R + 7, v[1] + 12 <= R + 16 ? v[1] + 12 : v[1], R + 7];
        for (let b = c.b, k = 0; b < end - 1e-6; b += 0.5, k++) out.push({ b, l: 0.5 * (k % 4 === 0 ? 2 : 1), p: pat[k % 4], v: vel(set, k % 4 ? 0.45 : 0.58) });
      }
    });
    return out;
  }
  // ---------- percussion ----------
  function genDrums(src, set, r, style) {
    const out = [], M = src.meter, swing = style === 'brush' ? 1 / 6 : 0, hit = (b, p, v) => out.push({ b, l: 0.25, p, v: clamp(vel(set, v) * (0.92 + r() * 0.16), 0.15, 1) });
    const origKicks = src.drums.filter(n => n.p === 36).map(n => n.b);
    for (let bar = 0; bar < src.len - 1e-6; bar += M) {
      const fill = (bar / M) % 4 === 3 && set.energy > 0;
      if (style === 'soft') { hit(bar, 36, 0.6); if (M >= 4) hit(bar + 2.5, 36, 0.4); for (let k = 0; k < M * 2; k++) hit(bar + k / 2, 70, k % 2 ? 0.35 : 0.5); hit(bar + (M >= 4 ? 2 : 1), 37, 0.45); }
      if (style === 'pop') {
        const kicks = set.preserve > 60 && origKicks.length ? origKicks.filter(b => b >= bar && b < bar + M) : [bar, bar + 2.5, ...(set.energy === 2 ? [bar + 3.75] : [])];
        kicks.forEach(b => hit(b, 36, 0.8)); [1, 3].filter(x => x < M).forEach(x => hit(bar + x, 38, 0.8));
        const step = set.energy === 2 ? 0.25 : 0.5; for (let b = 0; b < M; b += step) hit(bar + b, 42, b % 1 ? 0.45 : 0.6);
        if (fill) [3, 3.25, 3.5, 3.75].forEach((x, i) => hit(bar + x, [50, 48, 45, 41][i], 0.7));
        if ((bar / M) % 8 === 0) hit(bar, 49, 0.7);
      }
      if (style === 'brush') { for (let k = 0; k < M; k++) { hit(bar + k, 51, 0.5); if (k % 2) hit(bar + k + 0.5 + swing, 51, 0.38); } [1, 3].filter(x => x < M).forEach(x => hit(bar + x, 38, 0.45)); hit(bar, 36, 0.32); hit(bar + 1, 44, 0.3); hit(bar + 3, 44, 0.3); }
      if (style === 'electro') { [0, 2].forEach(x => hit(bar + x, 36, 0.9)); [1, 3].forEach(x => hit(bar + x, 38, 0.85)); for (let b = 0; b < M; b += set.energy === 2 ? 0.25 : 0.5) hit(bar + b, 42, b % 1 ? 0.4 : 0.55); if (set.energy === 2) hit(bar + 1.5, 36, 0.6); if ((bar / M) % 4 === 0) hit(bar, 49, 0.6); }
      if (style === 'house') { for (let k = 0; k < M; k++) hit(bar + k, 36, 0.9); [1, 3].filter(x => x < M).forEach(x => hit(bar + x, 39, 0.75)); for (let k = 0; k < M; k++) { hit(bar + k + 0.5, 46, 0.55); if (set.energy === 2) { hit(bar + k + 0.25, 42, 0.35); hit(bar + k + 0.75, 42, 0.35); } } if ((bar / M) % 4 === 0) hit(bar, 49, 0.7); if (fill) [3, 3.25, 3.5, 3.75].forEach(x => hit(bar + x, 38, 0.45 + (x - 3))); }
      if (style === 'folk') { hit(bar, 36, 0.7); if (M >= 4) { hit(bar + 1.5, 36, 0.45); hit(bar + 2, 41, 0.55); hit(bar + 3, 45, 0.4); hit(bar + 3.5, 45, 0.35); } for (let k = 0; k < M; k++) hit(bar + k + 0.5, 70, 0.35); }
      if (style === 'cine') { hit(bar, 36, 0.85); if ((bar / M) % 2 === 0) hit(bar, 49, 0.55); if (set.energy > 0) [M - 1, M - 0.5].forEach(x => hit(bar + x, 45, 0.6)); if (fill) for (let x = 0; x < M; x += 0.25) hit(bar + x, 48, 0.25 + x / M * 0.6); }
    }
    return out.filter(n => n.b < src.len);
  }
  // ---------- templates ----------
  const TEMPLATES = [
    { id: 'solo-piano', name: 'Solo piano', styles: ['classical', 'acoustic', 'ambient', 'pop'], desc: 'The whole song on one piano: melody in the right hand, accompaniment in the left.', make: (src, s, r) => [P('melody', 'Piano right hand', 'piano', genMelody(src, s, r, Inst.BY.piano, {}), { hand: 'R' }), P('chords', 'Piano left hand', 'piano', genLeftHand(src, s, r, s.energy === 0 ? 'block' : s.energy === 1 ? 'broken' : 'broken'), { hand: 'L', vol: -3 })] },
    { id: 'piano-violin', name: 'Piano & violin duet', styles: ['classical', 'cinematic', 'acoustic'], desc: 'Violin sings the melody; piano carries the harmony and bass underneath.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.violin, { legato: true }); return [P('melody', 'Violin', 'violin', mel, { pan: -0.2, verb: 0.3 }), P('chords', 'Piano', 'piano', genChords(src, s, r, Inst.BY.piano, s.energy === 2 ? 'arpUp' : 'broken', { range: [52, 72] }), { vol: -4, pan: 0.15 }), P('bass', 'Piano bass', 'piano', genBass(src, s, r, { ...Inst.BY.piano, comfort: [36, 50] }, 'root'), { vol: -4, pan: 0.15 })]; } },
    { id: 'piano-cello', name: 'Piano & cello', styles: ['classical', 'cinematic'], desc: 'Piano plays melody and harmony; the cello sings a warm bass line with answers in the gaps.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.piano, {}); return [P('melody', 'Piano melody', 'piano', mel), P('chords', 'Piano chords', 'piano', genChords(src, s, r, Inst.BY.piano, 'halves', { range: [55, 70] }), { vol: -6 }), P('bass', 'Cello', 'cello', genBass(src, s, r, Inst.BY.cello, s.complexity === 2 ? 'walking' : 'rootfifth').map(n => ({ ...n, l: n.l * 1.0 })), { pan: 0.25, verb: 0.3 }), ...(s.complexity > 0 ? [P('counter', 'Cello answers', 'cello', genCounter(src, s, r, Inst.BY.cello, 'answer', mel), { vol: -6, pan: 0.25 })] : [])]; } },
    { id: 'guitar-piano', name: 'Acoustic guitar & piano', styles: ['acoustic', 'pop', 'folk'], desc: 'Strummed guitar chords with the melody on piano.', make: (src, s, r) => [P('melody', 'Piano', 'piano', genMelody(src, s, r, Inst.BY.piano, { octave: 0 }), { pan: 0.15 }), P('chords', 'Acoustic guitar', r() < 0.5 ? 'guitar' : 'nylon', genChords(src, s, r, Inst.BY.guitar, 'strum'), { vol: -3, pan: -0.25 }), P('bass', 'Bass', 'upright', genBass(src, s, r, Inst.BY.upright, 'rootfifth'), { vol: -5 })] },
    { id: 'cinematic', name: 'Cinematic strings', styles: ['cinematic', 'classical'], desc: 'Violins on the melody, ensemble pads, cellos and basses, horns and percussion for weight.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.violin, { legato: true }); const t = [P('melody', 'Violins', 'strings', mel.map(n => ({ ...n, p: n.p })), { verb: 0.45, pan: -0.15 }), P('pad', 'Violas & strings', 'strings', genChords(src, s, r, Inst.BY.strings, 'pad', { range: [55, 72] }), { vol: -8, verb: 0.45 }), P('bass', 'Cellos', 'cello', genBass(src, s, r, Inst.BY.cello, 'root'), { vol: -3, pan: 0.2, verb: 0.4 }), P('bass2', 'Basses', 'contrabass', genBass(src, s, r, Inst.BY.contrabass, s.energy === 2 ? 'rootfifth' : 'root'), { vol: -6, pan: 0.3, verb: 0.4 })]; if (s.complexity > 0) t.push(P('counter', 'Horns', 'horn', genCounter(src, s, r, Inst.BY.horn, 'sustain', mel), { vol: -8, pan: 0.1, verb: 0.45 })); if (s.energy > 0) t.push(P('drums', 'Percussion', 'kit-cine', genDrums(src, s, r, 'cine'), { vol: -8, verb: 0.3 })); if (s.complexity === 2) t.push(P('arp', 'Harp', 'harp', genChords(src, s, r, Inst.BY.harp, 'arpUp', { range: [55, 79], ring: true }), { vol: -10, pan: -0.3, verb: 0.45 })); return t; } },
    { id: 'synthwave', name: 'Synthwave', styles: ['electronic', 'pop'], desc: 'Retro synth lead, pulsing bass, arpeggios and a gated electronic kit.', make: (src, s, r) => [P('melody', 'Synth lead', 'synthlead', genMelody(src, s, r, Inst.BY.synthlead, {}), { verb: 0.35 }), P('pad', 'Synth pad', 'synthpad', genChords(src, s, r, Inst.BY.synthpad, 'pad', { range: [52, 70] }), { vol: -9, verb: 0.4 }), P('bass', 'Synth bass', 'synthbass', genBass(src, s, r, Inst.BY.synthbass, 'pulse8'), { vol: -4 }), P('arp', 'Arpeggio', 'pluck', genChords(src, s, r, Inst.BY.pluck, 'arp16', { range: [60, 79] }), { vol: -10, pan: 0.3, verb: 0.35 }), P('drums', 'Electronic drums', 'kit-electro', genDrums(src, s, r, 'electro'), { vol: -5 })] },
    { id: 'jazz-trio', name: 'Jazz piano trio', styles: ['jazz'], desc: 'Piano melody with shell-voiced comping, walking upright bass and brushes.', make: (src, s, r) => { const s2 = { ...s, complexity: Math.max(1, s.complexity) }; const swing = n => ({ ...n, b: (n.b % 1 >= 0.49 && n.b % 1 <= 0.51) ? n.b + 1 / 6 : n.b }); return [P('melody', 'Piano melody', 'piano', genMelody(src, s2, r, Inst.BY.piano, {}).map(swing), { pan: -0.1 }), P('chords', 'Piano comping', 'piano', genChords(src, { ...s2, complexity: 2 }, r, Inst.BY.piano, 'jazz', { range: [50, 66] }), { vol: -6, pan: -0.1 }), P('bass', 'Upright bass', 'upright', genBass(src, s2, r, Inst.BY.upright, 'walking'), { vol: -2, pan: 0.2 }), P('drums', 'Brushes', 'kit-brush', genDrums(src, s2, r, 'brush'), { vol: -8, pan: 0.1 })]; } },
    { id: 'ambient-piano', name: 'Ambient piano', styles: ['ambient', 'cinematic'], desc: 'Spacious piano over a soft pad, with bell echoes answering the melody.', make: (src, s, r) => { const s2 = { ...s, complexity: Math.min(1, s.complexity) }; const mel = genMelody(src, s2, r, Inst.BY.piano, { octave: 0 }); return [P('melody', 'Piano', 'piano', mel, { verb: 0.55 }), P('pad', r() < 0.5 ? 'Choir pad' : 'Warm pad', r() < 0.5 ? 'choir' : 'synthpad', genChords(src, s2, r, Inst.BY.synthpad, 'pad', { range: [48, 67] }), { vol: -11, verb: 0.6 }), P('bass', 'Low piano', 'piano', genBass(src, s2, r, { ...Inst.BY.piano, comfort: [33, 47] }, s.energy === 0 ? 'pedal' : 'root'), { vol: -7, verb: 0.5 }), P('counter', 'Bells', r() < 0.5 ? 'celesta' : 'bells', genCounter(src, s2, r, Inst.BY.celesta, 'answer', mel), { vol: -12, pan: 0.35, verb: 0.65 })]; } },
    { id: 'solo-violin', name: 'Solo violin', styles: ['classical', 'ambient'], desc: 'A single violin with occasional double stops on long notes.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.violin, { legato: true }); const t = [P('melody', 'Violin', 'violin', mel, { verb: 0.4 })]; if (s.complexity > 0) t.push(P('counter', 'Violin double stops', 'violin', genCounter(src, s, r, Inst.BY.violin, 'thirds', mel).filter((n, i) => i % 2 === 0 || s.complexity === 2), { vol: -6, verb: 0.4 })); return t; } },
    { id: 'piano-perc', name: 'Piano with soft percussion', styles: ['pop', 'acoustic', 'jazz'], desc: 'Piano melody and chords over gentle shaker, rim and kick.', make: (src, s, r) => [P('melody', 'Piano right hand', 'piano', genMelody(src, s, r, Inst.BY.piano, {}), { hand: 'R' }), P('chords', 'Piano left hand', 'piano', genLeftHand(src, s, r, s.energy === 2 ? 'broken' : 'rootfifth'), { hand: 'L', vol: -3 }), P('drums', 'Soft percussion', 'kit-soft', genDrums(src, s, r, 'soft'), { vol: -9 })] },
    { id: 'acoustic-band', name: 'Acoustic band', styles: ['acoustic', 'pop', 'folk'], desc: 'Flute melody, strummed guitar, electric bass and a light kit.', make: (src, s, r) => [P('melody', 'Flute', 'flute', genMelody(src, s, r, Inst.BY.flute, { legato: true }), { pan: 0.1, verb: 0.3 }), P('chords', 'Acoustic guitar', 'guitar', genChords(src, s, r, Inst.BY.guitar, 'strum'), { vol: -4, pan: -0.3 }), P('bass', 'Electric bass', 'ebass', genBass(src, s, r, Inst.BY.ebass, set2(s) ? 'rootfifth' : 'root'), { vol: -3 }), P('drums', 'Drum kit', 'kit-pop', genDrums(src, s, r, 'pop'), { vol: -7 })] },
    { id: 'winds', name: 'Woodwinds & harp', styles: ['classical', 'ambient', 'folk'], desc: 'Flute melody, clarinet harmony, horn pad and harp arpeggios.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.flute, { legato: true }); return [P('melody', 'Flute', 'flute', mel, { pan: -0.15, verb: 0.4 }), P('counter', 'Clarinet', 'clarinet', genCounter(src, s, r, Inst.BY.clarinet, s.complexity === 2 ? 'answer' : 'thirds', mel), { vol: -5, pan: 0.2, verb: 0.4 }), P('pad', 'French horn', 'horn', genCounter(src, s, r, Inst.BY.horn, 'sustain', mel), { vol: -9, verb: 0.45 }), P('chords', 'Harp', 'harp', genChords(src, s, r, Inst.BY.harp, 'arpUp', { range: [48, 76], ring: true }), { vol: -6, pan: 0.3, verb: 0.4 }), P('bass', 'Cello', 'cello', genBass(src, s, r, Inst.BY.cello, 'root'), { vol: -7, verb: 0.4 })]; } },
    { id: 'lofi', name: 'Lo-fi keys', styles: ['jazz', 'electronic', 'ambient'], desc: 'Electric piano with jazzy voicings, a soft pluck lead, round bass and lazy drums.', make: (src, s, r) => { const sw = n => ({ ...n, b: (n.b % 1 >= 0.49 && n.b % 1 <= 0.51) ? n.b + 0.12 : n.b }); return [P('melody', 'Pluck lead', 'pluck', genMelody(src, s, r, Inst.BY.pluck, {}).map(sw), { verb: 0.35 }), P('chords', 'Electric piano', 'epiano', genChords(src, { ...s, complexity: 2 }, r, Inst.BY.epiano, 'jazz', { range: [50, 68] }).map(sw), { vol: -4, verb: 0.3 }), P('bass', 'Bass', 'ebass', genBass(src, s, r, Inst.BY.ebass, 'root'), { vol: -3 }), P('drums', 'Drums', 'kit-soft', genDrums(src, s, r, 'pop').map(sw), { vol: -7 })]; } },
    { id: 'celtic-flute', name: 'Celtic flute', styles: ['folk', 'cinematic', 'ambient', 'acoustic'], desc: 'Flute melody with its ornaments over harp, a low string drone, fingerpicked guitar and a soft frame drum.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.flute, { legato: true }); const t = [P('melody', 'Flute', 'flute', mel, { verb: 0.45, pan: -0.1 }), P('chords', 'Harp', 'harp', genChords(src, s, r, Inst.BY.harp, 'arpUp', { range: [48, 76], ring: true }), { vol: -6, pan: 0.25, verb: 0.45 }), P('bass', 'Low strings drone', 'cello', genBass(src, s, r, Inst.BY.cello, s.energy === 2 ? 'root' : 'pedal'), { vol: -8, verb: 0.5 })]; if (s.complexity > 0) t.push(P('counter', 'Nylon guitar', 'nylon', genChords(src, s, r, Inst.BY.nylon, 'broken', { range: [45, 64] }), { vol: -8, pan: -0.3, verb: 0.35 })); if (s.energy > 0) t.push(P('drums', 'Frame drum', 'kit-soft', genDrums(src, s, r, 'folk'), { vol: -9, verb: 0.3 })); return t; } },
    { id: 'edm', name: 'EDM', styles: ['electronic', 'edm', 'pop'], desc: 'Bright synth lead, pumping chords, octave bass and a four-on-the-floor kick with risers into the chorus.', make: (src, s, r) => { const pump = genChords(src, s, r, Inst.BY.synthpad, 'pulse', { range: [55, 72] }).map(n => ({ ...n, v: (n.b % 1) > 0.25 ? clamp(n.v * 1.25, 0.2, 1) : n.v * 0.45 })); return [P('melody', 'Synth lead', 'synthlead', genMelody(src, s, r, Inst.BY.synthlead, {}), { verb: 0.3 }), P('pad', 'Pumping chords', 'synthpad', pump, { vol: -7, verb: 0.3 }), P('bass', 'Octave bass', 'synthbass', genBass(src, s, r, Inst.BY.synthbass, 'pulse8'), { vol: -3 }), P('arp', 'Pluck arpeggio', 'pluck', genChords(src, s, r, Inst.BY.pluck, 'arp16', { range: [62, 82] }), { vol: -11, pan: 0.25, verb: 0.35 }), P('drums', 'House drums', 'kit-electro', genDrums(src, s, r, 'house'), { vol: -4 })]; } },
    /* game music: the sound chips of the NES/Game Boy, the GBA, and SNES-era orchestral; plus an epic battle setup */
    { id: 'nes', name: '8-bit (NES)', styles: ['chiptune', 'game'], desc: 'Two pulse channels (melody and fast arpeggios), the triangle on bass and noise-channel drums.', make: (src, s, r) => [P('melody', 'Pulse 1', 'pulse', genMelody(src, s, r, Inst.BY.pulse, {}), { verb: 0.08 }), P('arp', 'Pulse 2', 'pulse25', genChords(src, s, r, Inst.BY.pulse25, 'arp16', { range: [57, 76] }), { vol: -9, verb: 0.05 }), P('bass', 'Triangle', 'triangle', genBass(src, s, r, Inst.BY.triangle, 'pulse8'), { vol: -2 }), P('drums', 'Noise channel', 'kit-chip', genDrums(src, s, r, 'electro'), { vol: -6 })] },
    { id: 'gameboy', name: 'Game Boy / GBA', styles: ['chiptune', 'game'], desc: 'Pulse lead with a wave-channel counter-line, wave bass and chip drums, the handheld sound.', make: (src, s, r) => { const mel = genMelody(src, s, r, Inst.BY.pulse, {}); return [P('melody', 'Pulse lead', 'pulse', mel, { verb: 0.15 }), P('counter', 'Wave channel', 'wave', genCounter(src, s, r, Inst.BY.wave, 'answer', mel), { vol: -7, pan: -0.25, verb: 0.15 }), P('chords', 'Pulse chords', 'pulse25', genChords(src, s, r, Inst.BY.pulse25, 'pulse', { range: [55, 72] }), { vol: -12, pan: 0.25 }), P('bass', 'Wave bass', 'wave', genBass(src, s, r, Inst.BY.wave, 'root'), { vol: -3 }), P('drums', 'Chip drums', 'kit-chip', genDrums(src, s, r, 'pop'), { vol: -7 })]; } },
    { id: 'snes', name: '16-bit adventure', styles: ['chiptune', 'game', 'cinematic'], desc: 'SNES-style brass lead over string pads, harp arpeggios, slap bass and an orchestral kit.', make: (src, s, r) => [P('melody', '16-bit brass', 'snesbrass', genMelody(src, s, r, Inst.BY.snesbrass, { legato: true }), { verb: 0.4 }), P('pad', 'Strings', 'strings', genChords(src, s, r, Inst.BY.strings, 'pad', { range: [50, 72] }), { vol: -10, verb: 0.45 }), P('arp', 'Harp', 'harp', genChords(src, s, r, Inst.BY.harp, 'arp16', { range: [55, 79] }), { vol: -12, pan: 0.3, verb: 0.4 }), P('bass', 'Bass', 'synthbass', genBass(src, s, r, Inst.BY.synthbass, 'root'), { vol: -5 }), P('drums', 'Orchestral kit', 'kit-cine', genDrums(src, s, r, 'pop'), { vol: -8 })] },
    { id: 'battle', name: 'Epic battle', styles: ['game', 'cinematic'], desc: 'Brass on the theme, driving string ostinato, low strings, choir and big cinematic drums: boss-fight music.', make: (src, s, r) => { const s2 = { ...s, energy: 2 }; return [P('melody', 'Brass', 'brass', genMelody(src, s2, r, Inst.BY.brass, { legato: true }), { verb: 0.35 }), P('arp', 'String ostinato', 'strings', genChords(src, s2, r, Inst.BY.strings, 'arp16', { range: [55, 74] }), { vol: -8, verb: 0.3 }), P('pad', 'Choir', 'choir', genChords(src, s2, r, Inst.BY.choir, 'pad', { range: [52, 72] }), { vol: -12, verb: 0.5 }), P('bass', 'Low strings', 'cello', genBass(src, s2, r, Inst.BY.cello, 'pulse8'), { vol: -4 }), P('timp', 'Timpani', 'timpani', genBass(src, s2, r, Inst.BY.timpani, 'root'), { vol: -8 }), P('drums', 'Battle drums', 'kit-cine', genDrums(src, s2, r, 'pop'), { vol: -4 })]; } },
    { id: 'piano-guitar-duet', name: 'Nylon guitar & strings', styles: ['acoustic', 'classical', 'cinematic', 'folk'], desc: 'Fingerpicked nylon guitar with the melody on strings.', make: (src, s, r) => [P('melody', 'Strings', 'strings', genMelody(src, s, r, Inst.BY.strings, { legato: true }), { verb: 0.45, pan: 0.15 }), P('chords', 'Nylon guitar', 'nylon', genChords(src, s, r, Inst.BY.nylon, 'arpUp', { range: [45, 69], ring: true }), { vol: -3, pan: -0.25 }), P('bass', 'Cello', 'cello', genBass(src, s, r, Inst.BY.cello, 'root'), { vol: -7, verb: 0.4 })] }
  ];
  function set2(s) { return s.energy > 0; }
  const ROLE_DEF = { melody: { vol: 0, verb: 0.25 }, counter: { vol: -5, verb: 0.3 }, chords: { vol: -4, verb: 0.25 }, pad: { vol: -9, verb: 0.4 }, bass: { vol: -3, verb: 0.15 }, bass2: { vol: -6, verb: 0.2 }, arp: { vol: -8, verb: 0.35 }, drums: { vol: -6, verb: 0.12 } };
  function P(role, name, inst, notes, o = {}) { const d = ROLE_DEF[role] || { vol: -4, verb: 0.25 }; return { id: role, role, name, inst, notes, vol: o.vol ?? d.vol, pan: o.pan ?? 0, verb: o.verb ?? d.verb, hand: o.hand, mute: false, solo: false, octave: 0, color: Inst.info(inst).color }; }

  // ---------- instrument randomisation ----------
  const SWAP = { piano: ['epiano', 'harp', 'marimba', 'harpsichord'], violin: ['flute', 'viola', 'clarinet', 'synthlead'], viola: ['clarinet', 'horn', 'violin'], cello: ['viola', 'horn', 'upright'], contrabass: ['upright', 'cello'], strings: ['choir', 'synthpad', 'organ'], guitar: ['nylon', 'harp', 'eguitar'], nylon: ['guitar', 'harp'], flute: ['violin', 'clarinet', 'synthlead'], clarinet: ['flute', 'viola', 'horn'], horn: ['cello', 'clarinet', 'strings'], synthlead: ['flute', 'pluck', 'violin'], synthpad: ['strings', 'choir', 'organ'], pluck: ['harp', 'marimba', 'celesta'], synthbass: ['ebass', 'upright'], ebass: ['upright', 'synthbass'], upright: ['ebass', 'contrabass'], epiano: ['piano', 'organ', 'marimba'], celesta: ['bells', 'marimba', 'harp'], bells: ['celesta', 'marimba'], choir: ['strings', 'synthpad'], harp: ['nylon', 'piano', 'celesta'], organ: ['epiano', 'strings'], marimba: ['harp', 'celesta'], harpsichord: ['piano', 'harp'] };
  function randomize(tracks, amount, r) {
    tracks.forEach(t => { if (Inst.isDrum(t.inst) || r() * 100 >= (t.role === 'melody' ? amount - 35 : amount)) return; const opts = SWAP[t.inst]; if (!opts) return; let pick = r.pick(opts); if (amount > 70 && r() < 0.3) { const pool = Inst.LIST.filter(I => !I.drums && I.roles.includes(t.role === 'chords' || t.role === 'pad' ? 'chords' : t.role === 'bass' || t.role === 'bass2' ? 'bass' : 'melody')); pick = r.pick(pool).id; } const I = Inst.BY[pick]; t.inst = pick; t.color = I.color; t.name = t.name.replace(/^[^(]+/, I.name + (t.hand ? ` (${t.hand === 'R' ? 'right hand' : 'left hand'})` : '')).trim(); t.notes = fitTo(t.notes, I); });
  }
  // humanise: tiny timing and velocity variation
  function humanize(tracks, r, amt = 1) { tracks.forEach(t => t.notes.forEach(n => { n.dt = Inst.isDrum(t.inst) ? (r() - 0.5) * 0.008 * amt : (r() - 0.5) * 0.012 * amt; n.v = clamp((n.v ?? 0.7) + (r() - 0.5) * 0.08 * amt, 0.15, 1); n.b = +n.b.toFixed(4); n.l = +Math.max(0.05, n.l).toFixed(4); })); }

  // ---------- public: variations ----------
  const STYLES = ['any', 'game', 'chiptune', 'classical', 'jazz', 'cinematic', 'acoustic', 'folk', 'ambient', 'electronic', 'edm', 'pop'];
  function variations(seq, set, n = 4) {
    set = { preserve: 85, random: 20, creativity: 1, complexity: 1, energy: 1, style: 'any', seed: 1, ...set };
    /* faithful: the tune note for note in its own timing; only instruments, chords voicing and drums change. More
       arrangements are tried than asked for and any that lose the tune (under 90% of its notes) are left out */
    if (set.faithful) { set = { ...set, preserve: 100, creativity: 0, complexity: Math.max(1, set.complexity) }; const src = readSource(seq, true), all = pickTemplates(set, n * 3).map((tpl, i) => build(src, tpl, { ...set, seed: (set.seed * 31 + i * 7919) >>> 0 }, seq));
      all.forEach(v => { v.match = melodyKept(v, seq, true); v.faithful = true; }); const good = all.filter(v => v.match == null || v.match >= 90), rest = all.filter(v => !good.includes(v)).sort((a, b) => b.match - a.match);
      return good.concat(rest).slice(0, n); }
    const src = readSource(seq);
    return pickTemplates(set, n).map((tpl, i) => { const v = build(src, tpl, { ...set, seed: (set.seed * 31 + i * 7919) >>> 0 }, seq); v.match = melodyKept(v, seq); return v; });
  }
  function pickTemplates(set, n) {
    const r0 = T.rng(set.seed);
    const pool = r0.shuffle(TEMPLATES.filter(t => set.style === 'any' || t.styles.includes(set.style)));
    // more versions than the style has: the nearest styles fill in before anything else (folk asks for acoustic before EDM)
    const NEAR = { classical: ['cinematic', 'acoustic'], jazz: ['acoustic', 'pop'], cinematic: ['classical', 'ambient'], acoustic: ['folk', 'pop', 'classical'], folk: ['acoustic', 'cinematic', 'classical'], ambient: ['cinematic', 'electronic'], electronic: ['edm', 'pop', 'ambient'], edm: ['electronic', 'pop'], pop: ['acoustic', 'electronic'] };
    const near = r0.shuffle(TEMPLATES.filter(t => !pool.includes(t) && (NEAR[set.style] || []).some(s => t.styles.includes(s))));
    const all = pool.concat(near, r0.shuffle(TEMPLATES.filter(t => !pool.includes(t) && !near.includes(t)))); while (all.length < n) all.push(...all.slice(0, n - all.length));
    return all.slice(0, n);
  }
  function build(src, tpl, set, seq) {
    const r = T.rng(set.seed);
    let src2 = src;
    if (set.creativity === 2 || (set.creativity === 1 && set.preserve < 60)) { const lvl = set.creativity === 2 ? 3 : 1; src2 = { ...src, chords: src.chords.map((c, i) => r() < (set.creativity === 2 ? 0.35 : 0.15) && i % 2 === 1 ? { ...T.substitute(c, src.key, r, lvl), b: c.b, l: c.l } : c) }; }
    const tracks = tpl.make(src2, set, r);
    if (set.random > 0) randomize(tracks, set.random, r);
    tracks.forEach(t => { t.notes = t.notes.filter(n => n.b < src.len && n.l > 0.02); if (t.hand) t.notes.forEach(n => n.hand = t.hand); });
    shapeSections(src, tracks, set);
    humanize(tracks, r, set.complexity === 0 ? 0.4 : 1);
    return pack(src, tpl.id, tpl.name, tpl.desc, tracks, set, seq);
  }
  // verses steady, choruses fuller and brighter, intros / breaks / outros thinned out; a fill and a crash mark
  // each change into a bigger section
  function shapeSections(src, tracks, set) {
    const S = src.sections; if (!S || !S.length) return;
    const liftAt = b => { let l = 0; for (const s of S) { if (s.b <= b + 1e-6) l = s.lift; else break; } return l; };
    tracks.forEach(t => {
      const drum = Inst.isDrum(t.inst), extra = ['arp', 'counter', 'drums'].includes(t.role) || drum;
      t.notes = t.notes.filter(n => !(extra && liftAt(n.b) < 0 && set.energy < 2 && t.role !== 'melody'));
      t.notes.forEach(n => { const l = liftAt(n.b); n.v = clamp(n.v * (l > 0 ? 1.12 : l < 0 ? 0.82 : 1), 0.15, 1); });
    });
    const dr = tracks.find(t => Inst.isDrum(t.inst)); if (!dr) return;
    S.forEach((s, i) => { if (!i || s.lift < (S[i - 1].lift)) return; const b = s.b; if (b < 1 || b >= src.len) return;
      dr.notes = dr.notes.filter(n => !(n.b >= b - 1 && n.b < b)); [0, 0.25, 0.5, 0.75].forEach((x, k) => dr.notes.push({ b: b - 1 + x, l: 0.25, p: [50, 48, 45, 41][k], v: 0.55 + k * 0.1 }));
      dr.notes.push({ b, l: 1, p: 49, v: 0.8 }); });
    dr.notes.sort((a, b) => a.b - b.b);
  }
  // how much of the original tune survived: share of source melody notes whose pitch (any octave) sounds in the new
  // melody part when they start (the auto-check on each variation)
  function melodyKept(v, seq, exact) {
    const src = readSource(seq, exact), mel = v.parts.filter(p => p.role === 'melody' && !p.mute).flatMap(p => p.notes); if (!src.melody.length || !mel.length) return null;
    let ok = 0; src.melody.forEach(n => { if (mel.some(m => m.b <= n.b + 0.26 && m.b + m.l > n.b - 0.01 && T.pc(m.p) === T.pc(n.p))) ok++; });
    return Math.round(ok / src.melody.length * 100);
  }
  // a new take of the same style, keeping the parts you locked exactly as they are
  // a new take must sound different: the templates write their parts the same way each time, so every unlocked
  // accompaniment part is re-played with another pattern over the same chords (arpeggios, pulses, syncopation; bass
  // lines; drum feels), picked from the take's seed. The melody (unless locked) gets the template's fresh pass.
  function varyTake(src, tracks, r) {
    const M = src.meter;
    tracks.forEach(t => {
      if (t.role === 'melody' || !t.notes.length) return;
      if (Inst.isDrum(t.inst)) {
        const feel = r.pick(['busy', 'sparse', 'ghosts', 'open']), hats = [42, 44, 46], out = [];
        t.notes.forEach(n => { if (hats.includes(n.p)) { if (feel === 'sparse' && Math.abs(n.b - Math.round(n.b)) > 0.01) return; out.push(n); if (feel === 'busy' && n.l <= 0.6) out.push({ ...n, b: n.b + 0.25, v: (n.v ?? 0.6) * 0.6 }); if (feel === 'open' && Math.abs(n.b % M - (M - 0.5)) < 0.01) out[out.length - 1] = { ...n, p: 46 }; } else { out.push(n); if (feel === 'ghosts' && (n.p === 38 || n.p === 40) && r() < 0.7) out.push({ ...n, b: n.b - 0.25, v: (n.v ?? 0.7) * 0.35 }); } });
        t.notes = out.filter(n => n.b >= 0 && n.b < src.len); return;
      }
      const pats = r.shuffle(t.role === 'bass' ? ['rootFifth', 'octaves', 'dotted', 'walk'] : ['arpUp', 'arpDown', 'pulse', 'syncop', 'halves']), key = ns => ns.map(n => Math.round(n.p) + '@' + n.b.toFixed(2)).join(), was = key(t.notes);
      const tLo = Math.min(...t.notes.map(n => n.p)), tHi = Math.max(...t.notes.map(n => n.p)), fit = p => { while (p > tHi) p -= 12; while (p < tLo) p += 12; return p; };
      for (const pat of pats) { const out = play(t, pat); out.forEach(n => n.p = fit(n.p)); if (t.hand) out.forEach(n => n.hand = t.hand); if (out.length && key(out) !== was) { t.notes = out; break; } }
    });
    function play(t, pat) {
      const out = [];
      src.chords.forEach(c => {
        const end = c.b + c.l, ns = t.notes.filter(n => n.b >= c.b - 1e-6 && n.b < end - 1e-6); if (!ns.length) return;
        const ps = [...new Set(ns.map(n => Math.round(n.p)))].sort((a, b) => a - b), v = ns.reduce((s, n) => s + (n.v ?? 0.6), 0) / ns.length, lo = ps[0];
        const put = (b, l, p, vv = v) => { if (b < end - 1e-6) out.push({ b, l: Math.max(0.1, Math.min(l, end - b)), p, v: vv }); };
        if (t.role === 'bass') {
          for (let b = c.b, k = 0; b < end - 1e-6; k++) {
            if (pat === 'rootFifth') { put(b, 0.9, k % 2 ? lo + 7 : lo); b += 1; }
            else if (pat === 'octaves') { put(b, 0.45, k % 2 ? lo + 12 : lo, k % 2 ? v * 0.8 : v); b += 0.5; }
            else if (pat === 'dotted') { const s = k % 2 ? 0.5 : 1.5; put(b, s * 0.9, lo); b += s; }
            else { const nx = src.chords.find(x => x.b >= end - 1e-6), step = [0, 4, 7, 5][k % 4]; let p = lo + step; if (nx && b + 1 >= end - 1e-6) { const d = ((nx.root - lo) % 12 + 18) % 12 - 6; p = lo + d - (d >= 0 ? 1 : -1); } /* a step into the next chord's root */ put(b, 0.9, p); b += 1; }
          }
          return;
        }
        if (ps.length < 2) { ns.forEach(n => out.push(n)); return; }
        const up = ps, down = ps.slice().reverse();
        if (pat === 'arpUp' || pat === 'arpDown') { const seq = pat === 'arpUp' ? up.concat(up.slice(1, -1).reverse()) : down; for (let b = c.b, k = 0; b < end - 1e-6; b += 0.5, k++) put(b, 0.9, seq[k % seq.length], k % 2 ? v * 0.85 : v); }
        else if (pat === 'pulse') { for (let b = c.b; b < end - 1e-6; b += 0.5) ps.forEach(p => put(b, 0.4, p, (b - c.b) % 1 ? v * 0.75 : v)); }
        else if (pat === 'syncop') { [0, 1.5, 2.5, 3].forEach(o => { for (let bar = c.b; bar < end - 1e-6; bar += M) if (o < M) ps.forEach(p => put(bar + o, o === 0 ? 1.4 : 0.9, p, o ? v * 0.85 : v)); }); }
        else { for (let b = c.b; b < end - 1e-6; b += M / 2) ps.forEach((p, i) => put(b + i * 0.03, M / 2 * 0.95, p)); }
      });
      return out.sort((a, b) => a.b - b.b);
    }
  }
  function reroll(v, seq, lockedIds, seed) {
    const tpl = TEMPLATES.find(t => t.id === v.template); if (!tpl) return null;
    const src = readSource(seq), set = { ...v.settings, seed }, rr = T.rng(seed ^ 0x5bd1e995);
    const nv = build(src, tpl, set, seq);
    varyTake(src, nv.parts.filter(p => !lockedIds.includes(p.id)), rr); nv.name = v.name.replace(/ · take \d+$/, '') + ' · take ' + ((v.take || 1) + 1); nv.take = (v.take || 1) + 1;
    lockedIds.forEach(id => { const old = v.parts.find(p => p.id === id); if (!old) return; const i = nv.parts.findIndex(p => p.id === id); const copy = JSON.parse(JSON.stringify(old)); if (i >= 0) nv.parts[i] = copy; else nv.parts.push(copy); });
    return nv;
  }
  function pack(src, tplId, name, desc, tracks, set, seq) {
    return { id: uid('arr'), template: tplId, name, desc, settings: { ...set }, seed: set.seed, bpm: set.bpm || src.bpm, meter: src.meter, key: src.key, lengthBeats: src.len, parts: tracks.filter(t => t.notes.length), chords: src.chords, source: { name: src.name, fromBeat: seq.fromBeat || 0, songId: seq.songId } };
  }
  // custom: the user picks the instruments; roles are assigned by what each instrument does well
  function custom(seq, insts, set) {
    const src = readSource(seq), r = T.rng(set.seed), I = insts.map(id => Inst.BY[id]).filter(Boolean), tracks = [];
    const drums = I.filter(x => x.drums), tonal = I.filter(x => !x.drums);
    if (!tonal.length && !drums.length) return null;
    // melody: highest comfortable instrument that can lead; piano preferred only when alone or with accompaniment-only partners
    const leadable = tonal.filter(x => x.roles.includes('melody')).sort((a, b) => (b.comfort[0] + b.comfort[1]) - (a.comfort[0] + a.comfort[1]));
    const nonPianoLead = leadable.filter(x => x.family !== 'keys' && x.family !== 'guitar' && x.id !== 'harp');
    const lead = nonPianoLead[0] || leadable[0] || tonal[0];
    const harmonic = tonal.filter(x => x !== lead && (x.roles.includes('chords') || x.roles.includes('pad')));
    const bassI = tonal.filter(x => x !== lead && x.roles.includes('bass')).sort((a, b) => a.comfort[0] - b.comfort[0])[0];
    const legato = ['strings', 'winds', 'brass', 'voice'].includes(lead && lead.family) || (lead && ['synthlead', 'synthpad'].includes(lead.id));
    if (lead) { const mel = genMelody(src, set, r, lead, { legato }); tracks.push(P('melody', lead.name, lead.id, mel, { hand: lead.id === 'piano' && tonal.length === 1 ? 'R' : undefined })); }
    if (tonal.length === 1 && lead) {
      // a single instrument carries everything it can
      if (lead.id === 'piano' || lead.id === 'harp' || lead.family === 'keys') tracks.push(P('chords', lead.name + ' accompaniment', lead.id, lead.id === 'piano' ? genLeftHand(src, set, r, set.energy ? 'broken' : 'block') : genChords(src, set, r, lead, 'broken', { range: [lead.comfort[0] - 12, lead.comfort[0] + 7] }), { vol: -4, hand: lead.id === 'piano' ? 'L' : undefined }));
      else if (lead.family === 'guitar') tracks.push(P('chords', lead.name + ' chords', lead.id, genChords(src, set, r, lead, 'arpUp', { range: [lead.range[0], lead.range[0] + 22], ring: true }), { vol: -5 }));
      else if (set.complexity > 0) tracks.push(P('counter', lead.name + ' double stops', lead.id, genCounter(src, set, r, lead, 'thirds', tracks[0].notes), { vol: -6 }));
    }
    harmonic.forEach((x, i) => {
      if (x.id === 'piano' && !bassI) { tracks.push(P('chords', 'Piano', 'piano', genChords(src, set, r, x, set.energy === 2 ? 'arpUp' : 'broken', { range: [52, 72] }), { vol: -4 })); tracks.push(P('bass', 'Piano bass', 'piano', genBass(src, set, r, { ...x, comfort: [36, 50] }, set.energy ? 'rootfifth' : 'root'), { vol: -4 })); return; }
      const style = x.family === 'guitar' ? (x.id === 'nylon' ? 'arpUp' : 'strum') : x.roles[0] === 'pad' || ['strings', 'synthpad', 'choir', 'organ'].includes(x.id) ? 'pad' : x.id === 'harp' ? 'arpUp' : i === 0 ? (set.energy === 2 ? 'arpUp' : 'broken') : 'block';
      tracks.push(P(i === 0 ? 'chords' : 'pad', x.name, x.id, genChords(src, set, r, x, style, { range: [Math.max(x.range[0], 48), Math.min(x.range[1], 74)], ring: x.id === 'harp' || x.id === 'nylon' }), { vol: style === 'pad' ? -9 : -4, pan: i % 2 ? 0.25 : -0.2 }));
    });
    if (bassI) tracks.push(P('bass', bassI.name, bassI.id, genBass(src, set, r, bassI, bassI.id === 'upright' && set.style === 'jazz' ? 'walking' : bassI.id === 'synthbass' ? 'pulse8' : set.energy === 2 ? 'rootfifth' : 'root'), { vol: -3 }));
    // remaining melodic instruments add counter-lines
    tonal.filter(x => x !== lead && !harmonic.includes(x) && x !== bassI).forEach((x, i) => tracks.push(P('counter', x.name, x.id, genCounter(src, set, r, x, ['sustain', 'answer', 'thirds', 'octave'][i % 4], tracks[0] ? tracks[0].notes : []), { vol: -6, pan: i % 2 ? -0.25 : 0.25 })));
    drums.forEach(d => tracks.push(P('drums', d.name, d.id, genDrums(src, set, r, { 'kit-pop': 'pop', 'kit-soft': 'soft', 'kit-brush': 'brush', 'kit-electro': 'electro', 'kit-cine': 'cine' }[d.id]), { vol: -7 })));
    tracks.forEach(t => { if (t.hand) t.notes.forEach(n => n.hand = t.hand); });
    humanize(tracks, r, 0.8);
    return pack(src, 'custom', I.map(x => x.name).join(' & '), 'Your choice of instruments, arranged so each plays the part it suits.', tracks, set, seq);
  }
  // track assignment: original parts mapped to new instruments, notes kept (optionally simplified)
  function assign(seq, map, set) {
    const src = readSource(seq), r = T.rng(set.seed), tracks = [];
    seq.parts.forEach(p => {
      const target = map[p.id]; if (!target || target === 'remove' || !p.notes.length) return;
      const I = Inst.BY[target]; if (!I) return;
      let notes;
      if (I.drums || Inst.isDrum(p.inst)) notes = I.drums && Inst.isDrum(p.inst) ? p.notes.map(n => ({ ...n })) : I.drums ? genDrums(src, set, r, { 'kit-pop': 'pop', 'kit-soft': 'soft', 'kit-brush': 'brush', 'kit-electro': 'electro', 'kit-cine': 'cine' }[I.id]) : [];
      else if (p.role === 'harmony' && set.simplify) notes = genChords(src, set, r, I, ['strings', 'synthpad', 'choir', 'organ', 'horn'].includes(I.id) ? 'pad' : I.family === 'guitar' ? 'strum' : 'block');
      else if (p.role === 'melody') notes = genMelody(src, set, r, I, { legato: ['strings', 'winds', 'brass', 'voice'].includes(I.family) });
      else notes = fitTo(T.quantize(p.notes.filter(n => (n.c ?? 1) > 0.2), 0.25).map(n => ({ ...n, v: n.v ?? 0.7 })), I);
      const oct = (map[p.id + ':oct'] || 0) * 12; if (oct) notes = notes.map(n => ({ ...n, p: n.p + oct }));
      tracks.push(P(p.role === 'harmony' ? 'chords' : p.role === 'all' ? 'chords' : p.role, `${I.name} (was ${String(p.name || p.role || "part").toLowerCase()})`, I.id, notes, { vol: p.role === 'harmony' ? -4 : p.role === 'drums' ? -7 : p.role === 'bass' ? -3 : 0 }));
    });
    if (!tracks.length) return null;
    humanize(tracks, r, 0.6);
    return pack(src, 'assign', 'Reassigned instruments', 'The original parts, each played by the instrument you chose.', tracks, set, seq);
  }
  // ---------- piano lessons ----------
  // Beginner: melody in one hand position + whole-note roots; intermediate: melody + root/fifth or broken chords;
  // advanced: melody with chord tones + flowing left hand.
  function lesson(seq, level = 'beginner', opts = {}) {
    const src = readSource(seq), set = { preserve: 100, random: 0, creativity: 0, complexity: level === 'beginner' ? 0 : level === 'intermediate' ? 1 : 2, energy: 1, seed: 7 }, r = T.rng(7);
    let shift = 0; if (opts.easyKey) shift = T.easyShift(src.key);
    const src2 = shift ? { ...src, melody: src.melody.map(n => ({ ...n, p: n.p + shift })), bass: src.bass.map(n => ({ ...n, p: n.p + shift })), chords: src.chords.map(c => ({ ...c, root: (c.root + shift + 12) % 12 })), key: { ...src.key, tonic: (src.key.tonic + shift + 12) % 12 } } : src;
    const RH = { ...Inst.BY.piano, comfort: level === 'beginner' ? [60, 76] : [60, 84] };
    let rh = genMelody(src2, set, r, RH, {}).map(n => ({ ...n, dt: 0 }));
    if (level === 'beginner' && rh.length) { rh = T.quantize(rh, 0.5, { mono: true }); const lo = Math.min(...rh.map(n => n.p)); if (Math.max(...rh.map(n => n.p)) - lo > 12) rh = rh.map(n => ({ ...n, p: n.p - lo > 12 ? n.p - 12 : n.p })); }
    if (level === 'advanced') { const add = []; rh.forEach(n => { if (n.l >= 1) { const c = chordAt(src2, n.b), pcs = T.chordPcs(c); let q = n.p - 3; while (!pcs.includes(T.pc(q)) && n.p - q < 9) q--; if (n.p - q <= 9 && n.p - q >= 3) add.push({ ...n, p: q, v: n.v * 0.8 }); } }); rh = rh.concat(add); }
    let lh = level === 'beginner' ? genLeftHand(src2, set, r, 'roots') : level === 'intermediate' ? genLeftHand(src2, set, r, 'rootfifth') : genLeftHand(src2, set, r, 'broken');
    lh = lh.map(n => ({ ...n, dt: 0 }));
    rh.forEach(n => n.hand = 'R'); lh.forEach(n => n.hand = 'L');
    T.finger(rh, 'R'); T.finger(lh, 'L');
    const parts = [P('melody', 'Right hand', 'piano', rh, { hand: 'R' }), P('chords', 'Left hand', 'piano', lh, { hand: 'L', vol: -3 })];
    parts[0].color = '#6fb6ff'; parts[1].color = '#f6a35e';
    return { id: uid('les'), name: src.name, level, bpm: src.bpm, meter: src.meter, key: src2.key, lengthBeats: src.len, parts, chords: src2.chords, transposed: shift, source: { name: src.name, songId: seq.songId, fromBeat: seq.fromBeat || 0 } };
  }
  // ---------- one theme, many moods (game soundtracks) ----------
  // the same tune moved to the parallel minor or major: scale steps 3, 6 and 7 move a semitone, chords follow
  function modeShift(src, to) {
    const k = src.key || { tonic: 0, mode: 'major' }; if (!to || k.mode === to) return src;
    const toMin = to === 'minor', mv = p => { const d = ((p - k.tonic) % 12 + 12) % 12; return toMin ? ([4, 9, 11].includes(d) ? p - 1 : p) : ([3, 8, 10].includes(d) ? p + 1 : p); };
    const flipQ = (root, q) => { const d = ((root - k.tonic) % 12 + 12) % 12; if (toMin) { if (d === 0 || d === 5) return q.startsWith('m') ? q : 'm' + q.replace(/^maj/, ''); if (d === 7) return q.startsWith('m') && !q.startsWith('maj') ? q : q; return q; } if (d === 0 || d === 5) return q.startsWith('m') && !q.startsWith('maj') ? q.slice(1) : q; return q; };
    const mr = root => { const d = ((root - k.tonic) % 12 + 12) % 12; return toMin ? ([4, 9, 11].includes(d) ? (root + 11) % 12 : root) : ([3, 8, 10].includes(d) ? (root + 1) % 12 : root); };
    return { ...src, key: { tonic: k.tonic, mode: to }, melody: src.melody.map(n => ({ ...n, p: mv(n.p) })), bass: src.bass.map(n => ({ ...n, p: mv(n.p) })), others: (src.others || []).map(n => ({ ...n, p: mv(n.p) })),
      chords: src.chords.map(c => ({ ...c, root: mr(c.root), quality: flipQ(c.root, c.quality || '') })) };
  }
  // one arrangement from a chosen template, with an optional mode change and tempo; the tune kept note for note
  function themeVersion(seq, tplId, set, o = {}) {
    let src = readSource(seq, true); if (o.mode) src = modeShift(src, o.mode);
    if (o.bars) { const L = Math.min(src.len, o.bars * src.meter + (o.from || 0) * src.meter), a = (o.from || 0) * src.meter, cut = n => n.filter(x => x.b >= a && x.b < L).map(x => ({ ...x, b: x.b - a, l: Math.min(x.l, L - x.b) })); src = { ...src, len: L - a, melody: cut(src.melody), bass: cut(src.bass), others: cut(src.others || []), drums: cut(src.drums), chords: src.chords.filter(c => c.b + c.l > a && c.b < L).map(c => ({ ...c, b: Math.max(0, c.b - a), l: Math.min(c.b + c.l, L) - Math.max(c.b, a) })), sections: (src.sections || []).filter(x => x.b >= a && x.b < L).map(x => ({ ...x, b: x.b - a })) }; }
    const tpl = TEMPLATES.find(t => t.id === tplId) || TEMPLATES[0], st = { preserve: 100, random: 0, creativity: 0, complexity: 1, energy: 1, style: 'any', seed: 1, ...set };
    const v = build(src, tpl, st, seq); v.key = src.key; v.faithful = true; return v;
  }
  // more of a version you like: the same arrangement and settings, new choices (seeds)
  function moreLike(seq, v, n = 3) { const tpl = TEMPLATES.find(t => t.id === v.template); if (!tpl) return []; const src = readSource(seq, !!v.faithful); return Array.from({ length: n }, (_, i) => { const x = build(src, tpl, { ...v.settings, seed: Theory.newSeed() + i }, seq); x.faithful = v.faithful; x.match = melodyKept(x, seq, !!v.faithful); return x; }); }
  return { moreLike, modeShift, themeVersion, readSource, variations, custom, assign, lesson, TEMPLATES, STYLES, genMelody, genChords, genBass, genLeftHand, chordAt, melodyKept, reroll, cleanMelody };
})();
