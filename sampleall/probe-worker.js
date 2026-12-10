// temporary diagnostic (safe to delete): times each step of loading the vocal model inside a worker
importScripts('sep.js', 'mdx.js');
const t0 = performance.now(), mark = s => postMessage([s, Math.round(performance.now() - t0) / 1000]);
onmessage = async e => { const mode = e.data; try {
  const ort = await SEP.loadOrt(); if (/1$/.test(mode)) ort.env.wasm.numThreads = 1; mark('ort, threads ' + ort.env.wasm.numThreads);
  const man = await (await fetch('models/mdx/manifest.json')).json(); mark('manifest');
  const chunks = []; for (const p of man.parts) { const b = atob((await (await fetch('models/mdx/' + p)).text()).trim()); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); chunks.push(u); }
  const bytes = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0)); let o = 0; for (const c of chunks) { bytes.set(c, o); o += c.length; } mark('bytes');
  if (mode === 'cache') { const c = await caches.open('probe'); mark('caches open'); await c.put('probe-model', new Response(bytes)); mark('cache put'); await caches.delete('probe'); mark('cache deleted'); return mark('done'); }
  const ad = await navigator.gpu.requestAdapter(); mark('adapter ' + !!ad);
  const s2 = await ort.InferenceSession.create(bytes, { executionProviders: [/^cpu/.test(mode) ? 'wasm' : 'webgpu'], graphOptimizationLevel: 'all' }); mark(mode + ' session');
  const x = new ort.Tensor('float32', new Float32Array(4 * 3072 * 256), [1, 4, 3072, 256]);
  let t = performance.now(); await s2.run({ [s2.inputNames[0]]: x }); mark('chunk ' + ((performance.now() - t) / 1000).toFixed(2));
  t = performance.now(); await s2.run({ [s2.inputNames[0]]: x }); mark('chunk again ' + ((performance.now() - t) / 1000).toFixed(2));
  mark('done');
} catch (err) { mark('ERROR ' + (err.message || err)); } };
