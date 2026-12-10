// worker.js - runs reference analysis and reconstruction scoring off the UI thread.
'use strict';
importScripts('theory.js', 'dsp.js', 'dsp2.js', 'lead.js');
const refs = {}; // reference id -> analysis, kept so scoring needs only the new render
onmessage = async e => {
  const m = e.data;
  try {
    if (m.op === 'ping') return postMessage({ id: m.id, result: 'pong' });
    if (m.op === 'analyze') {
      const a = await DSP.analyzeX(m, (msg, p) => postMessage({ id: m.id, progress: [msg, p] }));
      refs[m.ref] = a;
      return postMessage({ id: m.id, result: a });
    }
    if (m.op === 'compare') {
      if (!refs[m.ref]) throw new Error('reference not loaded in worker');
      const prof = await DSP.profileX(m.x22, m.duration);
      return postMessage({ id: m.id, result: DSP.compare(refs[m.ref], prof, m.grid, m.from, m.to) });
    }
    if (m.op === 'lead') { const res = Lead.track(m.x, m.sr, m.o || {}); return postMessage({ id: m.id, result: res }); }
    if (m.op === 'tuning') return postMessage({ id: m.id, result: Lead.tuning(m.x, m.sr) });
    if (m.op === 'warp') { const ys = DSP2.warpChannels(m.chs, m.anchors, m.sr); return postMessage({ id: m.id, result: ys }, ys.map(y => y.buffer)); }
    if (m.op === 'stretch') { const ys = DSP2.stretchChannels(m.chs, m.factor, m.sr); return postMessage({ id: m.id, result: ys }, ys.map(y => y.buffer)); }
    if (m.op === 'drop') { delete refs[m.ref]; return postMessage({ id: m.id, result: true }); }
    if (m.op === 'transcribe') return postMessage({ id: m.id, result: await DSP2.analyseNotes(m, (msg, p) => postMessage({ id: m.id, progress: [msg, p] })) });
    if (m.op === 'separate') {
      const res = await DSP2.separate(m.L, m.R || m.L, m.sr, p => postMessage({ id: m.id, progress: ['Separating', p] }));
      const transfer = []; Object.values(res.stems).forEach(([a, b]) => transfer.push(a.buffer, b.buffer));
      return postMessage({ id: m.id, result: res }, transfer);
    }
  } catch (err) { postMessage({ id: m.id, error: String(err && err.message || err) }); }
};
