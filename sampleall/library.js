// library.js - My Library: songs, samples, remixes, lessons and practice progress kept on this device (and remixes,
// lessons and progress in your account when signed in), plus autosave with version recovery, backup and import.
'use strict';
const Library = (() => {
  const st = () => S.lib || (S.lib = { tab: 'all', items: [], loaded: false, est: null, cloud: null });
  const TYPES = { song: 'Songs', clip: 'Clips', build: 'Built songs', sample: 'Samples', remix: 'Remixes', lesson: 'Lessons', autosave: 'Recovery' };
  async function init() {
    await Store.open();
    Store.cloud.ready.then(async ok => { st().cloud = ok; if (ok) { const n = await Store.pullCloud(); if (n && S.section === 'library') refresh(); } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
  }
  async function refresh() { const s = st(); s.items = await Store.listItems(); s.est = await Store.estimate(); s.loaded = true; if (S.section === 'library') UI.refresh(); }
  async function storeSong({ hash, name, type, size, bytes, duration }) {
    if (!hash || !(await Store.available())) return;
    const id = 'song:' + hash; if (await Store.getItem(id)) { Store.putItem({ ...(await Store.getItem(id)), opened: Date.now() }); return; }
    await Store.putBlob(id, new Blob([bytes], { type: type || 'audio/mpeg' }));
    await Store.putItem({ id, type: 'song', name, size, duration, hash, mime: type, created: Date.now() });
  }
  // ---------- autosave and versions ----------
  let autoT = 0;
  function autosaveSoon() { clearTimeout(autoT); autoT = setTimeout(autosave, 4000); }
  async function autosave() {
    if (!(await Store.available())) return;
    const r = curSong(); const snap = { at: Date.now(), song: r ? { name: r.name, hash: r.hash || null } : null, sections: {} };
    ['sampler', 'remix', 'teacher'].forEach(k => { try { if (Sections[k] && Sections[k].state) snap.sections[k] = Sections[k].state(); } catch (e) { } });
    if (S.project) snap.rebuild = S.project;
    const body = JSON.stringify(snap); if (body === autosave.last) return; autosave.last = body;
    await Store.putItem({ id: 'auto:' + snap.at, type: 'autosave', name: `${r ? r.name.replace(/\.[^.]+$/, '') : 'Session'} · ${new Date(snap.at).toLocaleString()}`, snap });
    const autos = (await Store.listItems('autosave')).slice(10); for (const a of autos) Store.delItem(a.id);
  }
  setInterval(() => { if (!document.hidden) autosave(); }, 90000);
  async function restore(item) {
    const snap = item.snap; if (!snap) return;
    if (snap.song && snap.song.hash && (!curSong() || curSong().hash !== snap.song.hash)) { const ok = await openSong('song:' + snap.song.hash, true); if (!ok) toast('The song for this version is not on this device; restoring settings only.', 6000); }
    Object.entries(snap.sections || {}).forEach(([k, v]) => { try { Sections[k] && Sections[k].restore && Sections[k].restore(v); } catch (e) { console.error(e); } });
    if (snap.rebuild && S.project) { commit(); Object.assign(S.project, snap.rebuild); afterChange(); }
    toast('Version restored. Undo history starts fresh from here.'); go(Object.keys(snap.sections || {})[0] || 'studio');
  }
  async function openSong(id, quiet) {
    const blob = await Store.getBlob(id), it = await Store.getItem(id); if (!blob || !it) { if (!quiet) toast('That song is no longer stored on this device.'); return false; }
    const existing = S.refs.find(r => r.hash === it.hash); if (existing && existing.analysis) { activate(existing); if (!quiet) go('studio'); return true; }
    const f = new File([blob], it.name, { type: it.mime || blob.type }); if (!quiet) go('studio'); await importFiles([f]); return true;
  }
  // a song's quick actions straight from the library: opens the song (analysing it if needed), then does the job
  function quickMenu(it) {
    const L = [['inst', 'Make instrumental'], ['vocals', 'Vocals only'], ['stems', 'Split instruments'], ['lyrics', 'Find lyrics'], ['teacher', 'Learn on piano'], ['sampler', 'Cut a sample'], ['remix', 'Remix the style']];
    Dialog.open(`<h2>${esc(it.name.replace(/\.[a-z0-9]{2,4}$/i, ''))}</h2><div class="qmenu">${L.map(([k, l]) => `<button data-qm="${k}">${l}</button>`).join('')}</div><div class="row" style="justify-content:flex-end"><button class="ghost" id="qmClose">Cancel</button></div>`, sh => {
      sh.querySelector('#qmClose').onclick = () => Dialog.close();
      sh.querySelectorAll('[data-qm]').forEach(b => b.onclick = async () => {
        const k = b.dataset.qm; Dialog.close();
        let r = S.refs.find(x => x.hash === it.hash && x.analysis);
        if (!r) { toast('Opening the song first…', 3000); await openSong(it.id, true); for (let i = 0; i < 600 && !(r = S.refs.find(x => x.hash === it.hash && x.analysis)); i++) await new Promise(z => setTimeout(z, 200)); }
        if (!r) { toast('That song could not be opened.'); return; }
        if (S.song !== r) activate(r);
        if (k === 'inst' || k === 'vocals') Sections.studio.quick(r, k); else go(k);
      });
    });
  }
  async function sampleBuffer(id) { S.libBufs = S.libBufs || {}; S.libNames = S.libNames || {}; if (S.libBufs[id]) return S.libBufs[id]; const blob = await Store.getBlob(id); if (!blob) return null; const b = await AC().decodeAudioData(await blob.arrayBuffer()); S.libBufs[id] = b; const it = await Store.getItem(id); S.libNames[id] = it ? it.name : id; return b; }
  async function importProject(file) {
    const j = JSON.parse(await file.text());
    if (j.app !== 'SampleAll') throw new Error('This is not a SampleAll project file');
    if (j.kind === 'backup') { let n = 0; for (const it of j.items || []) { if (it && it.id && it.type !== 'song' && it.type !== 'sample') { await Store.putItem(it); n++; } } toast(`Restored ${n} items from the backup`); go('library'); refresh(); return; }
    if (j.kind === 'lesson') { go('teacher', { lessonFrom: { ...j.data, _ready: true } }); return; }
    const v = j.data; v.id = uid('arr'); Sections.remix.restore({});
    S.rmx.vars.unshift(v); S.rmx.cur = v.id; go('remix'); toast(`Opened ${esc(v.name)}`);
  }
  // ---------- page ----------
  function render(m) {
    const s = st(); if (!s.loaded) { m.innerHTML = '<div class="card"><h2>Opening your library…</h2></div>'; refresh(); return; }
    // anything saved elsewhere since (clips, built songs, samples) shows up: reload the list once per visit
    if (s.seenAt !== S.navAt || s.chg !== S.clipsChanged) { s.seenAt = S.navAt; s.chg = S.clipsChanged; refresh(); }
    const items = s.items.filter(i => i.type !== 'progress' && (s.tab === 'all' ? (TYPES[i.type] && i.type !== 'autosave') : i.type === s.tab));
    const count = t => s.items.filter(i => i.type === t).length, prog = s.items.find(i => i.id === 'progress');
    const est = s.est && s.est.usage != null ? `${(s.est.usage / 1048576).toFixed(1)} MB used${s.est.quota ? ` of about ${(s.est.quota / 1073741824).toFixed(1)} GB available` : ''}` : '';
    m.innerHTML = `<div class="stack">
      <div class="card stack"><div class="row between"><h2>My Library</h2><div class="row"><input type="file" id="libImp" class="vh" accept=".json,.mid,.midi,audio/*"><label class="btn" for="libImp">Import project, MIDI or audio</label><button id="libBackup">Back up library</button></div></div>
        <p class="small muted">Everything is saved in this browser on this device${s.cloud ? '; remixes, lessons and practice progress also sync to your account' : ''}. ${est}. ${IN_CLAUDE ? '' : 'Clearing site data removes it, so back up anything important.'}</p>
        <div class="row small libprep"><span data-prep-status class="muted">…</span><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="libPrep" ${Prep.on() ? 'checked' : ''}> Prepare songs while the PC is idle</label><button id="libCheck" class="ghost">Check everything</button><button id="libDJ" class="ghost">Auto DJ mix</button><button id="libBatch" class="ghost">Batch jobs</button><button id="libBk" class="ghost">Backups</button></div>
        <div class="seg">${[['all', 'All'], ...Object.entries(TYPES)].map(([k, l]) => `<button data-tab="${k}" class="${s.tab === k ? 'on' : ''}">${l}${k !== 'all' ? ` <span class="muted">${count(k)}</span>` : ''}</button>`).join('')}</div>
      </div>
      ${prog && s.tab === 'all' ? progressHtml(prog.data) : ''}
      ${items.length ? `<div class="libgrid">${items.map(itemHtml).join('')}</div>` : `<div class="empty">${s.tab === 'autosave' ? 'No saved versions yet. SampleAll saves your work every few minutes and when you leave the page.' : 'Nothing here yet. Songs you import, samples you save, remixes and lessons appear here.'}</div>`}
    </div>`;
    wire(m);
  }
  function progressHtml(d) {
    if (!d) return ''; const lessons = Object.values(d.lessons || {});
    return `<div class="card stack"><div class="row between"><h2>Practice</h2><button data-go="teacher">Open Piano Teacher</button></div><div class="statrow"><div class="stat"><b class="mono">${Math.round(d.minutes || 0)}</b><span>minutes practised</span></div><div class="stat"><b class="mono">${(d.sessions || []).length}</b><span>sessions</span></div><div class="stat"><b class="mono">${lessons.filter(x => x.completed).length}</b><span>lessons completed</span></div><div class="stat"><b class="mono">${lessons.filter(x => x.mastered).length}</b><span>songs mastered</span></div></div>
      ${lessons.length ? `<div class="scrollx"><table><tr><th>Lesson</th><th>Level</th><th>Best accuracy</th><th>Attempts</th><th>Status</th></tr>${lessons.slice(0, 20).map(l => `<tr><td>${esc(l.name)}</td><td>${esc(l.level || '')}</td><td class="mono">${l.best}%</td><td class="mono">${l.attempts}</td><td>${l.mastered ? '<span class="badge b-det">Mastered</span>' : l.completed ? '<span class="badge b-est">Completed</span>' : '<span class="badge b-na">In progress</span>'}</td></tr>`).join('')}</table></div>` : ''}</div>`;
  }
  function itemHtml(it) {
    const when = new Date(it.updated || it.created || Date.now()).toLocaleDateString();
    const meta = it.type === 'clip' ? `${fmtSec(it.duration)} · ${it.bpm} BPM · ${it.key ? Theory.keyName(it.key) : ''} · ${it.label || ''}${it.lyrics ? ` · “${esc(it.lyrics.length > 60 ? it.lyrics.slice(0, 60) + '…' : it.lyrics)}”` : ''}` : it.type === 'build' ? `${Math.ceil((it.beats || 0) / 4)} bars · ${it.bpm || ''} BPM` : it.type === 'song' ? `${fmtSec(it.duration)} · ${(it.size / 1048576).toFixed(1)} MB` : it.type === 'sample' ? `${fmtSec(it.duration)}${it.bpm ? ` · ${it.bpm} BPM` : ''}${it.instruments && it.instruments.length ? ' · ' + it.instruments.slice(0, 3).join(', ') : ''}` : it.type === 'remix' ? `${(it.instruments || []).join(', ')}` : it.type === 'lesson' ? `${it.level || ''} · ${it.lesson ? Theory.keyName(it.lesson.key) : ''}` : it.type === 'autosave' ? 'Saved automatically' : '';
    const acts = { song: [['open', 'Open'], ['quick', 'Quick actions'], ['del', 'Delete']], clip: [['play', 'Play'], ['tobuild', 'Add to Song Builder'], ['wav', 'Download WAV'], ['mp3', 'MP3'], ['ren', 'Rename'], ['del', 'Delete']], build: [['openb', 'Open'], ['ren', 'Rename'], ['del', 'Delete']], sample: [['play', 'Play'], ['sampler', 'Edit in Sampler'], ['wav', 'Download WAV'], ['mp3', 'MP3'], ['ren', 'Rename'], ['del', 'Delete']], remix: [['remix', 'Open'], ['play', 'Play'], ['xall', 'Export'], ['ren', 'Rename'], ['del', 'Delete']], lesson: [['learn', 'Practise'], ['pdf', 'PDF'], ['ren', 'Rename'], ['del', 'Delete']], autosave: [['restore', 'Restore'], ['del', 'Delete']] }[it.type] || [['del', 'Delete']];
    return `<div class="libitem"><div class="row between"><span class="pill">${esc((TYPES[it.type] || it.type).replace(/s$/, ''))}</span><span class="tiny muted">${when}</span></div><div class="nm">${esc(it.name)}</div><div class="small muted">${esc(meta)}</div><div class="row">${acts.concat(/^(build|remix|clip|sample)$/.test(it.type) ? [['hist', 'History']] : []).map(([k, l]) => `<button data-act="${k}" data-id="${esc(it.id)}" ${k === 'del' ? 'class="ghost"' : ''}>${l}</button>`).join('')}</div></div>`;
  }
  function wire(m) {
    const s = st();
    m.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { s.tab = b.dataset.tab; UI.refresh(); });
    m.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
    { const ps = m.querySelector('[data-prep-status]'); if (ps) Prep.paint(ps); m.querySelector('#libPrep').onchange = e => Prep.setOn(e.target.checked); m.querySelector('#libCheck').onclick = () => SelfTest.open(); m.querySelector('#libDJ').onclick = () => DJ.open(); m.querySelector('#libBatch').onclick = () => Batch.open(); m.querySelector('#libBk').onclick = () => Backup.open(); }
    m.querySelector('#libImp').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importFiles(fs); };
    m.querySelector('#libBackup').onclick = async () => { const items = (await Store.listItems()).filter(i => i.type !== 'song' && i.type !== 'sample' && i.type !== 'autosave'); const files = [{ name: 'SampleAll_backup/library.json', data: JSON.stringify({ app: 'SampleAll', kind: 'backup', version: 2, at: Date.now(), items }, null, 1) }]; for (const it of (await Store.listItems('sample'))) { const b = await Store.getBlob(it.id); if (b) files.push({ name: `SampleAll_backup/samples/${IO.safeName(it.name)}_${it.id.slice(-5)}.wav`, data: new Uint8Array(await b.arrayBuffer()) }); } IO.save(`SampleAll_backup_${new Date().toISOString().slice(0, 10)}.zip`, Engine.zip(files)); };
    m.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
      const it = s.items.find(i => i.id === b.dataset.id); if (!it) return; const a = b.dataset.act;
      if (a === 'del') { if (!(await Dialog.confirm(`Delete "${it.name}"?`, 'This removes it from this device' + (Store.cloud.db ? ' and your account' : '') + '. It cannot be undone.', 'Delete', true))) return; await Store.delItem(it.id); await Store.delBlob(it.id); toast('Deleted'); return refresh(); }
      if (a === 'hist') return Backup.history(it.id, it.name);
      if (a === 'ren') { const n = await Dialog.prompt('Rename', it.name); if (!n) return; it.name = n; await Store.putItem(it); return refresh(); }
      if (a === 'open') return openSong(it.id);
      if (a === 'quick') return quickMenu(it);
      if (a === 'restore') return restore(it);
      if (a === 'play' && it.type === 'clip') { const blob = await Store.getBlob(it.id); if (blob) Player.play([{ buf: await AC().decodeAudioData(await blob.arrayBuffer()) }], { from: 0 }); return; }
      if (a === 'tobuild') { S.bld && (S.bld.clips = null); go('builder'); setTimeout(() => { const c = (S.bld && S.bld.clips || []).find(x => x.id === it.id) || it; Sections.builder._add(c); }, 300); return; }
      if (a === 'openb') { go('builder'); S.bld.proj = JSON.parse(JSON.stringify(it.proj)); S.bld.sel = null; S.bld.mix = null; UI.refresh(); return; }
      if (a === 'play' && it.type === 'sample') { const buf = await sampleBuffer(it.id); if (buf) Player.play([{ buf }], { from: 0 }); return; }
      if (a === 'sampler') { const buf = await sampleBuffer(it.id); if (buf) go('sampler', { samplerSource: 'lib:' + it.id }); return; }
      if (a === 'wav' || a === 'mp3') { const blob = await Store.getBlob(it.id); if (!blob) { toast('The audio of this item is missing on this computer, so it cannot be saved.', 6000); return; }
        if (a === 'wav') { IO.save(IO.safeName(it.name) + '.wav', blob); return; }
        const buf = await AC().decodeAudioData(await blob.arrayBuffer()); b.disabled = true; const was = b.innerHTML;
        try { IO.save(IO.safeName(it.name) + '.mp3', await IO.mp3(buf, 256, q => { b.textContent = `Encoding ${Math.round(q * 100)}%`; })); } catch (er) { toast('MP3 could not be made here (' + esc(er.message || er) + '). WAV works everywhere.', 7000); } finally { b.disabled = false; b.innerHTML = was; }
        return; }
      if (a === 'remix' || (a === 'play' && it.type === 'remix') || a === 'xall') {
        const v = JSON.parse(JSON.stringify(it.arrangement)); v.libId = it.id; v.saved = true;
        if (a === 'xall') return Exporter.arrangement(v, 'all');
        if (a === 'play') { setStatus('Rendering', 0.2); const buf = await Inst.render(v, { tail: 2 }); setStatus('Ready', 1); Player.play([{ buf }], { from: 0 }); return; }
        if (!S.rmx) Sections.remix.restore({}); S.rmx.vars = [v].concat(S.rmx.vars.filter(x => x.libId !== it.id)); S.rmx.cur = v.id; return go('remix');
      }
      if (a === 'learn') return go('teacher', { lessonFrom: { ...it.lesson, _ready: true, name: it.name } });
      if (a === 'pdf') return Exporter.arrangement({ ...it.lesson, name: it.name }, 'pdf');
    });
  }
  Sections.library = { render, history: () => ({ undo: false, redo: false }), save: () => refresh() };
  return { init, storeSong, importProject, autosaveSoon, autosave, refresh, openSong, sampleBuffer };
})();
