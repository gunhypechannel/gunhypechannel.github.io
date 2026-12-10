// ui2.js - panels: Sounds, Mixer, Compare (+ refinement), Assistant, Export; shared action executor.
'use strict';
(() => {
  const { P_, canvas, css, COLOR, fmtT } = UI;
  const R = Engine.ROLE_LABEL;
  const meter = (v, c) => `<div class="meter"><i style="width:${DSP.clamp(v, 0, 100)}%;background:${c || (v > 75 ? 'var(--good)' : v > 50 ? 'var(--warn)' : 'var(--bad)')}"></i></div>`;
  let auditionSrc = null;
  async function playBuf(buf, offset = 0, dur) { const ctx = AC(); await ctx.resume(); try { auditionSrc && auditionSrc.stop(); } catch (e) { } const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination); s.start(0, offset, dur); auditionSrc = s; }

  // reference traits per role (same feature code as candidates)
  function refFor(role) {
    S.refTone = S.refTone && S.refTone.ref === S.ref ? S.refTone : { ref: S.ref };
    if (Engine.DRUMS.includes(role)) return S.analysis.timbre[role];
    if (!S.refTone[role]) { const a = S.analysis, ns = role === 'chords' ? chordsToNotes(a.chords).filter((n, i) => i % 3 === 0) : a[role]; S.refTone[role] = ns.length ? Engine.refToneFeatures(a, role, ns) : null; }
    return S.refTone[role];
  }
  function firstRefTime(role) {
    const a = S.analysis, sd = 60 / a.grid.bpm / 4;
    if (Engine.DRUMS.includes(role)) { let best = null; a.drums[role].forEach((bar, b) => bar.forEach((v, s) => { if (v && (!best || v > best.v + 0.15)) best = { v, t: a.grid.offset + (b * 16 + s) * sd }; })); return best && best.t; }
    const ns = role === 'chords' ? chordsToNotes(a.chords) : a[role]; const n = ns.find(x => x.len >= 3) || ns[0]; return n ? a.grid.offset + n.s * sd : null;
  }
  async function rank(role) { S.matches[role] = { running: true, list: [] }; UI.refresh(); const list = await Engine.match(role, refFor(role)); S.matches[role] = { list }; return list; }

  // ---------- Sounds ----------
  P_['Sounds'] = m => {
    const p = S.project;
    const traits = role => { const r = refFor(role); if (!r) return '<span class="muted">Not present in the reference.</span>'; return Engine.DRUMS.includes(role) ? `decay ${Math.round(r.decay * 1000)} ms · centre ${DSP.fmtHz(r.centroid)}${r.pitch ? ` · tuned ~${r.pitch} Hz` : ''}` : `harmonic brightness ${r.bright == null ? '?' : r.bright.toFixed(1) + ' dB'} · sustain ${r.sustain == null ? '?' : r.sustain.toFixed(1) + ' dB'} · median note ${DSP.noteName(r.pitch)}`; };
    m.innerHTML = `<div class="stack"><div class="card stack"><div class="row" style="justify-content:space-between"><h2>Sound matching</h2><button class="primary" id="rankAll">Rank every part and pick the closest</button></div>
      <p class="small muted">Each candidate is rendered, then measured with the same decay, spectral-centre, tuning and harmonic-brightness features taken from the reference at detected hits and notes. Your own samples join the ranking once added below. The original samples and presets can't be recovered from a mix; these are the closest of what's available.</p></div>
      <div class="grid">${Engine.ROLES.map(role => { const st = S.matches[role], ch = p.channels[role]; return `<div class="card stack" style="border-top:3px solid var(--${role})"><div class="row" style="justify-content:space-between"><h3 style="margin:0;color:var(--${role})">${R[role]}</h3><div class="row"><button data-refaud="${role}">Hear reference</button><button data-rank="${role}" ${st && st.running ? 'disabled' : ''}>${st && st.running ? 'Ranking…' : 'Rank'}</button></div></div>
        <div class="small">${traits(role)}</div>
        ${(st && st.list.length ? st.list : Engine.allCandidates(role).map(c => ({ ...c, score: null, notes: [] }))).map(c => `<div class="cand ${ch.preset === c.id ? 'chosen' : ''}"><div><b>${esc(c.name)}</b> ${c.sample ? '<span class="badge b-na">your sample</span>' : ''}<div class="small muted">${c.score == null ? 'not ranked yet' : esc(c.notes.join(', '))}</div>${c.score == null ? '' : meter(c.score)}</div>
          <div class="row" style="align-items:flex-start">${c.score == null ? '' : `<span class="score">${c.score}</span>`}<button data-aud="${role}|${c.id}">▶</button><button data-use="${role}|${c.id}" ${ch.preset === c.id ? 'disabled' : ''}>${ch.preset === c.id ? 'In use' : 'Use'}</button></div></div>`).join('')}
      </div>`; }).join('')}</div>
      <div class="card stack"><h3>Your sound library</h3><div class="row"><label for="sRole" class="small muted">Part</label><select id="sRole">${Engine.ROLES.map(r => `<option value="${r}">${R[r]}</option>`).join('')}</select>
        <label for="sRoot" class="small muted">Root note (pitched parts)</label><select id="sRoot">${Array.from({ length: 49 }, (_, i) => 24 + i).map(n => `<option value="${n}" ${n === 36 ? 'selected' : ''}>${DSP.noteName(n)}</option>`).join('')}</select>
        <button id="sAdd">Add samples…</button><input type="file" id="sIn" accept="audio/*" multiple hidden></div>
        <p class="small muted">${Engine.samples.size} sample${Engine.samples.size === 1 ? '' : 's'} loaded. Samples stay in this tab and are copied into the export pack only if you choose to.</p></div></div>`;
    m.querySelectorAll('[data-rank]').forEach(b => b.onclick = async () => { await rank(b.dataset.rank); UI.refresh(); });
    m.querySelectorAll('[data-aud]').forEach(b => b.onclick = async () => { const [role, id] = b.dataset.aud.split('|'), r = refFor(role); playBuf(await Engine.renderOne(role, Engine.preset(role, id), r && r.pitch && !Engine.DRUMS.includes(role) ? r.pitch : (role === 'bass' ? 40 : 64))); });
    m.querySelectorAll('[data-refaud]').forEach(b => b.onclick = () => { const t = firstRefTime(b.dataset.refaud); if (t == null) return toast('That part was not detected in the reference.'); playBuf(S.ref.buffer, Math.max(0, t - 0.01), Engine.DRUMS.includes(b.dataset.refaud) ? 0.5 : 1.6); });
    m.querySelectorAll('[data-use]').forEach(b => b.onclick = () => { const [role, id] = b.dataset.use.split('|'); commit(); p.channels[role].preset = id; afterChange(); toast(`${R[role]} now uses ${esc(Engine.preset(role, id).name)}. Notes and pattern unchanged.`, 3500, undo); });
    $('#rankAll').onclick = async () => { $('#rankAll').disabled = true; commit(); for (const role of Engine.ROLES) { if (!refFor(role)) continue; setStatus(`Ranking ${R[role]} candidates`, Engine.ROLES.indexOf(role) / 6); const list = await rank(role); if (list[0]) p.channels[role].preset = list[0].id; } setStatus('Closest sounds selected', 1); afterChange(); toast('Closest sound picked for every detected part', 3500, undo); };
    $('#sAdd').onclick = () => $('#sIn').click();
    $('#sIn').onchange = async e => { for (const f of e.target.files) { try { const buf = await AC().decodeAudioData(await f.arrayBuffer()); const id = 'u' + Date.now() + Math.random().toString(36).slice(2, 6); Engine.samples.set(id, { id, name: f.name.replace(/\.[^.]+$/, ''), role: $('#sRole').value, buffer: buf, rootMidi: +$('#sRoot').value, file: new Uint8Array(await f.arrayBuffer()), fileName: f.name }); delete S.matches[$('#sRole').value]; } catch (err) { toast(`Could not decode ${esc(f.name)}`); } } UI.refresh(); };
  };

  // ---------- Mixer ----------
  P_['Mixer'] = m => {
    const p = S.project, eq = p.master.eq;
    const sl = (id, label, min, max, step, val, fmt) => `<label for="${id}">${label}<span class="mono" id="${id}v">${fmt(val)}</span></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}">`;
    const db = v => (v > 0 ? '+' : '') + (+v).toFixed(1) + ' dB', pc = v => Math.round(v * 100) + '%', pan = v => v == 0 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100), hz = v => DSP.fmtHz(Math.pow(10, v));
    m.innerHTML = `<div class="stack"><div class="card stack"><div class="row" style="justify-content:space-between"><h2>Mixer</h2><span class="small muted">Insert chain per channel: drive → low-pass → pan → reverb send. Master: 4-band EQ → compressor → gain.</span></div>
      <div class="mixer">${Engine.ROLES.map(r => { const c = p.channels[r]; return `<div class="strip" style="--c:var(--${r})"><b style="color:var(--${r})">${R[r]}</b>
        <select data-k="preset" data-r="${r}" aria-label="${R[r]} sound">${Engine.allCandidates(r).map(x => `<option value="${x.id}" ${x.id === c.preset ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <div class="row"><button data-tg="mute" data-r="${r}" class="${c.mute ? 'on' : ''}">Mute</button><button data-tg="solo" data-r="${r}" class="${c.solo ? 'on' : ''}">Solo</button></div>
        ${sl(`vol_${r}`, 'Volume', -30, 6, 0.5, c.vol, db)}${sl(`pan_${r}`, 'Pan', -1, 1, 0.05, c.pan, pan)}${sl(`drive_${r}`, 'Drive', 0, 1, 0.01, c.drive, pc)}${sl(`verb_${r}`, 'Reverb send', 0, 1, 0.01, c.verb, pc)}${sl(`cutoff_${r}`, 'Low-pass', 2.3, 4.26, 0.01, Math.log10(c.cutoff), hz)}</div>`; }).join('')}
      <div class="strip" style="--c:var(--fg)"><b>Master</b>${sl('m_low', 'Low 100 Hz', -12, 12, 0.5, eq.low, db)}${sl('m_lowMid', 'Mid 400 Hz', -12, 12, 0.5, eq.lowMid, db)}${sl('m_highMid', 'Presence 2.5 kHz', -12, 12, 0.5, eq.highMid, db)}${sl('m_high', 'Air 8 kHz', -12, 12, 0.5, eq.high, db)}${sl('m_gain', 'Gain', -12, 12, 0.5, p.master.gain, db)}
        <label><span>Bus compressor</span><input type="checkbox" id="m_comp" ${p.master.compress ? 'checked' : ''}></label></div></div></div>
      <div class="card"><h3>Reference mix estimates</h3><p class="small">Loudness ${S.analysis.mix.rmsDb} dBFS RMS, crest ${S.analysis.mix.crestDb} dB (${S.analysis.mix.compression} compression), stereo width ${S.analysis.mix.width}, reverb about ${Math.round(S.analysis.mix.reverb * 100)}%. The Compare tab's refinement adjusts these faders automatically.</p></div></div>`;
    const fmts = { vol: db, pan, drive: pc, verb: pc, cutoff: hz };
    m.querySelectorAll('input[type=range]').forEach(el => {
      el.oninput = () => {
        if (!el._pre) { commit(); el._pre = true; }
        const [k, r] = el.id.split('_'), v = +el.value;
        if (k === 'm') { if (r === 'gain') p.master.gain = v; else eq[r] = v; $('#' + el.id + 'v').textContent = db(v); }
        else { p.channels[r][k] = k === 'cutoff' ? Math.round(Math.pow(10, v)) : v; $('#' + el.id + 'v').textContent = fmts[k](v); }
        markDirty();
      };
      el.onchange = () => { el._pre = false; syncHeader(); };
    });
    m.querySelectorAll('[data-tg]').forEach(b => b.onclick = () => { commit(); const c = p.channels[b.dataset.r]; c[b.dataset.tg] = !c[b.dataset.tg]; afterChange(); });
    m.querySelectorAll('select[data-k]').forEach(s => s.onchange = () => { commit(); p.channels[s.dataset.r].preset = s.value; afterChange(); });
    $('#m_comp').onchange = e => { commit(); p.master.compress = e.target.checked; afterChange(); };
  };

  // ---------- re-detection and refinement (used by Compare and Assistant) ----------
  function redetect(proj, part, from, to, sens = 0.45) {
    const a = S.analysis, grid = { ...a.grid, swing: proj.swing }, key = proj.key, inR = n => n.s >= from * 16 && n.s < to * 16;
    if (part === 'drums' || part === 'all' || Engine.DRUMS.includes(part)) {
      const res = DSP.drums(a.prof, grid, { sens: { kick: sens, snare: sens + 0.05, hat: sens - 0.03 }, swing: proj.swing, existing: proj.drums, fromBar: from, toBar: to });
      for (const r of Engine.DRUMS) if (part === 'drums' || part === 'all' || part === r) for (let b = from; b < to; b++) proj.drums[r][b] = res.pattern[r][b];
    }
    const repl = (role, fresh) => { proj.notes[role] = proj.notes[role].filter(n => !inR(n)).concat(fresh.filter(inR).map(({ s, len, p, v }) => ({ s, len, p, v }))).sort((x, y) => x.s - y.s); };
    if (part === 'bass' || part === 'all') repl('bass', DSP.bassline(a.pf, a.prof, grid, key));
    if (part === 'lead' || part === 'all') repl('lead', DSP.melody(a.pf, grid, key));
    if (part === 'chords' || part === 'all') repl('chords', chordsToNotes(DSP.chords(a.prof, grid, key)));
  }
  const GROUPS = { kick: [1, 5], bass: [3, 9], snare: [14, 20], hat: [20, 24], lead: [12, 18], chords: [9, 15] };
  async function refine({ fromBar = 0, toBar = S.project.bars, maxIt = 6, threshold = 90, onStep } = {}) {
    const p = S.project, hist = [];
    let best = null;
    for (let it = 0; it < maxIt; it++) {
      setStatus(`Refinement pass ${it + 1}: rendering`, it / maxIt);
      const buf = await Engine.render(p, { fromBar, toBar });
      setStatus(`Refinement pass ${it + 1}: comparing`, (it + 0.6) / maxIt);
      const cmp = await Work.compare(S.ref.id, S.analysis, buf, S.analysis.grid, fromBar, toBar);
      hist.push({ it: it + 1, ...cmp.scores }); onStep && onStep(hist, cmp);
      if (!best || cmp.scores.overall > best.score) best = { score: cmp.scores.overall, state: JSON.stringify(p) };
      if (cmp.scores.overall >= threshold) break;
      if (it >= 2 && hist[it].overall - hist[it - 2].overall < 0.5) break;
      // adjust: overall gain, per-channel level from its band group, master EQ residual, timing nudge
      p.master.gain = DSP.clamp(p.master.gain - DSP.clamp(cmp.gain * 0.7, -6, 6), -12, 12);
      for (const r of Engine.ROLES) { if (p.channels[r].mute) continue; const [a, b] = GROUPS[r]; const d = DSP.mean(cmp.bandDiff.slice(a, b)); p.channels[r].vol = +DSP.clamp(p.channels[r].vol - 0.5 * d, -30, 6).toFixed(1); }
      const eqd = (a, b) => DSP.mean(cmp.bandDiff.slice(a, b));
      const eq = p.master.eq; eq.low = +DSP.clamp(eq.low - 0.3 * eqd(0, 6), -12, 12).toFixed(1); eq.lowMid = +DSP.clamp(eq.lowMid - 0.3 * eqd(8, 12), -12, 12).toFixed(1); eq.highMid = +DSP.clamp(eq.highMid - 0.3 * eqd(15, 19), -12, 12).toFixed(1); eq.high = +DSP.clamp(eq.high - 0.3 * eqd(20, 24), -12, 12).toFixed(1);
      if (Math.abs(cmp.lagMs) > 8) p.nudgeMs = DSP.clamp((p.nudgeMs || 0) - cmp.lagMs * 0.8, -60, 60);
    }
    Object.assign(p, JSON.parse(best.state));
    setStatus(`Refinement finished · best resemblance ${best.score}`, 1);
    return { hist, best: best.score };
  }

  // ---------- Compare ----------
  async function stemCompare(role) {
    const p = S.project, buf = await Engine.render(p, { only: [role] });
    stop(); const ctx = AC(); await ctx.resume();
    if (!S.loop.on) S.loop = { on: true, from: S.selBar, to: Math.min(p.bars, S.selBar + 4) };
    const [a, b] = [p.offset + S.loop.from * barDur(), p.offset + S.loop.to * barDur()], when = ctx.currentTime + 0.04;
    const f = ctx.createBiquadFilter(); ({ kick: () => { f.type = 'lowpass'; f.frequency.value = 130; }, bass: () => { f.type = 'lowpass'; f.frequency.value = 260; }, snare: () => { f.type = 'bandpass'; f.frequency.value = 2500; f.Q.value = 0.7; }, hat: () => { f.type = 'highpass'; f.frequency.value = 7000; }, lead: () => { f.type = 'bandpass'; f.frequency.value = 1100; f.Q.value = 0.8; }, chords: () => { f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 0.8; } })[role]();
    [['ref', S.ref.buffer, f], ['rec', buf, null]].forEach(([key, bb, filt]) => { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = bb; s.loop = true; s.loopStart = a; s.loopEnd = b; g.gain.value = S.ab === key ? 1 : 0; filt ? s.connect(filt).connect(g) : s.connect(g); g.connect(ctx.destination); s.start(when, a); P.srcs.push({ key, src: s, g, buf: bb }); });
    S.volMatchWas = S.volMatch; P.t0 = when; P.startPos = a; P.playing = true; setPlayIcon(true); syncHeader(); requestAnimationFrame(frame);
    toast(`Stem compare: ${R[role]}. A plays the reference through a ${f.type} filter, B plays only the rebuilt ${R[role].toLowerCase()}.`, 6000);
  }
  P_['Compare'] = m => {
    const c = S.cmp, p = S.project;
    if (!c) { m.innerHTML = '<div class="card"><h2>Scoring the reconstruction…</h2><p class="muted">This fills in when the first render finishes.</p></div>'; return; }
    const sc = c.scores, labels = { overall: 'Overall', rhythm: 'Rhythm', melody: 'Melody & harmony', instrumentation: 'Timbre / instruments', arrangement: 'Arrangement & dynamics', loudness: 'Level match' };
    m.innerHTML = `<div class="grid">
      <div class="card wide stack"><div class="row" style="justify-content:space-between"><h2>Reference vs rebuild</h2><div class="row"><label class="small"><input type="checkbox" id="vm" ${S.volMatch ? 'checked' : ''}> Volume-matched A/B</label><span class="small muted">Both play in sync. Press A / B (or the header buttons) to switch.</span></div></div>
        <div class="scores">${Object.keys(labels).map(k => `<div class="s"><span class="small muted">${labels[k]}</span><b class="mono">${sc[k]}</b>${meter(sc[k])}</div>`).join('')}</div>
        <div class="row small">Drum timing match: ${Engine.DRUMS.map(r => `<span style="color:var(--${r})">${R[r]} <b class="mono">${c.perDrum[r]}%</b></span>`).join(' · ')} · offset <span class="mono">${c.lagMs.toFixed(0)} ms</span></div>
        <p class="small muted">Scores are separate on purpose: rhythm compares onset envelopes, melody compares per-bar pitch-class profiles, timbre compares 24-band spectra after level matching, arrangement compares the bar-by-bar energy curve. None of them is a perceptual guarantee.</p></div>
      <div class="card wide stack"><h3>Waveforms</h3><div class="legend"><span style="--c:var(--ref)">Reference</span><span style="--c:var(--rec)">Rebuild</span></div><canvas id="cmpWave"></canvas></div>
      <div class="card stack"><h3>Spectral difference (rebuild − reference)</h3><canvas id="bandCv"></canvas><p class="small muted">Per band, after removing the overall level difference of ${c.gain.toFixed(1)} dB.</p></div>
      <div class="card stack"><h3>Largest differences</h3>${c.diffs.length ? `<ul class="diffs">${c.diffs.map(d => `<li>${esc(d.text)}</li>`).join('')}</ul>` : '<p class="muted">No large differences measured.</p>'}
        <h3 style="margin-top:8px">Stem comparison</h3><div class="row">${Engine.ROLES.map(r => `<button data-stem="${r}" style="border-color:var(--${r})">${R[r]}</button>`).join('')}</div></div>
      <div class="card stack"><h3>Automatic refinement</h3>
        <div class="row"><label class="small" for="thr">Stop at score</label><input type="number" id="thr" value="88" min="40" max="100"><label class="small" for="its">Max passes</label><input type="number" id="its" value="6" min="1" max="15"></div>
        <div class="row"><label><input type="radio" name="scope" value="all" checked> Whole song</label><label><input type="radio" name="scope" value="loop"> Loop bars ${S.loop.from + 1}–${S.loop.to}</label></div>
        <button class="primary" id="refGo">Render, compare, adjust, repeat</button><div id="refOut" class="small mono"></div>
        <p class="small muted">Each pass renders the rebuild, measures it against the reference, then moves channel levels, master EQ, overall gain and timing offset toward the reference. The best pass is kept; Undo restores the previous mix.</p></div>
      <div class="card stack"><h3>Rebuild one section</h3>
        <div class="row">Bars <input type="number" id="sxA" min="1" value="${S.loop.from + 1}"> to <input type="number" id="sxB" min="1" value="${S.loop.to}"></div>
        <div class="row"><select id="sxPart"><option value="drums">Drums</option><option value="kick">Kick only</option><option value="snare">Snare only</option><option value="hat">Hi-hats only</option><option value="bass">Bassline</option><option value="lead">Melody</option><option value="chords">Chords</option><option value="all">Everything</option></select>
          <label class="small" for="sxSens">Detection sensitivity</label><input type="range" id="sxSens" min="0.2" max="0.8" step="0.01" value="0.45"></div>
        <button id="sxGo">Re-transcribe and refine these bars</button>
        <p class="small muted">Only the chosen part in the chosen bars is replaced; the rest of the project is left alone. Lower sensitivity values detect more hits.</p></div>
    </div>`;
    // waveforms
    const cv = $('#cmpWave'), host = UI.hostFor(cv), { c: g, w } = canvas(cv, 150), dur = S.ref.buffer.duration;
    const lane = (buf, y0, hh, col) => { if (!buf) return; const cols = Math.max(1, Math.round(w * buf.duration / dur)), pk = UI.peaks(buf, cols); g.fillStyle = col; for (let x = 0; x < Math.min(w, cols); x++) { const mx = Math.max(pk.mx[x], -pk.mn[x]); g.fillRect(x, y0 + hh / 2 - mx * hh / 2, 1, Math.max(1, mx * hh)); } };
    lane(S.ref.buffer, 0, 74, css('--ref')); lane(S.recon, 76, 74, css('--rec'));
    g.fillStyle = css('--line'); for (let b = 0; b <= p.bars; b++) g.fillRect((p.offset + b * barDur()) / dur * w, 0, 1, 150);
    UI.onFrame(UI.playhead(host, t => t / dur * w));
    cv.onclick = e => seek(e.offsetX / w * dur);
    // band chart
    const bc = canvas($('#bandCv'), 150), bw = (bc.w - 40) / DSP.NB, mid = 70, sy = 70 / 12;
    bc.c.fillStyle = css('--line'); bc.c.fillRect(36, mid, bc.w - 36, 1); bc.c.fillStyle = css('--muted'); bc.c.font = '10px ' + css('--f-mono'); bc.c.fillText('+12', 2, 10); bc.c.fillText('0', 18, mid + 3); bc.c.fillText('−12', 2, mid + 70);
    c.bandDiff.forEach((d, i) => { const v = DSP.clamp(d, -12, 12); bc.c.fillStyle = Math.abs(v) > 3 ? css('--bad') : css('--good'); bc.c.fillRect(38 + i * bw, v > 0 ? mid - v * sy : mid, bw - 2, Math.max(1, Math.abs(v) * sy)); });
    [[100, 3], [1000, 12], [10000, 23]].forEach(([f]) => { const i = DSP.BAND_EDGES.findIndex(e => e > f) - 1; bc.c.fillStyle = css('--muted'); bc.c.fillText(DSP.fmtHz(f), 38 + i * bw, 148); });
    $('#vm').onchange = e => { S.volMatch = e.target.checked; setAB(S.ab); };
    m.querySelectorAll('[data-stem]').forEach(b => b.onclick = () => stemCompare(b.dataset.stem));
    $('#refGo').onclick = async () => {
      $('#refGo').disabled = true; commit();
      const loop = m.querySelector('input[name=scope]:checked').value === 'loop';
      const out = $('#refOut');
      const res = await refine({ fromBar: loop ? S.loop.from : 0, toBar: loop ? S.loop.to : p.bars, maxIt: +$('#its').value, threshold: +$('#thr').value, onStep: h => { out.innerHTML = h.map(x => `pass ${x.it}: overall ${x.overall} · rhythm ${x.rhythm} · timbre ${x.instrumentation} · level ${x.loudness}`).join('<br>'); } });
      S.lastRefine = res; afterChange(true); toast(`Refinement kept the best pass (score ${res.best} on the ${loop ? 'loop' : 'song'})`, 5000, undo);
    };
    $('#sxGo').onclick = async () => {
      const a = DSP.clamp(+$('#sxA').value - 1, 0, p.bars - 1), b = DSP.clamp(+$('#sxB').value, a + 1, p.bars);
      commit(); redetect(p, $('#sxPart').value, a, b, +$('#sxSens').value);
      await refine({ fromBar: a, toBar: b, maxIt: 3, threshold: 95 });
      S.loop = { on: true, from: a, to: b }; afterChange(); toast(`Bars ${a + 1}–${b} rebuilt`, 4000, undo);
    };
  };

  // ---------- Assistant ----------
  const ROLE_WORDS = [[/\bkicks?\b/, 'kick'], [/\b(snares?|claps?)\b/, 'snare'], [/\b(hi-?hats?|hats?)\b/, 'hat'], [/\b(808s?|bass(line)?|sub)\b/, 'bass'], [/\b(lead|melody|synth|pluck|bell)\b/, 'lead'], [/\b(chords?|pads?|keys|piano|harmon)/, 'chords']];
  const rolesIn = t => ROLE_WORDS.filter(([re]) => re.test(t)).map(([, r]) => r);
  function rules(text) {
    const t = text.toLowerCase(), roles = rolesIn(t), acts = [], p = S.project;
    const bars = t.match(/bars?\s*(\d+)\s*(?:through|thru|to|-|–|and)\s*(\d+)/);
    const range = bars ? [Math.max(0, +bars[1] - 1), Math.min(p.bars, +bars[2])] : null;
    if (/export|fl studio project|\.flp|download/.test(t)) return { reply: 'I will open Export and build the FL Studio import pack (MIDI per part, stems, piano-roll scripts and a README). A native .flp file is not generated.', actions: [{ type: 'export' }] };
    if (/show|list|what.*instrument|every instrument/.test(t) && /instrument|sound/.test(t)) return { reply: listInstruments(), actions: [] };
    if (/as closely|recreate|rebuild (this|the) beat|from scratch/.test(t)) return { reply: 'Plan: re-transcribe every part, rank sounds for each and pick the closest, then run the render-compare-adjust loop on the whole song.', actions: [{ type: 'redetect', part: 'all', fromBar: 0, toBar: p.bars }, ...Engine.ROLES.map(r => ({ type: 'match', role: r })), { type: 'refine' }] };
    if (/separate.*drum|drums first/.test(t)) return { reply: 'Drums are isolated by frequency band (kick, snare, hat), not by a neural separator. I will re-transcribe the drums, solo them so you can check, and match their sounds.', actions: [{ type: 'redetect', part: 'drums', fromBar: 0, toBar: p.bars }, { type: 'match', role: 'kick' }, { type: 'match', role: 'snare' }, { type: 'match', role: 'hat' }, ...Engine.ROLES.map(r => ({ type: 'solo', role: r, on: Engine.DRUMS.includes(r) }))] };
    if (range && /analy|rebuild|redo|refine|reconstruct/.test(t)) return { reply: `Re-transcribing ${roles.length ? roles.map(r => R[r]).join(', ') : 'everything'} in bars ${range[0] + 1}–${range[1]}, then refining that range. The loop is set there so you can A/B it.`, actions: [...(roles.length ? roles : ['all']).map(r => ({ type: 'redetect', part: r, fromBar: range[0], toBar: range[1] })), { type: 'loop', fromBar: range[0], toBar: range[1] }, { type: 'refine', fromBar: range[0], toBar: range[1] }] };
    if (/swing|groove/.test(t) || (/pattern/.test(t) && roles.includes('hat'))) return { reply: 'Re-measuring swing from the reference hats and re-transcribing the hi-hat pattern with a more sensitive detector.', actions: [{ type: 'swing', value: S.analysis.swing }, { type: 'redetect', part: 'hat', fromBar: 0, toBar: p.bars, sensitivity: 0.36 }, { type: 'match', role: 'hat' }] };
    if (/note for note|transcribe.*melody|rebuild the melody/.test(t)) return { reply: 'Re-transcribing the melody from the pitch tracker across the whole song. Check the Piano roll afterwards: melody is the least certain part of a mixed recording.', actions: [{ type: 'redetect', part: 'lead', fromBar: 0, toBar: p.bars }, { type: 'tab', name: 'Piano roll', role: 'lead' }] };
    if (/mix.*closer|closer.*mix|without changing the arrangement/.test(t)) return { reply: 'Running the refinement loop on levels, EQ and timing only. Notes and patterns stay untouched.', actions: [{ type: 'refine' }] };
    if (/replace|swap|use (a|an|the)/.test(t) && roles.length) {
      const r = roles[0], cand = Engine.allCandidates(r).find(c => t.includes(c.name.toLowerCase()));
      return cand ? { reply: `Switching ${R[r]} to ${cand.name}. Its MIDI notes stay exactly as they are.`, actions: [{ type: 'setPreset', role: r, preset: cand.id }] } : { reply: `Ranking ${R[r]} sounds and switching to the closest one that is not the current sound. Notes stay as they are.`, actions: [{ type: 'match', role: r, exclude: p.channels[r].preset }] };
    }
    const bpm = t.match(/(\d{2,3}(?:\.\d+)?)\s*bpm/); if (bpm) return { reply: `Setting tempo to ${bpm[1]} BPM.`, actions: [{ type: 'bpm', value: +bpm[1] }] };
    if (/(louder|quieter|turn (up|down)|softer)/.test(t) && roles.length) { const up = /louder|turn up/.test(t); return { reply: `${up ? 'Raising' : 'Lowering'} ${roles.map(r => R[r]).join(', ')} by 3 dB.`, actions: roles.map(r => ({ type: 'vol', role: r, db: up ? 3 : -3 })) }; }
    if (/\b(mute|unmute|solo|unsolo)\b/.test(t) && roles.length) { const k = /solo/.test(t) ? 'solo' : 'mute', on = !/\bun/.test(t); return { reply: `${on ? '' : 'Un-'}${k === 'solo' ? 'soloing' : 'muting'} ${roles.map(r => R[r]).join(', ')}.`, actions: roles.map(r => ({ type: k, role: r, on })) }; }
    if (roles.length && /closer|match|find|sound like|accurate/.test(t)) return { reply: `Ranking candidate sounds for ${roles.map(r => R[r]).join(', ')} against the reference and switching to the closest.${roles.includes('bass') ? ' For the 808 I will also re-transcribe the bass notes.' : ''}`, actions: [...(roles.includes('bass') ? [{ type: 'redetect', part: 'bass', fromBar: 0, toBar: p.bars }] : []), ...roles.map(r => ({ type: 'match', role: r }))] };
    return { reply: 'I did not catch a specific change. Try one of the suggestions below, or name a part (kick, snare, hats, 808, melody, chords) and what to do with it.', actions: [] };
  }
  function listInstruments() {
    const a = S.analysis, p = S.project;
    return Engine.ROLES.map(r => { const n = Engine.DRUMS.includes(r) ? a.drums[r].flat().filter(Boolean).length : (r === 'chords' ? a.chords.length : a[r].length); return `${R[r]}: ${n ? `${n} ${Engine.DRUMS.includes(r) ? 'hits' : r === 'chords' ? 'bars of chords' : 'notes'} detected, now using "${Engine.preset(r, p.channels[r].preset).name}"` : 'not detected'}`; }).join('\n') + '\n\nAll instrument identities are estimates from band energy, onsets and pitch tracking.';
  }
  async function interpret(text) {
    if (caps.sample) {
      const p = S.project, summary = { bars: p.bars, bpm: p.bpm, key: DSP.NOTE[p.key.tonic] + ' ' + p.key.mode, swing: p.swing, loop: [S.loop.from + 1, S.loop.to], channels: Object.fromEntries(Engine.ROLES.map(r => [r, { preset: p.channels[r].preset, vol: p.channels[r].vol, mute: p.channels[r].mute, solo: p.channels[r].solo }])), presets: Object.fromEntries(Engine.ROLES.map(r => [r, Engine.allCandidates(r).map(c => ({ id: c.id, name: c.name }))])), scores: S.cmp && S.cmp.scores, largestDifferences: S.cmp && S.cmp.diffs.map(d => d.text) };
      const prompt = `You control a beat-reconstruction app. Turn the producer's request into actions. Reply with only JSON: {"reply": string (1-3 plain sentences, honest about limits: a stereo mix does not reveal original presets or MIDI exactly), "actions": [..]}.
Action types (bars are 0-based, toBar exclusive; roles: kick, snare, hat, bass, lead, chords):
{"type":"redetect","part":"drums|kick|snare|hat|bass|lead|chords|all","fromBar":n,"toBar":n,"sensitivity":0.2-0.8 optional, lower finds more}
{"type":"match","role":r} rank sounds and pick the closest; {"type":"setPreset","role":r,"preset":id}; {"type":"vol","role":r,"db":delta}; {"type":"mute"|"solo","role":r,"on":bool}
{"type":"bpm","value":n}; {"type":"swing","value":0-0.5}; {"type":"loop","fromBar":n,"toBar":n}; {"type":"refine","fromBar":n optional,"toBar":n optional} adjusts levels/EQ/timing only
{"type":"tab","name":"Analysis|Arrange|Sequencer|Piano roll|Sounds|Mixer|Compare|Export"}; {"type":"export"}
Change only what the request asks for. Project: ${JSON.stringify(summary)}
Request: ${text}`;
      try { const r = await caps.sample.json(prompt, { modelTier: 'quick', cache: false }); if (r && typeof r.reply === 'string' && Array.isArray(r.actions)) return { ...r, by: 'Claude' }; } catch (e) { if (e && e.code === 'not_granted') caps.sample = null; }
    }
    return { ...rules(text), by: 'built-in parser' };
  }
  async function exec(proj, act, live) {
    const r = act.role, ch = r && proj.channels[r];
    switch (act.type) {
      case 'redetect': redetect(proj, act.part || 'all', act.fromBar ?? 0, act.toBar ?? proj.bars, act.sensitivity ?? 0.45); break;
      case 'match': if (ch) { const list = (S.matches[r] && S.matches[r].list.length ? S.matches[r].list : await rank(r)).filter(c => c.id !== act.exclude); if (list[0]) ch.preset = list[0].id; } break;
      case 'setPreset': if (ch && Engine.allCandidates(r).some(c => c.id === act.preset)) ch.preset = act.preset; break;
      case 'vol': if (ch) ch.vol = DSP.clamp(ch.vol + (+act.db || 0), -30, 6); break;
      case 'mute': case 'solo': if (ch) ch[act.type] = !!act.on; break;
      case 'bpm': if (act.value >= 40 && act.value <= 240) proj.bpm = +act.value; break;
      case 'swing': proj.swing = DSP.clamp(+act.value || 0, 0, 0.5); break;
      case 'loop': S.loop = { on: true, from: DSP.clamp(act.fromBar, 0, proj.bars - 1), to: DSP.clamp(act.toBar, act.fromBar + 1, proj.bars) }; break;
      case 'refine': if (live) await refine({ fromBar: act.fromBar ?? 0, toBar: act.toBar ?? proj.bars }); break;
      case 'tab': if (live) { S.tab = act.name; if (act.role) S.prRole = act.role; } break;
      case 'export': if (live) { S.tab = 'Export'; S.autoBuild = true; } break;
    }
  }
  const DESC = {
    redetect: a => `Re-transcribe ${a.part} (bars ${(a.fromBar ?? 0) + 1}–${a.toBar ?? S.project.bars})`, match: a => `Pick closest ${R[a.role] || a.role} sound`,
    setPreset: a => `${R[a.role] || a.role} → ${Engine.PRESETS[a.role] ? Engine.preset(a.role, a.preset).name : a.preset}`, vol: a => `${R[a.role] || a.role} ${a.db > 0 ? '+' : ''}${a.db} dB`,
    mute: a => `${a.on ? 'Mute' : 'Unmute'} ${R[a.role] || a.role}`, solo: a => `${a.on ? 'Solo' : 'Unsolo'} ${R[a.role] || a.role}`, bpm: a => `Tempo ${a.value}`, swing: a => `Swing ${Math.round(a.value * 100)}%`,
    loop: a => `Loop bars ${a.fromBar + 1}–${a.toBar}`, refine: a => `Refine mix${a.fromBar != null ? ` (bars ${a.fromBar + 1}–${a.toBar})` : ''}`, tab: a => `Open ${a.name}`, export: () => 'Build export pack'
  };
  const describe = a => (DESC[a.type] ? DESC[a.type](a) : String(a.type));
  P_['Assistant'] = m => {
    const ex = ['Recreate this beat as closely as possible', 'Find a kick that sounds closer to the reference', 'Make the 808 match the original bass more accurately', 'Rebuild the melody note for note', 'Match the hi-hat pattern and swing', 'Make the synth sound closer to the reference', 'Analyze bars 5 through 9', 'Separate the drums and reconstruct them first', 'Make the mix closer to the reference without changing the arrangement', 'Show me every instrument the AI identified', 'Replace the snare while preserving the original MIDI notes', 'Export this reconstruction as an editable FL Studio project'];
    m.innerHTML = `<div class="card stack"><div class="row" style="justify-content:space-between"><h2>Production assistant</h2><span class="small muted">${caps.sample ? 'Requests are interpreted by Claude, then run by the app.' : 'Requests are interpreted by the built-in command parser.'} Nothing changes until you press Apply.</span></div>
      <div class="chat" id="chat">${S.chat.map((c, i) => c.u ? `<div class="msg-u">${esc(c.u)}</div>` : `<div class="msg-a">${esc(c.reply)}${c.actions.length ? `<div class="small muted" style="margin-top:6px">${c.actions.map(a => '• ' + esc(describe(a))).join('<br>')}</div><div class="row" style="margin-top:8px">${c.state === 'applied' ? '<span class="badge b-det">applied</span>' : `<button class="primary" data-apply="${i}">Apply</button><button data-prev="${i}">Preview</button>`}</div>` : ''}<div class="small muted" style="margin-top:4px">via ${c.by}</div></div>`).join('') || '<p class="muted">Ask for a change in plain words.</p>'}</div>
      <form id="askF" class="row"><input type="text" id="ask" placeholder="e.g. make the 808 match the original bass more accurately" style="flex:1" autocomplete="off"><button class="primary">Send</button></form>
      <div class="chips">${ex.map(e => `<button data-ex="${esc(e)}">${esc(e)}</button>`).join('')}</div></div>`;
    const chat = $('#chat'); chat.scrollTop = chat.scrollHeight;
    const send = async text => { if (!text.trim()) return; S.chat.push({ u: text }); UI.refresh(); const r = await interpret(text); S.chat.push({ ...r, actions: r.actions || [] }); if (!r.actions || !r.actions.length) S.chat[S.chat.length - 1].state = 'info'; UI.refresh(); $('#ask') && $('#ask').focus(); };
    $('#askF').onsubmit = e => { e.preventDefault(); send($('#ask').value); };
    m.querySelectorAll('[data-ex]').forEach(b => b.onclick = () => send(b.dataset.ex));
    m.querySelectorAll('[data-apply]').forEach(b => b.onclick = async () => {
      const c = S.chat[+b.dataset.apply]; b.disabled = true; commit();
      for (const a of c.actions) { setStatus('Assistant: ' + describe(a), 0.5); await exec(S.project, a, true); }
      c.state = 'applied'; afterChange(); toast('Changes applied', 4000, undo);
    });
    m.querySelectorAll('[data-prev]').forEach(b => b.onclick = async () => {
      const c = S.chat[+b.dataset.prev], clone = deep(S.project), keepLoop = { ...S.loop };
      for (const a of c.actions) if (a.type !== 'refine') await exec(clone, a, false);
      setStatus('Rendering preview', 0.5); const buf = await Engine.render(clone);
      S.recon = buf; setAB('rec'); start(S.loop.on ? S.project.offset + S.loop.from * barDur() : curPos()); S.loop = S.loop.on ? S.loop : keepLoop;
      setStatus('Previewing the proposed change on B. Apply keeps it; any other edit discards it.', 1);
    });
  };

  // ---------- Export ----------
  const FL_HINT = { kick: 'FPC or a sampler channel with a kick; Fruity Fast Dist for drive', snare: 'FPC / sampler; Fruity Reeverb 2 send', hat: 'FPC / sampler; high-pass in Fruity Parametric EQ 2', bass: 'an 808 sample in a sampler channel, or 3x Osc (sine) + Fruity Fast Dist', lead: '3x Osc or FLEX; Fruity Reeverb 2 send', chords: 'FLEX keys/pad preset or 3x Osc with slow attack' };
  function readme(p, opts) {
    const a = S.analysis, ch = p.channels;
    return `SamepleAll reconstruction pack: ${p.name}
Generated ${new Date().toISOString().slice(0, 10)} from "${S.ref.name}".

TEMPO ${p.bpm} BPM · KEY ${DSP.NOTE[p.key.tonic]} ${p.key.mode} · 4/4 · ${p.bars} bars · swing ${Math.round(p.swing * 100)}% of a 16th
Reference downbeat at ${p.offset.toFixed(3)} s. Stems and MIDI start on bar 1 (that downbeat).

WHAT THIS IS
SamepleAll does not write native .flp project files. The .flp format is a proprietary, undocumented binary format, and a file written by guesswork could open broken. This pack holds everything FL Studio imports reliably:

1. MIDI/full_arrangement.mid. In FL Studio: File > Import > MIDI file. Tick "Start new project" and "Map to channels"/"Separate channels" as offered. You get one channel per part with its notes in the piano roll, the tempo, and section markers.
   Drums are on MIDI channel 10 (kick 36, snare 38, closed hat 42). Bass, lead and chords are on channels 1, 2 and 3.
2. MIDI/<part>.mid. One file per part, to drag onto a channel's piano roll.
3. Stems/*.wav (44.1 kHz, 16-bit, stereo). Drag into the Playlist at bar 1 to hear the rebuilt sounds, or resample them.
4. FL_PianoRoll_Scripts/*.pyscript (FL Studio 21.2 or newer). Copy into Documents/Image-Line/FL Studio/Settings/Piano roll scripts, open a channel's piano roll, then Tools > Scripting. Not tested in this build.
5. analysis.json: every detected and estimated value with confidence, plus the full channel settings below.

CHANNEL SETTINGS (rebuild these on FL mixer inserts)
${Engine.ROLES.map((r, i) => `Insert ${i + 1} ${Engine.ROLE_LABEL[r]}: sound "${Engine.preset(r, ch[r].preset).name}", volume ${ch[r].vol} dB, pan ${ch[r].pan}, drive ${Math.round(ch[r].drive * 100)}%, reverb send ${Math.round(ch[r].verb * 100)}%, low-pass ${ch[r].cutoff} Hz${ch[r].mute ? ' (muted)' : ''}
    suggested stock plugins: ${FL_HINT[r]}`).join('\n')}
Master: EQ low ${p.master.eq.low} dB @100 Hz, mid ${p.master.eq.lowMid} dB @400 Hz, presence ${p.master.eq.highMid} dB @2.5 kHz, air ${p.master.eq.high} dB @8 kHz; gain ${p.master.gain} dB; bus compressor ${p.master.compress ? 'on (3:1, -18 dB)' : 'off'}.

LIMITS
- Sounds are built-in synthesized approximations${Engine.samples.size ? ' or your own samples' : ''}; the original samples and presets are not recoverable from a mixed file.
- Melody and chords come from pitch tracking on the full mix and need checking by ear.
- Effects (reverb, drive, EQ) are estimated and carried as settings above, not as FL plugin states.
${S.cmp ? `
RESEMBLANCE SCORES AT EXPORT (0-100)
${Object.entries(S.cmp.scores).map(([k, v]) => `${k}: ${v}`).join('\n')}` : ''}

SECTIONS
${p.sections.map(s => `bar ${s.bar + 1}: ${s.label}`).join('\n')}

Use reference audio only if you own it or are licensed to use it.
`;
  }
  function validate(files) {
    const rep = [];
    for (const f of files) {
      const d = typeof f.data === 'string' ? null : f.data;
      if (f.name.endsWith('.mid')) {
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength); let ok = v.getUint32(0) === 0x4d546864, o = 14, n = 0, notes = 0;
        const nt = v.getUint16(10);
        while (ok && o < d.length) { if (v.getUint32(o) !== 0x4d54726b) { ok = false; break; } const len = v.getUint32(o + 4); for (let i = o + 8; i < o + 8 + len - 2; i++) if ((d[i] & 0xf0) === 0x90 && d[i + 2] > 0 && d[i + 1] < 128 && d[i - 1] < 128) notes++; o += 8 + len; n++; }
        ok = ok && n === nt && o === d.length; rep.push({ name: f.name, ok, info: `${n} tracks, ~${notes} notes` });
      } else if (f.name.endsWith('.wav')) {
        const v = new DataView(d.buffer, d.byteOffset, d.byteLength), ok = v.getUint32(0) === 0x52494646 && v.getUint32(4, true) === d.length - 8 && v.getUint32(40, true) === d.length - 44;
        rep.push({ name: f.name, ok, info: `${(v.getUint32(40, true) / v.getUint32(28, true)).toFixed(1)} s, ${v.getUint16(22, true)} ch, ${v.getUint16(34, true)}-bit` });
      } else if (f.name.endsWith('.pyscript')) rep.push({ name: f.name, ok: /def apply\(form\)/.test(f.data) && /flp\.score\.addNote/.test(f.data), info: 'script structure present (not run here)' });
      else if (f.name.endsWith('.json')) { let ok = true; try { JSON.parse(f.data); } catch (e) { ok = false; } rep.push({ name: f.name, ok, info: 'parses as JSON' }); }
      else rep.push({ name: f.name, ok: true, info: (f.data.length || f.data.byteLength) + ' bytes' });
    }
    return rep;
  }
  async function verifyZip(blob, count) {
    const b = new Uint8Array(await blob.arrayBuffer()), v = new DataView(b.buffer); let o = 0, n = 0, bad = 0;
    while (o + 30 <= b.length && v.getUint32(o, true) === 0x04034b50) { const crc = v.getUint32(o + 14, true), size = v.getUint32(o + 18, true), nl = v.getUint16(o + 26, true), s = o + 30 + nl; if (Engine.crc32(b.subarray(s, s + size)) !== crc) bad++; o = s + size; n++; }
    return { ok: n === count && !bad, n, bad };
  }
  async function saveFile(name, blob) {
    if (caps.downloads) {
      try { const r = await caps.downloads.save({ filename: name, data: blob }); toast(r.status === 'delivered' ? 'Sent ' + esc(name) : 'Saved ' + esc(name)); }
      catch (e) { if (e.code === 'declined') return; toast(e.code === 'rate_limited' ? 'Another save is still waiting for your answer.' : 'Could not save: ' + esc(e.message || e.code), 6000); }
    } else if (!window.claude) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); }
    else toast('Saving files is not available in this view. Open the artifact in the Claude app or claude.ai.', 6000);
  }
  P_['Export'] = m => {
    const p = S.project, secs = p.offset + p.bars * barDur(), wavMB = secs * 44100 * 4 / 1048576;
    const o = S.exportOpts = S.exportOpts || { midi: true, parts: true, stems: true, mix: true, scripts: true, json: true, samples: false };
    const fmt = Engine.audioFormat(), loopLen = (S.loop.to - S.loop.from) * barDur();
    m.innerHTML = `<div class="grid">
      <div class="card wide stack"><h2>Save the remade beat</h2>
        <p class="small">Saves the rebuilt beat as an audio file you can play on your phone or computer${fmt ? ` (${fmt.ext === 'mp4' ? 'MP4 audio, plays in any music or files app' : 'WebM audio'})` : ''}. On iPhone the share sheet opens: choose "Save to Files". On Android it goes to Downloads.</p>
        <div class="row"><label><input type="radio" name="span" value="all" checked> Whole beat (${UI.fmtT(secs)})</label><label><input type="radio" name="span" value="loop"> Loop bars ${S.loop.from + 1}–${S.loop.to} (${UI.fmtT(loopLen)})</label></div>
        <div class="row"><button class="primary big" id="saveAudio" ${fmt ? '' : 'disabled'}>Save beat to this device</button><span class="small muted" id="saveAudioMsg">${fmt ? 'Encoding runs at playback speed, so a 2-minute beat takes about 2 minutes. Keep this screen open.' : 'This browser has no built-in audio encoder. Save the pack below instead: it holds WAV files.'}</span></div>
      </div>
      <div class="card stack"><h2>FL Studio import pack</h2>
        <p class="small">One .zip with MIDI, stems, piano-roll scripts and settings. FL Studio opens each piece directly. Native .flp project files are not generated: the format is proprietary and undocumented, so a written file could open broken or crash FL Studio. The README inside explains import step by step.</p>
        ${[['midi', 'Full arrangement MIDI (all parts, tempo, key, section markers)'], ['parts', 'One MIDI file per part'], ['stems', `Stems: 6 WAV files (~${(wavMB * 6).toFixed(0)} MB)`], ['mix', `Reconstruction mix WAV (~${wavMB.toFixed(0)} MB)`], ['scripts', 'FL Studio piano-roll scripts (.pyscript, FL 21.2+)'], ['json', 'analysis.json (all values with confidence)'], ['samples', `Your own samples used in the project (${Engine.samples.size})`]].map(([k, l]) => `<label class="row"><input type="checkbox" data-o="${k}" ${o[k] ? 'checked' : ''}> ${l}</label>`).join('')}
        <div class="row"><button class="primary" id="build">Build and check pack</button><button id="saveZip" ${S.pack ? '' : 'disabled'}>Save .zip${S.pack ? ` (${(S.pack.blob.size / 1048576).toFixed(1)} MB)` : ''}</button></div>
        ${!caps.downloads && window.claude ? '<p class="small muted">Saving files is not available in this view.</p>' : ''}
      </div>
      <div class="card stack"><h3>Validation</h3>${S.pack ? `<p class="small">${S.pack.zip.ok ? `<span class="badge b-det">zip OK</span> ${S.pack.zip.n} entries, all checksums verified` : `<span class="badge" style="color:var(--bad)">zip problem</span> ${S.pack.zip.bad} bad entries`}</p>
        <div class="scrollx"><table><tr><th>File</th><th>Check</th><th>Details</th></tr>${S.pack.report.map(r => `<tr><td class="small">${esc(r.name)}</td><td>${r.ok ? '<span class="badge b-det">pass</span>' : '<span class="badge" style="color:var(--bad)">fail</span>'}</td><td class="small muted">${esc(r.info)}</td></tr>`).join('')}</table></div>` : '<p class="muted small">Build the pack to see the file checks. MIDI headers and track lengths, WAV headers and sizes, script structure, JSON and every zip checksum are verified before you save.</p>'}</div>
    </div>`;
    m.querySelectorAll('[data-o]').forEach(c => c.onchange = () => { o[c.dataset.o] = c.checked; });
    $('#build').onclick = async () => {
      $('#build').disabled = true; const dir = 'SamepleAll_' + p.name.replace(/[^\w-]+/g, '_').slice(0, 40) + '/', files = [];
      try {
        files.push({ name: dir + 'README.txt', data: readme(p, o) });
        if (o.midi) files.push({ name: dir + 'MIDI/full_arrangement.mid', data: Engine.midiAll(p) });
        if (o.parts) Engine.ROLES.forEach(r => files.push({ name: `${dir}MIDI/${r}.mid`, data: Engine.midiOne(p, r) }));
        if (o.scripts) Engine.ROLES.forEach(r => files.push({ name: `${dir}FL_PianoRoll_Scripts/SamepleAll_${r}.pyscript`, data: Engine.flScript(p, r) }));
        if (o.stems) for (const r of Engine.ROLES) { setStatus(`Rendering ${Engine.ROLE_LABEL[r]} stem`, Engine.ROLES.indexOf(r) / 7); const solo = deep(p); Engine.ROLES.forEach(x => solo.channels[x].solo = false); solo.channels[r].mute = false; files.push({ name: `${dir}Stems/${String(Engine.ROLES.indexOf(r) + 1).padStart(2, '0')}_${r}.wav`, data: Engine.wav(await Engine.render(solo, { only: [r], align: 'bar', tail: 2 })) }); }
        if (o.mix) { setStatus('Rendering mix', 0.9); files.push({ name: dir + 'Mix/reconstruction_mix.wav', data: Engine.wav(await Engine.render(p, { align: 'bar', tail: 2 })) }); }
        if (o.samples) [...Engine.samples.values()].forEach(s => files.push({ name: `${dir}Samples/${s.role}/${s.fileName}`, data: s.file }));
        if (o.json) { const a = S.analysis; files.push({ name: dir + 'analysis.json', data: JSON.stringify({ app: 'SamepleAll', reference: { name: S.ref.name, duration: S.ref.buffer.duration, sampleRate: S.ref.buffer.sampleRate, channels: S.ref.buffer.numberOfChannels }, detected: { tempo: a.tempo, key: { ...a.key, alt: undefined }, swing: a.swing, sections: a.sections, chords: a.chords, mix: a.mix, timbre: a.timbre, bass: a.bass, lead: a.lead }, project: p, scores: S.cmp && S.cmp.scores, note: 'Values in "detected" are estimates from the mixed reference; confidence is 0-1.' }, null, 1) }); }
        setStatus('Checking files', 0.95);
        const report = validate(files), blob = Engine.zip(files), zip = await verifyZip(blob, files.length);
        S.pack = { blob, report, zip, name: dir.slice(0, -1) + '.zip' };
        setStatus(report.every(r => r.ok) && zip.ok ? 'Export pack built and verified' : 'Export pack has failed checks', 1);
      } catch (e) { console.error(e); toast('Export failed: ' + esc(e.message), 6000); }
      UI.refresh();
    };
    $('#saveZip').onclick = () => S.pack && saveFile(S.pack.name, S.pack.blob);
    $('#saveAudio').onclick = async () => {
      const btn = $('#saveAudio'), msg = $('#saveAudioMsg'), loop = m.querySelector('input[name=span]:checked').value === 'loop';
      btn.disabled = true; stop();
      try {
        msg.textContent = 'Rendering…';
        const buf = await Engine.render(p, loop ? { fromBar: S.loop.from, toBar: S.loop.to, align: 'bar', tail: 0.6 } : { align: 'bar', tail: 2 });
        const { blob, ext } = await Engine.encode(buf, AC(), f => { msg.textContent = `Encoding ${Math.round(f * 100)}%`; setStatus('Encoding beat for saving', f); });
        const name = `${p.name.replace(/[^\w-]+/g, '_').slice(0, 40)}_SamepleAll${loop ? `_bars${S.loop.from + 1}-${S.loop.to}` : ''}.${ext}`;
        msg.textContent = `${name} ready (${(blob.size / 1048576).toFixed(1)} MB)`; setStatus('Beat encoded', 1);
        await saveFile(name, blob);
      } catch (e) { console.error(e); msg.textContent = 'Encoding failed: ' + (e.message || e); }
      btn.disabled = false;
    };
    if (S.autoBuild) { S.autoBuild = false; $('#build').click(); }
  };
})();
