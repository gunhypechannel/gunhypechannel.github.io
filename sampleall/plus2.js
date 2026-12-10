// plus2.js - your voice in SampleAll (hum an idea, sing along with a score, record a cover with gentle tuning), an
// automatic DJ mix of your songs, music videos, batch jobs, and backups with a history of what you make.
'use strict';

// ---------- the microphone: sample-accurate capture on the same clock as playback ----------
const Mic = (() => {
  let stream = null, node = null, src = null, chunks = [], on = false, t0 = 0, lastPitch = null, ana = null;
  const WORKLET = `class Cap extends AudioWorkletProcessor { process(inp) { const x = inp[0] && inp[0][0]; if (x) this.port.postMessage({ f: currentFrame, d: x.slice() }); return true; } } registerProcessor('sa-cap', Cap);`;
  async function open() {
    if (stream) return true; const ctx = AC(); await ctx.resume();
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch (e) { toast('The microphone could not be opened: ' + esc(e.message || e) + '. Allow the microphone for SampleAll and try again.', 7000); return false; }
    if (!Mic._mod) { await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))); Mic._mod = 1; }
    src = ctx.createMediaStreamSource(stream); node = new AudioWorkletNode(ctx, 'sa-cap', { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = e => { if (on) chunks.push(e.data); lastPitch = e.data.d; };
    src.connect(node); ana = ctx.createAnalyser(); ana.fftSize = 2048; src.connect(ana); return true;
  }
  function start(atCtxTime) { chunks = []; on = true; t0 = atCtxTime ?? AC().currentTime; }
  function setT0(t) { t0 = t; }
  // the take, with sample 0 at the moment playback started; the time sound takes to reach the speakers and come back
  // through the microphone is taken off (the device reports it; a Sync slider fixes the rest)
  function stop() {
    on = false; const sr = AC().sampleRate, f0 = Math.round(t0 * sr), lat = Math.round(((AC().outputLatency || 0) + (AC().baseLatency || 0) + ((stream && stream.getAudioTracks()[0].getSettings().latency) || 0.01)) * sr);
    const end = chunks.length ? chunks[chunks.length - 1].f + 128 : f0, n = Math.max(1, end - f0 - lat), y = new Float32Array(n);
    chunks.forEach(c => { const o = c.f - f0 - lat; for (let i = 0; i < c.d.length; i++) { const j = o + i; if (j >= 0 && j < n) y[j] = c.d[i]; } });
    chunks = []; const b = new AudioBuffer({ numberOfChannels: 1, length: n, sampleRate: sr }); b.copyToChannel(y, 0); return b;
  }
  function close() { on = false; try { src && src.disconnect(); node && node.disconnect(); } catch (e) { } if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; node = null; src = null; }
  // the sung pitch right now (MIDI, fractional) or null
  function pitchNow() { if (!ana) return null; const x = new Float32Array(2048); ana.getFloatTimeDomainData(x); let e = 0; for (let i = 0; i < x.length; i += 4) e += x[i] * x[i]; if (e / 512 < 1e-5) return null; const y = DSP2.yin(x, AC().sampleRate); return y.f > 70 && y.f < 1100 && y.conf > 0.75 ? 69 + 12 * Math.log2(y.f / 440) : null; }
  return { open, start, setT0, stop, close, pitchNow, get open_() { return !!stream; } };
})();

// a pitch track (MIDI per 20 ms frame, null when unvoiced) of any buffer; yields to keep the page responsive
async function pitchTrack(buf, hop = 0.02, onP) {
  const sr = buf.sampleRate, x = buf.getChannelData(0), N = 2048, n = Math.floor((x.length - N) / (hop * sr)), out = new Array(Math.max(0, n)).fill(null);
  for (let k = 0; k < n; k++) { const a = Math.round(k * hop * sr), w = x.subarray(a, a + N); let e = 0; for (let i = 0; i < N; i += 8) e += w[i] * w[i]; if (e / 256 > 2e-5) { const y = DSP2.yin(w, sr); if (y.f > 70 && y.f < 1100 && y.conf > 0.78) out[k] = 69 + 12 * Math.log2(y.f / 440); } if (k % 400 === 0) { onP && onP(k / n); await sleep(0); } }
  return out;
}

// ---------- hum or sing an idea: it becomes a song you can remix ----------
const Hum = (() => {
  // pitch frames -> notes: steady runs of the same note, at least 80 ms, joined across small wobbles
  function toNotes(track, hop) {
    const med = track.map((v, i) => { const w = track.slice(Math.max(0, i - 2), i + 3).filter(x => x != null).sort((a, b) => a - b); return w.length >= 3 ? w[w.length >> 1] : null; });
    const notes = []; let cur = null;
    med.forEach((v, i) => { if (v == null) { if (cur && i - cur.end > 3) { notes.push(cur); cur = null; } return; } const p = Math.round(v); if (cur && Math.abs(v - cur.p) < 0.65 && i - cur.end <= 3) { cur.end = i; cur.sum += v; cur.n++; } else { if (cur) notes.push(cur); cur = { p, start: i, end: i, sum: v, n: 1 }; } });
    if (cur) notes.push(cur);
    return notes.filter(x => (x.end - x.start + 1) * hop >= 0.08).map(x => ({ p: Math.round(x.sum / x.n), t: x.start * hop, d: (x.end - x.start + 1) * hop }));
  }
  function open() {
    let rec = false, click = null, bpm = 0;
    Dialog.open(`<h2>Hum or sing an idea</h2><p class="small muted">Hum, sing or whistle a tune. SampleAll writes down its notes and opens it as a new song you can remix, turn into game music or build on.</p>
      <div class="row"><label class="small muted" for="hmBpm">Beat</label><select id="hmBpm"><option value="0">No click (I'll keep my own time)</option><option value="80">Click at 80 BPM</option><option value="100" selected>Click at 100 BPM</option><option value="120">Click at 120 BPM</option><option value="140">Click at 140 BPM</option></select></div>
      <button class="primary big" id="hmRec" style="width:100%;min-height:72px;font-size:18px">● Start</button><p class="small mono muted" id="hmInfo">The click counts you in for one bar.</p>
      <div class="row" style="justify-content:flex-end"><button id="hmClose">Cancel</button></div>`, sh => {
      const q = id => sh.querySelector(id), info = q('#hmInfo');
      const stopClick = () => { if (click) { click.forEach(s => { try { s.stop(); } catch (e) { } }); click = null; } };
      q('#hmClose').onclick = () => { stopClick(); if (rec) Mic.stop(); Dialog.close(); };
      q('#hmRec').onclick = async () => {
        if (!rec) {
          if (!(await Mic.open())) return; bpm = +q('#hmBpm').value; const ctx = AC(), now = ctx.currentTime + 0.1, spb = bpm ? 60 / bpm : 0;
          if (bpm) { click = []; for (let k = 0; k < 4 * 64; k++) { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = k % 4 === 0 ? 1500 : 1000; g.gain.setValueAtTime(0, now + k * spb); g.gain.linearRampToValueAtTime(k < 4 ? 0.35 : 0.18, now + k * spb + 0.002); g.gain.exponentialRampToValueAtTime(0.001, now + k * spb + 0.05); o.connect(g).connect(ctx.destination); o.start(now + k * spb); o.stop(now + k * spb + 0.06); click.push(o); } }
          Mic.start(now + (bpm ? 4 * spb : 0)); rec = true; q('#hmRec').textContent = '■ Stop and write it down'; info.textContent = bpm ? 'One bar of clicks, then sing…' : 'Recording… sing now.';
          return;
        }
        stopClick(); rec = false; const take = Mic.stop(); q('#hmRec').disabled = true; q('#hmRec').textContent = 'Listening to it…';
        try { const seq = await toSeq(take, bpm, p => { info.textContent = `Reading the notes ${Math.round(p * 100)}%`; }); if (!seq) { info.textContent = 'No clear notes were heard. Try again a little louder, or closer to the microphone.'; q('#hmRec').disabled = false; q('#hmRec').textContent = '● Start'; return; }
          const n = seq.parts[0].notes.length; Dialog.close(); const name = `My idea ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.mid`;
          await importFiles([new File([IO.midiWrite({ ...seq, name })], name, { type: 'audio/midi' })]); toast(`Your idea: ${n} notes at ${seq.bpm} BPM in ${esc(Theory.keyName(seq.key))}. It is open now: try Remix it or Game music.`, 7000);
        } catch (e) { console.error(e); info.textContent = 'That did not work: ' + (e.message || e); q('#hmRec').disabled = false; q('#hmRec').textContent = '● Start'; }
      };
    });
  }
  async function toSeq(take, bpm, onP) {
    const hop = 0.01, tr = await pitchTrack(take, hop, onP), ns = toNotes(tr, hop); if (ns.length < 2) return null;
    // tempo: the click's, or from the gaps between note starts (folded into 70-140 BPM)
    if (!bpm) { const iois = ns.slice(1).map((x, i) => x.t - ns[i].t).filter(d => d > 0.12 && d < 1.6).sort((a, b) => a - b); let beat = iois.length ? iois[iois.length >> 1] : 0.6; while (60 / beat < 70) beat /= 2; while (60 / beat > 140) beat *= 2; bpm = Math.round(60 / beat); }
    const spb = 60 / bpm, t0 = bpm && ns[0].t < spb * 4 ? 0 : Math.floor(ns[0].t / spb) * spb, q8 = x => Math.max(0, Math.round(x * 2) / 2);
    let notes = ns.map(x => ({ p: x.p, b: q8((x.t - t0) / spb), l: Math.max(0.5, q8(x.d / spb)), v: 0.8 }));
    notes = notes.filter((x, i) => !notes.slice(0, i).some(y => y.b === x.b)); notes.forEach((x, i) => { const nx = notes[i + 1]; if (nx && x.b + x.l > nx.b) x.l = Math.max(0.5, nx.b - x.b); });
    // the key: the major or minor scale that holds the most of the sung notes, weighted by length
    let best = { tonic: 0, mode: 'major' }, bs = -1; for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor']) { const sc = (mode === 'major' ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10]).map(d => (d + t) % 12); let v = 0; notes.forEach(x => { if (sc.includes(((x.p % 12) + 12) % 12)) v += x.l; if (((x.p - t) % 12 + 12) % 12 === 0) v += x.l * 0.3; }); const last = notes[notes.length - 1]; if (((last.p - t) % 12 + 12) % 12 === 0) v += 1; if (v > bs) { bs = v; best = { tonic: t, mode }; } }
    const len = Math.ceil((notes[notes.length - 1].b + notes[notes.length - 1].l) / 4) * 4;
    return { bpm, meter: 4, key: best, lengthBeats: len, parts: [{ id: 'melody', role: 'melody', name: 'Melody', inst: 'piano', notes }] };
  }
  return { open, toSeq, toNotes };
})();

// ---------- Sing: karaoke with a score, and covers with gentle tuning ----------
(() => {
  const st = () => S.sing || (S.sing = { song: null, guide: null, busy: null, run: null, take: null, mix: { voc: 1, verb: 0.25, tune: 0.5, sync: 0, bv: false }, best: {} });
  const rer = () => { if (S.section === 'sing') UI.refresh(); };
  const songs = () => S.refs.filter(r => r.analysis && r.buffer && r.source !== 'clip' && r.source !== 'midi');
  const lines = r => { const d = Sections.lyrics && Sections.lyrics.dataFor ? Sections.lyrics.dataFor(r) : null; return d && d.lines ? d.lines.map(l => ({ t: l.t ?? l.lt, end: l.end, text: l.text || (l.words || []).map(w => w.w || w.word || w.text || '').join(' ').trim() })).filter(l => l.t != null && l.text) : []; };
  async function prepare(r) {
    const s = st(); s.busy = 'Separating the vocals (once per song)'; rer(); await Sections.studio.ensureStems(r); if (!r.acapBuf) { s.busy = null; return rer(); }
    s.busy = 'Reading the melody the singer sings'; rer(); s.guide = { id: r.id, track: await pitchTrack(r.acapBuf, 0.02, p => { const el = document.getElementById('sgBusy'); if (el) el.textContent = `Reading the melody the singer sings · ${Math.round(p * 100)}%`; }) }; s.busy = null; rer();
  }
  // ---- the live run ----
  function startRun(m, r, record) {
    const s = st(), ctx = AC(), bed = s.mix.bv && Sections.studio.instBV ? Sections.studio.instBV(r) : r.instBuf, cv = m.querySelector('#sgCv'); if (!bed || !s.guide) return;
    const run = s.run = { hits: 0, tot: 0, path: [], record, raf: 0, start: 0 };
    if (record) Mic.start(ctx.currentTime); Player.play([{ buf: bed }], { from: 0, onEnd: () => endRun(m, r) });
    const draw = () => {
      if (s.run !== run) return; const t = Player.pos(); /* the moment the music really started, on the audio clock: the take is lined up to it */ if (record && !run.synced && t > 0.1) { run.synced = true; Mic.setT0(ctx.currentTime - t); } const  c = cv.getContext('2d'), W = cv.width = cv.clientWidth * devicePixelRatio, H = cv.height = cv.clientHeight * devicePixelRatio, span = 6, x = tt => (tt - t + 1.5) / span * W;
      c.clearRect(0, 0, W, H); const g = s.guide.track, hop = 0.02, k0 = Math.max(0, Math.floor((t - 1.5) / hop)), k1 = Math.min(g.length, Math.ceil((t + span) / hop));
      const vals = g.slice(k0, k1).filter(v => v != null), mid = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 60, y = p => H / 2 - (p - mid) * H / 26;
      c.fillStyle = 'rgba(155,140,255,.45)'; for (let k = k0; k < k1; k++) if (g[k] != null) c.fillRect(x(k * hop), y(g[k]) - 4 * devicePixelRatio, Math.ceil(W / span * hop) + 1, 8 * devicePixelRatio);
      // the voice: folded to the guide's octave, so a lower or higher voice still scores
      const now = Mic.pitchNow(), gk = g[Math.round(t / hop)];
      if (now != null) { let p = now; if (gk != null) { while (p - gk > 6) p -= 12; while (gk - p > 6) p += 12; } run.path.push({ t, p, hit: gk != null && Math.abs(p - gk) < 0.5 }); }
      if (gk != null) { run.tot++; const last = run.path[run.path.length - 1]; if (last && last.t === t && last.hit) run.hits++; }
      run.path = run.path.filter(q => q.t > t - 1.6); c.lineWidth = 3 * devicePixelRatio; c.beginPath(); run.path.forEach((q, i) => { const X = x(q.t), Y = y(q.p); if (i) c.lineTo(X, Y); else c.moveTo(X, Y); }); c.strokeStyle = '#5fd39a'; c.stroke();
      c.fillStyle = 'rgba(255,255,255,.7)'; c.fillRect(x(t), 0, 2 * devicePixelRatio, H);
      const L = lines(r), cur = L.findIndex(l => t >= l.t - 0.2 && t < (l.end ?? l.t + 4)), ly = m.querySelector('#sgLy');
      if (ly) { const a = L[cur], b = L[cur >= 0 ? cur + 1 : L.findIndex(l => l.t > t)]; ly.innerHTML = `<b>${esc(a ? a.text : '')}</b><span>${esc(b ? b.text : '')}</span>`; }
      const sc = m.querySelector('#sgScore'); if (sc) sc.textContent = run.tot > 20 ? `${Math.round(run.hits / run.tot * 100)}% on pitch` : '';
      run.raf = requestAnimationFrame(draw);
    };
    run.raf = requestAnimationFrame(draw); rer2(m);
  }
  function endRun(m, r) {
    const s = st(), run = s.run; if (!run) return; cancelAnimationFrame(run.raf); s.run = null; if (Player.playing) Player.stop();
    const score = run.tot > 20 ? Math.round(run.hits / run.tot * 100) : null; if (score != null) { s.best[r.id] = Math.max(s.best[r.id] || 0, score); if (typeof Game !== 'undefined') Game.addXP(Math.round(score / 10), 'Singing'); }
    s.last = score; if (run.record) { s.take = { buf: Mic.stop(), song: r.id }; s.mixed = null; }
    rer();
  }
  const rer2 = m => { const b = m.querySelector('#sgGo'), c = m.querySelector('#sgRec'); if (b) b.textContent = '■ Stop'; if (c) c.disabled = true; };

  // ---- gentle tuning: each moment is moved toward the note the singer meant (the guide's, or the nearest in the key) ----
  async function tune(buf, r, amount) {
    if (amount <= 0) return buf;
    const sr = buf.sampleRate, hop = 0.01, tr = await pitchTrack(buf, hop), g = st().guide && st().guide.track, q = Song.seq(r), sc = (q.key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map(d => (d + q.key.tonic) % 12);
    // correction in semitones per frame, smoothed so the voice glides rather than jumps
    const corr = tr.map((p, k) => { if (p == null) return 0; let target = null; const gk = g && g[Math.round(k * hop / 0.02)]; if (gk != null) { let t2 = gk; while (t2 - p > 6) t2 -= 12; while (p - t2 > 6) t2 += 12; if (Math.abs(t2 - p) < 1) target = t2; } if (target == null) { let bd = 9; for (let o = -1; o <= 1; o++) for (const pc of sc) { const cand = Math.floor(p / 12) * 12 + pc + o * 12; if (Math.abs(cand - p) < Math.abs(bd)) bd = cand - p; } target = p + bd; } return (target - p) * amount; });
    const sm = corr.map((_, k) => { let a = 0, n = 0; for (let j = Math.max(0, k - 3); j <= Math.min(corr.length - 1, k + 3); j++) { a += corr[j]; n++; } return a / n; });
    // pitch by time-varying resampling, then timing put back with a time-warp (pitch kept): one pass each, no joins
    const x = buf.getChannelData(0), ratio = i => Math.pow(2, (sm[Math.min(sm.length - 1, Math.floor(i / sr / hop))] || 0) / 12); let pos = 0;
    // resample: read the input faster where the pitch should rise
    const y = new Float32Array(Math.ceil(x.length * 1.2)); let w = 0; const marks = [[0, 0]];
    for (pos = 0; pos < x.length - 1 && w < y.length; w++) { const k = pos | 0, f = pos - k; y[w] = x[k] + (x[k + 1] - x[k]) * f; pos += ratio(k); if (w % Math.round(sr * hop) === 0) marks.push([k, w]); }
    const res = y.subarray(0, w), A = marks.map(([inS, outS]) => [inS, outS]); A.push([x.length, w]);
    const back = await Work.warp([res.slice(), res.slice()], A, sr), b = new AudioBuffer({ numberOfChannels: 1, length: back[0].length, sampleRate: sr }); b.copyToChannel(back[0], 0); return b;
  }
  async function mixTake(r) {
    const s = st(), t = s.take, bed = s.mix.bv && Sections.studio.instBV ? Sections.studio.instBV(r) : r.instBuf; if (!t || !bed) return null;
    const v = await tune(t.buf, r, s.mix.tune), sr = bed.sampleRate, ctx = new OfflineAudioContext(2, bed.length, sr);
    const b = ctx.createBufferSource(); b.buffer = bed; b.connect(ctx.destination); b.start(0);
    const vs = ctx.createBufferSource(); vs.buffer = v; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90; const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -22; comp.ratio.value = 3.5; comp.attack.value = 0.008; comp.release.value = 0.15;
    const g = ctx.createGain(); g.gain.value = s.mix.voc * 1.4; vs.connect(hp).connect(comp).connect(g).connect(ctx.destination);
    if (s.mix.verb > 0) { const cv = ctx.createConvolver(); cv.buffer = Inst.ir ? Inst.ir(ctx, 2.2) : null; if (cv.buffer) { const wg = ctx.createGain(); wg.gain.value = s.mix.verb; g.connect(cv).connect(wg).connect(ctx.destination); } }
    vs.start(Math.max(0, s.mix.sync / 1000), Math.max(0, -s.mix.sync / 1000));
    return Remix.level(await ctx.startRendering());
  }

  function render(m) {
    const s = st(), list = songs(); if (!s.song || !S.refs.some(x => x.id === s.song)) s.song = (curSong() && curSong().source !== 'midi' ? curSong() : list[0] || {}).id || null;
    const r = S.refs.find(x => x.id === s.song), ready = r && r.instBuf && s.guide && s.guide.id === r.id, L = r ? lines(r) : [];
    m.innerHTML = `<div class="stack"><div class="card stack"><div class="row between"><h2>Sing</h2>${r && s.best[r.id] ? `<span class="pill">Best ${s.best[r.id]}%</span>` : ''}</div>
      <p class="small muted hint">Sing along to the instrumental: the purple line is the melody the singer sings, green is you. Your voice is matched in any octave. Record a take to make your own cover, with gentle tuning, a little reverb and the mix done for you. Use headphones so the music doesn't go into the microphone.</p>
      ${list.length ? `<div class="row"><select id="sgSong">${list.map(x => `<option value="${x.id}" ${x.id === s.song ? 'selected' : ''}>${esc(x.name.replace(/\.[^.]+$/, ''))}</option>`).join('')}</select>${r && !L.length ? '<button class="ghost" id="sgLyr">Find the lyrics</button>' : ''}</div>` : '<div class="row"><label class="btn primary" for="addIn">Add a song</label></div>'}
      ${s.busy ? `<div class="note info" id="sgBusy">${esc(s.busy)}</div>` : r && !ready ? '<div class="row"><button class="primary" id="sgPrep">Get it ready to sing</button><span class="small muted">Separates the vocals and reads the melody, once per song.</span></div>' : ''}
      ${ready ? `<canvas id="sgCv" class="sg-cv"></canvas><div class="sg-ly" id="sgLy">${L.length ? '' : '<span class="small muted">No lyrics yet: Find the lyrics shows them here.</span>'}</div>
        <div class="row"><button class="primary" id="sgGo">${s.run ? '■ Stop' : '▶ Sing along'}</button><button id="sgRec" ${s.run ? 'disabled' : ''}>● Record a cover</button><label class="chk"><input type="checkbox" id="sgBV" ${s.mix.bv ? 'checked' : ''}> Keep backing vocals</label><span class="mono" id="sgScore">${s.last != null ? `Last: ${s.last}% on pitch` : ''}</span></div>` : ''}
    </div>
    ${s.take && r && s.take.song === r.id ? `<div class="card stack"><h3>Your take</h3>
      ${sl('voc', 'Your voice', 0, 2, 0.05, s.mix.voc, x => Math.round(x * 100) + '%')}${sl('tune', 'Tuning', 0, 1, 0.05, s.mix.tune, x => x === 0 ? 'off (as sung)' : x < 0.4 ? 'light' : x < 0.8 ? 'gentle' : 'strong')}${sl('verb', 'Reverb', 0, 0.8, 0.05, s.mix.verb, x => Math.round(x * 100) + '%')}${sl('sync', 'Sync', -200, 200, 5, s.mix.sync, x => (x > 0 ? '+' : '') + x + ' ms')}
      <div class="row"><button class="primary" id="sgMix">${s.mixed ? '↻ Mix again' : 'Mix it'}</button>${s.mixed ? `<button id="sgPlay">${s.playing ? '■ Stop' : '▶ Play the cover'}</button><button id="sgWav">WAV</button><button id="sgMp3">MP3</button><button id="sgKeep">Keep in my library</button><button id="sgVid">Video</button>` : ''}<button class="ghost" id="sgDrop">Throw it away</button></div></div>` : ''}</div>`;
    wire(m, r);
  }
  const sl = (k, label, a, b, step, v, f) => `<div class="slider"><label for="sg_${k}">${label}</label><input type="range" id="sg_${k}" data-sgm="${k}" min="${a}" max="${b}" step="${step}" value="${v}"><output>${f(v)}</output></div>`;
  const FMT = { voc: x => Math.round(x * 100) + '%', tune: x => x === 0 ? 'off (as sung)' : x < 0.4 ? 'light' : x < 0.8 ? 'gentle' : 'strong', verb: x => Math.round(x * 100) + '%', sync: x => (x > 0 ? '+' : '') + x + ' ms' };
  function wire(m, r) {
    const s = st(), $ = q => m.querySelector(q);
    if ($('#sgSong')) $('#sgSong').onchange = e => { s.song = e.target.value; s.guide = null; s.take = null; activate(S.refs.find(x => x.id === s.song)); rer(); };
    if ($('#sgPrep')) $('#sgPrep').onclick = () => prepare(r);
    if ($('#sgLyr')) $('#sgLyr').onclick = () => go('lyrics');
    if ($('#sgBV')) $('#sgBV').onchange = e => { s.mix.bv = e.target.checked; };
    if ($('#sgGo')) $('#sgGo').onclick = async () => { if (s.run) return endRun(m, r); await Mic.open(); startRun(m, r, false); };
    if ($('#sgRec')) $('#sgRec').onclick = async () => { if (!(await Mic.open())) return; startRun(m, r, true); };
    m.querySelectorAll('[data-sgm]').forEach(i => i.oninput = () => { s.mix[i.dataset.sgm] = +i.value; i.nextElementSibling.textContent = FMT[i.dataset.sgm](+i.value); s.mixed = null; });
    if ($('#sgMix')) $('#sgMix').onclick = async e => { e.target.disabled = true; e.target.textContent = 'Mixing…'; try { s.mixed = await mixTake(r); } catch (er) { console.error(er); toast('The mix did not work: ' + esc(er.message || er)); } rer(); };
    if ($('#sgPlay')) $('#sgPlay').onclick = () => { if (s.playing) { Player.stop(); s.playing = false; return rer(); } s.playing = true; Player.play([{ buf: s.mixed }], { from: 0, onEnd: () => { s.playing = false; rer(); } }); rer(); };
    const nm = () => IO.safeName(r.name.replace(/\.[^.]+$/, '') + ' (my cover)');
    if ($('#sgWav')) $('#sgWav').onclick = () => IO.save(nm() + '.wav', IO.wav(s.mixed));
    if ($('#sgMp3')) $('#sgMp3').onclick = async e => { e.target.disabled = true; IO.save(nm() + '.mp3', await IO.mp3(s.mixed, 192)); e.target.disabled = false; };
    if ($('#sgKeep')) $('#sgKeep').onclick = async e => { const id = uid('clip'); await Store.putBlob(id, IO.wav(s.mixed)); await Store.putItem({ id, type: 'clip', name: nm().replace(/_/g, ' '), song: r.name, duration: s.mixed.duration, bpm: Song.seq(r).bpm, key: Song.seq(r).key, beats: Song.seq(r).lengthBeats, created: Date.now() }); e.target.textContent = '✓ Kept'; e.target.disabled = true; toast('Kept in My Library (Clips).'); };
    if ($('#sgVid')) $('#sgVid').onclick = () => Video.open(s.mixed, { title: r.name.replace(/\.[^.]+$/, ''), artist: 'My cover', lines: lines(r) });
    if ($('#sgDrop')) $('#sgDrop').onclick = () => { s.take = null; s.mixed = null; rer(); };
  }
  Sections.sing = { render, history: () => ({ undo: false, redo: false }), save: () => { const b = document.getElementById('sgWav'); if (b) b.click(); }, toggle() { const b = document.getElementById('sgGo'); if (b) b.click(); }, leave() { const s = st(); if (s.run) { cancelAnimationFrame(s.run.raf); s.run = null; Player.stop(); } }, _tune: tune };
})();

// ---------- Auto DJ: songs in a good order, blended on the beat ----------
const DJ = (() => {
  const camelot = k => { const n = k.mode === 'minor' ? ((k.tonic * 7 + 8 * 7 - 9 * 7) % 12 + 12) % 12 : ((k.tonic * 7) % 12 + 12) % 12; return { n, m: k.mode }; };
  const keyCost = (a, b) => { const A = camelot(a), B = camelot(b), d = Math.min((A.n - B.n + 12) % 12, (B.n - A.n + 12) % 12); return A.m === B.m ? d : d + 0.5; };
  async function loadOne(it) { const blob = await Store.getBlob(it.id); if (!blob) return null; const buf = await AC().decodeAudioData(await blob.arrayBuffer()); const a = await Work.analyze('dj_' + it.id, buf, () => {}); const q = { bpm: a.grid.bpm, offset: a.grid.offset, tm: a.grid.tm || null, meter: 4, key: a.key ? { tonic: a.key.tonic, mode: a.key.mode } : { tonic: 0, mode: 'major' } }; return { it, buf, q }; }
  function order(list) { if (list.length < 3) return list; const out = [list[0]], rest = list.slice(1); while (rest.length) { const a = out[out.length - 1]; rest.sort((x, y) => (keyCost(a.q.key, x.q.key) + Math.abs(x.q.bpm - a.q.bpm) / 8) - (keyCost(a.q.key, y.q.key) + Math.abs(y.q.bpm - a.q.bpm) / 8)); out.push(rest.shift()); } return out; }
  // each song from bar `from` for `bars` bars (its best stretch, or all of it); 16 beats of overlap between songs, the
  // next song warped so its beats sit on the last song's beats while they overlap, then easing to its own tempo
  async function make(items, o = {}, onP) {
    const loaded = []; for (let i = 0; i < items.length; i++) { onP && onP(`Listening to ${items[i].name}`, i / items.length * 0.4); const x = await loadOne(items[i]); if (x) loaded.push(x); }
    const seqd = o.keepOrder ? loaded : order(loaded), sr = 44100, OV = 16, segs = [];
    for (const x of seqd) { const M = 4, bars = Math.floor(Song.secToBeat(x.q, x.buf.duration) / M), len = o.bars ? Math.min(bars, o.bars) : bars, from = o.bars ? GameLoop.bestBars(x.buf, x.q.bpm, M, len, Song.beatToSec(x.q, 0)) : 0; segs.push({ x, b0: from * M, b1: (from + len) * M }); }
    let tl = 0; const plan = [];
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i], q = g.x.q, prev = plan[i - 1];
      const t0 = Song.beatToSec(q, g.b0), t1 = Math.min(g.x.buf.duration, Song.beatToSec(q, g.b1) + (i === segs.length - 1 ? 3 : Song.beatToSec(q, g.b1 + 0) - Song.beatToSec(q, g.b1 - 0)));
      let startAt = 0, buf = g.x.buf, cutFrom = t0, cutTo = t1, delta = 0, ovEnd = 0;
      if (prev) {
        // where the previous song's last 16 beats start on the mix timeline, and the beat times there
        const pq = prev.g.x.q, pBeat = j => prev.at + (Song.beatToSec(pq, prev.g.b1 - OV + j) - prev.cut0) + prev.delta, pStart = pBeat(0);
        startAt = pStart;
        // warp the incoming song: its beats j=0..16 onto the previous song's beats, then 16 beats easing to its own tempo
        const chs = [0, 1].map(c => g.x.buf.getChannelData(Math.min(c, g.x.buf.numberOfChannels - 1)).slice(Math.round(t0 * g.x.buf.sampleRate), Math.round(t1 * g.x.buf.sampleRate))), bsr = g.x.buf.sampleRate, inB = j => Song.beatToSec(q, g.b0 + j) - t0;
        const A = [[0, 0]]; let outT = 0, jl = 0; const spbP = (pBeat(OV) - pBeat(0)) / OV;
        for (let j = 1; j <= Math.min(g.b1 - g.b0, OV * 2); j++) { const f = j <= OV ? 0 : (j - OV) / OV; outT = j <= OV ? pBeat(j) - pStart : outT + spbP * (1 - f) + (inB(j) - inB(j - 1)) * f; A.push([outT * bsr, inB(j) * bsr]); jl = j; }
        delta = outT - inB(jl); ovEnd = pBeat(OV);
        const lastIn = chs[0].length, lastA = A[A.length - 1]; A.push([lastA[0] + (lastIn - lastA[1]), lastIn]);
        const w = await Work.warp(chs, A, bsr); buf = new AudioBuffer({ numberOfChannels: 2, length: w[0].length, sampleRate: bsr }); buf.copyToChannel(w[0], 0); buf.copyToChannel(w[1], 1); cutFrom = 0; cutTo = buf.duration;
      }
      plan.push({ g, at: startAt, buf, cut0: t0, from: cutFrom, to: cutTo, delta, ovEnd });
      plan[i].end = startAt + (cutTo - cutFrom); tl = plan[i].end; onP && onP('Blending', 0.4 + 0.4 * i / segs.length);
    }
    const ctx = new OfflineAudioContext(2, Math.ceil(tl * sr) + sr, sr), master = ctx.createGain(); master.connect(ctx.destination);
    plan.forEach((p, i) => {
      const s = ctx.createBufferSource(); s.buffer = p.buf; const gn = ctx.createGain(), hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 10; s.connect(hp).connect(gn).connect(master);
      const nx = plan[i + 1];
      if (i > 0) { const a = p.at, z = p.ovEnd; gn.gain.setValueAtTime(0.0001, a); gn.gain.linearRampToValueAtTime(1, a + (z - a) * 0.5); hp.frequency.setValueAtTime(220, a); hp.frequency.setValueAtTime(220, a + (z - a) * 0.5); hp.frequency.exponentialRampToValueAtTime(10, a + (z - a) * 0.55); }
      if (nx) { const a = nx.at, z = nx.ovEnd; gn.gain.setValueAtTime(1, a + (z - a) * 0.5); gn.gain.linearRampToValueAtTime(0.0001, z); }
      s.start(p.at, p.from, p.to - p.from);
    });
    onP && onP('Rendering the mix', 0.85); const out = Remix.level(await ctx.startRendering());
    const list = plan.map(p => ({ name: p.g.x.it.name.replace(/\.[^.]+$/, ''), at: p.at, bpm: Math.round(p.g.x.q.bpm), key: Theory.keyName(p.g.x.q.key) }));
    return { buf: out, list };
  }
  function open() {
    let res = null, playing = false;
    Store.listItems('song').then(items => {
      Dialog.open(`<h2>Auto DJ mix</h2><p class="small muted">Tick the songs. SampleAll orders them so keys and tempos flow, and blends each into the next on the beat (the bass of the next song comes in half-way through the blend).</p>
        <div class="dj-list">${items.map(it => `<label class="chk"><input type="checkbox" data-dj="${it.id}"> ${esc(it.name.replace(/\.[^.]+$/, ''))} <span class="small muted">${fmtSec(it.duration || 0)}</span></label>`).join('') || '<p class="muted">Your library has no songs yet.</p>'}</div>
        <div class="row"><label class="small muted" for="djLen">Each song</label><select id="djLen"><option value="16">Its best 16 bars</option><option value="32" selected>Its best 32 bars</option><option value="0">All of it</option></select><label class="chk"><input type="checkbox" id="djKeep"> Keep my order</label></div>
        <div class="row"><button class="primary" id="djGo">Make the mix</button><span class="small muted" id="djInfo"></span></div><div id="djRes"></div>
        <div class="row" style="justify-content:flex-end"><button id="djClose">Close</button></div>`, sh => {
        const q = x => sh.querySelector(x);
        q('#djClose').onclick = () => { if (playing) Player.stop(); Dialog.close(); };
        q('#djGo').onclick = async () => {
          const ids = [...sh.querySelectorAll('[data-dj]:checked')].map(c => c.dataset.dj), pick = items.filter(it => ids.includes(it.id)); if (pick.length < 2) return toast('Tick at least two songs.');
          q('#djGo').disabled = true; try { res = await make(pick, { bars: +q('#djLen').value || 0, keepOrder: q('#djKeep').checked }, (msg, p) => { q('#djInfo').textContent = `${msg} · ${Math.round(p * 100)}%`; }); } catch (e) { console.error(e); toast('The mix did not work: ' + esc(e.message || e), 6000); q('#djGo').disabled = false; return; }
          q('#djGo').disabled = false; q('#djInfo').textContent = `${fmtSec(res.buf.duration)} · ${res.list.length} songs`;
          q('#djRes').innerHTML = `<ol class="dj-tl">${res.list.map(x => `<li><span class="mono">${fmtSec(x.at)}</span> ${esc(x.name)} <span class="small muted">${x.bpm} BPM · ${esc(x.key)}</span></li>`).join('')}</ol><div class="row"><button id="djPlay">▶ Play</button><button id="djWav">WAV</button><button id="djMp3">MP3</button><button id="djTxt">Track list</button><button id="djVid">Video</button></div>`;
          q('#djPlay').onclick = () => { if (playing) { Player.stop(); playing = false; q('#djPlay').textContent = '▶ Play'; return; } playing = true; Player.play([{ buf: res.buf }], { from: 0, onEnd: () => { playing = false; } }); q('#djPlay').textContent = '■ Stop'; };
          q('#djVid').onclick = () => { const b = res.buf; Dialog.close(); Video.open(b, { title: 'SampleAll DJ mix', artist: res.list.map(x => x.name).slice(0, 3).join(' · '), lines: res.list.map((x, i) => ({ t: x.at + 2, end: x.at + 10, text: x.name })) }); };
          q('#djWav').onclick = () => IO.save('SampleAll DJ mix.wav', IO.wav(res.buf));
          q('#djMp3').onclick = async e => { e.target.disabled = true; IO.save('SampleAll DJ mix.mp3', await IO.mp3(res.buf, 192)); e.target.disabled = false; };
          q('#djTxt').onclick = () => IO.save('SampleAll DJ mix tracklist.txt', new Blob([res.list.map(x => `${fmtSec(x.at)}  ${x.name}  (${x.bpm} BPM, ${x.key})`).join('\n')], { type: 'text/plain' }));
        };
      });
    });
  }
  return { open, make, order, keyCost };
})();

// ---------- music videos: an animated visualizer with the title and the lyrics, as MP4 (or WebM) ----------
const Video = (() => {
  async function make(buf, o, onP) {
    const W = o.w || 1280, H = o.h || 720, fps = 30, sr = buf.sampleRate, n = Math.ceil(buf.duration * fps);
    let fmt = 'mp4', vcodec = 'avc1.640028', acodec = 'mp4a.40.2';
    const vOK = async c => { try { return (await VideoEncoder.isConfigSupported({ codec: c, width: W, height: H, bitrate: 6e6, framerate: fps })).supported; } catch (e) { return false; } };
    const aOK = async c => { try { return (await AudioEncoder.isConfigSupported({ codec: c, sampleRate: sr, numberOfChannels: 2, bitrate: 192000 })).supported; } catch (e) { return false; } };
    if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return realtime(buf, o, onP);
    if (!(await vOK(vcodec)) || !(await aOK(acodec))) { fmt = 'webm'; vcodec = (await vOK('vp09.00.10.08')) ? 'vp09.00.10.08' : 'vp8'; acodec = 'opus'; if (!(await vOK(vcodec)) || !(await aOK(acodec))) return realtime(buf, o, onP); }
    await IO.loadScript(fmt === 'mp4' ? 'vendor/mp4-muxer.js' : 'vendor/webm-muxer.js');
    const Mx = fmt === 'mp4' ? Mp4Muxer : WebMMuxer, target = new Mx.ArrayBufferTarget();
    const muxer = fmt === 'mp4' ? new Mx.Muxer({ target, video: { codec: 'avc', width: W, height: H }, audio: { codec: 'aac', sampleRate: sr, numberOfChannels: 2 }, fastStart: 'in-memory' }) : new Mx.Muxer({ target, video: { codec: vcodec.startsWith('vp09') ? 'V_VP9' : 'V_VP8', width: W, height: H, frameRate: fps }, audio: { codec: 'A_OPUS', sampleRate: sr, numberOfChannels: 2 } });
    const ve = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: e => { throw e; } }); ve.configure({ codec: vcodec, width: W, height: H, bitrate: 6e6, framerate: fps });
    const ae = new AudioEncoder({ output: (c, m) => muxer.addAudioChunk(c, m), error: e => { throw e; } }); ae.configure({ codec: acodec, sampleRate: sr, numberOfChannels: 2, bitrate: 192000 });
    // audio in 1-second pieces
    const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
    for (let a = 0; a < buf.length; a += sr) { const z = Math.min(buf.length, a + sr), d = new Float32Array((z - a) * 2); d.set(L.subarray(a, z), 0); d.set(R.subarray(a, z), z - a); ae.encode(new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: z - a, numberOfChannels: 2, timestamp: Math.round(a / sr * 1e6), data: d })); }
    // pictures: a ring of spectrum bars that breathe with the music, a slow colour drift, the title and the current lyric
    const cv = new OffscreenCanvas(W, H), paint = painter(cv, buf, o, W, H);
    for (let f = 0; f < n; f++) {
      const t = f / fps; paint(t);
      const vf = new VideoFrame(cv, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / fps) }); ve.encode(vf, { keyFrame: f % (fps * 2) === 0 }); vf.close();
      if (ve.encodeQueueSize > 30) await new Promise(r => setTimeout(r, 5)); if (f % 15 === 0) { onP && onP(f / n); await sleep(0); }
    }
    await ve.flush(); await ae.flush(); muxer.finalize();
    return { blob: new Blob([target.buffer], { type: fmt === 'mp4' ? 'video/mp4' : 'video/webm' }), ext: fmt };
  }
  // one frame of the picture at time t (shared by both ways of making the video)
  function painter(cv, buf, o, W, H) {
    const c = cv.getContext('2d'), sr = buf.sampleRate, L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L, N = 2048, re = new Float64Array(N), im = new Float64Array(N), bars = 72, sm = new Float32Array(bars), hue0 = o.hue ?? 255;
    return t => {
      const a = Math.min(buf.length - N, Math.round(t * sr)); for (let i = 0; i < N; i++) { re[i] = ((L[a + i] || 0) + (R[a + i] || 0)) * 0.5 * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; } DSP2.fft(re, im, false);
      let lvl = 0; for (let b = 0; b < bars; b++) { const k0 = Math.floor(2 * Math.pow(N / 2 / 2, b / bars)), k1 = Math.max(k0 + 1, Math.floor(2 * Math.pow(N / 2 / 2, (b + 1) / bars))); let e = 0; for (let k = k0; k < k1; k++) e += Math.hypot(re[k], im[k]); const v = Math.min(1, Math.log1p(e / (k1 - k0)) / 4.2); sm[b] = Math.max(v, sm[b] * 0.86); lvl += sm[b]; } lvl /= bars;
      const hue = (hue0 + t * 4) % 360, g = c.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, W * 0.75); g.addColorStop(0, `hsl(${hue} 55% ${14 + lvl * 14}%)`); g.addColorStop(1, `hsl(${(hue + 50) % 360} 45% 5%)`); c.fillStyle = g; c.fillRect(0, 0, W, H);
      const cx = W / 2, cy = H * 0.46, r0 = H * 0.17 * (1 + lvl * 0.15);
      for (let b = 0; b < bars * 2; b++) { const v = sm[b < bars ? b : bars * 2 - 1 - b], ang = b / (bars * 2) * Math.PI * 2 - Math.PI / 2, len = 8 + v * H * 0.2; c.strokeStyle = `hsl(${(hue + b * 2) % 360} 85% ${55 + v * 20}%)`; c.lineWidth = 5; c.lineCap = 'round'; c.beginPath(); c.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0); c.lineTo(cx + Math.cos(ang) * (r0 + len), cy + Math.sin(ang) * (r0 + len)); c.stroke(); }
      c.fillStyle = 'rgba(255,255,255,.92)'; c.textAlign = 'center'; c.font = `700 ${Math.round(H * 0.05)}px system-ui, sans-serif`; c.fillText(o.title || '', cx, cy + 10);
      if (o.artist) { c.font = `500 ${Math.round(H * 0.028)}px system-ui, sans-serif`; c.fillStyle = 'rgba(255,255,255,.65)'; c.fillText(o.artist, cx, cy + H * 0.06); }
      const ly = (o.lines || []).find(l => t >= l.t - 0.1 && t < (l.end ?? l.t + 4)); if (ly) { c.font = `600 ${Math.round(H * 0.045)}px system-ui, sans-serif`; c.fillStyle = 'rgba(255,255,255,.95)'; c.fillText(ly.text.length > 60 ? ly.text.slice(0, 58) + '…' : ly.text, cx, H * 0.86); }
      c.fillStyle = 'rgba(255,255,255,.18)'; c.fillRect(W * 0.1, H * 0.94, W * 0.8, 4); c.fillStyle = `hsl(${hue} 85% 65%)`; c.fillRect(W * 0.1, H * 0.94, W * 0.8 * t / buf.duration, 4);
    };
  }
  // browsers without the video encoders (older iPhones): the video is filmed as it plays, so it takes as long as the song
  async function realtime(buf, o, onP) {
    const W = o.w || 1280, H = o.h || 720, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const paint = painter(cv, buf, o, W, H);
    const ctx = AC(); await ctx.resume(); const dest = ctx.createMediaStreamDestination(), src = ctx.createBufferSource(); src.buffer = buf; src.connect(dest);
    const stream = new MediaStream([...cv.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const mime = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)); if (!mime) throw new Error('this browser cannot record video');
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5e6 }), parts = []; rec.ondataavailable = e => e.data.size && parts.push(e.data);
    const done = new Promise(r => rec.onstop = r); rec.start(1000); const t0 = ctx.currentTime + 0.05; src.start(t0);
    await new Promise(res => { const step = () => { const t = ctx.currentTime - t0; if (t >= buf.duration) return res(); paint(Math.max(0, t)); onP && onP(t / buf.duration); requestAnimationFrame(step); }; step(); });
    rec.stop(); await done; return { blob: new Blob(parts, { type: mime.split(';')[0] }), ext: mime.includes('mp4') ? 'mp4' : 'webm' };
  }
  function open(buf, o) {
    Dialog.open(`<h2>Music video</h2><p class="small muted">A video of ${esc(o.title || 'this')}: a visualizer that moves with the music, the title${o.lines && o.lines.length ? ' and the lyrics line by line' : ''}. Ready to post.</p>
      <div class="row"><label class="small muted" for="mvT">Title</label><input id="mvT" value="${esc(o.title || '')}" style="flex:1"></div><div class="row"><label class="small muted" for="mvA">Second line</label><input id="mvA" value="${esc(o.artist || '')}" placeholder="Artist, game or anything" style="flex:1"></div>
      <div class="row"><label class="small muted" for="mvS">Size</label><select id="mvS"><option value="1280x720">Wide 720p (YouTube)</option><option value="1920x1080">Wide 1080p</option><option value="1080x1920">Tall (phone, Shorts, TikTok)</option><option value="1080x1080">Square</option></select>
        <label class="small muted" for="mvH">Colour</label><input type="range" id="mvH" min="0" max="359" value="${o.hue ?? 255}" style="width:120px"></div>
      <div class="row"><button class="primary" id="mvGo">Make the video</button><span class="small muted" id="mvInfo"></span></div><div class="row" style="justify-content:flex-end"><button id="mvClose">Close</button></div>`, sh => {
      const q = x => sh.querySelector(x); q('#mvClose').onclick = () => Dialog.close();
      q('#mvGo').onclick = async () => { const [w, h] = q('#mvS').value.split('x').map(Number); q('#mvGo').disabled = true;
        try { const t0 = performance.now(), v = await make(buf, { ...o, title: q('#mvT').value, artist: q('#mvA').value, hue: +q('#mvH').value, w, h }, p => { q('#mvInfo').textContent = `Making it · ${Math.round(p * 100)}%`; }); q('#mvInfo').textContent = `Done in ${Math.round((performance.now() - t0) / 1000)} s (${(v.blob.size / 1e6).toFixed(1)} MB, ${v.ext.toUpperCase()})`; IO.save(IO.safeName(q('#mvT').value || 'SampleAll video') + '.' + v.ext, v.blob); }
        catch (e) { console.error(e); q('#mvInfo').textContent = 'The video could not be made: ' + (e.message || e); }
        q('#mvGo').disabled = false; };
    });
  }
  return { make, open };
})();

// ---------- batch jobs: instrumentals, vocals or every part of many songs, saved into a folder ----------
const Batch = (() => {
  async function run(items, what, dir, onP) {
    const out = []; let n = 0;
    for (const it of items) {
      onP(`${it.name}: opening`, n / items.length);
      try {
        const blob = await Store.getBlob(it.id); const buf = await AC().decodeAudioData(await blob.arrayBuffer()), r = { id: 'batch_' + it.id, name: it.name, hash: it.hash, buffer: buf, source: 'file' };
        const t = setInterval(() => { if (r.sepMsg) onP(`${it.name}: ${r.sepMsg}`, (n + (r.sepPct || 0)) / items.length); }, 500);
        try { await Sections.studio.separate(r, 'bg'); } finally { clearInterval(t); }
        if (!r.stemBufs) throw new Error(r.sepErr || 'separation failed');
        const base = IO.safeName(it.name.replace(/\.[^.]+$/, '')), files = [];
        if (what.inst) files.push([base + ' (instrumental).wav', r.instBuf]);
        if (what.voc) files.push([base + ' (vocals).wav', r.acapBuf]);
        if (what.stems) Object.entries(r.stemBufs).forEach(([k, b]) => b && files.push([`${base} (${k}).wav`, b]));
        for (const [nm, b] of files) { const data = IO.wav(b); if (dir) { const fh = await dir.getFileHandle(nm, { create: true }), w = await fh.createWritable(); await w.write(data); await w.close(); } else IO.save(nm, data); out.push(nm); }
      } catch (e) { console.error(e); out.push(`(${it.name}: ${e.message || e})`); }
      n++;
    }
    return out;
  }
  function open() {
    Store.listItems('song').then(items => {
      Dialog.open(`<h2>Batch jobs</h2><p class="small muted">Pick songs and what you want from each. SampleAll works through them one after another (leave it running; it is a good overnight job) and saves the files into a folder you choose.</p>
        <div class="dj-list">${items.map(it => `<label class="chk"><input type="checkbox" data-bt="${it.id}"> ${esc(it.name.replace(/\.[^.]+$/, ''))}</label>`).join('') || '<p class="muted">Your library has no songs yet.</p>'}</div>
        <div class="row"><label class="chk"><input type="checkbox" id="btI" checked> Instrumental</label><label class="chk"><input type="checkbox" id="btV"> Vocals</label><label class="chk"><input type="checkbox" id="btS"> Every part (vocals, drums, bass, other)</label></div>
        <div class="row"><button class="primary" id="btGo">Choose a folder and start</button><span class="small muted" id="btInfo"></span></div><div class="row" style="justify-content:flex-end"><button id="btClose">Close</button></div>`, sh => {
        const q = x => sh.querySelector(x); q('#btClose').onclick = () => Dialog.close();
        q('#btGo').onclick = async () => {
          const ids = [...sh.querySelectorAll('[data-bt]:checked')].map(c => c.dataset.bt), pick = items.filter(it => ids.includes(it.id)); if (!pick.length) return toast('Tick at least one song.');
          let dir = null; if (window.showDirectoryPicker) { try { dir = await showDirectoryPicker({ mode: 'readwrite', id: 'sa-batch' }); } catch (e) { return; } }
          q('#btGo').disabled = true; const t0 = Date.now();
          const out = await run(pick, { inst: q('#btI').checked, voc: q('#btV').checked, stems: q('#btS').checked }, dir, (msg, p) => { q('#btInfo').textContent = `${msg} · ${Math.round(p * 100)}%`; });
          q('#btInfo').textContent = `Done: ${out.filter(x => !x.startsWith('(')).length} files in ${Math.round((Date.now() - t0) / 60000)} min${out.some(x => x.startsWith('(')) ? ' · some songs failed: ' + out.filter(x => x.startsWith('(')).join(' ') : ''}`; q('#btGo').disabled = false;
        };
      });
    });
  }
  return { open, run };
})();

// ---------- backups and history ----------
const Backup = (() => {
  const KEEP = 10;
  // a copy of a build or a remix is kept every time it is saved over, so an earlier version can come back
  const put0 = Store.putItem.bind(Store);
  Store.putItem = async function (item) {
    try { if (/^(build|remix|clip|sample)$/.test(item.type) && item.id) { const old = await Store.getItem(item.id); if (old && JSON.stringify({ ...old, updated: 0 }) !== JSON.stringify({ ...item, updated: 0 })) { await put0({ id: `ver_${item.id}_${Date.now()}`, type: 'version', of: item.id, name: old.name, at: Date.now(), item: old }); const vs = (await Store.listItems('version')).filter(v => v.of === item.id).sort((a, b) => b.at - a.at); for (const v of vs.slice(KEEP)) await Store.delItem(v.id); } } } catch (e) { console.warn('history', e); }
    return put0(item);
  };
  async function versions(id) { return (await Store.listItems('version')).filter(v => v.of === id).sort((a, b) => b.at - a.at); }
  async function history(id, name) {
    const vs = await versions(id);
    Dialog.open(`<h2>History: ${esc(name)}</h2>${vs.length ? `<div class="stack tight">${vs.map(v => `<div class="row between"><span>${new Date(v.at).toLocaleString()} <span class="small muted">${esc(v.name || '')}</span></span><button data-hv="${v.id}">Bring this back</button></div>`).join('')}</div>` : '<p class="muted">No earlier versions yet. Every time you save over this, the version before is kept here (the last 10).</p>'}<div class="row" style="justify-content:flex-end"><button id="hvClose">Close</button></div>`, sh => {
      sh.querySelector('#hvClose').onclick = () => Dialog.close();
      sh.querySelectorAll('[data-hv]').forEach(b => b.onclick = async () => { const v = vs.find(x => x.id === b.dataset.hv); await Store.putItem({ ...v.item }); Dialog.close(); toast(`Brought back the version from ${new Date(v.at).toLocaleString()}. The one it replaced is in the history too.`, 6000); UI.refresh(); });
    });
  }
  // everything in one zip: items and their audio
  async function build(onP) {
    const items = (await Store.listItems()).filter(i => !/^(selftest|bldauto)$/.test(i.type)), files = [{ name: 'sampleall-backup.json', data: JSON.stringify({ v: 1, at: Date.now(), items }) }];
    let k = 0; for (const it of items) { if (/^(song|clip|sample)$/.test(it.type)) { const b = await Store.getBlob(it.id); if (b) files.push({ name: 'blobs/' + it.id, data: new Uint8Array(await b.arrayBuffer()) }); } if (++k % 10 === 0) onP && onP(k / items.length); }
    return Engine.zip(files);
  }
  function unzip(ab) {
    const dv = new DataView(ab), out = {}; let p = 0; const td = new TextDecoder();
    while (p + 30 <= ab.byteLength && dv.getUint32(p, true) === 0x04034b50) { const method = dv.getUint16(p + 8, true), size = dv.getUint32(p + 18, true), nl = dv.getUint16(p + 26, true), el = dv.getUint16(p + 28, true), name = td.decode(new Uint8Array(ab, p + 30, nl)); if (method !== 0) throw new Error('this backup is compressed; use a backup made by SampleAll'); out[name] = new Uint8Array(ab, p + 30 + nl + el, size); p += 30 + nl + el + size; }
    return out;
  }
  async function restore(file) {
    const z = unzip(await file.arrayBuffer()), meta = JSON.parse(new TextDecoder().decode(z['sampleall-backup.json'] || new Uint8Array())); if (!meta.items) throw new Error('this is not a SampleAll backup');
    let n = 0; for (const it of meta.items) { const have = await Store.getItem(it.id); if (have && (have.updated || 0) >= (it.updated || 0)) continue; if (z['blobs/' + it.id]) await Store.putBlob(it.id, new Blob([z['blobs/' + it.id]])); await put0(it); n++; }
    S.clipsChanged = Date.now(); return n;
  }
  // a folder for automatic backups (once a day, when SampleAll opens and the folder is still allowed)
  async function dirHandle() { try { return await Store.cacheGet('backupDir'); } catch (e) { return null; } }
  async function toFolder(dir, quiet) {
    const blob = await build(), d = new Date(), nm = `SampleAll backup ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.zip`;
    const fh = await dir.getFileHandle(nm, { create: true }), w = await fh.createWritable(); await w.write(blob); await w.close(); lsSet('backupAt', Date.now());
    // keep the newest 7
    const names = []; for await (const [n] of dir.entries()) if (/^SampleAll backup \d{4}-\d\d-\d\d\.zip$/.test(n)) names.push(n); names.sort().reverse(); for (const n of names.slice(7)) await dir.removeEntry(n).catch(() => {});
    if (!quiet) toast(`Backed up to ${esc(dir.name)} (${(blob.size / 1e6).toFixed(1)} MB).`, 5000);
  }
  async function auto() {
    const dir = await dirHandle(); if (!dir || Date.now() - (lsGet('backupAt', 0) || 0) < 20 * 3600e3) return;
    const p = await dir.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
    if (p === 'granted') return toFolder(dir, true).catch(e => console.warn('backup', e));
    toast('Time for today\'s backup of your library.', 12000, async () => { if ((await dir.requestPermission({ mode: 'readwrite' })) === 'granted') toFolder(dir); }, 'Back up now');
  }
  setTimeout(() => auto(), 30000);
  function open() {
    dirHandle().then(dir => {
      Dialog.open(`<h2>Backups</h2><p class="small muted">A backup holds your whole library: songs, clips, samples, remixes, built songs, lyrics and corrections, in one zip.</p>
        <div class="row"><button class="primary" id="bkNow">Download a backup now</button><span class="small muted" id="bkInfo"></span></div>
        <div class="row"><button id="bkDir">${dir ? 'Change the backup folder' : 'Back up automatically into a folder'}</button><span class="small muted">${dir ? `Every day into <b>${esc(dir.name)}</b> (the newest 7 are kept)${lsGet('backupAt', 0) ? ` · last ${new Date(lsGet('backupAt', 0)).toLocaleString()}` : ''}` : 'Once a day, the newest 7 kept. A folder in OneDrive or Google Drive keeps them safe off this PC too.'}</span></div>
        <div class="row"><label class="btn" for="bkIn">Restore from a backup…</label><input type="file" id="bkIn" accept=".zip" hidden><span class="small muted">Adds what is missing; nothing newer is overwritten.</span></div>
        <div class="row" style="justify-content:flex-end"><button id="bkClose">Close</button></div>`, sh => {
        const q = x => sh.querySelector(x); q('#bkClose').onclick = () => Dialog.close();
        q('#bkNow').onclick = async () => { q('#bkNow').disabled = true; const b = await build(p => { q('#bkInfo').textContent = `Packing · ${Math.round(p * 100)}%`; }); IO.save(`SampleAll backup ${new Date().toISOString().slice(0, 10)}.zip`, b); q('#bkInfo').textContent = `${(b.size / 1e6).toFixed(1)} MB`; q('#bkNow').disabled = false; };
        q('#bkDir').onclick = async () => { if (!window.showDirectoryPicker) return toast('This browser cannot save into folders; use Download a backup now.'); try { const d = await showDirectoryPicker({ mode: 'readwrite', id: 'sa-backup' }); await Store.cachePut('backupDir', d); await toFolder(d); Dialog.close(); } catch (e) { if (e.name !== 'AbortError') toast('Could not use that folder: ' + esc(e.message || e)); } };
        q('#bkIn').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { const n = await restore(f); toast(`Restored ${n} item${n === 1 ? '' : 's'} from the backup.`, 5000); Dialog.close(); UI.refresh(); } catch (er) { toast('Could not restore: ' + esc(er.message || er), 7000); } };
      });
    });
  }
  return { open, history, versions, build, restore, unzip, toFolder };
})();
