// Minesweeper — reveal every square that isn't a mine. A number shows how many of the 8 surrounding
// squares hold mines; use them to work out where the mines are and flag them.
// Controls: click/tap = dig · right-click or long-press (touch) = flag · tap a number = 'chord' (dig around it
// when you've flagged enough) · keyboard: arrows move, Space digs, F flags, R restarts.
//
// HOW THIS FILE IS ORGANISED (top to bottom):
//   levels + saved data → sound → board state/neighbours → starting a game & placing mines
//   → actions (dig, chord, flag, win, lose) → timer → drawing → input (mouse/touch/keyboard) → controls
//
// KEY IDEA: the board is stored in flat arrays with one entry per square (index = row * cols + col):
// mine[], adj[] (neighbouring-mine count), open[] and flag[]. 'cells[]' are the matching <div>s.
// Everything is wrapped in (() => { ... })() so nothing leaks into the page's global scope.

(() => {
  // rows x cols and number of mines for each difficulty
  const LEVELS = {
    easy:   { label: 'Easy',   rows: 9,  cols: 9,  mines: 10 },
    medium: { label: 'Medium', rows: 16, cols: 16, mines: 40 },
    hard:   { label: 'Hard',   rows: 30, cols: 16, mines: 99 }
  };
  // How long (ms) a finger must stay down to place a flag on a touch screen.
  const LONG_PRESS = 420;   // ms a finger must hold to place a flag

  // localStorage wrapper — try/catch keeps the game working if the browser blocks storage.
  /* ---------- storage ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };
  // 'prefs' = difficulty + sound. 'data' = scoreboard (best time per level, games played, wins, win streak).
  const prefs = Object.assign({ level: 'easy', sound: true }, store.get('ms-prefs', {}));
  if (!LEVELS[prefs.level]) prefs.level = 'easy';
  const saved = store.get('ms-data', {});
  const data = {
    best: Object.assign({ easy: null, medium: null, hard: null }, saved.best),
    played: saved.played || 0, wins: saved.wins || 0, streak: saved.streak || 0
  };
  const savePrefs = () => store.set('ms-prefs', prefs);
  const saveData = () => store.set('ms-data', data);

  // Shorthand for document.getElementById.
  const $ = id => document.getElementById(id);

  /* ---------- sound (Web Audio, no files needed) ---------- */
  // The AudioContext is created lazily because browsers only allow sound after a user gesture.
  let actx = null;
  function audio() {
    if (!prefs.sound) return null;
    try {
      if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; actx = new AC(); }
      if (actx.state === 'suspended') actx.resume();
      return actx;
    } catch (e) { return null; }
  }
  // Plays one synthesized note: frequency, duration, and options (wave type, volume, delay, pitch slide).
  function tone(freq, dur, o = {}) {
    const a = audio(); if (!a) return;
    const { type = 'sine', vol = .15, delay = 0, slide = null } = o;
    const t = a.currentTime + delay;
    const osc = a.createOscillator(), g = a.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(slide, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + .01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(a.destination);
    osc.start(t); osc.stop(t + dur + .03);
  }
  // A burst of fading random noise — used for the explosion.
  function noise(dur, vol) {
    const a = audio(); if (!a) return;
    const buf = a.createBuffer(1, Math.max(1, Math.floor(a.sampleRate * dur)), a.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length);
    const src = a.createBufferSource(), g = a.createGain();
    src.buffer = buf; g.gain.value = vol; src.connect(g); g.connect(a.destination); src.start();
  }
  // Named sound effects. dig(n) gets higher-pitched for bigger numbers.
  const sfx = {
    click()  { tone(480, .05, { type: 'square', vol: .04 }); },
    dig(n)   { tone(330 + n * 55, .07, { type: 'triangle', vol: .13 }); },
    flood()  { tone(260, .22, { type: 'triangle', vol: .12, slide: 700 }); },
    flag()   { tone(740, .06, { type: 'square', vol: .06 }); tone(990, .07, { type: 'square', vol: .05, delay: .05 }); },
    unflag() { tone(600, .06, { type: 'square', vol: .05, slide: 360 }); },
    bad()    { tone(150, .12, { type: 'square', vol: .06 }); },
    boom()   { noise(.6, .35); tone(120, .5, { type: 'sawtooth', vol: .2, slide: 40 }); },
    win()    { [523, 659, 784, 1047].forEach((f, i) => tone(f, .24, { type: 'triangle', vol: .2, delay: i * .12 })); },
    record() { [659, 784, 988, 1319, 1568].forEach((f, i) => tone(f, .2, { type: 'triangle', vol: .2, delay: i * .1 })); }
  };
  // Unlock audio on the first tap/click (required by mobile browsers).
  document.addEventListener('pointerdown', () => audio(), { once: true });
  // Short vibration on phones that support it.
  const buzz = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

  /* ---------- game state ---------- */
  // L = current level settings; rows/cols/total = board dimensions.
  let L, rows, cols, total;
  // Per-square arrays: mine (1 = mine), adj (neighbouring mine count), open (revealed), flag (flagged).
  let mine, adj, open, flag;                  // one entry per square
  // Game phase: 'ready' (no dig yet), 'playing', 'won' or 'lost'.
  let status;                                 // ready | playing | won | lost
  // flagCount/openCount feed the mine counter and the win check. boomIdx = the mine that was hit. cur = keyboard cursor square. flagMode = on-screen flag toggle for phones.
  let flagCount, openCount, boomIdx, startTime, timerId, cur = 0, kbd = false, flagMode = false;
  // The DOM <div> for each square.
  let cells = [];

  // neighbors(i): the indexes of the (up to 8) squares touching square i. Cached because it's called constantly.
  const nbrCache = {};
  function neighbors(i) {
    const key = rows + 'x' + cols + ':' + i;
    if (nbrCache[key]) return nbrCache[key];
    const r = Math.floor(i / cols), c = i % cols, out = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push(nr * cols + nc);
    }
    return (nbrCache[key] = out);
  }

  // Start a fresh board for the chosen level. Mines are NOT placed yet — see placeMines.
  function newGame() {
    stopTimer();
    L = LEVELS[prefs.level]; rows = L.rows; cols = L.cols; total = rows * cols;
    mine = new Uint8Array(total); adj = new Uint8Array(total); open = new Uint8Array(total); flag = new Uint8Array(total);
    status = 'ready'; flagCount = 0; openCount = 0; boomIdx = -1; startTime = 0;
    cur = Math.floor(rows / 2) * cols + Math.floor(cols / 2);

    const board = $('board');
    board.textContent = '';
    board.style.setProperty('--cols', cols); board.style.setProperty('--rows', rows);
    document.documentElement.style.setProperty('--cols', cols);
    const frag = document.createDocumentFragment(); cells = [];
    for (let i = 0; i < total; i++) { const d = document.createElement('div'); d.className = 'cell'; d.dataset.i = i; frag.appendChild(d); cells.push(d); }
    board.appendChild(frag);
    setCur(cur);
    $('timer').textContent = '000';
    render();
    setMessage('Tap a square to start. Your first dig is always safe.');
  }

  // Mines are placed on the first dig so you can never lose on move one
  // Called on the first dig. The clicked square and (when there's room) its neighbours are kept mine-free,
  // so the first dig always opens up a bit of space. The rest of the mines go in random squares, then we count each square's neighbours.
  function placeMines(safe) {
    const banned = new Set([safe]);
    const zone = neighbors(safe);
    if (total - zone.length - 1 >= L.mines) zone.forEach(k => banned.add(k));
    const pool = [];
    for (let i = 0; i < total; i++) if (!banned.has(i)) pool.push(i);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    for (let k = 0; k < L.mines; k++) mine[pool[k]] = 1;
    for (let i = 0; i < total; i++) { let n = 0; for (const k of neighbors(i)) n += mine[k]; adj[i] = n; }
  }

  /* ---------- actions ---------- */
  // True once the game has been won or lost.
  const over = () => status === 'won' || status === 'lost';

  // Dig square i. Hitting a mine loses. A square with 0 neighbouring mines opens its neighbours too ('flood fill'),
  // done with a stack instead of recursion so the big Hard board can't overflow. Opening every safe square wins.
  function reveal(i) {
    if (over() || open[i] || flag[i]) return;
    if (status === 'ready') { placeMines(i); status = 'playing'; startTimer(); setMessage('Good luck!'); }
    if (mine[i]) return lose(i);
    const stack = [i]; let count = 0;
    while (stack.length) {
      const j = stack.pop();
      if (open[j] || flag[j]) continue;
      open[j] = 1; openCount++; count++; drawCell(j);
      if (adj[j] === 0) for (const k of neighbors(j)) if (!open[k] && !flag[k]) stack.push(k);
    }
    if (openCount === total - L.mines) return win();
    if (count > 1) sfx.flood(); else sfx.dig(adj[i]);
  }

  // Tap an opened number: if you've flagged exactly that many neighbours, dig all the other neighbours at once. Wrong flags will blow you up!
  function chord(i) {
    if (over() || !open[i] || !adj[i]) return;
    const ns = neighbors(i);
    if (ns.reduce((n, k) => n + flag[k], 0) !== adj[i]) { sfx.bad(); return; }
    for (const k of ns) { if (over()) break; if (!open[k] && !flag[k]) reveal(k); }
  }

  // Place or remove a flag (not allowed on opened squares). Long-press on touch also gives a small vibration.
  function toggleFlag(i, viaLongPress) {
    if (over() || open[i]) return;
    flag[i] ^= 1; flagCount += flag[i] ? 1 : -1;
    drawCell(i); updateHud();
    if (flag[i]) { sfx.flag(); if (viaLongPress) buzz(30); } else sfx.unflag();
  }

  // The single entry point for a tap / click / Space press on a square
  // One entry point for tap / click / Space: chord on an open number, flag if Flag mode is on, otherwise dig.
  function activate(i) {
    if (over()) return;
    if (open[i]) chord(i);
    else if (flagMode) toggleFlag(i);
    else reveal(i);
  }

  // Hit a mine: stop the timer, reveal all mines, break the win streak and update the scoreboard.
  function lose(i) {
    status = 'lost'; boomIdx = i; stopTimer();
    data.played++; data.streak = 0; saveData();
    drawAll(); render(); renderStats();
    setMessage('Boom! You hit a mine. 💥', 'lose');
    sfx.boom(); buzz([120, 40, 120]);
  }

  // All safe squares open: auto-flag the remaining mines, record the time (and a new best time if it beats the old one).
  function win() {
    status = 'won'; stopTimer();
    for (let i = 0; i < total; i++) if (mine[i] && !flag[i]) { flag[i] = 1; }
    flagCount = L.mines;
    const secs = elapsedSeconds();
    data.played++; data.wins++; data.streak++;
    const prev = data.best[prefs.level], record = prev == null || secs < prev;
    if (record) data.best[prefs.level] = secs;
    saveData();
    drawAll(); render(); renderStats();
    setMessage(`You cleared it in ${secs}s! 🎉${record ? ' New best time! 🏆' : ''}`, 'win');
    if (record) sfx.record(); else sfx.win();
    buzz([60, 40, 60, 40, 120]);
  }

  // Timer: starts on the first dig; the display updates 4× per second, capped at 999.
  /* ---------- timer ---------- */
  const elapsedSeconds = () => Math.max(1, Math.floor((Date.now() - startTime) / 1000));
  function startTimer() {
    startTime = Date.now();
    timerId = setInterval(() => { if (status === 'playing') $('timer').textContent = pad(Math.min(999, Math.floor((Date.now() - startTime) / 1000))); }, 250);
  }
  function stopTimer() { clearInterval(timerId); timerId = null; }

  // Drawing.
  /* ---------- rendering ---------- */
  // Format a number for the 3-digit LED displays (handles negatives, e.g. more flags than mines → -01).
  const pad = n => { n = Math.max(-99, Math.min(999, n)); return n < 0 ? '-' + String(-n).padStart(2, '0') : String(n).padStart(3, '0'); };

  // Work out the right CSS classes/text for one square (number, flag, mine, wrong flag…) and only touch the DOM if it changed.
  function drawCell(i) {
    const el = cells[i]; let cls = 'cell', txt = '';
    if (open[i]) {
      cls += ' open';
      if (adj[i]) { cls += ' n' + adj[i]; txt = adj[i]; }
    } else if (flag[i]) {
      if (status === 'lost' && !mine[i]) { cls += ' wrong'; txt = '❌'; } else { cls += ' flag'; txt = '🚩'; }
    } else if (status === 'lost' && mine[i]) {
      cls += ' mine'; txt = '💣'; if (i === boomIdx) cls += ' boom';
    }
    if (i === cur) cls += ' cur';
    if (el.className !== cls) el.className = cls;
    if (el.textContent !== String(txt)) el.textContent = txt;
  }
  // drawAll = refresh every square (used at game end). setCur = move the keyboard cursor highlight.
  function drawAll() { for (let i = 0; i < total; i++) drawCell(i); }
  function setCur(i) { const old = cur; cur = i; if (cells[old]) drawCell(old); if (cells[cur]) drawCell(cur); }

  // Mine counter = mines minus flags placed.
  function updateHud() { $('mines').textContent = pad(L.mines - flagCount); }

  // Status line under the board (cls = 'win' or 'lose' for colour).
  function setMessage(text, cls) { const s = $('status'); s.textContent = text; s.className = 'status' + (cls ? ' ' + cls : ''); }

  // Update the face emoji and the toggle buttons to match the current state.
  function render() {
    updateHud();
    $('face').textContent = status === 'won' ? '😎' : status === 'lost' ? '😵' : '🙂';
    document.querySelectorAll('#diffSeg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.level === prefs.level)));
    $('soundBtn').textContent = prefs.sound ? '🔊 Sound' : '🔇 Muted';
    $('soundBtn').setAttribute('aria-pressed', String(prefs.sound));
    $('flagBtn').textContent = flagMode ? '🚩 Flag mode: On' : '🚩 Flag mode: Off';
    $('flagBtn').setAttribute('aria-pressed', String(flagMode));
    document.body.classList.toggle('kbd', kbd);
  }

  // Rebuild the scoreboard tiles.
  function renderStats() {
    const box = $('stats'); box.textContent = '';
    const t = v => v == null ? '–' : v + 's';
    [['Easy best', t(data.best.easy)], ['Medium best', t(data.best.medium)], ['Hard best', t(data.best.hard)],
     ['Games', data.played], ['Wins', data.wins], ['Win streak', data.streak]].forEach(([label, val]) => {
      const el = document.createElement('div'); el.className = 'stat';
      const b = document.createElement('b'); b.textContent = val;
      const sp = document.createElement('span'); sp.textContent = label;
      el.append(b, sp); box.appendChild(el);
    });
  }

  // Input handling. Mouse and touch share pointer events; touch uses a long-press timer to flag.
  /* ---------- input: mouse, touch (long-press = flag), keyboard ---------- */
  const board = $('board');
  // 'press' remembers the square being pressed so a drag/scroll isn't mistaken for a tap.
  let press = null, lpTimer = null;
  const cellOf = e => { const c = e.target.closest && e.target.closest('.cell'); return c ? +c.dataset.i : -1; };

  // Press: right-click flags straight away; otherwise start tracking, and (touch only) start the long-press flag timer.
  board.addEventListener('pointerdown', e => {
    kbd = false; document.body.classList.remove('kbd');
    const i = cellOf(e); if (i < 0) return;
    if (e.pointerType === 'mouse') {
      if (e.button === 2) { e.preventDefault(); toggleFlag(i); return; }   // right-click flags
      if (e.button !== 0) return;
    }
    press = { i, x: e.clientX, y: e.clientY, long: false };
    clearTimeout(lpTimer);
    if (e.pointerType !== 'mouse') {
      lpTimer = setTimeout(() => { if (press) { press.long = true; if (!open[i]) toggleFlag(i, true); } }, LONG_PRESS);
    }
  });
  // Moving more than 12px cancels the press — the player is scrolling the board, not tapping.
  board.addEventListener('pointermove', e => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12) { clearTimeout(lpTimer); press = null; }   // a swipe is scrolling, not a tap
  });
  // Release: if it wasn't a long-press and the finger is still on the same square, treat it as a tap.
  board.addEventListener('pointerup', e => {
    clearTimeout(lpTimer);
    if (!press) return;
    const p = press; press = null;
    if (p.long) return;
    if (cellOf(e) === p.i) { setCur(p.i); activate(p.i); }
  });
  board.addEventListener('pointercancel', () => { clearTimeout(lpTimer); press = null; });
  // Stop the browser's right-click menu so right-click can place flags.
  board.addEventListener('contextmenu', e => e.preventDefault());

  // Keyboard: arrows move the cursor, Space/Enter digs (or restarts when the game is over), F flags, R restarts.
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    const inButton = e.target.closest && e.target.closest('button');
    if (k.startsWith('Arrow')) {
      e.preventDefault(); kbd = true; document.body.classList.add('kbd');
      let r = Math.floor(cur / cols), c = cur % cols;
      if (k === 'ArrowUp') r = Math.max(0, r - 1); else if (k === 'ArrowDown') r = Math.min(rows - 1, r + 1);
      else if (k === 'ArrowLeft') c = Math.max(0, c - 1); else c = Math.min(cols - 1, c + 1);
      setCur(r * cols + c);
    } else if (k === ' ' || k === 'Enter') {
      if (inButton) return;
      e.preventDefault(); kbd = true; document.body.classList.add('kbd');
      if (over()) newGame(); else activate(cur);
    } else if (k === 'f' || k === 'F') { kbd = true; document.body.classList.add('kbd'); toggleFlag(cur); }
    else if (k === 'r' || k === 'R') { sfx.click(); newGame(); }
  });
  // After a mouse click, un-focus the button so Space/Enter dig instead of re-pressing it.
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b && e.detail > 0) b.blur(); });

  // Button handlers.
  /* ---------- controls ---------- */
  document.querySelectorAll('#diffSeg button').forEach(b => b.addEventListener('click', () => {
    if (prefs.level === b.dataset.level) return;
    prefs.level = b.dataset.level; savePrefs(); sfx.click(); newGame();
  }));
  $('face').addEventListener('click', () => { sfx.click(); newGame(); });
  $('flagBtn').addEventListener('click', () => { flagMode = !flagMode; sfx.click(); render(); });
  $('soundBtn').addEventListener('click', () => { prefs.sound = !prefs.sound; savePrefs(); render(); sfx.click(); });
  $('resetScores').addEventListener('click', () => {
    if (confirm('Reset your scoreboard?')) { data.best = { easy: null, medium: null, hard: null }; data.played = 0; data.wins = 0; data.streak = 0; saveData(); renderStats(); }
  });

  // Start-up.
  renderStats();
  newGame();
})();
