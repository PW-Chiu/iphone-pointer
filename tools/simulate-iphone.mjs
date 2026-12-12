// 模擬 iPhone App 連線，測試穩定性與成功率。
// 用法：node tools/simulate-iphone.mjs [串流秒數，預設 60]
// 會自己啟動伺服器（測試模式，不會動到滑鼠鍵盤），所以執行前請先關掉正在跑的 npm start。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import dgram from 'node:dgram';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';
import makeMdns from 'multicast-dns';
import dnsPacket from 'dns-packet';
import os from 'node:os';
import { pickAddress } from '../src/mdns.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STREAM_SECONDS = Number(process.argv[2] || 60);
const NAME = 'iphone-pointer.local';
const PORT = 3443;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = {};

// ---------- 伺服器控制 ----------
let server = null;
function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, NO_OPEN: '1', PTR_DRY_RUN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const t = setTimeout(() => reject(new Error('伺服器啟動逾時')), 20000);
    server.stdout.on('data', (d) => { if (String(d).includes('電腦配對頁')) { clearTimeout(t); resolve(performance.now()); } });
    server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  });
}
function killServer() {
  return new Promise((resolve) => {
    if (!server || server.exitCode !== null) return resolve();
    server.once('exit', resolve);
    server.kill();
  });
}
const info = async () => (await fetch('http://127.0.0.1:3001/api/info')).json();
const token = () => fs.readFileSync(path.join(ROOT, 'data', 'token.txt'), 'utf8').trim();
const ca = () => fs.readFileSync(path.join(ROOT, 'data', 'ca.pem'));

// ---------- 統計 ----------
function stats(arr) {
  if (!arr.length) return { n: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), max: +s[s.length - 1].toFixed(1) };
}
const pct = (ok, total) => `${ok}/${total} (${((ok / total) * 100).toFixed(1)}%)`;

// ---------- mDNS 解析（模擬 iOS 的 Bonjour 查詢）----------
const iosMdns = makeMdns({ reuseAddr: true }); // iOS 用 5353 埠發多播查詢
function resolveIOS(name, timeout = 2000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const done = (ip) => { iosMdns.removeListener('response', onRes); clearTimeout(t); resolve(ip ? { ip, ms: performance.now() - t0 } : null); };
    const onRes = (r) => { for (const a of r.answers) if (a.type === 'A' && a.name.toLowerCase() === name) return done(a.data); };
    const t = setTimeout(() => done(null), timeout);
    iosMdns.on('response', onRes);
    iosMdns.query({ questions: [{ name, type: 'A' }] });
  });
}
function resolveOneShot(name, timeout = 2000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const t0 = performance.now();
    const t = setTimeout(() => { sock.close(); resolve(null); }, timeout);
    sock.on('message', (buf) => {
      try {
        const a = dnsPacket.decode(buf).answers.find((x) => x.type === 'A' && x.name.toLowerCase() === name);
        if (a) { clearTimeout(t); sock.close(); resolve({ ip: a.data, ms: performance.now() - t0 }); }
      } catch {}
    });
    sock.bind(0, () => sock.send(dnsPacket.encode({ id: 7, questions: [{ name, type: 'A' }] }), 5353, '224.0.0.251'));
  });
}

// ---------- 連線（和 App 一樣：驗證憑證、帶配對碼、等 hello）----------
function connectOnce(host, { ip, tok = token(), useCA = true, timeout = 3000 } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const opts = { handshakeTimeout: timeout };
    if (useCA) opts.ca = ca();
    if (ip) opts.lookup = (h, o, cb) => (o && o.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4));
    const ws = new WebSocket(`wss://${host}:${PORT}/ws?t=${tok}`, opts);
    const t = setTimeout(() => { ws.terminate(); resolve({ ok: false, err: 'timeout' }); }, timeout);
    ws.on('message', (m) => {
      if (String(m).startsWith('hello')) { clearTimeout(t); resolve({ ok: true, ws, ms: performance.now() - t0, hello: String(m) }); }
    });
    ws.on('close', (code) => { clearTimeout(t); resolve({ ok: false, err: 'closed ' + code }); });
    ws.on('error', (e) => { clearTimeout(t); resolve({ ok: false, err: e.code || e.message }); });
  });
}

// App 的完整連線流程：先固定名稱，連不上再換記住的 IP；一輪都失敗就退避重試
async function appConnect(candidates, { maxMs = 30000 } = {}) {
  const t0 = performance.now();
  let attempt = 0, retry = 0;
  while (performance.now() - t0 < maxMs) {
    const c = candidates[attempt % candidates.length];
    let r;
    if (c.endsWith('.local')) {
      const res = await resolveIOS(c, 1500);
      r = res ? await connectOnce(c, { ip: res.ip }) : { ok: false, err: 'mdns' };
    } else r = await connectOnce(c);
    if (r.ok) return { ...r, totalMs: performance.now() - t0, attempts: attempt + 1 };
    attempt++;
    const wrapped = attempt % candidates.length === 0;
    await sleep(wrapped ? Math.min(4000, 500 * ++retry) : 100);
  }
  return { ok: false, totalMs: performance.now() - t0 };
}

// =====================================================================
async function main() {
  console.log('啟動伺服器（測試模式）…');
  await startServer();
  await sleep(1500);
  const lanIP = (await info()).ips[0];
  console.log('電腦 IP：', lanIP, '\n');

  // 1. mDNS 名稱解析
  {
    const ios = [], one = [];
    let okI = 0, okO = 0, wrong = 0;
    for (let i = 0; i < 50; i++) {
      const a = await resolveIOS(NAME); if (a) { okI++; ios.push(a.ms); if (a.ip !== lanIP) wrong++; }
      const b = await resolveOneShot(NAME); if (b) { okO++; one.push(b.ms); }
      await sleep(30);
    }
    // 模擬不同網段的 iPhone 來問，檢查回答的 IP 是不是 iPhone 連得到的那張網卡
    const ifaces = Object.values(os.networkInterfaces()).flat()
      .filter((a) => a && a.family === 'IPv4' && !a.internal)
      .map((a) => ({ address: a.address, netmask: a.netmask }));
    const ordered = [...ifaces].sort((a, b) => (a.address === lanIP ? -1 : b.address === lanIP ? 1 : 0));
    // 255.255.255.255 的網卡（VPN、Tailscale）是點對點連線，不會有 iPhone 在「同網段」，也不傳 Bonjour，不列入檢查
    const subnetChecks = ordered.filter((i) => i.netmask !== '255.255.255.255').map((i) => {
      const fakePhone = i.address.split('.').slice(0, 3).join('.') + '.' + (Number(i.address.split('.')[3]) === 77 ? 78 : 77);
      const got = pickAddress(ordered, fakePhone);
      return { iPhone: fakePhone, 回答: got, 正確: got === i.address };
    });
    report['1. 名稱解析 iphone-pointer.local'] = {
      'iOS 式多播查詢成功': pct(okI, 50), '延遲 ms': stats(ios),
      '單次查詢成功': pct(okO, 50), '單次延遲 ms': stats(one),
      '本機查詢回答的不是主要網卡 IP': wrong,
      '不同網段 iPhone 拿到正確 IP': pct(subnetChecks.filter((c) => c.正確).length, subnetChecks.length),
      細節: subnetChecks,
    };
    console.log('1. 名稱解析', report['1. 名稱解析 iphone-pointer.local']);
  }

  // 2. 冷啟動連線（解析名稱 → HTTPS 憑證驗證 → WebSocket → hello），100 次
  {
    const times = []; let ok = 0; const errs = {};
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      const res = await resolveIOS(NAME, 1500);
      const r = res ? await connectOnce(NAME, { ip: res.ip }) : { ok: false, err: 'mdns' };
      if (r.ok) { ok++; times.push(performance.now() - t0); r.ws.close(); } else errs[r.err] = (errs[r.err] || 0) + 1;
      await sleep(50);
    }
    report['2. 開啟 App 到連上（100 次）'] = { 成功率: pct(ok, 100), '耗時 ms': stats(times), 失敗原因: errs };
    console.log('2. 冷啟動連線', report['2. 開啟 App 到連上（100 次）']);
  }

  // 3. 三支手機同時持續操作（60Hz 游標資料 + 按住雷射 + 每秒量來回延遲）
  {
    console.log(`3. 串流測試 ${STREAM_SECONDS} 秒…`);
    const before = (await info()).cmds || {};
    const phones = [];
    for (let i = 0; i < 3; i++) {
      const res = await resolveIOS(NAME, 1500);
      const r = res ? await connectOnce(NAME, { ip: res.ip }) : { ok: false };
      if (!r.ok) throw new Error('串流測試無法連線（名稱解析失敗）');
      phones.push({ ws: r.ws, sent: 0, rtt: [], lost: 0, pending: new Map(), drops: 0 });
    }
    for (const p of phones) {
      p.ws.on('message', (m) => {
        const [k, id] = String(m).split(' ');
        if (k === 'pong' && p.pending.has(id)) { p.rtt.push(performance.now() - p.pending.get(id)); p.pending.delete(id); }
      });
      p.ws.on('close', () => p.drops++);
    }
    const t0 = performance.now();
    let tick = 0;
    let laserChecks = 0, laserOk = 0;
    while (performance.now() - t0 < STREAM_SECONDS * 1000) {
      tick++;
      const holding = tick % 240 < 180; // 按住 3 秒、放開 1 秒
      for (const p of phones) {
        if (p.ws.readyState !== 1) continue;
        p.ws.send(tick % 2 ? 'm 1.00 -1.00' : 'm -1.00 1.00'); p.sent++;
        if (tick % 30 === 0) p.ws.send(holding ? 'L 1' : 'L 0');
        if (tick % 60 === 0) { const id = String(tick); p.pending.set(id, performance.now()); p.ws.send('ping ' + id); }
      }
      if (tick % 240 === 120) { laserChecks++; if ((await info()).laserOn) laserOk++; }
      await sleep(16);
    }
    await sleep(500);
    const after = (await info()).cmds || {};
    const sent = phones.reduce((s, p) => s + p.sent, 0);
    const got = (after.m || 0) - (before.m || 0);
    const rtts = phones.flatMap((p) => p.rtt);
    const pings = phones.reduce((s, p) => s + p.rtt.length + p.pending.size, 0);
    report['3. 三支手機連續操作'] = {
      秒數: STREAM_SECONDS,
      '游標指令送達': pct(got, sent),
      '來回延遲 ms': stats(rtts),
      '延遲回覆成功': pct(rtts.length, pings),
      '按住時電腦端雷射有亮': pct(laserOk, laserChecks),
      '意外斷線次數': phones.reduce((s, p) => s + p.drops, 0),
    };
    for (const p of phones) p.ws.close();
    console.log(report['3. 三支手機連續操作']);
  }

  // 4. 雷射安全：手機按著雷射時突然斷網／當機
  {
    const res = await resolveIOS(NAME, 1500);
    const r = await connectOnce(NAME, { ip: res.ip });
    r.ws.send('L 1');
    await sleep(400);
    const onBefore = (await info()).laserOn;
    // 模擬當機：不再送任何資料，也不回應心跳（暫停讀取 socket）
    r.ws._socket.pause();
    const t0 = performance.now();
    let offAt = null, droppedAt = null;
    while (performance.now() - t0 < 15000 && (offAt === null || droppedAt === null)) {
      const i = await info();
      if (offAt === null && !i.laserOn) offAt = performance.now() - t0;
      if (droppedAt === null && i.phones === 0) droppedAt = performance.now() - t0;
      await sleep(100);
    }
    r.ws.terminate();
    report['4. 按著雷射時手機斷網'] = {
      '斷網前雷射有亮': onBefore,
      '雷射自動熄滅 ms': offAt === null ? '未熄滅！' : Math.round(offAt),
      '電腦偵測到手機離線 ms': droppedAt === null ? '超過 15 秒' : Math.round(droppedAt),
    };
    console.log('4.', report['4. 按著雷射時手機斷網']);
  }

  // 5. 電腦端程式重開，App 自動重連（5 次）
  {
    const results = []; let ok = 0;
    for (let i = 0; i < 5; i++) {
      const first = await appConnect([NAME, lanIP]);
      let closed = false;
      first.ws.on('close', () => { closed = true; });
      await killServer();
      const down = 1000 + i * 1000; // 停 1~5 秒
      await sleep(down);
      const readyAt = await startServer();
      while (!closed) await sleep(20);
      // App 收到斷線後的重連流程
      const r = await appConnect([NAME, lanIP], { maxMs: 30000 });
      if (r.ok) { ok++; results.push(performance.now() - readyAt); r.ws.close(); }
    }
    report['5. 電腦程式重開後自動重連'] = { 成功率: pct(ok, 5), '伺服器就緒後到重新連上 ms': stats(results) };
    console.log('5.', report['5. 電腦程式重開後自動重連']);
  }

  // 6. Wi‑Fi 擋住 Bonjour：名稱解析不到，改用記住的 IP
  {
    const times = []; let ok = 0;
    for (let i = 0; i < 10; i++) {
      const r = await appConnect(['blocked-name.local', lanIP], { maxMs: 15000 });
      if (r.ok) { ok++; times.push(r.totalMs); r.ws.close(); }
    }
    report['6. Bonjour 被擋時改用 IP'] = { 成功率: pct(ok, 10), '連上耗時 ms': stats(times) };
    console.log('6.', report['6. Bonjour 被擋時改用 IP']);
  }

  // 7. 安全：錯誤配對碼、未信任憑證都要被拒絕
  {
    const res = await resolveIOS(NAME, 1500);
    const bad = await connectOnce(NAME, { ip: res.ip, tok: 'wrongtoken' });
    const noCA = await connectOnce(NAME, { ip: res.ip, useCA: false });
    report['7. 安全檢查'] = {
      錯誤配對碼被拒: !bad.ok ? `是（${bad.err}）` : '否！',
      未信任憑證被拒: !noCA.ok ? `是（${noCA.err}）` : '否！',
    };
    console.log('7.', report['7. 安全檢查']);
  }

  await killServer();
  iosMdns.destroy();
  fs.writeFileSync(path.join(ROOT, 'simulation-report.json'), JSON.stringify(report, null, 2));
  console.log('\n報告已存到 simulation-report.json');
  process.exit(0);
}

main().catch(async (e) => { console.error('測試失敗：', e); await killServer(); process.exit(1); });
