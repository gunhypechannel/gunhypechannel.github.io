// ui.js - panels: Import, Analysis, Arrange, Sequencer, Piano roll. More panels in ui2.js.
'use strict';
const UI = (() => {
  const TABS = ['Import', 'Analysis', 'Arrange', 'Sequencer', 'Piano roll', 'Sounds', 'Mixer', 'Compare', 'Assistant', 'Export'];
  const P_ = {}; // panel renderers
  const cssCache = {}; // single-theme page: token values never change, so read each once
  const css = v => cssCache[v] || (cssCache[v] = getComputedStyle(document.documentElement).getPropertyValue(v).trim());
  const COLOR = r => css('--' + r);
  const fmtT = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  const confBar = c => c == null ? '' : `<span class="conf"><i style="width:${Math.round(c * 100)}%;background:${c > 0.66 ? 'var(--good)' : c > 0.33 ? 'var(--warn)' : 'var(--bad)'}"></i></span><span class="mono small">${Math.round(c * 100)}%</span>`;
  const badge = k => ({ m: '<span class="badge b-det">Measured</span>', e: '<span class="badge b-est">Estimated</span>', a: '<span class="badge b-na">Assumed</span>' }[k]);
  function canvas(cv, h, w) { const dpr = window.devicePixelRatio || 1, cw = w || cv.parentElement.clientWidth || 600; cv.style.height = h + 'px'; if (w) cv.style.width = w + 'px'; cv.width = Math.round(cw * dpr); cv.height = Math.round(h * dpr); const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); return { c, w: cw, h }; }
  const needProject = () => S.project ? '' : `<div class="card"><h2>Waiting for a reference</h2><p class="muted">${S.busy ? 'Analysis is running. This panel fills in when it finishes.' : 'Import a track on the Import tab to start.'}</p></div>`;

  // ---------- playhead: a composited line moved with transform, so playback never repaints canvases ----------
  let frameFns = [];
  function onFrame(fn) { frameFns.push(fn); fn(curPos()); }
  function hostFor(cv) { if (cv.parentElement.classList.contains('ph-host')) return cv.parentElement; const h = document.createElement('div'); h.className = 'ph-host'; cv.replaceWith(h); h.appendChild(cv); return h; }
  function playhead(host, xOf, maxX) {
    const ln = document.createElement('i'); ln.className = 'ph'; host.appendChild(ln); let last = NaN;
    return t => { let x = xOf(t); x = x == null || x < 0 || (maxX && x > maxX) ? -10 : Math.round(x * 2) / 2; if (x === last) return; last = x; ln.style.transform = `translate3d(${x}px,0,0)`; };
  }
  // waveform min/max per pixel column, cached per buffer and width
  const peakCache = new WeakMap();
  function peaks(buf, w) {
    let byW = peakCache.get(buf); if (!byW) peakCache.set(buf, byW = {}); if (byW[w]) return byW[w];
    const d = buf.getChannelData(0), per = d.length / w, mn = new Float32Array(w), mx = new Float32Array(w), stride = Math.max(1, Math.floor(per / 96));
    for (let x = 0; x < w; x++) { let a = 0, b = 0; const e = Math.min(d.length, Math.floor((x + 1) * per)); for (let i = Math.floor(x * per); i < e; i += stride) { const v = d[i]; if (v < a) a = v; else if (v > b) b = v; } mn[x] = a; mx[x] = b; }
    return (byW[w] = { mn, mx });
  }

  function init() {
    S.lastIn = S.lastIn || {};
    $('#sections').innerHTML = SECTION_GROUPS.map(g => `<button data-g="${g.id}" title="${g.label}">${g.icon}<span>${g.label}</span></button>`).join('');
    $('#sections').onclick = e => { const id = e.target.closest('button')?.dataset.g, g = SECTION_GROUPS.find(x => x.id === id); if (!g) return; const k = S.lastIn[g.id] && g.secs.includes(S.lastIn[g.id]) ? S.lastIn[g.id] : g.secs[0]; if (k !== S.section) go(k); };
    $('#subnav').onclick = e => { const k = e.target.closest('button')?.dataset.s; if (k && k !== S.section) { go(k); } };
    // long grey help paragraphs show two lines with "More"
    const clampHelp = () => { $('#main').querySelectorAll('p.muted').forEach(p => { if (p.dataset.cl || p.classList.contains('hint') || p.textContent.length < 170 || p.querySelector('a,button,input,select,label,textarea')) return; p.dataset.cl = '1'; p.classList.add('clamp'); if (p.scrollHeight <= p.clientHeight + 2) { p.classList.remove('clamp'); return; } const b = document.createElement('button'); b.className = 'morebtn'; b.type = 'button'; b.textContent = 'More'; b.onclick = () => { b.textContent = p.classList.toggle('clamp') ? 'More' : 'Less'; }; p.after(b); }); };
    let clT = 0; new MutationObserver(() => { clearTimeout(clT); clT = setTimeout(clampHelp, 60); }).observe($('#main'), { childList: true, subtree: true });
    $('#tabs').innerHTML = TABS.map(t => `<button data-t="${t}" role="tab">${t === 'Import' ? 'References' : t}</button>`).join('');
    $('#tabs').onclick = e => { const t = e.target.closest('button')?.dataset.t; if (t && t !== S.tab) { S.tab = t; refresh(); e.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); } };
    let lastW = innerWidth;
    window.addEventListener('resize', () => { if (Math.abs(innerWidth - lastW) < 40) return; lastW = innerWidth; clearTimeout(init.rz); init.rz = setTimeout(refresh, 250); });
    /* help text on every page stays out of the way until asked for */
    { const tb = $('#tipsBtn'), set = on => { document.body.classList.toggle('tips', on); tb.setAttribute('aria-pressed', on); lsSet('tips2', on); }; set(lsGet('tips2', false) === true); tb.onclick = () => set(!document.body.classList.contains('tips')); }
    refresh();
  }
  function refresh() {
    const rb = S.section === 'rebuild';
    const grp = groupOf(S.section); S.lastIn = S.lastIn || {}; S.lastIn[grp.id] = S.section; $('#top').dataset.sec = S.section;
    document.querySelectorAll('#sections button').forEach(b => { const on = b.dataset.g === grp.id; b.classList.toggle('cur', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
    const sn = $('#subnav'); sn.hidden = grp.secs.length < 2;
    if (!sn.hidden) sn.innerHTML = grp.secs.concat((grp.more || []).filter(k => k === S.section)).map(k => `<button data-s="${k}" class="${k === S.section ? 'cur' : ''}" aria-current="${k === S.section ? 'page' : 'false'}">${SUB_LABEL[k] || SECTION_META[k].label}</button>`).join('');
    $('#tabs').hidden = !rb; $('#abSeg').hidden = !rb; $('#rebuildSettings').hidden = !rb; $('#moreBtn').hidden = !rb;
    if (!rb) {
      frameFns = []; S.onFrame = null; Player.clearFrames();
      const m = $('#main'); m.innerHTML = '';
      const sec = Sections[S.section];
      try { sec ? sec.render(m) : (m.innerHTML = '<div class="card">This section is not available.</div>'); pendingBanner(m); } catch (e) { console.error(e); m.innerHTML = `<div class="card stack"><h2>Something went wrong drawing this page</h2><p class="muted small mono">${esc(e.message)}</p></div>`; }
      const h = sec && sec.history ? sec.history() : { undo: false, redo: false }; $('#undo').disabled = !h.undo; $('#redo').disabled = !h.redo;
      if (typeof Drawer !== 'undefined') Drawer.paint();
      return;
    }
    if (!P_[S.tab]) S.tab = 'Analysis';
    document.querySelectorAll('#tabs button').forEach(b => { const on = b.dataset.t === S.tab; b.classList.toggle('cur', on); b.setAttribute('aria-selected', on); });
    frameFns = []; S.onFrame = t => { for (const f of frameFns) f(t); };
    const m = $('#main');
    m.innerHTML = (S.tab === 'Import' ? '' : needProject()) || '';
    if (S.tab === 'Import' || S.project) P_[S.tab](m);
    if (S.tab !== 'Import') { songBar(m); pendingBanner(m); }
    syncHeader();
  }
  // which song the rebuild is working from, with a switch when there is more than one
  function songBar(m) {
    const list = S.refs.filter(r => (r.analysis || !r.failed) && r.source !== 'clip'); if (!S.ref) return;
    const el = document.createElement('div'); el.className = 'row'; el.style.marginBottom = '12px';
    el.innerHTML = `<span class="small muted">Rebuilding</span>` + (list.length > 1 ? `<select id="rbSong">${list.map(r => `<option value="${r.id}" ${r === S.ref ? 'selected' : ''} ${r.analysis ? '' : 'disabled'}>${esc(r.name)}${r.analysis ? '' : ' (analyzing…)'}</option>`).join('')}</select>` : `<b>${esc(S.ref.name)}</b>`);
    m.prepend(el);
    const sel = el.querySelector('#rbSong'); if (sel) sel.onchange = () => { const nr = S.refs.find(x => x.id === sel.value); if (nr && nr.analysis) activate(nr); };
  }
  // while a newly added song is still being analysed or transcribed, say so on the tool pages
  function pendingBanner(m) {
    if (S.section === 'library') return;
    const pend = S.refs.find(x => !x.analysis && !x.failed && x.source !== 'demo'), r = curSong(), noting = r && r.source !== 'demo' && !r.tr && !r.trFailed;
    if (!pend && !noting) return;
    const name = esc((pend || r).name.replace(/\.[^.]+$/, ''));
    const msg = pend ? `Analyzing <b>${name}</b>… ${S.section === 'studio' ? '' : 'This page switches to it automatically when it is ready (usually under a minute).'}` : `Finding the notes in <b>${name}</b>… ${S.section === 'teacher' ? 'The lesson updates by itself when they are ready.' : ''}`;
    const el = document.createElement('div'); el.className = 'note info'; el.style.marginBottom = '14px'; el.innerHTML = msg + ` <span class="mono small" id="pendPct"></span>`; m.prepend(el);
  }
  function onRecon() { if (S.section === 'rebuild' && ['Compare', 'Analysis', 'Sounds'].includes(S.tab)) refresh(); }

  // ---------- Import ----------
  P_['Import'] = m => {
    const refs = S.refs;
    m.innerHTML = `<div class="grid">
      ${S.pickBlocked ? `<div class="card wide stack" style="border-color:var(--bad)"><h2>It looks like your phone's file picker didn't open</h2>
        <p>The view you opened SamepleAll in is blocking file selection. This happens inside some in-app viewers, including the Claude phone app.</p>
        <p><b>Fix:</b> open this same link in <b>Chrome</b> (Android) or <b>Safari</b> (iPhone) and sign in to claude.ai there. In the Claude app, use the share or "Open in browser" option on the artifact, or copy the link and paste it into your browser.</p>
        <div class="row"><button id="copyLink">Copy page link</button><span class="small muted mono" id="linkTxt"></span></div></div>` : ''}
      <div class="card stack"><h3>Add a reference</h3>
        <div class="drop" id="drop"><h2>Add a song or beat</h2><span class="muted small">MP3, WAV, FLAC, M4A/AAC, Ogg, Opus, AIFF, or a video file (its sound is used). On a computer you can also drop files here.</span>
          <div class="row" style="justify-content:center">
            <input type="file" id="fileIn" class="vh" accept="audio/*,video/*" multiple><label class="btn primary big" for="fileIn">Pick audio from this device</label>
            <input type="file" id="anyIn" class="vh" multiple><label class="btn big" for="anyIn">Browse all files</label>
          </div>
        </div>
        <div class="small muted stack" style="gap:4px">
          <span><b>Android:</b> "Pick audio" opens your phone's file picker (Audio, Downloads, Drive, voice recordings). If a file is greyed out, use "Browse all files".</span>
          <span><b>iPhone / iPad:</b> choose from Files or from a video in Photos. Songs in the Apple Music library can't be picked: iOS doesn't let other apps read them. Save the file to Files first.</span>
          <span><b>Streaming apps</b> (Spotify, Apple Music, YouTube Music downloads) store songs encrypted, so no app can import them. Use files you bought or own, or a voice-memo recording.</span>
        </div>
        <details><summary class="small muted">What happened when I tapped (troubleshooting)</summary><pre id="pickLog" class="small mono" style="white-space:pre-wrap;margin:6px 0 0">${esc(Pick.log.join('\n') || 'Nothing yet. Tap a pick button and the steps appear here.')}</pre></details>
      </div>
      <div class="card stack"><h3>YouTube link</h3>
        <div class="row"><input type="url" id="yt" placeholder="https://www.youtube.com/watch?v=…" style="flex:1"><button id="ytGo">Check link</button></div>
        <div id="ytOut" class="small muted">SamepleAll has no YouTube converter. Ripping audio from YouTube goes around its download protection and breaks its terms, so the app won't do it.</div>
        <div class="small stack" style="gap:4px"><b>Ways to get a YouTube track in legally</b>
          <span>• Your own upload: YouTube Studio › Content › ⋮ › Download, then pick the file here.</span>
          <span>• Many producers sell or give away the beat file (link in the video description, BeatStars, Bandcamp). Download it and pick it here.</span>
          <span>• For study only: play the video on another device and record it with your phone's voice recorder, then pick the recording. Quality is lower but tempo, key and patterns still come through.</span></div>
      </div>
      <div class="card wide"><h3>References in this session</h3>
        ${refs.length ? `<div class="scrollx"><table><tr><th>Name</th><th>Length</th><th>Rate</th><th>Ch</th><th>Format</th><th>Bit depth</th><th>BPM</th><th>Key</th><th></th></tr>
        ${refs.map(r => { const a = r.analysis; return `<tr><td>${esc(r.name)}${r === S.ref ? ' <span class="badge b-det">active</span>' : ''}${r.source === 'demo' ? ' <span class="badge b-na">example</span>' : ''}</td>
          <td class="mono">${fmtT(r.buffer.duration)}</td><td class="mono">${r.buffer.sampleRate} Hz</td><td class="mono">${r.buffer.numberOfChannels}</td><td>${esc(r.info.format)}${r.info.size ? ` <span class="muted small">${(r.info.size / 1048576).toFixed(1)} MB</span>` : ''}</td><td class="small">${esc(r.info.bitDepth)}</td>
          <td class="mono">${a ? a.grid.bpm : r.failed ? 'failed' : '…'}</td><td>${a ? DSP.NOTE[a.key.tonic] + ' ' + a.key.mode : ''}</td>
          <td class="row">${a && r !== S.ref ? `<button data-use="${r.id}">Use</button>` : ''}<button data-del="${r.id}">Remove</button></td></tr>`; }).join('')}</table></div>` : '<p class="muted">Nothing imported yet.</p>'}
        <p class="small muted">Audio stays in this browser tab. Nothing is uploaded. Remove clears it from memory; closing the tab clears everything.</p>
      </div>
      ${sharedPanel()}
    </div>`;
    ['#fileIn', '#anyIn'].forEach(id => { $(id).onchange = e => { const fs = [...e.target.files]; e.target.value = ''; importFiles(fs); }; watchPicker($(id)); });
    const cl = $('#copyLink'); if (cl) cl.onclick = async () => { const u = 'https://claude.ai/artifact/2q3gF4LxZLKfUnivpRy8cP'; $('#linkTxt').textContent = u; try { await navigator.clipboard.writeText(u); toast('Link copied. Paste it into Chrome or Safari.'); } catch (e) { const r = document.createRange(); r.selectNodeContents($('#linkTxt')); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Copy the selected link, then paste it into Chrome or Safari.', 6000); } };
    const d = $('#drop'); d.ondragenter = d.ondragover = e => { e.preventDefault(); d.classList.add('over'); }; d.ondragleave = () => d.classList.remove('over');
    $('#ytGo').onclick = () => {
      const u = $('#yt').value.trim(), id = (u.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || [])[1];
      $('#ytOut').innerHTML = id ? `Valid video link (<span class="mono">${id}</span>). The app can't convert it. Check the video's description for a beat download, or use one of the options below. <a href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener">Open the video</a>` : 'That does not look like a YouTube video link.';
    };
    m.querySelectorAll('[data-use]').forEach(b => b.onclick = () => activate(S.refs.find(r => r.id === b.dataset.use)));
    m.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const r = S.refs.find(x => x.id === b.dataset.del); S.refs = S.refs.filter(x => x !== r); Work.drop(r.id); if (r === S.ref) { stop(); const n = S.refs.find(x => x.analysis); if (n) activate(n); else { S.ref = S.analysis = S.project = S.recon = null; } } refresh(); });
    const bp = $('#borrowGo'); if (bp) bp.onclick = () => {
      const src = S.refs.find(r => r.id === $('#borrowRef').value), part = $('#borrowPart').value; if (!src) return;
      commit(); const a = src.analysis, p = S.project;
      if (part === 'drums') for (const r of Engine.DRUMS) for (let b = 0; b < p.bars; b++) p.drums[r][b] = (a.drums[r][b % a.grid.bars] || new Array(16).fill(0)).slice();
      else { const src16 = part === 'chords' ? chordsToNotes(a.chords) : a[part]; const span = a.grid.bars * 16; p.notes[part] = []; for (let o = 0; o < p.bars * 16; o += span) src16.forEach(n => { if (n.s + o < p.bars * 16) p.notes[part].push({ s: n.s + o, len: n.len, p: n.p, v: n.v }); }); }
      afterChange(); toast(`Took ${part} from ${esc(src.name)}`, 3500, undo);
    };
  };
  function sharedPanel() {
    const done = S.refs.filter(r => r.analysis); if (done.length < 2 || !S.project) return '';
    const row = (label, f) => `<tr><td class="muted">${label}</td>${done.map(r => `<td class="mono">${f(r.analysis)}</td>`).join('')}</tr>`;
    const dens = (a, r) => (a.drums[r].flat().filter(Boolean).length / a.grid.bars).toFixed(1);
    const bpms = done.map(r => r.analysis.grid.bpm), keys = new Set(done.map(r => r.analysis.key.tonic + r.analysis.key.mode));
    return `<div class="card wide stack"><h3>Compare references</h3><div class="scrollx"><table><tr><th></th>${done.map(r => `<th>${esc(r.name)}</th>`).join('')}</tr>
      ${row('BPM', a => a.grid.bpm)}${row('Key', a => DSP.NOTE[a.key.tonic] + ' ' + a.key.mode)}${row('Swing', a => Math.round(a.swing * 100) + '%')}
      ${row('Kicks / bar', a => dens(a, 'kick'))}${row('Snares / bar', a => dens(a, 'snare'))}${row('Hats / bar', a => dens(a, 'hat'))}${row('Bass notes', a => a.bass.length)}${row('Reverb (est.)', a => Math.round(a.mix.reverb * 100) + '%')}${row('Stereo width', a => a.mix.width)}</table></div>
      <p class="small">Shared: ${Math.max(...bpms) - Math.min(...bpms) < 3 ? 'similar tempo' : 'different tempos'}; ${keys.size === 1 ? 'same key' : 'different keys'}.</p>
      <div class="row"><span>Take</span><select id="borrowPart"><option value="drums">drums</option><option value="bass">bassline</option><option value="lead">melody</option><option value="chords">chords</option></select><span>from</span>
      <select id="borrowRef">${done.filter(r => r !== S.ref).map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}</select><span>into the current rebuild</span><button id="borrowGo">Combine</button></div>
      <p class="small muted">Parts are copied on the 16th-note grid, so they follow the current project's tempo.</p></div>`;
  }

  // ---------- Analysis ----------
  P_['Analysis'] = m => {
    const a = S.analysis, r = S.ref, p = S.project, g = a.grid, mix = a.mix;
    const hits = k => a.drums[k].flat().filter(Boolean).length;
    const rng = ns => ns.length ? `${DSP.noteName(Math.min(...ns.map(n => n.p)))}–${DSP.noteName(Math.max(...ns.map(n => n.p)))}` : '—';
    const avg = ns => ns.length ? DSP.mean(ns.map(n => n.conf)) : 0;
    const prog = a.chords.slice(0, 8).map(c => c.name).join(' · ');
    const tim = a.timbre;
    const rows = [
      ['Tempo', `${g.bpm} BPM${a.tempo.snapped ? ` <span class="muted small">(raw ${a.tempo.raw.toFixed(2)})</span>` : ''}`, 'e', a.tempo.confidence],
      ['First downbeat', `${g.offset.toFixed(3)} s`, 'e', null], ['Time signature', '4/4', 'a', null],
      ['Key', `${DSP.NOTE[a.key.tonic]} ${a.key.mode} <span class="muted small">alt. ${DSP.NOTE[a.key.alt.tonic]} ${a.key.alt.mode}</span>`, 'e', a.key.confidence],
      ['Swing', `${Math.round(a.swing * 100)}% of a 16th`, 'e', null],
      ['Kick', `${hits('kick')} hits${tim.kick ? ` · ~${tim.kick.pitch} Hz · decay ${Math.round(tim.kick.decay * 1000)} ms` : ''}`, 'e', null],
      ['Snare / clap', `${hits('snare')} hits${tim.snare ? ` · centre ${DSP.fmtHz(tim.snare.centroid)}` : ''}`, 'e', null],
      ['Hi-hats', `${hits('hat')} hits${tim.hat ? ` · centre ${DSP.fmtHz(tim.hat.centroid)} · decay ${Math.round(tim.hat.decay * 1000)} ms` : ''}`, 'e', null],
      ['808 / bass', `${a.bass.length} notes · ${rng(a.bass)}`, 'e', avg(a.bass)],
      ['Lead / melody', `${a.lead.length} notes · ${rng(a.lead)}`, 'e', avg(a.lead)],
      ['Chords', esc(prog) + (a.chords.length > 8 ? ' …' : ''), 'e', DSP.mean(a.chords.map(c => c.conf))],
      ['Sections', a.sections.map(s => `${s.label} @${s.bar + 1}`).join(' · '), 'e', null],
      ['Reverb', `${Math.round(mix.reverb * 100)}% (tail ${mix.tailDb} dB after snares)`, 'e', null],
      ['Dynamics', `crest ${mix.crestDb} dB → ${mix.compression} compression`, 'e', null],
      ['Loudness', `${mix.rmsDb} dBFS RMS · peak ${mix.peakDb} dBFS`, 'm', null], ['Stereo width', `side/mid ${mix.width}`, 'm', null]
    ];
    m.innerHTML = `<div class="grid">
      <div class="card wide stack"><div class="row" style="justify-content:space-between"><h2>${esc(r.name)}</h2><div class="legend"><span style="--c:var(--ref)">waveform</span><span style="--c:var(--accent)">section start</span><span class="muted">click to jump</span></div></div>
        <canvas id="wave"></canvas><canvas id="specCv"></canvas></div>
      <div class="card"><h3>File</h3><dl class="kv">
        <dt>Duration</dt><dd>${fmtT(r.buffer.duration)}</dd><dt>Sample rate</dt><dd>${r.buffer.sampleRate} Hz</dd><dt>Channels</dt><dd>${r.buffer.numberOfChannels}</dd>
        <dt>Format</dt><dd>${esc(r.info.format)}</dd><dt>Bit depth</dt><dd>${esc(r.info.bitDepth)}</dd><dt>Bars</dt><dd>${g.bars}</dd><dt>Analysis time</dt><dd>${(r.analysisMs / 1000).toFixed(1)} s</dd></dl>
        <div class="note" style="margin-top:12px">Separation here is band-split (kick, snare, hat and bass frequency bands plus pitch tracking), not neural stem separation. A mixed stereo file doesn't contain the original MIDI, presets or plugin chains, so everything marked Estimated is a best guess you can edit.</div></div>
      <div class="card wide"><h3>What was found</h3><div class="scrollx"><table><tr><th>Element</th><th>Result</th><th>Basis</th><th>Confidence</th></tr>
        ${rows.map(([k, v, b, c]) => `<tr><td>${k}</td><td>${v}</td><td>${badge(b)}</td><td>${confBar(c)}</td></tr>`).join('')}</table></div></div>
    </div>`;
    drawWave($('#wave'), 110); drawSpec($('#specCv'), 140);
  };
  function drawWave(cv, h) {
    const host = hostFor(cv), { c, w } = canvas(cv, h), buf = S.ref.buffer, dur = buf.duration, mid = h / 2, pk = peaks(buf, w);
    c.fillStyle = css('--ref');
    for (let x = 0; x < w; x++) c.fillRect(x, mid - pk.mx[x] * mid * 0.95, 1, Math.max(1, (pk.mx[x] - pk.mn[x]) * mid * 0.95));
    const p = S.project; c.fillStyle = css('--line');
    for (let b = 0; b <= p.bars; b++) { const x = (p.offset + b * barDur()) / dur * w; c.fillRect(x, 0, 1, b % 4 ? 4 : 8); }
    c.fillStyle = css('--accent'); c.font = '600 11px ' + css('--f-ui');
    p.sections.forEach(s => { const x = (p.offset + s.bar * barDur()) / dur * w; c.fillRect(x, 0, 2, h); c.fillText(s.label, x + 5, h - 7); });
    cv.onclick = e => seek(e.offsetX / w * dur);
    onFrame(playhead(host, t => t / dur * w));
  }
  function drawSpec(cv, h) {
    const pr = S.analysis.prof, { c, w } = canvas(cv, h), rows = DSP.SPEC_ROWS;
    const off = document.createElement('canvas'); off.width = Math.min(pr.frames, 2400); off.height = rows;
    const oc = off.getContext('2d'), im = oc.createImageData(off.width, rows), step = pr.frames / off.width;
    for (let x = 0; x < off.width; x++) { const f = Math.floor(x * step); for (let r = 0; r < rows; r++) { const v = pr.spec[f * rows + r] / 255, i = ((rows - 1 - r) * off.width + x) * 4; im.data[i] = 30 + 220 * Math.pow(v, 1.6); im.data[i + 1] = 20 + 150 * Math.pow(v, 2.2); im.data[i + 2] = 40 + 90 * v; im.data[i + 3] = 255; } }
    oc.putImageData(im, 0, 0); c.imageSmoothingEnabled = true; c.drawImage(off, 0, 0, w, h);
    c.fillStyle = css('--muted'); c.font = '10px ' + css('--f-mono'); [100, 1000, 5000].forEach(f => { const y = h - Math.log(f / 40) / Math.log(11000 / 40) * h; c.fillText(DSP.fmtHz(f), 4, y); });
    cv.onclick = e => seek(e.offsetX / w * S.ref.buffer.duration);
  }

  // ---------- Arrange ----------
  const LANE = 34;
  P_['Arrange'] = m => {
    const p = S.project, lanes = ['ref', 'sections', ...Engine.ROLES];
    m.innerHTML = `<div class="stack">
      <div class="card stack"><div class="row between"><h2>Arrangement</h2>
        <div class="seg" role="group" aria-label="Tap action"><button id="modeSel" class="${S.arrLoopMode ? '' : 'on'}">Tap selects bar</button><button id="modeLoop" class="${S.arrLoopMode ? 'on' : ''}">Drag sets loop</button></div></div>
      <div class="arr">
        <div class="lanes">${lanes.map(l => `<div class="lane-h" style="height:${LANE}px">${l === 'ref' ? '<b style="color:var(--ref)">Reference</b>' : l === 'sections' ? '<span class="muted">Sections</span>' : `<b style="color:var(--${l})">${Engine.ROLE_LABEL[l]}</b><button class="ms ${p.channels[l].mute ? 'on' : ''}" data-mute="${l}" aria-label="Mute ${Engine.ROLE_LABEL[l]}">M</button><button class="ms ${p.channels[l].solo ? 'on' : ''}" data-solo="${l}" aria-label="Solo ${Engine.ROLE_LABEL[l]}">S</button>`}</div>`).join('')}</div>
        <div class="scrollx" id="arrWrap"><canvas id="arr"></canvas></div></div>
      <p class="small muted">${S.arrLoopMode ? 'Drag across bars to loop them.' : 'Tap a bar to select it and jump there.'} On a computer, Shift+drag also sets the loop.</p></div>
      <div class="grid">
        <div class="card stack"><h3>Section markers</h3>${p.sections.map((s, i) => `<div class="row"><span class="mono small" style="width:4.5em">bar ${s.bar + 1}</span><input type="text" value="${esc(s.label)}" data-sec="${i}" style="flex:1"><button data-secdel="${i}">Remove</button></div>`).join('')}
          <div class="row"><button id="secAdd">Add marker at selected bar (${S.selBar + 1})</button></div></div>
        <div class="card stack"><h3>Copy bars</h3><div class="row">Copy bars <input type="number" id="cpA" min="1" value="${S.loop.from + 1}"> to <input type="number" id="cpB" min="1" value="${S.loop.to}"> onto bar <input type="number" id="cpT" min="1" value="${Math.min(p.bars, S.loop.to + 1)}"></div>
          <div class="row"><label><input type="checkbox" id="cpDr" checked> drums</label><label><input type="checkbox" id="cpNo" checked> notes</label><button id="cpGo">Copy</button></div><p class="small muted">Overwrites the destination bars. Undo is available.</p></div>
      </div></div>`;
    const wrap = $('#arrWrap'), pxBar = Math.max(30, (wrap.clientWidth - 2) / p.bars), W = Math.ceil(pxBar * p.bars), H = LANE * lanes.length;
    const { c } = canvas($('#arr'), H, W), sd = stepDur(), dur = S.ref.buffer.duration;
    const xOfStep = s => s / 16 * pxBar, xOfT = t => (t - p.offset) / barDur() * pxBar;
    const draw = () => {
      c.clearRect(0, 0, W, H);
      c.fillStyle = css('--accent'); c.globalAlpha = S.loop.on ? 0.12 : 0.05; c.fillRect(S.loop.from * pxBar, 0, (S.loop.to - S.loop.from) * pxBar, H); c.globalAlpha = 1;
      c.fillStyle = css('--panel2'); c.fillRect(S.selBar * pxBar, 0, pxBar, H);
      for (let b = 0; b <= p.bars; b++) { c.fillStyle = css('--line'); c.fillRect(b * pxBar, 0, 1, H); if (b < p.bars) { c.fillStyle = css('--muted'); c.font = '10px ' + css('--f-mono'); c.fillText(b + 1, b * pxBar + 3, LANE + 11); } }
      lanes.forEach((_, i) => { c.fillStyle = css('--line'); c.fillRect(0, (i + 1) * LANE - 1, W, 1); });
      // reference waveform aligned to the bar grid
      // reference waveform: cached peaks at song resolution, mapped onto the bar grid
      const pw = Math.min(4000, Math.ceil(W * dur / (p.bars * barDur()))), pk = peaks(S.ref.buffer, pw); c.fillStyle = css('--ref');
      for (let x = 0; x < W; x += 1) { const i = Math.floor((p.offset + x / pxBar * barDur()) / dur * pw); if (i < 0 || i >= pw) continue; const mx = Math.max(pk.mx[i], -pk.mn[i]); c.fillRect(x, LANE / 2 - mx * LANE * 0.45, 1, Math.max(1, mx * LANE * 0.9)); }
      p.sections.forEach(s => { c.fillStyle = css('--accent'); c.fillRect(s.bar * pxBar, LANE, 2, LANE); c.font = '600 11px ' + css('--f-ui'); c.fillText(s.label, s.bar * pxBar + 5, LANE + 26); });
      Engine.ROLES.forEach((r, i) => {
        const y0 = (i + 2) * LANE; c.fillStyle = COLOR(r); c.globalAlpha = p.channels[r].mute ? 0.25 : 0.9;
        if (Engine.DRUMS.includes(r)) p.drums[r].forEach((bar, b) => bar.forEach((v, s) => { if (v) { const hh = (LANE - 8) * v; c.fillRect(xOfStep(b * 16 + s) + 1, y0 + LANE - 4 - hh, Math.max(2, pxBar / 16 - 1), hh); } }));
        else { const ns = p.notes[r]; if (ns.length) { const lo = Math.min(...ns.map(n => n.p)), hi = Math.max(...ns.map(n => n.p)), sp = Math.max(1, hi - lo); ns.forEach(n => c.fillRect(xOfStep(n.s), y0 + 4 + (1 - (n.p - lo) / sp) * (LANE - 12), Math.max(2, xOfStep(n.len) - 1), 4)); } }
        c.globalAlpha = 1;
      });
    };
    draw();
    const cv = $('#arr'), ph = playhead(hostFor(cv), xOfT, W);
    // follow the playhead while playing; scrolling is cheap, the canvas is never repainted
    onFrame(t => { ph(t); if (P.playing) { const x = xOfT(t); if (x > wrap.scrollLeft + wrap.clientWidth - 24 || x < wrap.scrollLeft) wrap.scrollLeft = Math.max(0, x - 24); } });
    cv.style.touchAction = S.arrLoopMode ? 'none' : 'pan-x pan-y';
    let dragA = null; const barAt = e => DSP.clamp(Math.floor(e.offsetX / pxBar), 0, p.bars - 1);
    cv.onpointerdown = e => { if (e.shiftKey || S.arrLoopMode) { dragA = barAt(e); S.loop.from = dragA; S.loop.to = dragA + 1; cv.setPointerCapture(e.pointerId); draw(); } };
    cv.onpointermove = e => { if (dragA != null) { const b = barAt(e); S.loop.from = Math.min(dragA, b); S.loop.to = Math.max(dragA, b) + 1; S.loop.on = true; syncHeader(); draw(); } };
    cv.onpointerup = e => { if (dragA != null) { dragA = null; S.loop.on = true; syncHeader(); refresh(); return; } S.selBar = barAt(e); seek(p.offset + (e.offsetX / pxBar) * barDur()); refresh(); };
    $('#modeSel').onclick = () => { S.arrLoopMode = false; refresh(); }; $('#modeLoop').onclick = () => { S.arrLoopMode = true; refresh(); };
    m.querySelectorAll('[data-mute]').forEach(b => b.onclick = () => { commit(); const ch = p.channels[b.dataset.mute]; ch.mute = !ch.mute; afterChange(); });
    m.querySelectorAll('[data-solo]').forEach(b => b.onclick = () => { commit(); const ch = p.channels[b.dataset.solo]; ch.solo = !ch.solo; afterChange(); });
    m.querySelectorAll('[data-sec]').forEach(i => i.onchange = () => { commit(); p.sections[+i.dataset.sec].label = i.value || 'Section'; afterChange(); });
    m.querySelectorAll('[data-secdel]').forEach(b => b.onclick = () => { commit(); p.sections.splice(+b.dataset.secdel, 1); afterChange(); });
    $('#secAdd').onclick = () => { commit(); p.sections = p.sections.filter(s => s.bar !== S.selBar); p.sections.push({ bar: S.selBar, label: 'Section' }); p.sections.sort((a, b) => a.bar - b.bar); afterChange(); };
    $('#cpGo').onclick = () => {
      const a = +$('#cpA').value - 1, b = +$('#cpB').value, t = +$('#cpT').value - 1, n = b - a;
      if (!(n > 0 && a >= 0 && t >= 0 && b <= p.bars)) return toast('Check the bar numbers: the source range must be inside the song.');
      commit();
      for (let i = 0; i < n && t + i < p.bars; i++) {
        if ($('#cpDr').checked) Engine.DRUMS.forEach(r => p.drums[r][t + i] = p.drums[r][a + i].slice());
        if ($('#cpNo').checked) ['bass', 'lead', 'chords'].forEach(r => { const ns = p.notes[r]; p.notes[r] = ns.filter(x => Math.floor(x.s / 16) !== t + i).concat(ns.filter(x => Math.floor(x.s / 16) === a + i).map(x => ({ ...x, s: x.s + (t - a) * 16 }))); });
      }
      afterChange(); toast(`Copied ${n} bar${n > 1 ? 's' : ''}`, 3500, undo);
    };
  };

  // ---------- Sequencer ----------
  P_['Sequencer'] = m => {
    const p = S.project, b = S.selBar, a = S.analysis, sd = 60 / a.grid.bpm / 4;
    const strength = r => { const e = a.prof.flux[r], vals = []; for (let s = 0; s < 16; s++) { const t = a.grid.offset + (b * 16 + s) * sd + (s % 2 ? a.swing * sd : 0); let mx = 0; for (let f = Math.floor((t - sd * 0.25) * a.prof.fr); f <= Math.ceil((t + sd * 0.4) * a.prof.fr); f++) mx = Math.max(mx, e[f] || 0); vals.push(mx); } const top = DSP.pct(e, 0.995) || 1; return vals.map(v => DSP.clamp(v / top, 0, 1)); };
    const secOf = bar => { let s = p.sections[0]; p.sections.forEach(x => { if (x.bar <= bar) s = x; }); return s; };
    const sec = secOf(b), secEnd = (p.sections.find(x => x.bar > sec.bar) || { bar: p.bars }).bar;
    m.innerHTML = `<div class="card stack">
      <div class="row" style="justify-content:space-between"><div class="row"><button id="prevBar">◀</button><h2>Bar ${b + 1} <span class="muted small">of ${p.bars} · ${esc(sec.label)}</span></h2><button id="nextBar">▶</button></div>
        <div class="row"><button id="playBar">Loop this bar</button><button id="toSec">Copy to rest of ${esc(sec.label)} (bars ${sec.bar + 1}–${secEnd})</button></div></div>
      <p class="small muted phone-only">Swipe the grid sideways for steps 9–16.</p>
      <div class="scrollx"><div class="seq">${Engine.DRUMS.map(r => { const st = strength(r); return `<div class="lbl" style="--c:var(--${r})">${Engine.ROLE_LABEL[r].split(' ')[0]}</div>` + p.drums[r][b].map((v, s) => `<button class="step ${v ? 'hit' : ''} ${s % 4 === 0 ? 'beat' : ''}" style="--c:var(--${r})" data-r="${r}" data-s="${s}" aria-label="${r} step ${s + 1}" title="Reference onset strength ${Math.round(st[s] * 100)}%">${v ? `<span class="vel" style="height:${Math.round((1 - v) * 100)}%"></span>` : ''}</button>`).join('') +
        `<div class="lbl muted small" style="--c:transparent">ref</div>` + st.map(v => `<div style="height:14px;display:flex;align-items:flex-end"><i style="display:block;width:100%;height:${Math.round(v * 100)}%;background:var(--${r});opacity:.45;border-radius:1px"></i></div>`).join(''); }).join('')}</div></div>
      <p class="small muted">Tap a step to toggle it; Alt+click cycles its velocity on a computer. The thin bars under each row show how strongly the reference has an onset in that band at each step (the detector's evidence).</p>
      <div class="row"><button id="clrBar">Clear bar</button><button id="humanize">Humanize velocities</button><span class="muted small">Swing ${Math.round(p.swing * 100)}% (header slider)</span></div></div>`;
    m.querySelectorAll('.step').forEach(el => el.onclick = e => {
      commit(); const row = p.drums[el.dataset.r][b], s = +el.dataset.s;
      row[s] = e.altKey ? (row[s] ? (row[s] > 0.8 ? 0.5 : row[s] > 0.45 ? 0.3 : 1) : 0.85) : (row[s] ? 0 : 0.85); afterChange();
    });
    $('#prevBar').onclick = () => { S.selBar = Math.max(0, b - 1); refresh(); }; $('#nextBar').onclick = () => { S.selBar = Math.min(p.bars - 1, b + 1); refresh(); };
    $('#playBar').onclick = () => { S.loop = { on: true, from: b, to: b + 1 }; syncHeader(); start(p.offset + b * barDur()); };
    $('#toSec').onclick = () => { commit(); for (let x = sec.bar; x < secEnd; x++) if (x !== b) Engine.DRUMS.forEach(r => p.drums[r][x] = p.drums[r][b].slice()); afterChange(); toast(`Pattern copied to bars ${sec.bar + 1}–${secEnd}`, 3500, undo); };
    $('#clrBar').onclick = () => { commit(); Engine.DRUMS.forEach(r => p.drums[r][b].fill(0)); afterChange(); };
    $('#humanize').onclick = () => { commit(); Engine.DRUMS.forEach(r => p.drums[r][b] = p.drums[r][b].map(v => v ? DSP.clamp(v + (Math.random() - 0.5) * 0.2, 0.3, 1) : 0)); afterChange(); };
  };

  // ---------- Piano roll ----------
  const PR_RANGE = { bass: [24, 60], lead: [52, 92], chords: [45, 82] };
  P_['Piano roll'] = m => {
    const p = S.project, role = S.prRole, [lo, hi] = PR_RANGE[role], b0 = Math.min(S.selBar, Math.max(0, p.bars - 4)), nb = Math.min(4, p.bars - b0);
    S.prLen = S.prLen || 2;
    m.innerHTML = `<div class="card stack">
      <div class="row" style="justify-content:space-between"><div class="row">${['bass', 'lead', 'chords'].map(r => `<button data-role="${r}" class="${r === role ? 'on' : ''}">${Engine.ROLE_LABEL[r]}</button>`).join('')}</div>
        <div class="row"><button id="prPrev">◀</button><span class="mono">bars ${b0 + 1}–${b0 + nb}</span><button id="prNext">▶</button></div></div>
      <div class="scrollx"><canvas id="pr"></canvas></div>
      <div class="row"><label class="small muted" for="prLen">New note length</label><select id="prLen">${[1, 2, 4, 8, 16].map(l => `<option value="${l}" ${l === S.prLen ? 'selected' : ''}>${l}/16</option>`).join('')}</select>
        <button id="prPlay">Loop these bars (solo)</button><button id="prSnap">Snap to ${DSP.NOTE[p.key.tonic]} ${p.key.mode}</button><button id="prUp">+1 semitone</button><button id="prDn">−1 semitone</button><button id="prOct">Octave down</button><button id="prOctUp">Octave up</button><button id="prClr">Clear these bars</button></div>
      <p class="small muted">Click an empty cell to add a note, click a note to delete it. Shaded rows are in the project key. Edits apply to the bars shown.</p></div>`;
    const wrap = m.querySelector('.scrollx'), keyW = 34, rowH = role === 'bass' ? 11 : 9, rows = hi - lo + 1, cols = nb * 16;
    const colW = Math.max(14, (wrap.clientWidth - keyW - 2) / cols), W = Math.ceil(keyW + colW * cols), H = rows * rowH;
    const { c } = canvas($('#pr'), H, W);
    const inWin = n => n.s >= b0 * 16 && n.s < (b0 + nb) * 16;
    const draw = () => {
      c.clearRect(0, 0, W, H);
      for (let r = 0; r < rows; r++) { const midi = hi - r, y = r * rowH, black = [1, 3, 6, 8, 10].includes(midi % 12); c.fillStyle = DSP.inKey(midi, p.key) ? css('--panel2') : css('--bg'); c.fillRect(keyW, y, W, rowH); c.fillStyle = black ? '#2a2f35' : '#c9d0d4'; c.fillRect(0, y, keyW - 2, rowH - 1); if (midi % 12 === 0) { c.fillStyle = '#1a1e22'; c.font = '9px ' + css('--f-mono'); c.fillText(DSP.noteName(midi), 2, y + rowH - 2); } }
      for (let s = 0; s <= cols; s++) { c.fillStyle = s % 16 === 0 ? css('--muted') : s % 4 === 0 ? css('--line') : 'rgba(255,255,255,.03)'; c.fillRect(keyW + s * colW, 0, 1, H); }
      p.notes[role].filter(inWin).forEach(n => { if (n.p < lo || n.p > hi) return; c.fillStyle = COLOR(role); c.globalAlpha = 0.4 + 0.6 * n.v; c.fillRect(keyW + (n.s - b0 * 16) * colW + 1, (hi - n.p) * rowH + 1, n.len * colW - 2, rowH - 2); c.globalAlpha = 1; });
    };
    draw();
    onFrame(playhead(hostFor($('#pr')), t => { const x = keyW + ((t - p.offset) / stepDur() - b0 * 16) * colW; return x > keyW ? x : null; }, W));
    $('#pr').onclick = e => {
      const x = e.offsetX - keyW; if (x < 0) return; const step = b0 * 16 + Math.floor(x / colW), midi = hi - Math.floor(e.offsetY / rowH);
      commit(); const ns = p.notes[role], hit = ns.findIndex(n => n.p === midi && step >= n.s && step < n.s + n.len);
      if (hit >= 0) ns.splice(hit, 1); else { ns.push({ s: step, len: S.prLen, p: midi, v: 0.8 }); ns.sort((a, b) => a.s - b.s); const tc = AC(); const o = tc.createOscillator(), g = tc.createGain(); o.frequency.value = DSP.midiHz(midi); g.gain.setValueAtTime(0.15, tc.currentTime); g.gain.exponentialRampToValueAtTime(0.001, tc.currentTime + 0.25); o.connect(g).connect(tc.destination); o.start(); o.stop(tc.currentTime + 0.3); }
      afterChange(true); draw();
    };
    m.querySelectorAll('[data-role]').forEach(b => b.onclick = () => { S.prRole = b.dataset.role; refresh(); });
    $('#prPrev').onclick = () => { S.selBar = Math.max(0, b0 - 4); refresh(); }; $('#prNext').onclick = () => { S.selBar = Math.min(Math.max(0, p.bars - 4), b0 + 4); refresh(); };
    $('#prLen').onchange = e => S.prLen = +e.target.value;
    const edit = f => { commit(); p.notes[role].filter(inWin).forEach(f); afterChange(); };
    $('#prSnap').onclick = () => edit(n => { for (const d of [0, -1, 1]) if (DSP.inKey(n.p + d, p.key)) { n.p += d; break; } });
    $('#prUp').onclick = () => edit(n => n.p++); $('#prDn').onclick = () => edit(n => n.p--); $('#prOct').onclick = () => edit(n => n.p -= 12); $('#prOctUp').onclick = () => edit(n => n.p += 12);
    $('#prClr').onclick = () => { commit(); p.notes[role] = p.notes[role].filter(n => !inWin(n)); afterChange(); };
    $('#prPlay').onclick = () => { commit(); Engine.ROLES.forEach(r => p.channels[r].solo = r === role); S.loop = { on: true, from: b0, to: b0 + nb }; afterChange(); setAB('rec'); start(p.offset + b0 * barDur()); toast(`${Engine.ROLE_LABEL[role]} soloed. Undo removes the solo.`, 3500, undo); };
  };

  return { init, refresh, onRecon, P_, canvas, css, COLOR, confBar, badge, fmtT, onFrame, playhead, hostFor, peaks };
})();
