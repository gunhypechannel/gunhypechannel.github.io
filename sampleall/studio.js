// studio.js - Studio: add songs (file, recording, MIDI), see the analysis, separate stems, and pick what to do next.
'use strict';
function setClock(t) { const el = document.getElementById('clock'); if (el && el.textContent !== t) el.textContent = t; }
const curSong = () => (S.song && S.song.analysis) ? S.song : null;
(() => {
  const st = { recTimer: 0, mapRange: null, sel: null, loopSel: false, focus: null };
  const stepsBar = (r) => {
    const stage = !r ? 0 : !r.analysis ? 1 : !r.tr ? 1 : 2;
    const names = ['Upload', 'Analyze', 'Choose an action', 'Customize', 'Preview', 'Learn or create', 'Save'];
    return ''; // the numbered workflow chips were dropped in the simplified layout (the pages themselves lead the way)
  };
  // a small generated cover: two planets whose colours come from the song's key, so each song looks its own
  function coverHtml(r, key) {
    let h = 0; const id = String(r.hash || r.name || ''); for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    const h1 = 195 + (key.tonic * 37 + (key.mode === 'minor' ? 0 : 61) + (h % 23)) % 135, h2 = 195 + ((h1 - 195) + 55 + (h % 30)) % 135; // blues, violets and magentas only
    return `<div class="cover" aria-hidden="true" style="--h1:${h1};--h2:${h2}"><i></i><i></i><i></i></div>`;
  }
  function addCard() {
    return `<div class="card stack" id="addCard">
      <div class="drop" id="sDrop"><h2>Add a song</h2><span class="muted small">MP3, WAV, FLAC, AAC/M4A, Ogg, Opus, AIFF, a video's sound — or a MIDI file to skip transcription. Drop files here on a computer.</span>
        <div class="row" style="justify-content:center">
          <input type="file" id="sFile" class="vh" accept="audio/*,video/*,.mid,.midi" multiple><label class="btn primary big" for="sFile">Choose a file</label>
          <button class="big" id="sRec"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6" fill="var(--bad)"/></svg>Record</button>
          <input type="file" id="sCap" class="vh" accept="audio/*" capture>
          <input type="file" id="sMidi" class="vh" accept=".mid,.midi,audio/midi"><label class="btn big" for="sMidi">Import MIDI</label>
        </div>
        <div id="recUi" class="row" hidden><span class="mono" id="recT">0:00.0</span><span class="muted small">Recording from your microphone…</span><button class="primary" id="recStop">Stop and analyze</button></div>
      </div>
      <p class="small muted hint">Audio stays on this device. Imported songs are kept in My Library so you can reopen them without uploading again. Use recordings you own or have permission to use.</p>
    </div>`;
  }
  function wireAdd(m) {
    const f = m.querySelector('#sFile'); if (!f) return;
    f.onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importFiles(fs); };
    m.querySelector('#sMidi').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importFiles(fs); };
    m.querySelector('#sCap').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importFiles(fs); };
    watchPicker(f);
    const d = m.querySelector('#sDrop'); d.ondragenter = d.ondragover = e => { e.preventDefault(); d.classList.add('over'); }; d.ondragleave = () => d.classList.remove('over');
    m.querySelector('#sRec').onclick = async () => {
      try {
        await Recorder.start(); m.querySelector('#recUi').hidden = false; m.querySelector('#sRec').disabled = true;
        clearInterval(st.recTimer); st.recTimer = setInterval(() => { const el = document.getElementById('recT'); if (el) el.textContent = fmtSec(Recorder.elapsed); }, 100);
        m.querySelector('#recStop').onclick = async () => { clearInterval(st.recTimer); const file = await Recorder.stop(); if (file) importFiles([file]); refreshSoon(); };
      } catch (e) {
        // microphone blocked (the Claude artifact frame) or refused: hand off to the phone's own recorder
        toast(IN_CLAUDE ? 'The microphone is blocked inside Claude. Opening your device recorder instead; the installed app can record directly.' : 'Microphone not available. Opening your device recorder instead.', 6500);
        m.querySelector('#sCap').click();
      }
    };
  }
  let refreshT = 0; const refreshSoon = () => { clearTimeout(refreshT); refreshT = setTimeout(() => (S.section === 'studio' || S.section === 'stems' || S.section === 'instrumental') && UI.refresh(), 60); };

  function songPicker() {
    const list = S.refs.filter(r => (r.analysis || !r.failed) && r.source !== 'clip'); /* clips opened by the Mashup aren't songs */
    if (list.length < 2) return '';
    return `<label class="small muted" for="songSel">Song</label><select id="songSel">${list.map(r => `<option value="${r.id}" ${r === S.song ? 'selected' : ''} ${r.analysis ? '' : 'disabled'}>${esc(r.name)}${r.analysis ? '' : ' (analyzing…)'}</option>`).join('')}</select>`;
  }
  function render(m) {
    const r = curSong(), busy = S.refs.find(x => !x.analysis && !x.failed);
    if (!r) { m.innerHTML = `<div class="stack">${stepsBar(null)}${addCard()}<div class="card"><h2>${busy ? 'Analyzing ' + esc(busy.name) + '…' : 'Getting ready…'}</h2><p class="muted">The overview appears here when analysis finishes.</p></div></div>`; wireAdd(m); return; }
    const a = r.analysis, seq = Song.seq(r), tr = r.tr, key = seq.key;
    const notesN = seq.parts.filter(p => p.role !== 'drums').reduce((s, p) => s + p.notes.length, 0);
    const progC = (seq.chords || []).filter(c => !c.nc).slice(0, 12), prog = progC.map(c => Theory.chordName(c, key));
    const canFix = r.source !== 'midi' && r.source !== 'demo';
    const rel = { tonic: key.mode === 'major' ? (key.tonic + 9) % 12 : (key.tonic + 3) % 12, mode: key.mode === 'major' ? 'minor' : 'major' };
    const keyAlts = [rel, a.key, a.key.alt].filter(k => k && !(k.tonic === key.tonic && k.mode === key.mode)).filter((k, i, arr) => arr.findIndex(q => q.tonic === k.tonic && q.mode === k.mode) === i).slice(0, 2);
    const meterTxt = tr && tr.meter ? `${tr.meter.beats}/4` : '4/4';
    m.innerHTML = `<div class="stack">
      ${stepsBar(r)}
      <div class="hero">
        <div class="card stack">
          <div class="row between"><div class="songhead">${coverHtml(r, key)}<div class="stack tight" style="min-width:0"><h3>${r.source === 'demo' ? 'Example song' : r.source === 'midi' ? 'MIDI song' : 'Your song'}</h3><h1 style="overflow-wrap:anywhere">${esc(seq.name)}</h1></div></div><div class="row">${songPicker()}</div></div>
          <div class="statrow">
            <div class="stat"><b class="mono">${seq.bpm}</b><span>BPM ${a.tempo.forced ? '· set by you' : a.tempo.confidence != null && r.source !== 'midi' ? `· ${Math.round(a.tempo.confidence * 100)}% sure` : ''}</span>${canFix ? `<span class="fixrow">Wrong? <button class="linkbtn" data-fixbpm="${+(seq.bpm / 2).toFixed(2)}" title="The beat is felt twice as slow">½×</button><button class="linkbtn" data-fixbpm="${+(seq.bpm * 2).toFixed(2)}" title="The beat is felt twice as fast">2×</button><button class="linkbtn" id="tapBar1" title="Tap along on the first beat of each bar to put the bar lines right">Bar 1</button></span>` : ''}${a.grid.tm ? `<span class="small muted" title="This song speeds up and slows down a little; the beat grid follows it">follows the band's timing</span>` : ''}</div>
            <div class="stat"><b>${esc(Theory.keyName(key))}</b><span>Key ${key.fixed ? '· set by you' : r.source !== 'midi' ? `· ${Math.round(a.key.confidence * 100)}% sure` : ''}</span>${canFix ? `<span class="fixrow">${key.fixed ? '<button class="linkbtn" data-fixkey="auto">Back to detected</button>' : 'Or: ' + keyAlts.map(k => `<button class="linkbtn" data-fixkey="${k.tonic}:${k.mode}">${esc(Theory.keyName(k))}</button>`).join('')}</span>` : ''}</div>
            <div class="stat"><b class="mono">${meterTxt}</b><span>Time signature ${tr && tr.meter && r.source !== 'midi' ? `· ${tr.meter.conf > 0.3 ? 'measured' : 'assumed'}` : ''}</span></div>
            <div class="stat"><b class="mono">${fmtSec(r.buffer.duration)}</b><span>${Math.ceil(seq.lengthBeats / seq.meter)} bars</span></div>
            <div class="stat"><b class="mono">${tr ? notesN : '…'}</b><span>${tr ? 'notes found' : r.trFailed ? 'transcription failed' : 'transcribing…'}</span></div>
          </div>
          <div class="stack tight"><h3>Chords</h3><div class="chips">${prog.length ? prog.map((c, i) => canFix ? `<button class="chip${progC[i].fixed ? ' fixed' : progC[i].conf < 0.35 ? ' unsure' : ''}" data-chb="${progC[i].b}" title="${progC[i].fixed ? 'Set by you' : progC[i].conf < 0.35 ? 'Not sure about this one: tap to change' : 'Tap to change'}">${esc(c)}</button>` : `<span class="chip">${esc(c)}</span>`).join('') : '<span class="muted small">Chords appear once notes are transcribed.</span>'}${seq.chords && seq.chords.length > 12 ? '<span class="muted small">…</span>' : ''}</div></div>
        </div>
        <div class="card stack" id="quickCard">
          <h3>What do you want to do?</h3>
          ${quickHtml(r)}
        </div>
      </div>
      ${r.source === 'midi' ? '' : `<div class="card stack instbox" id="instCard">${instHtml(r)}</div>`}
      ${leadPickHtml(r)}
      <div class="card stack" id="mixCard" data-full="0">${mixerHtml(r, seq, false)}</div>
      <details class="card more" id="moreCard"${st.moreOpen ? ' open' : ''}><summary><b>Details</b><span class="small muted">instrument detection, parts, accuracy check</span></summary>
        <div class="grid">
          <div class="stack"><div class="row between"><h2>Instrument detection</h2>${tr && tr.instruments && tr.instruments.list.length ? `<span class="pill">${tr.instruments.model ? 'Sound model + timbre' : 'Timbre-based estimates'}</span>` : ''}</div>
            ${instrumentsHtml(r)}
          </div>
          <div class="stack"><div class="row between"><h2>Parts & notes</h2><div class="row"><button id="toAllPiano" ${notesN ? '' : 'disabled'}>All notes on piano</button><button id="toExplorer">Open Notes</button></div></div>
            <div class="instlist">${seq.parts.map(p => { const s = Song.stats(p); return `<button class="inst" data-part="${p.id}" style="--c:${p.color}"><i></i><span><b>${esc(p.name)}</b><br><span class="small muted">${s.n ? `${s.n} ${p.role === 'drums' ? 'hits' : 'notes'}${p.role !== 'drums' ? ` · ${Theory.name(s.lo, key)}–${Theory.name(s.hi, key)}` : ''} · plays as ${esc(Inst.info(p.inst).name)}` : 'nothing detected'}</span></span>${s.n && p.role !== 'drums' ? confPill(s.conf) : ''}</button>`; }).join('')}</div>
            <p class="small muted hint">Separation and transcription of a mixed recording are estimates. Dense passages can merge or miss notes; every note can be checked and edited on the Notes page.</p>
            ${detailRow(r)}
            ${checkHtml(r)}
            <button class="linkbtn small" data-go="rebuild">Beat analysis (advanced)</button>
          </div>
        </div>
      </details>
      ${addCard()}
    </div>`;
    wireAdd(m); wireDetail(m, r); wireQuick(m, r); wireInst(m, r);
    const mc = m.querySelector('#moreCard'); if (mc) mc.ontoggle = () => { st.moreOpen = mc.open; };
    const sel = m.querySelector('#songSel'); if (sel) sel.onchange = () => { const nr = S.refs.find(x => x.id === sel.value); if (nr && nr.analysis) { Player.stop(); activate(nr); } };
    m.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    const tb = m.querySelector('#tapBar1'); if (tb) tb.onclick = () => tapBar1(r);
    m.querySelectorAll('[data-fixbpm]').forEach(b => b.onclick = async () => { const bpm = +b.dataset.fixbpm; if (await Dialog.confirm(`Set the tempo to ${bpm} BPM?`, `Use this when the beat you tap along to is ${bpm < seq.bpm ? 'half' : 'twice'} as fast as ${seq.bpm} BPM. Bars, drums, bass and chords are measured again on the new grid; the notes found stay.`, 'Re-measure')) fixTempo(r, bpm); });
    m.querySelectorAll('[data-fixkey]').forEach(b => b.onclick = () => { const v = b.dataset.fixkey; if (v === 'auto') return fixKey(r, null); const [t, md] = v.split(':'); fixKey(r, { tonic: +t, mode: md }); toast('Key set to ' + Theory.keyName({ tonic: +t, mode: md }) + '. Chords, the piano lessons and remixes use it now.', 5000); });
    m.querySelectorAll('[data-chb]').forEach(b => b.onclick = () => {
      const bt = +b.dataset.chb, cur = seq.chords.find(c => Math.abs(c.b - bt) < 1e-6); if (!cur) return;
      const opts = []; for (let d = 0; d < 7; d++) { const c = Theory.diatonic(key, d); if (c.quality !== 'dim') opts.push(c); }
      [{ root: (key.tonic + (key.mode === 'major' ? 10 : 7)) % 12, quality: '' }, { root: (key.tonic + 5) % 12, quality: key.mode === 'major' ? 'm' : '' }].forEach(c => { if (!opts.some(o => o.root === c.root && o.quality === c.quality)) opts.push(c); });
      if (!opts.some(o => o.root === cur.root && o.quality === cur.quality)) opts.unshift({ root: cur.root, quality: cur.quality });
      const nm = c => Theory.chordName(c, key);
      Dialog.open(`<h2>Chord at bar ${Math.floor(bt / seq.meter) + 1}, beat ${Math.round(bt % seq.meter) + 1}</h2><p class="muted small">Heard as ${esc(nm(cur))}${cur.fixed ? ' (set by you)' : cur.conf != null ? ` · ${Math.round(Math.min(1, cur.conf) * 100)}% sure` : ''}. Tap ▶ to hear the song there, then pick the chord that fits.</p>
        <div class="row"><button id="chPlay">▶ Play this bar</button></div>
        <div class="chips">${opts.map((c, i) => `<button class="chip ${c.root === cur.root && c.quality === cur.quality ? 'on' : ''}" data-cho="${i}">${esc(nm(c))}</button>`).join('')}</div>
        <div class="row" style="justify-content:flex-end">${cur.fixed ? '<button id="chAuto">Back to detected</button>' : ''}<button id="chClose">Close</button></div>`, sh => {
        sh.querySelector('#chPlay').onclick = () => { const t = Song.beatToSec(seq, bt); Player.play([{ buf: r.buffer }], { from: Math.max(0, t - 0.1), loop: [Math.max(0, t - 0.1), Song.beatToSec(seq, bt + Math.max(2, cur.l || 2))] }); };
        sh.querySelectorAll('[data-cho]').forEach(x => x.onclick = () => { Player.stop(); Dialog.close(); fixChord(r, bt, opts[+x.dataset.cho]); });
        const au = sh.querySelector('#chAuto'); if (au) au.onclick = () => { Player.stop(); Dialog.close(); fixChord(r, bt, null); };
        sh.querySelector('#chClose').onclick = () => { Player.stop(); Dialog.close(); };
      });
    });
    m.querySelector('#toExplorer').onclick = () => go('explorer', { exPart: null, exSource: 'song' });
    m.querySelector('#toAllPiano').onclick = () => go('explorer', { exPart: '__all', exSource: 'song' });
    m.querySelectorAll('[data-part]').forEach(b => b.onclick = () => go('explorer', { exPart: b.dataset.part, exSource: 'song' }));
    m.querySelectorAll('[data-inst]').forEach(b => b.onclick = () => { const id = b.dataset.inst, map = { drums: 'drums', bass: 'bass', piano: 'harmony', guitar: 'harmony', strings: 'melody', vocals: 'melody', synth: 'harmony', winds: 'melody' }; go('explorer', { exPart: map[id] || 'melody', exSource: 'song' }); });
    const lp = m.querySelector('#lpGo'); if (lp) lp.onclick = () => pickLead(r, m.querySelector('#lpInst').value, m.querySelector('#lpRange').value);
    wireMixer(m.querySelector('#mixCard'), r); autoSeparate(r);
    // the cover breathes with the music: bass swells the big planet, the mids and highs light up the glow
    const cov = m.querySelector('.cover'); let sm = 0;
    if (cov && !matchMedia('(prefers-reduced-motion: reduce)').matches) Player.onFrame(() => { const lv = Player.level(); if (!lv) return; sm = sm * 0.6 + lv.low * 0.4; cov.style.setProperty('--pulse', sm.toFixed(3)); cov.style.setProperty('--glow', (lv.mid * 0.7 + lv.high * 0.6).toFixed(3)); }, 'cover');
    if (st.covUn) st.covUn(); st.covUn = Player.onState(() => { if (!Player.playing && cov) { cov.style.setProperty('--pulse', 0); cov.style.setProperty('--glow', 0); } });
  }
  function instrumentsHtml(r) {
    const tr = r.tr;
    if (!tr) return `<p class="muted">${r.trFailed ? 'Instrument detection could not run on this file.' : 'Listening for instruments…'}</p>`;
    if (tr.fromMidi) { const seq = Song.seq(r); return `<div class="instlist">${seq.parts.map(p => `<div class="inst" style="--c:${p.color}"><i></i><span><b>${esc(Inst.info(p.inst).name)}</b><br><span class="small muted">from the MIDI file's program numbers</span></span><span class="pill lk-hi">Exact</span></div>`).join('')}</div>`; }
    return `<div class="instlist">${tr.instruments.list.map(i => `<button class="inst" data-inst="${i.id}" style="--c:${({ drums: '#e9724c', bass: '#b18cf0', piano: '#e8d6a8', guitar: '#d9a35f', strings: '#e9724c', vocals: '#6fb6ff', synth: '#7ee081', winds: '#8fd3d6' })[i.id]}"><i></i><span><b>${esc(i.name)}</b><br><span class="small muted">${esc(i.why)}</span></span><span class="pill ${i.like > 0.6 ? 'lk-hi' : i.like > 0.3 ? 'lk-mid' : 'lk-lo'}">${likeWord(i.like)} · ${Math.round(i.like * 100)}%</span></button>`).join('')}</div>
      ${timelineHtml(r)}
      <p class="small muted">${tr.instruments.model ? 'These blend a trained sound-recognition model (YAMNet, which hears instrument types in real recordings) with' : 'These come from'} how notes behave (attack and decay, vibrato, how many sound at once, register, stereo position). They are guesses, not certainties: a synth can imitate strings, and a dense mix hides quiet parts.</p>`;
  }
  // "What plays the melody?": shown once the song has a separated lead part to follow
  const LEAD_PICK = ['voice', 'flute', 'whistle', 'violin', 'sax', 'clarinet', 'trumpet', 'horn', 'trombone', 'cello', 'guitar', 'piano', 'organ', 'synth', 'harmonica', 'accordion', 'bagpipes', 'choir'];
  function leadPickHtml(r) {
    const tr = r.tr; if (!tr || tr.fromMidi) return '';
    if (!(r.stemBufs && r.stemBufs.vocals)) return '';
    const f = (r.fix && r.fix.lead) || {}, L = tr.lead, nm = k => (typeof LEAD_NAME !== 'undefined' && LEAD_NAME[k]) || k;
    return `<div class="card leadpick" id="leadCard"><b>What plays the melody?</b>
      <select id="lpInst" aria-label="Lead instrument"><option value="">Let it guess${L && !f.inst ? ` (${esc(L.name)})` : ''}</option>${LEAD_PICK.map(k => `<option value="${k}" ${f.inst === k ? 'selected' : ''}>${esc(nm(k))}</option>`).join('')}</select>
      <select id="lpRange" aria-label="Melody register"><option value="">Any range</option>${[['low', 'Low (bass, cello, low voice)'], ['mid', 'Middle (most voices, sax, violin)'], ['high', 'High (flute, whistle, high voice)']].map(([k, t]) => `<option value="${k}" ${f.rangeName === k ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <button class="btn small" id="lpGo" ${r.trBusy ? 'disabled' : ''}>${r.trBusy ? 'Working…' : 'Read the melody again'}</button>
      <span class="small muted">${L ? `${L.notes.length} melody notes${L.picked ? ', instrument chosen by you' : ''}` : 'No single lead line found yet'}</span></div>`;
  }
  // when each instrument plays: the lead from its own notes, the rest from the sound model on the accompaniment part
  // (or on the whole mix before the song is split), as bars across the song
  const FAM = { drums: ['Drums / percussion', '#e9724c'], bass: ['Bass', '#b18cf0'], piano: ['Piano / keys', '#e8d6a8'], guitar: ['Guitar', '#d9a35f'], strings: ['Strings', '#ff8fa3'], vocals: ['Vocals', '#6fb6ff'], synth: ['Synth', '#7ee081'], winds: ['Winds / brass', '#8fd8ff'] };
  function mergeSpans(sp, gap = 2, min = 1.5) { sp.sort((a, b) => a[0] - b[0]); const out = []; sp.forEach(([a, b]) => { const l = out[out.length - 1]; if (l && a - l[1] <= gap) l[1] = Math.max(l[1], b); else out.push([a, b]); }); return out.filter(([a, b]) => b - a >= min); }
  function stemSpans(r, k) {
    const ck = (r._stemSpans || (r._stemSpans = {})); if (ck[k] !== undefined && ck[k].buf === r.stemBufs[k]) return ck[k].segs;
    const buf = r.stemBufs[k]; if (!buf) return null; const x = buf.getChannelData(0), sr = buf.sampleRate, hop = Math.round(sr * 0.48), e = [];
    for (let i = 0; i + hop <= x.length; i += hop) { let s = 0; for (let j = i; j < i + hop; j += 4) s += x[j] * x[j]; e.push(10 * Math.log10(s / (hop / 4) + 1e-12)); }
    const loud = e.slice().sort((a, b) => a - b)[Math.floor(e.length * 0.95)] || -120, sp = [];
    e.forEach((v, i) => { if (v > loud - 24 && v > -60) sp.push([i * 0.48, (i + 1) * 0.48]); });
    const segs = mergeSpans(sp, 2, 1.4); ck[k] = { buf, segs }; return segs;
  }
  function timelineHtml(r) {
    const tr = r.tr, dur = r.buffer.duration; if (!tr || tr.fromMidi) return '';
    const rows = [];
    if (tr.lead && tr.lead.notes.length) rows.push({ name: tr.lead.name + ' (lead)', c: '#6fcfff', segs: mergeSpans(tr.lead.notes.map(n => [n.t, n.t + n.d]), 2.5, 2) });
    const src = tr.otherInst || tr.instruments, tl = src && src.timeline, like = {}; ((src && src.list) || []).forEach(i => like[i.id] = i.like);
    // a family is drawn when the song-level detection believes in it; its frames count when they reach a good share of
    // its own loudest moment (frame scores are much smaller than the song-level ones, and differ per family)
    if (tl && tl.fam) Object.entries(tl.fam).forEach(([k, v]) => { if (k === 'vocals' && tr.lead && tr.lead.kind !== 'voice') return; if (!FAM[k] || (like[k] ?? 1) < 0.3) return; const pk = Math.max(...v), th = Math.max(0.05, pk * 0.3); if (pk < 0.1) return; const sp = []; v.forEach((q, i) => { if (q >= th) sp.push([i * tl.hop, (i + 1) * tl.hop + 0.48]); }); const segs = mergeSpans(sp, 2, 1.4); if (segs.reduce((s, [a, b]) => s + b - a, 0) >= 2.5) rows.push({ name: FAM[k][0], c: FAM[k][1], segs }); });
    // drums and bass have their own separated parts: when they play is read straight from how loud each part is
    if (r.stemBufs && /demucs/.test(r.stemModel || '')) ['drums', 'bass'].forEach(k => { const segs = stemSpans(r, k); if (segs && segs.reduce((s, [a, b]) => s + b - a, 0) >= 2.5) rows.push({ name: FAM[k][0], c: FAM[k][1], segs }); });
    if (!rows.length) return '';
    rows.sort((a, b) => a.segs[0][0] - b.segs[0][0]);
    const f = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    return `<div class="itl"><h3>When each instrument plays</h3>${rows.map(x => `<div class="itl-row"><span class="itl-name" style="--c:${x.c}"><i></i><b>${esc(x.name)}</b><small>${x.segs.slice(0, 4).map(([a, b]) => f(a) + '–' + f(b)).join(', ')}${x.segs.length > 4 ? ' …' : ''}</small></span><span class="itl-bar">${x.segs.map(([a, b]) => `<i style="left:${(a / dur * 100).toFixed(2)}%;width:${Math.max(0.4, (b - a) / dur * 100).toFixed(2)}%;background:${x.c}"></i>`).join('')}</span></div>`).join('')}
      <p class="small muted">${tr.otherInst ? 'Heard on the separated parts, so a loud lead no longer hides the instruments under it.' : 'From the whole mix. After the song is split, this is redone on each part.'}</p></div>`;
  }
  function checkHtml(r) {
    const ck = r.tr && r.tr.check; if (!ck || r.tr.fromMidi) return '';
    const v = ck.scores.filter(s => s != null), good = v.filter(s => s >= 0.85).length, weak = v.filter(s => s < 0.6).length;
    const eng = r.tr.engine === 'model+dsp' ? 'Notes come from a trained note model and the built-in transcriber, cross-checked.' : 'Notes come from the built-in transcriber (the trained note model needs a GPU and was not used here).';
    return `<p class="hint small muted"><b>Self-check</b> (strip under the waveform): ${good} of ${v.length} bars are well explained by the notes found${weak ? `, ${weak} probably have missing or wrong notes (red)` : ''}. The check compares the pitches heard in each bar with the pitches the notes would make; it cannot tell which instrument plays them. ${eng}</p>`;
  }
  // ---------- song map ----------
  function drawMap(r, seq) {
    const cv = document.getElementById('songMap'); if (!cv) return;
    const host = cv.parentElement, W = Math.max(320, host.clientWidth - 2), lanes = seq.parts, LH = 34, WH = 84, CH = 24, H = WH + CH + lanes.length * LH + 6;
    const c = hiDPI(cv, W, H), dur = r.buffer.duration, xOfT = t => t / dur * W, xOfB = b => xOfT(Song.beatToSec(seq, b));
    { const bg = c.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#070918'); bg.addColorStop(1, '#0b0d22'); c.fillStyle = bg; c.fillRect(0, 0, W, H); }
    // bars
    const bars = Math.ceil(seq.lengthBeats / seq.meter);
    for (let b = 0; b <= bars; b++) { const x = xOfB(b * seq.meter); c.fillStyle = b % 4 ? 'rgba(255,255,255,.035)' : 'rgba(255,255,255,.08)'; c.fillRect(x, 0, 1, H); }
    drawPeaksHolo(c, bufPeaks(r.buffer, W), 0, 2, W, WH - 4);
    // self-check strip: how well the notes explain each bar (green good, amber partial, red probably missing/wrong)
    const ck = r.tr && r.tr.check;
    if (ck && !r.tr.fromMidi) ck.scores.forEach((s, i) => { if (s == null) return; const x = xOfT(ck.t0 + i * ck.barSec), w = Math.max(1, xOfT(ck.t0 + (i + 1) * ck.barSec) - x - 1); c.fillStyle = s >= 0.85 ? 'rgba(126,224,129,.75)' : s >= 0.6 ? 'rgba(244,166,64,.85)' : 'rgba(240,96,96,.9)'; c.fillRect(x, WH - 6, w, 4); });
    (seq.markers || []).forEach(mk => { const x = xOfB(mk.b); c.fillStyle = '#9b8cff'; c.fillRect(x, 0, 2, WH); c.font = '600 11px ' + UI.css('--f-ui'); c.fillText(mk.label, x + 5, 13); });
    // chords
    const y0 = WH; c.font = '600 11px ' + UI.css('--f-mono');
    (seq.chords || []).forEach(ch => { if (ch.nc) return; const x = xOfB(ch.b), w = xOfB(ch.b + ch.l) - x; c.fillStyle = 'rgba(155,140,255,.13)'; c.fillRect(x + 1, y0 + 3, Math.max(1, w - 2), CH - 6); if (w > 26) { c.fillStyle = '#ffcf7a'; c.fillText(Theory.chordName(ch, seq.key), x + 4, y0 + 16); } });
    lanes.forEach((p, i) => {
      const ly = WH + CH + i * LH; c.fillStyle = i % 2 ? 'rgba(255,255,255,.015)' : 'rgba(255,255,255,.03)'; c.fillRect(0, ly, W, LH);
      if (!p.notes.length) return;
      const ps = p.notes.map(n => n.p), lo = Math.min(...ps), hi = Math.max(...ps), sp = Math.max(6, hi - lo);
      c.fillStyle = p.color; const dim = st.focus && PART_OF[st.focus] !== p.role ? 0.22 : 1;
      p.notes.forEach(n => { const x = xOfB(n.b), w = Math.max(1.5, xOfB(n.b + n.l) - x - 0.5); c.globalAlpha = (0.25 + 0.75 * (n.c ?? 0.6)) * dim; const y = p.role === 'drums' ? ly + 4 + ({ 36: 2, 38: 1, 42: 0 }[n.p] ?? 1) * 9 : ly + 4 + (1 - (n.p - lo) / sp) * (LH - 11); c.fillRect(x, y, w, p.role === 'drums' ? 6 : 3.5); });
      c.globalAlpha = 1; c.fillStyle = 'rgba(233,237,242,.75)'; c.font = '600 10.5px ' + UI.css('--f-ui'); c.fillText(p.name, 6, ly + LH - 6);
    });
    const ph = UI.playhead(UI.hostFor(cv), t => xOfT(t), W);
    const upd = t => { ph(t); const b = Song.secToBeat(seq, t), el = document.getElementById('mapNow'); if (el) { const ch = (seq.chords || []).find(x => b >= x.b && b < x.b + x.l); el.textContent = `${fmtSec(t)} · bar ${Song.barBeat(seq, b)}${ch && !ch.nc ? ' · ' + Theory.chordName(ch, seq.key) : ''}`; } setClock(Song.barBeat(seq, b)); };
    Player.onFrame(upd, 'studio-map'); upd(Player.pos());
    // tap: jump there. Drag: select a stretch (snapped to beats, to whole bars when close) to loop or save as a clip
    const phHost = UI.hostFor(cv); let ov = phHost.querySelector('.selov'); if (!ov) { ov = document.createElement('div'); ov.className = 'selov'; phHost.appendChild(ov); }
    const showSel = () => { const sel = st.sel && st.sel.id === r.id ? st.sel : null; ov.style.display = sel ? 'block' : 'none'; if (sel) { ov.style.left = xOfB(sel.b0) + 'px'; ov.style.width = Math.max(2, xOfB(sel.b1) - xOfB(sel.b0)) + 'px'; } };
    const beatAt = x => Song.secToBeat(seq, Math.max(0, Math.min(dur, x / W * dur)));
    const snap = (b0, b1) => { let a = Math.max(0, Math.floor(b0)), b = Math.max(a + 1, Math.ceil(b1)); const M = seq.meter; if (b - a >= M - 1 && Math.abs(a / M - Math.round(a / M)) * M <= 1 && Math.abs(b / M - Math.round(b / M)) * M <= 1) { a = Math.round(a / M) * M; b = Math.max(a + M, Math.round(b / M) * M); } return [a, Math.min(b, Math.ceil(seq.lengthBeats))]; };
    let drag = null;
    cv.onpointerdown = e => { drag = { x: e.offsetX, moved: false }; try { cv.setPointerCapture(e.pointerId); } catch (x) { } };
    cv.onpointermove = e => { if (!drag) return; if (Math.abs(e.offsetX - drag.x) > 5) drag.moved = true; if (!drag.moved) return; const [a, b] = snap(beatAt(Math.min(drag.x, e.offsetX)), beatAt(Math.max(drag.x, e.offsetX))); st.sel = { id: r.id, b0: a, b1: b }; showSel(); };
    cv.onpointerup = e => {
      if (!drag) return; const moved = drag.moved; drag = null;
      if (moved) { rerenderMixer(r); return; }
      const t = e.offsetX / W * dur; if (Player.playing && st.playing === 'song') Player.play(currentBuffers(r), { from: t }); else { Player.seek(t); upd(t); }
    };
    showSel();
  }
  // with stems the song plays as its four stems (they add up to the song), so solo / mute / volume change live
  function currentBuffers(r) {
    if (r.stemBufs && r.stemBufs.vocals && r.mix) return TRACKS.filter(([k]) => r.stemBufs[k]).map(([k]) => ({ buf: r.stemBufs[k], key: k, gain: gainOf(r, k) }));
    return [{ buf: r.buffer, key: 'song' }];
  }
  function toggle() {
    const r = curSong(); if (!r) return;
    const seq = Song.seq(r), sel = st.sel && st.sel.id === r.id && st.loopSel ? st.sel : null;
    if (Player.playing) { Player.stop(); } else { st.playing = 'song'; mixOf(r); Player.play(currentBuffers(r), sel ? { loop: [Song.beatToSec(seq, sel.b0), Song.beatToSec(seq, sel.b1)], from: Song.beatToSec(seq, sel.b0) } : { from: Player.pos() }); }
    const b = document.getElementById('mapPlay'); if (b) b.textContent = Player.playing ? 'Stop' : 'Play';
  }
  Player.onState(() => { const b = document.getElementById('mapPlay'); if (b) b.textContent = Player.playing ? 'Stop' : 'Play'; });
  // ---------- instruments: separation, mixer, clips ----------
  // One separation for every page: saved stems first; otherwise the vocal model (MDX-Net Kim_Vocal_2, in the background
  // worker, on the graphics chip or the CPU) gives the vocals and the instrumental = song minus vocals; the rest is
  // split into drums / bass / other by HTDemucs where there is a GPU, else by the quick split of the instrumental.
  // The four stems always add back up to the song.
  const TRACKS = [['vocals', 'Vocals', '#6fb6ff'], ['drums', 'Drums', '#e9724c'], ['bass', 'Bass', '#b18cf0'], ['other', 'Other instruments', '#7ee081']];
  const PART_OF = { vocals: 'melody', drums: 'drums', bass: 'bass', other: 'harmony' };
  const mixOf = r => r.mix || (r.mix = Object.fromEntries(TRACKS.map(([k]) => [k, { m: false, s: false, v: 1 }])));
  const audible = (r, k) => { const mx = mixOf(r), solo = TRACKS.some(([t]) => mx[t].s); return solo ? mx[k].s : !mx[k].m; };
  const gainOf = (r, k) => audible(r, k) ? mixOf(r)[k].v : 0;
  const fmtEta = s => s >= 90 ? Math.round(s / 60) + ' min' : Math.max(5, Math.round(s / 5) * 5) + ' s';
  async function toRate(b, sr) { if (b.sampleRate === sr) return b; const oc = new OfflineAudioContext(2, Math.ceil(b.duration * sr), sr), src = oc.createBufferSource(); src.buffer = b; src.connect(oc.destination); src.start(); return oc.startRendering(); }
  const mk = (chs, sr) => { const b = new AudioBuffer({ numberOfChannels: 2, length: chs[0].length, sampleRate: sr }); b.copyToChannel(chs[0], 0); b.copyToChannel(chs[1] || chs[0], 1); return b; };
  // per 0.25 s block: weights from how alike the two vocal estimates are (correlation), smoothed so weights never jump
  function combineVocals(a, b, sr) {
    const B = Math.round(sr * 0.25), n = Math.min(a[0].length, b[0].length), nb = Math.ceil(n / B), w = new Float32Array(nb), dis = new Float32Array(nb);
    for (let k = 0; k < nb; k++) { let ab = 0, aa = 0, bb = 0; for (let i = k * B; i < Math.min(n, (k + 1) * B); i += 2) { const x = a[0][i] + a[1][i], y = b[0][i] + b[1][i]; ab += x * y; aa += x * x; bb += y * y; } const c = aa > 1e-6 && bb > 1e-6 ? ab / Math.sqrt(aa * bb) : 1; w[k] = c > 0.7 ? 0.5 : 0.5 + 0.3 * Math.min(1, (0.7 - c) / 0.7); dis[k] = aa + bb > 1e-3 ? Math.max(0, 1 - c) * Math.min(1, Math.sqrt((aa + bb) / B) * 8) : 0; }
    const L = new Float32Array(a[0].length), R = new Float32Array(a[0].length);
    for (let i = 0; i < a[0].length; i++) { const f = i / B - 0.5, k = Math.max(0, Math.min(nb - 1, Math.floor(f))), t = Math.max(0, Math.min(1, f - k)), wk = w[k] + (w[Math.min(nb - 1, k + 1)] - w[k]) * t; L[i] = wk * a[0][i] + (1 - wk) * (b[0][i] || 0); R[i] = wk * a[1][i] + (1 - wk) * (b[1][i] || 0); }
    return { L, R, dis: { blk: 0.25, v: Array.from(dis, x => +x.toFixed(3)) } };
  }
  // tidy-up of the instrumental in chosen stretches: a soft spectral mask takes out what is still louder in the
  // vocal estimate than in the instrumental (the leftovers), edges cross-faded
  function cleanInst(inst, voc, ranges) {
    const sr = inst.sampleRate, N = 2048, H = 512, win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    for (const [t0, t1] of ranges) {
      const a = Math.max(0, Math.round(t0 * sr) - N), z = Math.min(inst.length, Math.round(t1 * sr) + N); if (z - a < N * 2) continue;
      for (let c = 0; c < inst.numberOfChannels; c++) {
        const x = inst.getChannelData(c), v = voc.getChannelData(Math.min(c, voc.numberOfChannels - 1)), out = new Float32Array(z - a), ws = new Float32Array(z - a);
        const xr = new Float64Array(N), xi = new Float64Array(N), vr = new Float64Array(N), vi = new Float64Array(N);
        for (let f = a; f + N <= z; f += H) {
          for (let i = 0; i < N; i++) { xr[i] = x[f + i] * win[i]; xi[i] = 0; vr[i] = (v[f + i] || 0) * win[i]; vi[i] = 0; }
          DSP2.fft(xr, xi, false); DSP2.fft(vr, vi, false);
          for (let k = 0; k < N; k++) { const pi = xr[k] * xr[k] + xi[k] * xi[k], pv = vr[k] * vr[k] + vi[k] * vi[k], g = pi / (pi + 1.5 * pv + 1e-12); xr[k] *= g; xi[k] *= g; }
          DSP2.fft(xr, xi, true); for (let i = 0; i < N; i++) { out[f - a + i] += xr[i] * win[i]; ws[f - a + i] += win[i] * win[i]; }
        }
        const r0 = Math.round(t0 * sr) - a, r1 = Math.round(t1 * sr) - a, xf = Math.round(0.03 * sr);
        for (let i = N; i < out.length - N; i++) { if (ws[i] < 1e-3) continue; const y = out[i] / ws[i], g = i < r0 ? Math.max(0, 1 - (r0 - i) / xf) : i > r1 ? Math.max(0, 1 - (i - r1) / xf) : 1; if (g > 0) x[a + i] = x[a + i] * (1 - g) + y * g; }
      }
    }
  }
  function finishStems(r) {
    const v = r.stemBufs.vocals, n = Math.min(v.length, r.buffer.length), sr = v.sampleRate;
    if (r.buffer.sampleRate === sr) { const out = [0, 1].map(c => { const x = r.buffer.getChannelData(Math.min(c, r.buffer.numberOfChannels - 1)), y = v.getChannelData(c), o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = x[i] - y[i]; return o; }); r.instBuf = mk(out, sr); }
    else r.instBuf = r.stemBufs.other; // not expected: stems are made at the song's own rate
    r.acapBuf = v; r.instFrom = 'ai'; r.instIsMax = false; r.stemSr = sr;
    /* stretches you asked to clean (saved with the song's corrections), applied again every time */
    const cl = r.fix && r.fix.clean; if (cl && cl.length && r.instBuf && r.instBuf !== r.stemBufs.other) cleanInst(r.instBuf, v, cl);
    /* keep the backing vocals: what of the vocals is spread left and right (not in the centre, where the lead sits) goes back in */
    r.instBV = null;
  }
  // with the parts split, the notes are read again from them: the accompaniment without drums or the lead, and the
  // lead on its own with the melody tracker (saved, so this happens once per song)
  function stemsNotes(r) { if (r.tr && !r.tr.fromMidi && r.tr.detail !== 'stems' && r.stemBufs && /mdx/.test(r.stemModel || '')) retranscribe(r, 'stems'); }
  // tap along on beat 1 of each bar while the song plays; the bar lines move to the taps
  function tapBar1(r) {
    const q = Song.seq(r), bar = (q.meter || 4) * 60 / q.bpm, taps = [], start = Math.max(0, Math.min(r.buffer.duration - 20, Song.beatToSec(q, 8 * (q.meter || 4)) - 1));
    Dialog.open(`<h2>Where does a bar start?</h2><p class="small muted hint">The song plays from bar 9. Tap the big button (or the space bar) on the <b>first beat of each bar</b>, the "ONE" you would count, for a few bars.</p>
      <button class="primary big" id="tbTap" style="width:100%;min-height:90px;font-size:20px">Tap on ONE</button><p class="small mono muted" id="tbN">No taps yet</p>
      <div class="row" style="justify-content:flex-end"><button id="tbCancel">Cancel</button><button class="primary" id="tbOk" disabled>Use my taps</button></div>`, sh => {
      Player.play([{ buf: r.buffer }], { from: start });
      const tap = () => { if (!Player.playing) return; taps.push(Player.pos()); const n = taps.length; sh.querySelector('#tbN').textContent = `${n} tap${n > 1 ? 's' : ''}${n < 3 ? ' (a few more)' : ' · ready'}`; sh.querySelector('#tbOk').disabled = n < 3; };
      sh.querySelector('#tbTap').onpointerdown = e => { e.preventDefault(); tap(); };
      const key = e => { if (e.code === 'Space') { e.preventDefault(); e.stopPropagation(); tap(); } }; window.addEventListener('keydown', key, true);
      const close = () => { window.removeEventListener('keydown', key, true); Player.stop(); Dialog.close(); };
      sh.querySelector('#tbCancel').onclick = close;
      sh.querySelector('#tbOk').onclick = () => {
        /* the taps' phase within a bar (a circular average, so taps either side of a bar line agree), ~40 ms of tapping lag taken off */
        let sx = 0, sy = 0; taps.forEach(t => { const a = 2 * Math.PI * ((t - 0.04) % bar) / bar; sx += Math.cos(a); sy += Math.sin(a); });
        const ph = ((Math.atan2(sy, sx) / (2 * Math.PI)) * bar + bar) % bar; close(); fixBar1(r, ph, taps[taps.length - 1] - 0.04);
      };
    });
  }
  async function separate(r, quiet) {
    if (r.stemBufs && r.stemModel && /mdx/.test(r.stemModel)) return r;
    if (r.sepP) return r.sepP;
    const prog = (msg, p, eta) => { r.sepMsg = msg; r.sepPct = p; r.sepEta = eta; if (quiet === 'bg') return; if (quiet !== 'bg' && (!quiet || S.section === 'studio')) setStatus(msg + (eta ? ` · about ${fmtEta(eta)} left` : ''), p); document.querySelectorAll('.qa .qtag:not(.ok)').forEach(t => t.textContent = Math.round(p * 100) + '%'); document.querySelectorAll('.ibar').forEach(b => { b.querySelector('i').style.width = Math.max(2, Math.round(p * 100)) + '%'; b.querySelector('b').textContent = Math.round(p * 100) + '%'; const t = b.parentElement.querySelector('.imsg'); if (t) t.textContent = msg + (eta ? ` · about ${fmtEta(eta)} left` : ''); }); const el = document.getElementById('sepProg'); if (el) { el.querySelector('i').style.width = Math.round(p * 100) + '%'; el.querySelector('span').textContent = `${msg} · ${Math.round(p * 100)}%${eta ? ` · about ${fmtEta(eta)} left` : ''}`; } };
    r.sepP = (async () => {
      r.separating = true; r.sepErr = null; refreshSoon();
      try {
        prog('Looking for saved instruments', 0);
        const saved = await StemCache.load(r);
        if (saved && saved.stems.vocals) { r.stemBufs = saved.stems; r.stemModel = saved.model; r.stemEp = saved.ep; r.leftover = saved.leftover; finishStems(r); if (quiet !== 'bg') { setStatus('Instruments ready', 1); stemsNotes(r); } return r; }
        const sr = r.buffer.sampleRate, x = await toRate(r.buffer, 44100), L = x.getChannelData(0).slice(), R = (x.numberOfChannels > 1 ? x.getChannelData(1) : x.getChannelData(0)).slice();
        prog('Separating the vocals', 0.01);
        const best = quiet === 'bg' || lsGet('sepBest', false), info = await AIW.info();
        const v = await AIW.mdx(L.slice(), R.slice(), (m, p, eta) => prog(m, /^Loading/.test(m) ? 0.01 + p * 0.09 : 0.1 + p * (best ? 0.3 : 0.6), eta));
        /* best quality (used while the PC is idle): the model runs a second time on the sign-flipped song and the two are
           averaged, which cancels much of the model's own noise (the 'denoise' pass of the vocal-removal tools) */
        if (best) { const nL = L.map(y => -y), nR = R.map(y => -y), v2 = await AIW.mdx(nL, nR, (m, p, eta) => prog('Separating the vocals, second pass for best quality', 0.4 + p * 0.3, eta)); for (let i = 0; i < v.vl.length; i++) { v.vl[i] = (v.vl[i] - (v2.vl[i] || 0)) * 0.5; v.vr[i] = (v.vr[i] - (v2.vr[i] || 0)) * 0.5; } }
        let drums = null, bass = null, by = 'quick', dv = null;
        if (info.gpu && r.buffer.duration <= 600) {
          try { prog('Splitting drums and bass', 0.72); const st2 = await AIW.demucs(L.slice(), R.slice(), (m, p) => prog('Splitting drums and bass', 0.72 + p * 0.25)); drums = await toRate(mk(st2.drums, 44100), sr); bass = await toRate(mk(st2.bass, 44100), sr); dv = st2.vocals || null; by = 'demucs'; } catch (e) { console.warn('HTDemucs', e); }
        }
        /* two vocal models are better than one: where both agree they are averaged; where they disagree the dedicated
           vocal model counts more. How much they disagree, bar by bar, marks where vocal leftovers are likely */
        let leftover = null;
        if (dv) { const c = combineVocals([v.vl, v.vr], dv, 44100); v.vl = c.L; v.vr = c.R; leftover = c.dis; }
        const voc44 = mk([v.vl, v.vr], 44100), voc = await toRate(voc44, sr);
        const instChs = [0, 1].map(c => { const a = r.buffer.getChannelData(Math.min(c, r.buffer.numberOfChannels - 1)), b = voc.getChannelData(c), n = Math.min(a.length, b.length), o = new Float32Array(r.buffer.length); for (let i = 0; i < n; i++) o[i] = a[i] - b[i]; return o; });
        const inst = mk(instChs, sr);
        if (!drums) { prog('Splitting drums and bass', 0.75); const q = await Work.separate(inst, p => prog('Splitting drums and bass', 0.75 + p * 0.22), sr); drums = await toRate(mk(q.stems.drums, q.sr), sr); bass = await toRate(mk(q.stems.bass, q.sr), sr); }
        const other = mk([0, 1].map(c => { const i0 = inst.getChannelData(c), d = drums.getChannelData(c), b2 = bass.getChannelData(c), o = new Float32Array(inst.length); for (let i = 0; i < o.length; i++) o[i] = i0[i] - (d[i] || 0) - (b2[i] || 0); return o; }), sr);
        r.stemBufs = { vocals: voc, drums, bass, other }; r.stemModel = 'mdx+' + by + (dv ? '+ens' : '') + (best ? '+best' : ''); r.stemEp = v.ep; r.leftover = leftover; finishStems(r);
        if (quiet === 'bg') { r.stemSaved = await StemCache.save(r).catch(() => false); return r; }
        if (typeof Game !== 'undefined') Game.addXP(15, 'Instruments split');
        setStatus('Instruments ready', 1);
        StemCache.save(r).then(ok => { if (ok) r.stemSaved = true; });
        stemsNotes(r);
      } catch (e) { console.error(e); r.sepErr = e.message || String(e); if (quiet !== 'bg') toast('Separating the instruments failed: ' + esc(r.sepErr), 8000); }
      finally { r.separating = false; r.sepP = null; refreshSoon(); }
      return r;
    })();
    return r.sepP;
  }
  // a song shown on the Song page gets separated by itself, one song at a time, in the background
  function autoSeparate(r) { if (!r || r.stemBufs || r.sepP || r.sepErr || r.source === 'midi' || r.source === 'demo' || S.busy || (!r.tr && !r.trFailed) || r.buffer.duration > 900 || lsGet('autoSep', true) === false) return; setTimeout(() => { if (!r.stemBufs && !r.sepP && S.refs.every(x => !x.sepP) && S.section === 'studio' && S.song === r) separate(r, true); }, 400); }

  function mixerHtml(r, seq, full) {
    const mx = mixOf(r), sel = st.sel && st.sel.id === r.id ? st.sel : null, ready = !!(r.stemBufs && /mdx/.test(r.stemModel || ''));
    const selTxt = sel ? `Bars ${Math.floor(sel.b0 / seq.meter) + 1}–${Math.ceil(sel.b1 / seq.meter)} · ${(sel.b1 - sel.b0) / seq.meter % 1 ? (sel.b1 - sel.b0) + ' beats' : (sel.b1 - sel.b0) / seq.meter + ' bars'} · ${fmtSec(Song.beatToSec(seq, sel.b1) - Song.beatToSec(seq, sel.b0))}` : 'Drag across the song to pick a part';
    const rows = TRACKS.map(([k, name, col]) => {
      const t = mx[k], on = gainOf(r, k) > 0, n = (seq.parts.find(p => p.role === PART_OF[k]) || { notes: [] }).notes.length;
      return `<div class="mixrow${on ? '' : ' off'}${st.focus === k ? ' focus' : ''}" style="--c:${col}">
        <button class="mixname" data-mfocus="${k}" title="Show this instrument's notes on the map"><i></i><b>${name}</b><span class="small muted">${n ? n + ' notes' : ''}</span></button>
        <button class="mbtn${t.s ? ' on' : ''}" data-msolo="${k}" aria-pressed="${t.s}" title="Solo: hear only this">S</button>
        <button class="mbtn${t.m ? ' on' : ''}" data-mmute="${k}" aria-pressed="${t.m}" title="Mute">M</button>
        <input type="range" min="0" max="1.5" step="0.01" value="${t.v}" data-mvol="${k}" aria-label="${name} volume">
        <button class="icon" data-msave="${k}" title="Save ${name} as WAV" aria-label="Save ${name} as WAV"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button>
      </div>`;
    }).join('');
    const pill = `<span class="pill">${ready ? (r.stemModel === 'mdx+demucs' ? 'Vocal model + HTDemucs' : 'Vocal model') + (r.stemEp ? ' · ' + (r.stemEp === 'webgpu' ? 'graphics chip' : 'CPU') : '') : r.separating ? 'Splitting…' : 'Not split yet'}</span>`;
    const presets = `<div class="seg presets">${[['all', 'Full song'], ['inst', 'Instrumental'], ['vocals', 'Vocals only'], ['drums', 'Drums only'], ['bass', 'Bass only']].map(([k, l]) => `<button data-mpreset="${k}" class="${presetOf(r) === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const sepUi = !ready ? (r.separating ? `<div class="sepprog" id="sepProg"><i style="width:${Math.round((r.sepPct || 0) * 100)}%"></i><span>${esc(r.sepMsg || 'Starting')} · ${Math.round((r.sepPct || 0) * 100)}%</span></div><p class="small muted hint">Runs in the background: keep using the app. The first time also downloads the vocal model (67 MB). Each song is split once and saved.</p>`
      : `<div class="row"><button class="primary" id="sepGo">Split into instruments</button><span class="small muted">Vocals, drums, bass and the rest, each on its own.</span>${r.sepErr ? `<span class="small" style="color:var(--warn)">${esc(r.sepErr)}</span>` : ''}</div>`) : '';
    const mapUi = `<div class="scrollx"><canvas id="songMap"></canvas></div>
      <div class="row between"><div class="row"><button id="mapPlay" class="primary">${Player.playing ? 'Stop' : 'Play'}</button><span class="small mono" id="mapNow"></span></div>
        <div class="row"><span class="small muted" id="selTxt">${selTxt}</span>${sel ? `<button id="selLoop" class="${st.loopSel ? 'on' : ''}">Loop</button><button class="primary" id="clipSave">Save clip</button><button data-sdl="wav"><svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>Download</button><button data-sdl="mp3"><svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>MP3</button><button class="ghost" id="selClear">Clear</button>` : ''}</div></div>`;
    if (!full) return `<div class="row between"><h2>Song map</h2>${pill}</div>${sepUi}${mapUi}
      ${ready ? `<div class="row between">${presets}<button data-go="stems">Open the mixer</button></div>` : ''}`;
    const dl = ready ? `<div class="stack tight"><h3>Download</h3><div class="row">${[['inst', 'Instrumental'], ['vocals', 'Vocals'], ['drums', 'Drums'], ['bass', 'Bass'], ['other', 'Other instruments']].map(([k, l]) => `<button data-msave="${k}"><svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>${l}</button>`).join('')}<span class="sep"></span><button id="instAdd">Add instrumental to library</button><button id="acapAdd">Add vocals to library</button></div></div>` : '';
    return `<div class="row between"><h2>Stems</h2>${pill}</div>${sepUi}${ready ? presets : ''}${mapUi}${ready ? `<div class="mixer">${rows}</div>` : ''}${dl}`;
  }
  // which preset the mixer is on right now (for highlighting)
  function presetOf(r) {
    const mx = mixOf(r); if (TRACKS.some(([k]) => mx[k].s) || TRACKS.some(([k]) => mx[k].v !== 1)) return null;
    const on = TRACKS.filter(([k]) => !mx[k].m).map(([k]) => k).join();
    return { 'vocals,drums,bass,other': 'all', 'drums,bass,other': 'inst', vocals: 'vocals', drums: 'drums', bass: 'bass' }[on] || null;
  }
  function applyGains(r) { if (!Player.playing || st.playing !== 'song' || !r.stemBufs) return; TRACKS.forEach(([k]) => Player.setGain(k, gainOf(r, k))); }
  function rerenderMixer(r) { const card = document.getElementById('mixCard'); if (!card) return; card.innerHTML = mixerHtml(r, Song.seq(r), card.dataset.full === '1'); wireMixer(card, r); }
  function wireMixer(m, r) {
    const seq = Song.seq(r);
    drawMap(r, seq);
    m.querySelector('#mapPlay').onclick = () => toggle();
    const sg = m.querySelector('#sepGo'); if (sg) sg.onclick = () => separate(r);
    m.querySelectorAll('[data-msolo]').forEach(b => b.onclick = () => { const k = b.dataset.msolo, mx = mixOf(r); mx[k].s = !mx[k].s; applyGains(r); rerenderMixer(r); });
    m.querySelectorAll('[data-mmute]').forEach(b => b.onclick = () => { const k = b.dataset.mmute, mx = mixOf(r); mx[k].m = !mx[k].m; applyGains(r); rerenderMixer(r); });
    m.querySelectorAll('[data-mvol]').forEach(el => el.oninput = () => { mixOf(r)[el.dataset.mvol].v = +el.value; applyGains(r); });
    m.querySelectorAll('[data-mfocus]').forEach(b => b.onclick = () => { st.focus = st.focus === b.dataset.mfocus ? null : b.dataset.mfocus; rerenderMixer(r); });
    m.querySelectorAll('[data-mpreset]').forEach(b => b.onclick = () => { const p = b.dataset.mpreset, mx = mixOf(r); TRACKS.forEach(([k]) => { mx[k].s = false; mx[k].v = 1; mx[k].m = p === 'all' ? false : p === 'inst' ? k === 'vocals' : k !== p; }); applyGains(r); rerenderMixer(r); if (!Player.playing) toggle(); });
    m.querySelectorAll('[data-msave]').forEach(b => b.onclick = async () => { if (!(await IO.rightsOK())) return; const k = b.dataset.msave, nm = IO.safeName(seq.name); IO.save(`${nm}_${k === 'inst' ? 'instrumental' : k}.wav`, IO.wav(k === 'inst' ? r.instBuf : r.stemBufs[k])); });
    const add = m.querySelector('#instAdd');
    if (add) add.onclick = () => addToLibrary(r, 'inst', add);
    const cl = m.querySelector('#selClear'); if (cl) cl.onclick = () => { st.sel = null; st.loopSel = false; if (Player.playing) Player.play(currentBuffers(r), { from: Player.pos() }); rerenderMixer(r); };
    const lp = m.querySelector('#selLoop'); if (lp) lp.onclick = () => { st.loopSel = !st.loopSel; const sel = st.sel; if (Player.playing || st.loopSel) { st.playing = 'song'; Player.play(currentBuffers(r), st.loopSel ? { loop: [Song.beatToSec(seq, sel.b0), Song.beatToSec(seq, sel.b1)], from: Song.beatToSec(seq, sel.b0) } : { from: Player.pos() }); } rerenderMixer(r); };
    const cs = m.querySelector('#clipSave'); if (cs) cs.onclick = () => saveClip(r);
    m.querySelectorAll('[data-sdl]').forEach(b => b.onclick = () => rightsInline(b.parentElement, async () => { const c = await selAudio(r); if (c) downloadPart(b, c.buf, IO.safeName(`${Song.seq(r).name} ${c.label}`), b.dataset.sdl); }));
    m.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    const aa = m.querySelector('#acapAdd'); if (aa) aa.onclick = () => addToLibrary(r, 'vocals', aa);
  }
  // a clip: the selected stretch, with the instruments that are audible right now (at their volumes), plus its notes
  // the selected stretch as you hear it right now (the parts that are on, at their volumes): for a clip or a download
  async function selAudio(r) {
    const seq = Song.seq(r), sel = st.sel; if (!sel) return null;
    const tracks = r.stemBufs ? TRACKS.filter(([k]) => gainOf(r, k) > 0).map(([k]) => k) : ['song'];
    if (!tracks.length) { toast('Every instrument is muted. Turn one on first.'); return null; }
    const all = r.stemBufs && tracks.length === TRACKS.length && TRACKS.every(([k]) => gainOf(r, k) === 1);
    const label = all || !r.stemBufs ? 'full mix' : tracks.map(k => TRACKS.find(t => t[0] === k)[1].toLowerCase()).join(' + ');
    const t0 = Song.beatToSec(seq, sel.b0), t1 = Song.beatToSec(seq, sel.b1), sr = r.buffer.sampleRate, oc = new OfflineAudioContext(2, Math.max(1, Math.round((t1 - t0) * sr)), sr);
    (all || !r.stemBufs ? [[r.buffer, 1]] : tracks.map(k => [r.stemBufs[k], gainOf(r, k)])).forEach(([b, g]) => { const s2 = oc.createBufferSource(), gn = oc.createGain(); gn.gain.value = g; s2.buffer = b; s2.connect(gn).connect(oc.destination); s2.start(0, t0, t1 - t0); });
    return { buf: await oc.startRendering(), tracks, all, label: `bars ${Math.floor(sel.b0 / seq.meter) + 1}-${Math.ceil(sel.b1 / seq.meter)} ${label}`, mixLabel: label };
  }
  async function saveClip(r) {
    const seq = Song.seq(r), sel = st.sel; if (!sel) return;
    if (r.stemBufs && !TRACKS.some(([k]) => gainOf(r, k) > 0)) { toast('Every instrument is muted. Turn one on first.'); return; }
    const all0 = r.stemBufs && TRACKS.every(([k]) => gainOf(r, k) === 1), lab0 = all0 || !r.stemBufs ? 'full mix' : TRACKS.filter(([k]) => gainOf(r, k) > 0).map(([, l]) => l.toLowerCase()).join(' + ');
    const name = await Dialog.prompt('Save clip', `${seq.name} · bars ${Math.floor(sel.b0 / seq.meter) + 1}-${Math.ceil(sel.b1 / seq.meter)} · ${lab0}`, 'Clip name'); if (!name) return;
    const c = await selAudio(r); if (!c) return; const { buf, tracks, all } = c, label = c.mixLabel;
    const parts = r.stemBufs && !all ? seq.parts.filter(p => tracks.some(k => PART_OF[k] === p.role)) : seq.parts;
    const notes = parts.map(p => ({ role: p.role, name: p.name, inst: p.inst, notes: p.notes.filter(n => n.b >= sel.b0 - 1e-6 && n.b < sel.b1).map(n => ({ b: +(n.b - sel.b0).toFixed(4), l: Math.min(n.l, sel.b1 - n.b), p: n.p, v: n.v })) }));
    const chords = (seq.chords || []).filter(c => c.b < sel.b1 && c.b + c.l > sel.b0).map(c => ({ ...c, b: Math.max(0, c.b - sel.b0), l: Math.min(c.b + c.l, sel.b1) - Math.max(c.b, sel.b0) }));
    const id = uid('clip'), beatT = Song.beatTimes(seq, Song.beatToSec(seq, sel.b0), Song.beatToSec(seq, sel.b1)), item = { id, type: 'clip', name, ...(beatT && TempoWarp.needed(beatT) ? { beatT } : {}), song: seq.name, songHash: r.hash || null, bpm: seq.bpm, key: { tonic: seq.key.tonic, mode: seq.key.mode }, meter: seq.meter, beats: sel.b1 - sel.b0, duration: buf.duration, tracks, label, parts: notes, chords, created: Date.now() };
    await Store.putBlob(id, new Blob([IO.wav(buf)], { type: 'audio/wav' })); await Store.putItem(item);
    S.clipsChanged = Date.now();
    toast(`Clip saved: ${esc(name)}. It is in My Library → Clips (Download there any time), and Song Builder can put clips together.`, 7000); if (typeof Game !== 'undefined') { Game.count('clips'); Game.addXP(15, 'Clip saved'); }
  }

  // ---------- one-click actions ----------
  const QG = {
    inst: '<path class="g-frame" d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path d="M3 4l18 16"/>',
    vocals: '<rect x="9" y="3" width="6" height="11" rx="3"/><path class="g-frame" d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    stems: '<path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path class="g-frame" d="M2 21h20"/>',
    lyrics: '<path d="M4 6h11M4 11h11M4 16h7"/><circle class="g-frame" cx="18" cy="17" r="2.5"/><path class="g-frame" d="M20.5 17V7l-3 1"/>',
    teacher: '<rect x="3" y="5" width="18" height="14" rx="2"/><path class="g-frame" d="M8 5v8M12 5v14M16 5v8"/>',
    sampler: '<path d="M3 12h3l2-6 3 12 3-9 2 3h5"/><circle class="g-node" cx="3" cy="12" r="1.3"/>',
    remix: '<path d="M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3"/><path class="g-frame" d="m18 4 2 3-2 3M18 14l2 3-2 3"/>',
    builder: '<rect x="3" y="5" width="7" height="5" rx="1"/><rect class="g-frame" x="12" y="5" width="9" height="5" rx="1"/><rect x="7" y="14" width="10" height="5" rx="1"/>'
  };
  const QUICK = [
    ['inst', 'Make instrumental', 'Take the vocals out. Download it or keep it.'],
    ['vocals', 'Vocals only', 'Just the singing, without the music.'],
    ['stems', 'Split instruments', 'Vocals, drums, bass and the rest: mix them yourself.'],
    ['lyrics', 'Find lyrics', 'The words, timed to the song.'],
    ['teacher', 'Learn on piano', 'Falling notes and lessons, from easy to full.'],
    ['sampler', 'Cut a sample', 'Loop, slice, change tempo or pitch.'],
    ['remix', 'Remix the style', 'Piano, strings, synthwave and more.'],
    ['builder', 'Build a song', 'Put clips together; tempo and key matched.']
  ];
  const sepReady = r => !!(r.stemBufs && /mdx/.test(r.stemModel || ''));
  function quickHtml(r) {
    const midi = r.source === 'midi';
    return `<div class="qgrid">${QUICK.filter(([k]) => !(midi && (k === 'inst' || k === 'vocals' || k === 'stems' || k === 'lyrics'))).map(([k, t, d]) => {
      const tag = (k === 'inst' || k === 'vocals' || k === 'stems') ? (sepReady(r) ? '<em class="qtag ok">Ready</em>' : r.separating ? `<em class="qtag">${Math.round((r.sepPct || 0) * 100)}%</em>` : '') : '';
      return `<button class="qa${k === 'inst' ? ' hero' : ''}" data-quick="${k}"><svg class="glyph" viewBox="0 0 24 24">${QG[k]}</svg><span><b>${t}</b>${tag}<small>${d}</small></span></button>`; }).join('')}</div>`;
  }
  function wireQuick(m, r) {
    m.querySelectorAll('[data-quick]').forEach(b => b.onclick = () => {
      const k = b.dataset.quick;
      if (k === 'inst' || k === 'vocals') return quick(r, k);
      if (k === 'stems') { go('stems'); return; }
      go(k);
    });
  }
  // "Make instrumental" / "Vocals only" from anywhere: the Instrumental page, already removing the vocals
  function quick(r, kind) {
    if (r.source === 'midi') { toast('This is a MIDI song: every part is already separate. Open Notes to hear each one.'); return; }
    S.instView = kind === 'vocals' ? 'acap' : 'inst'; if (!sepReady(r) && !r.sepP) { r.sepErr = null; separate(r); }
    go('instrumental');
  }
  // ---------- cutting a part out: shared by the Instrumental crop and the lyrics clipper ----------
  const srcBuf = (r, src) => src === 'acap' ? r.acapBuf : src === 'inst' ? r.instBuf : r.buffer;
  const srcLabel = { inst: 'instrumental', acap: 'vocals', orig: 'full mix' };
  // a copy of [t0, t1] with tiny edge ramps (no clicks), or longer fades when asked
  function cutBuf(buf, t0, t1, fade) {
    const sr = buf.sampleRate, a = Math.max(0, Math.round(t0 * sr)), b = Math.min(buf.length, Math.round(t1 * sr)), n = Math.max(1, b - a);
    const out = AC().createBuffer(buf.numberOfChannels, n, sr), ramp = Math.min(Math.floor(n / 2), Math.round((fade ? Math.min(1.5, (t1 - t0) / 4) : 0.006) * sr));
    for (let c = 0; c < buf.numberOfChannels; c++) { const x = out.getChannelData(c); x.set(buf.getChannelData(c).subarray(a, b)); for (let i = 0; i < ramp; i++) { const g = i / ramp; x[i] *= g; x[n - 1 - i] *= g; } }
    return out;
  }
  // plays [t0, t1] of a buffer once (or looped)
  let rangeUn = null;
  function playRange(buf, t0, t1, loop, onStop) {
    if (rangeUn) { rangeUn(); rangeUn = null; }
    Player.play([{ buf }], loop ? { from: t0, loop: [t0, t1] } : { from: t0, onEnd: onStop });
    if (!loop) rangeUn = Player.onFrame(t => { if (t >= t1) { rangeUn && rangeUn(); rangeUn = null; Player.stop(); onStop && onStop(); } }, 'range');
  }
  // keep [t0, t1] as a clip: My Library → Clips, ready for Song Builder (tempo, key, notes and words come along)
  async function keepClip(r, { t0, t1, src, name, lyrics, fade }) {
    const seq = Song.seq(r), buf = cutBuf(srcBuf(r, src), t0, t1, fade), b0 = Math.max(0, Song.secToBeat(seq, t0)), b1 = Song.secToBeat(seq, t1);
    const tracks = src === 'inst' ? ['drums', 'bass', 'other'] : src === 'acap' ? ['vocals'] : r.stemBufs ? TRACKS.map(([k]) => k) : ['song'];
    const parts = (src === 'orig' ? seq.parts : seq.parts.filter(p => tracks.some(k => PART_OF[k] === p.role)));
    const notes = parts.map(p => ({ role: p.role, name: p.name, inst: p.inst, notes: p.notes.filter(n => n.b >= b0 - 1e-6 && n.b < b1).map(n => ({ b: +(n.b - b0).toFixed(4), l: Math.min(n.l, b1 - n.b), p: n.p, v: n.v })) }));
    const chords = (seq.chords || []).filter(c => c.b < b1 && c.b + c.l > b0).map(c => ({ ...c, b: Math.max(0, c.b - b0), l: Math.min(c.b + c.l, b1) - Math.max(c.b, b0) }));
    const id = uid('clip'), beatT = Song.beatTimes(seq, t0, t1), item = { id, type: 'clip', name, ...(beatT && TempoWarp.needed(beatT) ? { beatT } : {}), song: seq.name, songHash: r.hash || null, bpm: seq.bpm, key: { tonic: seq.key.tonic, mode: seq.key.mode }, meter: seq.meter, beats: +(b1 - b0).toFixed(4), duration: buf.duration, tracks, label: srcLabel[src], parts: notes, chords, lyrics: lyrics || null, from: +t0.toFixed(3), created: Date.now() };
    await Store.putBlob(id, new Blob([IO.wav(buf)], { type: 'audio/wav' })); await Store.putItem(item); S.clipsChanged = Date.now();
    if (typeof Game !== 'undefined') { Game.count('clips'); Game.addXP(15, 'Clip saved'); }
    return item;
  }
  // the one-time "audio you have rights to" question, shown inside the given box
  function rightsInline(host, go2) { if (lsGet('rightsOK', false)) return go2(); if (host.querySelector('.qrights')) return; const d = document.createElement('div'); d.className = 'qrights small'; d.innerHTML = 'Export only songs you own or have permission to use. Practice material for yourself is generally fine. <button class="primary">I understand</button>'; host.appendChild(d); d.querySelector('button').onclick = () => { lsSet('rightsOK', true); d.remove(); go2(); }; }
  async function downloadPart(btn, buf, nm, fmt) {
    if (fmt === 'wav') { IO.save(nm + '.wav', IO.wav(buf)); return; }
    btn.disabled = true; const t0 = btn.innerHTML; try { const blob = await IO.mp3(buf, 256, q => { btn.textContent = `Encoding ${Math.round(q * 100)}%`; }); IO.save(nm + '.mp3', blob); } catch (er) { toast('MP3 could not be made here (' + esc(er.message || er) + '). WAV works everywhere.', 7000); } finally { btn.disabled = false; btn.innerHTML = t0; }
  }
  const fmtT = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  const parseT = v => { const m = String(v).trim().match(/^(?:(\d+):)?(\d+(?:\.\d*)?)$/); return m ? (+(m[1] || 0)) * 60 + +m[2] : null; };

  // ---------- the Instrumental box (on Overview, and big on its own page) ----------
  let iPlaying = false;
  const ibuf = (r, v) => v === 'acap' ? r.acapBuf : v === 'orig' ? r.buffer : (S.keepBV ? instBV(r) : r.instBuf);
  // the instrumental with the backing vocals left in: the part of the vocals that is spread left and right (the side
  // signal) goes back in; the lead sits in the centre and stays out
  function instBV(r) {
    if (r.instBV) return r.instBV; const a = r.instBuf, v = r.acapBuf; if (!a || !v || v.numberOfChannels < 2) return a;
    const L = a.getChannelData(0).slice(), R = (a.numberOfChannels > 1 ? a.getChannelData(1) : a.getChannelData(0)).slice(), vl = v.getChannelData(0), vr = v.getChannelData(1);
    for (let i = 0; i < L.length; i++) { const sd = ((vl[i] || 0) - (vr[i] || 0)) * 0.5; L[i] += sd; R[i] -= sd; }
    return (r.instBV = mk([L, R], a.sampleRate));
  }
  // where vocal leftovers are likely: the stretches where the two vocal models disagree most
  function leftoverRanges(r) {
    const lo = r.leftover; if (!lo || !lo.v) return []; const out = []; let a = -1, gap = 0;
    lo.v.forEach((d, k) => { if (d > 0.35) { if (a < 0) a = k; gap = 0; } else if (a >= 0 && ++gap > 2) { const z = k - gap + 1; if ((z - a) * lo.blk >= 1) out.push([a * lo.blk, z * lo.blk]); a = -1; gap = 0; } });
    if (a >= 0) out.push([a * lo.blk, lo.v.length * lo.blk]); return out.filter(([x, y]) => !(r.fix && r.fix.clean || []).some(([p, q]) => p <= x && q >= y));
  }
  function cleanParts(r, ranges) { if (!ranges.length) return; r.fix = { ...(r.fix || {}) }; r.fix.clean = (r.fix.clean || []).concat(ranges.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)])); if (typeof saveFix === 'function') saveFix(r); cleanInst(r.instBuf, r.acapBuf, ranges); r.instBV = null; }
  function uncleanAll(r) { if (!r.fix || !r.fix.clean) return; delete r.fix.clean; if (typeof saveFix === 'function') saveFix(r); r.instBV = null; finishStems(r); }
  const DL = '<svg class="dlic" viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
  function instHtml(r, big) {
    const name = esc(Song.seq(r).name);
    if (r.separating || r.sepP) { const p = r.sepPct || 0;
      return `<div class="row between"><h2>Instrumental</h2><span class="pill">Removing vocals…</span></div>
        <div class="ibar"><i style="width:${Math.max(2, Math.round(p * 100))}%"></i><b>${Math.round(p * 100)}%</b></div>
        <p class="imsg small">${esc(r.sepMsg || 'Starting')}${r.sepEta ? ` · about ${fmtEta(r.sepEta)} left` : ''}</p>
        <p class="small muted hint">It keeps going if you switch pages. The first time also downloads the vocal model (67 MB, kept for next time). Each song is done once and saved.</p>`; }
    if (!sepReady(r)) return `<div class="row between"><h2>Instrumental</h2><span class="pill">${name}</span></div>
        <p class="${big ? '' : 'muted'}">Take the singing out of this song. You get the instrumental and the vocals on their own.</p>
        ${r.sepErr ? `<p class="small" style="color:var(--warn)">Last try didn't work: ${esc(r.sepErr)}</p>` : ''}
        <div class="row"><button class="primary big" id="instGo"><svg class="glyph" viewBox="0 0 24 24"><path d="M4 18V9M9 18V5M14 18v-6M19 18V8"/><path class="g-frame" d="M3 4l18 16"/></svg>${r.sepErr ? 'Try again' : 'Remove vocals'}</button></div>`;
    const v = S.instView || 'inst', on = iPlaying && Player.playing, c = r.crop, ly = lyricsFor(r);
    return `<div class="row between"><h2>Instrumental</h2><span class="pill ok">Ready · ${fmtSec(r.instBuf.duration)}</span></div>
      <div class="iplay"><button class="play big${on ? ' on' : ''}" id="instPlay" aria-label="${on ? 'Stop' : 'Play'}" title="${c ? 'Plays the part you picked' : 'Plays the whole song'}">${on ? '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>'}</button>
        <div class="seg ichoose">${[['inst', 'Instrumental'], ['acap', 'Vocals only'], ['orig', 'Original']].map(([k, l]) => `<button data-iview="${k}" class="${v === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="crop-h"><b>Crop</b><span class="small muted">${c ? 'Drag the edges to adjust. Drag somewhere else to start over.' : 'Drag across the waveform to pick the part you want to keep.'}</span></div>
      <div class="cropwrap" id="cropWrap"><canvas id="instWave"></canvas><div class="crop-dim l"></div><div class="crop-dim r"></div><div class="crop-sel"><i class="h0"></i><i class="h1"></i></div><div class="crop-ph"></div></div>
      ${ly ? `<details class="crop-ly"${S.cropLyOpen ? ' open' : ''}><summary>Pick by lyrics: tap a line, then another to take everything between</summary><div class="crop-lines">${ly.lines.map((l, i) => `<button data-cl="${i}" class="${c && c.lines && i >= c.lines[0] && i <= c.lines[1] ? 'on' : ''}"><span class="mono">${fmtSec(l.t).replace(/\.\d$/, '')}</span>${esc(l.words.map(w => w.w).join(' '))}</button>`).join('')}</div></details>` : `<p class="small muted">Want to cut by lyrics? <button class="linkbtn small" data-go="lyrics">Find the lyrics</button> and the lines show up here.</p>`}
      ${c ? `<div class="crop-bar">
        <div class="row"><label class="small">Start <input type="text" id="cropA" value="${fmtT(c.t0)}"></label><label class="small">End <input type="text" id="cropB" value="${fmtT(c.t1)}"></label><span class="small mono" id="cropLen">${(c.t1 - c.t0).toFixed(1)} s</span>
          <label class="chk small"><input type="checkbox" id="cropSnap" ${S.cropSnap !== false ? 'checked' : ''}> Snap to beats</label><label class="chk small"><input type="checkbox" id="cropFade" ${S.cropFade ? 'checked' : ''}> Fade in/out</label><label class="chk small"><input type="checkbox" id="cropLoop" ${S.cropLoop ? 'checked' : ''}> Loop</label></div>
        <div class="row"><b class="small">Cropped ${srcLabel[v]}:</b><button class="primary" id="cropKeep">Save as clip</button><button data-cdl="wav">${DL}Download</button><button data-cdl="mp3">${DL}MP3</button><button class="ghost" id="cropClear">Clear</button></div>
      </div>` : ''}
      ${(() => { const lr = leftoverRanges(r), done = (r.fix && r.fix.clean || []).length; return v === 'inst' ? `<div class="row small ileft">${lr.length ? `<span><span class="lodot"></span> Vocal leftovers are likely in ${lr.length} place${lr.length > 1 ? 's' : ''} (marked under the waveform)</span><button id="instClean">Clean ${lr.length > 1 ? 'them' : 'it'}</button>` : r.leftover ? '<span class="muted">✓ No likely vocal leftovers found</span>' : ''}${c ? '<button id="instCleanSel">Clean the cropped part</button>' : ''}${done ? `<button class="ghost" id="instUnclean">Undo cleaning (${done})</button>` : ''}
        <label class="chk"><input type="checkbox" id="instBV" ${S.keepBV ? 'checked' : ''}> Keep backing vocals</label></div>` : ''; })()}
      <div class="row"><b class="small">Whole song:</b><button id="instVid" title="A music video of what is playing here">Video</button><button data-idl="inst-wav">${DL}Download instrumental</button><button data-idl="inst-mp3">${DL}MP3</button><button data-idl="acap-wav">${DL}Download vocals</button></div>
      <div class="row"><button id="instLib">Add instrumental to my library</button><button class="ghost" data-go="stems">Fine-tune in the Stems mixer</button></div>`;
  }
  // the lyrics found for this song, if any (loads saved ones in the background)
  function lyricsFor(r) { try { return Sections.lyrics && Sections.lyrics.dataFor ? Sections.lyrics.dataFor(r) : null; } catch (e) { return null; } }
  function wireInst(m, r) {
    const card = m.querySelector('#instCard'); if (!card) return;
    const again = () => { card.innerHTML = instHtml(r, card.classList.contains('big')); wireInst(m, r); };
    const go1 = card.querySelector('#instGo'); if (go1) go1.onclick = () => { r.sepErr = null; separate(r); again(); };
    card.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { if (iPlaying) Player.stop(); go(b.dataset.go); });
    if (!sepReady(r) || !card.querySelector('#cropWrap')) return; // (still splitting: the progress view has no editor yet)
    const v = S.instView || 'inst', buf = ibuf(r, v), dur = buf.duration, seq = Song.seq(r);
    const wrap = card.querySelector('#cropWrap'), cv = card.querySelector('#instWave'), W = Math.max(280, wrap.clientWidth), H = 110;
    const c2 = hiDPI(cv, W, H); drawPeaksHolo(c2, bufPeaks(buf, W), 0, 4, W, H - 8);
    if (v === 'inst') { c2.fillStyle = 'rgba(242,112,127,.75)'; leftoverRanges(r).forEach(([a, b]) => c2.fillRect(a / dur * W, H - 5, Math.max(3, (b - a) / dur * W), 4)); c2.fillStyle = 'rgba(95,211,154,.7)'; (r.fix && r.fix.clean || []).forEach(([a, b]) => c2.fillRect(a / dur * W, H - 5, Math.max(3, (b - a) / dur * W), 4)); }
    { const ic = card.querySelector('#instClean'); if (ic) ic.onclick = () => { ic.disabled = true; ic.textContent = 'Cleaning…'; setTimeout(() => { cleanParts(r, leftoverRanges(r)); toast('Cleaned. The green marks show what was tidied; Undo cleaning puts it back.', 5000); again(); }, 30); };
      const is = card.querySelector('#instCleanSel'); if (is) is.onclick = () => { is.disabled = true; setTimeout(() => { cleanParts(r, [[r.crop.t0, r.crop.t1]]); toast('Cleaned the cropped part.', 4000); again(); }, 30); };
      const iu = card.querySelector('#instUnclean'); if (iu) iu.onclick = () => { uncleanAll(r); again(); };
      const iv = card.querySelector('#instVid'); if (iv) iv.onclick = () => Video.open(ibuf(r, v), { title: r.name.replace(/\.[^.]+$/, ''), artist: v === 'inst' ? 'Instrumental' : v === 'acap' ? 'Vocals' : '', lines: v === 'inst' ? [] : ((Sections.lyrics.dataFor(r) || {}).lines || []).map(l => ({ t: l.t ?? l.lt, end: l.end, text: l.text || (l.words || []).map(w => w.w || w.word || w.text || '').join(' ') })).filter(l => l.t != null) });
      const ib = card.querySelector('#instBV'); if (ib) ib.onchange = () => { S.keepBV = ib.checked; if (iPlaying) { Player.stop(); iPlaying = false; } again(); }; }
    const xOf = t => t / dur * W, tOf = x => Math.max(0, Math.min(dur, x / W * dur));
    const snap = (t, free) => { if (free || S.cropSnap === false) return t; const b = Math.round(Song.secToBeat(seq, t)); const ts = Song.beatToSec(seq, b); return Math.abs(ts - t) < 60 / seq.bpm * 0.5 ? Math.max(0, Math.min(dur, ts)) : t; };
    const show = () => { const c = r.crop, sel = wrap.querySelector('.crop-sel'), dl = wrap.querySelector('.crop-dim.l'), dr = wrap.querySelector('.crop-dim.r');
      if (!c) { sel.style.display = dl.style.display = dr.style.display = 'none'; return; }
      sel.style.display = dl.style.display = dr.style.display = ''; const a = xOf(c.t0), b = xOf(c.t1); sel.style.left = a + 'px'; sel.style.width = Math.max(2, b - a) + 'px'; dl.style.width = a + 'px'; dr.style.left = b + 'px';
      const A = card.querySelector('#cropA'), B = card.querySelector('#cropB'), L = card.querySelector('#cropLen'); if (A && document.activeElement !== A) A.value = fmtT(c.t0); if (B && document.activeElement !== B) B.value = fmtT(c.t1); if (L) L.textContent = (c.t1 - c.t0).toFixed(1) + ' s'; };
    show();
    const ph = wrap.querySelector('.crop-ph'); Player.onFrame(t => { if (!document.body.contains(ph)) return; ph.style.display = iPlaying && Player.playing ? '' : 'none'; ph.style.left = xOf(Math.min(dur, t)) + 'px'; }, 'instph');
    // drag: new range, or move an edge
    wrap.onpointerdown = e => {
      const rc = wrap.getBoundingClientRect(), x = e.clientX - rc.left, c = r.crop; let mode = 'new', anchor = tOf(x);
      if (c) { if (Math.abs(x - xOf(c.t0)) < 10) { mode = 'a'; } else if (Math.abs(x - xOf(c.t1)) < 10) { mode = 'b'; } }
      try { wrap.setPointerCapture(e.pointerId); } catch (er) { }
      let moved = false; const was = !!r.crop;
      const mv = ev => { const t = snap(tOf(ev.clientX - rc.left), ev.shiftKey); if (!moved && Math.abs(ev.clientX - e.clientX) < 4) return; moved = true;
        if (mode === 'new') r.crop = { t0: Math.min(anchor, t), t1: Math.max(anchor, t) }; else if (mode === 'a') r.crop = { t0: Math.min(t, r.crop.t1 - 0.05), t1: r.crop.t1 }; else r.crop = { t0: r.crop.t0, t1: Math.max(t, r.crop.t0 + 0.05) };
        if (mode === 'new') anchor = snap(anchor, ev.shiftKey); show(); };
      const up = () => { wrap.removeEventListener('pointermove', mv); wrap.removeEventListener('pointerup', up); wrap.removeEventListener('pointercancel', up);
        if (r.crop && r.crop.t1 - r.crop.t0 < 0.1) r.crop = null;
        if (!moved) { // a tap: play from there
          const t = tOf(x); iPlaying = true; if (r.crop && t >= r.crop.t0 && t < r.crop.t1) playRange(buf, t, r.crop.t1, false, () => { iPlaying = false; again(); }); else Player.play([{ buf }], { from: t }); again(); return; }
        if (r.crop) r.crop.lines = null;
        if (!was || iPlaying) { if (iPlaying) { iPlaying = false; Player.stop(); } }
        again(); };
      wrap.addEventListener('pointermove', mv); wrap.addEventListener('pointerup', up); wrap.addEventListener('pointercancel', up);
    };
    const play = from => { iPlaying = true; const c = r.crop; if (c) playRange(buf, from != null && from >= c.t0 && from < c.t1 ? from : c.t0, c.t1, !!S.cropLoop, () => { iPlaying = false; again(); }); else Player.play([{ buf }], { from: from || 0 }); };
    card.querySelector('#instPlay').onclick = () => { if (iPlaying && Player.playing) { Player.stop(); iPlaying = false; } else play(); again(); };
    // switching while it plays carries on from the same moment, so you can compare
    card.querySelectorAll('[data-iview]').forEach(b => b.onclick = () => { const at = iPlaying && Player.playing ? Player.pos() : null; S.instView = b.dataset.iview; again(); if (at != null) { const nb = ibuf(r, S.instView); iPlaying = true; const c = r.crop; if (c) playRange(nb, at, c.t1, !!S.cropLoop, () => { iPlaying = false; again(); }); else Player.play([{ buf: nb }], { from: at }); again(); } });
    // lyrics lines pick the range
    const det = card.querySelector('.crop-ly'); if (det) det.ontoggle = () => { S.cropLyOpen = det.open; };
    const ly = lyricsFor(r);
    card.querySelectorAll('[data-cl]').forEach(b => b.onclick = () => {
      const i = +b.dataset.cl, c = r.crop; let a = i, z = i;
      if (c && c.lines) { const [p, q] = c.lines; if (p === q && p === i) { r.crop = null; again(); return; } if (i < p) { a = i; z = q; } else if (i > q) { a = p; z = i; } else if (i === p) { a = p + 1; z = q; } else if (i === q) { a = p; z = q - 1; } if (a > z) { r.crop = null; again(); return; } }
      const sp = Lyrics.span(ly, a, z, dur); r.crop = { t0: sp[0], t1: sp[1], lines: [a, z] };
      if (iPlaying) { Player.stop(); iPlaying = false; } again(); play();
    });
    const c = r.crop;
    if (c) {
      const setT = (k, el) => { const t = parseT(el.value); if (t == null) { el.value = fmtT(c[k]); return; } c[k] = Math.max(0, Math.min(dur, t)); if (c.t1 - c.t0 < 0.05) { if (k === 't0') c.t0 = Math.max(0, c.t1 - 0.05); else c.t1 = Math.min(dur, c.t0 + 0.05); } c.lines = null; show(); };
      const A = card.querySelector('#cropA'), B = card.querySelector('#cropB'); A.onchange = () => setT('t0', A); B.onchange = () => setT('t1', B);
      card.querySelector('#cropSnap').onchange = e => { S.cropSnap = e.target.checked; };
      card.querySelector('#cropFade').onchange = e => { S.cropFade = e.target.checked; };
      card.querySelector('#cropLoop').onchange = e => { S.cropLoop = e.target.checked; if (iPlaying) { Player.stop(); play(); } };
      card.querySelector('#cropClear').onclick = () => { r.crop = null; if (iPlaying) { Player.stop(); iPlaying = false; } again(); };
      const nm = () => `${IO.safeName(seq.name)}_${srcLabel[v].replace(' ', '-')}_${fmtT(c.t0).replace(':', 'm')}-${fmtT(c.t1).replace(':', 'm')}`;
      card.querySelectorAll('[data-cdl]').forEach(b => b.onclick = () => rightsInline(card, () => downloadPart(b, cutBuf(buf, c.t0, c.t1, S.cropFade), nm(), b.dataset.cdl)));
      card.querySelector('#cropKeep').onclick = async e => {
        const words = c.lines && ly ? ly.lines.slice(c.lines[0], c.lines[1] + 1).map(l => l.words.map(w => w.w).join(' ')).join(' / ') : null;
        const def = `${seq.name} · ${srcLabel[v]} · ${words ? '“' + words.slice(0, 40) + (words.length > 40 ? '…' : '') + '”' : fmtT(c.t0) + '–' + fmtT(c.t1)}`;
        const name = await Dialog.prompt('Save clip', def, 'Clip name'); if (!name) return;
        await keepClip(r, { t0: c.t0, t1: c.t1, src: v, name, lyrics: words, fade: S.cropFade });
        toast(`Clip saved: ${esc(name)}. Find it in My Library → Clips, or put it in Song Builder.`, 6000);
      };
    }
    const rights = go2 => rightsInline(card, go2);
    const fname = IO.safeName(Song.seq(r).name);
    card.querySelectorAll('[data-idl]').forEach(b => b.onclick = () => rights(async () => {
      const [k, f] = b.dataset.idl.split('-'), bb = k === 'acap' ? r.acapBuf : (S.keepBV ? instBV(r) : r.instBuf), nm = `${fname}_${k === 'acap' ? 'vocals' : 'instrumental'}`;
      if (f === 'wav' && typeof Game !== 'undefined' && !r._instXP) { r._instXP = 1; Game.addXP(10, 'Instrumental'); }
      await downloadPart(b, bb, nm, f);
    }));
    const lib = card.querySelector('#instLib'); if (lib) lib.onclick = () => addToLibrary(r, 'inst', lib);
    if (!card._un) card._un = Player.onState(() => { if (!document.body.contains(card)) { card._un(); return; } if (!Player.playing && iPlaying) { iPlaying = false; again(); } });
  }
  // the Instrumental page: one song, one big button; or pick a new song and it starts by itself
  function renderInst(m) {
    const r = curSong();
    if (r && S.instAuto && !S.instAuto.includes(r.id) && !sepReady(r) && !r.sepP && r.source !== 'midi') { S.instAuto = 0; separate(r); }
    m.innerHTML = `<div class="stack">
      <div class="row between"><div class="row">${r && songPicker() ? songPicker() : ''}</div><button id="instNew"><svg class="glyph" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>Make one from another song</button></div>
      ${r ? (r.source === 'midi' ? `<div class="card stack"><h2>Instrumental</h2><p class="muted">This is a MIDI song, so every part is already separate. Open Notes to hear or mute each one.</p></div>` : `<div class="card stack instbox big" id="instCard">${instHtml(r, true)}</div>`)
        : `<div class="card stack instbox big"><h2>Make an instrumental</h2><p>Choose a song (MP3, WAV, M4A, FLAC or a video) and the vocals are taken out automatically.</p><div class="row"><button class="primary big" id="instPick">Choose a song</button></div><p class="small muted">Or drag a song file anywhere onto this window.</p></div>`}
    </div>`;
    const pick = () => { S.instAuto = S.refs.map(x => x.id); document.getElementById('addIn').click(); };
    m.querySelector('#instNew').onclick = pick; const ip = m.querySelector('#instPick'); if (ip) ip.onclick = pick;
    const sel = m.querySelector('#songSel'); if (sel) sel.onchange = () => { const nr = S.refs.find(x => x.id === sel.value); if (nr && nr.analysis) { Player.stop(); iPlaying = false; activate(nr); } };
    if (r) wireInst(m, r);
  }
  // keeps a copy in My Library as its own song, without leaving the song you are on (open it from the Library any time)
  async function addToLibrary(r, kind, btn) {
    const seq = Song.seq(r), name = `${seq.name} (${kind === 'inst' ? 'instrumental' : 'vocals'}).wav`, buf = kind === 'inst' ? r.instBuf : r.acapBuf;
    if (btn) btn.disabled = true;
    try {
      const bytes = await new Blob([IO.wav(buf)]).arrayBuffer(), hash = await hashBytes(bytes);
      if (await Store.getItem('song:' + hash)) { toast(`"${esc(name)}" is already in My Library.`); return; }
      await Library.storeSong({ hash, name, type: 'audio/wav', size: bytes.byteLength, bytes, duration: buf.duration });
      toast(`Saved to My Library as "${esc(name)}". Open it there any time.`, 5000); if (btn) btn.textContent = 'Saved to library';
    } catch (e) { if (btn) btn.disabled = false; toast('Could not save it: ' + esc(e.message || e), 6000); }
  }
  // ---------- the Stems page: the full mixer ----------
  function renderStems(m) {
    const r = curSong();
    if (!r) { m.innerHTML = `<div class="stack">${addCard()}</div>`; wireAdd(m); return; }
    if (r.source === 'midi') { m.innerHTML = `<div class="card stack"><h2>Stems</h2><p class="muted">This is a MIDI song, so every part is already separate. Open Notes to hear, solo and edit each one.</p><div class="row"><button class="primary" data-go="explorer">Open Notes</button></div></div>`; m.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go)); return; }
    m.innerHTML = `<div class="stack">${songPicker() ? `<div class="row">${songPicker()}</div>` : ''}<div class="card stack" id="mixCard" data-full="1">${mixerHtml(r, Song.seq(r), true)}</div>
      <p class="small muted hint">Tip: solo (S) or mute (M) any part while it plays. Drag across the song to pick a part, then Save clip keeps just what you hear.</p></div>`;
    const sel = m.querySelector('#songSel'); if (sel) sel.onchange = () => { const nr = S.refs.find(x => x.id === sel.value); if (nr && nr.analysis) { Player.stop(); activate(nr); } };
    wireMixer(m.querySelector('#mixCard'), r);
    if (!r.stemBufs && !r.sepP && !r.sepErr) separate(r); // opening Stems starts the split
  }
  Sections.instrumental = { render: renderInst, toggle: () => { const b = document.getElementById('instPlay'); if (b) b.click(); else toggle(); }, history: () => ({ undo: false, redo: false }), save: () => go('library') };
  Sections.stems = { render: renderStems, toggle, history: () => ({ undo: false, redo: false }), save: () => go('library') };
  Sections.studio = { instBV, _combine: combineVocals, _clean: cleanInst, render, toggle, quick, cut: { srcBuf, cutBuf, playRange, keepClip, rightsInline, downloadPart, fmtT }, ensureStems: (r) => separate(r), separate, aiOK: () => true, checkGpu: () => {}, history: () => ({ undo: false, redo: false }), save: () => go('library') };
})();
