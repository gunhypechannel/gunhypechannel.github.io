// gamekit.js - Game music: one theme turned into a game's whole soundtrack. Mood versions of the theme (title, explore,
// stealth, battle, boss, victory, sad, credits, retro), adaptive layers that fade between calm and combat in sync,
// short stingers built from the theme's own opening notes, and a kit for game engines (WAV loops with their loop
// points inside, which Godot and Unreal read, MP3 copies for web games and a music.json with tempo, bars and loops).
'use strict';
(() => {
  const MOODS = [
    { id: 'title', name: 'Title / menu', tpl: 'cinematic', set: { energy: 0 }, tempo: 0.92, desc: 'Grand and calm, strings and horns.' },
    { id: 'explore', name: 'Exploration', tpl: 'winds', set: { energy: 1 }, tempo: 1, desc: 'Light and curious: flute, clarinet and harp.' },
    { id: 'stealth', name: 'Tension / stealth', tpl: 'ambient-piano', mode: 'minor', set: { energy: 0 }, tempo: 0.85, desc: 'The theme in minor, sparse and uneasy.' },
    { id: 'battle', name: 'Battle', tpl: 'battle', set: { energy: 2 }, tempo: 1.1, desc: 'Brass on the theme over driving strings and drums.' },
    { id: 'boss', name: 'Boss fight', tpl: 'battle', mode: 'minor', set: { energy: 2 }, tempo: 1.18, desc: 'The battle version in minor, faster and darker.' },
    { id: 'victory', name: 'Victory', tpl: 'snes', mode: 'major', set: { energy: 2 }, tempo: 1.05, bars: 8, desc: 'The theme in major, bright and short.' },
    { id: 'sad', name: 'Sad / game over', tpl: 'solo-piano', mode: 'minor', set: { energy: 0 }, tempo: 0.72, desc: 'Slow solo piano in minor.' },
    { id: 'credits', name: 'Credits', tpl: 'piano-violin', set: { energy: 1 }, tempo: 0.95, desc: 'Violin and piano, warm and full.' },
    { id: 'retro', name: '8-bit', tpl: 'nes', set: { energy: 1 }, tempo: 1, desc: 'Pulse channels and noise drums.' },
    { id: 'gba', name: 'Handheld (GBA)', tpl: 'gameboy', set: { energy: 1 }, tempo: 1, desc: 'Game Boy Advance sound chip.' }
  ];
  const st = () => S.gk || (S.gk = { song: null, pick: { title: 1, explore: 1, stealth: 1, battle: 1, boss: 1, victory: 1, sad: 1, credits: 1 }, res: {}, busy: null, pct: 0, layers: null, stingers: null, lsrc: 'battle', lbars: 8, playing: null, mp3: true, semis: 0 });
  const songs = () => S.refs.filter(r => r.analysis && r.buffer && r.source !== 'clip');
  const base = r => r.name.replace(/\.[a-z0-9]{2,4}$/i, '');
  const rer = () => { if (S.section === 'gamekit') UI.refresh(); };
  const busy = (msg, p) => { const s = st(); s.busy = msg; s.pct = p || 0; const el = document.getElementById('gkBusy'); if (el) el.textContent = msg + (p ? ` · ${Math.round(p * 100)}%` : ''); else rer(); };
  const tr = (seq, k) => k ? { ...seq, key: seq.key ? { ...seq.key, tonic: (seq.key.tonic + k + 12) % 12 } : seq.key, parts: seq.parts.map(p => Inst.isDrum(p.inst) ? p : { ...p, notes: p.notes.map(n => ({ ...n, p: n.p + k })) }), chords: (seq.chords || []).map(c => c.nc ? c : { ...c, root: (c.root + k + 12) % 12, bass: c.bass != null ? (c.bass + k + 12) % 12 : c.bass }) } : seq;

  // ---------- mood versions ----------
  async function makeSet() {
    const s = st(), r = S.refs.find(x => x.id === s.song); if (!r) return; Player.stop(); s.playing = null;
    const seq = tr(Song.seq(r), s.semis), list = MOODS.filter(m => s.pick[m.id]); s.res = {};
    for (let i = 0; i < list.length; i++) {
      const md = list[i]; busy(`Writing ${md.name} (${i + 1} of ${list.length})`, i / list.length); await sleep(20);
      try {
        const v = Arranger.themeVersion(seq, md.tpl, { ...md.set, seed: Theory.newSeed(), bpm: Math.round(seq.bpm * md.tempo) }, { mode: md.mode, bars: md.bars });
        v.name = `${md.name}`; v.songId = r.id; v.srcRange = [0, v.lengthBeats];
        const buf = Remix.level(await Inst.render(v, { tail: 2.5, progress: p => busy(`Playing ${md.name} with its instruments`, (i + p) / list.length) }));
        s.res[md.id] = { v, buf }; rer();
      } catch (e) { console.error(e); s.res[md.id] = { err: e.message || String(e) }; }
    }
    s.busy = null; rer();
  }
  async function again(id) { const s = st(), md = MOODS.find(m => m.id === id), r = S.refs.find(x => x.id === s.song); if (!md || !r) return; const keep = s.pick; s.pick = { [id]: 1 }; const old = s.res; await makeSet(); s.res = { ...old, ...s.res }; s.pick = keep; rer(); }

  // ---------- adaptive layers ----------
  // calm: harmony and bass; tension: + rhythm (arpeggios, counter-lines, light drums); combat: everything. The same bars,
  // the same length and one level for all three, so a game can fade between them and they stay in step.
  async function makeLayers() {
    const s = st(), r = S.refs.find(x => x.id === s.song); if (!r) return; Player.stop(); s.playing = null;
    let L = null, meter = 4, bpm, name;
    if (s.lsrc === 'song') {
      busy('Separating the parts (once per song)', 0.05); await Sections.studio.ensureStems(r); if (!r.stemBufs || !r.stemBufs.drums) { s.busy = null; toast('This song needs its drums split for layers; that needs the graphics chip. Use one of the mood versions instead.', 7000); return rer(); }
      const q = Song.seq(r), sb = r.stemBufs, mixOf = (ws) => { const n = r.buffer.length, out = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: r.buffer.sampleRate }); for (let c = 0; c < 2; c++) { const y = new Float32Array(n); ws.forEach(([b, g]) => { const x = b.getChannelData(Math.min(c, b.numberOfChannels - 1)); for (let i = 0; i < n && i < x.length; i++) y[i] += x[i] * g; }); out.copyToChannel(y, c); } return out; };
      L = [mixOf([[sb.other, 0.9], [sb.bass, 0.9]]), mixOf([[sb.other, 1], [sb.bass, 1], [sb.drums, 0.55]]), mixOf([[sb.other, 1], [sb.bass, 1], [sb.drums, 1]])];
      meter = q.meter || 4; bpm = q.bpm; name = base(r); s.layerSeq = q;
      const from = GameLoop.bestBars(L[2], q.bpm, meter, s.lbars, Song.beatToSec(q, 0));
      return finishLayers(L, { bpm, meter, seq: q, offset: Song.beatToSec(q, 0), startBar: from, bars: s.lbars }, name);
    }
    const res = s.res[s.lsrc]; if (!res || !res.v) { toast('Make that mood version first (above), then its layers.'); return; }
    const v = res.v, roles = { calm: ['pad', 'chords', 'bass', 'bass2', 'timp'], tension: ['pad', 'chords', 'bass', 'bass2', 'arp', 'counter', 'drums', 'timp'] };
    const ids = k => v.parts.filter(p => roles[k].includes(p.role)).map(p => p.id);
    busy('Rendering the layers', 0.1);
    const full = await Inst.render(v, { tail: 2.5, toBeat: v.lengthBeats }), calm = await Inst.render(v, { tail: 2.5, toBeat: v.lengthBeats, only: ids('calm') }), ten = await Inst.render(v, { tail: 2.5, toBeat: v.lengthBeats, only: ids('tension') });
    const pad = b => { if (b.length >= full.length) return b; const o = new AudioBuffer({ numberOfChannels: 2, length: full.length, sampleRate: b.sampleRate }); for (let c = 0; c < 2; c++) o.copyToChannel(b.getChannelData(Math.min(c, b.numberOfChannels - 1)), c); return o; };
    L = [pad(calm), pad(ten), full]; bpm = v.bpm; meter = v.meter || 4; name = `${base(r)} ${MOODS.find(m => m.id === s.lsrc).name}`;
    const from = GameLoop.bestBars(full, bpm, meter, s.lbars, 0);
    return finishLayers(L, { bpm, meter, startBar: from, bars: s.lbars, tail: 2.5 }, name);
  }
  function finishLayers(L, o, name) {
    const s = st(), top = GameLoop.make(L[2], o), loops = L.map((b, i) => i === 2 ? top : GameLoop.make(b, { ...o, gain: top.gain }));
    s.layers = { name, bpm: o.bpm, meter: o.meter, bars: top.bars, startBar: o.startBar, loops: loops.map((x, i) => ({ name: ['Calm', 'Tension', 'Combat'][i], buf: x.buf })) }; s.mix = 0.5; s.busy = null; rer();
  }
  const layerGains = x => [Math.max(0, 1 - Math.abs(x - 0) * 2) + (x < 0.5 ? 0 : 0), Math.max(0, 1 - Math.abs(x - 0.5) * 2), Math.max(0, 1 - Math.abs(x - 1) * 2)].map((g, i, a) => i === 0 && x <= 0 ? 1 : g);
  function playLayers() {
    const s = st(); if (s.playing === 'layers' && Player.playing) { Player.stop(); s.playing = null; return rer(); }
    const g = layerGains(s.mix); s.playing = 'layers';
    Player.play(s.layers.loops.map((x, i) => ({ buf: x.buf, gain: g[i], key: 'gkL' + i })), { from: 0, loop: [0, s.layers.loops[0].buf.duration] }).then(rer); rer();
  }

  // ---------- stingers: short cues from the theme's opening notes ----------
  function motif(seq) {
    const src = Arranger.readSource(seq, true), mel = src.melody; if (!mel.length) return { notes: [], key: src.key };
    const b0 = mel[0].b, out = mel.filter(n => n.b < b0 + 2 * src.meter).slice(0, 7).map(n => ({ ...n, b: n.b - b0 }));
    return { notes: out, key: src.key, meter: src.meter };
  }
  function stingers(seq) {
    const m = motif(seq), k = m.key || { tonic: 0, mode: 'major' }, T0 = k.tonic, out = [];
    if (!m.notes.length) return out;
    const fitOct = (ns, lo, hi) => { const avg = ns.reduce((a, n) => a + n.p, 0) / ns.length; let sh = 0; while (avg + sh < lo) sh += 12; while (avg + sh > hi) sh -= 12; return ns.map(n => ({ ...n, p: n.p + sh })); };
    const toMode = (ns, to) => Arranger.modeShift({ key: k, melody: ns, bass: [], chords: [], others: [] }, to).melody;
    const tonicNear = (p, mode) => { let t = T0 + 12 * Math.round((p - T0) / 12); return t; };
    const triad = (root, minor) => [root, root + (minor ? 3 : 4), root + 7];
    const part = (id, inst, notes, o = {}) => ({ id, role: o.role || id, name: id, inst, notes, vol: o.vol ?? 0, pan: o.pan || 0, verb: o.verb ?? 0.35 });
    const len = ns => Math.max(...ns.map(n => n.b + n.l));
    // victory: the motif in major on brass, landing on a held tonic chord with a cymbal and timpani
    { const mel = fitOct(toMode(m.notes, 'major'), 62, 74).map(n => ({ ...n, l: Math.min(n.l, 1), v: 0.9 })), L = len(mel), tp = tonicNear(mel[mel.length - 1].p + 5) ; const end = L + 0.2;
      const ch = triad(tp - 12, false).map(p => ({ p, b: end, l: 4, v: 0.8 }));
      out.push({ id: 'victory', name: 'Victory fanfare', bpm: Math.round((seq.bpm || 110) * 1.05), parts: [part('melody', 'brass', [...mel, { p: tp, b: end, l: 4, v: 0.95 }]), part('pad', 'strings', ch, { vol: -6 }), part('timp', 'timpani', [{ p: T0 + 36 + (T0 > 7 ? -12 : 0), b: end, l: 2, v: 0.9 }], { vol: -4 }), part('drums', 'kit-cine', [{ p: 49, b: end, l: 2, v: 0.85 }, { p: 36, b: end, l: 1, v: 0.9 }], { vol: -6 })] }); }
    // defeat: the motif in minor, slower, falling to a low tonic on piano and cello
    { const mel = fitOct(toMode(m.notes, 'minor'), 60, 70).map(n => ({ ...n, b: n.b * 1.5, l: Math.min(n.l * 1.5, 1.5), v: 0.6 })), L = len(mel), tp = tonicNear(mel[mel.length - 1].p - 7);
      out.push({ id: 'defeat', name: 'Defeat / game over', bpm: Math.round((seq.bpm || 100) * 0.8), parts: [part('melody', 'piano', [...mel, { p: tp, b: L + 0.5, l: 4, v: 0.55 }]), part('bass', 'cello', [{ p: tp - 12, b: 0, l: L, v: 0.45 }, { p: tp - 12, b: L + 0.5, l: 4, v: 0.5 }], { vol: -4 }), part('pad', 'strings', triad(tp - 12, true).map(p => ({ p, b: L + 0.5, l: 4, v: 0.35 })), { vol: -10 })] }); }
    // boss intro: low hits on every beat, the first three notes on brass an octave down in minor, a rising swell
    { const mel = fitOct(toMode(m.notes.slice(0, 3), 'minor'), 48, 58).map((n, i) => ({ ...n, b: 4 + i * 1, l: 0.9, v: 1 }));
      const hits = [0, 1, 2, 3, 4, 5, 6, 7].map(b => ({ p: b % 4 === 0 ? 36 : 41, b, l: 0.5, v: 0.7 + b * 0.04 }));
      out.push({ id: 'boss', name: 'Boss appears', bpm: Math.round((seq.bpm || 110) * 1.1), parts: [part('melody', 'brass', [...mel, { p: mel[0].p + 7, b: 7, l: 2, v: 1 }]), part('drums', 'kit-cine', [...hits, { p: 49, b: 8, l: 2, v: 1 }], { vol: -3 }), part('pad', 'choir', [mel[0].p, mel[0].p + 3, mel[0].p + 7].map(p => ({ p: p + 12, b: 2, l: 7, v: 0.55 })), { vol: -9 }), part('timp', 'timpani', [0, 2, 4, 6, 7, 7.5].map(b => ({ p: T0 + 36 + (T0 > 7 ? -12 : 0), b, l: 0.5, v: 0.85 })), { vol: -5 })] }); }
    // item / level up: a quick rising chord and the first two notes, bright and short
    { const top = fitOct(m.notes.slice(0, 2), 74, 84); const arp = triad(T0 + 72 - (T0 > 4 ? 12 : 0), k.mode === 'minor' && false).map((p, i) => ({ p, b: i * 0.25, l: 0.25, v: 0.8 }));
      out.push({ id: 'item', name: 'Item / level up', bpm: 140, parts: [part('melody', 'celesta', [...arp, ...top.map((n, i) => ({ p: n.p, b: 0.75 + i * 0.25, l: i ? 1.5 : 0.25, v: 0.9 }))]), part('counter', 'pulse', arp.map(n => ({ ...n, p: n.p - 12, v: 0.55 })), { vol: -8 })] }); }
    // back to calm: the tonic chord on strings and harp, fading
    { const ch = triad(T0 + 48 + (T0 > 7 ? -12 : 0), k.mode === 'minor');
      out.push({ id: 'calm', name: 'Back to calm (transition)', bpm: seq.bpm || 100, parts: [part('pad', 'strings', ch.concat(ch[0] + 12).map(p => ({ p, b: 0, l: 6, v: 0.45 })), { vol: -4 }), part('arp', 'harp', ch.concat(ch[0] + 12, ch[1] + 12).map((p, i) => ({ p: p + 12, b: i * 0.5, l: 2, v: 0.45 })), { vol: -8 })] }); }
    return out;
  }
  async function makeStingers() {
    const s = st(), r = S.refs.find(x => x.id === s.song); if (!r) return; busy('Writing stingers from the theme', 0.1);
    const list = stingers(tr(Song.seq(r), s.semis)); if (!list.length) { s.busy = null; toast('No melody was found in this song to build stingers from.'); return rer(); }
    s.stingers = [];
    for (const x of list) { const v = { ...x, meter: 4, lengthBeats: Math.max(...x.parts.flatMap(p => p.notes.map(n => n.b + n.l))) }; const b = await Inst.render(v, { tail: 2.5 }); s.stingers.push({ id: x.id, name: x.name, buf: Remix.level(b) }); }
    s.busy = null; rer();
  }

  // ---------- the kit for game engines ----------
  // a WAV with a 'smpl' chunk: the loop start and end inside the file (Godot: import Loop Mode 'Detect From WAV';
  // Unreal, FMOD and Wwise read it too)
  async function wavLoop(buf, a, z) {
    const bytes = new Uint8Array(await IO.wav(buf).arrayBuffer()), ck = new DataView(new ArrayBuffer(8 + 60));
    ck.setUint32(0, 0x736d706c, false); ck.setUint32(4, 60, true); ck.setUint32(16, Math.round(1e9 / buf.sampleRate), true); ck.setUint32(20, 60, true); ck.setUint32(36, 1, true);
    ck.setUint32(44, 0, true); ck.setUint32(48, 0, true); ck.setUint32(52, a, true); ck.setUint32(56, z - 1, true);
    const out = new Uint8Array(bytes.length + ck.byteLength); out.set(bytes); out.set(new Uint8Array(ck.buffer), bytes.length); new DataView(out.buffer).setUint32(4, out.length - 8, true); return out;
  }
  async function exportKit() {
    const s = st(), r = S.refs.find(x => x.id === s.song); if (!r) return; const files = [], meta = { theme: base(r), key: null, made: new Date().toISOString(), tracks: [], layers: null, stingers: [] };
    const nm = x => x.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const list = Object.entries(s.res).filter(([, x]) => x.buf); if (!list.length && !s.layers && !s.stingers) return toast('Make some mood versions, layers or stingers first.');
    try {
      let i = 0;
      for (const [id, x] of list) {
        busy('Packing the loops', i++ / Math.max(1, list.length)); const md = MOODS.find(m => m.id === id), lp = GameLoop.make(x.buf, { bpm: x.v.bpm, meter: x.v.meter || 4, tail: 2.5, bars: md.bars || null });
        const f = `music/${nm(md.name)}.wav`; files.push({ name: f, data: await wavLoop(lp.buf, 0, lp.buf.length) });
        if (s.mp3) files.push({ name: `web/${nm(md.name)}.mp3`, data: new Uint8Array(await (await IO.mp3(GameLoop.repeat(lp.buf, 55), 160)).arrayBuffer()) });
        meta.tracks.push({ id, name: md.name, file: f, bpm: x.v.bpm, meter: x.v.meter || 4, bars: lp.bars, seconds: +lp.secs.toFixed(4), loopStartSample: 0, loopEndSample: lp.buf.length, sampleRate: lp.buf.sampleRate, key: x.v.key ? Theory.keyName(x.v.key) : null, mood: md.desc });
      }
      if (s.layers) { meta.layers = { name: s.layers.name, bpm: s.layers.bpm, meter: s.layers.meter, bars: s.layers.bars, files: [] }; for (const x of s.layers.loops) { const f = `layers/${nm(x.name)}.wav`; files.push({ name: f, data: await wavLoop(x.buf, 0, x.buf.length) }); if (s.mp3) files.push({ name: `web/layer_${nm(x.name)}.mp3`, data: new Uint8Array(await (await IO.mp3(GameLoop.repeat(x.buf, 55), 160)).arrayBuffer()) }); meta.layers.files.push({ name: x.name, file: f, loopEndSample: x.buf.length }); } }
      if (s.stingers) for (const x of s.stingers) { const f = `stingers/${nm(x.name)}.wav`; files.push({ name: f, data: new Uint8Array(await IO.wav(x.buf).arrayBuffer()) }); if (s.mp3) files.push({ name: `web/stinger_${nm(x.name)}.mp3`, data: new Uint8Array(await (await IO.mp3(x.buf, 160)).arrayBuffer()) }); meta.stingers.push({ id: x.id, name: x.name, file: f, seconds: +x.buf.duration.toFixed(3) }); }
      meta.key = Theory.keyName(Song.seq(r).key);
      files.push({ name: 'music.json', data: JSON.stringify(meta, null, 2) });
      files.push({ name: 'README.txt', data: README(meta) });
      busy('Zipping', 0.98); IO.save(IO.safeName(base(r) + ' game music kit') + '.zip', Engine.zip(files)); toast('Game music kit saved.', 4000);
    } catch (e) { console.error(e); toast('The kit could not be made: ' + esc(e.message || e), 7000); }
    s.busy = null; rer();
  }
  const README = m => `${m.theme} - game music kit (made with SampleAll)

music/      seamless loops of each mood. The loop points are inside each WAV.
layers/     ${m.layers ? `three loops of the same bars (${m.layers.layers || 'calm, tension, combat'}): play all three together and fade between them.` : '(none made)'}
stingers/   short one-shot cues: victory, defeat, boss, item, back to calm.
web/        MP3 copies for web games (loops repeated to about a minute, so the small MP3 gap comes round rarely).
music.json  tempo, metre, bars, loop points and files, for code that starts cues on the beat.

Godot 4: select the WAVs, Import tab > Loop Mode: "Detect From WAV" > Reimport. For layers, use an
  AudioStreamSynchronized with the three layers and set each stream's volume to fade between them.
  Start stingers on a bar line: bar seconds = 60 / bpm * meter (from music.json).
Unreal: the loop is read on import; tick "Looping" on the Sound Wave. Layers: three Audio Components started together
  (or a MetaSound with three Wave Players), crossfade their volumes.
Web (like Ultra Deep Field): decode the WAV or MP3 with the Web Audio API; for the WAVs set source.loop = true,
  loopStart = 0, loopEnd = buffer.duration. Start all layers with the same start time and fade their GainNodes.
`;

  // ---------- page ----------
  function render(m) {
    const s = st(), list = songs(); if (!s.song || !S.refs.some(x => x.id === s.song)) s.song = (curSong() || list[0] || {}).id || null;
    const r = S.refs.find(x => x.id === s.song), q = r && Song.seq(r), pb = (k, l = 'Play') => `<button data-gkp="${k}" class="${s.playing === k && Player.playing ? 'on' : ''}">${s.playing === k && Player.playing ? '■ Stop' : '▶ ' + l}</button>`;
    const mo = q && motif(q);
    m.innerHTML = `<div class="stack">
      <div class="card stack"><div class="row between"><h2>Game music</h2><span class="small muted">One theme, a whole soundtrack</span></div>
        <p class="small muted hint">Pick your main theme. SampleAll keeps its tune note for note and rewrites it for each moment of a game: menus, exploring, sneaking, fighting, winning and losing. Then make layers that fade between calm and combat, stingers from the theme's first notes, and a kit your game engine can use straight away.</p>
        ${list.length ? `<div class="row"><select id="gkSong">${list.map(x => `<option value="${x.id}" ${x.id === s.song ? 'selected' : ''}>${esc(base(x))}</option>`).join('')}</select>${q ? `<span class="small mono muted">${Math.round(q.bpm)} BPM · ${esc(Theory.keyName(q.key))}${mo && mo.notes.length ? ` · theme opens with ${mo.notes.length} notes` : ''}</span>` : ''}
          <button class="ghost" id="gkHum">🎤 Hum a new theme</button><label class="small muted" for="gkSemis">Key</label><select id="gkSemis">${[-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map(k => `<option value="${k}" ${k === s.semis ? 'selected' : ''}>${k === 0 ? 'as it is' : (k > 0 ? '+' : '') + k}</option>`).join('')}</select></div>` : '<div class="row"><label class="btn primary" for="addIn">Add your theme song</label><button id="gkHum">🎤 Hum a new theme</button></div>'}
        ${s.busy ? `<div class="note info" id="gkBusy">${esc(s.busy)}${s.pct ? ` · ${Math.round(s.pct * 100)}%` : ''}</div>` : ''}
      </div>
      ${r ? `<div class="card stack"><h3>1 · The theme in every mood</h3>
        <div class="gk-moods">${MOODS.map(md => `<label class="gk-mood ${s.pick[md.id] ? 'on' : ''}"><input type="checkbox" data-gkm="${md.id}" ${s.pick[md.id] ? 'checked' : ''}><b>${md.name}</b><span>${md.desc}</span></label>`).join('')}</div>
        <div class="row"><button class="primary" id="gkSet" ${s.busy ? 'disabled' : ''}>Make ${Object.values(s.pick).filter(Boolean).length} version${Object.values(s.pick).filter(Boolean).length === 1 ? '' : 's'}</button></div>
        ${Object.keys(s.res).length ? `<div class="stack tight">${MOODS.filter(md => s.res[md.id]).map(md => { const x = s.res[md.id]; return `<div class="mk-res"><div class="row between"><b>${md.name}</b><span class="small mono muted">${x.v ? `${x.v.bpm} BPM · ${esc(Theory.keyName(x.v.key))} · ${fmtSec(x.buf.duration)}` : 'failed'}</span></div>${x.buf ? `<div class="row">${pb('m:' + md.id)}<button data-gkkeep="${md.id}">Keep</button><button data-gkdl="${md.id}|wav">WAV</button><button data-gkdl="${md.id}|mp3">MP3</button><button data-gkloop="${md.id}">Loop</button><button data-gkvid="${md.id}">Video</button><button class="ghost" data-gkagain="${md.id}">↻ Another</button><button class="ghost" data-gkedit="${md.id}">Edit</button></div>` : `<span class="small">${esc(x.err)}</span>`}</div>`; }).join('')}</div>` : ''}
      </div>
      <div class="card stack"><h3>2 · Layers that follow the action</h3>
        <p class="small muted hint">Three loops of the same bars: calm (harmony and bass), tension (adds rhythm) and combat (everything). A game plays all three together and turns them up and down as the action changes; they never fall out of step.</p>
        <div class="row"><label class="small muted" for="gkLsrc">From</label><select id="gkLsrc">${MOODS.filter(md => s.res[md.id] && s.res[md.id].buf).map(md => `<option value="${md.id}" ${s.lsrc === md.id ? 'selected' : ''}>${md.name} version</option>`).join('')}<option value="song" ${s.lsrc === 'song' ? 'selected' : ''}>The song itself (its own drums, bass and music)</option></select>
          <label class="small muted" for="gkBars">Length</label><select id="gkBars">${[4, 8, 16, 32].map(b => `<option value="${b}" ${s.lbars === b ? 'selected' : ''}>${b} bars</option>`).join('')}</select><button class="primary" id="gkLay" ${s.busy ? 'disabled' : ''}>Make layers</button></div>
        ${s.layers ? `<div class="stack tight"><div class="row"><b>${esc(s.layers.name)}</b><span class="small mono muted">${s.layers.bars} bars from bar ${s.layers.startBar + 1} · ${fmtSec(s.layers.loops[0].buf.duration)} a loop</span></div>
          <div class="row">${pb('layers', 'Play all three')}<div class="slider" style="flex:1;min-width:220px"><label for="gkMix">Intensity</label><input type="range" id="gkMix" min="0" max="1" step="0.01" value="${s.mix}"><output>${s.mix < 0.25 ? 'calm' : s.mix < 0.75 ? 'tension' : 'combat'}</output></div></div>
          <div class="row">${s.layers.loops.map((x, i) => `<button data-gkldl="${i}">${x.name} WAV</button>`).join('')}</div></div>` : ''}
      </div>
      <div class="card stack"><h3>3 · Stingers from the theme</h3>
        <p class="small muted hint">Short cues built from the theme's opening notes, in its key: a victory fanfare, a defeat, a boss entrance, an item or level-up jingle and a soft way back to calm.</p>
        <div class="row"><button class="primary" id="gkSt" ${s.busy ? 'disabled' : ''}>${s.stingers ? 'Write them again' : 'Make stingers'}</button></div>
        ${s.stingers ? `<div class="row wrap">${s.stingers.map((x, i) => `<span class="gk-st">${pb('s:' + i, x.name)}<button class="icon" data-gksdl="${i}" title="Download ${esc(x.name)} as WAV" aria-label="Download ${esc(x.name)}">⤓</button></span>`).join('')}</div>` : ''}
      </div>
      <div class="card stack"><h3>4 · Kit for your game</h3>
        <p class="small muted hint">One zip: every mood as a seamless loop with its loop points inside the WAV (Godot, Unreal, FMOD and Wwise read them), the layers, the stingers, MP3 copies for web games and a music.json with tempo, bars and loop points, plus a short how-to for Godot, Unreal and web games.</p>
        <div class="row"><label class="chk"><input type="checkbox" id="gkMp3" ${s.mp3 ? 'checked' : ''}> MP3 copies for web games</label><button class="primary" id="gkZip" ${s.busy ? 'disabled' : ''}>Download the game music kit</button></div>
      </div>` : ''}
    </div>`;
    wire(m, r);
  }
  function wire(m, r) {
    const s = st(), $ = q => m.querySelector(q);
    if ($('#gkSong')) $('#gkSong').onchange = e => { s.song = e.target.value; s.res = {}; s.layers = null; s.stingers = null; activate(S.refs.find(x => x.id === s.song)); rer(); };
    if ($('#gkSemis')) $('#gkSemis').onchange = e => { s.semis = +e.target.value; s.res = {}; s.layers = null; s.stingers = null; rer(); };
    m.querySelectorAll('[data-gkm]').forEach(c => c.onchange = () => { s.pick[c.dataset.gkm] = c.checked ? 1 : 0; rer(); });
    if ($('#gkSet')) $('#gkSet').onclick = () => makeSet();
    if ($('#gkHum')) $('#gkHum').onclick = () => Hum.open();
    m.querySelectorAll('[data-gkvid]').forEach(b => b.onclick = () => { const x = s.res[b.dataset.gkvid]; Video.open(x.buf, { title: `${base(r)}`, artist: x.v.name, lines: [] }); });
    if ($('#gkLay')) $('#gkLay').onclick = () => makeLayers();
    if ($('#gkLsrc')) $('#gkLsrc').onchange = e => { s.lsrc = e.target.value; };
    if ($('#gkBars')) $('#gkBars').onchange = e => { s.lbars = +e.target.value; };
    if ($('#gkSt')) $('#gkSt').onclick = () => makeStingers();
    if ($('#gkMp3')) $('#gkMp3').onchange = e => { s.mp3 = e.target.checked; };
    if ($('#gkZip')) $('#gkZip').onclick = () => exportKit();
    if ($('#gkMix')) $('#gkMix').oninput = e => { s.mix = +e.target.value; e.target.nextElementSibling.textContent = s.mix < 0.25 ? 'calm' : s.mix < 0.75 ? 'tension' : 'combat'; layerGains(s.mix).forEach((g, i) => Player.setGain('gkL' + i, g)); };
    const bufOf = k => k.startsWith('m:') ? s.res[k.slice(2)].buf : k.startsWith('s:') ? s.stingers[+k.slice(2)].buf : null;
    m.querySelectorAll('[data-gkp]').forEach(b => b.onclick = () => { const k = b.dataset.gkp; if (k === 'layers') return playLayers(); if (s.playing === k && Player.playing) { Player.stop(); s.playing = null; return rer(); } s.playing = k; Player.play([{ buf: bufOf(k) }], { from: 0, onEnd: () => { s.playing = null; rer(); } }).then(rer); rer(); });
    m.querySelectorAll('[data-gkdl]').forEach(b => b.onclick = () => { const [id, fmt] = b.dataset.gkdl.split('|'), x = s.res[id]; Sections.studio.cut.downloadPart(b, x.buf, IO.safeName(`${base(r)} ${MOODS.find(md => md.id === id).name}`), fmt); });
    m.querySelectorAll('[data-gkloop]').forEach(b => b.onclick = () => { const x = s.res[b.dataset.gkloop]; GameLoop.open(x.buf, { bpm: x.v.bpm, meter: x.v.meter || 4, tail: 2.5, name: `${base(r)} ${x.v.name}` }); });
    m.querySelectorAll('[data-gkagain]').forEach(b => b.onclick = () => again(b.dataset.gkagain));
    m.querySelectorAll('[data-gkkeep]').forEach(b => b.onclick = async () => { const x = s.res[b.dataset.gkkeep]; await Remix.keep(x.v, `${base(r)} · ${x.v.name}`); b.textContent = '✓ Kept'; b.disabled = true; toast('Kept in My Library (Remixes).'); });
    m.querySelectorAll('[data-gkedit]').forEach(b => b.onclick = () => { const x = s.res[b.dataset.gkedit]; activate(r); const rs = Sections.remix.state ? Sections.remix.state() : null; if (S.rmx) { S.rmx.vars = [x.v].concat(S.rmx.vars || []).slice(0, 12); S.rmx.cur = x.v.id; } go('remix'); });
    m.querySelectorAll('[data-gkldl]').forEach(b => b.onclick = async () => { const x = s.layers.loops[+b.dataset.gkldl]; IO.save(IO.safeName(`${s.layers.name} layer ${x.name}`) + '.wav', new Blob([await wavLoop(x.buf, 0, x.buf.length)], { type: 'audio/wav' })); });
    m.querySelectorAll('[data-gksdl]').forEach(b => b.onclick = () => { const x = s.stingers[+b.dataset.gksdl]; IO.save(IO.safeName(`${base(r)} ${x.name}`) + '.wav', IO.wav(x.buf)); });
  }
  Player.onState && Player.onState(() => { const s = st(); if (!Player.playing && s.playing) { s.playing = null; if (S.section === 'gamekit') rer(); } });
  Sections.gamekit = { render, history: () => ({ undo: false, redo: false }), save: () => exportKit(), toggle() { const s = st(); if (Player.playing) { Player.stop(); s.playing = null; rer(); } }, _make: makeSet, _layers: makeLayers, _stingers: makeStingers, _kit: exportKit, _wavLoop: wavLoop, MOODS };
})();
