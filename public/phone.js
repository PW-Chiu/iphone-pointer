(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);

  // ---------- 撐滿整個螢幕（修正 iOS 主畫面 App 底部的黑條）----------
  // 從主畫面打開時，iOS 回報的網頁高度會少一條狀態列，最下面就空一條：改用螢幕真正的高度。
  // （同 remote-control 的做法）只有寬度剛好等於螢幕、而且只差一點點時才這樣做。
  function fullHeight() {
    const h = window.innerHeight;
    const s = innerWidth === screen.width ? screen.height : innerWidth === screen.height ? screen.width : 0;
    return navigator.standalone && s > h && s - h <= 60 ? s : h;
  }
  function fitHeight() { document.documentElement.style.setProperty('--app-h', fullHeight() + 'px'); }
  fitHeight();
  window.addEventListener('resize', fitHeight);
  window.addEventListener('orientationchange', () => setTimeout(fitHeight, 300));
  // html 比可見範圍高時，iOS 可能讓頁面被捲動：永遠固定在最上面
  window.addEventListener('scroll', () => { if (scrollX || scrollY) window.scrollTo(0, 0); });
  // USB 接收器版：網頁由接收器本身提供（tools/build-dongle.js 會加上這個旗標）
  const DONGLE = window.PTR_DONGLE === true;
  // ---------- 配對過的電腦 ----------
  // 每台電腦記成 { token, id, name, host, ips }。同一個網路有好幾台電腦時，從左上角選要控制哪一台。
  // 主畫面 App 和 Safari 的儲存空間是分開的，所以第二台以後的電腦，是在 App 裡輸入它的配對碼加入。
  const urlToken = new URLSearchParams(location.search).get('t');
  let pcs = JSON.parse(localStorage.getItem('ptrPCs') || 'null');
  if (!Array.isArray(pcs)) {
    pcs = []; // 舊版只記一台：搬到清單裡
    const old = localStorage.getItem('ptrToken');
    if (old) pcs.push({ token: old, ips: JSON.parse(localStorage.getItem('ptrIPs') || '[]') });
  }
  let curToken = localStorage.getItem('ptrCur');
  if (urlToken && !pcs.some((p) => p.token === urlToken)) { pcs.push({ token: urlToken, ips: [] }); curToken = urlToken; }
  if (!pcs.some((p) => p.token === curToken)) curToken = pcs[0] ? pcs[0].token : null;
  const savePCs = () => {
    localStorage.setItem('ptrPCs', JSON.stringify(pcs));
    if (curToken) localStorage.setItem('ptrCur', curToken); else localStorage.removeItem('ptrCur');
  };
  savePCs();
  const curPC = () => pcs.find((p) => p.token === curToken) || null;
  const pcLabel = (pc) => pc.name || `電腦 ${pcs.indexOf(pc) + 1}`;

  // 電腦專屬的 .local 名稱由配對碼推算（和電腦端相同算法），還沒連上過也找得到
  // 編號也一起算：連線時告訴電腦「我要找的是哪一台」，走錯電腦時不會被當成猜配對碼
  async function guessHost(pc) {
    if ((pc.host && pc.id) || !window.crypto || !crypto.subtle) return;
    try {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('pc:' + pc.token));
      const id = [...new Uint8Array(d)].slice(0, 4).map((b) => b.toString(16).padStart(2, '0')).join('');
      pc.id = pc.id || id;
      pc.host = pc.host || `iphone-pointer-${id}.local`;
    } catch {}
  }
  const wsQuery = (pc) => `t=${encodeURIComponent(pc.token)}${pc.id ? '&pc=' + pc.id : ''}`;
  function mergeIPs(pc, msg) {
    const ips = msg.slice(6).split(',').filter(Boolean);
    pc.ips = [...new Set([...ips, ...(pc.ips || [])])].slice(0, 8); // 記住這台電腦的 IP（最多 8 個），.local 不通時備用
    savePCs();
  }
  function applyInfo(pc, msg) {
    try {
      const i = JSON.parse(msg.slice(5));
      if (i.name) pc.name = String(i.name).slice(0, 30);
      if (i.id) pc.id = i.id;
      if (i.host) pc.host = i.host;
      savePCs();
      showPcName();
    } catch {}
  }

  // ---------- 設定 ----------
  const DEFAULTS = { sens: 35, invX: false, invY: false, laserSize: 48, laserColor: 'ff283c', hideCursor: true, center: false, app: 'ppt' };
  const cfg = Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('ptrCfg') || '{}'));
  const save = () => localStorage.setItem('ptrCfg', JSON.stringify(cfg));
  const applyColor = () => document.documentElement.style.setProperty('--laser', '#' + cfg.laserColor);
  applyColor();

  // ---------- 連線 ----------
  // 依序嘗試：這台電腦專屬的名稱 → 共用名稱（iphone-pointer.local）→ 手動填的位址 → 之前記住的 IP。
  // 連到別台電腦（配對碼不對）會被拒絕，就換下一個位址。
  let ws = null;
  let retry = 0;
  let attempt = 0;
  const dot = $('#dot');
  const PORT = location.port || '443';

  function candidates(pc) {
    const list = [];
    const ips = (pc.ips || []).map((ip) => (ip.includes(':') ? ip : `${ip}:${PORT}`));
    if (pc.host) list.push(`${pc.host}:${PORT}`);
    list.push(...ips.slice(0, 3)); // 這台電腦最近用過的 IP（有些電腦的 .local 名稱在網路上找不到）
    list.push(location.host);
    if (cfg.manualHost) list.push(cfg.manualHost.includes(':') ? cfg.manualHost : `${cfg.manualHost}:${PORT}`);
    list.push(...ips.slice(3));
    return [...new Set(list)];
  }

  function connect() {
    if (DEMO) { dot.className = 'dot ok'; sendStyle(); return; }
    const pc = DONGLE ? null : curPC();
    if (!DONGLE && !pc) { dot.className = 'dot bad'; return; }
    const list = DONGLE ? [location.host] : candidates(pc);
    const host = list[attempt % list.length];
    dot.className = 'dot';
    let opened = false;
    const sock = new WebSocket(DONGLE ? `wss://${host}/ws` : `wss://${host}/ws?${wsQuery(pc)}`);
    ws = sock;
    const giveUp = setTimeout(() => { if (!opened) sock.close(); }, 3000);
    // 收到電腦的第一個訊息才算連上（配對碼不對的電腦會直接拒絕，不會送訊息）
    const markOpen = () => {
      if (opened) return;
      opened = true;
      clearTimeout(giveUp);
      retry = 0;
      dot.className = 'dot ok';
      sendStyle();
      laserShown = false;
      syncLaser();
      if (picker.open) renderPcs();
    };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      const msg = String(e.data);
      if (msg.startsWith('dongle ')) { markOpen(); showDongleInfo(msg.split(' ')[1]); }
      else if (msg.startsWith('hello ')) { markOpen(); mergeIPs(pc, msg); }
      else if (msg.startsWith('info ')) { markOpen(); applyInfo(pc, msg); }
    };
    sock.onclose = () => {
      clearTimeout(giveUp);
      if (ws !== sock) return;
      dot.className = 'dot bad';
      if (!opened) attempt++;      // 這個位址連不上（或是別台電腦），換下一個
      else attempt = 0;            // 原本連得上的斷線了，從頭重新找
      const wrapped = attempt > 0 && attempt % list.length === 0;
      setTimeout(() => { if (ws === sock) connect(); }, wrapped ? Math.min(4000, 500 * ++retry) : 100);
    };
  }
  function reconnect() {
    retry = 0;
    attempt = 0;
    const old = ws;
    ws = null;
    if (old) try { old.close(); } catch {}
    connect();
  }

  // 只問一下某台電腦在不在線上（選擇電腦的清單用），不影響目前的連線
  function probe(pc) {
    return new Promise((resolve) => {
      const list = candidates(pc);
      let i = 0;
      const next = () => {
        if (i >= list.length) return resolve(false);
        const s = new WebSocket(`wss://${list[i++]}/ws?${wsQuery(pc)}&probe=1`);
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          try { s.close(); } catch {}
          ok ? resolve(true) : next();
        };
        const timer = setTimeout(() => finish(false), 2500);
        s.onmessage = (e) => {
          const msg = String(e.data);
          if (msg.startsWith('info ')) { applyInfo(pc, msg); finish(true); }
          else if (msg.startsWith('hello ')) { mergeIPs(pc, msg); setTimeout(() => finish(true), 400); } // 舊版電腦沒有 info
        };
        s.onclose = () => finish(false);
      };
      next();
    });
  }

  // 示範模式（demo.html 內嵌）：不連電腦，把指令交給外層的模擬投影幕
  const DEMO = new URLSearchParams(location.search).get('demo') === '1' && window.parent !== window;
  const send = DEMO
    ? (m) => window.parent.postMessage({ ptr: m }, location.origin)
    : (m) => { if (ws && ws.readyState === 1) ws.send(m); };
  const sendStyle = () => DONGLE ? send(`P ${cfg.app}`) : send(`S ${cfg.laserSize} ${cfg.laserColor} ${cfg.hideCursor ? 1 : 0} ${cfg.center ? 1 : 0}`);
  if (!DEMO) setInterval(() => send('ping'), 10000);

  // 從背景回來時立刻重新連線（主畫面 App 切回來很常見）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      keepAwake();
      if (!ws || ws.readyState > 1) { retry = 0; attempt = 0; connect(); }
    } else {
      setPointing(false);
    }
  });

  // ---------- 游標移動（每個畫面更新送一次累積量）----------
  let accX = 0, accY = 0;
  function flush() {
    if (pointing && (Math.abs(accX) >= 0.05 || Math.abs(accY) >= 0.05)) {
      send(`m ${accX.toFixed(2)} ${accY.toFixed(2)}`);
      accX = accY = 0;
    }
    requestAnimationFrame(flush);
  }
  requestAnimationFrame(flush);

  // ---------- 雷射 ----------
  let pointing = false;
  let laserShown = false;
  let previewUntil = 0;
  const laserBtn = $('#laserBtn');

  // 按住期間每 0.5 秒重送 L 1 當心跳；電腦 1.5 秒沒收到就自動熄滅雷射（防止卡住）
  let laserSentAt = 0;
  function syncLaser() {
    const now = performance.now();
    const want = pointing || now < previewUntil;
    if (want !== laserShown || (want && now - laserSentAt > 500)) {
      laserShown = want;
      laserSentAt = now;
      send(want ? 'L 1' : 'L 0');
    }
  }
  setInterval(syncLaser, 100);

  function setPointing(on) {
    if (on === pointing) return;
    pointing = on;
    smX = smY = 0;
    accX = accY = 0; // 放開時丟掉還沒送出的移動，避免光點熄滅後游標又被推一下
    laserBtn.classList.toggle('on', on);
    syncLaser();
  }

  // ---------- 陀螺儀（空中滑鼠）----------
  // 用重力方向把手機的轉動拆成「水平揮動」和「上下揮動」，
  // 不論手機平拿、斜拿或稍微側翻，左右揮動都讓游標左右移動。
  let motion = 'unknown'; // unknown | granted | denied
  let lastT = 0;
  let up = null;
  let smX = 0, smY = 0;
  const DEADZONE = 1.0;
  const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const AXES = cfg.axes || (IS_IOS ? 'ios' : 'std'); // cfg.axes 可手動指定 'ios' 或 'std'

  const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  function onMotion(e) {
    const now = performance.now();
    const dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 0.016;
    lastT = now;

    const g = e.accelerationIncludingGravity;
    if (g && g.x !== null) {
      let v = norm([g.x, g.y, g.z]);
      if (v[1] + v[2] < 0) v = [-v[0], -v[1], -v[2]]; // iOS 與規格的正負號相反，統一方向
      up = up ? norm([up[0] * 0.9 + v[0] * 0.1, up[1] * 0.9 + v[1] * 0.1, up[2] * 0.9 + v[2] * 0.1]) : v;
    }

    const r = e.rotationRate;
    if (!r || !pointing) return;
    // 手機座標的角速度（x, y, z）。規格是 alpha=z、beta=x、gamma=y，
    // 但 iPhone Safari 實際給的是 alpha=x、beta=y、gamma=z，要分開處理。
    const w = AXES === 'ios'
      ? [r.alpha || 0, r.beta || 0, r.gamma || 0]
      : [r.beta || 0, r.gamma || 0, r.alpha || 0];

    let yaw, pitch;
    if (up && Math.abs(up[1]) < 0.95) {
      yaw = dot3(w, up);                         // 繞垂直軸 = 左右揮
      pitch = dot3(w, norm([up[2], 0, -up[0]])); // 繞水平右方 = 上下揮
    } else {
      yaw = w[2];
      pitch = w[0];
    }
    if (Math.abs(yaw) < DEADZONE) yaw = 0;
    if (Math.abs(pitch) < DEADZONE) pitch = 0;

    smX = smX * 0.3 + yaw * 0.7;
    smY = smY * 0.3 + pitch * 0.7;

    // 慢慢移動時降速（好瞄準），快速揮動時加速（好跨越整個螢幕）
    const speed = Math.hypot(smX, smY);
    const gain = speed < 20 ? 0.55 + (speed / 20) * 0.45 : 1 + Math.min(1.2, (speed - 20) / 100);
    let dx = -smX * dt * cfg.sens * gain;
    let dy = -smY * dt * cfg.sens * gain;
    if (cfg.invX) dx = -dx;
    if (cfg.invY) dy = -dy;
    accX += dx;
    accY += dy;
  }

  function startMotion() {
    if (motion === 'granted') return;
    window.addEventListener('devicemotion', onMotion);
    motion = 'granted';
    $('#laserHint').textContent = '按住';
  }

  const needsPermission = !DEMO && typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
  if (!needsPermission) startMotion();
  if (DEMO) {
    $('#laserHint').textContent = '按住並拖曳';
    document.documentElement.classList.add('demo'); // 模擬 iPhone 的瀏海與底部橫條留白
  }

  // iOS 只允許在「點一下」之後要求動作權限，所以第一次點圓鈕時詢問
  async function askMotion() {
    if (motion === 'granted' || !needsPermission) return;
    try {
      const res = await DeviceMotionEvent.requestPermission();
      if (res === 'granted') startMotion();
      else { motion = 'denied'; $('#laserHint').textContent = '未允許動作權限'; }
    } catch {
      // 非使用者手勢呼叫時會失敗，等下一次點擊再試
    }
  }
  // 開啟時先安靜地試一次：iOS 若這次已經允許過（例如從背景切回來）就不必再按
  if (needsPermission) {
    DeviceMotionEvent.requestPermission().then((res) => { if (res === 'granted') startMotion(); }).catch(() => {});
  }
  // 第一次點畫面任何地方（包括上一頁／下一頁）就詢問，不用等到按雷射鈕才跳出來
  document.addEventListener('touchend', askMotion, true);
  document.addEventListener('click', askMotion, true);

  // ---------- 按鈕（用 pointer 事件，按下就反應）----------
  function press(el, onDown, onUp) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch {}
      el.classList.add('pressed');
      onDown && onDown();
    });
    const up = () => { el.classList.remove('pressed'); onUp && onUp(); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    // 阻擋 iOS 長按選字、放大鏡與捲動
    el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  press($('#prevBtn'), () => send('k prev'));
  press($('#nextBtn'), () => send('k next'));
  press(laserBtn, () => { if (motion === 'granted') setPointing(true); }, () => setPointing(false));
  // 示範模式沒有陀螺儀：按住圓鈕拖曳滑鼠，代替在空中揮動手機
  if (DEMO) {
    laserBtn.addEventListener('pointermove', (e) => {
      if (!pointing) return;
      accX += e.movementX * 3;
      accY += e.movementY * 3;
    });
  }
  // 保險：手指在任何地方放開、或 App 失去焦點（切到別的 App、來電），都一定熄滅雷射
  document.addEventListener('pointerup', () => setPointing(false), true);
  document.addEventListener('touchend', (e) => { if (!e.touches.length) setPointing(false); }, true);
  window.addEventListener('blur', () => setPointing(false));



  // ---------- 設定（右上角齒輪）----------
  const dlg = $('#settings');
  const statusEl = $('#status');

  // ---------- 選擇電腦（點左上角的電腦名稱）----------
  const picker = $('#pcPicker');
  function showPcName() {
    const el = $('#pcName');
    const pc = curPC();
    el.textContent = DONGLE ? 'USB 接收器' : pc ? pcLabel(pc) : DEMO ? '' : '尚未配對';
    statusEl.classList.toggle('named', !!el.textContent);
  }
  const pcState = new Map(); // token → 'checking' | 'online' | 'offline'
  function renderPcs() {
    const list = $('#pcList');
    list.textContent = '';
    if (!pcs.length) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = '還沒有配對任何電腦。';
      list.appendChild(p);
    }
    for (const pc of pcs) {
      const row = document.createElement('div');
      row.className = 'pc-row' + (pc.token === curToken ? ' cur' : '');
      const pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'pc-pick';
      const st = pc.token === curToken ? (dot.classList.contains('ok') ? 'online' : 'checking') : pcState.get(pc.token);
      const label = { online: '線上', offline: '找不到', checking: '尋找中…' }[st] || '';
      pick.innerHTML = '<span class="pc-dot"></span><span class="pc-text"><b></b><small></small></span>';
      pick.querySelector('.pc-dot').classList.add(st || 'checking');
      pick.querySelector('b').textContent = pcLabel(pc);
      pick.querySelector('small').textContent = (pc.token === curToken ? '使用中 · ' : '') + label;
      pick.addEventListener('click', () => {
        if (pc.token !== curToken) { curToken = pc.token; savePCs(); showPcName(); reconnect(); }
        picker.close();
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'pc-del';
      del.setAttribute('aria-label', '移除 ' + pcLabel(pc));
      del.textContent = '×';
      del.addEventListener('click', () => {
        if (!confirm(`移除「${pcLabel(pc)}」？之後要再用，需重新輸入它的配對碼。`)) return;
        pcs = pcs.filter((p) => p !== pc);
        if (curToken === pc.token) { curToken = pcs[0] ? pcs[0].token : null; showPcName(); reconnect(); }
        savePCs();
        renderPcs();
      });
      row.append(pick, del);
      list.appendChild(row);
    }
  }
  function checkPcs() {
    for (const pc of pcs) {
      if (pc.token === curToken) continue;
      pcState.set(pc.token, 'checking');
      probe(pc).then((ok) => { pcState.set(pc.token, ok ? 'online' : 'offline'); if (picker.open) renderPcs(); });
    }
  }
  statusEl.addEventListener('click', () => {
    if (DONGLE || DEMO) return;
    $('#pcMsg').textContent = '';
    renderPcs();
    picker.showModal();
    checkPcs();
  });
  // 新增電腦：輸入那台電腦配對頁上的配對碼
  $('#pcAdd').addEventListener('click', async () => {
    const input = $('#pcCode');
    const code = input.value.replace(/\s+/g, '').toLowerCase();
    const msg = $('#pcMsg');
    if (!/^[0-9a-z_-]{4,64}$/.test(code)) { msg.textContent = '配對碼格式不對，請照電腦配對頁上顯示的輸入。'; return; }
    const ipInput = $('#pcIp');
    const ip = ipInput.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (ip && !/^[0-9a-z.-]+(:\d+)?$/i.test(ip)) { msg.textContent = '電腦 IP 格式不對，例如 192.168.1.23。'; return; }
    let pc = pcs.find((p) => p.token === code);
    if (!pc) { pc = { token: code, ips: [] }; pcs.push(pc); }
    if (ip) pc.ips = [ip, ...(pc.ips || []).filter((x) => x !== ip)];
    ipInput.value = '';
    await guessHost(pc);
    savePCs();
    input.value = '';
    msg.textContent = '尋找這台電腦…';
    pcState.set(pc.token, 'checking');
    renderPcs();
    const ok = await probe(pc);
    pcState.set(pc.token, ok ? 'online' : 'offline');
    if (ok) {
      msg.textContent = `已加入「${pcLabel(pc)}」，現在控制這台。`;
      if (curToken) pcState.set(curToken, dot.classList.contains('ok') ? 'online' : 'offline');
      curToken = pc.token;
      savePCs();
      showPcName();
      reconnect();
    } else {
      msg.textContent = '已加入清單，但現在連不上它。請確認：① 那台電腦有開著程式、和手機在同一個網路；② 已經在 Safari 掃描它的 QR 碼，安裝並在「設定 → 一般 → 關於本機 → 憑證信任設定」打開它的憑證；③ 找不到時，把它配對頁上的「電腦 IP」也填進來。';
    }
    renderPcs();
  });
  $('#gearBtn').addEventListener('click', () => dlg.showModal());

  // 設定最下面顯示版本與螢幕數據（排查顯示問題用）
  const APP_VERSION = 'v17';
  function showDiag() {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const st = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    $('#diag').textContent = `版本 ${APP_VERSION} · 螢幕 ${screen.width}×${screen.height} · 視窗 ${innerWidth}×${innerHeight} · ` +
      `畫面高 ${getComputedStyle(document.documentElement).getPropertyValue('--app-h').trim()} · 安全區 上${parseInt(cs.paddingTop)} 下${parseInt(cs.paddingBottom)} · ${st ? '主畫面 App' : '瀏覽器'}`;
    probe.remove();
  }
  dlg.addEventListener('toggle', showDiag);
  $('#gearBtn').addEventListener('click', showDiag);

  const bindRange = (key, fmt, onChange) => {
    const el = $('#' + key), out = $('#' + key + 'Out');
    el.value = cfg[key];
    out.textContent = fmt(el.value);
    el.addEventListener('input', () => {
      cfg[key] = Number(el.value);
      out.textContent = fmt(el.value);
      save();
      onChange && onChange();
    });
  };
  bindRange('sens', (v) => v);
  bindRange('laserSize', (v) => v + ' px', sendStyle);

  ['invX', 'invY', 'hideCursor', 'center'].forEach((k) => {
    const el = $('#' + k);
    el.checked = cfg[k];
    el.addEventListener('change', () => { cfg[k] = el.checked; save(); if (k === 'hideCursor' || k === 'center') sendStyle(); });
  });

  const swatches = document.querySelectorAll('[data-color]');
  const markColor = () => swatches.forEach((s) => s.classList.toggle('on', s.dataset.color === cfg.laserColor));
  swatches.forEach((s) => {
    s.style.setProperty('--c', '#' + s.dataset.color);
    s.addEventListener('click', () => { cfg.laserColor = s.dataset.color; save(); markColor(); applyColor(); sendStyle(); });
  });
  markColor();

  // 手動電腦位址：.local 名稱被 Wi‑Fi 擋住時使用
  const hostInput = $('#manualHost');
  hostInput.value = cfg.manualHost || '';
  hostInput.addEventListener('change', () => {
    cfg.manualHost = hostInput.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    hostInput.value = cfg.manualHost;
    save();
    const pc = curPC();
    const at = pc && cfg.manualHost ? Math.max(0, candidates(pc).findIndex((h) => h.startsWith(cfg.manualHost))) : 0;
    retry = 0;
    const old = ws;
    ws = null;
    if (old) try { old.close(); } catch {}
    attempt = at; // 立刻改連這個位址
    connect();
  });
  $('#connInfo').textContent = `App 網址：${location.host}`;

  // ---------- USB 接收器版的設定 ----------
  if (DONGLE) {
    $('#laserOpts').hidden = true;   // 光點由簡報軟體自己畫，不能調大小顏色
    $('#connOpts').hidden = true;    // 永遠連接收器本身，不用填位址
    $('#dongleOpts').hidden = false;
    const appSel = $('#app');
    appSel.value = cfg.app;
    appSel.addEventListener('change', () => { cfg.app = appSel.value; save(); sendStyle(); });
  }
  function showDongleInfo(expires) {
    const el = $('#dongleInfo');
    const days = Math.round((new Date(expires) - Date.now()) / 86400000);
    el.hidden = false;
    el.textContent = days > 60
      ? `已連上 USB 接收器 · 憑證到 ${expires}`
      : `USB 接收器的憑證 ${days > 0 ? `剩 ${days} 天到期` : '已過期'}（${expires}），請重新燒錄接收器。`;
  }

  $('#previewLaser').addEventListener('click', () => { previewUntil = performance.now() + 2000; syncLaser(); });

  // ---------- 加入主畫面提示（只在 Safari 分頁中顯示）----------
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (!DEMO && isIOS && !standalone && !sessionStorage.getItem('tipClosed')) $('#installTip').hidden = false;
  $('#tipClose').addEventListener('click', () => {
    $('#installTip').hidden = true;
    sessionStorage.setItem('tipClosed', '1');
  });

  // ---------- 螢幕常亮 ----------
  async function keepAwake() {
    try { if ('wakeLock' in navigator && document.visibilityState === 'visible') await navigator.wakeLock.request('screen'); } catch {}
  }

  // ---------- 離線也能開啟 ----------
  if (!DEMO && 'serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
  }

  keepAwake();
  showPcName();
  Promise.all(pcs.map(guessHost)).finally(() => { savePCs(); connect(); });
})();
