// remix.js - Remix Lab: generate instrumental variations of any passage, choose instruments yourself, or reassign
// the original parts; audition, edit, save and export each result.
'use strict';
const Remix = (() => {
  const st = () => S.rmx || (S.rmx = { mode: 'vary', range: null, count: 4, vars: [], cur: null, insts: ['piano', 'violin'], assign: {}, edit: null, set: { preserve: 100, random: 15, creativity: 0, complexity: 1, energy: 1, style: 'any', seed: Theory.newSeed(), bpm: null, simplify: false, fresh: 0, faithful: true } });
  const bufs = new Map();
  const cur = () => st().vars.find(v => v.id === st().cur) || null;
  const sig = v => Theory.hashStr(JSON.stringify([v.bpm, v.orig || null, Inst.sampledOn(), v.parts.map(p => [p.inst, p.mute, p.solo, p.vol, p.pan, p.notes.length, p.notes.reduce((s, n) => s + n.p * 3 + n.b * 7 + n.l, 0)])]));
  function sourceSeq() {
    const r = curSong(); if (!r) return null; const q = Song.seq(r), s = st();
    if (S.remixRange) { s.range = [Math.max(0, Math.floor(S.remixRange[0] * 4) / 4), Math.ceil(S.remixRange[1] * 4) / 4]; S.remixRange = null; }
    if (!s.range || s._song !== r.id) {
      // the whole song: a remix is of the song, and a part of it is clipped from the finished remix afterwards
      s._song = r.id; s.range = [0, q.lengthBeats];
    }
    const sl = Song.slice(q, s.range[0], s.range[1]); sl.name = q.name; sl.songId = r.id; return sl;
  }
  const pending = new Map(); // renders in progress, shared so a click never starts a second copy
  async function bufferOf(v, progress) {
    const k = v.id + ':' + sig(v); if (bufs.has(k)) return bufs.get(k);
    if (pending.has(k)) return pending.get(k);
    const job = Inst.render(v, { progress, tail: 2.5, verbSecs: v.template === 'cinematic' || v.template === 'ambient-piano' || v.template === 'celtic-flute' ? 3 : 2.2 }).then(b => withOriginal(v, b)).then(b => level(b)); pending.set(k, job);
    let b; try { b = await job; } finally { pending.delete(k); }
    for (const key of [...bufs.keys()]) if (key.startsWith(v.id + ':')) bufs.delete(key);
    if (bufs.size > 16) bufs.delete(bufs.keys().next().value);
    bufs.set(k, b); return b;
  }
  // the same loudness for every version and for the original (about -16 dB RMS, peaks kept under 0.98): a louder
  // version always sounds 'better', so without this the comparison is not fair
  function level(b, target = -16) {
    const chs = [...Array(b.numberOfChannels)].map((_, i) => b.getChannelData(i)); let e = 0, n = 0, pk = 0;
    chs.forEach(x => { for (let i = 0; i < x.length; i += 2) { const v = x[i]; e += v * v; n++; const a = Math.abs(v); if (a > pk) pk = a; } });
    const rms = Math.sqrt(e / Math.max(1, n)); if (rms < 1e-5) return b;
    const g = Math.min(Math.pow(10, (target - 20 * Math.log10(rms)) / 20), 0.98 / Math.max(pk, 1e-6));
    chs.forEach(x => { for (let i = 0; i < x.length; i++) x[i] *= g; }); return b;
  }
  const origCache = new Map();
  function origPassage(r, q, range) {
    const k = r.id + ':' + range.join('-'); if (origCache.has(k)) return origCache.get(k);
    const sr = r.buffer.sampleRate, a = Math.max(0, Math.round(Song.beatToSec(q, range[0]) * sr)), z = Math.min(r.buffer.length, Math.round(Song.beatToSec(q, range[1]) * sr));
    const out = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, z - a), sampleRate: sr }); for (let c = 0; c < 2; c++) out.copyToChannel(r.buffer.getChannelData(Math.min(c, r.buffer.numberOfChannels - 1)).slice(a, z), c);
    level(out); if (origCache.size > 4) origCache.delete(origCache.keys().next().value); origCache.set(k, out); return out;
  }
  // A/B: switch between a version and the original passage at the same musical moment (beats, so a different tempo
  // still lines up)
  async function abToggle(v, r, q) {
    if (!v || !v.srcRange) return; const s = st(), onVar = Player.playing && s.playingId === v.id, onOrig = Player.playing && s.playingId === 'ab:' + v.id;
    const t0 = Song.beatToSec(q, v.srcRange[0]), beat = onVar ? Player.pos() * v.bpm / 60 : onOrig ? Song.secToBeat(q, t0 + Player.pos()) - v.srcRange[0] : 0;
    if (onOrig) { const b = await bufferOf(v, p => setStatus(`Rendering ${v.name}`, p)); s.playingId = v.id; Player.play([{ buf: b }], { from: Math.max(0, beat * 60 / v.bpm), onEnd: () => { s.playingId = null; refreshCards(); } }); }
    else { const ob = origPassage(r, q, v.srcRange); s.playingId = 'ab:' + v.id; Player.play([{ buf: ob }], { from: Math.min(ob.duration - 0.05, Math.max(0, Song.beatToSec(q, v.srcRange[0] + beat) - t0)), onEnd: () => { s.playingId = null; refreshCards(); } }); }
    refreshCards();
  }
  // the auto-check on each version: how much of the tune survived
  function keptHtml(x) {
    const r = songOf(x); if (!r || !x.srcRange) return '';
    if (x._kept === undefined) { try { const sl = Song.slice(Song.seq(r), x.srcRange[0], x.srcRange[1]); x._kept = Arranger.melodyKept(x, sl, x.faithful); } catch (e) { x._kept = null; } }
    const k = x._kept; if (k == null) return '';
    return `<span class="vkept ${k >= 80 ? 'ok' : k >= 50 ? 'mid' : 'low'}" title="Share of the original melody notes that still sound in this version">${k >= 80 ? '✓ Melody kept' : k >= 50 ? 'Melody varied' : '⚠ Melody changed a lot'} · ${k}%</span>`;
  }
  // Real audio under the new arrangement: the song's separated stems (drums, bass, vocals, other) for the same
  // passage, time-stretched when the remix tempo differs, mixed into the rendered variation.
  const ORIG = [['drums', 'Drums'], ['bass', 'Bass'], ['vocals', 'Vocals'], ['other', 'Other instruments']];
  const songOf = v => S.refs.find(x => x.id === v.songId) || null;
  async function withOriginal(v, b) {
    const o = v.orig || {}, r = songOf(v); if (!r || !r.stemBufs || !v.srcRange) return b;
    const keys = ORIG.map(([k]) => k).filter(k => o[k] && r.stemBufs[k]); if (!keys.length) return b;
    const q = Song.seq(r), sr = b.sampleRate, t0 = Math.max(0, Song.beatToSec(q, v.srcRange[0])), t1 = Math.min(r.buffer.duration, Song.beatToSec(q, v.srcRange[1]));
    if (t1 <= t0) return b;
    const ctx = new OfflineAudioContext(2, Math.ceil((t1 - t0) * sr), sr), g = ctx.createGain(); g.gain.value = Math.pow(10, (o.vol || 0) / 20); g.connect(ctx.destination);
    keys.forEach(k => { const s = ctx.createBufferSource(); s.buffer = r.stemBufs[k]; s.connect(g); s.start(0, t0, t1 - t0); });
    const mix = await ctx.startRendering(), factor = q.bpm / (v.bpm || q.bpm), bt = Song.beatTimes(q, t0, t1);
    /* a song that drifts in tempo: its own parts are locked beat by beat to the remix's steady beat */
    const [L, R] = bt && TempoWarp.needed(bt) ? await TempoWarp.lock([mix.getChannelData(0).slice(), mix.getChannelData(1).slice()], sr, bt, 60 / (v.bpm || q.bpm)) : Math.abs(factor - 1) < 0.01 ? [mix.getChannelData(0), mix.getChannelData(1)] : await Work.stretch([mix.getChannelData(0).slice(), mix.getChannelData(1).slice()], factor, sr);
    const out = new AudioBuffer({ numberOfChannels: 2, length: Math.max(b.length, L.length), sampleRate: sr }), A = new Float32Array(out.length), B = new Float32Array(out.length);
    A.set(b.getChannelData(0)); B.set(b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0));
    let pk = 0; for (let i = 0; i < L.length; i++) { A[i] += L[i]; B[i] += R[i]; } for (let i = 0; i < A.length; i++) pk = Math.max(pk, Math.abs(A[i]), Math.abs(B[i]));
    if (pk > 0.98) { const k = 0.98 / pk; for (let i = 0; i < A.length; i++) { A[i] *= k; B[i] *= k; } }
    out.copyToChannel(A, 0); out.copyToChannel(B, 1); return out;
  }
  function origHtml(v) {
    const r = songOf(v), o = v.orig || {};
    if (!r || !v.srcRange) return '';
    if (!r.stemBufs) return `<div class="row between" style="background:var(--panel2);border-radius:10px;padding:10px 12px"><span class="small"><b>Use the original recording?</b> <span class="muted">Separate the song into stems on the Song page, then blend the real drums, bass or vocals under this arrangement. The trained separator gives the cleanest stems.</span></span><button id="rxToStems">Separate stems</button></div>`;
    const ln = r.tr && r.tr.lead ? r.tr.lead.name : 'vocals / lead', realOn = o.vocals && v.parts.filter(p => p.role === 'melody').every(p => p.mute);
    return `<div class="row realLead"><button id="rxRealLead" class="${realOn ? 'primary on' : 'primary'}">${realOn ? '✓ ' : ''}Real ${esc(ln.toLowerCase())} + new band</button><span class="small muted">The original ${esc(ln.toLowerCase())} from the recording, with this arrangement playing under it.</span></div>
    <div class="row" style="background:var(--panel2);border-radius:10px;padding:10px 12px"><span class="small"><b>Original recording</b> <span class="muted">${r.stemModel ? '(trained-model stems)' : '(quick-split stems: some bleed)'}</span></span>
      ${ORIG.filter(([k]) => r.stemBufs[k]).map(([k, l]) => `<button data-orig="${k}" class="${o[k] ? 'on' : ''}" aria-pressed="${!!o[k]}">${l}</button>`).join('')}
      <label class="small muted" for="rxOrigVol">Level</label><input type="range" id="rxOrigVol" min="-18" max="6" step="1" value="${o.vol || 0}" style="width:90px"></div>`;
  }
  async function play(v) {
    if (Player.playing && st().playingId === v.id) { Player.stop(); st().playingId = null; play.want = null; refreshCards(); return; }
    // stop whatever is playing straight away, then start this one as soon as its audio exists
    if (Player.playing) Player.stop();
    const want = (play.want = v.id); st().playingId = v.id; refreshCards();
    const cached = bufs.get(v.id + ':' + sig(v)); if (!cached) setStatus(`Rendering ${v.name}`, 0.1);
    const b = cached || await bufferOf(v, p => setStatus(`Rendering ${v.name}`, p)); setStatus(`${v.name} ready`, 1);
    if (play.want !== want) return; // another remix was chosen while this one rendered
    st().playingId = v.id; Player.play([{ buf: b }], { from: 0, onEnd: () => { st().playingId = null; play.want = null; refreshCards(); } }); refreshCards();
  }
  function refreshCards() { document.querySelectorAll('[data-vab]').forEach(b => { const on = Player.playing && st().playingId === 'ab:' + b.dataset.vab; b.textContent = on ? 'Back to the remix' : 'A/B original'; b.classList.toggle('on', on); }); document.querySelectorAll('[data-vplay]').forEach(b => { const sel = st().playingId === b.dataset.vplay, on = Player.playing && sel; b.textContent = on ? 'Stop' : sel && play.want === b.dataset.vplay ? 'Loading…' : 'Play'; b.classList.toggle('on', on); }); const dp = document.getElementById('rxPlay'); if (dp) dp.textContent = Player.playing && st().playingId === st().cur ? 'Stop' : 'Play'; }
  Player.onState(refreshCards);
  function commit() { const s = st(); Hist.commit('remix', { vars: s.vars, cur: s.cur }); }

  // ---------- render ----------
  function render(m) {
    const r = curSong(), s = st();
    if (!r) { m.innerHTML = `<div class="card stack"><h2>No song yet</h2><p class="muted">Add a song on the Song page, then come back to remix it.</p><button class="primary" id="toStudio">Go to Studio</button></div>`; m.querySelector('#toStudio').onclick = () => go('studio'); return; }
    const src = sourceSeq(), q = Song.seq(r), M = q.meter, set = s.set, info = Arranger.readSource(src);
    const bars = [Math.floor(s.range[0] / M) + 1, Math.ceil(s.range[1] / M)], totalBars = Math.ceil(q.lengthBeats / M), whole = s.range[0] <= 0 && s.range[1] >= q.lengthBeats - 1e-6;
    const v = cur();
    m.innerHTML = `<div class="stack">
      <div class="card stack">
        <div class="row between"><h2>Remix Lab</h2><div class="steps hint"><span class="done">Pick the song</span><span class="${s.vars.length ? 'done' : 'now'}">Generate</span><span class="${v ? 'now' : ''}">Preview & edit</span><span>Save it, or clip a part</span></div></div>
        <div class="row">${whole ? `<span>Remixing <b>all of ${esc(q.name)}</b> <span class="small muted">(${totalBars} bars)</span></span><button id="rxPart" class="ghost">Only part of it…</button>` : `<span class="small muted">Remixing <b>${esc(q.name)}</b>, bars</span><input type="number" id="rxA" min="1" max="${totalBars}" value="${bars[0]}"><span>to</span><input type="number" id="rxB" min="1" max="${totalBars}" value="${bars[1]}"><button id="rxAll" class="primary">Whole song (${totalBars} bars)</button>`}<button id="rxPrev">Hear original</button>
          <span class="small muted">${info.melody.length} melody notes · ${info.chords.length} chords · ${Theory.keyName(info.key)} · ${q.bpm} BPM</span></div>
        ${!r.stemBufs && r.source !== 'midi' && r.source !== 'demo' ? `<div class="note info row"><span>The tune is being read from the whole mix. Read it from the voice alone for a far truer melody.</span><button id="rxVoice" ${r.sepP ? 'disabled' : ''}>${r.sepP ? 'Separating…' : 'Separate the vocals'}</button></div>` : r.trBusy ? '<div class="note info">Reading the tune from the voice…</div>' : ''}
        <div class="chips">${info.chords.slice(0, 16).map(c => `<span class="chip">${esc(Theory.chordName(c, info.key))}</span>`).join('')}</div>
      </div>
      <div class="grid2">
        <div class="card stack">
          <div class="seg" role="tablist">${[['vary', 'Generate variations'], ['custom', 'Choose instruments'], ['assign', 'Reassign tracks']].map(([k, l]) => `<button data-mode="${k}" class="${s.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
          ${s.mode === 'vary' ? varyHtml(set, s) : s.mode === 'custom' ? customHtml(s) : assignHtml(src, s)}
        </div>
        <div class="card stack"><h2>Settings</h2>
          <div class="slider ffslider"><label for="rxFresh">How close to the original</label><input type="range" id="rxFresh" min="0" max="100" step="1" value="${set.fresh ?? 0}"><output>${(set.fresh ?? 0) <= 15 ? 'the tune note for note' : (set.fresh ?? 0) < 34 ? 'close to the song' : (set.fresh ?? 0) < 67 ? 'balanced' : 'free and surprising'}</output></div>
          <div class="row"><label class="small muted" for="rxStyle">Style</label><select id="rxStyle">${Arranger.STYLES.map(x => `<option value="${x}" ${x === set.style ? 'selected' : ''}>${x === 'any' ? 'Any style (surprise me)' : x[0].toUpperCase() + x.slice(1)}</option>`).join('')}</select></div>
          <details class="more"${s.moreSet ? ' open' : ''} id="rxMoreSet"><summary><b>Fine-tune</b><span class="small muted">tempo, energy, instruments, seed</span></summary><div class="stack">
          ${slider('preserve', 'Preserve original melody', 0, 100, 1, set.preserve, '%')}
          ${slider('random', 'Instrument randomization', 0, 100, 1, set.random, '%')}
          ${seg('creativity', 'Creativity', ['Conservative', 'Balanced', 'Experimental'], set.creativity)}
          ${seg('complexity', 'Arrangement complexity', ['Beginner', 'Intermediate', 'Advanced'], set.complexity)}
          ${seg('energy', 'Energy', ['Calm', 'Moderate', 'Powerful'], set.energy)}
          <div class="row"><label class="small muted" for="rxBpm">Tempo</label><input type="number" id="rxBpm" min="40" max="240" step="1" value="${Math.round(set.bpm || q.bpm)}"><span class="small muted">BPM</span></div>
          <div class="row"><label class="small muted" for="rxSeed">Seed</label><input type="number" id="rxSeed" value="${set.seed}" style="width:8em"><button id="rxDice" title="New random seed">New seed</button><label class="row small"><input type="checkbox" id="rxSimp" ${set.simplify ? 'checked' : ''}> Simplify harmonies</label></div>
          <p class="small muted hint">The same passage, settings and seed always give the same result, so you can come back to a variation you liked by its seed.</p>
          <label class="row small"><input type="checkbox" id="rxSampled" ${Inst.sampledOn() ? 'checked' : ''}> Recorded instruments <span class="muted">(real piano, strings, guitars and more; each downloads once, about 0.2-2 MB. Off: the built-in synthesized sounds)</span></label></div></details>
        </div>
      </div>
      ${s.vars.length ? `<div class="card stack"><div class="row between"><h2>Variations</h2><span class="small muted">Tap Play to audition. Open one to mix, edit notes and export.</span></div>
        <div class="varcards">${s.vars.slice().sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0)).map(x => `<div class="vcard ${x.id === s.cur ? 'sel' : ''}${x.fav ? ' fav' : ''}"><div class="row between"><b>${esc(x.name)}</b><span class="row"><button class="icon vfav ${x.fav ? 'on' : ''}" data-vfav="${x.id}" aria-label="${x.fav ? 'Remove from favourites' : 'Favourite'}" title="Favourite">${x.fav ? '★' : '☆'}</button><span class="pill mono">seed ${x.seed}</span></span></div><span class="small muted">${esc(x.desc)}</span>${keptHtml(x)}<div class="tracks">${x.parts.map(p => `<span class="chip" style="--c:${p.color}"><i></i>${esc(Inst.info(p.inst).name)}</span>`).join('')}</div><div class="row"><button data-vplay="${x.id}" class="primary">Play</button><button data-vab="${x.id}" title="Switch between this version and the original from the same moment">A/B original</button><button data-vmore="${x.id}" title="Three more versions with the same instruments and settings">More like this</button>${songOf(x) && songOf(x).stemBufs ? `<button data-vvoice="${x.id}" title="This version with the song's own singing on top: wrong notes stand out at once">${st().playingId === 'voice:' + x.id && Player.playing ? '■ Stop' : '▶ With the real voice'}</button>` : ''}<button data-vopen="${x.id}">${x.id === s.cur ? 'Open below' : 'Open'}</button><button data-vsave="${x.id}">Save</button></div></div>`).join('')}</div></div>` : ''}
      ${v ? detailHtml(v) : ''}
    </div>`;
    wire(m, r, src, q);
  }
  const slider = (k, label, min, max, step, val, unit) => `<div class="slider"><label for="rs_${k}">${label}</label><input type="range" id="rs_${k}" data-set="${k}" min="${min}" max="${max}" step="${step}" value="${val}"><output id="ro_${k}">${val}${unit}</output></div>`;
  const seg = (k, label, opts, val) => `<div class="row"><span class="small muted" style="min-width:11em">${label}</span><span class="seg">${opts.map((o, i) => `<button data-seg="${k}" data-v="${i}" class="${val === i ? 'on' : ''}">${o}</button>`).join('')}</span></div>`;
  function varyHtml(set, s) {
    return `<p class="hint muted">Generate several arrangements of the passage at once. Each keeps the recognisable melody, harmony and rhythm, with instruments chosen to suit the style.</p>
      <div class="row"><label class="small muted" for="rxN">How many</label><select id="rxN">${[3, 4, 5, 6, 7, 8].map(n => `<option ${n === s.count ? 'selected' : ''}>${n}</option>`).join('')}</select><button class="primary big" id="rxGen">Generate variations</button></div>
      <div class="small muted hint">Arrangements available: ${Arranger.TEMPLATES.map(t => esc(t.name)).join(' · ')}</div>`;
  }
  function customHtml(s) {
    const fams = [['keys', 'Keys'], ['strings', 'Strings'], ['guitar', 'Guitars & harp'], ['winds', 'Winds & brass'], ['bass', 'Bass'], ['synth', 'Synths & voices'], ['perc-tonal', 'Mallets'], ['drums', 'Percussion']];
    const famOf = I => I.family === 'brass' ? 'winds' : I.family === 'voice' ? 'synth' : I.id === 'harp' ? 'guitar' : I.family;
    return `<p class="hint muted">Pick exactly which instruments play. The arranger gives the melody to the instrument that sings it best, harmony to chordal instruments, the bass line to the lowest, and counter-lines to the rest.</p>
      ${fams.map(([f, l]) => `<div class="stack tight"><h3>${l}</h3><div class="chips">${Inst.LIST.filter(I => famOf(I) === f).map(I => `<button class="chip ${s.insts.includes(I.id) ? 'on' : ''}" data-inst="${I.id}" style="--c:${I.color}"><i></i>${esc(I.name)}</button>`).join('')}</div></div>`).join('')}
      <div class="row"><span class="small">Selected: <b>${s.insts.map(id => esc(Inst.info(id).name)).join(', ') || 'none'}</b></span></div>
      <div class="row"><button class="primary big" id="rxCustom" ${s.insts.length ? '' : 'disabled'}>Arrange for these instruments</button><button id="rxCustomN" ${s.insts.length ? '' : 'disabled'}>Make 3 takes</button></div>`;
  }
  function assignHtml(src, s) {
    const opts = sel => `<option value="keep">Keep (${'original'})</option><option value="remove" ${sel === 'remove' ? 'selected' : ''}>Remove</option>${Inst.LIST.map(I => `<option value="${I.id}" ${sel === I.id ? 'selected' : ''}>${esc(I.name)}</option>`).join('')}`;
    return `<p class="hint muted">Send each original part to a new instrument: bass to cello, vocal melody to violin, guitar chords to piano, drums to percussion or nothing.</p>
      <div class="instlist">${src.parts.map(p => { const a = s.assign[p.id] || (p.role === 'drums' ? 'kit-soft' : p.role === 'melody' ? 'violin' : p.role === 'bass' ? 'cello' : 'piano'); s.assign[p.id] = a; return `<div class="track-row" style="--c:${p.color}"><i></i><span><b>${esc(p.name)}</b> <span class="small muted">${p.notes.length} ${p.role === 'drums' ? 'hits' : 'notes'}</span></span><div class="row"><select data-asg="${p.id}" aria-label="New instrument for ${esc(p.name)}">${opts(a)}</select>${p.role !== 'drums' ? `<select data-oct="${p.id}" aria-label="Octave">${[-2, -1, 0, 1, 2].map(o => `<option value="${o}" ${(s.assign[p.id + ':oct'] || 0) === o ? 'selected' : ''}>${o > 0 ? '+' : ''}${o} oct</option>`).join('')}</select>` : ''}</div></div>`; }).join('')}</div>
      <div class="row"><button class="primary big" id="rxAssign">Apply new instruments</button></div>`;
  }
  function detailHtml(v) {
    const s = st(), ed = s.edit && v.parts.find(p => p.id === s.edit);
    return `<div class="card stack" id="rxDetail">
      <div class="row between"><div class="stack tight"><h3>Open variation</h3><h2>${esc(v.name)} <span class="pill mono">seed ${v.seed}</span></h2></div>
        <div class="row"><button class="primary" id="rxPlay">${Player.playing && s.playingId === v.id ? 'Stop' : 'Play'}</button><button id="rxSaveCur">Save to library</button><button id="rxLearn">Learn on piano</button><button id="rxExplore">Open in Instruments</button><button id="rxDl">Download</button><button id="rxLoop">Game loop</button><button id="rxExport">Export…</button></div></div>
      <div class="row"><button id="rxReroll">New take${(v.locked || []).length ? ` (keeps ${(v.locked || []).length} locked part${(v.locked || []).length > 1 ? 's' : ''})` : ''}</button><span class="small muted">Lock the parts you like, then make a new take of the rest.</span></div>
      ${origHtml(v)}
      <div class="scrollx"><canvas id="rxLanes" style="cursor:crosshair;touch-action:pan-y"></canvas></div>
      ${clipBarHtml(v)}
      <div class="instlist">${v.parts.map(p => `<div class="track-row" style="--c:${p.color}"><i></i><span style="min-width:0"><b>${esc(p.name)}</b> <span class="small muted">${p.notes.length} notes · ${p.role}</span></span>
        <div class="row"><select data-tinst="${p.id}" aria-label="Instrument">${Inst.LIST.filter(I => I.drums === Inst.isDrum(p.inst)).map(I => `<option value="${I.id}" ${I.id === p.inst ? 'selected' : ''}>${esc(I.name)}</option>`).join('')}</select>
        ${Inst.isDrum(p.inst) ? '' : `<button data-toct="${p.id},-1" title="Octave down">−8va</button><button data-toct="${p.id},1" title="Octave up">+8va</button>`}
        <button data-tlock="${p.id}" class="${(v.locked || []).includes(p.id) ? 'on' : ''}" title="Lock: keep this part as it is when you make a new take" aria-label="Lock ${esc(p.name)}">${(v.locked || []).includes(p.id) ? '🔒' : '🔓'}</button><button data-tmute="${p.id}" class="${p.mute ? 'on' : ''}">M</button><button data-tsolo="${p.id}" class="${p.solo ? 'on' : ''}">S</button>
        <input type="range" min="-24" max="6" step="0.5" value="${p.vol}" data-tvol="${p.id}" aria-label="Volume" style="width:90px">
        ${Inst.isDrum(p.inst) ? '' : `<button data-tedit="${p.id}" class="${s.edit === p.id ? 'on' : ''}">Edit notes</button>`}</div></div>`).join('')}</div>
      ${ed ? `<div class="stack"><div class="row between"><h3>Editing: ${esc(ed.name)}</h3>${ed.role === 'melody' && songOf(v) && songOf(v).acapBuf ? '<button id="rxFixVoice" title="Each note is compared with the pitch actually sung at that moment and corrected">Fix notes from the voice</button>' : ''}<span class="small muted">Tap empty space to add a note, tap a note to remove it, drag a note to move it.</span></div><div id="rxRoll"></div></div>` : ''}
    </div>`;
  }
  function wire(m, r, src, q) {
    const s = st(), set = s.set, M = q.meter;
    const setRange = (a, b) => { s.range = [Math.max(0, (a - 1) * M), Math.min(q.lengthBeats, b * M)]; s.range[1] = Math.max(s.range[0] + M, s.range[1]); UI.refresh(); };
    const ra = m.querySelector('#rxA'), rb = m.querySelector('#rxB');
    if (ra) ra.onchange = e => setRange(+e.target.value, +rb.value);
    if (rb) rb.onchange = e => setRange(+ra.value, +e.target.value);
    const rall = m.querySelector('#rxAll'); if (rall) rall.onclick = () => { s.range = [0, q.lengthBeats]; UI.refresh(); };
    const rpart = m.querySelector('#rxPart'); if (rpart) rpart.onclick = () => { s.range = [0, Math.min(q.lengthBeats, M * 8)]; UI.refresh(); };
    m.querySelector('#rxPrev').onclick = () => { const a = Song.beatToSec(q, s.range[0]), b = Song.beatToSec(q, s.range[1]); s.playingId = 'orig'; Player.play([{ buf: r.buffer }], { loop: [Math.max(0, a), Math.min(r.buffer.duration, b)], from: a }); };
    m.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { s.mode = b.dataset.mode; UI.refresh(); });
    m.querySelectorAll('[data-set]').forEach(el => { el.oninput = () => { set[el.dataset.set] = +el.value; if (el.dataset.set === 'preserve') set.faithful = +el.value >= 100; document.getElementById('ro_' + el.dataset.set).textContent = el.value + '%'; }; });
    m.querySelectorAll('[data-seg]').forEach(b => b.onclick = () => { set[b.dataset.seg] = +b.dataset.v; if (b.dataset.seg === 'creativity' && +b.dataset.v > 0) set.faithful = false; UI.refresh(); });
    m.querySelector('#rxStyle').onchange = e => { set.style = e.target.value; };
    const ff = m.querySelector('#rxFresh'); ff.oninput = () => { const x = +ff.value; set.fresh = x; set.preserve = Math.round(100 - x * 0.7); set.random = Math.round(x * 0.8); set.creativity = x < 34 ? 0 : x < 67 ? 1 : 2; set.faithful = x <= 15; ff.nextElementSibling.textContent = x <= 15 ? 'the tune note for note' : x < 34 ? 'close to the song' : x < 67 ? 'balanced' : 'free and surprising'; };
    ff.onchange = () => UI.refresh();
    const ms = m.querySelector('#rxMoreSet'); if (ms) ms.ontoggle = () => { s.moreSet = ms.open; };
    m.querySelectorAll('[data-vfav]').forEach(b => b.onclick = () => { const v = s.vars.find(x => x.id === b.dataset.vfav); v.fav = !v.fav; if (v.fav) v.saved = true; UI.refresh(); });
    m.querySelectorAll('[data-vmore]').forEach(b => b.onclick = () => { const x = s.vars.find(y => y.id === b.dataset.vmore); if (!x) return; const r2 = songOf(x) || r, sl = Song.slice(Song.seq(r2), x.srcRange[0], x.srcRange[1]); sl.name = Song.seq(r2).name; const more = Arranger.moreLike(sl, x, 3); more.forEach(y => { y.bpm = x.bpm; y.songId = x.songId; y.srcRange = x.srcRange.slice(); y.name = x.name + ' · take ' + (more.indexOf(y) + 2); }); const i = s.vars.indexOf(x); s.vars.splice(i + 1, 0, ...more); s.vars = s.vars.slice(0, 16); toast(`Three more like ${esc(x.name)}, just after it.`); UI.refresh(); });
    m.querySelectorAll('[data-vvoice]').forEach(b => b.onclick = async () => { const x = s.vars.find(y => y.id === b.dataset.vvoice); if (!x) return; if (Player.playing && s.playingId === 'voice:' + x.id) { Player.stop(); s.playingId = null; return UI.refresh(); }
      b.textContent = 'Rendering…'; const vv = { ...x, id: x.id + '~voice', orig: { ...(x.orig || {}), vocals: true } }; const buf = await bufferOf(vv, p => setStatus(`Rendering ${x.name} with the voice`, p)); setStatus('Ready', 1); s.playingId = 'voice:' + x.id; await Player.play([{ buf }], { from: 0, onEnd: () => { s.playingId = null; UI.refresh(); } }); UI.refresh(); });
    const rv = m.querySelector('#rxVoice'); if (rv) rv.onclick = async () => { rv.disabled = true; rv.textContent = 'Separating…'; await Sections.studio.ensureStems(r); const want = () => r.tr && !r.tr.fromMidi && r.tr.detail !== 'stems' && /mdx/.test(r.stemModel || ''); for (let i = 0; i < 8 && want() && !r.trBusy; i++) await sleep(500); UI.refresh(); for (let i = 0; i < 900 && r.trBusy; i++) await sleep(500); s._song = null; UI.refresh(); };
    m.querySelectorAll('[data-vab]').forEach(b => b.onclick = () => abToggle(s.vars.find(x => x.id === b.dataset.vab), r, q));
    m.querySelector('#rxBpm').onchange = e => { const v = +e.target.value; set.bpm = v >= 40 && v <= 240 ? v : null; };
    m.querySelector('#rxSeed').onchange = e => { set.seed = Math.max(1, Math.floor(+e.target.value) || 1); };
    m.querySelector('#rxDice').onclick = () => { set.seed = Theory.newSeed(); m.querySelector('#rxSeed').value = set.seed; };
    m.querySelector('#rxSimp').onchange = e => { set.simplify = e.target.checked; };
    m.querySelector('#rxSampled').onchange = e => { Inst.setSampled(e.target.checked); bufs.clear(); toast(e.target.checked ? 'Recorded instruments on.' : 'Synthesized instruments on.'); prerender(s.vars); };
    const settings = () => ({ ...set, bpm: set.bpm || q.bpm });
    const finish = (vars, label) => { commit(); vars.forEach(v => { v.bpm = settings().bpm; v.songId = r.id; v.srcRange = s.range.slice(); }); s.vars = vars.concat(s.vars.filter(x => x.saved)).slice(0, 12); s.cur = vars[0] ? vars[0].id : s.cur; s.edit = null; UI.refresh(); toast(label); prerender(vars); };
    const g = m.querySelector('#rxGen'); if (g) g.onclick = () => { const n = +m.querySelector('#rxN').value; s.count = n; finish(Arranger.variations(src, settings(), n), `${n} variations ready`); };
    m.querySelectorAll('[data-inst]').forEach(b => b.onclick = () => { const id = b.dataset.inst; s.insts = s.insts.includes(id) ? s.insts.filter(x => x !== id) : s.insts.concat(id); UI.refresh(); });
    const c = m.querySelector('#rxCustom'); if (c) c.onclick = () => { const v = Arranger.custom(src, s.insts, settings()); if (v) finish([v], 'Arrangement ready'); };
    const cn = m.querySelector('#rxCustomN'); if (cn) cn.onclick = () => { const vs = [0, 1, 2].map(i => { const v = Arranger.custom(src, s.insts, { ...settings(), seed: (set.seed + i * 101) >>> 0 }); if (v) v.name += ` · take ${i + 1}`; return v; }).filter(Boolean); finish(vs, '3 takes ready'); };
    m.querySelectorAll('[data-asg]').forEach(el => el.onchange = () => { s.assign[el.dataset.asg] = el.value; });
    m.querySelectorAll('[data-oct]').forEach(el => el.onchange = () => { s.assign[el.dataset.oct + ':oct'] = +el.value; });
    const as = m.querySelector('#rxAssign'); if (as) as.onclick = () => { const map = {}; src.parts.forEach(p => { const a = s.assign[p.id]; map[p.id] = a === 'keep' ? p.inst : a; map[p.id + ':oct'] = s.assign[p.id + ':oct'] || 0; }); const v = Arranger.assign(src, map, settings()); if (v) finish([v], 'Instruments reassigned'); else toast('Every part was removed. Keep or reassign at least one.'); };
    m.querySelectorAll('[data-vplay]').forEach(b => b.onclick = () => play(s.vars.find(x => x.id === b.dataset.vplay)));
    m.querySelectorAll('[data-vopen]').forEach(b => b.onclick = () => { s.cur = b.dataset.vopen; s.edit = null; UI.refresh(); setTimeout(() => document.getElementById('rxDetail')?.scrollIntoView({ behavior: 'smooth' }), 50); });
    m.querySelectorAll('[data-vsave]').forEach(b => b.onclick = () => saveVar(s.vars.find(x => x.id === b.dataset.vsave)));
    refreshCards();
    const v = cur(); if (v) wireDetail(m, v);
  }
  function wireDetail(m, v) {
    const s = st(), edit = (f) => { commit(); f(); UI.refresh(); };
    m.querySelector('#rxPlay').onclick = () => play(v);
    m.querySelector('#rxSaveCur').onclick = () => saveVar(v);
    m.querySelector('#rxLearn').onclick = () => go('teacher', { lessonFrom: v });
    m.querySelector('#rxExplore').onclick = () => go('explorer', { exSource: 'remix', exPart: null });
    m.querySelector('#rxExport').onclick = () => exportDialog(v);
    const ts = m.querySelector('#rxToStems'); if (ts) ts.onclick = () => { go('stems'); };
    m.querySelectorAll('[data-orig]').forEach(b => b.onclick = () => edit(() => {
      const k = b.dataset.orig, on = !(v.orig && v.orig[k]); v.orig = { ...(v.orig || {}), [k]: on };
      // the recorded drums replace the arrangement's drums rather than doubling them
      if (k === 'drums') { const dp = v.parts.filter(p => Inst.isDrum(p.inst)); dp.forEach(p => p.mute = on); if (on && dp.length) toast('The arrangement\'s drums are muted; the recorded drums play instead.', 4500); }
    }));
    const ov = m.querySelector('#rxOrigVol'); if (ov) ov.onchange = () => { commit(); v.orig = { ...(v.orig || {}), vol: +ov.value }; };
    const rl = m.querySelector('#rxRealLead'); if (rl) rl.onclick = () => edit(() => { const mel = v.parts.filter(p => p.role === 'melody'), on = !(v.orig && v.orig.vocals && mel.every(p => p.mute)); v.orig = { ...(v.orig || {}), vocals: on }; mel.forEach(p => p.mute = on); v._kept = undefined; if (on) toast('The real lead plays; the arranged melody is muted. Press Play to hear it.', 4500); });
    m.querySelectorAll('[data-tlock]').forEach(b => b.onclick = () => edit(() => { const id = b.dataset.tlock, L = v.locked || (v.locked = []); const i = L.indexOf(id); if (i >= 0) L.splice(i, 1); else L.push(id); }));
    m.querySelector('#rxReroll').onclick = () => { const r = songOf(v); if (!r || !v.srcRange) return; const sl = Song.slice(Song.seq(r), v.srcRange[0], v.srcRange[1]); sl.name = Song.seq(r).name; sl.songId = r.id;
      const nv = Arranger.reroll(v, sl, v.locked || [], Theory.newSeed()); if (!nv) { toast('New takes work on generated variations.'); return; }
      commit(); Object.assign(nv, { bpm: v.bpm, songId: v.songId, srcRange: v.srcRange.slice(), orig: v.orig ? { ...v.orig } : undefined, locked: (v.locked || []).slice() });
      if (nv.orig && nv.orig.vocals) nv.parts.filter(p => p.role === 'melody').forEach(p => p.mute = true);
      s.vars.unshift(nv); s.vars = s.vars.slice(0, 16); s.cur = nv.id; UI.refresh(); toast(`New take ready${(v.locked || []).length ? ', locked parts kept' : ''}.`); };
    m.querySelectorAll('[data-tinst]').forEach(el => el.onchange = () => edit(() => { const p = v.parts.find(x => x.id === el.dataset.tinst), I = Inst.BY[el.value]; p.inst = I.id; p.color = I.color; if (!I.drums) { const [lo, hi] = I.range; p.notes = Theory.fitRange(p.notes, I.comfort[0], I.comfort[1]).map(n => { let q = n.p; while (q < lo) q += 12; while (q > hi) q -= 12; return { ...n, p: q }; }); } }));
    m.querySelectorAll('[data-toct]').forEach(b => b.onclick = () => edit(() => { const [id, d] = b.dataset.toct.split(','), p = v.parts.find(x => x.id === id), I = Inst.info(p.inst); const moved = p.notes.map(n => n.p + 12 * d); if (moved.some(x => x < I.range[0] || x > I.range[1])) toast(`${I.name} can't play that low or high; some notes stay where they were.`); p.notes.forEach(n => { const x = n.p + 12 * d; if (x >= I.range[0] && x <= I.range[1]) n.p = x; }); p.octave = (p.octave || 0) + +d; }));
    m.querySelectorAll('[data-tmute]').forEach(b => b.onclick = () => edit(() => { const p = v.parts.find(x => x.id === b.dataset.tmute); p.mute = !p.mute; }));
    m.querySelectorAll('[data-tsolo]').forEach(b => b.onclick = () => edit(() => { const p = v.parts.find(x => x.id === b.dataset.tsolo); p.solo = !p.solo; }));
    m.querySelectorAll('[data-tvol]').forEach(el => el.onchange = () => { commit(); v.parts.find(x => x.id === el.dataset.tvol).vol = +el.value; });
    m.querySelectorAll('[data-tedit]').forEach(b => b.onclick = () => { s.edit = s.edit === b.dataset.tedit ? null : b.dataset.tedit; UI.refresh(); });
    drawLanes(v); wireClip(m, v);
    const ed = s.edit && v.parts.find(p => p.id === s.edit), host = m.querySelector('#rxRoll');
    const fv = m.querySelector('#rxFixVoice'); if (fv && ed) fv.onclick = () => { const r = songOf(v); commit(); const n = fixFromVoice(v, ed, r); drawLanes(v); UI.refresh(); toast(n ? `Corrected ${n} note${n > 1 ? 's' : ''} to the pitch that is sung.` : 'Every note already matches the voice.', 5000, n ? () => Sections.remix.undo() : null); };
    if (ed && host) PianoRoll.mount(host, { notes: ed.notes, meter: v.meter, len: v.lengthBeats, color: ed.color, key: v.key, inst: ed.inst, onBefore: () => commit(), onChange: () => drawLanes(v), beatOf: t => t * v.bpm / 60 });
  }
  // the sung pitch under each note of a melody part (YIN on the separated vocals); a clear, steady pitch that is a
  // different note replaces it (kept in the part's octave). Returns how many notes changed.
  function fixFromVoice(v, part, r) {
    const q = Song.seq(r), voc = r.acapBuf, sr = voc.sampleRate, x = voc.getChannelData(0), N = 2048; let n = 0;
    part.notes.forEach(note => {
      const t0 = Song.beatToSec(q, v.srcRange[0] + note.b), t1 = t0 + Math.max(0.08, note.l * 60 / v.bpm), hz = [];
      for (let t = t0 + 0.03; t + N / sr < t1 && hz.length < 6; t += 0.05) { const a = Math.round(t * sr); if (a + N > x.length) break; const y = DSP2.yin(x.subarray(a, a + N), sr); if (y.f > 70 && y.f < 1200 && y.conf > 0.8) hz.push(y.f); }
      if (hz.length < 2) return; hz.sort((a, b) => a - b); const midi = Math.round(69 + 12 * Math.log2(hz[hz.length >> 1] / 440)), pc = ((midi % 12) + 12) % 12;
      if (((Math.round(note.p) % 12) + 12) % 12 === pc) return; let p = note.p - (((note.p % 12) + 12) % 12) + pc; if (p - note.p > 6) p -= 12; if (note.p - p > 6) p += 12; note.p = p; n++;
    });
    return n;
  }
  // ---------- clip a part of the finished remix ----------
  const clipOf = v => { const c = st().clip; return c && c.id === v.id ? c : null; };
  const bt = (v, b) => b * 60 / v.bpm, barOf = (v, b) => Math.floor(b / v.meter + 1e-6) + 1;
  function clipBarHtml(v) {
    const c = clipOf(v), D = '<svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
    if (!c) return `<p class="small muted hint" id="rxClipHint">Drag across the parts above to pick some bars of this remix (hold Shift for single beats), then save it as a clip or download it. Or keep all of it with Save to library / Download.</p>`;
    const f = Sections.studio.cut.fmtT;
    return `<div class="row rxclip" id="rxClipBar"><b class="small">Bars ${barOf(v, c.b0)}–${barOf(v, c.b1 - 1e-6)}</b><span class="small muted mono">${f(bt(v, c.b0))} → ${f(bt(v, c.b1))}</span>
      <button id="rxClipPlay">${Player.playing && st().playingId === 'clip:' + v.id ? 'Stop' : 'Play part'}</button><button class="primary" id="rxClipKeep">Save as clip</button><button data-rxcdl="wav">${D}Download</button><button data-rxcdl="mp3">${D}MP3</button><button id="rxClipLoop">Game loop</button><button class="ghost" id="rxClipClear">Clear</button></div>`;
  }
  async function clipAudio(v) { const c = clipOf(v); if (!c) return null; const b = await bufferOf(v, p => setStatus(`Rendering ${v.name}`, p)); setStatus('Ready', 1); return Sections.studio.cut.cutBuf(b, bt(v, c.b0), Math.min(b.duration, bt(v, c.b1))); }
  async function keepRemixClip(v) {
    const c = clipOf(v); if (!c) return;
    const name = await Dialog.prompt('Save clip', `${v.source ? v.source.name + ' · ' : ''}${v.name} · bars ${barOf(v, c.b0)}-${barOf(v, c.b1 - 1e-6)}`, 'Clip name'); if (!name) return;
    const buf = await clipAudio(v); if (!buf) return;
    const parts = v.parts.filter(p => !p.mute).map(p => ({ role: p.role, name: p.name, inst: p.inst, notes: p.notes.filter(n => n.b >= c.b0 - 1e-6 && n.b < c.b1).map(n => ({ b: +(n.b - c.b0).toFixed(4), l: Math.min(n.l, c.b1 - n.b), p: n.p, v: n.v })) }));
    const chords = (v.chords || []).filter(x => x.b < c.b1 && x.b + x.l > c.b0).map(x => ({ ...x, b: Math.max(0, x.b - c.b0), l: Math.min(x.b + x.l, c.b1) - Math.max(x.b, c.b0) }));
    const id = uid('clip'), item = { id, type: 'clip', name, song: v.source ? v.source.name : v.name, bpm: v.bpm, key: v.key, meter: v.meter, beats: +(c.b1 - c.b0).toFixed(4), duration: buf.duration, tracks: ['song'], label: 'remix · ' + v.name, parts, chords, created: Date.now() };
    await Store.putBlob(id, IO.wav(buf)); await Store.putItem(item); S.clipsChanged = Date.now();
    if (typeof Game !== 'undefined') { Game.count('clips'); Game.addXP(15, 'Clip saved'); }
    toast(`Clip saved: ${esc(name)}. It is in My Library → Clips (Download there any time), and Song Builder can put clips together.`, 7000);
  }
  function wireClip(m, v) {
    const cv = m.querySelector('#rxLanes'); if (!cv) return; const s = st();
    const beatAt = x => { const W = cv.clientWidth || 1; return Math.max(0, Math.min(v.lengthBeats, x / W * v.lengthBeats)); };
    let drag = null;
    cv.onpointerdown = e => { drag = { x: e.offsetX, moved: false }; try { cv.setPointerCapture(e.pointerId); } catch (er) { } };
    cv.onpointermove = e => { if (!drag) return; if (Math.abs(e.offsetX - drag.x) > 5) drag.moved = true; if (!drag.moved) return;
      // whole bars (a clip that starts and ends on the bar loops and joins up cleanly); hold Shift for single beats
      const a = beatAt(Math.min(drag.x, e.offsetX)), b = beatAt(Math.max(drag.x, e.offsetX)), u = e.shiftKey ? 1 : v.meter;
      const b0 = Math.max(0, Math.floor(a / u) * u); s.clip = { id: v.id, b0, b1: Math.min(v.lengthBeats, Math.max(b0 + u, Math.ceil(b / u) * u)) }; drawLanes(v); };
    cv.onpointerup = e => { if (!drag) return; const moved = drag.moved; drag = null; if (moved) { UI.refresh(); return; }
      // a tap: hear the remix from there
      const from = bt(v, beatAt(e.offsetX)); bufferOf(v).then(b => { if (Player.playing) Player.stop(); s.playingId = v.id; Player.play([{ buf: b }], { from, onEnd: () => { s.playingId = null; refreshCards(); } }); refreshCards(); }); };
    const cl = m.querySelector('#rxClipClear'); if (cl) cl.onclick = () => { s.clip = null; UI.refresh(); };
    const cp = m.querySelector('#rxClipPlay'); if (cp) cp.onclick = async () => { const c = clipOf(v); if (!c) return; if (Player.playing && s.playingId === 'clip:' + v.id) { Player.stop(); s.playingId = null; UI.refresh(); return; }
      const b = await bufferOf(v, p => setStatus(`Rendering ${v.name}`, p)); setStatus('Ready', 1); if (Player.playing) Player.stop(); s.playingId = 'clip:' + v.id;
      const btn = () => document.getElementById('rxClipPlay');
      Sections.studio.cut.playRange(b, bt(v, c.b0), Math.min(b.duration, bt(v, c.b1)), false, () => { s.playingId = null; if (btn()) btn().textContent = 'Play part'; }); if (btn()) btn().textContent = 'Stop'; };
    const ck = m.querySelector('#rxClipKeep'); if (ck) ck.onclick = () => keepRemixClip(v);
    m.querySelectorAll('[data-rxcdl]').forEach(b => b.onclick = () => Sections.studio.cut.rightsInline(b.parentElement, async () => { const buf = await clipAudio(v); const c = clipOf(v); if (buf) Sections.studio.cut.downloadPart(b, buf, IO.safeName(`${v.source ? v.source.name + ' ' : ''}${v.name} bars ${barOf(v, c.b0)}-${barOf(v, c.b1 - 1e-6)}`), b.dataset.rxcdl); }));
    const dl = m.querySelector('#rxDl'); if (dl) dl.onclick = () => Exporter.arrangement(v, 'wav');
    const gl = m.querySelector('#rxLoop'); if (gl) gl.onclick = async () => { const b = await bufferOf(v, p => setStatus(`Rendering ${v.name}`, p)); setStatus('Ready', 1); GameLoop.open(b, { bpm: v.bpm, meter: v.meter || 4, tail: 2.5, name: `${(v.source && v.source.name) || 'remix'} ${v.name}` }); };
    const gc = m.querySelector('#rxClipLoop'); if (gc) gc.onclick = async () => { const b = await clipAudio(v); if (b) GameLoop.open(b, { bpm: v.bpm, meter: v.meter || 4, name: `${(v.source && v.source.name) || 'remix'} ${v.name} part` }); };
  }
  function drawLanes(v) {
    const cv = document.getElementById('rxLanes'); if (!cv) return;
    const W = Math.max(320, cv.parentElement.clientWidth - 2), LH = 26, H = v.parts.length * LH + 18, c = hiDPI(cv, W, H), len = v.lengthBeats, xb = b => b / len * W;
    c.fillStyle = '#0a0d13'; c.fillRect(0, 0, W, H);
    for (let b = 0; b <= len; b += v.meter) { c.fillStyle = 'rgba(255,255,255,.08)'; c.fillRect(xb(b), 0, 1, H); c.fillStyle = 'rgba(233,237,242,.45)'; c.font = '10px ' + UI.css('--f-mono'); if (xb(v.meter) > 18) c.fillText(b / v.meter + 1, xb(b) + 3, 11); }
    v.parts.forEach((p, i) => { const y0 = 16 + i * LH; if (!p.notes.length) return; const ps = p.notes.map(n => n.p), lo = Math.min(...ps), sp = Math.max(6, Math.max(...ps) - lo); c.fillStyle = p.color; c.globalAlpha = p.mute ? 0.25 : 0.9; p.notes.forEach(n => c.fillRect(xb(n.b), y0 + 3 + (1 - (n.p - lo) / sp) * (LH - 10), Math.max(1.5, xb(n.l) - 0.5), 3)); c.globalAlpha = 1; });
    const cs = clipOf(v); if (cs) { c.fillStyle = 'rgba(111,207,255,.16)'; c.fillRect(xb(cs.b0), 0, xb(cs.b1) - xb(cs.b0), H); c.fillStyle = '#6fcfff'; c.fillRect(xb(cs.b0), 0, 2, H); c.fillRect(xb(cs.b1) - 2, 0, 2, H); }
    const ph = UI.playhead(UI.hostFor(cv), t => st().playingId === v.id || st().playingId === 'clip:' + v.id ? xb(t * v.bpm / 60) : -10, W);
    Player.onFrame(t => { ph(t); if (st().playingId === v.id) setClock(`${Math.floor(t * v.bpm / 60 / v.meter) + 1}.${Math.floor(t * v.bpm / 60 % v.meter) + 1}`); }, 'remix-' + v.id);
  }
  // render in the background so Play is instant
  async function prerender(vars) { for (const v of vars) { if (!st().vars.includes(v)) continue; try { await bufferOf(v); } catch (e) { console.error(e); } await sleep(30); } setStatus('Variations rendered', 1); }
  async function saveVar(v) {
    if (!v) return; const name = await Dialog.prompt('Save remix', `${v.source.name} · ${v.name}`); if (!name) return;
    v.saved = true; const item = { id: v.libId || uid('rmx'), type: 'remix', name, created: Date.now(), arrangement: v, bpm: v.bpm, instruments: v.parts.map(p => Inst.info(p.inst).name) }; v.libId = item.id;
    await Store.putItem(item); toast(`Saved "${esc(name)}" to My Library`);
  }
  function exportDialog(v) {
    Dialog.open(`<h2>Export ${esc(v.name)}</h2><p class="small muted hint">Audio renders at 44.1 kHz. MIDI and MusicXML open in notation apps, DAWs and FL Studio.</p>
      <div class="stack tight">
        <button data-x="wav">Audio · WAV (lossless)</button><button data-x="mp3">Audio · MP3 (192 kbps)</button><button data-x="stems">Each instrument as its own WAV (.zip)</button>
        <button data-x="mid">MIDI (all tracks)</button><button data-x="xml">Sheet music · MusicXML</button><button data-x="pdf">Sheet music · PDF</button><button data-x="proj">Project file (.json, re-openable)</button><button data-x="all">Everything (.zip)</button>
      </div><div class="row" style="justify-content:flex-end"><button id="xClose">Close</button></div>`, sh => {
      sh.querySelector('#xClose').onclick = Dialog.close;
      sh.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => { Dialog.close(); await Exporter.arrangement(v, b.dataset.x); });
    });
  }
  Sections.remix = {
    render, toggle() { const v = cur(); if (v) play(v); else if (Player.playing) Player.stop(); }, save() { const v = cur(); if (v) saveVar(v); else go('library'); },
    history: () => Hist.can('remix'),
    undo() { const s = st(), o = Hist.undo('remix', { vars: s.vars, cur: s.cur }); if (o) { Object.assign(s, o); UI.refresh(); } },
    redo() { const s = st(), o = Hist.redo('remix', { vars: s.vars, cur: s.cur }); if (o) { Object.assign(s, o); UI.refresh(); } },
    state: () => { const s = st(); return { vars: s.vars.slice(0, 8), cur: s.cur, set: s.set, range: s.range, insts: s.insts, assign: s.assign, mode: s.mode }; },
    restore(o) { Object.assign(st(), o); }
  };
  /* the guided maker: n versions of the open song in one style (they also appear in the Remix Lab) */
  function vary(style, n = 3) {
    const r = curSong(), src = sourceSeq(); if (!r || !src) return []; const s = st(), q = Song.seq(r);
    const set = { ...s.set, style: style || 'any', seed: Theory.newSeed(), bpm: q.bpm }; const vars = Arranger.variations(src, set, n);
    vars.forEach(v => { v.bpm = q.bpm; v.songId = r.id; v.srcRange = s.range.slice(); }); s.vars = vars.concat(s.vars.filter(x => x.saved)).slice(0, 12); s.cur = vars[0] ? vars[0].id : s.cur; return vars;
  }
  async function keep(v, name) { v.saved = true; const item = { id: v.libId || uid('rmx'), type: 'remix', name, created: Date.now(), arrangement: v, bpm: v.bpm, instruments: v.parts.map(p => Inst.info(p.inst).name) }; v.libId = item.id; await Store.putItem(item); return item; }
  return { bufferOf, cur, withOriginal, level, vary, keep };
})();

// ---------- shared exporter for arrangements, lessons and parts ----------
const Exporter = {
  async arrangement(v, kind) {
    const base = IO.safeName(`${v.source ? v.source.name : 'SampleAll'}_${v.name}`), seq = { ...v, name: v.name };
    const audio = async () => { setStatus('Rendering audio', 0.1); const b = Remix.level(await Remix.withOriginal(v, await Inst.render(v, { tail: 3, progress: p => setStatus('Rendering audio', p) }))); /* the same sound as when it plays: real parts mixed in, same loudness */ setStatus('Rendered', 1); return b; };
    const sheet = async () => { const pages = Notation.pages(seq, { title: `${v.source ? v.source.name + ' — ' : ''}${v.name}` }); return IO.pdf(pages, v.name); };
    const proj = () => new Blob([JSON.stringify({ app: 'SampleAll', kind: v.level ? 'lesson' : 'arrangement', version: 2, data: v }, null, 1)], { type: 'application/json' });
    try {
      if (['wav', 'mp3', 'stems', 'all'].includes(kind) && v.source && v.source.songId && !(await IO.rightsOK())) return;
      if (kind === 'wav') return IO.save(base + '.wav', IO.wav(await audio()));
      if (kind === 'mp3') { const b = await audio(); setStatus('Encoding MP3', 0.1); try { const mp = await IO.mp3(b, 192, p => setStatus('Encoding MP3', p)); setStatus('MP3 ready', 1); return IO.save(base + '.mp3', mp); } catch (e) { if (!Engine.audioFormat()) throw e; toast('The MP3 encoder could not load here, so this is saved with your browser\'s own compressed format instead.', 6000); const { blob, ext } = await Engine.encode(b, AC(), f => setStatus('Encoding audio', f)); return IO.save(base + '.' + (ext === 'mp4' ? 'm4a' : ext), blob); } }
      if (kind === 'mid') return IO.save(base + '.mid', IO.midiWrite(seq));
      if (kind === 'xml') return IO.save(base + '.musicxml', IO.musicxml(seq, { grand: true }));
      if (kind === 'pdf') { setStatus('Engraving sheet music', 0.4); try { const p = await sheet(); setStatus('PDF ready', 1); return IO.save(base + '.pdf', p); } catch (e) { toast('The PDF writer could not load here, so the sheet music is saved as images instead.', 6000); const pages = Notation.pages(seq, { title: v.name }); const files = await Promise.all(pages.map(async (cv, i) => ({ name: `${base}_page${i + 1}.png`, data: new Uint8Array(await (await new Promise(r2 => cv.toBlob(r2, 'image/png'))).arrayBuffer()) }))); return IO.save(base + '_sheet_music.zip', Engine.zip(files)); } }
      if (kind === 'proj') return IO.save(base + '.sampleall.json', proj());
      if (kind === 'stems' || kind === 'all') {
        const files = [], dir = base + '/';
        for (const [i, p] of v.parts.entries()) { setStatus(`Rendering ${p.name}`, i / v.parts.length); const b = await Inst.render({ ...v, parts: v.parts.map(x => ({ ...x, mute: x !== p, solo: false })) }, { tail: 3 }); files.push({ name: `${dir}stems/${String(i + 1).padStart(2, '0')}_${IO.safeName(p.name)}.wav`, data: new Uint8Array(await IO.wav(b).arrayBuffer()) }); }
        if (kind === 'all') {
          files.push({ name: dir + 'mix.wav', data: new Uint8Array(await IO.wav(await audio()).arrayBuffer()) });
          files.push({ name: dir + 'arrangement.mid', data: new Uint8Array(await IO.midiWrite(seq).arrayBuffer()) });
          files.push({ name: dir + 'score.musicxml', data: new Uint8Array(await IO.musicxml(seq, { grand: true }).arrayBuffer()) });
          try { files.push({ name: dir + 'score.pdf', data: new Uint8Array(await (await sheet()).arrayBuffer()) }); } catch (e) { console.warn('PDF skipped', e); }
          files.push({ name: dir + 'project.sampleall.json', data: new Uint8Array(await proj().arrayBuffer()) });
        }
        setStatus('Export ready', 1); return IO.save(base + (kind === 'all' ? '_project.zip' : '_stems.zip'), Engine.zip(files));
      }
    } catch (e) { console.error(e); toast('Export failed: ' + esc2(e.message || e), 7000); }
  }
};
