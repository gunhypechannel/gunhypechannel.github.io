// keypiano.js - Learn → Free play: the computer keyboard (or mouse, touch, MIDI) as a piano. Letters on the keys,
// two ready layouts or your own, octave shift, Shift = sustain, any instrument sound, and a recorder that keeps what
// you play (play it back, save it as a clip for Song Builder, or download it as MIDI).
'use strict';
(() => {
  const st = () => S.kp || (S.kp = { inst: 'piano', rec: null, take: null, edit: false, playing: false });
  let unIn = null, unKeys = null, raf = 0, bus = null, busInst = null; const voices = new Map(), lit = new Map(); const fx = [];
  const sound = () => { const ctx = AC(), s = st(); if (!bus || busInst !== s.inst) { bus = Inst.liveBus(ctx, s.inst, 0.2); busInst = s.inst; } return { ctx, bus }; };
  // keyboard drawn: from a little below to a little above what the letter keys reach
  function span() { const [lo, hi] = Input.keys.range(); let a = Math.max(21, lo - 5), b = Math.min(108, hi + 7); while (Theory.isBlack(a)) a--; while (Theory.isBlack(b)) b++; return [a, b]; }
  function geom(W) {
    const [lo, hi] = span(); let whites = 0; for (let p = lo; p <= hi; p++) if (!Theory.isBlack(p)) whites++;
    const ww = W / whites, x = {}; let i = 0;
    for (let p = lo; p <= hi; p++) { if (!Theory.isBlack(p)) { x[p] = { x: i * ww, w: ww, black: false }; i++; } else x[p] = { x: i * ww - ww * 0.31, w: ww * 0.62, black: true }; }
    return { lo, hi, ww, x };
  }
  function render(m) {
    const s = st(), L = Input.keys.LAYOUTS, insts = Inst.LIST.filter(I => !Inst.isDrum(I.id));
    m.innerHTML = `<div class="stack">
      <div class="card stack kp-card">
        <div class="row between"><h2>Free play</h2><span class="small muted">Shift = sustain pedal · [ and ] = octave down / up</span></div>
        <div class="row">
          <label class="small muted" for="kpInst">Sound</label><select id="kpInst">${insts.map(I => `<option value="${I.id}" ${I.id === s.inst ? 'selected' : ''}>${esc(I.name)}</option>`).join('')}</select>
          <span class="small muted">Keys</span><div class="seg">${Object.entries(L).map(([k, v]) => `<button data-kl="${k}" class="${Input.keys.layout === k ? 'on' : ''}" title="${esc(v.hint)}">${k === 'home' ? 'One row (A S D F)' : 'Two rows (Z and Q)'}</button>`).join('')}<button data-kl="custom" class="${Input.keys.layout === 'custom' ? 'on' : ''}">My keys</button></div>
          <span class="small muted">Octave</span><button class="icon" id="kpDn" aria-label="Octave down">−</button><b class="mono" id="kpOct">${Input.keys.octave >= 0 ? '+' : ''}${Input.keys.octave}</b><button class="icon" id="kpUp" aria-label="Octave up">+</button>
          <button id="kpEdit" class="${s.edit ? 'on' : ''}">${s.edit ? 'Done changing keys' : 'Change keys'}</button>
        </div>
        ${s.edit ? `<p class="kp-help">Click a piano key, then press the computer key you want for it. Press Escape to cancel. ${Input.keys.layout === 'custom' ? '<button class="linkbtn small" id="kpReset">Start over from the two-row layout</button>' : ''}</p>` : `<p class="small muted">${esc((L[Input.keys.layout] || { hint: 'Your own keys: change any of them with "Change keys".' }).hint)}</p>`}
        <div class="kp-wrap"><canvas id="kpCv" aria-label="Piano: click or tap to play; your computer keys play the lettered keys"></canvas><span class="kp-sus" id="kpSus">Sustain</span></div>
        <div class="row between">
          <div class="row"><button class="${s.rec ? 'primary on' : 'primary'}" id="kpRec">${s.rec ? '■ Stop recording' : '● Record'}</button>
            ${s.take && !s.rec ? `<button id="kpPlay">${s.playing ? 'Stop' : '▶ Play it back'}</button><span class="small muted">${s.take.notes.length} notes · ${fmtSec(s.take.dur)}</span>` : s.rec ? '<span class="small" id="kpRecT">Recording…</span>' : '<span class="small muted">Record what you play to hear it back or keep it.</span>'}</div>
          ${s.take && !s.rec ? `<div class="row"><button id="kpClip">Save as clip</button><button id="kpWav">Download WAV</button><button id="kpMp3">MP3</button><button id="kpMidi">Download MIDI</button><button class="ghost" id="kpDrop">Discard</button></div>` : ''}
        </div>
      </div>
      <div class="card stack"><h3>Learn a song with your keyboard</h3><p class="small muted">Lessons show these letters on the keys and on the falling notes, and move the octave to fit each song. Every lesson mode works with the computer keyboard.</p><div class="row"><button class="primary" onclick="go('teacher')">Open lessons</button></div></div>
    </div>`;
    wire(m);
  }
  function wire(m) {
    const s = st(); Input.setKeys(true);
    m.querySelector('#kpInst').onchange = e => { s.inst = e.target.value; Inst.prepare(s.inst, []); };
    m.querySelectorAll('[data-kl]').forEach(b => b.onclick = () => { Input.keys.setLayout(b.dataset.kl); render(m); });
    m.querySelector('#kpDn').onclick = () => { Input.keys.setOctave(Input.keys.octave - 1); render(m); };
    m.querySelector('#kpUp').onclick = () => { Input.keys.setOctave(Input.keys.octave + 1); render(m); };
    m.querySelector('#kpEdit').onclick = () => { s.edit = !s.edit; Input.keys.cancelLearn(); s.learnP = null; render(m); };
    const rs = m.querySelector('#kpReset'); if (rs) rs.onclick = () => { Input.keys.resetCustom(); render(m); };
    m.querySelector('#kpRec').onclick = () => { if (s.rec) stopRec(); else { s.rec = { t0: performance.now() / 1000, notes: [], open: new Map() }; s.take = null; } render(m); };
    const pb = m.querySelector('#kpPlay'); if (pb) pb.onclick = () => playTake(m);
    const kc = m.querySelector('#kpClip'); if (kc) kc.onclick = () => saveClip();
    [['#kpWav', 'wav'], ['#kpMp3', 'mp3']].forEach(([q, f]) => { const b = m.querySelector(q); if (b) b.onclick = async () => { b.disabled = true; try { const buf = await Inst.render(takeSeq(), { tail: 1.2 }); await Sections.studio.cut.downloadPart(b, buf, 'my playing', f); } finally { b.disabled = false; } }; });
    const km = m.querySelector('#kpMidi'); if (km) km.onclick = () => { const seq = takeSeq(); IO.save('my playing.mid', new Blob([IO.midiWrite(seq)], { type: 'audio/midi' })); };
    const kd = m.querySelector('#kpDrop'); if (kd) kd.onclick = () => { s.take = null; render(m); };
    Inst.prepare(s.inst, []).catch(() => {});
    // the piano
    const cv = m.querySelector('#kpCv'), W = Math.max(300, cv.parentElement.clientWidth), H = Math.max(150, Math.min(240, W * 0.2)), c = hiDPI(cv, W, H);
    const G = geom(W); cv._g = G; cv._c = c; cv._W = W; cv._H = H;
    const pAt = (x, y) => { for (const black of [true, false]) for (let p = G.lo; p <= G.hi; p++) { const g = G.x[p]; if (g.black !== black) continue; if (x >= g.x && x < g.x + g.w && (!black || y < H * 0.62)) return p; } return null; };
    let mouseP = null;
    cv.onpointerdown = e => { const r = cv.getBoundingClientRect(), p = pAt(e.clientX - r.left, e.clientY - r.top); if (p == null) return;
      if (s.edit) { s.learnP = p; Input.keys.learn(p, lab => { s.learnP = null; toast(`${Theory.name(p)} is now on the ${lab} key`); render(m); }); draw(); return; }
      mouseP = p; try { cv.setPointerCapture(e.pointerId); } catch (er) { } Input.emit({ type: 'on', p, v: 0.8, src: 'screen' }); };
    const up = () => { if (mouseP != null) { Input.emit({ type: 'off', p: mouseP, src: 'screen' }); mouseP = null; } };
    cv.onpointerup = up; cv.onpointercancel = up; cv.onpointerleave = up;
    if (unIn) unIn(); unIn = Input.on(onNote);
    if (unKeys) unKeys(); unKeys = Input.keys.watch(() => { const o = document.getElementById('kpOct'); if (o) o.textContent = (Input.keys.octave >= 0 ? '+' : '') + Input.keys.octave; const ns = Input.keys.range(); if (G.lo > ns[0] || G.hi < ns[1]) { if (S.section === 'piano') render(m); } else draw(); });
    cancelAnimationFrame(raf); const loop = () => { if (S.section !== 'piano' || !document.body.contains(cv)) return; draw(); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop);
  }
  function onNote(e) {
    if (S.section !== 'piano') return; const s = st();
    if (e.type === 'on') {
      const { ctx, bus: b } = sound(); ctx.resume(); const old = voices.get(e.p); if (old) old.stop();
      voices.set(e.p, Inst.schedule(ctx, b.input, s.inst, e.p, e.v ?? 0.8, ctx.currentTime, 30)); lit.set(e.p, 1);
      const cv = document.getElementById('kpCv'); if (cv && cv._g && cv._g.x[e.p]) { const g = cv._g.x[e.p]; for (let i = 0; i < 10; i++) fx.push({ x: g.x + g.w / 2, y: 0, vx: (Math.random() - 0.5) * 3, vy: Math.random() * 2 + 0.5, life: 1 }); }
      if (s.rec) s.rec.open.set(e.p, { t: performance.now() / 1000 - s.rec.t0, v: e.v ?? 0.8 });
    } else {
      const v = voices.get(e.p); if (v) { v.stop(); voices.delete(e.p); } lit.delete(e.p);
      if (s.rec) { const o = s.rec.open.get(e.p); if (o) { s.rec.notes.push({ t: o.t, d: Math.max(0.05, performance.now() / 1000 - s.rec.t0 - o.t), p: e.p, v: o.v }); s.rec.open.delete(e.p); } }
    }
  }
  function stopRec() {
    const s = st(), r = s.rec; if (!r) return; const now = performance.now() / 1000 - r.t0;
    r.open.forEach((o, p) => r.notes.push({ t: o.t, d: Math.max(0.05, now - o.t), p, v: o.v })); s.rec = null;
    if (!r.notes.length) { toast('Nothing was played, so nothing was recorded.'); return; }
    const t0 = Math.min(...r.notes.map(n => n.t)); r.notes.forEach(n => { n.t -= t0; });
    s.take = { notes: r.notes.sort((a, b) => a.t - b.t), dur: Math.max(...r.notes.map(n => n.t + n.d)) };
  }
  // the take as a song (120 BPM: one beat = half a second, so the timing is kept exactly)
  const takeSeq = () => { const s = st(); return { name: 'My playing', bpm: 120, meter: 4, key: { tonic: 0, mode: 'major' }, parts: [{ id: 'p', name: 'Played', role: 'melody', inst: s.inst, vol: 0, pan: 0, verb: 0.2, notes: s.take.notes.map(n => ({ b: +(n.t * 2).toFixed(3), l: +(n.d * 2).toFixed(3), p: n.p, v: n.v })) }] }; };
  function playTake(m) {
    const s = st(); if (s.playing) { Player.stop(); s.playing = false; render(m); return; }
    Inst.render(takeSeq(), { tail: 1.5 }).then(buf => { s.playing = true; render(m); Player.play([{ buf }], { from: 0, onEnd: () => { s.playing = false; if (S.section === 'piano') render(m); } }); });
  }
  async function saveClip() {
    const s = st(), name = await Dialog.prompt('Save as clip', 'My playing', 'Clip name'); if (!name) return;
    const seq = takeSeq(), buf = await Inst.render(seq, { tail: 1.2 }), id = uid('clip');
    const notes = seq.parts[0].notes, beats = Math.max(...notes.map(n => n.b + n.l));
    await Store.putBlob(id, new Blob([IO.wav(buf)], { type: 'audio/wav' }));
    await Store.putItem({ id, type: 'clip', name, song: 'Free play', bpm: 120, key: seq.key, meter: 4, beats, duration: buf.duration, tracks: ['song'], label: 'played', parts: [{ role: 'melody', name: 'Played', inst: s.inst, notes }], chords: [], created: Date.now() });
    if (typeof Game !== 'undefined') { Game.count('clips'); Game.addXP(15, 'Clip saved'); }
    toast(`Saved "${esc(name)}" to My Library → Clips. Put it in Song Builder with other clips.`, 6000);
  }
  function draw() {
    const cv = document.getElementById('kpCv'); if (!cv || !cv._g) return; const c = cv._c, G = cv._g, W = cv._W, H = cv._H, s = st();
    c.fillStyle = '#03040b'; c.fillRect(0, 0, W, H);
    for (const black of [false, true]) for (let p = G.lo; p <= G.hi; p++) {
      const g = G.x[p]; if (g.black !== black) continue; const h = black ? H * 0.62 : H, on = lit.has(p), learn = s.learnP === p;
      const gr = c.createLinearGradient(0, 0, 0, h); if (black) { gr.addColorStop(0, '#11152a'); gr.addColorStop(1, '#1e2440'); } else { gr.addColorStop(0, '#dfe8ff'); gr.addColorStop(1, '#f6f8ff'); }
      c.fillStyle = gr; rr(c, g.x + 1, -4, g.w - 2, h + 2, 5); c.fill();
      if (on || learn) { c.globalCompositeOperation = 'lighter'; const lg = c.createLinearGradient(0, 0, 0, h); lg.addColorStop(0, learn ? '#ffd27a' : '#6fcfff'); lg.addColorStop(1, 'rgba(111,207,255,0.05)'); c.fillStyle = lg; c.globalAlpha = 0.85; rr(c, g.x + 1, -4, g.w - 2, h + 2, 5); c.fill(); c.globalAlpha = 1; c.strokeStyle = '#effbff'; c.lineWidth = 1.5; rr(c, g.x + 1.5, -4, g.w - 3, h + 1, 5); c.stroke(); c.globalCompositeOperation = 'source-over'; }
      const kl = Input.keys.label(p);
      if (kl) { const kw = Math.min(g.w - 6, 22), ky = black ? h * 0.72 : h * 0.78; c.fillStyle = on ? '#07101f' : black ? 'rgba(111,207,255,.22)' : 'rgba(26,76,122,.12)'; rr(c, g.x + g.w / 2 - kw / 2, ky - 11, kw, 19, 5); c.fill(); c.fillStyle = on ? '#effbff' : black ? '#cfeeff' : '#1a4c7a'; c.font = `800 ${Math.min(13, g.w * 0.45)}px ${UI.css('--f-ui')}`; c.textAlign = 'center'; c.fillText(kl, g.x + g.w / 2, ky + 3); c.textAlign = 'left'; }
      if (!black && Theory.pc(p) === 0) { c.fillStyle = '#6b7280'; c.font = `600 ${Math.min(10, g.w * 0.36)}px ${UI.css('--f-mono')}`; c.textAlign = 'center'; c.fillText(Theory.name(p), g.x + g.w / 2, h - 6); c.textAlign = 'left'; }
    }
    // sparks rising out of played keys
    c.globalCompositeOperation = 'lighter'; for (let i = fx.length - 1; i >= 0; i--) { const f = fx[i]; f.x += f.vx; f.y += f.vy; f.life -= 0.04; if (f.life <= 0) { fx.splice(i, 1); continue; } c.globalAlpha = f.life; c.fillStyle = '#9fdcff'; c.fillRect(f.x - 1.2, f.y - 1.2, 2.4, 2.4); } c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    const sus = document.getElementById('kpSus'); if (sus) sus.classList.toggle('on', Input.keys.sustain);
    const rt = document.getElementById('kpRecT'); if (rt && s.rec) rt.textContent = `Recording… ${fmtSec(performance.now() / 1000 - s.rec.t0)} · ${s.rec.notes.length + s.rec.open.size} notes`;
  }
  function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function leave() { const s = st(); if (s.rec) stopRec(); Input.keys.cancelLearn(); s.learnP = null; Input.setKeys(false); if (unIn) { unIn(); unIn = null; } if (unKeys) { unKeys(); unKeys = null; } cancelAnimationFrame(raf); voices.forEach(v => v.stop()); voices.clear(); lit.clear(); }
  Sections.piano = { render, leave, toggle: () => { const s = st(); if (s.take) playTake(document.getElementById('main')); }, history: () => ({ undo: false, redo: false }), save: () => { if (st().take) saveClip(); else toast('Record something first.'); } };
})();
