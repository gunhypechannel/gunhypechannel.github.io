// teacher.js - Piano Teacher: lessons generated from any song, remix or melody. Falling notes over a lit keyboard,
// sheet music, piano roll and chord diagrams; finger numbers and hand colours; six teaching modes; input from the
// screen, computer keys, MIDI keyboards and (where allowed) the microphone; scoring and progress over time.
'use strict';
const Progress = (() => {
  let data = null;
  async function load() { if (data) return data; const it = await Store.getItem('progress'); data = it && it.data ? it.data : { sessions: [], lessons: {}, minutes: 0 }; return data; }
  let saveT = 0; function save() { clearTimeout(saveT); saveT = setTimeout(() => Store.putItem({ id: 'progress', type: 'progress', name: 'Practice progress', data }), 800); }
  async function record(key, name, s) {
    await load(); data.sessions.push({ at: Date.now(), key, name, ...s }); if (data.sessions.length > 400) data.sessions = data.sessions.slice(-400);
    data.minutes = +(data.minutes + (s.minutes || 0)).toFixed(2);
    const L = data.lessons[key] || (data.lessons[key] = { name, attempts: 0, best: 0, bars: {}, completed: false, mastered: false, level: s.level });
    L.attempts++; L.level = s.level; L.lastSpeed = s.speed; if (s.accuracy != null) L.best = Math.max(L.best, s.accuracy);
    if (s.complete) L.completed = true; if (s.mode === 'performance' && s.accuracy >= 90 && s.speed >= 1) L.mastered = true;
    Object.entries(s.bars || {}).forEach(([b, v]) => { const x = L.bars[b] || (L.bars[b] = { hit: 0, miss: 0, wrong: 0 }); x.hit += v.hit; x.miss += v.miss; x.wrong += v.wrong; });
    save(); return L;
  }
  return { load, record, get data() { return data; }, save };
})();

(() => {
  const st = () => S.tch || (S.tch = { v: 2, level: 'full', easy: false, hands: 'both', view: 'fall', speed: 0.7, metro: false, metroVol: 0.4, songVol: 0.9, keys: 'full', names: true, fingers: true, mode: 'beginner', range: null, lesson: null, phrase: 0, loopBars: null, autoSpeed: true, demoOwn: false, backing: 'hand', sound: S.tchSoundNext || 'song' });
  const RH_C = '#6fb6ff', LH_C = '#f6a35e', OK_C = '#5fcf8a', BAD_C = '#ef6b5b';
  const MODES = [
    ['beginner', 'Beginner', 'Simple melody, easy chords, slower'],
    ['guided', 'Guided', 'Phrase by phrase with hand positions'],
    ['wait', 'Wait for note', 'Pauses until you play it'],
    ['practice', 'Practice', 'Loop hard bars, speed up gradually'],
    ['performance', 'Performance', 'Play along and get scored'],
    ['advanced', 'Advanced', 'Fuller chords, both hands, full tempo']
  ];
  // ---------- lesson building ----------
  function sourceFor(s) {
    if (S.lessonFrom) { const v = S.lessonFrom; S.lessonFrom = null; s.src = { kind: 'remix', forSong: curSong() && curSong().id, seq: { ...v, name: v._ready ? v.name : v.source ? v.source.name + ' · ' + v.name : v.name, songId: v.source && v.source.songId } }; if (v._ready) { s.level = v.level; s.easy = !!v.transposed; } s.range = null; s.lesson = null; }
    if (S.lessonRange) { s.range = S.lessonRange.map(x => Math.max(0, x)); S.lessonRange = null; s.lesson = null; s.src = null; }
    if (s.src && s.src.kind === 'remix' && s.src.forSong === (curSong() && curSong().id)) return s.src.seq;
    if (s.src) { s.src = null; s.range = null; s.lesson = null; }
    const r = curSong(); if (!r) return null; const q = Song.seq(r);
    if (!s.range || s._song !== r.id) { s._song = r.id; s.lesson = null; const mel = q.parts.find(p => p.role === 'melody'), first = mel && mel.notes.find(n => (n.c ?? 1) > 0.3); const M = q.meter, start = first ? Math.max(0, Math.floor(first.b / M) * M) : 0; s.range = s.level === 'full' ? [0, q.lengthBeats] : [start, Math.min(q.lengthBeats, start + M * 8)]; }
    const sl = Song.slice(q, s.range[0], s.range[1]); sl.name = q.name; sl.songId = r.id; return sl;
  }
  function build(s) {
    const src = sourceFor(s); if (!src) return null;
    const srcKey = [src.name, s.range || '', src._ver || '', src.songId || ''].join('|');
    if (s.lesson && s.lesson._lv === s.level && s.lesson._easy === s.easy && s.lesson._src === srcKey) return s.lesson;
    // a saved lesson opens exactly as it was, until the level or key option is changed
    const L = src._ready && src.level === s.level && !!src.transposed === s.easy ? JSON.parse(JSON.stringify(src)) : s.level === 'full' ? fullLesson(src, s.easy) : Arranger.lesson(src, s.level, { easyKey: s.easy });
    L._lv = s.level; L._easy = s.easy; L._src = srcKey; L.key0 = src.key;
    L._heard = src.parts.filter(p => !Inst.isDrum(p.inst)).reduce((n, p) => n + p.notes.length, 0);
    L.events = buildEvents(L); s.lesson = L; s.phrase = 0; s.loopBars = null; resetRun(); return L;
  }
  // every note: all pitched notes heard in the song (faint ones too), split between the hands at middle C (melody
  // stays in the right hand), nothing dropped or folded into a smaller range. A chord wider than five notes in one
  // hand passes its extra notes to the other hand when that hand is free; any still left keep no finger number.
  function fullLesson(src, easy) {
    const shift = easy && src.key ? Theory.easyShift(src.key) : 0, R = [], Lh = [];
    const all = src.parts.filter(p => !Inst.isDrum(p.inst)).flatMap(p => p.notes.map(n => ({ b: +n.b, l: Math.max(0.1, +n.l), p: Math.max(21, Math.min(108, Math.round(n.p + shift))), v: n.v ?? 0.7, c: n.c, mel: p.role === 'melody' })))
      .sort((a, b) => a.b - b.b || a.p - b.p);
    const seen = new Map(); // the same key struck twice at once is one key press
    all.forEach(n => { const k = n.p + '@' + Math.round(n.b * 16); if (seen.has(k)) { const o = seen.get(k); o.l = Math.max(o.l, n.l); return; } seen.set(k, n); ((n.mel ? n.p >= 53 : n.p >= 60) ? R : Lh).push(n); });
    const at = list => { const g = new Map(); list.forEach(n => { const k = Math.round(n.b * 25); (g.get(k) || g.set(k, []).get(k)).push(n); }); return g; };
    const gr = at(R), gl = at(Lh), toL = new Set(), toR = new Set();
    const pass = (from, other, to, low) => from.forEach((g, k) => { if (g.length <= 5) return; g.sort((a, b) => low ? a.p - b.p : b.p - a.p); const room = 5 - (other.get(k) || []).length; g.slice(0, Math.max(0, Math.min(room, g.length - 5))).forEach(n => to.add(n)); });
    pass(gr, gl, toL, true); pass(gl, gr, toR, false);
    const fin = (list, hand) => list.slice().sort((a, b) => a.b - b.b || a.p - b.p).map(({ mel, ...n }) => ({ ...n, hand, dt: 0 }));
    const rh = fin([...R.filter(n => !toL.has(n)), ...toR], 'R'), lh = fin([...Lh.filter(n => !toR.has(n)), ...toL], 'L'); Theory.finger(rh, 'R'); Theory.finger(lh, 'L');
    [...rh, ...lh].forEach(n => { if (!(n.f >= 1 && n.f <= 5)) delete n.f; });
    const key = src.key ? { ...src.key, tonic: (src.key.tonic + shift + 12) % 12 } : { tonic: 0, mode: 'major' };
    const part = (id, name, notes, hand, color, vol) => ({ id, role: id, name, inst: 'piano', notes, vol, pan: 0, verb: 0.2, hand, mute: false, solo: false, octave: 0, color });
    return { id: uid('les'), name: src.name, level: 'full', bpm: src.bpm, meter: src.meter || 4, key, lengthBeats: src.lengthBeats, parts: [part('melody', 'Right hand', rh, 'R', '#6fb6ff', 0), part('chords', 'Left hand', lh, 'L', '#f6a35e', -3)], chords: (src.chords || []).map(c => ({ ...c, root: (c.root + shift + 12) % 12 })), transposed: shift, source: { name: src.name, songId: src.songId, fromBeat: src.fromBeat || 0 } };
  }
  // groups of notes that start together (per hand), used by wait mode and scoring
  function buildEvents(L) { const all = L.parts.flatMap(p => p.notes.map(n => ({ ...n, hand: n.hand || p.hand }))).sort((a, b) => a.b - b.b || a.p - b.p); const ev = []; all.forEach(n => { const e = ev[ev.length - 1]; if (e && Math.abs(e.b - n.b) < 0.04) e.notes.push(n); else ev.push({ b: n.b, notes: [n] }); }); return ev; }
  const lessonKey = L => `${L.source.songId || L.name}|${L.source.fromBeat}|${L.lengthBeats}|${L.level}|${L.transposed}`;
  const handsOn = s => s.hands === 'both' ? ['R', 'L'] : [s.hands];

  // ---------- run state (clock, scheduling, scoring) ----------
  let run = null;
  function resetRun() { if (run && run.raf) cancelAnimationFrame(run.raf); stopSound(); stopSong(); run = { playing: false, beat: null, ctxT0: 0, beat0: 0, scheduledTo: -99, waiting: null, hits: new Map(), wrong: [], pressed: new Map(), started: 0, lastLoopClean: true, loopCount: 0, done: false, combo: 0, maxCombo: 0, points: 0, own: null, missIdx: 0, fizzle: 0, burst: null }; }
  const spb = () => 60 / (st().lesson.bpm * st().speed);
  const beatNow = () => { if (!run.playing) return run.beat0; return run.beat0 + (AC().currentTime - run.ctxT0) / spb(); };
  // Sound leaves the speakers later than the audio clock says (output buffers; Bluetooth adds 100-300 ms), so the
  // picture and scoring follow the beat being heard. The browser reports part of this delay; Sync adjusts the rest.
  const delaySec = () => { const c = AC(); return Math.min(0.5, Math.max(0, (c.outputLatency || 0) + (c.baseLatency || 0))) + (st().sync || 0) / 1000; };
  const heardBeat = () => run.playing ? beatNow() - delaySec() / spb() : run.beat0;
  let bus = null; const voices = [];
  function sound() { const ctx = AC(); if (!bus) bus = Inst.liveBus(ctx, 'piano', 0.16); return { ctx, bus }; }
  function stopSound() { voices.splice(0).forEach(v => { try { v.stop(); } catch (e) { } }); }
  let click = null;
  function clickBuf(ctx) { if (click) return click; const sr = ctx.sampleRate, b = ctx.createBuffer(1, Math.floor(sr * 0.05), sr), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.sin(2 * Math.PI * 1100 * i / sr) * Math.exp(-i / (sr * 0.009)) * Math.min(1, i / (sr * 0.0015)); return (click = b); }
  function tickAt(ctx, t, accent) { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = clickBuf(ctx); s.playbackRate.value = accent ? 1.25 : 1; const vol = st().metroVol ?? 0.4; g.gain.value = (accent ? 0.5 : 0.3) * vol * vol; s.connect(g).connect(ctx.destination); s.start(t); }
  function lessonEnd() { const L = st().lesson, s = st(); if (s.loopBars) return s.loopBars[1] * L.meter; if (s.mode === 'guided') { const ph = phrases(L)[s.phrase]; return ph ? ph[1] : L.lengthBeats; } return L.lengthBeats; }
  function lessonStart() { const L = st().lesson, s = st(); if (s.loopBars) return s.loopBars[0] * L.meter; if (s.mode === 'guided') { const ph = phrases(L)[s.phrase]; return ph ? ph[0] : 0; } return 0; }
  // what sounds automatically: everything in demo; otherwise the hand(s) not being practised (and optionally a quiet guide)
  function autoNotes(n) { const s = st(), song = useSong(); if (run.demo) return !song || s.sound === 'both' || s.sound === 'inst'; if (!handsOn(s).includes(n.hand)) return s.backing !== 'none' && (!song || s.sound === 'both' || s.sound === 'inst'); return s.demoOwn; }
  // ---------- the original recording under the lesson ----------
  // Available when the lesson comes straight from a song; stretched to the practice speed (pitch kept) and
  // shifted to the lesson's key when "Easy key" moved it. Not used while a mode waits for you.
  const fromSong = () => { const s = st(), r = curSong(); return !s.src && r && s._song === r.id && s.range ? r : null; };
  const useSong = () => { const s = st(); return !!fromSong() && s.sound !== 'piano' && !(s.mode === 'wait' || (s.mode === 'guided' && run.turn && !run.demo)); };
  let segCache = null, segBusy = null, songSrc = null, songGain = null;
  async function songSegment() {
    const s = st(), r = fromSong(), L = s.lesson; if (!r || !L) return null;
    const q = Song.seq(r), shift = L.transposed || 0, inst = s.sound === 'inst' && r.instBuf, key = [r.id, s.range.join(), s.speed, shift, inst ? 'inst' + (r.instIsMax ? 'max' : '') : 'orig'].join('|');
    if (segCache && segCache.key === key) return segCache.buf;
    if (segBusy && segBusy.key === key) return segBusy.p;
    let done; segBusy = { key, p: new Promise(r => done = r) };
    setStatus(inst ? 'Preparing the instrumental at this speed' : 'Preparing the original song at this speed', 0.3); await sleep(10);
    const buf = inst ? r.instBuf : r.buffer, sr = buf.sampleRate, t0 = Song.beatToSec(q, s.range[0]), t1 = Song.beatToSec(q, s.range[1]) + 1.5;
    const i0 = Math.max(0, Math.floor(t0 * sr)), i1 = Math.min(buf.length, Math.ceil(t1 * sr)), pre = Math.max(0, Math.round(-t0 * sr));
    const tf = 1 / s.speed, total = tf * Math.pow(2, shift / 12), chs = [];
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) { const x = new Float32Array(pre + (i1 - i0)); x.set(buf.getChannelData(c).subarray(i0, i1), pre); chs.push(x); }
    if (Math.abs(total - 1) > 1e-3) { const ys = await Work.stretch(chs, total, sr); ys.forEach((y, c) => chs[c] = shift ? DSP2.resampleLinear(y, Math.round(chs[c].length * tf)) : y); }
    const out = new AudioBuffer({ numberOfChannels: chs.length, length: Math.max(1, chs[0].length), sampleRate: sr }); chs.forEach((x, c) => out.copyToChannel(x, c));
    segCache = { key, buf: out }; segBusy = null; done(out); setStatus('Ready', 1); return out;
  }
  function stopSong() { if (songSrc) { try { songSrc.stop(); } catch (e) { } songSrc = null; } }
  // computer keyboard: move its octave so the coming notes are on letter keys (once at the start, and again only
  // when a whole phrase ahead would be out of reach)
  let lastFit = 0;
  function fitOctave(force, fromB) {
    const s = st(), L = s.lesson; if (!L || s.autoOct === false || Input.midiState === 'connected') return;
    const b0 = fromB ?? (run.playing ? heardBeat() : lessonStart()), mine = L.parts.flatMap(p => p.notes).filter(n => handsOn(s).includes(n.hand) && n.b >= b0 - 0.01 && n.b < b0 + 16).sort((a, b) => a.b - b.b).slice(0, 24);
    if (!mine.length) return; const cur = Input.keys.octave, base = Input.keys.range().map(v => v - cur * 12);
    const fits = o => mine.filter(n => n.p >= base[0] + o * 12 && n.p <= base[1] + o * 12).length;
    if (!force && fits(cur) >= Math.min(mine.length, 4) * 0.75 && mine.slice(0, 4).every(n => n.p >= base[0] + cur * 12 && n.p <= base[1] + cur * 12)) return;
    let best = cur, bf = fits(cur); for (let o = -3; o <= 3; o++) { const f = fits(o); if (f > bf || (f === bf && Math.abs(o) < Math.abs(best))) { best = o; bf = f; } }
    if (best !== cur) { Input.keys.setOctave(best); if (performance.now() - lastFit > 4000) toast(`Computer keys moved ${best > cur ? 'up' : 'down'} to fit the song (octave ${best >= 0 ? '+' : ''}${best})`, 2500); lastFit = performance.now(); const el = document.getElementById('tOct'); if (el) el.textContent = (best >= 0 ? '+' : '') + best; }
  }
  async function start(opts = {}) {
    fitOctave(true, opts.from);
    const s = st(), L = s.lesson; if (!L) return;
    const { ctx } = sound(); ctx.resume();
    stopSound(); stopSong(); if (run.raf) cancelAnimationFrame(run.raf);
    run.demo = !!opts.demo;
    const seg = useSong() ? await songSegment() : null;
    const from = opts.from ?? lessonStart(), countIn = opts.countIn ?? (s.mode !== 'wait' && !opts.demo ? L.meter : 0);
    run.playing = true; run.done = false; run.beat0 = from - countIn; run.ctxT0 = ctx.currentTime + 0.08; run.scheduledTo = run.beat0 - 0.001; run.waiting = null; run.started = performance.now();
    if (seg) {
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = seg; g.gain.value = Math.pow(s.songVol ?? 0.9, 2); songGain = g; src.connect(g).connect(ctx.destination);
      const at = run.beat0 < 0 ? run.ctxT0 + (-run.beat0) * spb() : run.ctxT0, off = Math.max(0, run.beat0) * spb();
      if (off < seg.duration) { src.start(at, off); src.stop(run.ctxT0 + (lessonEnd() - run.beat0) * spb() + 0.05); songSrc = src; }
    }
    run.own = L.parts.flatMap(p => p.notes).filter(n => handsOn(s).includes(n.hand)).sort((a, b) => a.b - b.b); run.missIdx = run.own.findIndex(n => n.b >= from); if (run.missIdx < 0) run.missIdx = run.own.length;
    if (!opts.keepScore && !opts.loop) { run.combo = 0; run.maxCombo = 0; run.points = 0; }
    if (!opts.keepScore) {
      run.hits = new Map(); run.wrong = [];
      // on a phone the settings fill the screen: bring the notes and keyboard into view when playing starts
      const stg = document.getElementById('tStage'); if (stg) { const r = stg.getBoundingClientRect(); const avail = window.innerHeight - dockH(), topH = (document.getElementById('top') || { offsetHeight: 0 }).offsetHeight; if (r.top < topH || r.bottom > avail) window.scrollBy(0, r.height > avail - topH ? r.top - topH : r.bottom - avail); }
    }
    run.raf = requestAnimationFrame(frame); setPlayIcon(true); updateButtons();
  }
  function pause() { if (!run.playing) return; run.beat0 = beatNow(); run.playing = false; stopSound(); stopSong(); cancelAnimationFrame(run.raf); setPlayIcon(false); updateButtons(); draw(); }
  function frame() {
    const s = st(), L = s.lesson; if (!run.playing || !L) return;
    const { ctx, bus } = sound(); let b = beatNow(); const end = lessonEnd();
    // wait-for-note: freeze at the next unplayed event for the practised hands
    if ((s.mode === 'wait' || (s.mode === 'guided' && run.turn)) && !run.demo) {
      const ev = nextOwnEvent(run.waiting ? run.waiting.b - 0.001 : run.beat0 - 0.001);
      if (ev && b >= ev.b) { if (!run.waiting || run.waiting.b !== ev.b) run.waiting = { b: ev.b, need: new Set(ev.notes.filter(n => handsOn(s).includes(n.hand)).map(n => n.p)) }; run.beat0 = ev.b; run.ctxT0 = ctx.currentTime; b = ev.b; }
    }
    // schedule sound ~150 ms ahead
    let ahead = b + 0.15 / spb();
    if ((s.mode === 'wait' || (s.mode === 'guided' && run.turn)) && !run.demo) { const nx = nextOwnEvent(run.beat0 - 0.001); if (nx) ahead = Math.min(ahead, nx.b - 1e-4); }
    if (!run.waiting) {
      L.parts.forEach(p => p.notes.forEach(n => { if (n.b > run.scheduledTo && n.b <= ahead && n.b < end && autoNotes(n)) { const t = run.ctxT0 + (n.b - run.beat0) * spb(); voices.push(Inst.schedule(ctx, bus.input, 'piano', n.p, (n.v ?? 0.7) * (handsOn(s).includes(n.hand) && !run.demo ? 0.45 : 1), Math.max(ctx.currentTime, t), n.l * spb())); } }));
      if (s.metro) for (let k = Math.ceil(run.scheduledTo + 1e-6); k <= ahead; k++) { if (k >= end) break; tickAt(ctx, Math.max(ctx.currentTime, run.ctxT0 + (k - run.beat0) * spb()), ((k % L.meter) + L.meter) % L.meter === 0); }
      run.scheduledTo = ahead;
    }
    if (voices.length > 200) voices.splice(0, 100);
    // missed notes break the combo (wait modes hold the music until you play, so nothing slips past there)
    if (!run.demo && run.own && !(s.mode === 'wait' || (s.mode === 'guided' && run.turn))) { const lateB = b - delaySec() / spb() - 0.3 / spb(), a0 = lessonStart(); while (run.missIdx < run.own.length && run.own[run.missIdx].b < lateB) { const n = run.own[run.missIdx++]; if (n.b >= a0 && n.b < end && !run.hits.has(n)) breakCombo(); } }
    if (b >= end) { finish(); return; }
    setClock(b < 0 ? `-${Math.ceil(-b)}` : `${Math.floor(b / L.meter) + 1}.${Math.floor(b % L.meter) + 1}`);
    draw(run.waiting ? b : b - delaySec() / spb());
    run.raf = requestAnimationFrame(frame);
  }
  function nextOwnEvent(after) { const s = st(), L = s.lesson, end = lessonEnd(); return L.events.find(e => e.b > after && e.b < end && e.notes.some(n => handsOn(s).includes(n.hand))); }
  // ---------- input and scoring ----------
  function onInput(e) {
    if (S.section !== 'teacher') return;
    const s = st(), L = s.lesson; if (!L) return;
    if (e.type === 'on') {
      const { ctx, bus } = sound(); ctx.resume();
      if (e.src !== 'mic') { const v = Inst.schedule(ctx, bus.input, 'piano', e.p, e.v ?? 0.75, ctx.currentTime, 30); run.pressed.set(e.p, { v, ok: null }); } else run.pressed.set(e.p, { ok: null });
      if (run.demo) return;
      const b = heardBeat(); let ok = false;
      if (run.waiting) { if (run.waiting.need.has(e.p)) { run.waiting.need.delete(e.p); ok = true; markHit(e.p, run.waiting.b, 0); if (!run.waiting.need.size) { const wb = run.waiting.b; run.waiting = null; run.beat0 = wb + 0.004; run.ctxT0 = AC().currentTime; run.scheduledTo = wb - 0.001; if (!run.playing) start({ from: wb + 0.004, countIn: 0, keepScore: true }); } } }
      else if (run.playing) {
        const win = 0.28 / spb(); // ±280 ms in beats
        const cand = L.parts.flatMap(p => p.notes).filter(n => n.p === e.p && handsOn(s).includes(n.hand) && Math.abs(n.b - b) <= win && !run.hits.has(n));
        if (cand.length) { const n = cand.sort((x, y) => Math.abs(x.b - b) - Math.abs(y.b - b))[0]; markHit(e.p, n.b, (b - n.b) * spb(), n); ok = true; }
      }
      const pr = run.pressed.get(e.p); if (pr) pr.ok = ok || (!run.playing && !run.waiting) ? (ok ? true : null) : false;
      if (!ok && (run.playing || run.waiting)) { run.wrong.push({ p: e.p, b }); breakCombo(); }
      draw();
    } else if (e.type === 'off') { const pr = run.pressed.get(e.p); if (pr && pr.v) pr.v.stop(); run.pressed.delete(e.p); draw(); }
  }
  function markHit(p, nb, dt, note) { const L = st().lesson; const n = note || L.parts.flatMap(x => x.notes).find(x => x.p === p && Math.abs(x.b - nb) < 0.05 && !run.hits.has(x)); if (n) { run.hits.set(n, dt); addCombo(); const g = K && K.x[n.p], cv = document.getElementById('tFall'); if (g && cv && cv._h) spark(g.x + g.w / 2, cv._h - 3, OK_C, 18); zap(g.x + g.w / 2, cv._h - 2, 0.22, 4); } }
  // combo: every note in a row raises it; the multiplier climbs every 10 notes (up to ×4) and the lightning grows with it
  const comboMult = () => Math.min(4, 1 + Math.floor(run.combo / 10));
  function addCombo() {
    run.combo++; run.maxCombo = Math.max(run.maxCombo, run.combo); run.points += 10 * comboMult();
    if (run.combo % 25 === 0) { run.burst = { text: `${run.combo} COMBO`, t: performance.now() }; const cv = document.getElementById('tFall'); if (cv && K) for (let i = 0; i < 6; i++) zap(Math.random() * K.W, (cv._h || 300) - 2, 0.35, 3); }
    else if (run.combo % 10 === 0 && run.combo <= 30) run.burst = { text: `×${comboMult()}`, t: performance.now() };
  }
  function breakCombo() { if (run.combo >= 5) run.fizzle = performance.now(); run.combo = 0; }
  function drawCombo(c, W, H) {
    const now = performance.now();
    if (run.combo >= 3) {
      const m = comboMult(), x = W - 18, glow = Math.min(1, run.combo / 40);
      c.save(); c.textAlign = 'right'; c.shadowColor = '#6fcfff'; c.shadowBlur = 8 + 18 * glow;
      c.fillStyle = '#effbff'; c.font = `800 ${30 + Math.min(14, run.combo / 6)}px ${UI.css('--f-display')}`; c.fillText(String(run.combo), x, 44);
      c.shadowBlur = 0; c.font = `700 11px ${UI.css('--f-ui')}`; c.fillStyle = 'rgba(160,220,255,.9)'; c.fillText('COMBO', x, 60);
      if (m > 1) { c.font = `800 16px ${UI.css('--f-ui')}`; c.fillStyle = ['', '', '#8fd8ff', '#b8a8ff', '#ffe08a'][m]; c.shadowColor = c.fillStyle; c.shadowBlur = 12; c.fillText('×' + m, x, 80); }
      c.restore();
    }
    if (run.burst) { const k = (now - run.burst.t) / 900; if (k >= 1) run.burst = null; else { c.save(); c.textAlign = 'center'; c.globalAlpha = 1 - k; c.shadowColor = '#6fcfff'; c.shadowBlur = 24; c.fillStyle = '#effbff'; c.font = `900 ${42 + k * 30}px ${UI.css('--f-display')}`; c.fillText(run.burst.text, W / 2, H * 0.42 - k * 30); c.restore(); } }
    if (run.fizzle) { const k = (now - run.fizzle) / 700; if (k >= 1) run.fizzle = 0; else { c.save(); c.textAlign = 'right'; c.globalAlpha = 1 - k; c.fillStyle = '#ff8a7a'; c.font = `700 12px ${UI.css('--f-ui')}`; c.fillText('combo broken', W - 18, 44 + k * 10); c.restore(); } }
  }
  Input.on(onInput);
  function score() {
    const s = st(), L = s.lesson, a = lessonStart(), e = lessonEnd(); const own = L.parts.flatMap(p => p.notes).filter(n => handsOn(s).includes(n.hand) && n.b >= a && n.b < e);
    const hits = own.filter(n => run.hits.has(n)), dts = hits.map(n => Math.abs(run.hits.get(n) || 0)).filter(x => x > 0);
    const bars = {}; own.forEach(n => { const k = Math.floor(n.b / L.meter); const x = bars[k] || (bars[k] = { hit: 0, miss: 0, wrong: 0 }); if (run.hits.has(n)) x.hit++; else x.miss++; });
    run.wrong.filter(w => w.b >= a && w.b < e).forEach(w => { const k = Math.floor(w.b / L.meter); (bars[k] || (bars[k] = { hit: 0, miss: 0, wrong: 0 })).wrong++; });
    const acc = own.length ? Math.round(100 * hits.length / (own.length + run.wrong.length * 0.5)) : 0;
    return { total: own.length, hit: hits.length, wrong: run.wrong.length, accuracy: Math.max(0, Math.min(100, acc)), timing: dts.length ? Math.round(1000 * dts.reduce((x, y) => x + y, 0) / dts.length) : null, bars };
  }
  async function finish() {
    const s = st(), L = s.lesson; run.playing = false; cancelAnimationFrame(run.raf); setPlayIcon(false); stopSong();
    if (run.demo) { run.demo = false; run.beat0 = lessonStart(); updateButtons(); draw(); if (s.mode === 'guided') { run.turnReady = true; render2(); } return; }
    const sc = score(), mins = (performance.now() - run.started) / 60000;
    run.last = sc;
    try { planScore(L, s, sc.accuracy); } catch (e) { }
    await Progress.record(lessonKey(L), L.name, { mode: s.mode, level: s.level, speed: s.speed, accuracy: sc.accuracy, timing: sc.timing, minutes: +mins.toFixed(2), bars: sc.bars, complete: !s.loopBars && s.mode !== 'guided' && sc.accuracy >= 70 });
    if (typeof Game !== 'undefined') reward(L, s, sc);
    // practice: repeat the loop, speeding up after clean passes
    if (s.mode === 'practice' && s.loopBars) {
      run.loopCount++; if (s.autoSpeed && sc.accuracy >= 90 && s.speed < 1) { s.speed = Math.min(1, +(s.speed + 0.05).toFixed(2)); toast(`Clean! Speed now ${Math.round(s.speed * 100)}%`); }
      run.beat0 = lessonStart(); render2(); start({ countIn: 0, loop: true }); return;
    }
    if (s.mode === 'guided') { if (sc.accuracy >= 80) { toast('Nice. On to the next phrase.'); s.phrase = Math.min(phrases(L).length - 1, s.phrase + 1); run.turn = false; run.turnReady = false; } else toast('Try that phrase once more. Tap Listen to hear it again.'); }
    run.beat0 = lessonStart(); render2();
  }
  // stars, XP and the daily challenge after a run
  function reward(L, s, sc) {
    if (sc.total < 4) return; // too short to count
    Game.count('maxCombo', run.maxCombo, true); Game.count('notes', sc.hit);
    const loop = s.mode === 'practice' && s.loopBars;
    if (loop || s.mode === 'guided') { Game.addXP(Math.max(3, Math.round(run.points / 40)), loop ? 'Practice loop' : 'Phrase'); return; }
    const key = lessonKey(L) + (s.loopBars ? '|' + s.loopBars.join('-') : ''), rt = Game.rate(key, sc.accuracy);
    const xp = Math.round(run.points / 25) + rt.stars * 20 + (rt.newBest ? 15 : 0);
    Game.count('lessons');
    const dl = Game.data.daily, isDaily = S.tchDaily === Game.today() && dl && !dl.done && S.song && S.song.id === dl.ref && Math.abs((L.source.fromBeat || 0) - dl.a * L.meter) < 0.01;
    Game.celebrate(`${sc.accuracy}%`, `${rt.stars ? ['', 'Good', 'Great', 'Perfect'][rt.stars] : 'Keep going'} · ${sc.hit}/${sc.total} notes · best combo ${run.maxCombo}${rt.newBest ? ' · <b>New best!</b>' : ''}<br>+${xp} XP`, rt.stars);
    Game.addXP(xp, rt.stars ? `${rt.stars} star${rt.stars > 1 ? 's' : ''}` : 'Lesson');
    if (isDaily) { if (Game.completeDaily(sc.accuracy)) S.tchDaily = null; else if (sc.accuracy < 80) setTimeout(() => toast('Daily challenge: 80% clears it. Try again.'), 3400); }
  }
  function starsBadge(L) { const b = Game.bestOf(lessonKey(L)); if (!b) return ''; return ` <span class="t-stars" title="Your best: ${b.acc}%">${[1, 2, 3].map(i => `<i class="${i <= b.stars ? 'on' : ''}">★</i>`).join('')}</span>`; }
  // phrases: two bars each (one bar in 3/4 if long)
  function phrases(L) { const M = L.meter, n = Math.ceil(L.lengthBeats / (M * 2)), out = []; for (let i = 0; i < n; i++) out.push([i * M * 2, Math.min(L.lengthBeats, (i + 1) * M * 2)]); return out; }

  // ---------- drawing ----------
  let K = null; // keyboard geometry
  function geom(L, W) {
    const ps = L.parts.flatMap(p => p.notes.map(n => n.p)); let lo = Math.min(...ps, 60), hi = Math.max(...ps, 72);
    lo = Math.floor((lo - 2) / 12) * 12; hi = Math.ceil((hi + 2) / 12) * 12; if (hi - lo < 24) hi = lo + 24;
    if (st().keys !== 'fit') { lo = 21; hi = 108; } // the full 88-key piano, A0 to C8
    lo = Math.max(21, Math.min(lo, 21 + 88)); hi = Math.min(108, hi); if (W < 520 && hi - lo > 36) { /* phone: keep it playable */ }
    const whites = []; for (let p = lo; p <= hi; p++) if (!Theory.isBlack(p)) whites.push(p);
    const ww = W / whites.length, x = {}; whites.forEach((p, i) => x[p] = { x: i * ww, w: ww, black: false });
    for (let p = lo; p <= hi; p++) if (Theory.isBlack(p)) { const l = x[p - 1]; x[p] = { x: l.x + ww - ww * 0.31, w: ww * 0.62, black: true }; }
    return { lo, hi, x, ww, W };
  }
  function draw(b) {
    const s = st(), L = s.lesson; if (!L || S.section !== 'teacher') return;
    if (b == null) b = run.playing && !run.waiting ? heardBeat() : run.beat0;
    if (s.view === 'fall') drawFall(b); else if (s.view === 'roll') drawRoll(b); else if (s.view === 'sheet') drawSheetHi(b); else if (s.view === 'chords') drawChordsHi(b);
    drawKeys(b); follow(b);
  }
  const CIRC = ['', '①', '②', '③', '④', '⑤'];
  function noteLabel(n, L) { const s = st(); return [s.names ? Theory.name(n.p, L.key).replace(/-?\d+$/, '') : '', s.fingers && n.f ? CIRC[n.f] : ''].filter(Boolean).join(' '); }
  function drawFall(b) {
    const cv = document.getElementById('tFall'); if (!cv) return; const s = st(), L = s.lesson, W = K.W, H = cv._h, c = cv._c;
    // holo stage: deep space gradient, faint lane glow
    const bg = c.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#04050d'); bg.addColorStop(1, '#0b0c24'); c.fillStyle = bg; c.fillRect(0, 0, W, H);
    // lane guides at C and F
    for (let p = K.lo; p <= K.hi; p++) if (Theory.pc(p) === 0 || Theory.pc(p) === 5) { c.fillStyle = Theory.pc(p) ? 'rgba(255,255,255,.025)' : 'rgba(255,255,255,.06)'; c.fillRect(K.x[p].x, 0, 1, H); }
    const look = Math.max(3, L.meter * 1.5) * Math.max(0.7, 1 / s.speed * 0.8), pxb = H / look; // beats visible above the line
    // bar lines
    for (let k = Math.ceil(b / L.meter) * L.meter; k < b + look; k += L.meter) { const y = H - (k - b) * pxb; c.fillStyle = 'rgba(255,255,255,.07)'; c.fillRect(0, y, W, 1); c.fillStyle = 'rgba(233,237,242,.35)'; c.font = '10px ' + UI.css('--f-mono'); c.fillText(k / L.meter + 1, 4, y - 3); }
    const a0 = lessonStart(), a1 = lessonEnd(), nx = nextStarts(b);
    if (s.loopBars || s.mode === 'guided') { const y1 = H - (a1 - b) * pxb; if (y1 > 0) { c.fillStyle = 'rgba(155,140,255,.09)'; c.fillRect(0, 0, W, Math.max(0, y1)); } }
    // Each note is a bar whose length is how long to hold it: its bottom edge reaches the line when you press,
    // its top edge when you let go. Held notes glow, the next notes to play are outlined, long holds say so.
    // glow pass (additive): a soft halo around the notes to play, a light beam under the ones sounding now
    if (FX.lastB != null && b < FX.lastB - 0.25) FX.started.clear(); FX.lastB = b;
    c.globalCompositeOperation = 'lighter';
    L.parts.forEach(p => p.notes.forEach(n => {
      if (n.b + n.l < b - 0.05 || n.b > b + look || !handsOn(s).includes(n.hand) || n.b < a0 || n.b >= a1) return; const g = K.x[n.p]; if (!g) return;
      const y1 = H - (n.b - b) * pxb, y0 = H - (n.b + n.l - b) * pxb, col = run.hits.has(n) ? OK_C : n.hand === 'L' ? LH_C : RH_C, x = g.x + (g.black ? 0 : 2), w = g.black ? g.w : g.w - 4, hgt = Math.max(6, y1 - y0 - 2);
      c.fillStyle = col; c.globalAlpha = 0.13; roundRect(c, x - 5, y0 - 4, w + 10, hgt + 10, 9); c.fill(); c.globalAlpha = 0.07; roundRect(c, x - 11, y0 - 9, w + 22, hgt + 20, 14); c.fill();
      if (b >= n.b && b < n.b + n.l) {
        const gr = c.createLinearGradient(0, H, 0, H - 90); gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)'); c.globalAlpha = 0.35; c.fillStyle = gr; c.fillRect(x - 3, H - 90, w + 6, 90);
        if (!FX.started.has(n)) { FX.started.add(n); spark(x + w / 2, H - 3, ELEC, 8); spark(x + w / 2, H - 3, col, 4); zap(x + w / 2, H - 2, 0.16, 3); }
      }
    }));
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
    L.parts.forEach(p => p.notes.forEach(n => {
      if (n.b + n.l < b - 0.05 || n.b > b + look) return; const g = K.x[n.p]; if (!g) return;
      const y1 = H - (n.b - b) * pxb, y0 = H - (n.b + n.l - b) * pxb, mine = handsOn(s).includes(n.hand), col = n.hand === 'L' ? LH_C : RH_C;
      const hit = run.hits.has(n), out = n.b < a0 || n.b >= a1, now = b >= n.b && b < n.b + n.l, next = Math.abs(n.b - nx) < 0.02;
      c.globalAlpha = out ? 0.18 : mine ? 1 : 0.35; c.fillStyle = hit ? OK_C : col;
      const x = g.x + (g.black ? 0 : 2), w = g.black ? g.w : g.w - 4, hgt = Math.max(6, y1 - y0 - 2), r = Math.min(6, w / 3);
      roundRect(c, x, y0 + 1, w, hgt, r); c.fill();
      if (mine && !out) {
        c.globalAlpha = 1;
        // the attack end is solid; the rest of the bar (the hold) is a little lighter so length reads at a glance
        if (hgt > 22) { c.fillStyle = 'rgba(255,255,255,.18)'; roundRect(c, x + 2, y0 + 3, w - 4, hgt - 16, Math.max(1, r - 2)); c.fill(); }
        if (now || next) { c.strokeStyle = now ? '#ffffff' : 'rgba(255,255,255,.8)'; c.lineWidth = now ? 2.5 : 1.5; roundRect(c, x + 0.75, y0 + 1.75, w - 1.5, hgt - 1.5, r); c.stroke(); }
        c.fillStyle = '#0b0e14'; c.font = `700 ${Math.min(13, Math.max(9, w * 0.42))}px ${UI.css('--f-ui')}`; c.textAlign = 'center'; const lab = noteLabel(n, L); if (lab && hgt > 12) c.fillText(lab, x + w / 2, y1 - 5);
        if (s.showKeys !== false && hgt > (lab ? 30 : 14)) { const kl = Input.keys.label(n.p); if (kl) { const ky = y1 - 5 - (lab ? 15 : 0); c.fillStyle = 'rgba(7,10,24,.78)'; roundRect(c, x + w / 2 - 8, ky - 11, 16, 14, 4); c.fill(); c.fillStyle = '#cfeeff'; c.font = `800 10px ${UI.css('--f-ui')}`; c.fillText(kl, x + w / 2, ky); c.fillStyle = '#0b0e14'; c.font = `700 ${Math.min(13, Math.max(9, w * 0.42))}px ${UI.css('--f-ui')}`; } }
        if (n.l >= 1 && hgt > 64 && w >= 22) { c.save(); c.translate(x + w / 2 + 3.5, Math.max(14, y0 + 8)); c.rotate(Math.PI / 2); c.font = `600 10px ${UI.css('--f-ui')}`; c.textAlign = 'left'; c.fillStyle = 'rgba(11,14,20,.75)'; c.fillText('hold ' + fmtBeats(n.l), 0, 0); c.restore(); }
        c.textAlign = 'left';
      }
      c.globalAlpha = 1;
    }));
    // hit line
    // hit line: layered light, then the sparks
    c.globalCompositeOperation = 'lighter';
    const hl = c.createLinearGradient(0, H, 0, H - 26); hl.addColorStop(0, 'rgba(155,140,255,.45)'); hl.addColorStop(1, 'rgba(79,214,232,0)'); c.fillStyle = hl; c.fillRect(0, H - 26, W, 26);
    c.fillStyle = 'rgba(79,170,255,.35)'; c.fillRect(0, H - 3, W, 3);
    electric(c, b, W, H);
    drawSparks(c);
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
    if (!run.demo) drawCombo(c, W, H);
    if (run.playing && !run.demo && performance.now() - (FX.fitChk || 0) > 1500) { FX.fitChk = performance.now(); fitOctave(false); }
    if (run.waiting) { c.fillStyle = 'rgba(188,178,255,.95)'; c.font = '600 13px ' + UI.css('--f-ui'); c.textAlign = 'center'; c.fillText('Play the highlighted ' + (run.waiting.need.size > 1 ? 'keys' : 'key') + ' to continue', W / 2, 20); c.textAlign = 'left'; }
    if (b < 0 && run.playing) { c.fillStyle = 'rgba(233,237,242,.85)'; c.font = '700 54px ' + UI.css('--f-display'); c.textAlign = 'center'; c.fillText(String(Math.ceil(-b)), W / 2, H / 2); c.textAlign = 'left'; }
  }
  // keep the next notes of the practised hands on screen when the keyboard is wider than the view
  function follow(b) {
    const host = document.getElementById('tStage'); if (!host || !K || K.W <= K.view + 2 || !run.playing) return; const s = st(), L = s.lesson;
    const up = L.parts.flatMap(p => p.notes).filter(n => handsOn(s).includes(n.hand) && n.b + n.l >= b && n.b < b + L.meter); if (!up.length) return;
    const xs = up.map(n => K.x[n.p] ? K.x[n.p].x : 0), lo = Math.min(...xs), hi = Math.max(...xs) + K.ww, vl = host.scrollLeft, vr = vl + K.view;
    if (lo < vl + 10 || hi > vr - 10) host.scrollLeft = Math.max(0, (lo + hi) / 2 - K.view / 2);
  }
  // sparks: a small, capped particle burst where a note meets the line (drawn additively, no blur filters)
  const FX = { sparks: [], zaps: [], started: new Set(), lastB: null, t: 0, zt: 0 };
  function spark(x, y, col, n) { if (FX.sparks.length > 160) return; for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.6, v = 60 + Math.random() * 160; FX.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.45 + Math.random() * 0.35, age: 0, col, r: 1 + Math.random() * 1.8 }); } }
  function drawSparks(c) {
    const now = performance.now() / 1000, dt = FX.t ? Math.min(0.05, now - FX.t) : 0.016; FX.t = now;
    FX.sparks = FX.sparks.filter(p => (p.age += dt) < p.life);
    for (const p of FX.sparks) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 220 * dt; const k = 1 - p.age / p.life; c.globalAlpha = k * 0.9; c.fillStyle = p.col; c.beginPath(); c.arc(p.x, p.y, p.r * (1 + k), 0, Math.PI * 2); c.fill(); c.globalAlpha = k * 0.25; c.beginPath(); c.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2); c.fill(); }
    c.globalAlpha = 1;
  }
  // blue electricity: jagged bolts rebuilt every frame (that is the flicker); three strokes each, drawn additively, no blur filters
  const ELEC = '#6fcfff';
  function boltPts(x0, y0, x1, y1, amp, segs) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, pts = [[x0, y0]];
    for (let i = 1; i < segs; i++) { const t = i / segs, j = (Math.random() - 0.5) * 2 * amp * Math.sin(Math.PI * t); pts.push([x0 + dx * t + nx * j, y0 + dy * t + ny * j]); }
    pts.push([x1, y1]); return pts;
  }
  // bolts are collected into four paths (bright/dim × thick/thin) and stroked once per frame: a few strokes however many bolts
  const BP = [null, null, null, null];
  function strokeBolt(c, pts, w, a = 1) {
    const i = (a >= 0.7 ? 0 : 2) + (w >= 0.85 ? 0 : 1), P = BP[i] || (BP[i] = new Path2D());
    P.moveTo(pts[0][0], pts[0][1]); for (let k = 1; k < pts.length; k++) P.lineTo(pts[k][0], pts[k][1]);
  }
  function flushBolts(c) {
    c.lineJoin = 'round'; c.lineCap = 'round'; const lite = FX.lite;
    BP.forEach((P, i) => { if (!P) return; const a = i < 2 ? 1 : 0.5, w = i % 2 ? 0.7 : 1.1;
      c.strokeStyle = ELEC; if (!lite) { c.globalAlpha = 0.12 * a; c.lineWidth = w * 9; c.stroke(P); }
      c.globalAlpha = 0.3 * a; c.lineWidth = w * 4; c.stroke(P); c.globalAlpha = 0.7 * a; c.lineWidth = w * 1.8; c.stroke(P);
      c.strokeStyle = '#eefaff'; c.globalAlpha = 0.95 * a; c.lineWidth = w * 0.75; c.stroke(P); BP[i] = null; });
    c.globalAlpha = 1;
  }
  function bolt(c, x0, y0, x1, y1, amp, w, a, branch) {
    const segs = Math.max(4, Math.min(40, Math.round(Math.hypot(x1 - x0, y1 - y0) / 9))), pts = boltPts(x0, y0, x1, y1, amp, segs); strokeBolt(c, pts, w, a);
    if (branch && !FX.lite && Math.random() < branch) { const k = pts[1 + Math.floor(Math.random() * (pts.length - 2))], ang = Math.atan2(y1 - y0, x1 - x0) + (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.6), L = Math.hypot(x1 - x0, y1 - y0) * (0.25 + Math.random() * 0.3);
      strokeBolt(c, boltPts(k[0], k[1], k[0] + Math.cos(ang) * L, k[1] + Math.sin(ang) * L, amp * 0.6, 5), w * 0.6, a * 0.8); }
  }
  // a short burst of lightning out of a key (when a note starts, brighter when you hit it)
  function zap(x, y, life, n) { if (FX.zaps.length < 24) FX.zaps.push({ x, y, life, n, age: 0 }); }
  function electric(c, b, W, H) {
    const s = st(), L = s.lesson, a0 = lessonStart(), a1 = lessonEnd(), look = Math.max(3, L.meter * 1.5) * Math.max(0.7, 1 / s.speed * 0.8), pxb = H / look, live = [];
    L.parts.forEach(p => p.notes.forEach(n => {
      if (!(b >= n.b && b < n.b + n.l) || !handsOn(s).includes(n.hand) || n.b < a0 || n.b >= a1) return; const g = K.x[n.p]; if (!g) return;
      const x = g.x + (g.black ? 0 : 2), w = g.black ? g.w : g.w - 4, top = Math.max(H - (n.b + n.l - b) * pxb + 2, H - 140);
      // current running up both sides of the note while it sounds
      const pw = run.demo ? 0 : Math.min(1, run.combo / 40);
      bolt(c, x, H - 2, x, top, 2.2 + pw * 3, 1.1, 0.75, pw * 0.5); bolt(c, x + w, H - 2, x + w, top, 2.2 + pw * 3, 1.1, 0.75, pw * 0.5);
      if (pw > 0.5 && Math.random() < pw) { const sx = x + w / 2; bolt(c, sx, H - 2, sx + (Math.random() - 0.5) * 120, H - 60 - Math.random() * 120, 12, 1, 0.9, 0.7); }
      if (Math.random() < 0.35) { const sx = x + Math.random() * w; bolt(c, sx, H - 2, sx + (Math.random() - 0.5) * 50, H - 30 - Math.random() * 50, 6, 0.9, 0.8, 0.5); }
      live.push(x + w / 2);
    }));
    // chords: arcs jump between the keys sounding together
    live.sort((p, q) => p - q); for (let i = 1; i < live.length; i++) if (live[i] - live[i - 1] < 320 && Math.random() < 0.7) bolt(c, live[i - 1], H - 5, live[i], H - 5, Math.min(18, (live[i] - live[i - 1]) * 0.18), 1, 0.9, 0.3);
    // the hit line itself is a live current, brighter while notes sound
    const hum = live.length ? 1 : 0.6; bolt(c, 0, H - 1.5, W, H - 1.5, 2.5 + live.length * 0.8, 1.1, hum); if (live.length) bolt(c, 0, H - 2, W, H - 2, 4 + live.length, 0.7, 0.55);
    // zaps
    const now = performance.now() / 1000, dt = FX.zt ? Math.min(0.05, now - FX.zt) : 0.016; FX.zt = now;
    FX.zaps = FX.zaps.filter(z => (z.age += dt) < z.life);
    for (const z of FX.zaps) { const k = 1 - z.age / z.life; for (let i = 0; i < z.n; i++) { const ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.9, len = 35 + Math.random() * 70; bolt(c, z.x, z.y, z.x + Math.cos(ang) * len, z.y + Math.sin(ang) * len, 7, 1.1, k, 0.6); } }
    flushBolts(c);
    // slow machine (under ~40 fps for two seconds while playing): drop the wide halo and the branches
    FX.n = (FX.n || 0) + 1; FX.acc = (FX.acc || 0) + dt; if (FX.acc > 2) { if (FX.n / FX.acc < 40) FX.lite = true; FX.n = 0; FX.acc = 0; }
  }
  function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
  function drawKeys(b) {
    const cv = document.getElementById('tKeys'); if (!cv) return; const s = st(), L = s.lesson, W = K.W, H = cv._h, c = cv._c;
    c.fillStyle = '#03040b'; c.fillRect(0, 0, W, H);
    const lit = new Map(); // pitch -> colour (notes sounding now or about to)
    L.parts.forEach(p => p.notes.forEach(n => { if (!handsOn(s).includes(n.hand) && !run.demo) { if (b >= n.b && b < n.b + n.l) lit.set(n.p, { c: n.hand === 'L' ? LH_C : RH_C, a: 0.35, f: null }); return; } const dt = n.b - b; if (b >= n.b && b < n.b + n.l) lit.set(n.p, { c: n.hand === 'L' ? LH_C : RH_C, a: 1, f: n.f }); else if (dt > 0 && dt < 0.6 / Math.max(0.5, s.speed) && !lit.has(n.p)) lit.set(n.p, { c: n.hand === 'L' ? LH_C : RH_C, a: 0.5 * (1 - dt), f: n.f }); }));
    if (run.waiting) run.waiting.need.forEach(p => lit.set(p, { c: '#bcb2ff', a: 1, f: (L.parts.flatMap(x => x.notes).find(n => n.p === p && Math.abs(n.b - run.waiting.b) < 0.05) || {}).f }));
    const keyCol = (p, black) => { const pr = run.pressed.get(p); if (pr) return pr.ok === false ? BAD_C : pr.ok ? OK_C : '#9fb7d6'; return null; };
    for (const black of [false, true]) for (let p = K.lo; p <= K.hi; p++) {
      const g = K.x[p]; if (!g || g.black !== black) continue; const h = black ? H * 0.62 : H, pc = keyCol(p), l = lit.get(p);
      c.fillStyle = black ? '#1a1f26' : '#eef1f4'; roundRect(c, g.x + 0.75, -4, g.w - 1.5, h + 4, 4); c.fill();
      if (l) { c.globalAlpha = l.a; c.fillStyle = l.c; roundRect(c, g.x + 0.75, -4, g.w - 1.5, h + 4, 4); c.fill();
        // lit keys glow from within: a bright top edge joining the hit line, light fading down the key
        c.globalCompositeOperation = 'lighter'; const kg = c.createLinearGradient(0, 0, 0, h * 0.7); kg.addColorStop(0, l.c); kg.addColorStop(1, 'rgba(0,0,0,0)'); c.globalAlpha = 0.55 * l.a; c.fillStyle = kg; roundRect(c, g.x + 0.75, -4, g.w - 1.5, h * 0.7 + 4, 4); c.fill();
        c.globalAlpha = l.a; c.fillStyle = '#ffffff'; c.fillRect(g.x + 2, 0, g.w - 4, 2);
        if (l.a >= 1) { c.strokeStyle = ELEC; c.lineWidth = 3; c.globalAlpha = 0.35 + Math.random() * 0.25; roundRect(c, g.x + 1.5, -4, g.w - 3, h + 2.5, 4); c.stroke(); c.strokeStyle = '#e8f8ff'; c.lineWidth = 1; c.globalAlpha = 0.8; c.stroke(); }
        c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; }
      if (pc) { c.globalAlpha = 0.85; c.fillStyle = pc; roundRect(c, g.x + 2, h - (black ? 16 : 22), g.w - 4, black ? 12 : 18, 3); c.fill(); c.globalAlpha = 1; }
      if (!black && (s.names || Theory.pc(p) === 0)) { c.fillStyle = l ? '#0b0e14' : '#6b7280'; c.font = `${Theory.pc(p) === 0 ? 700 : 500} ${Math.min(11, g.w * 0.42)}px ${UI.css('--f-mono')}`; c.textAlign = 'center'; c.fillText(s.names || Theory.pc(p) === 0 ? Theory.name(p, L.key) : '', g.x + g.w / 2, H - 6); c.textAlign = 'left'; }
      if (s.showKeys !== false) { const kl = Input.keys.label(p); if (kl) { const kw = Math.min(g.w - 4, 18), ky = black ? h * 0.42 : h * 0.6; c.fillStyle = black ? 'rgba(111,207,255,.25)' : 'rgba(111,207,255,.18)'; roundRect(c, g.x + g.w / 2 - kw / 2, ky - 9, kw, 16, 4); c.fill(); c.fillStyle = black ? '#cfeeff' : '#1a4c7a'; c.font = `700 ${Math.min(11, g.w * 0.5)}px ${UI.css('--f-ui')}`; c.textAlign = 'center'; c.fillText(kl, g.x + g.w / 2, ky + 3); c.textAlign = 'left'; } }
      if (l && l.f && s.fingers) { c.fillStyle = black ? '#fff' : '#0b0e14'; c.font = `700 ${Math.min(14, g.w * 0.55)}px ${UI.css('--f-ui')}`; c.textAlign = 'center'; c.fillText(l.f, g.x + g.w / 2, black ? h - 22 : h - 24); c.textAlign = 'left'; }
    }
  }
  // the next notes the practised hands play (the earliest start after the playhead), outlined in both views
  function nextStarts(b) { const s = st(), L = s.lesson; let t = Infinity; L.parts.forEach(p => p.notes.forEach(n => { if (handsOn(s).includes(n.hand) && n.b > b + 0.02 && n.b < t) t = n.b; })); return t; }
  // the pitches the piano roll shows: every note in the lesson plus a little room (kept fixed so rows don't jump)
  function rollRange(L) { const ps = L.parts.flatMap(p => p.notes.map(n => n.p)); let lo = (ps.length ? Math.min(...ps) : 60) - 2, hi = (ps.length ? Math.max(...ps) : 72) + 2; if (hi - lo < 14) { const m = (hi + lo) / 2; lo = Math.round(m - 7); hi = lo + 14; } return [lo, hi]; }
  const fmtBeats = l => { const r = Math.round(l * 4) / 4; return r === 1 ? '1 beat' : (r % 1 ? r.toFixed(2).replace(/0$/, '') : r) + ' beats'; };
  // Piano roll: time runs left to right through the part of the stage you can see, pitches only span the notes
  // around now (rows stay tall enough to read on a phone), bar length = how long to hold
  function drawRoll(b) {
    const cv = document.getElementById('tFall'); if (!cv) return; const s = st(), L = s.lesson, W = K.W, H = cv._h, c = cv._c;
    c.fillStyle = '#070a0f'; c.fillRect(0, 0, W, H);
    const host = document.getElementById('tStage'), vl = host ? Math.min(host.scrollLeft, Math.max(0, W - K.view)) : 0, VW = Math.min(K.view || W, W), LW = 34;
    const span = Math.max(L.meter * 2, 6) / Math.max(0.6, Math.min(1, s.speed + 0.2)), past = span * 0.25, pxb = (VW - LW) / span, x0 = vl + LW + past * pxb, bx = t => x0 + (t - b) * pxb;
    const near = L.parts.flatMap(p => p.notes).filter(n => n.b + n.l > b - past && n.b < b + span), [lo, hi] = rollRange(L);
    const rh = H / (hi - lo + 1), yOf = p => (hi - p) * rh;
    for (let p = lo; p <= hi; p++) { c.fillStyle = Theory.isBlack(p) ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.012)'; c.fillRect(vl, yOf(p), VW, rh); if (Theory.pc(p) === 0) { c.fillStyle = 'rgba(255,255,255,.09)'; c.fillRect(vl, yOf(p) + rh - 1, VW, 1); } }
    for (let k = Math.floor(b - past); k < b + span; k++) { const x = bx(k); if (x < vl + LW) continue; c.fillStyle = k % L.meter === 0 ? 'rgba(255,255,255,.14)' : 'rgba(255,255,255,.045)'; c.fillRect(x, 0, 1, H); if (k % L.meter === 0) { c.fillStyle = 'rgba(233,237,242,.4)'; c.font = '10px ' + UI.css('--f-mono'); c.fillText(k / L.meter + 1, x + 3, 11); } }
    const nx = nextStarts(b), a0 = lessonStart(), a1 = lessonEnd();
    near.forEach(n => {
      const mine = handsOn(s).includes(n.hand), x = Math.max(vl + LW, bx(n.b)), xe = bx(n.b + n.l) - 2, w = Math.max(5, xe - x), y = yOf(n.p) + 1, hgt = Math.max(4, rh - 2), now = b >= n.b && b < n.b + n.l, out = n.b < a0 || n.b >= a1;
      c.globalAlpha = out ? 0.18 : mine ? (n.b + n.l < b ? 0.45 : 1) : 0.3; c.fillStyle = run.hits.has(n) ? OK_C : n.hand === 'L' ? LH_C : RH_C;
      roundRect(c, x, y, w, hgt, Math.min(4, hgt / 2)); c.fill();
      if (mine && !out && (now || Math.abs(n.b - nx) < 0.02)) { c.globalAlpha = 1; c.strokeStyle = now ? '#ffffff' : 'rgba(255,255,255,.75)'; c.lineWidth = now ? 2 : 1.5; roundRect(c, x + 0.5, y + 0.5, w - 1, hgt - 1, Math.min(4, hgt / 2)); c.stroke(); }
      if (mine && !out && hgt >= 9) { c.globalAlpha = 1; c.fillStyle = '#0b0e14'; c.font = `700 ${Math.min(12, hgt - 2)}px ${UI.css('--f-ui')}`; const lab = noteLabel(n, L) || Theory.name(n.p, L.key); if (w > c.measureText(lab).width + 6) c.fillText(lab, x + 4, y + hgt / 2 + Math.min(12, hgt - 2) * 0.36); const hold = fmtBeats(n.l); if (n.l >= 1 && w > c.measureText(lab + hold).width + 22) { c.font = `500 ${Math.min(10.5, hgt - 3)}px ${UI.css('--f-ui')}`; c.textAlign = 'right'; c.fillText(hold, x + w - 5, y + hgt / 2 + 3.5); c.textAlign = 'left'; } }
      c.globalAlpha = 1;
    });
    // pitch names down the left edge
    c.fillStyle = '#0b0e14'; c.fillRect(vl, 0, LW, H);
    for (let p = lo; p <= hi; p++) { if (rh < 9 && Theory.pc(p) !== 0) continue; c.fillStyle = Theory.isBlack(p) ? '#20262f' : '#cfd5da'; c.fillRect(vl, yOf(p), LW - 3, rh - 1); c.fillStyle = Theory.isBlack(p) ? '#cfd5da' : '#1b2027'; c.font = `${Theory.pc(p) === 0 ? 700 : 500} ${Math.min(10, rh - 1)}px ${UI.css('--f-mono')}`; c.fillText(Theory.name(p, L.key), vl + 2, yOf(p) + rh - 2); }
    c.fillStyle = 'rgba(155,140,255,.9)'; c.fillRect(x0 - 1, 0, 2, H);
  }
  let sheetState = null;
  function drawSheet() {
    const host = document.getElementById('tSheet'); if (!host) return; const s = st(), L = s.lesson;
    const cv = host.querySelector('canvas'), parts = [{ clef: 'grand', notes: L.parts.flatMap(p => p.notes.map(n => ({ ...n, hand: n.hand || p.hand }))), name: 'Piano' }];
    const lay = Notation.draw(cv, parts, { meter: L.meter, key: L.key, len: L.lengthBeats, chords: L.chords, fingers: s.fingers, names: s.names, handColors: true, paper: true });
    sheetState = { lay, cv, parts };
    const ov = host.querySelector('.ph') || (() => { const i = document.createElement('i'); i.className = 'ph'; i.style.background = '#c9761c'; host.style.position = 'relative'; host.appendChild(i); return i; })();
    sheetState.ov = ov;
  }
  function drawSheetHi(b) {
    if (!sheetState) return; const m = sheetState.lay.map; let ev = null; for (const e of m) { if (e.b <= b + 1e-6) ev = e; else break; } if (!ev) ev = m[0]; if (!ev) return;
    const nx = m.find(e => e.b > ev.b && e.sys === ev.sys), x = nx && b > ev.b ? ev.x + (nx.x - ev.x) * Math.min(1, (b - ev.b) / (nx.b - ev.b)) : ev.x;
    const o = sheetState.ov; o.style.top = ev.y0 + 'px'; o.style.bottom = 'auto'; o.style.height = (ev.y1 - ev.y0) + 'px'; o.style.transform = `translate3d(${x}px,0,0)`;
    const host = document.getElementById('tSheet'); if (host && run.playing) { const want = ev.y0 - 30; if (Math.abs(host.scrollTop - want) > 80) host.scrollTop = want; }
  }
  function drawChords() {
    const host = document.getElementById('tChords'); if (!host) return; const L = st().lesson;
    host.innerHTML = `<div class="chips" style="gap:10px">${L.chords.map((c, i) => { const v = Theory.voicing(c, 60).filter(p => p < 76); return `<div class="stack tight" data-ch="${i}" style="padding:8px;border-radius:10px;background:var(--panel2);border:1px solid transparent;min-width:130px"><b>${esc(Theory.chordName(c, L.key))}</b><span class="tiny muted">bar ${Math.floor(c.b / L.meter) + 1}${c.b % L.meter ? '.' + (c.b % L.meter + 1) : ''} · ${v.map(p => Theory.name(p, L.key).replace(/\d/, '')).join(' ')}</span><canvas data-chk="${i}"></canvas></div>`; }).join('')}</div>`;
    host.querySelectorAll('[data-chk]').forEach(cv => { const c = L.chords[+cv.dataset.chk]; Notation.keys(cv, Theory.voicing(c, 60).filter(p => p < 76), { lo: 48, hi: 76, width: 130, height: 44, color: RH_C }); });
  }
  function drawChordsHi(b) { const L = st().lesson, i = L.chords.findIndex(c => b >= c.b && b < c.b + c.l); document.querySelectorAll('[data-ch]').forEach(el => { const on = +el.dataset.ch === i; el.style.borderColor = on ? 'var(--accent)' : 'transparent'; if (on && run.playing) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }); }

  // ---------- page ----------
  function render(m) { root = m; render2(); }
  let root = null;
  // ---------- learn this song in a week ----------
  // a day-by-day plan: short sections slowly first, then longer stretches faster, the whole song at full speed on the
  // last day. A day is ticked off when a run of it scores 80% or more.
  const planKey = r => 'plan:' + (r.hash || r.id);
  function makePlan(r) {
    const q = Song.seq(r), M = q.meter || 4, bars = Math.max(1, Math.ceil(q.lengthBeats / M)), mk = (q.markers || []).filter(x => x.b > 0 && x.b < q.lengthBeats).map(x => Math.round(x.b / M));
    let cuts = mk.length >= 3 ? [0, ...mk, bars] : Array.from({ length: Math.ceil(bars / 8) + 1 }, (_, i) => Math.min(bars, i * 8)); cuts = [...new Set(cuts)].sort((a, b) => a - b);
    const secs = cuts.slice(0, -1).map((a, i) => [a, cuts[i + 1]]).filter(([a, b]) => b > a), per = Math.max(1, Math.ceil(secs.length / 4)), days = [];
    for (let d = 0; d < 4 && d * per < secs.length; d++) { const g = secs.slice(d * per, (d + 1) * per); days.push({ label: `Bars ${g[0][0] + 1}–${g[g.length - 1][1]}`, range: [g[0][0] * M, g[g.length - 1][1] * M], speed: 0.6 + d * 0.03, mode: 'practice' }); }
    const half = Math.ceil(bars / 2);
    days.push({ label: `First half (bars 1–${half})`, range: [0, half * M], speed: 0.75, mode: 'practice' }, { label: 'The whole song', range: [0, bars * M], speed: 0.85, mode: 'practice' }, { label: 'The whole song at full speed', range: [0, bars * M], speed: 1, mode: 'performance' });
    return { start: Date.now(), days: days.map(x => ({ ...x, done: false, best: 0 })) };
  }
  const getPlan = r => lsGet(planKey(r), null), setPlan = (r, p) => lsSet(planKey(r), p);
  function planHtml(r) {
    const p = getPlan(r); if (!p) return `<div class="card row between"><div class="stack tight"><b>Learn this song in a week</b><span class="small muted">A short plan for each day: a little at a time and slowly first, the whole song at full speed by day 7.</span></div><button id="tPlanMake">Make my plan</button></div>`;
    const today = Math.min(p.days.length - 1, Math.floor((Date.now() - p.start) / 864e5)), next = p.days.findIndex(d => !d.done);
    return `<div class="card stack"><div class="row between"><b>Your week with this song</b><span class="row"><span class="small muted">${p.days.filter(d => d.done).length} of ${p.days.length} days done</span><button class="ghost" id="tPlanReset">Start over</button></span></div>
      <div class="tplan">${p.days.map((d, i) => `<button class="tday ${d.done ? 'done' : ''} ${i === (next < 0 ? -1 : next) ? 'next' : ''}" data-tday="${i}" title="${esc(d.label)} at ${Math.round(d.speed * 100)}% speed"><b>Day ${i + 1}${i === today ? ' · today' : ''}</b><span>${esc(d.label)}</span><span class="mono">${Math.round(d.speed * 100)}%${d.mode === 'performance' ? ' · play it through' : ''}</span>${d.done ? '<i>✓</i>' : d.best ? `<i class="small">${d.best}%</i>` : ''}</button>`).join('')}</div>
      <p class="small muted hint">Tap a day to set up its bars and speed. A day ticks off when you score 80% or more on it.</p></div>`;
  }
  function planScore(L, s, acc) {
    const r = curSong(); if (!r || acc == null) return; const p = getPlan(r); if (!p || !s.range) return;
    const d = p.days.find(x => x.range[0] === s.range[0] && x.range[1] === s.range[1] && Math.abs(x.speed - s.speed) < 0.011); if (!d) return;
    d.best = Math.max(d.best || 0, Math.round(acc)); if (acc >= 80 && !d.done) { d.done = true; toast(`Day ${p.days.indexOf(d) + 1} done: ${esc(d.label)}. ${p.days.every(x => x.done) ? 'You have learned the whole song!' : 'See you tomorrow.'}`, 6000); } setPlan(r, p);
  }
  function render2() {
    const m = root; if (!m || S.section !== 'teacher') return;
    const s = st(), L = build(s);
    if (!L) { m.innerHTML = `<div class="card stack"><h2>No song yet</h2><p class="muted">Add a song on the Song page, then come back for a piano lesson.</p><button class="primary" id="toStudio">Go to Studio</button></div>`; m.querySelector('#toStudio').onclick = () => go('studio'); return; }
    if (!run) resetRun();
    const totalBars = Math.ceil(L.lengthBeats / L.meter), r = curSong(), q = r && Song.seq(r), srcBars = q ? Math.ceil(q.lengthBeats / q.meter) : totalBars;
    const ph = phrases(L), cur = ph[s.phrase] || ph[0];
    const guideTxt = s.mode === 'guided' && cur ? guidedText(L, cur) : '';
    const last = run.last;
    m.innerHTML = `<div class="stack">
      ${s.src && s.src.kind === 'remix' ? '' : (curSong() ? planHtml(curSong()) : '')}
      <div class="card stack">
        <div class="row between"><div class="stack tight" style="min-width:0"><h3>Piano lesson${typeof Game !== 'undefined' ? starsBadge(L) : ''}</h3><h2 style="overflow-wrap:anywhere">${esc(L.name)} <span class="pill">${L.level[0].toUpperCase() + L.level.slice(1)}</span> <span class="pill">${Theory.keyName(L.key)}${L.transposed ? ` · moved ${L.transposed > 0 ? 'up' : 'down'} ${Math.abs(L.transposed)} to an easy key` : ''}</span></h2></div>
          <div class="row">${s.src && s.src.kind === 'remix' ? '<button id="tBackSong">Use the song instead</button>' : `<span class="small muted">Bars</span><input type="number" id="tA" min="1" max="${srcBars}" value="${Math.floor((s.range || [0])[0] / (q ? q.meter : 4)) + 1}"><span>to</span><input type="number" id="tB" min="1" max="${srcBars}" value="${Math.ceil((s.range || [0, 32])[1] / (q ? q.meter : 4))}"><button id="tWhole" ${q && s.range && s.range[0] === 0 && s.range[1] >= q.lengthBeats ? 'disabled' : ''}>Whole song</button>`}</div></div>
        ${(() => { const n = L.parts.reduce((a, p) => a + p.notes.length, 0); return L.level === 'full' ? `<p class="small muted">Every note: all ${n} piano keys for the ${L._heard} notes heard in these bars (notes struck together on the same key count once). If one is still missing, add it in the Instrument Explorer's piano roll.</p>` : `<div class="row"><p class="small"><b>${L.level[0].toUpperCase() + L.level.slice(1)}</b> is a simplified arrangement: ${n} of the ${L._heard} notes heard.</p><button id="tEvery">Play every note</button></div>`; })()}
        <div class="modes">${MODES.map(([k, l, d]) => `<button data-mode="${k}" class="${s.mode === k ? 'on' : ''}"><b>${l}</b><span>${d}</span></button>`).join('')}</div>
        <div class="toolbar">
          <span class="seg">${[['R', 'Right hand'], ['L', 'Left hand'], ['both', 'Both hands']].map(([k, l]) => `<button data-hands="${k}" class="${s.hands === k ? 'on' : ''}" style="${k === 'R' ? 'color:' + RH_C : k === 'L' ? 'color:' + LH_C : ''}">${l}</button>`).join('')}</span>
          <span class="seg">${[['fall', 'Falling notes'], ['roll', 'Piano roll'], ['sheet', 'Sheet music'], ['chords', 'Chords']].map(([k, l]) => `<button data-view="${k}" class="${s.view === k ? 'on' : ''}">${l}</button>`).join('')}</span>
          <span class="seg">${[['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced'], ['full', 'Every note']].map(([k, l]) => `<button data-level="${k}" class="${s.level === k ? 'on' : ''}">${l}</button>`).join('')}</span>
        </div>
        <div class="toolbar">
          <div class="slider" style="min-width:230px"><label for="tSpeed">Speed</label><input type="range" id="tSpeed" min="0.25" max="1.25" step="0.05" value="${s.speed}"><output id="tSpeedO">${Math.round(s.speed * 100)}% · ${Math.round(L.bpm * s.speed)} BPM</output></div>
          <div class="slider" style="min-width:230px" title="If notes reach the line before or after you hear them (common with Bluetooth headphones), slide until they match"><label for="tSync">Sync</label><input type="range" id="tSync" min="-150" max="350" step="10" value="${s.sync || 0}"><output id="tSyncO">${s.sync > 0 ? '+' : ''}${s.sync || 0} ms</output></div>
        </div>
      </div>
      ${s.mode === 'guided' ? `<div class="card stack"><div class="row between"><h2>Phrase ${s.phrase + 1} of ${ph.length} <span class="small muted">bars ${cur[0] / L.meter + 1}–${Math.ceil(cur[1] / L.meter)}</span></h2><div class="row"><button id="gPrev" ${s.phrase ? '' : 'disabled'}>Previous</button><button id="gListen">1 · Listen</button><button class="primary" id="gTurn">2 · Your turn</button><button id="gNext" ${s.phrase < ph.length - 1 ? '' : 'disabled'}>Next phrase</button></div></div><p>${guideTxt}</p>${caps.sample ? '<div class="row"><button id="gAsk">Ask the teacher for a tip</button><span class="small muted" id="gTip"></span></div>' : ''}</div>` : ''}
      ${s.mode === 'practice' ? practiceHtml(L) : ''}
      ${s.view === 'sheet' ? `<div id="tSheet" class="sheet-host" style="max-height:440px;overflow:auto"><canvas></canvas></div>` : s.view === 'chords' ? `<div id="tChords" class="card" style="max-height:260px;overflow:auto"></div>` : ''}
      <div class="teacher-stage" id="tStage"><div class="stage-in">
        ${s.view === 'fall' || s.view === 'roll' ? `<canvas id="tFall"></canvas>` : ''}
        <canvas id="tKeys" aria-label="Piano keyboard: tap keys to play"></canvas>
      </div></div>
      <div class="row between">
        <div class="row"><button class="primary big" id="tGo">${run.playing && !run.demo ? 'Stop' : s.mode === 'performance' ? 'Start performance' : s.mode === 'wait' ? 'Start (waits for you)' : 'Play along'}</button><button class="big" id="tDemo">${run.playing && run.demo ? 'Stop' : 'Listen to it'}</button><button id="tRew">From the start</button></div>
        <div class="row"><button id="tMidi">${Input.midiState === 'connected' ? 'MIDI keyboard connected' : 'Connect MIDI keyboard'}</button><button id="tMic">${Input.mic ? 'Stop listening' : 'Listen with microphone'}</button></div>
      </div>
      <div class="row tkeysrow"><b class="small">Computer keyboard:</b><div class="seg">${Object.entries(Input.keys.LAYOUTS).map(([k, v]) => `<button data-klay="${k}" class="${Input.keys.layout === k ? 'on' : ''}" title="${esc(v.hint)}">${k === 'home' ? 'One row (A S D F)' : 'Two rows (Z and Q)'}</button>`).join('')}${Input.keys.layout === 'custom' ? '<button class="on" data-klay="custom">My keys</button>' : ''}</div>
        <span class="small">Octave</span><button class="icon" id="tOctDn" aria-label="Octave down">−</button><b class="mono" id="tOct">${Input.keys.octave >= 0 ? '+' : ''}${Input.keys.octave}</b><button class="icon" id="tOctUp" aria-label="Octave up">+</button>
        <label class="row small"><input type="checkbox" id="tShowKeys" ${s.showKeys !== false ? 'checked' : ''}> Show letters</label><label class="row small"><input type="checkbox" id="tAutoOct" ${s.autoOct !== false ? 'checked' : ''}> Move octave to fit the song</label><button class="linkbtn small" onclick="go('piano')">Change keys / free play</button></div>
      <p class="small muted">Play with the on-screen keys, your computer keyboard (the letters on the keys; Shift holds notes like a sustain pedal; [ and ] change octave), a USB/Bluetooth MIDI keyboard, or a real piano through the microphone where your browser allows it.</p>
      <div class="card stack"><h3>Sound and display</h3>
        <div class="toolbar">
          <label class="row small"><input type="checkbox" id="tMetro" ${s.metro ? 'checked' : ''}> Metronome click</label>
          <div class="slider" style="min-width:150px"><label for="tMetroV">Click volume</label><input type="range" id="tMetroV" min="0" max="1" step="0.05" value="${s.metroVol ?? 0.4}"></div>
          ${fromSong() ? `<div class="slider" style="min-width:150px"><label for="tSongV">Song volume</label><input type="range" id="tSongV" min="0" max="1" step="0.05" value="${s.songVol ?? 0.9}"></div>` : ''}
          <label class="small muted" for="tKeysSel">Keyboard</label><select id="tKeysSel"><option value="full" ${s.keys !== 'fit' ? 'selected' : ''}>All 88 keys</option><option value="fit" ${s.keys === 'fit' ? 'selected' : ''}>Only keys this song uses</option></select>
          <label class="row small"><input type="checkbox" id="tNames" ${s.names ? 'checked' : ''}> Note names</label>
          <label class="row small"><input type="checkbox" id="tFing" ${s.fingers ? 'checked' : ''}> Finger numbers</label>
          <label class="row small"><input type="checkbox" id="tEasy" ${s.easy ? 'checked' : ''}> Easy key</label>
          <label class="row small" title="Plays your hand quietly as a guide"><input type="checkbox" id="tGuide" ${s.demoOwn ? 'checked' : ''}> Guide tone</label>
          ${fromSong() ? `<label class="small muted" for="tSound">Hear</label><select id="tSound"><option value="song" ${s.sound === 'song' ? 'selected' : ''}>Original song</option><option value="both" ${s.sound === 'both' ? 'selected' : ''}>Song + piano</option>${fromSong().instBuf ? `<option value="inst" ${s.sound === 'inst' ? 'selected' : ''}>Instrumental (no vocals)</option>` : ''}<option value="piano" ${s.sound === 'piano' ? 'selected' : ''}>Piano only</option></select>` : ''}
          <label class="small muted" for="tBack">Other hand</label><select id="tBack"><option value="hand" ${s.backing === 'hand' ? 'selected' : ''}>played for you</option><option value="none" ${s.backing === 'none' ? 'selected' : ''}>silent</option></select>
        </div>
      </div>
      ${last ? `<div class="card feedback"><span><b>${last.accuracy}%</b><br>note accuracy</span><span><b>${last.hit}/${last.total}</b><br>notes hit</span><span><b>${last.wrong}</b><br>wrong notes</span><span><b>${last.timing == null ? '—' : last.timing + ' ms'}</b><br>average timing error</span><span class="muted" style="flex:1;min-width:200px">${feedbackText(last)}</span></div>` : ''}
      <div class="grid">
        <div class="card stack" id="tProg"><h2>Your progress</h2><p class="muted small">Loading…</p></div>
        <div class="card stack"><h2>Take it with you</h2><div class="row"><button id="tSave">Save lesson</button><button id="tPdf">Sheet music PDF</button><button id="tXml">MusicXML</button><button id="tMid">MIDI</button><button id="tProgX">Practice progress</button></div><p class="small muted">The PDF includes finger numbers and chord names. MusicXML opens in MuseScore, Sibelius, Finale and Flowkey-style apps.</p></div>
      </div>
    </div>`;
    wire(m, L);
  }
  function guidedText(L, [a, b]) {
    const s = st(); const hs = handsOn(s), out = [];
    hs.forEach(h => { const ns = L.parts.flatMap(p => p.notes).filter(n => n.hand === h && n.b >= a && n.b < b); if (ns.length) out.push(Theory.handPosition(ns, h, L.key)); });
    const ch = L.chords.filter(c => c.b + c.l > a && c.b < b).map(c => Theory.chordName(c, L.key));
    return esc(out.join(' ')) + (ch.length ? ` <span class="muted">Chords: ${esc([...new Set(ch)].join(', '))}.</span>` : '') + ' <span class="muted">Listen first, then play it back. The lesson waits for each note.</span>';
  }
  function feedbackText(r) { if (r.accuracy >= 95) return 'Excellent. Try a faster speed or the next level.'; if (r.accuracy >= 80) return 'Good. Practice the highlighted bars to clean them up.'; if (r.accuracy >= 50) return 'Getting there. Slow down, or practise one hand at a time.'; return 'Use Wait for note mode: it pauses until you find each key.'; }
  function practiceHtml(L) {
    const s = st(), bars = Math.ceil(L.lengthBeats / L.meter), lb = s.loopBars || [0, Math.min(bars, 2)];
    return `<div class="card stack"><div class="row between"><h2>Practice loop</h2><div class="row"><span class="small muted">Bars</span><input type="number" id="pA" min="1" max="${bars}" value="${lb[0] + 1}"><span>to</span><input type="number" id="pB" min="1" max="${bars}" value="${lb[1]}"><button id="pSet" class="primary">Loop these bars</button>${s.loopBars ? '<button id="pOff">Stop looping</button>' : ''}<label class="row small"><input type="checkbox" id="pAuto" ${s.autoSpeed ? 'checked' : ''}> Speed up after clean passes</label></div></div>
      <div id="pHard" class="small muted">Difficult passages appear here after you play.</div></div>`;
  }
  function wire(m, L) {
    { const r = curSong(), s0 = st(); const pm = m.querySelector('#tPlanMake'); if (pm) pm.onclick = () => { setPlan(r, makePlan(r)); render2(); };
      const pr = m.querySelector('#tPlanReset'); if (pr) pr.onclick = () => { lsSet(planKey(r), null); render2(); };
      m.querySelectorAll('[data-tday]').forEach(b => b.onclick = () => { const d = getPlan(r).days[+b.dataset.tday]; s0.range = d.range.slice(); s0.speed = d.speed; s0.mode = d.mode; s0.lesson = null; render2(); toast(`${esc(d.label)} at ${Math.round(d.speed * 100)}% speed. Press play when you are ready.`, 4000); }); }
    const s = st(), rebuild = () => { pause(); s.lesson = null; render2(); };
    m.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { pause(); const k = b.dataset.mode; s.mode = k; if (k === 'beginner') { s.level = 'beginner'; s.speed = Math.min(s.speed, 0.7); s.names = true; s.fingers = true; } if (k === 'advanced') { s.level = 'advanced'; s.speed = 1; s.hands = 'both'; } if (k === 'performance') s.backing = 'hand'; if (k !== 'practice') s.loopBars = null; if (k === 'practice' && !s.loopBars) { const hard = hardest(L); s.loopBars = hard.length ? [hard[0], hard[0] + 1] : [0, Math.min(2, Math.ceil(L.lengthBeats / L.meter))]; } run.turn = false; s.lesson = s.level === L.level ? s.lesson : null; render2(); });
    m.querySelectorAll('[data-hands]').forEach(b => b.onclick = () => { pause(); s.hands = b.dataset.hands; render2(); });
    m.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { s.view = b.dataset.view; render2(); });
    m.querySelectorAll('[data-level]').forEach(b => b.onclick = () => { s.level = b.dataset.level; rebuild(); });
    m.querySelector('#tSpeed').oninput = e => { const was = run.playing ? beatNow() : null; s.speed = +e.target.value; document.getElementById('tSpeedO').textContent = `${Math.round(s.speed * 100)}% · ${Math.round(L.bpm * s.speed)} BPM`; if (was != null) { run.beat0 = was; run.ctxT0 = AC().currentTime; run.scheduledTo = was; } };
    m.querySelector('#tSync').oninput = e => { s.sync = +e.target.value; document.getElementById('tSyncO').textContent = `${s.sync > 0 ? '+' : ''}${s.sync} ms`; if (!run.playing) draw(); };
    m.querySelector('#tSpeed').onchange =() => { if (run.playing && songSrc) start({ from: beatNow(), countIn: 0, keepScore: true, demo: run.demo }); };
    m.querySelector('#tMetro').onchange = e => s.metro = e.target.checked;
    m.querySelector('#tMetroV').oninput = e => { s.metroVol = +e.target.value; if (s.metroVol > 0 && !s.metro) { s.metro = true; m.querySelector('#tMetro').checked = true; } };
    const sv = m.querySelector('#tSongV'); if (sv) sv.oninput = e => { s.songVol = +e.target.value; if (songGain) songGain.gain.setTargetAtTime(Math.pow(s.songVol, 2), AC().currentTime, 0.03); };
    m.querySelector('#tKeysSel').onchange = e => { s.keys = e.target.value; render2(); };
    m.querySelector('#tNames').onchange = e => { s.names = e.target.checked; render2(); };
    m.querySelectorAll('[data-klay]').forEach(b => b.onclick = () => { Input.keys.setLayout(b.dataset.klay); render2(); });
    m.querySelector('#tOctDn').onclick = () => { Input.keys.setOctave(Input.keys.octave - 1); s.autoOct = false; render2(); };
    m.querySelector('#tOctUp').onclick = () => { Input.keys.setOctave(Input.keys.octave + 1); s.autoOct = false; render2(); };
    m.querySelector('#tShowKeys').onchange = e => { s.showKeys = e.target.checked; draw(); };
    m.querySelector('#tAutoOct').onchange = e => { s.autoOct = e.target.checked; fitOctave(true); render2(); };
    m.querySelector('#tFing').onchange = e => { s.fingers = e.target.checked; render2(); };
    m.querySelector('#tEasy').onchange = e => { s.easy = e.target.checked; rebuild(); };
    m.querySelector('#tGuide').onchange = e => s.demoOwn = e.target.checked;
    m.querySelector('#tBack').onchange = e => s.backing = e.target.value;
    const snd = m.querySelector('#tSound'); if (snd) snd.onchange = e => { s.sound = e.target.value; if (run.playing) start({ from: beatNow(), countIn: 0, keepScore: true, demo: run.demo }); };
    const ta = m.querySelector('#tA'); if (ta) { const q = Song.seq(curSong()), set = () => { const a = Math.max(1, +ta.value), b = Math.max(a, +m.querySelector('#tB').value); s.range = [(a - 1) * q.meter, Math.min(q.lengthBeats, b * q.meter)]; rebuild(); }; ta.onchange = set; m.querySelector('#tB').onchange = set; }
    const wh = m.querySelector('#tWhole'); if (wh) wh.onclick = () => { s.range = [0, Song.seq(curSong()).lengthBeats]; rebuild(); };
    const ev = m.querySelector('#tEvery'); if (ev) ev.onclick = () => { s.level = 'full'; s.easy = false; rebuild(); };
    const bs = m.querySelector('#tBackSong'); if (bs) bs.onclick = () => { s.src = null; s.range = null; rebuild(); };
    m.querySelector('#tGo').onclick = () => { if (run.playing && !run.demo) { pause(); return; } if (s.mode === 'guided') { run.turn = true; } const resume = s.mode !== 'performance' && run.beat0 > lessonStart() && run.beat0 < lessonEnd() - 0.01; start({ from: resume ? run.beat0 : lessonStart() }); };
    m.querySelector('#tDemo').onclick = () => { if (run.playing && run.demo) { pause(); return; } start({ demo: true, countIn: 0, from: lessonStart() }); };
    m.querySelector('#tRew').onclick = () => { pause(); run.beat0 = lessonStart(); run.waiting = null; run.hits = new Map(); run.wrong = []; draw(); };
    m.querySelector('#tMidi').onclick = async () => { const r = await Input.enableMidi(); toast({ connected: 'MIDI keyboard connected. Play away.', 'no-device': 'MIDI is available but no keyboard is connected. Plug it in (or pair it) and try again.', unsupported: Device.safari ? 'Safari does not support MIDI keyboards. On a Mac, open SampleAll in Chrome or Edge (or install it from there) to play along on a USB or Bluetooth MIDI keyboard; the computer keyboard and on-screen keys work everywhere.' : 'This browser has no MIDI support. Chrome or Edge on Android, Windows, Mac or ChromeOS support USB and Bluetooth MIDI keyboards.', blocked: IN_CLAUDE ? 'MIDI is blocked inside the Claude app view. Open SampleAll in Chrome, or install the app version, to use a MIDI keyboard.' : 'MIDI access was refused.' }[r] || r, 7000); render2(); };
    m.querySelector('#tMic').onclick = async () => { if (Input.mic) { Input.stopMic(); render2(); return; } try { await Input.startMic({ poly: s.hands === 'both' }); toast('Listening. Play a note on your piano. Works best in a quiet room with one note at a time.', 6000); render2(); } catch (e) { toast(IN_CLAUDE ? 'The microphone is blocked inside Claude. Use the installed app version to play a real piano into the mic.' : 'Microphone not available: ' + esc(e.message || e), 7000); } };
    // guided
    const gl = m.querySelector('#gListen'); if (gl) { const ph = phrases(L); gl.onclick = () => { run.turn = false; start({ demo: true, countIn: 0, from: ph[s.phrase][0] }); }; m.querySelector('#gTurn').onclick = () => { run.turn = true; start({ from: ph[s.phrase][0], countIn: 0 }); }; m.querySelector('#gPrev').onclick = () => { pause(); s.phrase = Math.max(0, s.phrase - 1); run.beat0 = phrases(L)[s.phrase][0]; render2(); }; m.querySelector('#gNext').onclick = () => { pause(); s.phrase = Math.min(ph.length - 1, s.phrase + 1); run.beat0 = phrases(L)[s.phrase][0]; render2(); }; const ga = m.querySelector('#gAsk'); if (ga) ga.onclick = () => askTip(L, ph[s.phrase]); }
    // practice
    const ps = m.querySelector('#pSet'); if (ps) { ps.onclick = () => { const a = Math.max(1, +m.querySelector('#pA').value), b = Math.max(a, +m.querySelector('#pB').value); s.loopBars = [a - 1, b]; pause(); run.beat0 = lessonStart(); render2(); }; const po = m.querySelector('#pOff'); if (po) po.onclick = () => { s.loopBars = null; render2(); }; m.querySelector('#pAuto').onchange = e => s.autoSpeed = e.target.checked; }
    // exports
    m.querySelector('#tSave').onclick = async () => { const name = await Dialog.prompt('Save lesson', `${L.name} · ${L.level}`); if (!name) return; await Store.putItem({ id: uid('les'), type: 'lesson', name, created: Date.now(), lesson: stripLesson(L), level: L.level }); toast('Lesson saved to My Library'); };
    m.querySelector('#tPdf').onclick = () => Exporter.arrangement({ ...stripLesson(L), name: `Piano lesson (${L.level})` }, 'pdf');
    m.querySelector('#tXml').onclick = () => Exporter.arrangement({ ...stripLesson(L), name: `Piano lesson (${L.level})` }, 'xml');
    m.querySelector('#tMid').onclick = () => Exporter.arrangement({ ...stripLesson(L), name: `Piano lesson (${L.level})` }, 'mid');
    m.querySelector('#tProgX').onclick = async () => { const d = await Progress.load(); const csv = 'date,lesson,mode,level,speed,accuracy,timing_ms,minutes\n' + d.sessions.map(x => [new Date(x.at).toISOString(), JSON.stringify(x.name || ''), x.mode, x.level, x.speed, x.accuracy ?? '', x.timing ?? '', x.minutes ?? ''].join(',')).join('\n'); IO.save('SampleAll_practice_progress.csv', new Blob([csv], { type: 'text/csv' })); };
    // stage
    setupStage(m, L);
    progressCard(L);
    if (useSong()) setTimeout(() => { if (!run.playing) songSegment().catch(() => { }); }, 400); // ready before you press play
    Input.setKeys(true);
  }
  function stripLesson(L) { const { events, _lv, _easy, _src, ...rest } = L; return JSON.parse(JSON.stringify(rest)); }
  function setupStage(m, L) {
    const s = st(), host = m.querySelector('.teacher-stage'), vw = Math.max(300, host.clientWidth - 2);
    // keys stay big enough to press: on phones the keyboard is wider than the screen and scrolls with the music
    const g0 = geom(L, vw), whites = Object.values(g0.x).filter(g => !g.black).length, minKey = matchMedia('(pointer: coarse)').matches || vw < 600 ? 26 : 15;
    const W = Math.max(vw, Math.ceil(whites * minKey));
    K = geom(L, W); K.view = vw;
    if (W > vw) { const ps = L.parts.flatMap(p => p.notes).filter(n => handsOn(s).includes(n.hand)).map(n => n.p).sort((a, b) => a - b), mid = ps.length ? ps[Math.floor(ps.length / 2)] : 60; host.scrollLeft = Math.max(0, K.x[mid] ? K.x[mid].x - vw / 2 : 0); }
    // the piano roll gets a row of about 13 px per pitch the lesson uses, so note names fit inside the bars
    // the falling notes fill what is left of the window under the top bar once the keyboard fits, so on a laptop
    // (a short Chromebook screen or a tall MacBook) the whole stage is visible while you play
    const kb = m.querySelector('#tKeys'), KH = Math.max(96, Math.min(150, K.ww * 5.2)); kb._c = hiDPI(kb, W, KH); kb._h = KH;
    const topH = (document.getElementById('top') || { offsetHeight: 0 }).offsetHeight, dock = dockH(), room = window.innerHeight - topH - dock - KH - 30;
    const rr = rollRange(L), fall = m.querySelector('#tFall'); if (fall) { const H = s.view === 'roll' ? Math.max(260, Math.min(660, room, (rr[1] - rr[0] + 1) * 13)) : Math.max(220, Math.min(560, room)); fall._c = hiDPI(fall, W, H); fall._h = H; }
    if (s.view === 'sheet') drawSheet(); if (s.view === 'chords') drawChords();
    // on-screen keyboard: multi-touch, slide between keys
    const touching = new Map();
    const keyAt = (x, y) => { for (let p = K.lo; p <= K.hi; p++) { const g = K.x[p]; if (g && g.black && y < KH * 0.62 && x >= g.x && x < g.x + g.w) return p; } for (let p = K.lo; p <= K.hi; p++) { const g = K.x[p]; if (g && !g.black && x >= g.x && x < g.x + g.w) return p; } return null; };
    kb.onpointerdown = e => { e.preventDefault(); kb.setPointerCapture(e.pointerId); const p = keyAt(e.offsetX, e.offsetY); if (p != null) { touching.set(e.pointerId, p); Input.emit({ type: 'on', p, v: 0.55 + 0.4 * Math.min(1, e.offsetY / KH), src: 'screen' }); } };
    kb.onpointermove = e => { if (!touching.has(e.pointerId)) return; const p = keyAt(e.offsetX, e.offsetY), old = touching.get(e.pointerId); if (p !== old) { if (old != null) Input.emit({ type: 'off', p: old, src: 'screen' }); if (p != null) Input.emit({ type: 'on', p, v: 0.7, src: 'screen' }); touching.set(e.pointerId, p); } };
    kb.onpointerup = kb.onpointercancel = e => { const p = touching.get(e.pointerId); if (p != null) Input.emit({ type: 'off', p, src: 'screen' }); touching.delete(e.pointerId); };
    kb.style.touchAction = 'none';
    host.onscroll = () => { if (!run.playing && s.view === 'roll') draw(); };
    draw();
  }
  async function progressCard(L) {
    const d = await Progress.load(), el = document.getElementById('tProg'); if (!el) return;
    const k = lessonKey(L), me = d.lessons[k], sessions = d.sessions.filter(x => x.key === k), all = Object.values(d.lessons);
    const recent = sessions.slice(-12);
    el.innerHTML = `<h2>Your progress</h2>
      <div class="statrow"><div class="stat"><b class="mono">${Math.round(d.minutes)}</b><span>minutes practised</span></div><div class="stat"><b class="mono">${d.sessions.length}</b><span>sessions</span></div><div class="stat"><b class="mono">${all.filter(x => x.completed).length}</b><span>lessons completed</span></div><div class="stat"><b class="mono">${all.filter(x => x.mastered).length}</b><span>songs mastered</span></div></div>
      ${me ? `<p class="small">This lesson: best ${me.best}% · ${me.attempts} attempt${me.attempts === 1 ? '' : 's'}${me.mastered ? ' · <span class="lk-hi">mastered</span>' : me.completed ? ' · completed' : ''}.</p>` : '<p class="small muted">Play this lesson to start tracking accuracy and timing.</p>'}
      ${recent.length > 1 ? '<canvas id="tTrend"></canvas>' : ''}
      ${nextStep(L, me)}`;
    if (recent.length > 1) { const cv = el.querySelector('#tTrend'), W = Math.max(240, el.clientWidth - 40), H = 70, c = hiDPI(cv, W, H); c.fillStyle = '#0a0d13'; c.fillRect(0, 0, W, H); c.strokeStyle = 'rgba(255,255,255,.08)'; [25, 50, 75].forEach(v => { c.beginPath(); c.moveTo(0, H - v / 100 * H); c.lineTo(W, H - v / 100 * H); c.stroke(); }); c.strokeStyle = '#5fcf8a'; c.lineWidth = 2; c.beginPath(); recent.forEach((x, i) => { const px = 6 + i * (W - 12) / (recent.length - 1), py = H - (x.accuracy || 0) / 100 * (H - 6) - 3; i ? c.lineTo(px, py) : c.moveTo(px, py); }); c.stroke(); const lastP = recent[recent.length - 1]; c.fillStyle = '#5fcf8a'; c.beginPath(); c.arc(W - 6, H - (lastP.accuracy || 0) / 100 * (H - 6) - 3, 3.5, 0, Math.PI * 2); c.fill(); }
    // difficult passages
    const hard = hardest(L), host = document.getElementById('pHard');
    if (host && hard.length) { host.innerHTML = `<div class="row"><span>Hardest bars for you:</span>${hard.slice(0, 4).map(b => `<button data-hb="${b}">Bar ${b + 1}</button>`).join('')}<button id="pEx" class="primary">Make an exercise</button></div>`; host.querySelectorAll('[data-hb]').forEach(btn => btn.onclick = () => { const b = +btn.dataset.hb; st().loopBars = [b, b + 1]; pause(); run.beat0 = lessonStart(); render2(); }); host.querySelector('#pEx').onclick = () => exercise(L, hard); }
    el.querySelectorAll('[data-next]').forEach(b => b.onclick = () => { const a = b.dataset.next, s = st(); pause(); if (a === 'speed') s.speed = Math.min(1.25, +(s.speed + 0.1).toFixed(2)); if (a === 'level') { s.level = s.level === 'beginner' ? 'intermediate' : 'advanced'; s.lesson = null; } if (a === 'both') s.hands = 'both'; if (a === 'perf') s.mode = 'performance'; if (a === 'practice') { s.mode = 'practice'; s.loopBars = [hard[0], hard[0] + 1]; } render2(); });
  }
  function hardest(L) { const d = Progress.data, me = d && d.lessons[lessonKey(L)]; if (!me) return []; return Object.entries(me.bars).map(([b, v]) => [+b, (v.miss + v.wrong) / Math.max(1, v.hit + v.miss)]).filter(x => x[1] > 0.15).sort((a, b) => b[1] - a[1]).map(x => x[0]); }
  function nextStep(L, me) {
    const s = st(); if (!me) return '';
    const opts = [];
    if (me.best >= 90 && s.speed < 1) opts.push(['speed', `Try ${Math.round(Math.min(1.25, s.speed + 0.1) * 100)}% speed`]);
    if (me.best >= 90 && s.speed >= 1 && s.level !== 'advanced' && s.level !== 'full') opts.push(['level', `Move up to ${s.level === 'beginner' ? 'Intermediate' : 'Advanced'}`]);
    if (me.best >= 85 && s.hands !== 'both') opts.push(['both', 'Put both hands together']);
    if (me.best >= 85 && s.mode !== 'performance') opts.push(['perf', 'Try a scored performance']);
    if (hardest(L).length) opts.push(['practice', `Practise bar ${hardest(L)[0] + 1}`]);
    return opts.length ? `<div class="stack tight"><h3>Suggested next step</h3><div class="row">${opts.map(([k, l]) => `<button data-next="${k}">${esc(l)}</button>`).join('')}</div></div>` : '';
  }
  // targeted exercise: the weakest bars, slower, one hand then both
  function exercise(L, hard) {
    const s = st(), b = hard[0]; s.mode = 'practice'; s.loopBars = [b, Math.min(Math.ceil(L.lengthBeats / L.meter), b + (hard.includes(b + 1) ? 2 : 1))]; s.speed = Math.max(0.4, Math.min(s.speed, 0.6)); s.autoSpeed = true;
    const handErr = { R: 0, L: 0 }; const me = Progress.data.lessons[lessonKey(L)]; // which hand to start with: the busier one in that bar
    L.parts.forEach(p => p.notes.forEach(n => { if (Math.floor(n.b / L.meter) === b) handErr[n.hand] = (handErr[n.hand] || 0) + 1; }));
    s.hands = handErr.L > handErr.R ? 'L' : 'R';
    toast(`Exercise: bar${s.loopBars[1] - s.loopBars[0] > 1 ? 's' : ''} ${s.loopBars[0] + 1}${s.loopBars[1] - s.loopBars[0] > 1 ? '–' + s.loopBars[1] : ''}, ${s.hands === 'R' ? 'right' : 'left'} hand at ${Math.round(s.speed * 100)}%. It speeds up each time you play it cleanly; then switch to both hands.`, 8000);
    pause(); run.beat0 = lessonStart(); render2();
  }
  async function askTip(L, [a, b]) {
    const el = document.getElementById('gTip'); if (!el || !caps.sample) return; el.textContent = 'Thinking…';
    const ns = L.parts.flatMap(p => p.notes).filter(n => n.b >= a && n.b < b && handsOn(st()).includes(n.hand)).map(n => `${n.hand}:${Theory.name(n.p, L.key)}(finger ${n.f || '?'}, beat ${(n.b - a + 1).toFixed(2)})`).join(', ');
    const prompt = `You are a warm, practical piano teacher for an absolute beginner. In 2-3 short sentences, give one concrete tip for playing this phrase: where to place the hand, which finger crossings or stretches to watch, and how to practise it. Do not use markdown. Key: ${Theory.keyName(L.key)}. Tempo: ${Math.round(L.bpm * st().speed)} BPM. Notes (hand:note(finger, beat)): ${ns}`;
    try { const r = await caps.sample(prompt, { modelTier: 'quick', cache: true }); el.textContent = (r && r.text || '').trim(); } catch (e) { el.textContent = e && e.code === 'rate_limited' ? 'The teacher is busy; try again in a moment.' : 'Tips are not available right now.'; if (e && e.code === 'not_granted') caps.sample = null; }
  }
  function updateButtons() { const g = document.getElementById('tGo'), d = document.getElementById('tDemo'), s = st(); if (g) g.textContent = run.playing && !run.demo ? 'Stop' : s.mode === 'performance' ? 'Start performance' : s.mode === 'wait' ? 'Start (waits for you)' : 'Play along'; if (d) d.textContent = run.playing && run.demo ? 'Stop' : 'Listen to it'; }
  window.addEventListener('resize', () => { if (S.section === 'teacher' && root) { clearTimeout(window._tRz); window._tRz = setTimeout(render2, 250); } });
  Sections.teacher = {
    render, toggle() { if (run && run.playing) pause(); else document.getElementById('tGo')?.click(); },
    history: () => ({ undo: false, redo: false }), save() { document.getElementById('tSave')?.click(); }, _run: () => run,
    leave() { if (run) pause(); Input.setKeys(false); },
    state: () => { const s = st(); return { v: s.v, sync: s.sync, level: s.level, easy: s.easy, hands: s.hands, view: s.view, speed: s.speed, mode: s.mode, range: s.range, metro: s.metro, metroVol: s.metroVol, songVol: s.songVol, keys: s.keys }; }, restore(o) { Object.assign(st(), o, { lesson: null }, o.v >= 2 ? {} : { v: 2, level: 'full', easy: false, range: null }); }
  };
})();
