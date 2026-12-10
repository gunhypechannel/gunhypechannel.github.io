// sampler.js - Sampler: crop any part of a song or stem into samples. Zoomable waveform with beat/bar snapping,
// draggable start/end markers, multiple regions, pitch/tempo/speed, fades, reverse, seamless loops, slicing to pads,
// and a combiner that joins samples into a new arrangement.
'use strict';
(() => {
  const COLORS = ['#f4a640', '#6fb6ff', '#7ee081', '#e9724c', '#b18cf0', '#8fd3d6', '#e8c547', '#ef8e5f'];
  const DEF = () => ({ gain: 0, pitch: 0, tempo: 100, speed: 1, fadeIn: 5, fadeOut: 20, reverse: false, normalize: false, loop: true, xfade: 30, barLock: true });
  const st = () => S.smp || (S.smp = { source: 'song', view: null, sel: null, snap: 'beat', regions: [], cur: null, slices: [], sliceMode: 'beats', sliceN: 8, combo: [], comboXf: 15, params: DEF(), loopPlay: true });
  let rendered = new Map(); // region/param hash -> AudioBuffer
  function sourceBuf() {
    const r = curSong(), s = st(); if (!r) return null;
    if (s.source === 'stem:instrumental') return r.instBuf || r.buffer;
    if (s.source === 'stem:fusion') return r.fusionBuf || r.buffer;
    if (s.source.startsWith('stem:') && r.stemBufs) return r.stemBufs[s.source.slice(5)] || r.buffer;
    if (s.source.startsWith('lib:') && S.libBufs && S.libBufs[s.source.slice(4)]) return S.libBufs[s.source.slice(4)];
    return r.buffer;
  }
  const seqOf = () => { const r = curSong(); return r ? Song.seq(r) : null; };
  const hasGrid = () => !st().source.startsWith('lib:') && !!seqOf();
  function snapT(t) {
    const s = st(), q = seqOf(); if (!hasGrid() || s.snap === 'off') return t;
    const unit = s.snap === 'bar' ? q.meter : s.snap === 'half' ? 0.5 : s.snap === '16th' ? 0.25 : 1;
    const b = Song.secToBeat(q, t); return Math.max(0, Song.beatToSec(q, Math.round(b / unit) * unit));
  }
  // ---------- processing ----------
  function pkey(a, b, p, buf) { return [a.toFixed(4), b.toFixed(4), JSON.stringify(p), buf.length, buf.sampleRate].join('|'); }
  async function process(buf, a, b, p, loopMode) {
    const k = pkey(a, b, { ...p, loopMode }, buf); if (rendered.has(k)) return rendered.get(k);
    const sr = buf.sampleRate, i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(buf.length, Math.ceil(b * sr));
    const chs = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) {
      let x = buf.getChannelData(c).slice(i0, i1);
      if (p.reverse) x.reverse();
      const tf = 100 / p.tempo, total = tf * Math.pow(2, p.pitch / 12);
      if (Math.abs(total - 1) > 1e-3) { const str = DSP2.stretch(x, total, sr); x = Math.abs(p.pitch) > 1e-3 ? DSP2.resampleLinear(str, Math.round(x.length * tf)) : str; }
      if (Math.abs(p.speed - 1) > 1e-3) x = DSP2.resampleLinear(x, Math.max(16, Math.round(x.length / p.speed)));
      // seamless loop: the tail is cross-faded (equal power) into the head, so end -> start has no step
      if (loopMode && p.xfade > 0) { const n = Math.min(Math.floor(p.xfade / 1000 * sr), Math.floor(x.length / 3)); if (n > 8) { const L = x.length - n, y = x.slice(0, L); for (let i = 0; i < n; i++) { const t = i / n; y[i] = x[i] * Math.sin(t * Math.PI / 2) + x[L + i] * Math.cos(t * Math.PI / 2); } x = y; } }
      if (!loopMode || p.xfade <= 0) { const fi = Math.min(x.length, Math.floor(p.fadeIn / 1000 * sr)), fo = Math.min(x.length, Math.floor(p.fadeOut / 1000 * sr)); for (let i = 0; i < fi; i++) x[i] *= i / fi; for (let i = 0; i < fo; i++) x[x.length - 1 - i] *= i / fo; }
      chs.push(x);
    }
    if (chs.length === 1) chs.push(chs[0].slice());
    let g = Math.pow(10, p.gain / 20);
    if (p.normalize) { let pk = 0; chs.forEach(x => { for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i])); }); if (pk > 0) g = 0.95 / pk; }
    const out = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, chs[0].length), sampleRate: sr });
    chs.forEach((x, c) => { if (g !== 1) for (let i = 0; i < x.length; i++) x[i] *= g; out.copyToChannel(x, c); });
    if (rendered.size > 24) rendered = new Map([...rendered].slice(-12));
    rendered.set(k, out); return out;
  }
  const region = () => { const s = st(); return s.regions.find(r => r.id === s.cur) || null; };
  const span = () => { const s = st(), rg = region(); return rg ? [rg.a, rg.b] : s.sel; };
  const params = () => { const rg = region(); return rg ? rg.params : st().params; };
  async function playSpan(loop) {
    const sp = span(), buf = sourceBuf(); if (!sp || !buf) return toast('Drag across the waveform to select a part first.');
    setStatus('Preparing sample', 0.4);
    const out = await process(buf, sp[0], sp[1], params(), loop); setStatus('Sample ready', 1);
    st().playing = 'span'; Player.play([{ buf: out }], loop ? { loop: [0, out.duration], from: 0 } : { from: 0 });
  }
  function toggle() { if (Player.playing) { Player.stop(); return; } if (span()) playSpan(st().loopPlay); else { const buf = sourceBuf(); if (buf) { st().playing = 'all'; Player.play([{ buf }], { from: Player.pos() }); } } }
  // one-shot pads (overlapping, not through the transport)
  let padSrc = new Map();
  async function playPad(i) {
    const s = st(), sl = s.slices[i], buf = sourceBuf(); if (!sl || !buf) return;
    const out = await process(buf, sl[0], sl[1], { ...params(), fadeIn: 3, fadeOut: 12 }, false), ctx = AC(); await ctx.resume();
    const src = ctx.createBufferSource(); src.buffer = out; src.connect(ctx.destination); src.start(); padSrc.set(i, src);
    const el = document.querySelector(`[data-pad="${i}"]`); if (el) { el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), Math.min(600, out.duration * 1000)); }
  }
  function commit() { const s = st(); Hist.commit('sampler', { regions: s.regions, sel: s.sel, cur: s.cur, slices: s.slices }); }
  function apply(o) { if (!o) return; Object.assign(st(), o); UI.refresh(); }

  // ---------- render ----------
  function render(m) {
    const r = curSong(), s = st();
    if (!r) { m.innerHTML = `<div class="card stack"><h2>No song yet</h2><p class="muted">Add a song on the Song page first; the sampler opens it here.</p><button class="primary" id="toStudio">Go to Studio</button></div>`; m.querySelector('#toStudio').onclick = () => go('studio'); return; }
    if (S.samplerSource) { s.source = S.samplerSource; S.samplerSource = null; s.view = null; }
    const buf = sourceBuf(), q = seqOf(), dur = buf.duration;
    if (!s.view || s.view[1] > dur + 0.01 || s._srcDur !== dur) { s.view = [0, dur]; s._srcDur = dur; }
    const sp = span(), p = params(), rg = region();
    const srcOpts = [['song', 'Full song']].concat(r.instBuf ? [['stem:instrumental', 'Instrumental (no vocals)']] : []).concat(r.fusionBuf ? [['stem:fusion', 'Song Fuser mix']] : []).concat(r.stemBufs ? Object.keys(r.stemBufs).map(k => ['stem:' + k, 'Stem: ' + k]) : []).concat(Object.keys(S.libBufs || {}).map(k => ['lib:' + k, 'Library: ' + ((S.libNames || {})[k] || k)]));
    const len = sp ? sp[1] - sp[0] : 0, beats = sp && hasGrid() ? (Song.secToBeat(q, sp[1]) - Song.secToBeat(q, sp[0])) : 0;
    const notesIn = sp && hasGrid() ? Song.slice(q, Song.secToBeat(q, sp[0]), Song.secToBeat(q, sp[1])) : null;
    m.innerHTML = `<div class="stack">
      <div class="card stack">
        <div class="row between"><div class="row"><h2>Sampler</h2><select id="smSrc" aria-label="Source">${srcOpts.map(([v, l]) => `<option value="${v}" ${v === s.source ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${!r.stemBufs ? '<button id="smStems" class="ghost">Separate stems…</button>' : ''}</div>
          <div class="toolbar">
            <span class="small muted">Snap</span><span class="seg">${[['off', 'Off'], ['16th', '1/16'], ['half', '1/8'], ['beat', 'Beat'], ['bar', 'Bar']].map(([v, l]) => `<button data-snap="${v}" class="${s.snap === v ? 'on' : ''}" ${!hasGrid() && v !== 'off' ? 'disabled' : ''}>${l}</button>`).join('')}</span>
            <span class="sep"></span>
            <button class="icon" id="zIn" title="Zoom in" aria-label="Zoom in"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M11 8v6M8 11h6M16 16l4 4"/></svg></button>
            <button class="icon" id="zOut" title="Zoom out" aria-label="Zoom out"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M8 11h6M16 16l4 4"/></svg></button>
            <button id="zSel" ${sp ? '' : 'disabled'}>Zoom to selection</button><button id="zFit">Whole song</button>
          </div></div>
        <div class="ph-host" style="position:relative"><canvas id="smWave"></canvas></div>
        <canvas id="smOver" aria-label="Overview: drag to move the zoomed view"></canvas>
        <div class="row between">
          <div class="row">
            <button class="primary" id="smPlay">${Player.playing ? 'Stop' : sp ? 'Play selection' : 'Play'}</button>
            <label class="row small"><input type="checkbox" id="smLoopPlay" ${s.loopPlay ? 'checked' : ''}> Loop</label>
            <button id="smAdd" ${sp && !rg ? '' : 'disabled'}>Add as region</button>
            <button id="smClear" ${sp ? '' : 'disabled'}>Clear selection</button>
          </div>
          <div class="small mono muted" id="smRead">${sp ? `${fmtSec(sp[0])} → ${fmtSec(sp[1])} · ${len.toFixed(3)} s${hasGrid() ? ` · ${beats.toFixed(2)} beats (${(beats / q.meter).toFixed(2)} bars) · bar ${Song.barBeat(q, Song.secToBeat(q, sp[0]))}` : ''}` : 'Drag across the waveform to select. Drag the handles to adjust.'}</div>
        </div>
        ${sp ? `<div class="row small"><span class="muted">Nudge start</span><button data-nudge="a,-1">◀</button><button data-nudge="a,1">▶</button><span class="muted">end</span><button data-nudge="b,-1">◀</button><button data-nudge="b,1">▶</button><span class="dim">${hasGrid() && s.snap !== 'off' ? 'by one snap step' : 'by 10 ms'}</span></div>` : ''}
      </div>
      <div class="grid2">
        <div class="stack">
          <div class="card stack"><div class="row between"><h2>${rg ? esc(rg.name) : 'Selection'} settings</h2>${rg ? '<span class="pill">Saved region</span>' : ''}</div>
            ${slider('pitch', 'Pitch', -12, 12, 1, p.pitch, v => (v > 0 ? '+' : '') + v + ' st')}
            ${slider('tempo', 'Tempo (pitch kept)', 50, 200, 1, p.tempo, v => v + '%')}
            ${slider('speed', 'Speed (pitch follows)', 0.5, 2, 0.01, p.speed, v => (+v).toFixed(2) + '×')}
            ${slider('gain', 'Gain', -24, 12, 0.5, p.gain, v => (v > 0 ? '+' : '') + v + ' dB')}
            ${slider('fadeIn', 'Fade in', 0, 2000, 5, p.fadeIn, v => v + ' ms')}
            ${slider('fadeOut', 'Fade out', 0, 4000, 5, p.fadeOut, v => v + ' ms')}
            ${slider('xfade', 'Loop crossfade', 0, 500, 5, p.xfade, v => v + ' ms')}
            <div class="row"><label class="row small"><input type="checkbox" id="pRev" ${p.reverse ? 'checked' : ''}> Reverse</label><label class="row small"><input type="checkbox" id="pNorm" ${p.normalize ? 'checked' : ''}> Normalize</label>
              ${hasGrid() ? `<span class="sep"></span><label class="small muted" for="pBpm">Match BPM</label><input type="number" id="pBpm" min="40" max="240" step="0.1" value="${(q.bpm * p.tempo / 100).toFixed(1)}"><button id="pBars" ${sp ? '' : 'disabled'}>Snap length to whole bars</button>` : ''}</div>
            <div class="row"><button class="primary" id="smSave" ${sp ? '' : 'disabled'}>Save sample</button><button id="smWav" ${sp ? '' : 'disabled'}>Download WAV</button><button id="smMp3" ${sp ? '' : 'disabled'}>MP3</button><button id="smLoop" ${sp ? '' : 'disabled'}>Game loop</button><button id="smRemix" ${sp && hasGrid() ? '' : 'disabled'}>Remix this part</button><button id="smLearn" ${sp && hasGrid() ? '' : 'disabled'}>Learn this part</button><button id="smReset">Reset settings</button></div>
          </div>
          <div class="card stack"><div class="row between"><h2>Slices</h2><div class="row"><select id="slMode">${[['beats', 'Every beat'], ['halfbeats', 'Every 1/8'], ['bars', 'Every bar'], ['onsets', 'At transients'], ['equal', 'Equal parts']].map(([v, l]) => `<option value="${v}" ${s.sliceMode === v ? 'selected' : ''} ${!hasGrid() && ['beats', 'halfbeats', 'bars'].includes(v) ? 'disabled' : ''}>${l}</option>`).join('')}</select>${s.sliceMode === 'equal' ? `<input type="number" id="slN" min="2" max="32" value="${s.sliceN}">` : ''}<button id="slGo" ${sp ? '' : 'disabled'}>Slice selection</button></div></div>
            ${s.slices.length ? `<div class="pads">${s.slices.slice(0, 32).map((sl, i) => `<button class="pad" data-pad="${i}"><b>${i + 1}</b><span class="mono">${(sl[1] - sl[0]).toFixed(2)}s</span></button>`).join('')}</div><div class="row"><span class="small muted">Tap pads, or press keys 1–9 on a computer.</span><button id="slSave">Save slices to library</button><button id="slZip">Export slices (.zip)</button><button id="slClear">Clear</button></div>` : '<p class="hint muted small">Cut the selection into playable pads by beat, bar, transient, or equal parts.</p>'}
          </div>
        </div>
        <div class="stack">
          <div class="card stack"><h2>What's inside</h2>${notesIn ? insideHtml(notesIn, q) : '<p class="hint muted small">Select a part of the song to see its notes, chords and instruments. They are saved with the sample.</p>'}</div>
          <div class="card stack"><div class="row between"><h2>Regions</h2><span class="small muted">${s.regions.length}</span></div>
            ${s.regions.length ? `<div class="regions">${s.regions.map(x => `<div class="region ${x.id === s.cur ? 'sel' : ''}" style="--c:${x.color}"><i></i><button class="ghost" data-rsel="${x.id}" style="justify-content:flex-start;min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(x.name)} <span class="small muted mono">${(x.b - x.a).toFixed(2)}s</span></button><div class="row"><button data-rcombo="${x.id}" title="Add to combiner">+ Combine</button><button data-rdel="${x.id}" aria-label="Delete region">✕</button></div></div>`).join('')}</div>` : '<p class="hint muted small">Save several parts of the same song as regions. Each keeps its own settings.</p>'}
            ${s.cur ? '<button id="rNone">Back to free selection</button>' : ''}
          </div>
          <div class="card stack"><div class="row between"><h2>Combine</h2><span class="small muted">Join samples into a new arrangement</span></div>
            ${s.combo.length ? `<div class="regions">${s.combo.map((c, i) => { const x = s.regions.find(r2 => r2.id === c.id); return x ? `<div class="region" style="--c:${x.color}"><i></i><span class="small">${i + 1}. ${esc(x.name)}</span><div class="row"><label class="small muted">×</label><input type="number" min="1" max="16" value="${c.reps}" data-creps="${i}" aria-label="Repeats"><button data-cup="${i}" ${i ? '' : 'disabled'} aria-label="Move up">↑</button><button data-cdel="${i}" aria-label="Remove">✕</button></div></div>` : ''; }).join('')}</div>
              <div class="row">${slider('comboXf', 'Crossfade', 0, 200, 5, s.comboXf, v => v + ' ms').replace('class="slider"', 'class="slider" style="flex:1"')}</div>
              <div class="row"><button class="primary" id="cPlay">Play combination</button><button id="cSave">Save as sample</button><button id="cWav">Download WAV</button></div>` : '<p class="hint muted small">Add regions with "+ Combine" to chain them, repeat them and play the result.</p>'}
          </div>
        </div>
      </div>
    </div>`;
    wire(m, r, buf, q);
  }
  function slider(id, label, min, max, step, val, fmt) { return `<div class="slider"><label for="p_${id}">${label}</label><input type="range" id="p_${id}" min="${min}" max="${max}" step="${step}" value="${val}" data-fmt="${id}"><output id="o_${id}">${fmt(val)}</output></div>`; }
  const FMT = { pitch: v => (v > 0 ? '+' : '') + v + ' st', tempo: v => v + '%', speed: v => (+v).toFixed(2) + '×', gain: v => (v > 0 ? '+' : '') + v + ' dB', fadeIn: v => v + ' ms', fadeOut: v => v + ' ms', xfade: v => v + ' ms', comboXf: v => v + ' ms' };
  function insideHtml(sl, q) {
    const parts = sl.parts.filter(p => p.notes.length), chords = (sl.chords || []).filter(c => !c.nc).map(c => Theory.chordName(c, q.key));
    return `<div class="instlist">${parts.map(p => `<div class="inst" style="--c:${p.color}"><i></i><span><b>${esc(p.name)}</b><br><span class="small muted">${p.notes.length} ${p.role === 'drums' ? 'hits' : 'notes'}${p.role !== 'drums' ? ': ' + p.notes.slice(0, 8).map(n => Theory.name(n.p, q.key)).join(' ') + (p.notes.length > 8 ? ' …' : '') : ''}</span></span><span class="pill">${esc(Inst.info(p.inst).name)}</span></div>`).join('') || '<p class="muted small">No notes detected in this part.</p>'}</div>${chords.length ? `<div class="chips">${[...new Set(chords)].map(c => `<span class="chip">${esc(c)}</span>`).join('')}</div>` : ''}`;
  }
  function wire(m, r, buf, q) {
    const s = st(), dur = buf.duration;
    // ---------- main waveform ----------
    const cv = m.querySelector('#smWave'), W = Math.max(300, cv.parentElement.clientWidth), H = 190;
    const draw = () => {
      const c = hiDPI(cv, W, H), [v0, v1] = s.view, xT = t => (t - v0) / (v1 - v0) * W;
      { const bg = c.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#070918'); bg.addColorStop(1, '#0b0d22'); c.fillStyle = bg; c.fillRect(0, 0, W, H); }
      if (hasGrid()) { const b0 = Math.floor(Song.secToBeat(q, v0)), b1 = Math.ceil(Song.secToBeat(q, v1)), pxBeat = W / ((v1 - v0) * q.bpm / 60); for (let b = b0; b <= b1; b++) { const x = xT(Song.beatToSec(q, b)); const bar = b % q.meter === 0; if (!bar && pxBeat < 6) continue; c.fillStyle = bar ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.05)'; c.fillRect(x, 0, 1, H); if (bar && pxBeat * q.meter > 28) { c.fillStyle = 'rgba(233,237,242,.5)'; c.font = '10px ' + UI.css('--f-mono'); c.fillText(b / q.meter + 1, x + 3, 11); } } }
      s.regions.forEach(rg => { if (rg.b < v0 || rg.a > v1) return; c.fillStyle = rg.color + '22'; c.fillRect(xT(rg.a), 14, xT(rg.b) - xT(rg.a), H - 14); c.fillStyle = rg.color; c.fillRect(xT(rg.a), 14, Math.max(2, xT(rg.b) - xT(rg.a)), 3); });
      drawPeaksHolo(c, bufPeaks(buf, W, v0, v1), 0, 18, W, H - 22);
      const sp = span(); if (sp) { const a = xT(sp[0]), b = xT(sp[1]); c.fillStyle = 'rgba(155,140,255,.18)'; c.fillRect(a, 0, b - a, H); c.fillStyle = '#9b8cff'; [a, b].forEach(x => { c.fillRect(x - 1, 0, 2, H); c.beginPath(); c.moveTo(x - 7, 0); c.lineTo(x + 7, 0); c.lineTo(x, 10); c.fill(); c.fillRect(x - 5, H - 14, 10, 14); }); }
      s.slices.forEach(sl => { const x = xT(sl[0]); if (x >= 0 && x <= W) { c.fillStyle = 'rgba(255,207,122,.7)'; c.fillRect(x, H - 30, 1, 30); } });
    };
    draw();
    const ph = UI.playhead(UI.hostFor(cv), t => { const sp = span(); const abs = s.playing === 'span' && sp ? sp[0] + t * (Player.rate || 1) : t; return (abs - s.view[0]) / (s.view[1] - s.view[0]) * W; }, W);
    Player.onFrame(t => { ph(t); const sp = span(); const abs = s.playing === 'span' && sp ? sp[0] + t : t; if (hasGrid()) setClock(Song.barBeat(q, Song.secToBeat(q, abs))); }, 'sampler-wave');
    const tOf = x => s.view[0] + x / W * (s.view[1] - s.view[0]);
    let drag = null; const pts = new Map();
    cv.style.touchAction = 'pan-y';
    cv.onpointerdown = e => {
      pts.set(e.pointerId, e.offsetX); cv.setPointerCapture(e.pointerId);
      if (pts.size === 2) { const xs = [...pts.values()]; drag = { pinch: true, d0: Math.abs(xs[0] - xs[1]), v: s.view.slice(), mid: tOf((xs[0] + xs[1]) / 2) }; return; }
      const sp = span(), t = tOf(e.offsetX), tol = (s.view[1] - s.view[0]) / W * 12;
      if (sp && Math.abs(t - sp[0]) < tol) drag = { edge: 'a' }; else if (sp && Math.abs(t - sp[1]) < tol) drag = { edge: 'b' };
      else { if (s.cur) { s.cur = null; } drag = { edge: 'new', t0: snapT(t) }; s.sel = [drag.t0, drag.t0]; }
      e.preventDefault();
    };
    cv.onpointermove = e => {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, e.offsetX);
      if (!drag) { const sp = span(), t = tOf(e.offsetX), tol = (s.view[1] - s.view[0]) / W * 12; cv.style.cursor = sp && (Math.abs(t - sp[0]) < tol || Math.abs(t - sp[1]) < tol) ? 'ew-resize' : 'crosshair'; return; }
      if (drag.pinch && pts.size === 2) { const xs = [...pts.values()], d = Math.abs(xs[0] - xs[1]) || 1, w0 = drag.v[1] - drag.v[0], w = Math.max(0.05, Math.min(dur, w0 * drag.d0 / d)); s.view = clampView([drag.mid - w / 2, drag.mid + w / 2], dur); draw(); return; }
      const t = Math.max(0, Math.min(dur, snapT(tOf(e.offsetX)))), sp = span(); if (!sp) return;
      const target = region() || s; const arr = target === s ? s.sel : [target.a, target.b];
      if (drag.edge === 'new') s.sel = [Math.min(drag.t0, t), Math.max(drag.t0, t)]; // (a new selection: nothing else may overwrite it)
      else { if (drag.edge === 'a') arr[0] = Math.min(t, arr[1] - 0.01); else arr[1] = Math.max(t, arr[0] + 0.01); if (target !== s) { target.a = arr[0]; target.b = arr[1]; } else s.sel = arr; }
      draw(); const rd = document.getElementById('smRead'); const sp2 = span(); if (rd && sp2) rd.textContent = `${fmtSec(sp2[0])} → ${fmtSec(sp2[1])} · ${(sp2[1] - sp2[0]).toFixed(3)} s`;
    };
    cv.onpointerup = cv.onpointercancel = e => { pts.delete(e.pointerId); if (!drag) return; const was = drag; drag = null; if (was.pinch) return; const sp = span(); if (sp && sp[1] - sp[0] < 0.02) { if (was.edge === 'new') { s.sel = null; Player.seek(tOf(e.offsetX)); } } commit(); UI.refresh(); };
    cv.onwheel = e => { if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) <= Math.abs(e.deltaY) && !e.shiftKey) { if (!e.altKey) return; } e.preventDefault(); const w = s.view[1] - s.view[0]; if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const d = (e.deltaX || e.deltaY) / W * w; s.view = clampView([s.view[0] + d, s.view[1] + d], dur); } else { const f = Math.exp(e.deltaY * 0.002), mid = tOf(e.offsetX), nw = Math.max(0.05, Math.min(dur, w * f)); s.view = clampView([mid - (mid - s.view[0]) * nw / w, mid + (s.view[1] - mid) * nw / w], dur); } draw(); drawOver(); };
    // ---------- overview ----------
    const ov = m.querySelector('#smOver'), OH = 34;
    const drawOver = () => { const c = hiDPI(ov, W, OH); c.fillStyle = '#0a0d13'; c.fillRect(0, 0, W, OH); drawPeaks(c, bufPeaks(buf, W), 0, 2, W, OH - 4, 'rgba(122,162,247,.35)'); s.regions.forEach(rg => { c.fillStyle = rg.color + '55'; c.fillRect(rg.a / dur * W, 0, (rg.b - rg.a) / dur * W, OH); }); c.strokeStyle = '#9b8cff'; c.lineWidth = 1.5; c.strokeRect(s.view[0] / dur * W + 0.75, 0.75, Math.max(3, (s.view[1] - s.view[0]) / dur * W - 1.5), OH - 1.5); };
    drawOver();
    let od = null; ov.onpointerdown = e => { ov.setPointerCapture(e.pointerId); od = { x: e.offsetX, v: s.view.slice() }; const t = e.offsetX / W * dur, w = s.view[1] - s.view[0]; if (t < s.view[0] || t > s.view[1]) { s.view = clampView([t - w / 2, t + w / 2], dur); od.v = s.view.slice(); draw(); drawOver(); } };
    ov.onpointermove = e => { if (!od) return; const d = (e.offsetX - od.x) / W * dur; s.view = clampView([od.v[0] + d, od.v[1] + d], dur); draw(); drawOver(); };
    ov.onpointerup = () => od = null;
    const zoom = f => { const w = s.view[1] - s.view[0], mid = (s.view[0] + s.view[1]) / 2, nw = Math.max(0.05, Math.min(dur, w * f)); s.view = clampView([mid - nw / 2, mid + nw / 2], dur); draw(); drawOver(); };
    m.querySelector('#zIn').onclick = () => zoom(0.5); m.querySelector('#zOut').onclick = () => zoom(2);
    m.querySelector('#zFit').onclick = () => { s.view = [0, dur]; draw(); drawOver(); };
    m.querySelector('#zSel').onclick = () => { const sp = span(); if (!sp) return; const pad = (sp[1] - sp[0]) * 0.15; s.view = clampView([sp[0] - pad, sp[1] + pad], dur); draw(); drawOver(); };
    // ---------- controls ----------
    m.querySelector('#smSrc').onchange = e => { s.source = e.target.value; s.view = null; rendered.clear(); UI.refresh(); };
    const ss = m.querySelector('#smStems'); if (ss) ss.onclick = () => go('stems');
    m.querySelectorAll('[data-snap]').forEach(b => b.onclick = () => { s.snap = b.dataset.snap; UI.refresh(); });
    m.querySelector('#smPlay').onclick = toggle;
    m.querySelector('#smLoopPlay').onchange = e => { s.loopPlay = e.target.checked; };
    m.querySelector('#smClear').onclick = () => { commit(); s.sel = null; s.cur = null; UI.refresh(); };
    m.querySelector('#smAdd').onclick = async () => { const sp = s.sel; if (!sp) return; commit(); const n = s.regions.length + 1, name = `Region ${n}`; const rg = { id: uid('rg'), name, a: sp[0], b: sp[1], color: COLORS[(n - 1) % COLORS.length], params: { ...s.params } }; s.regions.push(rg); s.cur = rg.id; s.sel = null; UI.refresh(); toast(`${name} added`); };
    m.querySelectorAll('[data-nudge]').forEach(b => b.onclick = () => { const [edge, d] = b.dataset.nudge.split(','), sp = span(); if (!sp) return; commit(); let step = 0.01; if (hasGrid() && s.snap !== 'off') step = (s.snap === 'bar' ? q.meter : s.snap === 'half' ? 0.5 : s.snap === '16th' ? 0.25 : 1) * 60 / q.bpm; const rg = region(); const arr = rg ? [rg.a, rg.b] : s.sel.slice(); if (edge === 'a') arr[0] = Math.max(0, Math.min(arr[1] - 0.01, arr[0] + d * step)); else arr[1] = Math.min(dur, Math.max(arr[0] + 0.01, arr[1] + d * step)); if (rg) { rg.a = arr[0]; rg.b = arr[1]; } else s.sel = arr; UI.refresh(); });
    // params
    m.querySelectorAll('[data-fmt]').forEach(el => { el.oninput = () => { const k = el.dataset.fmt, v = +el.value; document.getElementById('o_' + k).textContent = FMT[k](v); if (k === 'comboXf') s.comboXf = v; else params()[k] = v; }; el.onchange = () => { commit(); if (Player.playing && s.playing === 'span') playSpan(s.loopPlay); }; });
    m.querySelector('#pRev').onchange = e => { commit(); params().reverse = e.target.checked; };
    m.querySelector('#pNorm').onchange = e => { commit(); params().normalize = e.target.checked; };
    const pb = m.querySelector('#pBpm'); if (pb) pb.onchange = () => { const v = +pb.value; if (v >= 40 && v <= 240) { commit(); params().tempo = Math.round(v / q.bpm * 1000) / 10; UI.refresh(); } };
    const pBars = m.querySelector('#pBars'); if (pBars) pBars.onclick = () => { const sp = span(); if (!sp) return; commit(); const b0 = Math.round(Song.secToBeat(q, sp[0])), nb = Math.max(1, Math.round((Song.secToBeat(q, sp[1]) - b0) / q.meter)) * q.meter, a = Song.beatToSec(q, b0), b = Song.beatToSec(q, b0 + nb); const rg = region(); if (rg) { rg.a = a; rg.b = b; } else s.sel = [a, b]; toast(`Loop set to ${nb / q.meter} bar${nb / q.meter > 1 ? 's' : ''} starting on beat ${Song.barBeat(q, b0)}`); UI.refresh(); };
    m.querySelector('#smReset').onclick = () => { commit(); const rg = region(); if (rg) rg.params = DEF(); else s.params = DEF(); UI.refresh(); };
    m.querySelector('#smSave').onclick = () => saveSample();
    m.querySelector('#smMp3').onclick = async e => { const sp = span(); if (!sp || !(await IO.rightsOK())) return; const out = await process(buf, sp[0], sp[1], params(), false); await Sections.studio.cut.downloadPart(e.currentTarget || m.querySelector('#smMp3'), out, IO.safeName((region() || {}).name || 'sample'), 'mp3'); };
    m.querySelector('#smLoop').onclick = async () => { const sp = span(); if (!sp) return; const out = await process(buf, sp[0], sp[1], params(), false), t = (params().tempo || 100) / 100 * (params().speed || 1);
      /* with the song's beat grid the loop is cut to whole bars; without one (a library file) the selection is the loop */
      GameLoop.open(out, hasGrid() ? { bpm: q.bpm * t, meter: q.meter || 4, name: (region() || {}).name || 'sample' } : { bpm: 240 / out.duration, meter: 4, name: (region() || {}).name || 'sample' }); };
    m.querySelector('#smWav').onclick = async () => { const sp = span(); if (!sp || !(await IO.rightsOK())) return; const out = await process(buf, sp[0], sp[1], params(), false); IO.save(`${IO.safeName((region() || {}).name || 'sample')}.wav`, IO.wav(out)); };
    m.querySelector('#smRemix').onclick = () => { const sp = span(); go('remix', { remixRange: [Song.secToBeat(q, sp[0]), Song.secToBeat(q, sp[1])] }); };
    m.querySelector('#smLearn').onclick = () => { const sp = span(); go('teacher', { lessonRange: [Song.secToBeat(q, sp[0]), Song.secToBeat(q, sp[1])], lessonSource: 'song' }); };
    // slices
    m.querySelector('#slMode').onchange = e => { s.sliceMode = e.target.value; UI.refresh(); };
    const sn = m.querySelector('#slN'); if (sn) sn.onchange = () => { s.sliceN = Math.max(2, Math.min(32, +sn.value || 8)); };
    m.querySelector('#slGo').onclick = () => {
      const sp = span(); if (!sp) return; commit(); const [a, b] = sp, cuts = [a];
      if (s.sliceMode === 'onsets') { const sr = buf.sampleRate, x = buf.getChannelData(0).slice(Math.floor(a * sr), Math.floor(b * sr)); DSP2.onsets(x, sr).forEach(t => { if (t > 0.03 && a + t < b - 0.03) cuts.push(a + t); }); }
      else if (s.sliceMode === 'equal') for (let i = 1; i < s.sliceN; i++) cuts.push(a + (b - a) * i / s.sliceN);
      else { const unit = s.sliceMode === 'bars' ? q.meter : s.sliceMode === 'halfbeats' ? 0.5 : 1; for (let bt = Math.ceil(Song.secToBeat(q, a) / unit + 1e-6) * unit; Song.beatToSec(q, bt) < b - 0.02; bt += unit) cuts.push(Song.beatToSec(q, bt)); }
      cuts.push(b); s.slices = []; for (let i = 0; i < cuts.length - 1; i++) if (cuts[i + 1] - cuts[i] > 0.02) s.slices.push([cuts[i], cuts[i + 1]]);
      UI.refresh(); toast(`${s.slices.length} slices`);
    };
    m.querySelectorAll('[data-pad]').forEach(b => b.onpointerdown = e => { e.preventDefault(); playPad(+b.dataset.pad); });
    const sc = m.querySelector('#slClear'); if (sc) sc.onclick = () => { commit(); s.slices = []; UI.refresh(); };
    const sz = m.querySelector('#slZip'); if (sz) sz.onclick = async () => { if (!(await IO.rightsOK())) return; setStatus('Rendering slices', 0.3); const files = []; for (let i = 0; i < s.slices.length; i++) { const out = await process(buf, s.slices[i][0], s.slices[i][1], { ...params(), fadeIn: 3, fadeOut: 12 }, false); files.push({ name: `slice_${String(i + 1).padStart(2, '0')}.wav`, data: new Uint8Array(await IO.wav(out).arrayBuffer()) }); } setStatus('Slices ready', 1); IO.save(`${IO.safeName(seqOf().name)}_slices.zip`, Engine.zip(files)); };
    const sv = m.querySelector('#slSave'); if (sv) sv.onclick = async () => { for (let i = 0; i < s.slices.length; i++) await saveSample(s.slices[i], `${seqOf().name} slice ${i + 1}`, true); toast(`${s.slices.length} slices saved to My Library`); };
    // regions
    m.querySelectorAll('[data-rsel]').forEach(b => b.onclick = () => { s.cur = b.dataset.rsel; const rg = region(); if (rg && (rg.a < s.view[0] || rg.b > s.view[1])) { const pad = (rg.b - rg.a) * 0.2; s.view = clampView([rg.a - pad, rg.b + pad], dur); } UI.refresh(); });
    m.querySelectorAll('[data-rdel]').forEach(b => b.onclick = () => { commit(); s.regions = s.regions.filter(x => x.id !== b.dataset.rdel); s.combo = s.combo.filter(c => c.id !== b.dataset.rdel); if (s.cur === b.dataset.rdel) s.cur = null; UI.refresh(); });
    m.querySelectorAll('[data-rcombo]').forEach(b => b.onclick = () => { s.combo.push({ id: b.dataset.rcombo, reps: 1 }); UI.refresh(); });
    const rn = m.querySelector('#rNone'); if (rn) rn.onclick = () => { s.cur = null; UI.refresh(); };
    m.querySelectorAll('[data-creps]').forEach(el => el.onchange = () => { s.combo[+el.dataset.creps].reps = Math.max(1, Math.min(16, +el.value || 1)); });
    m.querySelectorAll('[data-cup]').forEach(b => b.onclick = () => { const i = +b.dataset.cup; [s.combo[i - 1], s.combo[i]] = [s.combo[i], s.combo[i - 1]]; UI.refresh(); });
    m.querySelectorAll('[data-cdel]').forEach(b => b.onclick = () => { s.combo.splice(+b.dataset.cdel, 1); UI.refresh(); });
    const cp = m.querySelector('#cPlay'); if (cp) cp.onclick = async () => { const out = await combine(buf); if (out) { s.playing = 'combo'; Player.play([{ buf: out }], { from: 0 }); } };
    const cs = m.querySelector('#cSave'); if (cs) cs.onclick = async () => { const out = await combine(buf); if (out) storeBuffer(out, `${seqOf().name} combination`, { combo: true }); };
    const cw = m.querySelector('#cWav'); if (cw) cw.onclick = async () => { if (!(await IO.rightsOK())) return; const out = await combine(buf); if (out) IO.save(`${IO.safeName(seqOf().name)}_combination.wav`, IO.wav(out)); };
  }
  function clampView([a, b], dur) { const w = Math.min(dur, b - a); if (a < 0) { a = 0; b = w; } if (b > dur) { b = dur; a = dur - w; } return [Math.max(0, a), b]; }
  async function combine(buf) {
    const s = st(), pieces = [];
    for (const c of s.combo) { const rg = s.regions.find(x => x.id === c.id); if (!rg) continue; const out = await process(buf, rg.a, rg.b, rg.params, rg.params.loop && c.reps > 1); for (let k = 0; k < c.reps; k++) pieces.push(out); }
    if (!pieces.length) { toast('Add regions to the combiner first.'); return null; }
    const sr = pieces[0].sampleRate, xf = Math.floor(s.comboXf / 1000 * sr); let len = 0; pieces.forEach((p, i) => len += p.length - (i ? xf : 0));
    const out = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, len), sampleRate: sr });
    for (let ch = 0; ch < 2; ch++) { const d = new Float32Array(len); let pos = 0; pieces.forEach((p, i) => { const x = p.getChannelData(Math.min(ch, p.numberOfChannels - 1)), st0 = i ? pos - xf : 0; for (let j = 0; j < x.length; j++) { const k = st0 + j; if (k < 0 || k >= len) continue; let g = 1; if (i && j < xf) g = Math.sin(j / xf * Math.PI / 2); if (i < pieces.length - 1 && j > x.length - xf) g *= Math.cos((j - (x.length - xf)) / xf * Math.PI / 2); d[k] += x[j] * g; } pos = st0 + x.length; }); out.copyToChannel(d, ch); }
    return out;
  }
  async function storeBuffer(out, name, meta = {}) {
    const id = uid('smp'), wav = IO.wav(out);
    await Store.putBlob(id, wav);
    await Store.putItem({ id, type: 'sample', name, created: Date.now(), duration: out.duration, sampleRate: out.sampleRate, size: wav.size, ...meta });
    toast(`Saved "${esc(name)}" to My Library`); return id;
  }
  async function saveSample(spOverride, nameOverride, quiet) {
    const s = st(), sp = spOverride || span(), buf = sourceBuf(), q = seqOf(); if (!sp || !buf) return;
    const rg = region(), p = params(), out = await process(buf, sp[0], sp[1], spOverride ? { ...p, fadeIn: 3, fadeOut: 12 } : p, !spOverride && p.loop && s.loopPlay);
    let name = nameOverride || (rg ? rg.name : null); if (!name && !quiet) name = await Dialog.prompt('Save sample', `${q ? q.name : 'Sample'} ${fmtSec(sp[0]).replace(':', 'm')}`); if (!name) return;
    const meta = { source: s.source, songName: q ? q.name : '', songHash: curSong() && curSong().hash, start: sp[0], end: sp[1], params: p, loop: !spOverride && p.loop && s.loopPlay };
    if (q && hasGrid()) { const b0 = Song.secToBeat(q, sp[0]), b1 = Song.secToBeat(q, sp[1]); meta.bpm = +(q.bpm * p.tempo / 100 * p.speed).toFixed(2); meta.key = q.key; meta.beats = +(b1 - b0).toFixed(3); meta.seq = Song.slice(q, b0, b1); meta.instruments = meta.seq.parts.filter(x => x.notes.length).map(x => Inst.info(x.inst).name); }
    return storeBuffer(out, name, meta);
  }
  function key(e) { const n = +e.key; if (n >= 1 && n <= 9 && st().slices[n - 1]) playPad(n - 1); }
  Sections.sampler = {
    render, toggle, key, save: () => saveSample(),
    history: () => Hist.can('sampler'),
    undo() { const s = st(); apply(Hist.undo('sampler', { regions: s.regions, sel: s.sel, cur: s.cur, slices: s.slices })); },
    redo() { const s = st(); apply(Hist.redo('sampler', { regions: s.regions, sel: s.sel, cur: s.cur, slices: s.slices })); },
    state: () => { const s = st(); return { regions: s.regions, sel: s.sel, combo: s.combo, snap: s.snap, params: s.params }; },
    restore(o) { Object.assign(st(), o); }
  };
  Player.onState(() => { if (S.section !== 'sampler') return; const b = document.getElementById('smPlay'); if (b) b.textContent = Player.playing ? 'Stop' : span() ? 'Play selection' : 'Play'; });
})();
