// explorer.js - Instrument Explorer: every instrument in the song or a remix, its notes and exactly when they
// happen, in a view that suits the instrument; solo, mute, slow down, loop, edit and turn into a piano lesson.
'use strict';
(() => {
  const st = () => S.exp || (S.exp = { source: 'song', part: null, view: null, speed: 1, loop: null, edit: false, with: 'solo' });
  const VIOLIN = [55, 62, 69, 76], VNAMES = ['G', 'D', 'A', 'E'];
  function seqOf() {
    const s = st();
    if (S.exSource) { s.source = S.exSource; S.exSource = null; }
    if (S.exPart !== undefined && S.exPart !== null) { s.part = S.exPart; s.view = null; S.exPart = null; } else if (S.exPart === null) S.exPart = undefined;
    if (s.source === 'remix') { const v = typeof Remix !== 'undefined' && Remix.cur(); if (v) return { seq: v, kind: 'remix' }; s.source = 'song'; }
    const r = curSong(); return r ? { seq: Song.seq(r), kind: 'song', r } : null;
  }
  const viewsFor = I => { const v = [['timeline', 'When it plays']]; if (I.drums) return v.concat([['drums', 'Drum grid'], ['list', 'Note list']]); v.push(['staff', 'Sheet music']); if (I.id === 'piano' || I.family === 'keys') v.push(['keys', 'Piano keys']); if (I.family === 'guitar') v.push(['tab', 'Guitar tab']); if (I.family === 'bass' || I.id === 'contrabass') v.push(['btab', 'Bass tab']); if (['violin', 'viola', 'strings'].includes(I.id)) v.push(['violin', 'Violin strings']); if (!(I.id === 'piano' || I.family === 'keys')) v.push(['keys', 'On a piano']); v.push(['list', 'Note list']); return v; };
  // "All notes": every pitched part merged into one playable keyboard part. It shares the parts' note objects, so
  // moving or resizing a note edits the original part; deletions and new notes are written back by syncAll.
  const ALL = '__all';
  function allPart(seq) {
    const from = seq.parts.filter(p => !Inst.isDrum(p.inst)), owner = new Map();
    from.forEach(p => p.notes.forEach(n => owner.set(n, p)));
    const notes = from.flatMap(p => p.notes).sort((a, b) => a.b - b.b || a.p - b.p);
    return { id: ALL, name: 'All notes', role: 'all', inst: st().allInst || 'piano', color: '#e8d6a8', notes, vol: 0, pan: 0, verb: 0.2, mute: false, solo: false, _from: from, _owner: owner };
  }
  const playSeq = (seq, part) => part.id === ALL ? { ...seq, parts: [...seq.parts.filter(p => Inst.isDrum(p.inst)), part] } : seq;
  function syncAll(part) {
    const keep = new Set(part.notes);
    part._from.forEach(p => { for (let i = p.notes.length - 1; i >= 0; i--) if (!keep.has(p.notes[i])) p.notes.splice(i, 1); });
    const added = part.notes.filter(n => !part._owner.has(n)); if (!added.length) return;
    // a new note joins the part whose notes sit closest in pitch
    added.forEach(n => {
      let best = part._from[0], bd = Infinity;
      part._from.forEach(p => { if (!p.notes.length) return; const mid = p.notes.reduce((s, x) => s + x.p, 0) / p.notes.length; if (Math.abs(mid - n.p) < bd) { bd = Math.abs(mid - n.p); best = p; } });
      if (best) { best.notes.push(n); best.notes.sort((a, b) => a.b - b.b); part._owner.set(n, best); }
    });
  }
  const bufCache = new Map();
  async function partBuffer(seq, part, mode) {
    const s = st(), parts = mode === 'solo' ? seq.parts.map(p => ({ ...p, mute: p !== part, solo: false })) : seq.parts.map(p => ({ ...p, solo: false }));
    const k = [seq.name, part.id, mode, s.speed, parts.map(p => p.inst + p.mute + p.notes.length + (p.notes[0] ? p.notes[0].p : '')).join()].join('|');
    if (bufCache.has(k)) return bufCache.get(k);
    setStatus(`Rendering ${part.name}`, 0.2); const b = await Inst.render({ ...seq, parts }, { tempoScale: s.speed, tail: 2, progress: p => setStatus(`Rendering ${part.name}`, p) }); setStatus('Ready', 1);
    if (bufCache.size > 10) bufCache.delete(bufCache.keys().next().value); bufCache.set(k, b); return b;
  }
  let playMap = null; // seconds -> beats for the current playback
  async function play() {
    const s = st(), src = seqOf(); if (!src) return; const part = s.part === ALL ? allPart(src.seq) : src.seq.parts.find(p => p.id === s.part); if (!part) return; const seq = playSeq(src.seq, part);
    if (Player.playing) { Player.stop(); return; }
    const loopB = s.loop ? [s.loop[0] * seq.meter, s.loop[1] * seq.meter] : null;
    if (s.with === 'original' && src.kind === 'song') {
      const toB = t => Song.secToBeat(seq, t); playMap = toB;
      Player.play([{ buf: src.r.buffer }], { from: loopB ? Song.beatToSec(seq, loopB[0]) : Player.pos(), loop: loopB ? [Song.beatToSec(seq, loopB[0]), Song.beatToSec(seq, loopB[1])] : null, rate: s.speed });
      return;
    }
    const b = await partBuffer(seq, part, s.with === 'mix' ? 'mix' : 'solo'), spb = 60 / (seq.bpm * s.speed);
    playMap = t => t / spb;
    Player.play([{ buf: b }], { from: loopB ? loopB[0] * spb : 0, loop: loopB ? [loopB[0] * spb, loopB[1] * spb] : null });
  }
  Player.onState(() => { const b = document.getElementById('exPlay'); if (b) b.textContent = Player.playing ? 'Stop' : 'Play'; });

  function render(m) {
    const s = st(), src = seqOf();
    if (!src) { m.innerHTML = `<div class="card stack"><h2>No song yet</h2><p class="muted">Add a song on the Song page to explore its instruments.</p><button class="primary" id="toStudio">Go to Studio</button></div>`; m.querySelector('#toStudio').onclick = () => go('studio'); return; }
    const seq = src.seq, hasPitched = seq.parts.some(p => p.notes.length && !Inst.isDrum(p.inst));
    if (s.part === ALL && !hasPitched) s.part = null;
    if (s.part !== ALL && !seq.parts.find(p => p.id === s.part)) s.part = (seq.parts.find(p => p.notes.length && !Inst.isDrum(p.inst)) || seq.parts[0]).id;
    const isAll = s.part === ALL, part = isAll ? allPart(seq) : seq.parts.find(p => p.id === s.part), I = Inst.info(part.inst), views = viewsFor(I); if (!views.find(v => v[0] === s.view)) s.view = views[0][0];
    const st2 = Song.stats(part), key = seq.key, remixOK = typeof Remix !== 'undefined' && Remix.cur(), bars = Math.ceil(seq.lengthBeats / seq.meter);
    m.innerHTML = `<div class="stack">
      <div class="card stack"><div class="row between"><h2>Notes</h2><button class="linkbtn small" onclick="go('rebuild')" title="Drum hits, bass, swing and the other measurements, in detail">Beat analysis (advanced)</button><div class="seg"><button data-src="song" class="${src.kind === 'song' ? 'on' : ''}">Song</button><button data-src="remix" class="${src.kind === 'remix' ? 'on' : ''}" ${remixOK ? '' : 'disabled'} title="${remixOK ? '' : 'Open a variation in Remix Lab first'}">Current remix</button></div></div>
        <p class="small muted">${src.kind === 'song' ? `Parts transcribed from <b>${esc(seq.name)}</b>. Pick one to see its notes and exactly when they happen.` : `Tracks of the remix <b>${esc(seq.name)}</b>.`}</p>
        <div class="chips">${hasPitched ? `<button class="chip ${isAll ? 'on' : ''}" data-part="${ALL}" style="--c:#e8d6a8"><i></i>All notes <span class="muted">· ${esc(Inst.info(st().allInst || 'piano').name)}</span></button>` : ''}${seq.parts.map(p => `<button class="chip ${p.id === s.part ? 'on' : ''}" data-part="${p.id}" style="--c:${p.color}"><i></i>${esc(p.name)} <span class="muted">· ${esc(Inst.info(p.inst).name)}</span></button>`).join('')}</div>
      </div>
      ${isAll ? `<p class="small muted">Every pitched part (melody, chords, bass…) merged into one part you can play on piano. Notes keep their part's colour. Edits here change the original parts.</p>` : ''}
      <div class="card stack">
        <div class="row between"><div class="stack tight" style="min-width:0"><h3 style="color:${part.color}">${esc(part.name)}</h3><h2>${esc(I.name)} <span class="small muted">${st2.n} ${I.drums ? 'hits' : 'notes'}${st2.n && !I.drums ? ` · ${Theory.name(st2.lo, key)} to ${Theory.name(st2.hi, key)}` : ''}</span></h2>${src.kind === 'song' && st2.n && !I.drums ? confPill(st2.conf) : ''}</div>
          <div class="row"><label class="small muted" for="exInst">Hear it as</label><select id="exInst">${Inst.LIST.filter(x => x.drums === I.drums).map(x => `<option value="${x.id}" ${x.id === part.inst ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div></div>
        <div class="toolbar">
          <button class="primary" id="exPlay">${Player.playing ? 'Stop' : 'Play'}</button>
          <span class="seg">${[['solo', 'Solo'], ['mix', 'With the others'], ...(src.kind === 'song' ? [['original', 'Original recording']] : [])].map(([k, l]) => `<button data-with="${k}" class="${s.with === k ? 'on' : ''}">${l}</button>`).join('')}</span>
          <div class="slider" style="min-width:200px"><label for="exSpeed">Speed</label><input type="range" id="exSpeed" min="0.25" max="1" step="0.05" value="${s.speed}"><output>${Math.round(s.speed * 100)}%</output></div>
          <span class="small muted">Loop bars</span><input type="number" id="exLa" min="1" max="${bars}" value="${s.loop ? s.loop[0] + 1 : 1}"><span>–</span><input type="number" id="exLb" min="1" max="${bars}" value="${s.loop ? s.loop[1] : Math.min(bars, 4)}"><button id="exLoop" class="${s.loop ? 'on' : ''}">${s.loop ? 'Looping' : 'Loop'}</button>
        </div>
        <div class="toolbar"><span class="seg">${views.map(([k, l]) => `<button data-view="${k}" class="${s.view === k ? 'on' : ''}">${l}</button>`).join('')}</span>
          <span class="sep"></span>${I.drums ? '' : `${isAll ? '' : `<button id="exEdit" class="${s.edit ? 'on' : ''}">Edit notes</button>`}<button id="exLesson">Make a piano lesson</button>`}<button id="exMid">MIDI</button>${I.drums ? '' : '<button id="exXml">MusicXML</button>'}<button id="exWav">WAV</button>
          <span class="seg" title="Mute or solo in mixes">${''}</span></div>
        <div id="exView"></div>
        ${(s.edit || isAll) && !I.drums ? `${isAll ? '<h3>Piano roll <span class="small muted">· tap empty space to add a note, drag to move, drag its end to lengthen</span></h3>' : ''}<div id="exRoll"></div>` : ''}
        ${src.kind === 'song' && !I.drums ? '<p class="small muted">Faint notes have low confidence: the transcription is less sure about them. Check by ear with "Original recording" and fix with Edit notes.</p>' + detailRow(src.r) : ''}
      </div>
    </div>`;
    wire(m, src, seq, part, I);
    if (src.kind === 'song') wireDetail(m, src.r);
  }
  function wire(m, src, seq, part, I) {
    const s = st(), redo = () => { bufCache.clear(); UI.refresh(); };
    m.querySelectorAll('[data-src]').forEach(b => b.onclick = () => { s.source = b.dataset.src; s.part = null; Player.stop(); UI.refresh(); });
    m.querySelectorAll('[data-part]').forEach(b => b.onclick = () => { s.part = b.dataset.part; s.view = null; s.edit = false; Player.stop(); UI.refresh(); });
    m.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { s.view = b.dataset.view; UI.refresh(); });
    m.querySelectorAll('[data-with]').forEach(b => b.onclick = () => { s.with = b.dataset.with; Player.stop(); UI.refresh(); });
    m.querySelector('#exInst').onchange = e => { const nI = Inst.BY[e.target.value]; if (part.id === ALL) { s.allInst = nI.id; Player.stop(); redo(); return; } part.inst = nI.id; part.color = src.kind === 'song' ? part.color : nI.color; Player.stop(); redo(); };
    m.querySelector('#exPlay').onclick = play;
    const sp = m.querySelector('#exSpeed'); sp.oninput = () => { s.speed = +sp.value; sp.nextElementSibling.textContent = Math.round(s.speed * 100) + '%'; }; sp.onchange = () => { if (Player.playing) { Player.stop(); play(); } };
    m.querySelector('#exLoop').onclick = () => { if (s.loop) s.loop = null; else { const a = Math.max(1, +m.querySelector('#exLa').value), b = Math.max(a, +m.querySelector('#exLb').value); s.loop = [a - 1, b]; } Player.stop(); UI.refresh(); };
    const ed = m.querySelector('#exEdit'); if (ed) ed.onclick = () => { s.edit = !s.edit; UI.refresh(); };
    const ls = m.querySelector('#exLesson'); if (ls) ls.onclick = () => {
      // a lesson of this one line: the looped bars, or eight bars from where the part first plays
      const M = seq.meter, first = part.notes.find(n => (n.c ?? 1) > 0.3) || part.notes[0], a = s.loop ? s.loop[0] * M : first ? Math.floor(first.b / M) * M : 0, b = s.loop ? s.loop[1] * M : Math.min(seq.lengthBeats, a + M * 8);
      const one = Song.slice({ ...seq, parts: [{ ...part, id: 'melody', role: 'melody' }] }, a, b);
      go('teacher', { lessonFrom: { ...one, name: part.name, bpm: seq.bpm, meter: M, key: seq.key, source: { name: seq.name, songId: seq.songId, fromBeat: a } } });
    };
    const one = { ...seq, name: `${seq.name} ${part.name}`, parts: [part] };
    m.querySelector('#exMid').onclick = () => IO.save(IO.safeName(one.name) + '.mid', IO.midiWrite(one));
    const xb = m.querySelector('#exXml'); if (xb) xb.onclick = () => IO.save(IO.safeName(one.name) + '.musicxml', IO.musicxml(one));
    m.querySelector('#exWav').onclick = async () => { if (src.kind === 'song' && !(await IO.rightsOK())) return; const b = await partBuffer(playSeq(seq, part), part, 'solo'); IO.save(IO.safeName(one.name) + '.wav', IO.wav(b)); };
    drawView(m.querySelector('#exView'), src, seq, part, I);
    const roll = m.querySelector('#exRoll'), isAll = part.id === ALL;
    if (roll) PianoRoll.mount(roll, { notes: part.notes, meter: seq.meter, len: seq.lengthBeats, color: part.color, colorOf: isAll ? n => (part._owner.get(n) || part).color : null, key: seq.key, inst: part.inst, onBefore: () => { }, onChange: () => { if (isAll) syncAll(part); bufCache.clear(); drawView(m.querySelector('#exView'), src, seq, part, I); if (src.r) src.r.edited = true; }, beatOf: t => playMap ? playMap(t) : 0 });
  }
  function drawView(host, src, seq, part, I) {
    const s = st(); host.innerHTML = ''; const W = Math.max(300, host.clientWidth || host.parentElement.clientWidth - 30);
    const beatOfNow = t => playMap ? playMap(t) : 0;
    if (s.view === 'timeline') {
      host.innerHTML = '<div class="scrollx"><canvas id="exTl"></canvas></div>'; const cv = host.querySelector('#exTl');
      const len = seq.lengthBeats, pxb = Math.max(W / len, 14), TW = Math.ceil(len * pxb), WH = src.kind === 'song' ? 60 : 0, ps = part.notes.map(n => n.p), lo = ps.length ? Math.min(...ps) : 60, hi = ps.length ? Math.max(...ps) : 72, rows = Math.max(12, hi - lo + 1), RH = I.drums ? 18 : Math.max(5, Math.min(12, 220 / rows)), drumRows = I.drums ? [...new Set(ps)].sort((a, b) => b - a) : null, H = WH + 22 + (I.drums ? drumRows.length * RH : rows * RH) + 6;
      const c = hiDPI(cv, TW, H); c.fillStyle = '#0a0d13'; c.fillRect(0, 0, TW, H);
      if (src.kind === 'song') { const r = src.r, t0 = Song.beatToSec(seq, 0), t1 = Song.beatToSec(seq, len); drawPeaks(c, bufPeaks(r.buffer, TW, Math.max(0, t0), Math.min(r.buffer.duration, t1)), 0, 2, TW, WH - 4, 'rgba(122,162,247,.3)', 'rgba(122,162,247,.7)'); }
      for (let b = 0; b <= len; b++) { const x = b * pxb; c.fillStyle = b % seq.meter === 0 ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.04)'; c.fillRect(x, 0, 1, H); if (b % seq.meter === 0) { c.fillStyle = 'rgba(233,237,242,.5)'; c.font = '10px ' + UI.css('--f-mono'); c.fillText(b / seq.meter + 1, x + 3, WH + 14); } }
      (seq.chords || []).forEach(ch => { if (ch.nc || ch.l * pxb < 24) return; c.fillStyle = '#bcb2ff'; c.font = '600 10px ' + UI.css('--f-mono'); c.fillText(Theory.chordName(ch, seq.key), ch.b * pxb + 26, WH + 14); });
      const y0 = WH + 20, yOf = p => I.drums ? y0 + drumRows.indexOf(p) * RH : y0 + (hi - p) * RH;
      if (I.drums) drumRows.forEach((p, i) => { c.fillStyle = 'rgba(233,237,242,.55)'; c.font = '10px ' + UI.css('--f-ui'); c.fillText(Inst.DRUM_NAMES[p] || p, 4, y0 + i * RH + RH - 5); });
      part.notes.forEach(n => { c.globalAlpha = 0.3 + 0.7 * (n.c ?? 1); c.fillStyle = part.color; c.fillRect(n.b * pxb, yOf(n.p) + 1, I.drums ? Math.max(3, pxb * 0.18) : Math.max(2, n.l * pxb - 1), RH - 2); if (!I.drums && n.l * pxb > 24 && RH >= 9) { c.globalAlpha = 1; c.fillStyle = '#0b0e14'; c.font = `600 ${RH - 2}px ${UI.css('--f-mono')}`; c.fillText(Theory.name(n.p, seq.key), n.b * pxb + 2, yOf(n.p) + RH - 2); } c.globalAlpha = 1; });
      const ph = UI.playhead(UI.hostFor(cv), t => beatOfNow(t) * pxb, TW); const wrap = host.querySelector('.scrollx');
      Player.onFrame((t) => { ph(t); const b = beatOfNow(t); setClock(`${Math.floor(b / seq.meter) + 1}.${Math.floor(((b % seq.meter) + seq.meter) % seq.meter) + 1}`); const x = b * pxb; if (x > wrap.scrollLeft + wrap.clientWidth - 40 || x < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, x - 40); }, 'explorer-roll');
      cv.onclick = e => { const b = e.offsetX / pxb; if (src.kind === 'song' && s.with === 'original') Player.seek(Song.beatToSec(seq, b)); else Player.seek(b * 60 / (seq.bpm * s.speed)); };
    } else if (s.view === 'staff' || s.view === 'violin') {
      host.innerHTML = '<div class="sheet-host" style="max-height:560px;overflow:auto"><canvas></canvas></div>';
      const clef = I.id === 'piano' && part.notes.some(n => n.p < 55) && part.notes.some(n => n.p >= 62) ? 'grand' : I.clef === 'grand' ? (Theory.mean(part.notes.map(n => n.p)) < 57 ? 'bass' : 'treble') : I.clef;
      const label = s.view === 'violin' ? n => { let k = 0; for (let i = 3; i >= 0; i--) if (n.p >= VIOLIN[i]) { k = i; break; } if (n.p - VIOLIN[k] > 7 && k < 3) k++; return VNAMES[Math.min(3, k)] + (n.p - VIOLIN[Math.min(3, k)] > 7 ? ' 3rd pos' : ''); } : null;
      Notation.draw(host.querySelector('canvas'), [{ clef: s.view === 'violin' ? 'treble' : clef, notes: part.notes, name: part.name }], { meter: seq.meter, key: seq.key, len: seq.lengthBeats, chords: seq.chords, names: s.view !== 'violin', label, paper: true });
      if (s.view === 'violin') { const cnt = [0, 0, 0, 0]; part.notes.forEach(n => { let k = 0; for (let i = 3; i >= 0; i--) if (n.p >= VIOLIN[i]) { k = i; break; } cnt[k]++; }); host.insertAdjacentHTML('afterbegin', `<p class="small muted">Letters under each note name the string to play it on (G, D, A, E), in first position where possible. Most notes are on the ${VNAMES[cnt.indexOf(Math.max(...cnt))]} string. ${part.notes.some(n => n.p < 55) ? 'Some notes are below the violin\'s lowest string (G3) and would need an octave change.' : ''}</p>`); }
    } else if (s.view === 'tab' || s.view === 'btab') {
      host.innerHTML = `<p class="small muted">${s.view === 'tab' ? 'Standard tuning E A D G B E. Numbers are frets; positions are chosen to keep the hand still.' : 'Four-string bass, E A D G.'} A red ? means the note is outside the instrument's range.</p><div class="scrollx"><canvas></canvas></div>`;
      Notation.tab(host.querySelector('canvas'), part.notes, { kind: s.view === 'tab' ? 'guitar' : 'bass', meter: seq.meter, len: seq.lengthBeats, width: W });
    } else if (s.view === 'keys') {
      host.innerHTML = `<canvas id="exKb"></canvas><div class="row small muted" id="exNow">Press Play: the keys light up as the part plays.</div>`;
      const cv = host.querySelector('#exKb'), ps = part.notes.map(n => n.p), lo = Math.floor((Math.min(...ps, 60) - 1) / 12) * 12, hi = Math.ceil((Math.max(...ps, 72) + 1) / 12) * 12;
      const drawK = b => { const on = part.notes.filter(n => b >= n.b && b < n.b + n.l); Notation.keys(cv, on.map(n => ({ p: n.p, color: part.color })), { lo, hi, width: W, height: 90, labels: true }); const el = document.getElementById('exNow'); if (el && on.length) el.textContent = `Bar ${Math.floor(b / seq.meter) + 1}: ${on.map(n => Theory.name(n.p, seq.key)).join(' + ')}${(() => { const ch = (seq.chords || []).find(c => b >= c.b && b < c.b + c.l); return ch && !ch.nc ? ' · chord ' + Theory.chordName(ch, seq.key) : ''; })()}`; };
      drawK(-1); Player.onFrame(t => drawK(beatOfNow(t)), 'explorer-keys');
    } else if (s.view === 'drums') {
      const rows = [...new Set(part.notes.map(n => n.p))].sort((a, b) => b - a), M = seq.meter, b0 = s.loop ? s.loop[0] * M : 0, nb = Math.min(4, Math.ceil(seq.lengthBeats / M)), steps = nb * M * 4;
      host.innerHTML = `<p class="small muted">Bars ${b0 / M + 1}–${b0 / M + nb}, sixteenth notes. Darker = softer.</p><div class="scrollx"><div style="display:grid;grid-template-columns:88px repeat(${steps},minmax(14px,1fr));gap:2px;min-width:${88 + steps * 16}px">${rows.map(p => `<div class="small" style="white-space:nowrap">${esc(Inst.DRUM_NAMES[p] || 'Note ' + p)}</div>` + Array.from({ length: steps }, (_, i) => { const hit = part.notes.find(n => n.p === p && Math.abs(n.b - (b0 + i / 4)) < 0.13); return `<div style="height:22px;border-radius:3px;background:${hit ? part.color : (i % 4 === 0 ? 'var(--panel3)' : 'var(--panel2)')};opacity:${hit ? 0.35 + 0.65 * (hit.v ?? 0.8) : 1}"></div>`; }).join('')).join('')}</div></div>`;
    } else {
      const rows = part.notes.slice(0, 600);
      host.innerHTML = `<div class="scrollx" style="max-height:420px;overflow:auto"><table><tr><th>When (bar.beat)</th>${src.kind === 'song' ? '<th>Time</th>' : ''}<th>${I.drums ? 'Drum' : 'Note'}</th><th>Length</th><th>Velocity</th>${src.kind === 'song' ? '<th>Confidence</th>' : ''}</tr>${rows.map((n, i) => `<tr data-row="${i}" style="cursor:pointer"><td class="mono">${Math.floor(n.b / seq.meter) + 1}.${(n.b % seq.meter + 1).toFixed(2)}</td>${src.kind === 'song' ? `<td class="mono">${fmtSec(Song.beatToSec(seq, n.b))}</td>` : ''}<td class="mono">${I.drums ? esc(Inst.DRUM_NAMES[n.p] || n.p) : Theory.name(n.p, seq.key)}</td><td class="mono">${n.l.toFixed(2)} beats</td><td class="mono">${Math.round((n.v ?? 0.8) * 127)}</td>${src.kind === 'song' ? `<td>${UI.confBar(n.c ?? 0.5)}</td>` : ''}</tr>`).join('')}</table></div>${part.notes.length > 600 ? `<p class="small muted">Showing the first 600 of ${part.notes.length}.</p>` : ''}`;
      host.querySelectorAll('[data-row]').forEach(tr => tr.onclick = () => { const n = rows[+tr.dataset.row]; if (src.kind === 'song') { s.with = 'original'; Player.play([{ buf: src.r.buffer }], { from: Math.max(0, Song.beatToSec(seq, n.b) - 0.2) }); playMap = t => Song.secToBeat(seq, t); } else { const ctx = AC(); ctx.resume(); Inst.schedule(ctx, ctx.destination, part.inst, n.p, n.v ?? 0.8, ctx.currentTime + 0.02, n.l * 60 / seq.bpm); } });
    }
  }
  Sections.explorer = { render, toggle: play, history: () => ({ undo: false, redo: false }) };
})();
