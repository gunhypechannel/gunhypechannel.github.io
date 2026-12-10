// engine.js - sound library, offline renderer, instrument matching, MIDI/WAV/ZIP/FL export.
'use strict';
const Engine = (() => {
  const { clamp, mean, midiHz } = DSP;
  const ROLES = ['kick', 'snare', 'hat', 'bass', 'lead', 'chords'];
  const ROLE_LABEL = { kick: 'Kick', snare: 'Snare / Clap', hat: 'Hi-hat', bass: '808 / Bass', lead: 'Lead', chords: 'Chords' };
  const DRUMS = ['kick', 'snare', 'hat'];

  // Built-in synthesized library. Every preset is a parameter set the renderer plays.
  const PRESETS = {
    kick: [
      { id: 'k-punch', name: 'Punch Kick', f0: 160, f1: 52, sweep: 0.045, decay: 0.32, click: 0.7 },
      { id: 'k-boom', name: 'Deep Boom', f0: 115, f1: 42, sweep: 0.08, decay: 0.7, click: 0.2 },
      { id: 'k-knock', name: 'Tight Knock', f0: 210, f1: 66, sweep: 0.025, decay: 0.17, click: 1 },
      { id: 'k-trap', name: 'Trap Kick', f0: 180, f1: 48, sweep: 0.05, decay: 0.45, click: 0.5 },
      { id: 'k-sub', name: 'Sub Thump', f0: 95, f1: 45, sweep: 0.06, decay: 0.55, click: 0.05 }
    ],
    snare: [
      { id: 's-crisp', name: 'Crisp Snare', tone: 190, body: 0.09, hp: 1800, ndecay: 0.16, noise: 0.8, bursts: 1 },
      { id: 's-fat', name: 'Fat Snare', tone: 160, body: 0.16, hp: 900, ndecay: 0.25, noise: 0.7, bursts: 1 },
      { id: 's-clap', name: 'Trap Clap', tone: 0, body: 0, hp: 1200, ndecay: 0.18, noise: 1, bursts: 3 },
      { id: 's-rim', name: 'Rim Snap', tone: 420, body: 0.04, hp: 3000, ndecay: 0.06, noise: 0.6, bursts: 1 }
    ],
    hat: [
      { id: 'h-bright', name: 'Bright Hat', hp: 8500, decay: 0.05, metal: 0.4 },
      { id: 'h-soft', name: 'Soft Hat', hp: 5500, decay: 0.07, metal: 0 },
      { id: 'h-tick', name: 'Tick Hat', hp: 10500, decay: 0.025, metal: 0.2 },
      { id: 'h-808', name: '808 Metal Hat', hp: 7000, decay: 0.06, metal: 1 },
      { id: 'h-open', name: 'Open Hat', hp: 7000, decay: 0.28, metal: 0.5 }
    ],
    bass: [
      { id: 'b-808', name: 'Clean 808', wave: 'sine', sustain: 0.6, decay: 1.2, drive: 0.1, sub: 0 },
      { id: 'b-808d', name: 'Distorted 808', wave: 'sine', sustain: 0.7, decay: 1.4, drive: 0.75, sub: 0 },
      { id: 'b-saw', name: 'Saw Bass', wave: 'sawtooth', sustain: 0.8, decay: 0.6, drive: 0.1, sub: 0.5, cutoff: 900 },
      { id: 'b-tri', name: 'Round Bass', wave: 'triangle', sustain: 0.8, decay: 0.8, drive: 0.2, sub: 0.3 }
    ],
    lead: [
      { id: 'l-pluck', name: 'Pluck', wave: 'sawtooth', cutoff: 2600, a: 0.003, d: 0.25, s: 0.1, r: 0.12, detune: 6 },
      { id: 'l-saw', name: 'Saw Lead', wave: 'sawtooth', cutoff: 4500, a: 0.01, d: 0.2, s: 0.7, r: 0.15, detune: 12 },
      { id: 'l-bell', name: 'Bell', wave: 'sine', cutoff: 9000, a: 0.002, d: 0.6, s: 0.15, r: 0.4, detune: 0, fm: 3.5 },
      { id: 'l-square', name: 'Soft Square', wave: 'square', cutoff: 1800, a: 0.01, d: 0.15, s: 0.6, r: 0.1, detune: 4 },
      { id: 'l-flute', name: 'Airy Sine', wave: 'triangle', cutoff: 3000, a: 0.04, d: 0.2, s: 0.8, r: 0.2, detune: 2 }
    ],
    chords: [
      { id: 'c-keys', name: 'Electric Keys', wave: 'sine', cutoff: 5000, a: 0.004, d: 1.2, s: 0.25, r: 0.4, detune: 3, fm: 1 },
      { id: 'c-pad', name: 'Warm Pad', wave: 'sawtooth', cutoff: 1100, a: 0.35, d: 0.5, s: 0.8, r: 0.6, detune: 10 },
      { id: 'c-str', name: 'String Pad', wave: 'sawtooth', cutoff: 2200, a: 0.2, d: 0.4, s: 0.85, r: 0.5, detune: 14 },
      { id: 'c-organ', name: 'Soft Organ', wave: 'square', cutoff: 1600, a: 0.01, d: 0.1, s: 0.9, r: 0.08, detune: 2 }
    ]
  };
  // User sample library: id -> {id, name, role, buffer, rootMidi}
  const samples = new Map();
  function allCandidates(role) {
    const user = [...samples.values()].filter(s => s.role === role).map(s => ({ id: s.id, name: s.name, sample: true }));
    return [...PRESETS[role], ...user];
  }
  function preset(role, id) { return PRESETS[role].find(p => p.id === id) || (samples.get(id) && { id, sample: true, name: samples.get(id).name }) || PRESETS[role][0]; }

  // ---------- voices ----------
  function noiseBuf(ctx) { const b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate), d = b.getChannelData(0); let s = 12345; for (let i = 0; i < d.length; i++) { s = (s * 16807) % 2147483647; d[i] = s / 1073741823.5 - 1; } return b; }
  function env(g, t, peak, a, decayTo, d) { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + a); g.gain.exponentialRampToValueAtTime(Math.max(decayTo, 0.0001), t + a + d); }
  function playSample(ctx, out, t, v, s, midi) {
    const src = ctx.createBufferSource(); src.buffer = s.buffer;
    if (midi != null && s.rootMidi) src.playbackRate.value = Math.pow(2, (midi - s.rootMidi) / 12);
    const g = ctx.createGain(); g.gain.value = v; src.connect(g).connect(out); src.start(t); return { src, g };
  }
  const voice = {
    kick(ctx, out, t, v, p, nb) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.setValueAtTime(p.f0, t); o.frequency.exponentialRampToValueAtTime(p.f1, t + p.sweep);
      env(g, t, v, 0.002, 0.0001, p.decay); o.connect(g).connect(out); o.start(t); o.stop(t + p.decay + 0.05);
      if (p.click > 0) { const n = ctx.createBufferSource(); n.buffer = nb; const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 2500; const cg = ctx.createGain(); env(cg, t, v * p.click * 0.35, 0.001, 0.0001, 0.012); n.connect(f).connect(cg).connect(out); n.start(t); n.stop(t + 0.03); }
    },
    snare(ctx, out, t, v, p, nb) {
      if (p.tone) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(p.tone * 1.4, t); o.frequency.exponentialRampToValueAtTime(p.tone, t + 0.02); env(g, t, v * 0.6, 0.001, 0.0001, p.body); o.connect(g).connect(out); o.start(t); o.stop(t + p.body + 0.05); }
      for (let b = 0; b < p.bursts; b++) {
        const tb = t + b * 0.011, last = b === p.bursts - 1;
        const n = ctx.createBufferSource(); n.buffer = nb; const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = p.hp;
        const g = ctx.createGain(); env(g, tb, v * p.noise * (last ? 1 : 0.7), 0.001, 0.0001, last ? p.ndecay : 0.01);
        n.connect(f).connect(g).connect(out); n.start(tb, Math.random() * 0.5); n.stop(tb + p.ndecay + 0.05);
      }
    },
    hat(ctx, out, t, v, p, nb) {
      const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = p.hp; const g = ctx.createGain(); env(g, t, v * 0.5, 0.001, 0.0001, p.decay); f.connect(g).connect(out);
      if (p.metal < 1) { const n = ctx.createBufferSource(); n.buffer = nb; const ng = ctx.createGain(); ng.gain.value = 1 - p.metal; n.connect(ng).connect(f); n.start(t, Math.random() * 0.5); n.stop(t + p.decay + 0.05); }
      if (p.metal > 0) [2, 3, 4.16, 5.43, 6.79, 8.21].forEach(r => { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = 40 * r * 4; const og = ctx.createGain(); og.gain.value = p.metal * 0.25; o.connect(og).connect(f); o.start(t); o.stop(t + p.decay + 0.05); });
    },
    bass(ctx, out, t, dur, m, v, p) {
      const g = ctx.createGain(), end = t + dur, f = midiHz(m);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.004); g.gain.exponentialRampToValueAtTime(Math.max(v * p.sustain, 0.0002), t + 0.004 + p.decay);
      g.gain.setTargetAtTime(0.0001, end, 0.02);
      let dest = g;
      if (p.cutoff) { const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = p.cutoff; lp.connect(g); dest = lp; }
      const o = ctx.createOscillator(); o.type = p.wave; o.frequency.setValueAtTime(f * (p.wave === 'sine' ? 1.6 : 1), t); o.frequency.exponentialRampToValueAtTime(f, t + 0.03);
      o.connect(dest); o.start(t); o.stop(end + 0.15);
      if (p.sub) { const s = ctx.createOscillator(), sg = ctx.createGain(); s.frequency.value = f / 2; sg.gain.value = p.sub; s.connect(sg).connect(g); s.start(t); s.stop(end + 0.15); }
      if (p.drive > 0) { const ws = ctx.createWaveShaper(); ws.curve = curve(p.drive * 8); g.connect(ws).connect(out); } else g.connect(out);
    },
    tone(ctx, out, t, dur, m, v, p) {
      const f = midiHz(m), end = t + dur, g = ctx.createGain(), lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(p.cutoff * 1.8, t); lp.frequency.exponentialRampToValueAtTime(Math.max(200, p.cutoff), t + p.a + p.d);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + p.a); g.gain.exponentialRampToValueAtTime(Math.max(v * p.s, 0.0002), t + p.a + p.d);
      g.gain.setValueAtTime(Math.max(v * p.s, 0.0002), Math.max(end, t + p.a + p.d)); g.gain.exponentialRampToValueAtTime(0.0001, Math.max(end, t + p.a + p.d) + p.r);
      lp.connect(g).connect(out);
      const stop = Math.max(end, t + p.a + p.d) + p.r + 0.05;
      [-1, 1].forEach(sgn => {
        const o = ctx.createOscillator(); o.type = p.wave; o.frequency.value = f; o.detune.value = sgn * p.detune;
        if (p.fm) { const mod = ctx.createOscillator(), mg = ctx.createGain(); mod.frequency.value = f * p.fm; mg.gain.setValueAtTime(f * 1.5, t); mg.gain.exponentialRampToValueAtTime(1, t + 0.4); mod.connect(mg).connect(o.frequency); mod.start(t); mod.stop(stop); }
        const og = ctx.createGain(); og.gain.value = 0.5; o.connect(og).connect(lp); o.start(t); o.stop(stop);
      });
    }
  };
  function curve(k) { const n = 1024, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i * 2 / n - 1; c[i] = Math.tanh(x * (1 + k)) / Math.tanh(1 + k); } return c; }
  function reverbIR(ctx, secs) { const len = Math.floor(ctx.sampleRate * secs), b = ctx.createBuffer(2, len, ctx.sampleRate); for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3); } return b; }

  function play(ctx, role, out, t, v, p, nb, note) {
    if (p.sample) { const s = samples.get(p.id); if (s) playSample(ctx, out, t, v, s, note ? note.p : null); return; }
    if (DRUMS.includes(role)) voice[role](ctx, out, t, v, p, nb);
    else if (role === 'bass') voice.bass(ctx, out, t, note.dur, note.p, v, p);
    else voice.tone(ctx, out, t, note.dur, note.p, v * (role === 'chords' ? 0.35 : 0.5), p);
  }

  // ---------- per-note sound cache ----------
  // Building every note as live oscillators and filters inside the whole-song render made a 13-bar rebuild take
  // ~10 s (each note's nodes stay in the graph). Instead each distinct sound (instrument preset, pitch, length) is
  // rendered once into a short buffer in its own small context, cached, and the song render just plays buffers.
  const noteCache = new Map(); let noteCacheSamples = 0;
  function noteLen(role, p, dur) {
    if (DRUMS.includes(role)) return Math.min(2, Math.max(p.decay || 0, p.ndecay || 0, 0.15) + 0.12);
    if (role === 'bass') return dur + Math.max(0.2, (p.decay || 0) * 0.5) + 0.2;
    return Math.max(dur, (p.a || 0) + (p.d || 0)) + (p.r || 0.2) + 0.12;
  }
  const noteKey = (role, p, note, sr) => [role, p.id, sr, note && note.p != null ? note.p : '', note && note.dur != null ? Math.round(note.dur * 200) : '', note && note.variant != null ? 'v' + note.variant : ''].join('|');
  // all buffers for a list of notes: each distinct sound rendered once, up to six small renders at a time
  async function noteBuffers(role, p, notes, sr) {
    const keys = notes.map(n => noteKey(role, p, n, sr)), todo = [...new Set(keys)].filter(k => !noteCache.has(k)), byKey = new Map(keys.map((k, i) => [k, notes[i]]));
    for (let i = 0; i < todo.length; i += 6) await Promise.all(todo.slice(i, i + 6).map(k => noteBuffer(role, p, byKey.get(k), sr)));
    return keys.map(k => noteCache.get(k));
  }
  async function noteBuffer(role, p, note, sr) {
    const dur = note && note.dur != null ? note.dur : 0, k = noteKey(role, p, note, sr);
    const hit = noteCache.get(k); if (hit) return hit;
    const len = noteLen(role, p, dur), ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(len * sr)), sr), nb = noiseBuf(ctx);
    play(ctx, role, ctx.destination, 0.003, 1, p, nb, note);
    const buf = await ctx.startRendering();
    noteCache.set(k, buf); noteCacheSamples += buf.length;
    while (noteCacheSamples > 44100 * 600 && noteCache.size > 1) { const [k0, b0] = noteCache.entries().next().value; noteCache.delete(k0); noteCacheSamples -= b0.length; }
    return buf;
  }
  // ---------- project render ----------
  // opts: {only: [roles], fromBar, toBar, align: 'ref'|'bar', tail}
  async function render(project, opts = {}) {
    const sr = opts.sr || 44100, stepDur = 60 / project.bpm / 4, barDur = stepDur * 16;
    const fromBar = opts.fromBar ?? 0, toBar = Math.min(opts.toBar ?? project.bars, project.bars);
    const lead = opts.align === 'bar' ? 0 : project.offset + fromBar * barDur;
    const t0 = opts.align === 'bar' ? fromBar * barDur : 0; // song time where the render begins
    const startSong = opts.align === 'bar' ? project.offset + fromBar * barDur : 0;
    const length = opts.length || ((opts.align === 'bar' ? 0 : project.offset) + toBar * barDur - t0 + (opts.tail ?? 1.5));
    const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(length * sr)), sr), nb = noiseBuf(ctx);
    const songToCtx = st => st - startSong;
    const anySolo = ROLES.some(r => project.channels[r].solo);
    const active = r => (opts.only ? opts.only.includes(r) : true) && !project.channels[r].mute && (!anySolo || project.channels[r].solo || opts.only);
    // master chain
    const eq = project.master.eq, nodes = [
      ['lowshelf', 100, eq.low], ['peaking', 400, eq.lowMid], ['peaking', 2500, eq.highMid], ['highshelf', 8000, eq.high]
    ].map(([type, f, g]) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.gain.value = g; if (type === 'peaking') b.Q.value = 0.8; return b; });
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = project.master.compress ? -18 : -3; comp.ratio.value = project.master.compress ? 3 : 1.5; comp.attack.value = 0.01; comp.release.value = 0.15;
    const mg = ctx.createGain(); mg.gain.value = Math.pow(10, project.master.gain / 20);
    nodes[nodes.length - 1].connect(comp).connect(mg).connect(ctx.destination);
    const bus = nodes[0];
    // reverb: the sends are summed here and convolved once at half the sample rate (reverb has no fine detail),
    // which is far cheaper than a full-rate convolver running across the whole song
    const sendMix = new Float32Array(Math.max(1, Math.ceil(length * sr))); let anySend = false;
    for (const role of ROLES) {
      if (!active(role)) continue;
      const ch = project.channels[role], p = preset(role, ch.preset);
      const inp = ctx.createGain(); inp.gain.value = Math.pow(10, ch.vol / 20);
      let node = inp;
      if (ch.drive > 0) { const ws = ctx.createWaveShaper(); ws.curve = curve(ch.drive * 6); node.connect(ws); node = ws; }
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = ch.cutoff; node.connect(lp); node = lp;
      const pan = ctx.createStereoPanner(); pan.pan.value = ch.pan; node.connect(pan).connect(bus);
      const tOf = (step) => songToCtx(project.offset + step * stepDur + (step % 2 ? project.swing * stepDur : 0)) + (project.nudgeMs || 0) / 1000;
      const evs = [];
      if (DRUMS.includes(role)) {
        for (let b = fromBar; b < toBar; b++) project.drums[role][b]?.forEach((v, s) => { if (v) { const t = tOf(b * 16 + s); if (t >= 0) evs.push({ t, v, note: (role === 'hat' || role === 'snare') ? { variant: (b * 16 + s) % 3 } : null }); } });
      } else {
        for (const n of project.notes[role]) {
          if (n.s < fromBar * 16 || n.s >= toBar * 16) continue;
          const t = tOf(n.s); if (t < 0) continue;
          evs.push({ t, v: n.v, note: { p: n.p, dur: n.len * stepDur * 0.95 } });
        }
      }
      // The track is mixed here in code from ready-made note sounds and enters the mixer as ONE source:
      // a song-length render with a node per note grows with notes x length (minutes for a long song).
      const track = new Float32Array(Math.max(1, Math.ceil(length * sr)));
      if (p.sample) {
        const sm = samples.get(p.id);
        if (sm) { const sb = sm.buffer, c0 = sb.getChannelData(0), c1 = sb.numberOfChannels > 1 ? sb.getChannelData(1) : c0, k = sb.sampleRate / sr;
          evs.forEach(e => { const rate = (e.note && e.note.p != null && sm.rootMidi ? Math.pow(2, (e.note.p - sm.rootMidi) / 12) : 1) * k, o = Math.round(e.t * sr), n = Math.min(track.length - o, Math.floor((c0.length - 1) / rate)); for (let i = 0; i < n; i++) { const x = i * rate, j = x | 0, f = x - j; track[o + i] += e.v * 0.5 * ((c0[j] + c1[j]) * (1 - f) + (c0[j + 1] + c1[j + 1]) * f); } }); }
      } else {
        const bufs = await noteBuffers(role, p, evs.map(e => e.note), sr);
        evs.forEach((e, i) => { const d = bufs[i].getChannelData(0), o = Math.round(Math.max(0, e.t - 0.003) * sr), n = Math.min(d.length, track.length - o); for (let j = 0; j < n; j++) track[o + j] += d[j] * e.v; });
      }
      if (ch.verb > 0) { const sgain = ch.verb * 0.6 * Math.pow(10, ch.vol / 20) * Math.min(1, ch.cutoff / 8000 + 0.3); for (let i = 0; i < track.length; i++) sendMix[i] += track[i] * sgain; anySend = true; }
      const tb = ctx.createBuffer(1, track.length, sr); tb.copyToChannel(track, 0);
      const src = ctx.createBufferSource(); src.buffer = tb; src.connect(inp); src.start(0);
      if (opts.yieldEvery) await DSP.tick();
    }
    if (anySend) {
      const hsr = sr / 2, hl = Math.ceil(sendMix.length / 2) + Math.ceil(1.9 * hsr), half = new Float32Array(hl);
      for (let i = 0; i + 1 < sendMix.length; i += 2) half[i >> 1] = (sendMix[i] + sendMix[i + 1]) * 0.5;
      const vc = new OfflineAudioContext(2, hl, hsr), vs = vc.createBufferSource(), vb = vc.createBuffer(1, hl, hsr); vb.copyToChannel(half, 0); vs.buffer = vb;
      const conv = vc.createConvolver(); conv.buffer = reverbIR(vc, 1.8); vs.connect(conv).connect(vc.destination); vs.start(0);
      const wet = await vc.startRendering(), ws = ctx.createBufferSource(); ws.buffer = wet; ws.connect(bus); ws.start(0);
    }
    return ctx.startRendering();
  }

  // ---------- matching ----------
  async function renderOne(role, p, midi = 45) {
    const ctx = new OfflineAudioContext(2, Math.ceil(44100 * 0.9), 44100), nb = noiseBuf(ctx);
    const g = ctx.createGain(); g.connect(ctx.destination);
    play(ctx, role, g, 0.02, 0.9, p, nb, { p: midi, dur: 0.6 });
    return ctx.startRendering();
  }
  // tonal feature: harmonic brightness and sustain, measured with the same profile code as the reference
  const TONE_BANDS = { bass: [[1, 9], [9, 15]], lead: [[11, 17], [17, 22]], chords: [[10, 16], [16, 21]] };
  function toneFeatures(prof, times, role) {
    const [[a0, a1], [b0, b1]] = TONE_BANDS[role], NB = DSP.NB;
    const e = (f, lo, hi) => { let s = 0; for (let b = lo; b < hi; b++) s += prof.bands[f * NB + b] || 0; return s; };
    const br = [], su = [];
    times.forEach(t => { const f = Math.round(t * prof.fr); let lo = 0, hi = 0; for (let k = 2; k < 7; k++) { lo += e(f + k, a0, a1); hi += e(f + k, b0, b1); } if (lo > 0) br.push(10 * Math.log10(hi / lo + 1e-9)); const s0 = e(f + 3, a0, b1), s1 = e(f + Math.round(prof.fr * 0.35), a0, b1); if (s0 > 0) su.push(10 * Math.log10(s1 / s0 + 1e-9)); });
    return { bright: br.length ? DSP.pct(br, 0.5) : null, sustain: su.length ? DSP.pct(su, 0.5) : null };
  }
  function refToneFeatures(analysis, role, notes) {
    const stepDur = 60 / analysis.grid.bpm / 4, long = notes.filter(n => n.len >= 3).slice(0, 40);
    const use = (long.length ? long : notes).slice(0, 40);
    return { ...toneFeatures(analysis.prof, use.map(n => analysis.grid.offset + n.s * stepDur), role), pitch: notes.length ? Math.round(DSP.pct(notes.map(n => n.p), 0.5)) : 48 };
  }
  async function match(role, ref, onEach) {
    const out = [];
    for (const c of allCandidates(role)) {
      const p = preset(role, c.id);
      const buf = await renderOne(role, p, ref && ref.pitch ? ref.pitch : (role === 'bass' ? 40 : 64));
      const prof = await DSP.profile(buf);
      let score = 50, notes = [];
      if (ref) {
        if (DRUMS.includes(role)) {
          const f = DSP.hitFeatures(prof, 0.02, role);
          const dDec = Math.log2((f.decay + 0.01) / (ref.decay + 0.01)), dCen = Math.log2((f.centroid + 1) / (ref.centroid + 1));
          let d = Math.abs(dDec) * 0.8 + Math.abs(dCen) * 1.6;
          if (role === 'kick' && ref.pitch && p.f1) { const dp = Math.log2(p.f1 / ref.pitch); d += Math.abs(dp) * 1.2; if (Math.abs(dp) > 0.15) notes.push(`${dp > 0 ? 'higher' : 'lower'} tuning (${Math.round(p.f1)} vs ${ref.pitch} Hz)`); }
          if (Math.abs(dCen) > 0.2) notes.push(dCen > 0 ? 'brighter' : 'darker');
          if (Math.abs(dDec) > 0.35) notes.push(dDec > 0 ? 'longer decay' : 'shorter decay');
          score = Math.round(100 * Math.exp(-d * 1.1));
        } else {
          const f = toneFeatures(prof, [0.02], role);
          let d = 0;
          if (ref.bright != null && f.bright != null) { const db = f.bright - ref.bright; d += Math.abs(db) / 6; if (Math.abs(db) > 3) notes.push(db > 0 ? 'more harmonics / brighter' : 'fewer harmonics / darker'); }
          if (ref.sustain != null && f.sustain != null) { const ds = f.sustain - ref.sustain; d += Math.abs(ds) / 10; if (Math.abs(ds) > 5) notes.push(ds > 0 ? 'sustains longer' : 'dies away faster'); }
          score = Math.round(100 * Math.exp(-d));
        }
      }
      const item = { id: c.id, name: c.name, sample: !!c.sample, score, notes: notes.length ? notes : ['close on measured traits'] };
      out.push(item); onEach && onEach(item);
    }
    return out.sort((a, b) => b.score - a.score);
  }
  async function hitFeaturesOfBuffer(buf, role) { const prof = await DSP.profile(buf); return DSP.hitFeatures(prof, 0, role); }

  // ---------- WAV ----------
  function wav(buffer) {
    const ch = buffer.numberOfChannels, len = buffer.length, sr = buffer.sampleRate, out = new DataView(new ArrayBuffer(44 + len * ch * 2));
    const w = (o, s) => [...s].forEach((c, i) => out.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
    out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, len * ch * 2, true);
    const data = Array.from({ length: ch }, (_, c) => buffer.getChannelData(c)); let o = 44;
    for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = clamp(data[c][i], -1, 1); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
    return new Uint8Array(out.buffer);
  }

  // ---------- compressed audio for phones (.m4a-style MP4 or WebM/Opus) ----------
  // Uses the browser's own encoder via MediaRecorder; it runs in real time, so a 2-minute beat takes 2 minutes.
  function audioFormat() {
    if (typeof MediaRecorder === 'undefined') return null;
    for (const [mime, ext] of [['audio/mp4;codecs=mp4a.40.2', 'mp4'], ['audio/mp4', 'mp4'], ['audio/webm;codecs=opus', 'webm'], ['audio/webm', 'webm']])
      if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
    return null;
  }
  async function encode(buffer, ctx, onProgress) {
    const fmt = audioFormat(); if (!fmt) throw new Error('This browser has no audio encoder');
    await ctx.resume();
    const dest = ctx.createMediaStreamDestination(), src = ctx.createBufferSource(); src.buffer = buffer; src.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: fmt.mime, audioBitsPerSecond: 192000 }), chunks = [];
    rec.ondataavailable = e => e.data.size && chunks.push(e.data);
    const done = new Promise((res, rej) => { rec.onstop = res; rec.onerror = e => rej(e.error || new Error('Encoder failed')); });
    rec.start(1000); const t0 = ctx.currentTime; src.start();
    const timer = setInterval(() => onProgress && onProgress(Math.min(1, (ctx.currentTime - t0) / buffer.duration)), 250);
    src.onended = () => setTimeout(() => rec.state !== 'inactive' && rec.stop(), 250);
    try { await done; } finally { clearInterval(timer); src.disconnect(); }
    return { blob: new Blob(chunks, { type: fmt.mime.split(';')[0] }), ext: fmt.ext };
  }

  // ---------- MIDI (SMF type 1, 96 PPQ) ----------
  const PPQ = 96, TPS = PPQ / 4;
  const vlq = n => { const b = [n & 0x7f]; while ((n >>= 7)) b.unshift((n & 0x7f) | 0x80); return b; };
  const str = s => [...new TextEncoder().encode(s)];
  function track(name, events) { // events: {tick, data:[...]}, note-offs sorted first on ties
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const bytes = [0, 0xff, 0x03, ...vlq(str(name).length), ...str(name)]; let last = 0;
    events.forEach(e => { bytes.push(...vlq(e.tick - last), ...e.data); last = e.tick; });
    bytes.push(0, 0xff, 0x2f, 0);
    return [0x4d, 0x54, 0x72, 0x6b, (bytes.length >>> 24) & 255, (bytes.length >>> 16) & 255, (bytes.length >>> 8) & 255, bytes.length & 255, ...bytes];
  }
  const DRUM_NOTE = { kick: 36, snare: 38, hat: 42 };
  function tickOf(project, step) { return Math.round(step * TPS + (step % 2 ? project.swing * TPS : 0)); }
  function noteEvents(project, role, channel) {
    const ev = [], vel = v => clamp(Math.round(v * 127), 1, 127);
    if (DRUMS.includes(role)) project.drums[role].forEach((bar, b) => bar.forEach((v, s) => { if (!v) return; const t = tickOf(project, b * 16 + s); ev.push({ tick: t, order: 1, data: [0x90 | channel, DRUM_NOTE[role], vel(v)] }, { tick: t + TPS / 2, order: 0, data: [0x80 | channel, DRUM_NOTE[role], 0] }); }));
    else project.notes[role].forEach(n => { const t = tickOf(project, n.s); ev.push({ tick: t, order: 1, data: [0x90 | channel, n.p, vel(n.v)] }, { tick: t + Math.max(1, Math.round(n.len * TPS) - 2), order: 0, data: [0x80 | channel, n.p, 0] }); });
    return ev;
  }
  function conductor(project) {
    const us = Math.round(60000000 / project.bpm), ev = [
      { tick: 0, order: 0, data: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] },
      { tick: 0, order: 0, data: [0xff, 0x58, 4, 4, 2, 24, 8] }
    ];
    const sf = keySig(project.key); ev.push({ tick: 0, order: 0, data: [0xff, 0x59, 2, sf & 255, project.key.mode === 'minor' ? 1 : 0] });
    project.sections.forEach(s => { const t = str(s.label); ev.push({ tick: s.bar * 16 * TPS, order: 0, data: [0xff, 0x06, ...vlq(t.length), ...t] }); });
    return ev;
  }
  function keySig(key) { const majorTonic = key.mode === 'minor' ? (key.tonic + 3) % 12 : key.tonic; const map = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }; return map[majorTonic]; }
  const CHAN = { kick: 9, snare: 9, hat: 9, bass: 0, lead: 1, chords: 2 };
  function header(n) { return [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, n, 0, PPQ]; }
  function midiAll(project) {
    const tracks = [track(project.name + ' - tempo & markers', conductor(project))];
    ROLES.forEach(r => tracks.push(track(ROLE_LABEL[r], noteEvents(project, r, CHAN[r]))));
    return new Uint8Array([...header(tracks.length), ...tracks.flat()]);
  }
  function midiOne(project, role) { return new Uint8Array([...header(2), ...track('tempo', conductor(project)), ...track(ROLE_LABEL[role], noteEvents(project, role, CHAN[role]))]); }

  // ---------- FL Studio piano-roll script (.pyscript, FL Studio 21.2+) ----------
  function flScript(project, role) {
    const rows = [];
    if (DRUMS.includes(role)) project.drums[role].forEach((bar, b) => bar.forEach((v, s) => { if (v) rows.push([DRUM_NOTE[role], b * 16 + s, 0.5, +v.toFixed(2)]); }));
    else project.notes[role].forEach(n => rows.push([n.p, n.s, n.len, +n.v.toFixed(2)]));
    return `"""SamepleAll - ${ROLE_LABEL[role]} for "${project.name}" (${project.bpm} BPM).
Copy to Documents/Image-Line/FL Studio/Settings/Piano roll scripts/, open a channel's piano roll,
then Tools > Scripting > this script. Requires FL Studio 21.2 or newer."""
import flpianoroll as flp

NOTES = ${JSON.stringify(rows)}  # [midi note, start 16th, length in 16ths, velocity 0-1]
SWING = ${project.swing.toFixed(3)}  # fraction of a 16th that odd 16ths are delayed

def createDialog():
    form = flp.ScriptDialog("SamepleAll ${ROLE_LABEL[role]}", "Adds ${rows.length} reconstructed notes.")
    form.AddInputCheckbox("Clear existing notes", True)
    return form

def apply(form):
    if form.GetInputValue("Clear existing notes"):
        flp.score.clearNotes(False)
    step = flp.score.PPQ // 4
    for num, start, length, vel in NOTES:
        n = flp.Note()
        n.number = num
        n.time = int(start * step + (start % 2) * SWING * step)
        n.length = max(1, int(length * step))
        n.velocity = vel
        flp.score.addNote(n)
`;
  }

  // ---------- ZIP (store) ----------
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  function crc32(d) { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = crcT[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function zip(files) { // [{name, data:Uint8Array|string}]
    const parts = [], central = []; let off = 0;
    for (const f of files) {
      const data = typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data, name = new TextEncoder().encode(f.name), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 0, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      parts.push(new Uint8Array(h.buffer), name, data);
      const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), name); off += 30 + name.length + data.length;
    }
    const csize = central.reduce((s, p) => s + p.length, 0), e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
  }

  return { ROLES, ROLE_LABEL, DRUMS, PRESETS, samples, allCandidates, preset, render, renderOne, match, refToneFeatures, hitFeaturesOfBuffer, wav, audioFormat, encode, midiAll, midiOne, flScript, zip, crc32 };
})();
