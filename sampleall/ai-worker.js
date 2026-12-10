// ai-worker.js - the trained models (note transcription, instrument recognition, both stem separators) run here,
// in the background, so the page never freezes while a song is being worked on. Jobs run one at a time.
'use strict';
importScripts('sep.js', 'ml.js', 'mdx.js', 'lyrics.js');
let stopListen = false;
let chain = Promise.resolve();
onmessage = e => {
  if (e.data.op === 'stopListen') { stopListen = true; return; }
  const m = e.data, progress = (msg, p, eta) => postMessage({ id: m.id, progress: [msg, p, eta] });
  // analysing a song you just added (and lyrics, and quick info) must not wait behind a long background split:
  // these run straight away, and the split pauses between its chunks until they are done
  if (m.op === 'ml' || m.op === 'listen' || m.op === 'info' || m.op === 'leadInst' || m.op === 'inst') {
    if (!prioN++) self.__prio = new Promise(r => prioDone = r);
    prioChain = prioChain.then(async () => { try { await run(m, progress); } finally { prioN--; if (!prioN) { self.__prio = null; prioDone(); } } });
    return;
  }
  chain = chain.then(() => run(m, progress));
};
let prioN = 0, prioDone = () => {}, prioChain = Promise.resolve();
async function run(m, progress) {
  {
    try {
      if (m.op === 'inst') return postMessage({ id: m.id, result: await ML.instruments(m.x16, progress) });
      if (m.op === 'leadInst') return postMessage({ id: m.id, result: await ML.leadInst(m.x16, m.spans) });
      if (m.op === 'ml') return postMessage({ id: m.id, result: await ML.analyse(m.x22, m.x16, progress, m.o || {}) });
      if (m.op === 'demucs') {
        const st = await SEP.separate(m.L, m.R, progress), tr = []; Object.values(st).forEach(([a, b]) => tr.push(a.buffer, b.buffer));
        return postMessage({ id: m.id, result: st }, tr);
      }
      if (m.op === 'mdx') { await MDX.load(m.base, progress); const [vl, vr] = await MDX.separate(m.L, m.R, progress); return postMessage({ id: m.id, result: { vl, vr, ep: MDX.ep(), model: MDX.model() } }, [vl.buffer, vr.buffer]); }
      if (m.op === 'listen') {
        stopListen = false; const chs = m.chs, buf = { numberOfChannels: chs.length, sampleRate: m.sr, length: chs[0].length, duration: chs[0].length / m.sr, getChannelData: i => chs[i] };
        const lines = await Lyrics.listen(buf, progress, () => stopListen, m.pref || undefined);
        return postMessage({ id: m.id, result: { lines, model: Lyrics.modelName() } });
      }
      if (m.op === 'info') { let gpu = false; try { gpu = !!(self.navigator && navigator.gpu && await navigator.gpu.requestAdapter()); } catch (e) { } return postMessage({ id: m.id, result: { gpu, isolated: !!self.crossOriginIsolated, threads: (self.navigator && navigator.hardwareConcurrency) || 1 } }); }
      throw new Error('unknown job ' + m.op);
    } catch (err) { postMessage({ id: m.id, error: String(err && err.message || err) }); }
  }
}
