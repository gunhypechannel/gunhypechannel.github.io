// game.js - the reward layer: XP and levels, a daily streak, star ratings per lesson, achievements, a daily
// challenge, and a full-screen visualizer that moves with the music. Saved on this device (localStorage, mirrored
// to the library database so a backup carries it).
'use strict';
const Game = (() => {
  const KEY = 'game';
  const fresh = () => ({ v: 1, xp: 0, streak: 0, bestStreak: 0, lastDay: null, dayXP: 0, best: {}, daily: null, dailyDone: 0, ach: {}, n: { notes: 0, lessons: 0, clips: 0, builds: 0, songs: 0, stars3: 0, maxCombo: 0, viz: 0 } });
  let d = Object.assign(fresh(), lsGet(KEY, null) || {}); d.n = Object.assign(fresh().n, d.n || {});
  // the database copy wins when this browser's storage was cleared
  if (typeof Store !== 'undefined') setTimeout(async () => { try { const it = await Store.getItem('game'); if (it && it.data && (it.data.xp || 0) > (d.xp || 0)) { d = Object.assign(fresh(), it.data); d.n = Object.assign(fresh().n, d.n || {}); lsSet(KEY, d); hud(); } } catch (e) { } }, 1500);
  let dbT = 0;
  function save() { lsSet(KEY, d); clearTimeout(dbT); dbT = setTimeout(() => { try { Store.putItem({ id: 'game', type: 'progress', name: 'XP, streak and achievements', data: d }); } catch (e) { } }, 1200); hud(); }
  const dayOf = (t = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const today = () => dayOf();
  const yesterday = () => { const t = new Date(); t.setDate(t.getDate() - 1); return dayOf(t); };
  // levels: each one needs a little more XP than the last
  const need = l => 120 + 80 * (l - 1);
  function levelOf(xp) { let l = 1, left = xp; while (left >= need(l)) { left -= need(l); l++; } return { level: l, into: left, need: need(l) }; }
  const TITLES = ['Stargazer', 'Comet', 'Pulsar', 'Nebula', 'Quasar', 'Supernova', 'Galaxy', 'Cosmic'];
  const titleOf = l => TITLES[Math.min(TITLES.length - 1, Math.floor((l - 1) / 3))];
  const DAILY_GOAL = 60;

  // ---------- streak ----------
  function touchDay() {
    const t = today(); if (d.lastDay === t) return;
    d.streak = d.lastDay === yesterday() ? d.streak + 1 : 1; d.lastDay = t; d.dayXP = 0; d.bestStreak = Math.max(d.bestStreak, d.streak);
    if (d.streak > 1) setTimeout(() => toast(`${glyph('flame')} Day ${d.streak} in a row. Keep the streak going.`, 4500), 400);
    check();
  }
  // a streak is still alive today if you practised yesterday; it shows 0 once a day is missed
  const liveStreak = () => d.lastDay === today() || d.lastDay === yesterday() ? d.streak : 0;

  // ---------- XP ----------
  function addXP(n, why) {
    n = Math.round(n); if (!(n > 0)) return; touchDay();
    const before = levelOf(d.xp).level, goalBefore = d.dayXP >= DAILY_GOAL; d.xp += n; d.dayXP += n; save(); floatXP(n, why);
    const after = levelOf(d.xp).level; if (after > before) levelUp(after);
    if (!goalBefore && d.dayXP >= DAILY_GOAL) setTimeout(() => toast(`${glyph('target')} Daily goal reached: ${DAILY_GOAL} XP today.`, 4000), 900);
    check();
  }
  // ---------- stars ----------
  const starsFor = acc => acc >= 95 ? 3 : acc >= 80 ? 2 : acc >= 60 ? 1 : 0;
  function rate(key, acc) {
    const stars = starsFor(acc), prev = d.best[key] || { stars: 0, acc: 0 }, newBest = acc > prev.acc;
    if (newBest || stars > prev.stars) d.best[key] = { stars: Math.max(stars, prev.stars), acc: Math.max(acc, prev.acc), at: Date.now() };
    if (stars === 3 && prev.stars < 3) d.n.stars3++;
    save(); return { stars, prev, newBest: newBest && prev.acc > 0, first: !prev.acc };
  }
  const bestOf = key => d.best[key] || null;

  // ---------- achievements ----------
  const ACH = [
    ['first-song', 'First signal', 'Add your first song', 'wave', () => d.n.songs >= 1],
    ['first-lesson', 'First flight', 'Finish a piano lesson', 'key', () => d.n.lessons >= 1],
    ['three-stars', 'Triple star', 'Get 3 stars on a lesson', 'star', () => d.n.stars3 >= 1],
    ['five-3stars', 'Constellation', '3 stars on 5 lessons', 'stars', () => d.n.stars3 >= 5],
    ['combo25', 'Charged', 'A 25-note combo', 'bolt', () => d.n.maxCombo >= 25],
    ['combo100', 'Overload', 'A 100-note combo', 'bolt2', () => d.n.maxCombo >= 100],
    ['streak3', 'Orbit', 'Practise 3 days in a row', 'flame', () => d.bestStreak >= 3],
    ['streak7', 'Full orbit', 'Practise 7 days in a row', 'flame', () => d.bestStreak >= 7],
    ['clip1', 'Sample hunter', 'Save your first clip', 'clip', () => d.n.clips >= 1],
    ['build1', 'Architect', 'Save a song you built', 'build', () => d.n.builds >= 1],
    ['daily1', 'Daily signal', 'Clear a daily challenge', 'target', () => d.dailyDone >= 1],
    ['daily7', 'Mission log', 'Clear 7 daily challenges', 'target', () => d.dailyDone >= 7],
    ['level5', 'Nebula', 'Reach level 5', 'ring', () => levelOf(d.xp).level >= 5],
    ['level10', 'Supernova', 'Reach level 10', 'ring', () => levelOf(d.xp).level >= 10],
    ['viz', 'Lightshow', 'Open the visualizer', 'viz', () => d.n.viz >= 1]
  ];
  function check() {
    let got = null;
    for (const [id, name, , , ok] of ACH) if (!d.ach[id] && ok()) { d.ach[id] = Date.now(); got = got || name; setTimeout(() => toast(`${glyph('star')} Achievement unlocked: <b>${esc(name)}</b>`, 5000), 1200); }
    if (got) { lsSet(KEY, d); hud(); }
  }
  function count(k, v = 1, max) { if (max) d.n[k] = Math.max(d.n[k] || 0, v); else d.n[k] = (d.n[k] || 0) + v; save(); check(); }

  // ---------- daily challenge: two bars of one of your songs, the same all day ----------
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function daily() {
    const t = today(), refs = (S.refs || []).filter(r => r.tr && r.tr.notes && r.tr.notes.length > 20 && r.source !== 'midi-only');
    if (d.daily && d.daily.date === t && (d.daily.done || refs.some(r => r.id === d.daily.ref))) return d.daily;
    if (!refs.length) return null;
    const h = hash(t + refs.map(r => r.id).join()), r = refs[h % refs.length];
    let q; try { q = Song.seq(r); } catch (e) { return null; }
    const bars = Math.max(1, Math.floor(q.lengthBeats / q.meter)), notes = q.parts.flatMap(p => p.notes);
    // start on a bar that has notes in it
    const busy = []; for (let b = 0; b < bars - 1; b++) { const n = notes.filter(x => x.b >= b * q.meter && x.b < (b + 2) * q.meter).length; if (n >= 4 && n <= 48) busy.push(b); }
    const a = busy.length ? busy[(h >>> 8) % busy.length] : 0;
    d.daily = { date: t, ref: r.id, name: r.name.replace(/\.[a-z0-9]{2,4}$/i, ''), a, b: Math.min(bars, a + 2), done: false }; save(); return d.daily;
  }
  function startDaily() {
    const c = daily(); if (!c) { toast('Add a song first: daily challenges are made from your songs.'); return; }
    const r = (S.refs || []).find(x => x.id === c.ref); if (!r) { toast('That song is no longer in the app.'); return; }
    const q = Song.seq(r); S.song = r; S.lessonRange = [c.a * q.meter, c.b * q.meter]; S.tchDaily = c.date; closePop();
    if (S.tch) { S.tch.loopBars = null; if (S.tch.mode === 'guided' || S.tch.mode === 'practice') S.tch.mode = 'performance'; }
    go('teacher'); toast(`${glyph('target')} Daily challenge: play bars ${c.a + 1}–${c.b} of ${esc(c.name)}. Score 80% or more to clear it.`, 7000);
  }
  function completeDaily(acc) {
    const c = d.daily; if (!c || c.done || c.date !== today() || acc < 80) return false;
    c.done = true; d.dailyDone++; save(); addXP(75, 'Daily challenge'); celebrate('Daily challenge cleared', `+75 XP · ${d.dailyDone} cleared so far`); return true;
  }

  // ---------- glyphs (holo line icons) ----------
  const G = {
    flame: '<path d="M12 3c1 3 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 1.5 1 2 2.5 2 4 1-2 1-4 1-7z"/><path class="g-frame" d="M12 21a2.5 2.5 0 0 1-2.5-2.5c0-2 2.5-3.5 2.5-3.5s2.5 1.5 2.5 3.5A2.5 2.5 0 0 1 12 21z"/>',
    star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    stars: '<path d="m8 4 1.6 3.3 3.6.5-2.6 2.5.6 3.6L8 12.2l-3.2 1.7.6-3.6L2.8 7.8l3.6-.5z"/><path class="g-frame" d="m17 10 1.4 2.8 3 .4-2.2 2.1.5 3-2.7-1.4-2.7 1.4.5-3-2.2-2.1 3-.4z"/>',
    bolt: '<path d="M13 2 5 13h6l-1 9 8-11h-6z"/>',
    bolt2: '<path d="M11 2 4 12h5l-1 8 7-10h-5z"/><path class="g-frame" d="m18 6-3 5h3l-1 5"/>',
    key: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 5v8M12 5v8M16 5v8"/><path class="g-frame" d="M8 13v6M12 13v6M16 13v6"/>',
    wave: '<path d="M3 12h3l2-6 3 12 3-9 2 3h5"/>',
    clip: '<rect x="4" y="7" width="16" height="10" rx="2"/><path class="g-frame" d="M8 10v4M12 9v6M16 11v2"/>',
    build: '<rect x="3" y="5" width="8" height="5" rx="1.5"/><rect x="13" y="14" width="8" height="5" rx="1.5"/><path class="g-frame" d="M11 7.5h4v6.5"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle class="g-frame" cx="12" cy="12" r="4.5"/><circle class="g-node" cx="12" cy="12" r="1.6"/>',
    ring: '<circle cx="12" cy="12" r="8"/><path class="g-frame" d="M4 12h3M17 12h3M12 4v3M12 17v3"/>',
    viz: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>'
  };
  const glyph = (k, cls = '') => `<svg class="glyph gl-inline ${cls}" viewBox="0 0 24 24" aria-hidden="true">${G[k] || G.star}</svg>`;

  // ---------- the HUD in the top bar ----------
  function hud() {
    const host = document.querySelector('#top .actions'); if (!host) return;
    let el = document.getElementById('hud');
    if (!el) { el = document.createElement('button'); el.id = 'hud'; el.className = 'hud'; el.setAttribute('aria-label', 'Your level, streak and challenges'); el.onclick = e => { e.stopPropagation(); togglePop(); }; host.insertBefore(el, host.firstChild); }
    const L = levelOf(d.xp), f = L.into / L.need, r = 15, C = 2 * Math.PI * r, s = liveStreak(), dl = d.daily && d.daily.date === today() ? d.daily : null;
    el.innerHTML = `<span class="hud-ring"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="${r}" class="hud-track"/><circle cx="18" cy="18" r="${r}" class="hud-fill" stroke-dasharray="${(C * f).toFixed(1)} ${C.toFixed(1)}"/></svg><b>${L.level}</b></span>`
      + `<span class="hud-streak${s ? ' on' : ''}" title="Days in a row">${glyph('flame')}<b>${s}</b></span>`
      + (dl && !dl.done ? '<i class="hud-dot" title="Daily challenge ready"></i>' : '');
    el.title = `Level ${L.level} ${titleOf(L.level)} · ${L.into}/${L.need} XP to level ${L.level + 1}`;
  }
  function floatXP(n, why) {
    const el = document.getElementById('hud'); if (!el) return; const r = el.getBoundingClientRect();
    const f = document.createElement('div'); f.className = 'xp-float'; f.innerHTML = `+${n} XP${why ? `<small>${esc(why)}</small>` : ''}`;
    f.style.left = (r.left + r.width / 2) + 'px'; f.style.top = (r.bottom + 6) + 'px'; document.body.appendChild(f); setTimeout(() => f.remove(), 1700);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  function levelUp(l) { celebrate(`Level ${l}`, `${titleOf(l)} · ${need(l)} XP to the next level`); }
  // a full-screen moment: an electric ring that bursts, then fades on its own (click to dismiss)
  function celebrate(title, sub, stars) {
    if (document.querySelector('.celebrate:not(.out)')) { setTimeout(() => celebrate(title, sub, stars), 1200); return; }
    const o = document.createElement('div'); o.className = 'celebrate';
    o.innerHTML = `<div class="cel-ring"></div><div class="cel-ring r2"></div><div class="cel-card">${stars != null ? `<div class="cel-stars">${[1, 2, 3].map(i => `<span class="${i <= stars ? 'on' : ''}" style="--i:${i}">${G.star ? `<svg viewBox="0 0 24 24">${G.star}</svg>` : ''}</span>`).join('')}</div>` : ''}<h2>${esc(title)}</h2>${sub ? `<p>${sub}</p>` : ''}</div>`;
    o.onclick = () => o.remove(); document.body.appendChild(o); setTimeout(() => o.classList.add('out'), stars != null ? 3200 : 2200); setTimeout(() => o.remove(), stars != null ? 3700 : 2700);
  }

  // ---------- the progress panel ----------
  function closePop() { const p = document.getElementById('hudPop'); if (p) p.remove(); document.removeEventListener('click', outside); }
  function outside(e) { const p = document.getElementById('hudPop'); if (p && !p.contains(e.target)) closePop(); }
  function togglePop() {
    if (document.getElementById('hudPop')) { closePop(); return; }
    touchDayView(); const L = levelOf(d.xp), s = liveStreak(), dl = daily(), p = document.createElement('div'); p.id = 'hudPop'; p.className = 'hud-pop card';
    const got = ACH.filter(a => d.ach[a[0]]).length, totalStars = Object.values(d.best).reduce((x, b) => x + (b.stars || 0), 0);
    p.innerHTML = `<div class="hp-head"><span class="hud-ring big"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" class="hud-track"/><circle cx="18" cy="18" r="15" class="hud-fill" stroke-dasharray="${(94.25 * L.into / L.need).toFixed(1)} 94.25"/></svg><b>${L.level}</b></span>
        <div><h3>${titleOf(L.level)}</h3><p class="small">${L.into} / ${L.need} XP to level ${L.level + 1} · ${d.xp} XP in all</p></div></div>
      <div class="hp-stats"><div class="stat"><b>${glyph('flame')} ${s}</b><span>day streak${d.bestStreak > 1 ? ` · best ${d.bestStreak}` : ''}</span></div>
        <div class="stat"><b>${glyph('star')} ${totalStars}</b><span>stars earned</span></div>
        <div class="stat"><b>${glyph('bolt')} ${d.n.maxCombo}</b><span>best combo</span></div></div>
      <div class="hp-goal"><span>Today: ${Math.min(DAILY_GOAL, d.lastDay === today() ? d.dayXP : 0)} / ${DAILY_GOAL} XP</span><div class="hp-bar"><i style="width:${Math.min(100, 100 * (d.lastDay === today() ? d.dayXP : 0) / DAILY_GOAL)}%"></i></div></div>
      <div class="hp-daily ${dl && dl.done ? 'done' : ''}">${glyph('target')}<div>${dl ? `<b>Daily challenge${dl.done ? ': cleared' : ''}</b><span>Bars ${dl.a + 1}–${dl.b} of ${esc(dl.name)}. Score 80% for +75 XP.</span>` : '<b>Daily challenge</b><span>Add a song and a new challenge appears every day.</span>'}</div>${dl && !dl.done ? '<button class="primary" id="hpDaily">Start</button>' : ''}</div>
      <div class="hp-ach"><div class="hp-ach-h"><b>Achievements</b><span class="small">${got} of ${ACH.length}</span></div><div class="hp-grid">${ACH.map(([id, name, desc, g]) => `<div class="ach ${d.ach[id] ? 'on' : ''}" title="${esc(desc)}">${glyph(g)}<span>${esc(name)}</span></div>`).join('')}</div></div>
      <p class="small hp-how">XP: finish lessons (more for stars and combos), save clips and songs you build, find lyrics and split instruments.</p>`;
    document.body.appendChild(p); const b = p.querySelector('#hpDaily'); if (b) b.onclick = startDaily;
    setTimeout(() => document.addEventListener('click', outside), 0);
  }
  function touchDayView() { if (d.lastDay && d.lastDay !== today() && d.lastDay !== yesterday() && d.streak) { d.streak = 0; save(); } }

  // ---------- visualizer ----------
  const V = { on: false };
  function openViz() {
    if (V.on) return; V.on = true; count('viz');
    const o = document.createElement('div'); o.id = 'viz'; o.className = 'viz';
    o.innerHTML = `<canvas></canvas><div class="viz-ui"><button id="vizPlay" class="play" aria-label="Play or stop"></button><div class="viz-name"><b></b><span></span></div><button id="vizClose" class="icon" aria-label="Close visualizer" title="Close (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div><div class="viz-hint">Space to play · Esc to close</div>`;
    document.body.appendChild(o); V.cv = o.querySelector('canvas'); V.c = V.cv.getContext('2d');
    o.querySelector('#vizClose').onclick = closeViz; o.querySelector('#vizPlay').onclick = () => { const p = document.getElementById('play'); if (p) p.click(); };
    V.key = e => { if (e.key === 'Escape') closeViz(); }; document.addEventListener('keydown', V.key);
    V.resize = () => { const dpr = Math.min(1.5, devicePixelRatio || 1); V.W = innerWidth; V.H = innerHeight; V.cv.width = V.W * dpr; V.cv.height = V.H * dpr; V.cv.style.width = V.W + 'px'; V.cv.style.height = V.H + 'px'; V.c.setTransform(dpr, 0, 0, dpr, 0, 0); };
    addEventListener('resize', V.resize); V.resize();
    V.stars = Array.from({ length: 360 }, () => ({ x: (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 2, z: Math.random() }));
    V.parts = []; V.waves = []; V.hue = 230; V.prevLow = 0; V.env = { low: 0, mid: 0, high: 0 }; V.t = performance.now(); V.lastBeat = 0;
    V.raf = requestAnimationFrame(vizFrame);
  }
  function closeViz() { if (!V.on) return; V.on = false; cancelAnimationFrame(V.raf); removeEventListener('resize', V.resize); document.removeEventListener('keydown', V.key); const o = document.getElementById('viz'); if (o) o.remove(); }
  function vizBolt(P, x0, y0, x1, y1, amp) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, segs = Math.max(4, Math.min(28, Math.round(len / 14)));
    P.moveTo(x0, y0); for (let i = 1; i < segs; i++) { const t = i / segs, j = (Math.random() - 0.5) * 2 * amp * Math.sin(Math.PI * t); P.lineTo(x0 + dx * t + nx * j, y0 + dy * t + ny * j); } P.lineTo(x1, y1);
  }
  function strokeElec(c, P, k, wide) {
    c.lineJoin = 'round'; c.lineCap = 'round'; c.strokeStyle = '#6fcfff';
    if (wide) { c.globalAlpha = 0.12 * k; c.lineWidth = 10; c.stroke(P); } c.globalAlpha = 0.35 * k; c.lineWidth = 4; c.stroke(P);
    c.globalAlpha = 0.75 * k; c.lineWidth = 1.8; c.stroke(P); c.strokeStyle = '#effbff'; c.globalAlpha = k; c.lineWidth = 0.8; c.stroke(P); c.globalAlpha = 1;
  }
  function vizFrame() {
    if (!V.on) return; V.raf = requestAnimationFrame(vizFrame);
    const c = V.c, W = V.W, H = V.H, cx = W / 2, cy = H * 0.46, now = performance.now(), dt = Math.min(0.05, (now - V.t) / 1000); V.t = now;
    const bins = Player.bins ? Player.bins() : null, playing = !!bins, n = bins ? bins.length : 0;
    const band = (a, z) => { if (!bins) return 0; let s = 0; for (let i = a; i < z; i++) s += bins[i]; return s / ((z - a) * 255); };
    const lv = { low: band(1, 5), mid: band(5, 36), high: band(36, n || 37) }, e = V.env;
    for (const k of ['low', 'mid', 'high']) e[k] += (lv[k] - e[k]) * (lv[k] > e[k] ? 0.6 : 0.12);
    // a beat: the bass jumps clearly above where it was
    const beat = playing && lv.low - V.prevLow > 0.07 && lv.low > 0.35 && now - V.lastBeat > 180; V.prevLow = V.prevLow * 0.8 + lv.low * 0.2;
    if (beat) { V.lastBeat = now; V.waves.push({ r: 60, a: 1 }); for (let i = 0; i < 26; i++) { const a = Math.random() * Math.PI * 2, v = 120 + Math.random() * 260; V.parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.9 + Math.random() * 0.6, age: 0 }); } }
    V.ph = (V.ph || 0) + dt * (0.15 + e.mid * 0.8); V.hue = 215 + 45 * Math.sin(V.ph); // stays in blue, cyan and violet
    // deep space with a nebula that breathes with the mids
    c.globalCompositeOperation = 'source-over'; c.fillStyle = 'rgba(3,4,12,0.55)'; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    const neb = c.createRadialGradient(cx, cy, 10, cx, cy, Math.max(W, H) * 0.6); neb.addColorStop(0, `hsla(${V.hue},90%,60%,${0.05 + e.mid * 0.2})`); neb.addColorStop(0.45, `hsla(${V.hue + 60},80%,45%,${0.03 + e.mid * 0.08})`); neb.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = neb; c.fillRect(0, 0, W, H);
    // star tunnel: faster with energy
    const sp = 0.06 + e.low * 0.9 + e.high * 0.4; c.fillStyle = '#cfe6ff';
    for (const s of V.stars) { s.z -= sp * dt; if (s.z <= 0.02) { s.z = 1; s.x = (Math.random() - 0.5) * 2; s.y = (Math.random() - 0.5) * 2; } const k = 1 / s.z, x = cx + s.x * k * W * 0.25, y = cy + s.y * k * H * 0.25; if (x < 0 || x > W || y < 0 || y > H) continue; const sz = Math.min(3, (1 - s.z) * 2.6); c.globalAlpha = Math.min(1, (1 - s.z) * 1.3); c.fillRect(x, y, sz, sz); }
    c.globalAlpha = 1;
    // the holo ring: the spectrum as spokes of light around a circle
    const R = Math.min(W, H) * (0.16 + e.low * 0.05), spokes = 72, P = new Path2D();
    for (let i = 0; i < spokes; i++) {
      const bi = bins ? bins[1 + Math.floor((i < spokes / 2 ? i : spokes - 1 - i) / (spokes / 2) * Math.min(80, n - 2))] / 255 : 0.04 + 0.03 * Math.sin(now / 600 + i);
      const a = (i / spokes) * Math.PI * 2 - Math.PI / 2, r1 = R + 4, r2 = R + 8 + bi * Math.min(W, H) * 0.22;
      P.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); P.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
    }
    c.lineCap = 'round'; c.strokeStyle = `hsl(${V.hue},90%,70%)`; c.globalAlpha = 0.25; c.lineWidth = 7; c.stroke(P); c.globalAlpha = 0.9; c.lineWidth = 2.2; c.stroke(P); c.globalAlpha = 1;
    // core ring
    c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.strokeStyle = '#6fcfff'; c.globalAlpha = 0.35; c.lineWidth = 10; c.stroke(); c.globalAlpha = 1; c.lineWidth = 1.6; c.strokeStyle = '#eefaff'; c.stroke();
    const core = c.createRadialGradient(cx, cy, 0, cx, cy, R); core.addColorStop(0, `rgba(160,220,255,${0.15 + e.low * 0.5})`); core.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = core; c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.fill();
    // lightning: arcs crawl around the ring with the highs, bolts strike out on the bass
    const B = new Path2D(), arcs = playing ? 2 + Math.round(e.high * 10) : 1;
    for (let i = 0; i < arcs; i++) { const a = Math.random() * Math.PI * 2, a2 = a + 0.3 + Math.random() * 0.8; vizBolt(B, cx + Math.cos(a) * R, cy + Math.sin(a) * R, cx + Math.cos(a2) * R, cy + Math.sin(a2) * R, 10); }
    if (playing && (beat || Math.random() < e.low * 0.5)) for (let i = 0; i < (beat ? 5 : 1); i++) { const a = Math.random() * Math.PI * 2, L = R * (1.6 + Math.random() * 1.6); vizBolt(B, cx + Math.cos(a) * R, cy + Math.sin(a) * R, cx + Math.cos(a) * L, cy + Math.sin(a) * L, 16); }
    strokeElec(c, B, playing ? 1 : 0.5, true);
    // shockwaves on beats
    V.waves = V.waves.filter(w => (w.a -= dt * 1.3) > 0); for (const w of V.waves) { w.r += dt * Math.max(W, H) * 0.7; c.beginPath(); c.arc(cx, cy, w.r, 0, Math.PI * 2); c.strokeStyle = '#6fcfff'; c.globalAlpha = w.a * 0.45; c.lineWidth = 1.5 + 4 * w.a; c.stroke(); }
    // particles
    V.parts = V.parts.filter(p => (p.age += dt) < p.life).slice(-400); c.fillStyle = '#9fdcff';
    for (const p of V.parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.985; p.vy *= 0.985; const k = 1 - p.age / p.life; c.globalAlpha = k; c.fillRect(p.x - 1.2, p.y - 1.2, 2.4, 2.4); c.globalAlpha = k * 0.2; c.fillRect(p.x - 4, p.y - 4, 8, 8); }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    // labels
    const o = document.getElementById('viz'); if (o) { const r = S.song, nm = o.querySelector('.viz-name b'), sub = o.querySelector('.viz-name span'), pl = o.querySelector('#vizPlay');
      const name = r ? r.name.replace(/\.[a-z0-9]{2,4}$/i, '') : 'No song yet'; if (nm.textContent !== name) nm.textContent = name;
      const t = playing ? Player.pos() : null, st = playing ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : 'Press Space to play'; if (sub.textContent !== st) sub.textContent = st;
      pl.classList.toggle('on', playing); pl.innerHTML = playing ? '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>'; }
  }
  function mountVizButton() {
    const host = document.querySelector('#top .hist'); if (!host || document.getElementById('vizBtn')) return;
    const b = document.createElement('button'); b.id = 'vizBtn'; b.className = 'icon'; b.title = 'Visualizer (V)'; b.setAttribute('aria-label', 'Open the visualizer');
    b.innerHTML = `<svg class="glyph" viewBox="0 0 24 24">${G.viz}</svg>`; b.onclick = openViz; host.insertBefore(b, host.querySelector('#moreBtn'));
    document.addEventListener('keydown', e => { if ((e.key === 'v' || e.key === 'V') && !e.ctrlKey && !e.metaKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || '') && !(e.target && e.target.isContentEditable)) { V.on ? closeViz() : openViz(); } });
  }
  function mount() { hud(); mountVizButton(); }
  if (typeof document !== 'undefined') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else setTimeout(mount, 0); }

  return { addXP, rate, bestOf, starsFor, count, daily, startDaily, completeDaily, celebrate, glyph, today, openViz, closeViz, hud, get data() { return d; }, levelOf, titleOf, _reset() { d = fresh(); save(); } };
})();
