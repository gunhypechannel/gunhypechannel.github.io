// maker.js - Make a track: the guided way. Pick a song, pick what you want out of it, get it; keep it, try again or
// download it. Each goal uses the same tools as its own page, and the result can be opened there to go further.
'use strict';
(() => {
  const st = () => S.mk || (S.mk = { song: null, goal: null, busy: null, pct: 0, res: null, style: 'cinematic', other: null, vars: [], playing: null, lib: null, libAt: -1, loopSrc: 'inst' });
  const songs = () => S.refs.filter(r => r.analysis && r.buffer && r.source !== 'clip');
  const base = r => r.name.replace(/\.[a-z0-9]{2,4}$/i, '');
  const GOALS = [
    ['inst', 'Instrumental', 'The song without its vocals.'],
    ['voc', 'Vocals only', 'Just the singing (an a cappella).'],
    ['remix', 'Remix it', 'Three new versions in a style you pick.'],
    ['mash', 'Mashup', 'Its beat under another song\'s vocals.'],
    ['loop', 'Game loop', 'A seamless loop of its best bars, levelled for games.'],
    ['pieces', 'New song from it', 'Its parts laid out as a fresh intro, verses, choruses and outro.']
  ];
  const STYLES = ['game', 'chiptune', 'cinematic', 'classical', 'jazz', 'acoustic', 'folk', 'ambient', 'electronic', 'edm', 'pop', 'any'];
  function rerender() { if (S.section === 'maker') UI.refresh(); }
  const busy = (msg, p) => { const s = st(); s.busy = msg; s.pct = p || 0; const el = document.getElementById('mkBusy'); if (el) el.querySelector('span').textContent = msg + (p ? ` · ${Math.round(p * 100)}%` : ''); else rerender(); };
  async function loadLib() { const s = st(); s.libAt = S.clipsChanged || 0; s.lib = await Store.listItems('song'); rerender(); }
  // a song from your library is opened first (once analysed it is the open song everywhere)
  async function openV(v) {
    if (!v) return null;
    if (v.startsWith('ref:')) return S.refs.find(x => x.id === v.slice(4)) || null;
    const id = v.slice(v.indexOf(':') + 1), it = await Store.getItem(id); if (!it) return null;
    busy('Opening ' + base(it), 0); await Library.openSong(id, true); let r;
    for (let i = 0; i < 1200 && !(r = S.refs.find(x => x.hash === it.hash && x.analysis)); i++) { if (S.refs.some(x => x.hash === it.hash && x.failed)) break; await sleep(250); }
    return r || null;
  }
  async function stems(r) {
    if (r.instBuf && r.acapBuf) return true;
    busy(Prep.ready(r.hash) ? 'Loading its parts (prepared earlier)' : 'Separating the vocals (once per song; next time it is instant)', 0);
    const t = setInterval(() => { if (r.sepMsg) busy(r.sepMsg, r.sepPct); }, 400);
    try { await Sections.studio.ensureStems(r); } finally { clearInterval(t); }
    return !!(r.instBuf && r.acapBuf);
  }
  async function run(goal) {
    const s = st(), r = S.refs.find(x => x.id === s.song); if (!r) return;
    if (Player.playing) Player.stop(); s.playing = null; s.goal = goal; s.res = null; s.vars = [];
    try {
      if (goal === 'inst' || goal === 'voc') {
        if (!(await stems(r))) throw new Error('the vocals could not be separated');
        s.res = { buf: goal === 'inst' ? r.instBuf : r.acapBuf, name: `${base(r)} (${goal === 'inst' ? 'instrumental' : 'vocals'})`, src: goal === 'inst' ? 'inst' : 'acap', open: goal === 'inst' ? 'instrumental' : 'stems' };
      }
      else if (goal === 'remix') {
        activate(r);
        /* the tune is read from the voice alone when the vocals can be separated: far truer than from the whole mix */
        if (r.source !== 'demo' && r.source !== 'midi' && await stems(r).catch(() => false)) { busy('Reading the tune from the voice', 0.02); const want = () => r.tr && !r.tr.fromMidi && r.tr.detail !== 'stems' && /mdx/.test(r.stemModel || ''); for (let i = 0; i < 8 && want() && !r.trBusy; i++) await sleep(500); for (let i = 0; i < 900 && r.trBusy; i++) await sleep(500); }
        busy('Writing three versions', 0.02); await sleep(30);
        const vars = Remix.vary(s.style, 3); if (!vars.length) throw new Error('this song has no notes to remix yet (they are still being read)');
        s.vars = vars.map(v => ({ v, buf: null })); rerender();
        for (let i = 0; i < s.vars.length; i++) { busy(`Playing version ${i + 1} of 3 with its instruments`, i / 3); s.vars[i].buf = await Remix.bufferOf(s.vars[i].v, p => busy(`Playing version ${i + 1} of 3 with its instruments`, (i + p) / 3)); rerender(); }
      }
      else if (goal === 'mash') {
        if (!s.other) { s.busy = null; rerender(); return; }
        const o = await openV(s.other); if (!o || o === r) throw new Error('pick a different song for the vocals');
        s.busy = null; S.fuse = S.fuse || null; activate(r);
        await Sections.fuse.drawerUse('ref:' + r.id, 'beat'); await Sections.fuse.drawerUse('ref:' + o.id, 'voc', true); return;
      }
      else if (goal === 'loop') {
        let buf = r.buffer; if (s.loopSrc === 'inst') { if (!(await stems(r))) throw new Error('the vocals could not be separated'); buf = r.instBuf; }
        const q = Song.seq(r), off = Song.beatToSec(q, 0), from = GameLoop.bestBars(buf, q.bpm, q.meter || 4, 8, off);
        s.res = { loop: true, buf, name: `${base(r)}${s.loopSrc === 'inst' ? ' (instrumental)' : ''}`, q, off, from };
        s.busy = null; rerender(); GameLoop.open(buf, { bpm: q.bpm, meter: q.meter || 4, offset: off, seq: q, startBar: from, bars: 8, name: s.res.name }); return;
      }
      else if (goal === 'pieces') {
        if (!(await stems(r))) throw new Error('the vocals could not be separated');
        busy('Cutting it into parts', 0.5); const d = r.buffer.duration, cut = Sections.studio.cut;
        const inst = await cut.keepClip(r, { t0: 0, t1: d, src: 'inst', name: base(r) + ' · music' }), voc = await cut.keepClip(r, { t0: 0, t1: d, src: 'acap', name: base(r) + ' · vocals' });
        s.busy = null; go('builder'); await Sections.builder.fromClips([inst, voc], base(r) + ' (new song)'); return;
      }
    } catch (e) { console.error(e); toast('That did not work: ' + esc(e.message || e), 7000); }
    s.busy = null; rerender();
  }
  function stopPlay() { const s = st(); if (Player.playing) Player.stop(); s.playing = null; }
  function playBuf(key, buf) { const s = st(); if (s.playing === key && Player.playing) { stopPlay(); return rerender(); } s.playing = key; rerender(); Player.play([{ buf }], { from: 0, onEnd: () => { s.playing = null; rerender(); } }).then(rerender); }
  function resultHtml(s, r) {
    const pb = (k, l) => `<button data-mkp="${k}" class="${s.playing === k && Player.playing ? 'on' : ''}">${s.playing === k && Player.playing ? '■ Stop' : '▶ ' + l}</button>`;
    const dl = k => `<button data-mkdl="${k}|wav">WAV</button><button data-mkdl="${k}|mp3">MP3</button>`;
    if (s.goal === 'remix' && s.vars.length) return `<div class="card stack"><h2>Three ${esc(s.style === 'any' ? 'surprise' : s.style)} versions</h2>
      ${s.vars.map((x, i) => `<div class="mk-res"><b>${esc(x.v.name)}</b><span class="small muted">${x.v.parts.map(p => Inst.info(p.inst).name).join(', ')}</span><div class="row">${x.buf ? `${pb('v' + i, 'Play')}<button data-mkkeep="v${i}" class="primary">Keep</button>${dl('v' + i)}<button data-mkloop="v${i}">Game loop</button>` : '<span class="small muted">rendering…</span>'}</div></div>`).join('')}
      <div class="row"><button id="mkAgain">↻ Three more</button><button class="ghost" data-mkopen="remix">Edit in the Remix Lab</button></div></div>`;
    if (!s.res) return '';
    if (s.res.loop) return `<div class="card stack"><h2>Game loop</h2><p class="small muted">Starts on bar ${s.res.from + 1}, the strongest 8 bars of ${esc(base(r))}. Change the length or start in the loop window.</p><div class="row"><button class="primary" id="mkLoopAgain">Open the loop window</button></div></div>`;
    return `<div class="card stack"><h2>${esc(s.res.name)}</h2><span class="small muted mono">${fmtSec(s.res.buf.duration)}</span>
      <div class="row">${pb('res', 'Play')}<button data-mkkeep="res" class="primary">Keep in my library</button>${dl('res')}<button data-mkloop="res">Game loop</button><button data-mkvid="res">Video</button><button class="ghost" data-mkopen="${s.res.open}">Open its page</button></div></div>`;
  }
  function render(m) {
    const s = st(), list = songs(); if (!s.lib || s.libAt !== (S.clipsChanged || 0)) { if (!s.libL) { s.libL = 1; loadLib().finally(() => { s.libL = 0; }); } }
    if (!s.song || !S.refs.some(x => x.id === s.song)) s.song = (curSong() || list[0] || {}).id || null;
    const r = S.refs.find(x => x.id === s.song), lib = (s.lib || []).filter(x => !S.refs.some(y => y.hash === x.hash));
    const opts = (sel, skip) => `${list.length ? `<optgroup label="Open now">${list.filter(x => x.id !== skip).map(x => `<option value="ref:${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(base(x))}${x.source === 'demo' ? ' (example)' : ''}</option>`).join('')}</optgroup>` : ''}${lib.length ? `<optgroup label="In your library">${lib.map(x => `<option value="lib:${x.id}">${esc(base(x))}</option>`).join('')}</optgroup>` : ''}`;
    const q = r && Song.seq(r);
    m.innerHTML = `<div class="stack">
      <div class="card stack"><div class="row between"><h2>Make a track</h2><span class="pill">Guided</span></div>
        <div class="stack tight"><h3>1 · Pick a song</h3>
          ${list.length || lib.length ? `<div class="row"><select id="mkSong" style="max-width:100%">${opts(s.song)}</select>${q ? `<span class="small muted mono">${Math.round(q.bpm)} BPM · ${esc(Theory.keyName(q.key))} · ${fmtSec(r.buffer.duration)}${r.instBuf || Prep.ready(r.hash) ? ' · parts ready ✓' : ''}</span>` : ''}</div>` : ''}
          <div class="row"><label class="btn ${list.length ? '' : 'primary'}" for="addIn">Add a song from your computer</label><button id="mkHum">🎤 Hum or sing an idea</button></div></div>
        ${r ? `<div class="stack tight"><h3>2 · What do you want?</h3><div class="mk-goals">${GOALS.map(([k, l, d]) => `<button data-goal="${k}" class="${s.goal === k ? 'on' : ''}" ${s.busy ? 'disabled' : ''}><b>${l}</b><span>${d}</span></button>`).join('')}</div>
          ${s.goal === 'remix' ? `<div class="chips"><span class="small muted">Style:</span>${STYLES.map(x => `<button class="chip ${s.style === x ? 'on' : ''}" data-mkst="${x}">${x === 'any' ? 'surprise me' : x}</button>`).join('')}</div><div class="row"><button class="primary" data-mkgo="remix" ${s.busy ? 'disabled' : ''}>Make three versions</button></div>` : ''}
          ${s.goal === 'mash' ? `<div class="row"><label class="small muted" for="mkOther">Vocals from</label><select id="mkOther"><option value="">Pick a song…</option>${opts(s.other && s.other.startsWith('ref:') ? s.other.slice(4) : null, r.id)}</select><button class="primary" data-mkgo="mash" ${s.other && !s.busy ? '' : 'disabled'}>Make the mashup</button></div><p class="small muted">${esc(base(r))} gives the beat; the other song's voice is fitted to its tempo, key and bars.</p>` : ''}
          ${s.goal === 'loop' ? `<div class="row"><div class="seg"><button data-mkls="inst" class="${s.loopSrc === 'inst' ? 'on' : ''}">Without vocals</button><button data-mkls="full" class="${s.loopSrc === 'full' ? 'on' : ''}">Whole song</button></div><button class="primary" data-mkgo="loop" ${s.busy ? 'disabled' : ''}>Make the loop</button></div>` : ''}
          </div>` : ''}
        ${s.busy ? `<div class="note info" id="mkBusy"><span>${esc(s.busy)}${s.pct ? ` · ${Math.round(s.pct * 100)}%` : ''}</span></div>` : ''}
      </div>
      ${r ? resultHtml(s, r) : ''}
    </div>`;
    wire(m, r);
  }
  function wire(m, r) {
    const s = st(), $ = q => m.querySelector(q);
    if ($('#mkHum')) $('#mkHum').onclick = () => Hum.open();
    m.querySelectorAll('[data-mkvid]').forEach(b => b.onclick = () => { const x = pick(b.dataset.mkvid); Video.open(x.buf, { title: x.name, lines: [] }); });
    if ($('#mkSong')) $('#mkSong').onchange = async e => { const v = e.target.value; stopPlay(); s.res = null; s.vars = []; s.goal = null; const x = await openV(v); s.busy = null; if (x) { s.song = x.id; activate(x); } rerender(); };
    m.querySelectorAll('[data-goal]').forEach(b => b.onclick = () => { const g = b.dataset.goal; s.goal = g; s.res = null; s.vars = []; stopPlay(); if (['inst', 'voc', 'pieces'].includes(g)) run(g); else rerender(); });
    m.querySelectorAll('[data-mkst]').forEach(b => b.onclick = () => { s.style = b.dataset.mkst; rerender(); });
    m.querySelectorAll('[data-mkls]').forEach(b => b.onclick = () => { s.loopSrc = b.dataset.mkls; rerender(); });
    if ($('#mkOther')) $('#mkOther').onchange = e => { s.other = e.target.value || null; rerender(); };
    m.querySelectorAll('[data-mkgo]').forEach(b => b.onclick = () => run(b.dataset.mkgo));
    if ($('#mkAgain')) $('#mkAgain').onclick = () => run('remix');
    if ($('#mkLoopAgain')) $('#mkLoopAgain').onclick = () => { const x = s.res; GameLoop.open(x.buf, { bpm: x.q.bpm, meter: x.q.meter || 4, offset: x.off, seq: x.q, startBar: x.from, bars: 8, name: x.name }); };
    const pick = k => k === 'res' ? { buf: s.res.buf, name: s.res.name } : (() => { const x = s.vars[+k.slice(1)]; return { buf: x.buf, name: `${base(r)} · ${x.v.name}`, v: x.v }; })();
    m.querySelectorAll('[data-mkp]').forEach(b => b.onclick = () => { const k = b.dataset.mkp; playBuf(k, pick(k).buf); });
    m.querySelectorAll('[data-mkdl]').forEach(b => b.onclick = () => { const [k, fmt] = b.dataset.mkdl.split('|'), x = pick(k); Sections.studio.cut.rightsInline(b.parentElement, () => Sections.studio.cut.downloadPart(b, x.buf, IO.safeName(x.name), fmt)); });
    m.querySelectorAll('[data-mkloop]').forEach(b => b.onclick = () => { const x = pick(b.dataset.mkloop), q = Song.seq(r), isV = !!x.v; GameLoop.open(x.buf, { bpm: isV ? x.v.bpm : q.bpm, meter: isV ? (x.v.meter || 4) : (q.meter || 4), offset: isV ? 0 : Song.beatToSec(q, 0), seq: isV ? null : q, tail: isV ? 2.5 : 0, name: x.name }); });
    m.querySelectorAll('[data-mkkeep]').forEach(b => b.onclick = async () => {
      const k = b.dataset.mkkeep; b.disabled = true;
      try {
        if (k === 'res') { await Sections.studio.cut.keepClip(r, { t0: 0, t1: r.buffer.duration, src: s.res.src, name: s.res.name }); toast(`Kept "${esc(s.res.name)}" in My Library (Clips). Use it in the Song Builder, the Mashup or the Sampler.`, 6000); }
        else { const x = pick(k); await Remix.keep(x.v, x.name); toast(`Kept "${esc(x.name)}" in My Library (Remixes).`, 5000); }
        b.textContent = '✓ Kept';
      } catch (e) { b.disabled = false; toast('Could not keep it: ' + esc(e.message || e)); }
    });
    m.querySelectorAll('[data-mkopen]').forEach(b => b.onclick = () => { if (r) activate(r); go(b.dataset.mkopen); });
  }
  Player.onState(() => { const s = st(); if (!Player.playing && s.playing) { s.playing = null; if (S.section === 'maker') rerender(); } });
  Sections.maker = {
    render, history: () => ({ undo: false, redo: false }), save: () => go('library'),
    toggle() { const s = st(); if (Player.playing) stopPlay(); else if (s.res && s.res.buf && !s.res.loop) playBuf('res', s.res.buf); rerender(); },
    async drawerUse(v) { const s = st(); if (S.section !== 'maker') go('maker'); const x = await openV(v); s.busy = null; if (x) { s.song = x.id; s.res = null; s.vars = []; activate(x); } rerender(); }
  };
})();
