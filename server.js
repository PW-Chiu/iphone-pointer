// iPhone 投影筆伺服器
//  - HTTPS（本機 CA 簽發）給 iPhone 遙控器：iOS 的陀螺儀 API 只在安全連線下可用
//  - HTTP：手機安裝引導頁與 CA 憑證下載（區網可連）、電腦配對頁（只限本機）
//  - WebSocket 接收手機指令，轉給 Windows 控制器
import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { createController, KEYS } from './src/controller.js';
import { loadCerts } from './src/certs.js';
import { startMdns } from './src/mdns.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PHONE_PORT = Number(process.env.PORT || 3443);
const HTTP_PORT = Number(process.env.HOST_PORT || 3001);
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data');

// ---------- 配對碼（固定保存，加入主畫面的 App 重開電腦後仍可連線）----------
function loadToken() {
  if (process.env.TOKEN) return process.env.TOKEN;
  const file = path.join(DATA, 'token.txt');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{8,}$/.test(t)) return t;
  } catch {}
  const t = crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(file, t);
  return t;
}
const TOKEN = loadToken();

// ---------- 這台電腦的身分（同一個網路有好幾台電腦時，手機靠這個分辨）----------
// 編號由配對碼推算（固定不變，但不會洩漏配對碼）；名稱預設用 Windows 的電腦名稱，可在配對頁修改
const PC_ID = crypto.createHash('sha256').update('pc:' + TOKEN).digest('hex').slice(0, 8);
const NAME_FILE = path.join(DATA, 'name.txt');
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30);
function loadPcName() {
  try { const n = cleanName(fs.readFileSync(NAME_FILE, 'utf8')); if (n) return n; } catch {}
  return cleanName(process.env.PTR_PC_NAME) || os.hostname();
}
let pcName = loadPcName();

// ---------- 網路位址 ----------
// 「真正連到網路的那張網卡」的 IP：問系統「要往外連時會用哪個位址」（UDP connect 不會真的送出封包）。
// 電腦上有 VPN、虛擬網卡、第二張網卡時，QR 碼才不會用錯 IP。
let primaryIP = null;
function detectPrimary() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (ip) => { try { s.close(); } catch {} resolve(ip); };
    s.on('error', () => done(null));
    try {
      s.connect(53, '8.8.8.8', () => {
        let ip = null;
        try { ip = s.address().address; } catch {}
        // Tailscale 等 VPN 用的 100.64.0.0/10：手機通常連不到，不當成主要位址
        if (ip && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) ip = null;
        done(ip);
      });
    } catch { done(null); }
  });
}

function lanInterfaces() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback/i.test(name)) continue;
      list.push({ address: a.address, netmask: a.netmask });
    }
  }
  const rank = (ip) => (ip === primaryIP ? -1 : ip.startsWith('169.254.') ? 9 : ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : ip.startsWith('172.') ? 2 : 3);
  return list.sort((a, b) => rank(a.address) - rank(b.address));
}
const lanIPs = () => lanInterfaces().map((i) => i.address);

// ---------- 靜態檔案 ----------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json',
};

function serveFile(res, rel) {
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep)) return notFound(res);
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}
function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('找不到');
}
// ---------- 擋住猜配對碼的人 ----------
// 同一個來源 10 分鐘內輸錯 10 次，就封鎖 15 分鐘（在公共 Wi‑Fi 上使用時的保護）
const FAIL_LIMIT = 10, FAIL_WINDOW = 10 * 60000, BLOCK_TIME = 15 * 60000;
const fails = new Map(); // ip → { n, first, until }
const ipOf = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
function isBlocked(ip) {
  const f = fails.get(ip);
  return !!(f && f.until > Date.now());
}
function noteFail(ip) {
  const now = Date.now();
  let f = fails.get(ip);
  if (!f || now - f.first > FAIL_WINDOW) f = { n: 0, first: now, until: 0 };
  f.n++;
  if (f.n >= FAIL_LIMIT && !f.until) {
    f.until = now + BLOCK_TIME;
    console.log(`🚫 ${ip} 配對碼錯太多次，封鎖 15 分鐘`);
  }
  fails.set(ip, f);
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, f] of fails) if (f.until < now && now - f.first > FAIL_WINDOW) fails.delete(ip);
}, 60000);

const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

// ---------- 主程式 ----------
// 固定名稱：主畫面 App 永遠用這個網址，換 Wi‑Fi 也不變
const NAME = (process.env.PTR_NAME || 'iphone-pointer').toLowerCase().replace(/\.local$/, '') + '.local';
const remoteUrl = `https://${NAME}:${PHONE_PORT}/?t=${TOKEN}`;
// 這台電腦專屬的名稱，例如 iphone-pointer-3fa2c1d0.local：兩台電腦都在時，手機用它找到「指定的那台」
const UNIQUE_NAME = NAME.replace(/\.local$/, '') + '-' + PC_ID + '.local';

primaryIP = await detectPrimary();
let ips = lanIPs();
let setupUrl = '';
const updateSetupUrl = () => { setupUrl = `http://${ips[0] || '127.0.0.1'}:${HTTP_PORT}/setup?t=${TOKEN}`; };
updateSetupUrl();

const controller = createController();
const state = { phones: 0, connects: 0, dropped: 0, lastAction: null, lastActionAt: null };

const certHosts = () => [NAME, UNIQUE_NAME, ...ips, 'localhost'];
let certs = await loadCerts(DATA, certHosts());

// 遙控器（HTTPS）
const phoneServer = https.createServer({ key: certs.key, cert: certs.cert }, (req, res) => {
  const url = new URL(req.url, 'https://x');
  if (url.pathname === '/') return serveFile(res, 'phone.html');
  if (url.pathname === '/sw.js') {
    res.setHeader('Service-Worker-Allowed', '/');
    return serveFile(res, 'sw.js');
  }
  serveFile(res, url.pathname.slice(1));
});

const mdns = startMdns([NAME, UNIQUE_NAME], lanInterfaces);

// 每 5 秒檢查網路是否改變（換 Wi‑Fi、插拔網路線）：更新 mDNS 與憑證，不用重開程式
setInterval(async () => {
  primaryIP = await detectPrimary();
  const changed = mdns.refresh();
  ips = lanIPs();
  updateSetupUrl(); // 主要網卡可能換了（例如插上網路線），QR 碼跟著更新
  if (!changed) return;
  try {
    certs = await loadCerts(DATA, certHosts());
    phoneServer.setSecureContext({ key: certs.key, cert: certs.cert });
  } catch (err) {
    console.log('[憑證] 更新失敗：', err.message);
  }
  console.log(`🌐 網路已改變，目前 IP：${ips.join(', ') || '無'}（App 網址不變：${remoteUrl}）`);
}, 5000);

const wss = new WebSocketServer({ server: phoneServer, path: '/ws' });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'https://x');
  const ip = ipOf(req);
  if (isBlocked(ip)) { ws.close(4003, 'blocked'); return; }
  // 手機要找的是別台電腦（同一個網路有好幾台時很常見）：直接拒絕，不算輸錯
  const want = url.searchParams.get('pc');
  if (want && want !== PC_ID) { ws.close(4002, 'other computer'); return; }
  if (url.searchParams.get('t') !== TOKEN) {
    noteFail(ip);
    ws.close(4001, 'bad token');
    return;
  }
  fails.delete(ip);
  // 手機的「選擇電腦」清單用：只查詢這台電腦在不在線上，不算一次連線
  if (url.searchParams.has('probe')) {
    ws.send('hello ' + ips.join(','));
    ws.send(infoMessage());
    setTimeout(() => ws.close(1000), 200);
    return;
  }
  state.phones++;
  state.connects++;
  console.log(`📱 手機已連線（${req.socket.remoteAddress}），目前 ${state.phones} 台`);
  // 告訴 App 這台電腦目前的 IP，萬一某個 Wi‑Fi 擋住 .local 名稱，App 可改用 IP 連線
  ws.send('hello ' + ips.join(','));
  ws.send(infoMessage()); // 這台電腦的編號、名稱與專屬網址

  ws.alive = true;
  ws.laserAt = 0; // 這支手機最後一次說「雷射亮著」的時間
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    ws.alive = true;
    const msg = raw.toString();
    if (msg.length > 64) return;
    const p = msg.split(' ');
    switch (p[0]) {
      case 'm': {
        const dx = clampNum(p[1]), dy = clampNum(p[2]);
        if (dx !== null && dy !== null) controller.send(`m ${dx.toFixed(2)} ${dy.toFixed(2)}`);
        return;
      }
      case 'c': case 'd': case 'u':
        controller.send(p[0]);
        note(p[0] === 'c' ? 'click' : p[0] === 'd' ? 'pen down' : 'pen up');
        return;
      case 'k': {
        const k = KEYS[p[1]];
        if (k) { controller.send('k ' + k.join(' ')); note(p[1]); }
        return;
      }
      case 'L': // 雷射光點 開/關。按住時手機每 0.5 秒重送 L 1，當作「還按著」的心跳
        if (p[1] === '1') {
          if (!ws.laserAt) note('laser');
          ws.laserAt = Date.now();
          updateLaser();
        } else if (p[1] === '0') {
          ws.laserAt = 0;
          updateLaser();
        }
        return;
      case 'S': { // 雷射外觀：大小、顏色、是否隱藏系統游標、是否從中央開始
        const size = Math.round(Number(p[1]));
        if (size >= 12 && size <= 160 && /^[0-9a-f]{6}$/i.test(p[2] || '') && /^[01]$/.test(p[3] || '')) {
          const center = p[4] === '1' ? 1 : 0; // 按下時從螢幕中央開始（像羅技簡報筆）
          controller.send(`S ${size} ${p[2]} ${p[3]} ${center}`);
        }
        return;
      }
      case 'ping':
        ws.send(p[1] ? 'pong ' + p[1].slice(0, 16) : 'pong');
        return;
    }
  });
  ws.on('close', () => {
    state.phones--;
    console.log(`📱 手機已離線，目前 ${state.phones} 台`);
    ws.laserAt = 0;
    updateLaser();
    controller.send('u');
  });
});

// 雷射開關：任何一支手機還按著就亮。手機斷網、當機或 App 被切走時，
// 1.5 秒沒收到心跳就自動熄滅，不會讓光點卡在螢幕上。
const LASER_TIMEOUT = 1500;
let laserOn = false;
function updateLaser() {
  const now = Date.now();
  let want = false;
  for (const c of wss.clients) if (c.laserAt && now - c.laserAt < LASER_TIMEOUT) want = true;
  if (want !== laserOn) {
    laserOn = want;
    controller.send(want ? 'L 1' : 'L 0');
  }
}
setInterval(updateLaser, 250);

// 連線心跳：每 5 秒確認手機還在，沒回應就斷開（手機突然斷 Wi‑Fi 時，TCP 不會自己發現）
setInterval(() => {
  for (const c of wss.clients) {
    if (!c.alive) { state.dropped++; c.terminate(); continue; }
    c.alive = false;
    try { c.ping(); } catch {}
  }
}, 5000);

function infoMessage() {
  return 'info ' + JSON.stringify({ id: PC_ID, name: pcName, host: UNIQUE_NAME });
}

function clampNum(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.max(-800, Math.min(800, n));
}
function note(action) {
  state.lastAction = action;
  state.lastActionAt = Date.now();
}

// 一般 HTTP：安裝引導與 CA 下載給區網；配對頁只給本機
const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  switch (url.pathname) {
    case '/setup':
      return serveFile(res, 'setup.html');
    case '/ca.crt':
      // iOS 會把這個檔案當成「描述檔」下載，之後到設定裡安裝
      res.writeHead(200, {
        'Content-Type': 'application/x-x509-ca-cert',
        'Content-Disposition': 'attachment; filename="iPhone-Pointer-CA.crt"',
      });
      return res.end(certs.caDer);
    case '/api/remote':
      // 安裝引導頁用：拿到遙控器的 HTTPS 網址（必須帶正確配對碼）
      if (isBlocked(ipOf(req))) { res.writeHead(429); return res.end(); }
      if (url.searchParams.get('t') !== TOKEN) { noteFail(ipOf(req)); res.writeHead(403); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        remoteUrl,
        ipOrigin: `https://${req.headers.host.split(':')[0]}:${PHONE_PORT}`,
      }));
  }
  if (/^\/icons\/[\w-]+\.png$/.test(url.pathname)) return serveFile(res, url.pathname.slice(1));
  if (!isLoopback(req)) return notFound(res);
  if (url.pathname === '/') return serveFile(res, 'host.html');
  if (url.pathname === '/api/info') {
    const qr = await QRCode.toDataURL(setupUrl, { margin: 1, width: 360 });
    const qrRemote = await QRCode.toDataURL(remoteUrl, { margin: 1, width: 360 });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ setupUrl, remoteUrl, qr, qrRemote, ips, laserOn, pcName, pcId: PC_ID, token: TOKEN, ...state, cmds: controller.stats || null }));
  }
  if (url.pathname === '/api/name' && req.method === 'POST') {
    // 配對頁修改電腦名稱（自訂標頭：別的網站無法從瀏覽器偷偷改）
    if (req.headers['x-ptr-name'] !== '1') { res.writeHead(403); return res.end(); }
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1000) req.destroy(); });
    req.on('end', () => {
      let n = '';
      try { n = cleanName(JSON.parse(body).name); } catch {}
      if (n) { fs.writeFileSync(NAME_FILE, n); pcName = n; }
      else { fs.rmSync(NAME_FILE, { force: true }); pcName = loadPcName(); }
      for (const c of wss.clients) try { c.send(infoMessage()); } catch {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pcName }));
    });
    return;
  }
  if (url.pathname === '/api/quit' && req.method === 'POST') {
    // stop.bat 用：自訂標頭讓別的網站無法從瀏覽器偷偷關掉伺服器
    if (req.headers['x-ptr-quit'] !== '1') { res.writeHead(403); return res.end(); }
    res.writeHead(200); res.end('bye');
    return shutdown();
  }
  serveFile(res, url.pathname.slice(1));
});

// 已經有一份在背景執行時，不要再開第二份：直接打開配對頁就結束
const onListenError = async (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.log('iPhone 投影筆已經在執行中。');
  if (!process.env.NO_OPEN && process.platform === 'win32') exec(`start "" "http://localhost:${HTTP_PORT}/"`);
  mdns.stop();
  await controller.stop();
  process.exit(0);
};
phoneServer.on('error', onListenError);
wss.on('error', () => {}); // ws 會把同一個錯誤再丟一次，已由上面處理
httpServer.on('error', onListenError);

phoneServer.listen(PHONE_PORT, '0.0.0.0', () => {
  httpServer.listen(HTTP_PORT, '0.0.0.0', async () => {
    const hostUrl = `http://localhost:${HTTP_PORT}/`;
    console.log('\n=== iPhone 投影筆 ===');
    console.log(`手機安裝引導：${setupUrl}`);
    console.log(`遙控器網址：  ${remoteUrl}`);
    console.log(`電腦配對頁：  ${hostUrl}\n`);
    console.log(await QRCode.toString(setupUrl, { type: 'terminal', small: true }));
    console.log('用 iPhone 相機掃描上方 QR 碼，照著手機上的步驟安裝。');
    if (ips.length > 1) console.log(`其他可用位址：${ips.slice(1).join(', ')}`);
    if (!process.env.NO_OPEN && process.platform === 'win32') exec(`start "" "${hostUrl}"`);
  });
});

const shutdown = async () => { mdns.stop(); await controller.stop(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
