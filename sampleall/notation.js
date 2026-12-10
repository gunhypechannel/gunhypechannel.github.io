// notation.js - how notes are shown: an editable piano roll, engraved staff notation (single, grand, alto, octave
// clefs), guitar and bass tablature, keyboard diagrams, and paged scores for PDF export.
'use strict';
// ---------- editable piano roll ----------
const PianoRoll = {
  mount(host, o) {
    const st = { zoom: o.zoom || 34, len: 0.5, sel: null };
    host.innerHTML = `<div class="toolbar"><span class="small muted">New note</span><select class="prLen" aria-label="New note length">${[[0.25, '1/16'], [0.5, '1/8'], [1, '1/4'], [2, '1/2'], [4, 'whole']].map(([v, l]) => `<option value="${v}" ${v === st.len ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <button class="prDel" disabled>Delete note</button><button class="prQ">Quantize to 1/16</button><button class="prUp">+1</button><button class="prDn">−1</button><button class="prO">+8va</button><button class="prOd">−8va</button>
      <span class="sep"></span><button class="icon prZi" aria-label="Zoom in"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M11 8v6M8 11h6M16 16l4 4"/></svg></button><button class="icon prZo" aria-label="Zoom out"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M8 11h6M16 16l4 4"/></svg></button></div>
      <div class="scrollx prWrap" style="max-height:360px;overflow:auto"><canvas class="prCv"></canvas></div>`;
    const wrap = host.querySelector('.prWrap'), cv = host.querySelector('.prCv'), notes = o.notes, meter = o.meter || 4;
    const I = o.inst ? Inst.info(o.inst) : null, drums = I && I.drums;
    const range = () => { const ps = notes.map(n => n.p); let lo = ps.length ? Math.min(...ps) - 4 : 55, hi = ps.length ? Math.max(...ps) + 4 : 79; if (I && !drums) { lo = Math.max(lo, I.range[0]); hi = Math.min(hi, I.range[1]); } if (hi - lo < 18) { lo -= 6; hi += 6; } return [lo, hi]; };
    let [lo, hi] = range(); const RH = 11, KW = 38;
    const len = () => Math.max(o.len || 0, ...notes.map(n => n.b + n.l), meter * 2);
    let W = 0, H = 0, c;
    const draw = () => {
      W = Math.ceil(KW + len() * st.zoom + 20); H = (hi - lo + 1) * RH; c = hiDPI(cv, W, H);
      for (let p = hi; p >= lo; p--) { const y = (hi - p) * RH, blk = Theory.isBlack(p); c.fillStyle = o.key && Theory.inKey(p, o.key) ? '#151b24' : '#0e1218'; c.fillRect(KW, y, W, RH); c.fillStyle = blk ? '#20262f' : '#cfd5da'; c.fillRect(0, y, KW - 3, RH - 1); if (Theory.pc(p) === 0 || drums) { c.fillStyle = blk ? '#cfd5da' : '#1b2027'; c.font = '9px ' + UI.css('--f-mono'); c.fillText(drums ? (Inst.DRUM_NAMES[p] || p).slice(0, 6) : Theory.name(p, o.key), 2, y + RH - 2); } }
      for (let b = 0; b <= len(); b += 0.25) { const x = KW + b * st.zoom; c.fillStyle = b % meter === 0 ? 'rgba(255,255,255,.22)' : b % 1 === 0 ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.025)'; if (st.zoom * 0.25 > 5 || b % 1 === 0) c.fillRect(x, 0, 1, H); }
      notes.forEach(n => { if (n.p < lo || n.p > hi) return; const x = KW + n.b * st.zoom, y = (hi - n.p) * RH, w = Math.max(3, n.l * st.zoom - 1); c.globalAlpha = 0.35 + 0.65 * (n.c ?? 1); c.fillStyle = n.hand === 'L' ? '#f6a35e' : n.hand === 'R' ? '#6fb6ff' : o.colorOf ? o.colorOf(n) : (o.color || '#f4a640'); c.fillRect(x, y + 1, w, RH - 2); c.globalAlpha = 1; if (n === st.sel) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.strokeRect(x + 0.5, y + 1.5, w - 1, RH - 3); } if (n.f && st.zoom * n.l > 12) { c.fillStyle = '#0b0e14'; c.font = '600 9px ' + UI.css('--f-mono'); c.fillText(n.f, x + 2, y + RH - 2); } });
    };
    draw();
    // centre on the notes
    if (notes.length) { const mid = notes.reduce((s, n) => s + n.p, 0) / notes.length; wrap.scrollTop = Math.max(0, (hi - mid) * RH - 150); }
    const ph = UI.playhead(UI.hostFor(cv), t => o.beatOf ? KW + o.beatOf(t) * st.zoom : -10);
    Player.onFrame(ph, 'notation-' + (cv.id || 'roll'));
    const hit = (x, y) => { const b = (x - KW) / st.zoom, p = hi - Math.floor(y / RH); return { b, p, n: notes.find(n => n.p === p && b >= n.b && b <= n.b + n.l) }; };
    let drag = null;
    const preview = p => { if (drums || !I) return; const ctx = AC(); ctx.resume(); const h = Inst.schedule(ctx, ctx.destination, I.id, p, 0.7, ctx.currentTime + 0.01, 0.35); };
    cv.onpointerdown = e => {
      if (o.readOnly) return; const h = hit(e.offsetX, e.offsetY); if (e.offsetX < KW) { preview(h.p); return; }
      cv.setPointerCapture(e.pointerId);
      if (h.n) { st.sel = h.n; o.onBefore && o.onBefore(); const right = h.b > h.n.b + h.n.l - Math.max(0.12, 6 / st.zoom); drag = { n: h.n, mode: right ? 'len' : 'move', b0: h.b, p0: h.p, nb: h.n.b, np: h.n.p, nl: h.n.l, moved: false }; }
      else { o.onBefore && o.onBefore(); const b = Math.max(0, Math.floor(h.b * 4) / 4); const n = { b, l: st.len, p: h.p, v: 0.75, c: 1 }; if (o.hand) n.hand = o.hand; notes.push(n); notes.sort((a, b2) => a.b - b2.b); st.sel = n; preview(h.p); o.onChange && o.onChange(); drag = null; }
      host.querySelector('.prDel').disabled = !st.sel; draw();
    };
    cv.onpointermove = e => { if (!drag) return; const h = hit(e.offsetX, e.offsetY), db = Math.round((h.b - drag.b0) * 4) / 4, dp = h.p - drag.p0; if (db || dp) drag.moved = true; if (drag.mode === 'move') { drag.n.b = Math.max(0, drag.nb + db); if (drag.n.p !== drag.np + dp) { drag.n.p = Math.max(lo, Math.min(hi, drag.np + dp)); preview(drag.n.p); } } else drag.n.l = Math.max(0.25, drag.nl + db); draw(); };
    cv.onpointerup = () => { if (drag) { if (drag.moved) { notes.sort((a, b) => a.b - b.b); o.onChange && o.onChange(); } drag = null; draw(); } };
    const q = s => host.querySelector(s);
    q('.prLen').onchange = e => st.len = +e.target.value;
    q('.prDel').onclick = () => { if (!st.sel) return; o.onBefore && o.onBefore(); const i = notes.indexOf(st.sel); if (i >= 0) notes.splice(i, 1); st.sel = null; q('.prDel').disabled = true; o.onChange && o.onChange(); draw(); };
    q('.prQ').onclick = () => { o.onBefore && o.onBefore(); notes.forEach(n => { n.b = Math.round(n.b * 4) / 4; n.l = Math.max(0.25, Math.round(n.l * 4) / 4); }); o.onChange && o.onChange(); draw(); };
    const tr = d => { o.onBefore && o.onBefore(); const tgt = st.sel ? [st.sel] : notes; tgt.forEach(n => n.p += d); [lo, hi] = range(); o.onChange && o.onChange(); draw(); };
    q('.prUp').onclick = () => tr(1); q('.prDn').onclick = () => tr(-1); q('.prO').onclick = () => tr(12); q('.prOd').onclick = () => tr(-12);
    q('.prZi').onclick = () => { st.zoom = Math.min(160, st.zoom * 1.5); draw(); }; q('.prZo').onclick = () => { st.zoom = Math.max(8, st.zoom / 1.5); draw(); };
    host.onkeydown = e => { if ((e.key === 'Delete' || e.key === 'Backspace') && st.sel) { e.preventDefault(); q('.prDel').click(); } };
    host.tabIndex = 0;
    return { redraw: draw };
  }
};

// ---------- engraving ----------
const Notation = (() => {
  const SP = 9; // space between staff lines
  const LETTER = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
  const SH = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
  const FL = [['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];
  const CLEF = { treble: { bottom: 30, glyph: '\u{1D11E}', gy: 3 }, bass: { bottom: 18, glyph: '\u{1D122}', gy: 1 }, alto: { bottom: 24, glyph: '\u{1D121}', gy: 2 } }; // bottom line diatonic index (E4, G2, F3)
  let fontReady = false;
  async function ensureFont() { if (fontReady) return true; try { await Promise.race([document.fonts.load('40px "Noto Music"', '\u{1D11E}\u{1D122}\u{1D13D}'), sleep(2500)]); fontReady = [...document.fonts].some(f => /Noto Music/.test(f.family) && f.status === 'loaded'); } catch (e) { } return fontReady; }
  ensureFont();
  function spell(p, key) { const [l, a] = (Theory.usesFlats(key) ? FL : SH)[Theory.pc(p)]; let oct = Math.floor(Math.round(p) / 12) - 1; return { letter: l, alt: a, oct, idx: oct * 7 + LETTER[l] }; }
  function keySig(key) { const maj = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic; const n = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }[maj]; const ord = n > 0 ? 'FCGDAEB' : 'BEADGCF'; const m = {}; for (let i = 0; i < Math.abs(n); i++) m[ord[i]] = n > 0 ? 1 : -1; return { n, map: m }; }
  // staff positions of key-signature accidentals (diatonic index relative to the bottom line), per clef
  const KS_POS = { treble: { sharp: [8, 5, 9, 6, 3, 7, 4], flat: [4, 7, 3, 6, 2, 5, 1] }, bass: { sharp: [6, 3, 7, 4, 1, 5, 2], flat: [2, 5, 1, 4, 0, 3, -1] }, alto: { sharp: [7, 4, 8, 5, 2, 6, 3], flat: [3, 6, 2, 5, 1, 4, 0] } };
  // events for one staff: chords by onset, cut at next onset, split across bars with ties, rests in gaps
  function events(notes, meter, totalBeats) {
    const q = Theory.quantizeSmart ? Theory.quantizeSmart(notes) : Theory.quantize(notes, 0.25), bars = Math.max(1, Math.ceil(totalBeats / meter)), out = [];
    for (let m = 0; m < bars; m++) {
      const ms = m * meter, me = ms + meter, evs = [];
      const ns = q.filter(n => n.b < me && n.b + n.l > ms).map(n => ({ ...n, s: Math.max(n.b, ms), e: Math.min(n.b + n.l, me), tieIn: n.b < ms - 1e-6, tieOut: n.b + n.l > me + 1e-6 }));
      const ons = [...new Set(ns.map(n => n.s))].sort((a, b) => a - b); let cur = ms;
      const SD = (b, l) => Theory.splitDurAt ? Theory.splitDurAt(b, l) : Theory.splitDur(l);
      const rest = (b, l) => { let x = b; SD(b, l).forEach(v => { evs.push({ b: x, rest: true, ...v }); x += v.beats; }); };
      ons.forEach((s, i) => {
        if (s < cur - 1e-6) return; if (s > cur + 1e-6) rest(cur, s - cur);
        const grp = ns.filter(n => n.s === s), end = Math.min(ons[i + 1] ?? me, Math.max(...grp.map(n => n.e)));
        const pieces = SD(s, end - s); let x = s;
        pieces.forEach((v, k) => { evs.push({ b: x, notes: grp, ...v, tieOut: k < pieces.length - 1 || grp.some(n => n.tieOut && end >= n.e - 1e-6), first: k === 0 }); x += v.beats; });
        cur = end;
      });
      if (cur < me - 1e-6) rest(cur, me - cur);
      out.push(evs);
    }
    return out;
  }
  // draw a full score into a canvas; parts: [{notes, clef, name, color}]; returns layout for playheads
  function draw(cv, parts, o = {}) {
    const meter = o.meter || 4, key = o.key || { tonic: 0, mode: 'major' }, ks = keySig(key), total = Math.max(meter, o.len || 0, ...parts.flatMap(p => p.notes.map(n => n.b + n.l)));
    const W = o.width || Math.max(320, cv.parentElement ? cv.parentElement.clientWidth - 4 : 900), paper = o.paper !== false;
    const ink = paper ? '#1b1d22' : '#e9edf2', soft = paper ? '#6b6f78' : '#8b95a5', hl = o.highlight || '#c9761c';
    // staves: grand staff = two staves sharing events split by hand/pitch
    const staves = []; parts.forEach(p => { if (p.clef === 'grand') { const up = p.notes.filter(n => n.hand ? n.hand === 'R' : n.p >= 60), dn = p.notes.filter(n => n.hand ? n.hand === 'L' : n.p < 60); staves.push({ part: p, clef: 'treble', notes: up, brace: 'top' }, { part: p, clef: 'bass', notes: dn, brace: 'bottom' }); } else staves.push({ part: p, clef: p.clef === 'bass' || p.clef === 'bass8' ? 'bass' : p.clef === 'alto' ? 'alto' : 'treble', shift: p.clef === 'treble8' || p.clef === 'bass8' ? 12 : 0, notes: p.notes }); });
    const evAll = staves.map(s => events(s.notes.map(n => ({ ...n, p: n.p + (s.shift || 0) })), meter, total)), bars = evAll[0] ? evAll[0].length : 1;
    // measure widths from event density
    const mW = Array.from({ length: bars }, (_, m) => Math.max(o.minMeasure || 120, 26 + Math.max(...evAll.map(e => e[m].length)) * (o.names ? 30 : 25)));
    const headW = 34 + 14 + Math.abs(ks.n) * 9 + 22, contW = 34 + 14 + Math.abs(ks.n) * 9 + 6;
    const systems = []; let line = [], x = headW;
    for (let m = 0; m < bars; m++) { const lw = line.length ? x : headW; if (line.length && lw + mW[m] > W - 10) { systems.push(line); line = []; x = contW; } line.push(m); x = (line.length === 1 ? (systems.length ? contW : headW) : x) + mW[m]; }
    if (line.length) systems.push(line);
    const staffGap = o.names ? 100 : 84, sysGap = (o.chords ? 34 : 18) + (o.fingers ? 12 : 0), sysH = staves.length * staffGap + sysGap, top = o.title ? 54 : 16;
    const H = top + systems.length * sysH + 10;
    const c = o.ctx || hiDPI(cv, W, H);
    if (paper) { c.fillStyle = '#f6f1e6'; c.fillRect(0, 0, W, H); }
    if (o.title) { c.fillStyle = ink; c.textAlign = 'center'; c.font = '700 22px ' + UI.css('--f-display'); c.fillText(o.title, W / 2, 30); c.font = '12px ' + UI.css('--f-ui'); c.fillStyle = soft; c.fillText(o.subtitle || '', W / 2, 46); c.textAlign = 'left'; }
    const map = []; const musicFont = fontReady ? '"Noto Music"' : 'serif';
    // x for each onset in a measure: proportional to time, but never closer than a notehead plus accidental
    const layCache = {};
    const xLayout = (m, inner, iw) => { const k = m + ':' + inner.toFixed(1); if (layCache[k]) return layCache[k]; const beats = [...new Set(evAll.flatMap(e => e[m].map(v => +v.b.toFixed(4))))].sort((x, y) => x - y); const xs = []; beats.forEach((bt, i) => { const prop = inner + ((bt - m * meter) / meter) * iw; xs.push(i ? Math.max(prop, xs[i - 1] + 17) : prop); }); const last = xs[xs.length - 1]; if (last > inner + iw - 6 && xs.length > 1) { const sc = (iw - 6) / (last - inner || 1); for (let i = 0; i < xs.length; i++) xs[i] = inner + (xs[i] - inner) * sc; } const map2 = new Map(beats.map((bt, i) => [bt, xs[i]])); return (layCache[k] = b => map2.get(+b.toFixed(4)) ?? inner + ((b - m * meter) / meter) * iw); };
    systems.forEach((ms, si) => {
      const sy = top + si * sysH + (o.chords ? 30 : 12);
      // measure x positions
      let xx = si === 0 ? headW : contW; const mx = ms.map(m => { const a = xx; xx += mW[m] * ((W - 10 - (si === 0 ? headW : contW)) / ms.reduce((s, k) => s + mW[k], 0)); return [a, xx]; });
      staves.forEach((sv, k) => {
        const y0 = sy + k * staffGap, yB = y0 + 4 * SP, cl = CLEF[sv.clef];
        c.strokeStyle = ink; c.lineWidth = 1; for (let i = 0; i < 5; i++) { c.beginPath(); c.moveTo(8, y0 + i * SP + 0.5); c.lineTo(mx[mx.length - 1][1], y0 + i * SP + 0.5); c.stroke(); }
        // clef
        c.fillStyle = ink; if (true) { c.font = `${SP * 4.1}px ${musicFont}, serif`; c.fillText(cl.glyph, 12, yB - SP * (cl.gy - (sv.clef === 'treble' ? 0 : 0)) + (sv.clef === 'treble' ? SP * 0.1 : sv.clef === 'bass' ? -SP * 1.0 : -SP * 1.0)); } else { c.font = `700 ${SP * 2.4}px serif`; c.fillText(sv.clef === 'treble' ? 'G' : sv.clef === 'bass' ? 'F' : 'C', 14, yB - SP * 1.2); }
        if (sv.shift) { c.font = '9px ' + UI.css('--f-ui'); c.fillText('8', 22, sv.clef === 'treble' ? yB + 14 : y0 - 4); }
        // key signature
        const kp = KS_POS[sv.clef][ks.n > 0 ? 'sharp' : 'flat']; c.font = `${SP * 2.1}px serif`;
        for (let i = 0; i < Math.abs(ks.n); i++) c.fillText(ks.n > 0 ? '♯' : '♭', 42 + i * 9, yB - kp[i] * SP / 2 + SP * 0.45);
        // time signature on first system
        if (si === 0) { c.font = `700 ${SP * 2}px ${UI.css('--f-display')}`; const tx = 42 + Math.abs(ks.n) * 9 + 6; c.fillText(String(meter), tx, y0 + SP * 1.85); c.fillText('4', tx, y0 + SP * 3.85); }
        if (k === 0 && sv.part.name && o.names) { c.fillStyle = soft; c.font = '600 10px ' + UI.css('--f-ui'); c.fillText(sv.part.name, 8, y0 - 8); c.fillStyle = ink; }
        // measures
        ms.forEach((m, j) => {
          const [a, b] = mx[j], evs = evAll[staves.indexOf(sv)][m], inner = a + 12, iw = b - a - 18, accState = {}, xOf = xLayout(m, inner, iw);
          c.strokeStyle = ink; c.beginPath(); c.moveTo(b + 0.5, y0); c.lineTo(b + 0.5, yB); c.stroke();
          if (k === 0) { c.fillStyle = soft; c.font = '9px ' + UI.css('--f-mono'); c.fillText(m + 1, a + 2, y0 - 4); c.fillStyle = ink; }
          evs.forEach(ev => {
            const ex = xOf(ev.b);
            if (k === 0) map.push({ b: ev.b, x: ex, y0: sy - 10, y1: sy + (staves.length - 1) * staffGap + 4 * SP + 10, sys: si });
            // triplets: one bracket with a 3 over each beat's group
            if (ev.tup) { const bt = Math.floor(ev.b + 1e-6), grp = evs.filter(e2 => e2.tup && Math.floor(e2.b + 1e-6) === bt); if (grp[0] === ev) { const xa = ex - 6, xb = xOf(grp[grp.length - 1].b) + 8, by = y0 - 13; c.strokeStyle = soft; c.fillStyle = soft; c.lineWidth = 1; c.beginPath(); c.moveTo(xa, by + 4); c.lineTo(xa, by); c.lineTo(xb, by); c.lineTo(xb, by + 4); c.stroke(); c.fillStyle = paper ? '#fff' : '#0b0e1c'; c.fillRect((xa + xb) / 2 - 5, by - 6, 10, 10); c.fillStyle = ink; c.font = 'italic 700 11px serif'; c.fillText('3', (xa + xb) / 2 - 3, by + 4); } }
            if (ev.rest) { drawRest(c, ex, y0, ev, musicFont, ink); return; }
            const heads = ev.notes.map(n => ({ n, sp: spell(Math.round(n.p), key) })); // notes are already in written pitch
            heads.sort((p, q) => p.sp.idx - q.sp.idx);
            const ys = heads.map(h => yB - (h.sp.idx - cl.bottom) * SP / 2), avg = ys.reduce((s, v) => s + v, 0) / ys.length, up = avg > y0 + 2 * SP;
            const active = o.activeBeat != null && o.activeBeat >= ev.b - 1e-6 && o.activeBeat < ev.b + ev.beats - 1e-6;
            heads.forEach((h, hi) => {
              const y = ys[hi], hollow = ev.type === 'whole' || ev.type === 'half';
              // ledger lines
              c.strokeStyle = ink; for (let L = yB + SP; L <= y + 0.1; L += SP) { c.beginPath(); c.moveTo(ex - 7, L + 0.5); c.lineTo(ex + 7, L + 0.5); c.stroke(); } for (let L = y0 - SP; L >= y - 0.1; L -= SP) { c.beginPath(); c.moveTo(ex - 7, L + 0.5); c.lineTo(ex + 7, L + 0.5); c.stroke(); }
              const sec = hi > 0 && heads[hi - 1].sp.idx === h.sp.idx - 1 ? (up ? 9 : -9) : 0;
              // accidentals: against the key signature and earlier notes in the bar
              const want = h.sp.alt, kd = ks.map[h.sp.letter] || 0, kk = h.sp.letter + h.sp.oct, prev = kk in accState ? accState[kk] : kd;
              if (ev.first && want !== prev) { c.fillStyle = ink; c.font = `${SP * 1.9}px serif`; c.fillText(want === 1 ? '♯' : want === -1 ? '♭' : '♮', ex - 17 - (sec < 0 ? 9 : 0), y + SP * 0.55); accState[kk] = want; }
              c.fillStyle = active ? hl : (h.n.hand === 'L' && o.handColors ? '#b5651d' : h.n.hand === 'R' && o.handColors ? '#1f5fa8' : ink);
              c.save(); c.translate(ex + sec, y); c.rotate(-0.35); c.beginPath(); c.ellipse(0, 0, 5.4, 3.7, 0, 0, Math.PI * 2); if (hollow) { c.lineWidth = 1.6; c.strokeStyle = c.fillStyle; c.stroke(); } else c.fill(); c.restore();
              if (ev.dots) { c.beginPath(); c.arc(ex + 9 + Math.max(0, sec), y - ((h.sp.idx - cl.bottom) % 2 === 0 ? SP / 2 : 0), 1.5, 0, Math.PI * 2); c.fill(); }
              // ties
              if (ev.tieOut) { c.strokeStyle = c.fillStyle; c.lineWidth = 1.1; c.beginPath(); const tx = ex + 7, tw = Math.max(14, (ev.beats / meter) * iw - 8), ty = y + (up ? 7 : -7); c.moveTo(tx, ty); c.quadraticCurveTo(tx + tw / 2, ty + (up ? 6 : -6), tx + tw, ty); c.stroke(); }
              if ((o.names || o.label) && ev.first) { c.fillStyle = soft; c.font = '9px ' + UI.css('--f-mono'); c.fillText(o.label ? o.label(h.n) : Theory.name(h.n.p - (sv.shift || 0), key), ex - 7, Math.max(yB, ...ys) + (o.fingers && sv.clef === 'bass' ? 30 : 20) + hi * 10 * (o.label ? 1 : 0)); }
            });
            // ornaments: trill (tr), slide into the note (a short line), grace notes (small slashed notes before it)
            if (ev.first) {
              const topY = Math.min(y0, ...ys) - (o.fingers ? 22 : 9);
              if (heads.some(h => h.n.o === 'trill')) { c.fillStyle = ink; c.font = 'italic 700 13px serif'; c.fillText('tr', ex - 6, topY); c.strokeStyle = ink; c.lineWidth = 1; c.beginPath(); for (let z = 0; z < 4; z++) { c.lineTo(ex + 8 + z * 4, topY - 4 - (z % 2) * 3); } c.stroke(); }
              heads.forEach((h, hi) => { if (h.n.o === 'slide') { c.strokeStyle = ink; c.lineWidth = 1.3; c.beginPath(); c.moveTo(ex - 24, ys[hi] + 8); c.lineTo(ex - 9, ys[hi] + 1); c.stroke(); } });
              const gr = [...new Set(ev.notes.flatMap(n => n.graces || []))];
              gr.forEach((gp, gi) => { const sp2 = spell(Math.round(gp), key), gy = yB - (sp2.idx - cl.bottom) * SP / 2, gx = ex - 15 - (gr.length - 1 - gi) * 9;
                c.strokeStyle = ink; c.lineWidth = 0.9; for (let L = yB + SP; L <= gy + 0.1; L += SP) { c.beginPath(); c.moveTo(gx - 5, L + 0.5); c.lineTo(gx + 5, L + 0.5); c.stroke(); } for (let L = y0 - SP; L >= gy - 0.1; L -= SP) { c.beginPath(); c.moveTo(gx - 5, L + 0.5); c.lineTo(gx + 5, L + 0.5); c.stroke(); }
                c.fillStyle = ink; c.save(); c.translate(gx, gy); c.rotate(-0.35); c.beginPath(); c.ellipse(0, 0, 3.6, 2.5, 0, 0, Math.PI * 2); c.fill(); c.restore();
                c.beginPath(); c.moveTo(gx + 3.4, gy - 1); c.lineTo(gx + 3.4, gy - 17); c.quadraticCurveTo(gx + 9, gy - 12, gx + 7, gy - 7); c.stroke(); c.beginPath(); c.moveTo(gx - 1, gy - 6); c.lineTo(gx + 8, gy - 14); c.stroke(); });
            }
            if (o.fingers && ev.first) { const fs = heads.map(h => h.n.f).filter(Boolean); if (fs.length) { c.fillStyle = sv.clef === 'bass' ? '#b5651d' : '#1f5fa8'; c.font = '700 10px ' + UI.css('--f-mono'); c.fillText(fs.slice().reverse().join(''), ex - 3, sv.clef === 'bass' ? Math.max(yB, ...ys) + 16 : Math.min(y0, ...ys) - 10); } }
            // stem and flags
            if (ev.type !== 'whole') {
              c.strokeStyle = active ? hl : ink; c.lineWidth = 1.2; const sx = up ? ex + 5 : ex - 5, yEnd = up ? Math.min(...ys) - SP * 3.4 : Math.max(...ys) + SP * 3.4;
              c.beginPath(); c.moveTo(sx, up ? Math.max(...ys) - 1 : Math.min(...ys) + 1); c.lineTo(sx, yEnd); c.stroke();
              const flags = ev.type === 'eighth' ? 1 : ev.type === '16th' ? 2 : ev.type === '32nd' ? 3 : 0;
              for (let f = 0; f < flags; f++) { const fy = yEnd + (up ? f * 6 : -f * 6); c.beginPath(); c.moveTo(sx, fy); c.quadraticCurveTo(sx + 9, fy + (up ? 7 : -7), sx + 6, fy + (up ? 15 : -15)); c.stroke(); }
            }
          });
        });
        if (sv.brace === 'top') { const yb = y0 + staffGap + 4 * SP; c.strokeStyle = ink; c.lineWidth = 2; c.beginPath(); c.moveTo(6, y0); c.lineTo(6, yb); c.stroke(); c.lineWidth = 1; c.beginPath(); c.moveTo(mx[0][0] - 0.5, y0); c.lineTo(mx[0][0] - 0.5, yb); c.stroke(); }
      });
      // chord symbols
      if (o.chords) { c.fillStyle = paper ? '#7a4a12' : '#bcb2ff'; c.font = '600 12px ' + UI.css('--f-ui'); ms.forEach((m, j) => { const [a, b] = mx[j]; o.chords.filter(ch => !ch.nc && ch.b >= m * meter - 1e-6 && ch.b < (m + 1) * meter).forEach(ch => c.fillText(Theory.chordName(ch, key), a + 14 + ((ch.b - m * meter) / meter) * (b - a - 18), sy - 17)); }); }
    });
    return { W, H, map, systems: systems.length };
  }
  function drawRest(c, x, y0, ev, font, ink) {
    c.fillStyle = ink;
    if (ev.type === 'whole') { c.fillRect(x - 5, y0 + SP, 10, SP / 2); return; }
    if (ev.type === 'half') { c.fillRect(x - 5, y0 + SP * 1.5, 10, SP / 2); return; }
    if (true) { c.font = `${SP * 3.6}px ${font}, serif`; c.fillText(ev.type === 'quarter' ? '\u{1D13D}' : ev.type === 'eighth' ? '\u{1D13E}' : ev.type === '32nd' ? '\u{1D140}' : '\u{1D13F}', x - 5, y0 + SP * 3); }
    else { c.font = `${SP * 1.6}px serif`; c.fillText(ev.type === 'quarter' ? '𝄽' : '7', x - 4, y0 + SP * 2.6); }
    if (ev.dots) { c.beginPath(); c.arc(x + 9, y0 + SP * 1.5, 1.5, 0, Math.PI * 2); c.fill(); }
  }
  // paged score for PDF: each part (grand staff for piano) on white pages
  function pages(seq, o = {}) {
    const parts = seq.parts.filter(p => p.notes.length && !Inst.isDrum(p.inst));
    const pianoLike = parts.length === 2 && parts.every(p => p.inst === 'piano' && p.hand);
    const staffParts = pianoLike ? [{ name: 'Piano', clef: 'grand', notes: parts.flatMap(p => p.notes) }] : parts.map(p => ({ name: p.name || Inst.info(p.inst).name, clef: p.inst === 'piano' && p.notes.some(n => n.p < 55) && p.notes.some(n => n.p >= 64) ? 'grand' : Inst.info(p.inst).clef === 'grand' ? (Theory.mean(p.notes.map(n => n.p)) < 57 ? 'bass' : 'treble') : Inst.info(p.inst).clef, notes: p.notes }));
    const W = 1050, out = [];
    staffParts.forEach((p, i) => {
      const tmp = document.createElement('canvas'), lay = draw(tmp, [p], { width: W, meter: seq.meter, key: seq.key, len: seq.lengthBeats, chords: i === 0 ? seq.chords : null, fingers: true, names: false, title: i === 0 ? o.title : null, subtitle: i === 0 ? `${p.name} · ${Theory.keyName(seq.key)} · ${seq.meter}/4 · ♩ = ${Math.round(seq.bpm)} · arranged with SampleAll` : null, paper: true });
      // add part name at top-left
      const ctx = tmp.getContext('2d'); ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.restore();
      const dpr = tmp.width / lay.W, pageH = 1360 * dpr;
      if (tmp.height <= pageH) { out.push(withLabel(tmp, p.name, dpr)); return; }
      for (let y = 0; y < tmp.height; y += pageH) { const pc = document.createElement('canvas'); pc.width = tmp.width; pc.height = Math.min(pageH, tmp.height - y); const g = pc.getContext('2d'); g.fillStyle = '#f6f1e6'; g.fillRect(0, 0, pc.width, pc.height); g.drawImage(tmp, 0, y, tmp.width, pc.height, 0, 0, pc.width, pc.height); out.push(withLabel(pc, p.name, dpr)); }
    });
    return out;
  }
  function withLabel(cv, name, dpr) { const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#6b6f78'; g.font = '600 11px sans-serif'; g.fillText(name, 10, 12); return cv; }

  // ---------- tablature ----------
  const TUNE = { guitar: [40, 45, 50, 55, 59, 64], bass: [28, 33, 38, 43] };
  function frets(notes, tuning) {
    let pos = 0; const out = [];
    const groups = []; notes.slice().sort((a, b) => a.b - b.b || a.p - b.p).forEach(n => { const g = groups[groups.length - 1]; if (g && Math.abs(g[0].b - n.b) < 0.02) g.push(n); else groups.push([n]); });
    groups.forEach(g => {
      const used = new Set();
      g.slice().sort((a, b) => b.p - a.p).forEach(n => {
        let best = null;
        tuning.forEach((open, s) => { const f = n.p - open; if (f < 0 || f > 20 || used.has(s)) return; const cost = Math.abs(f - pos) + (f > 12 ? 4 : 0) + (f === 0 ? -1 : 0); if (!best || cost < best.cost) best = { s, f, cost }; });
        if (best) { used.add(best.s); out.push({ n, s: best.s, f: best.f }); if (best.f) pos = pos * 0.6 + best.f * 0.4; }
        else out.push({ n, s: -1, f: null });
      });
    });
    return out;
  }
  function tab(cv, notes, o = {}) {
    const tuning = TUNE[o.kind || 'guitar'], meter = o.meter || 4, total = Math.max(meter, o.len || 0, ...notes.map(n => n.b + n.l)), strings = tuning.length;
    const W = o.width || Math.max(320, cv.parentElement.clientWidth - 4), gap = 13, rowH = (strings - 1) * gap + 40, perBar = Math.max(150, Math.min(260, W / 3)), barsPerRow = Math.max(1, Math.floor((W - 40) / perBar)), bars = Math.ceil(total / meter), rows = Math.ceil(bars / barsPerRow);
    const H = rows * rowH + 14, c = hiDPI(cv, W, H), fr = frets(notes, tuning), bw = (W - 40) / barsPerRow;
    c.fillStyle = '#0a0d13'; c.fillRect(0, 0, W, H);
    const xy = b => { const bar = Math.floor(b / meter), row = Math.floor(bar / barsPerRow), x = 30 + (bar % barsPerRow) * bw + 10 + ((b - bar * meter) / meter) * (bw - 18); return { x, y: 18 + row * rowH, row }; };
    for (let r = 0; r < rows; r++) { const y = 18 + r * rowH; c.strokeStyle = 'rgba(233,237,242,.35)'; for (let s = 0; s < strings; s++) { c.beginPath(); c.moveTo(30, y + s * gap + 0.5); c.lineTo(W - 10, y + s * gap + 0.5); c.stroke(); } c.fillStyle = '#8b95a5'; c.font = '10px ' + UI.css('--f-mono'); tuning.slice().reverse().forEach((t, s) => c.fillText(Theory.SHARP[Theory.pc(t)], 12, y + s * gap + 4)); for (let k = 0; k <= barsPerRow; k++) { const x = 30 + k * bw; c.fillRect(x, y, 1, (strings - 1) * gap); if (k < barsPerRow && r * barsPerRow + k < bars) c.fillText(r * barsPerRow + k + 1, x + 3, y - 5); } }
    c.font = '600 11px ' + UI.css('--f-mono');
    fr.forEach(({ n, s, f }) => { const { x, y } = xy(n.b); if (s < 0) { c.fillStyle = '#ef6b5b'; c.fillText('?', x, y - 2); return; } const yy = y + (strings - 1 - s) * gap; const t = String(f), w = c.measureText(t).width + 4; c.fillStyle = '#0a0d13'; c.fillRect(x - 2, yy - 6, w, 12); c.fillStyle = n.c != null && n.c < 0.4 ? '#8b95a5' : '#ffcf7a'; c.fillText(t, x, yy + 4); });
    return { xOfBeat: b => xy(b) };
  }
  // ---------- keyboard diagram ----------
  function keys(cv, highlight, o = {}) {
    const lo = o.lo ?? 48, hi = o.hi ?? 72, whites = []; for (let p = lo; p <= hi; p++) if (!Theory.isBlack(p)) whites.push(p);
    const W = o.width || whites.length * 14, H = o.height || 52, ww = W / whites.length, c = hiDPI(cv, W, H), set = new Map((highlight || []).map(h => typeof h === 'number' ? [h, o.color || '#f4a640'] : [h.p, h.color]));
    whites.forEach((p, i) => { c.fillStyle = set.has(p) ? set.get(p) : '#e8ebef'; c.fillRect(i * ww + 0.5, 0, ww - 1, H); });
    whites.forEach((p, i) => { if (p + 1 <= hi && Theory.isBlack(p + 1)) { const x = (i + 1) * ww - ww * 0.3; c.fillStyle = set.has(p + 1) ? set.get(p + 1) : '#1b2027'; c.fillRect(x, 0, ww * 0.6, H * 0.6); } });
    if (o.labels) { c.font = '9px ' + UI.css('--f-mono'); whites.forEach((p, i) => { if (set.has(p) || Theory.pc(p) === 0) { c.fillStyle = '#111'; c.fillText(Theory.name(p), i * ww + 2, H - 4); } }); }
  }
  return { draw, pages, tab, frets, keys, ensureFont, spell, events, TUNE };
})();
