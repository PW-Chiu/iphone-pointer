// 產生 USB 接收器韌體需要的兩個檔案：
//   firmware/pointer-dongle/cert.h       接收器的 HTTPS 憑證（用本機 CA 簽發，iPhone 已經信任這個 CA）
//   firmware/pointer-dongle/web_files.h  手機遙控器網頁（壓縮後內嵌在韌體裡）
//
// 用法：node tools/build-dongle.js
// 憑證會存在 data/dongle.pem，重複執行不會換新，快到期（剩 60 天內）才重簽。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { webcrypto, randomBytes } from 'node:crypto';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto);

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'public');
const OUT = path.join(ROOT, 'firmware', 'pointer-dongle');
const DONGLE_IP = '192.168.4.1';
// iOS 對「使用者自己安裝的 CA」簽的憑證，上限是 825 天
const VALID_DAYS = 820;

const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const EC = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const addDays = (d) => new Date(Date.now() + d * 86400000);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

async function dongleCert() {
  const caPem = read(path.join(DATA, 'ca.pem'));
  const caKeyPem = read(path.join(DATA, 'ca-key.pem'));
  if (!caPem || !caKeyPem) {
    throw new Error('找不到 data/ca.pem。先在這台電腦執行一次 start.bat，讓它建立本機 CA（也就是 iPhone 已經安裝的那個）。');
  }
  const certFile = path.join(DATA, 'dongle.pem');
  const keyFile = path.join(DATA, 'dongle-key.pem');
  const oldCert = read(certFile), oldKey = read(keyFile);
  if (oldCert && oldKey) {
    const c = new x509.X509Certificate(oldCert);
    if (c.notAfter > addDays(60)) return { cert: oldCert, key: oldKey, expires: c.notAfter };
  }

  const caCert = new x509.X509Certificate(caPem);
  const caKey = await webcrypto.subtle.importKey('pkcs8', x509.PemConverter.decode(caKeyPem)[0], RSA, false, ['sign']);
  // 接收器用 ECDSA 金鑰：ESP32 上握手比 RSA 快很多
  const keys = await webcrypto.subtle.generateKey(EC, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: randomBytes(8).toString('hex').replace(/^[89a-f]/, '1'),
    subject: `CN=${DONGLE_IP}`,
    issuer: caCert.subject,
    notBefore: addDays(-1),
    notAfter: addDays(VALID_DAYS),
    publicKey: keys.publicKey,
    signingKey: caKey,
    signingAlgorithm: RSA,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: 'ip', value: DONGLE_IP }]),
      await x509.AuthorityKeyIdentifierExtension.create(caCert),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
  const out = { cert: cert.toString('pem'), key: x509.PemConverter.encode(pkcs8, 'PRIVATE KEY'), expires: cert.notAfter };
  fs.writeFileSync(certFile, out.cert);
  fs.writeFileSync(keyFile, out.key);
  return out;
}

const cString = (s) => s.trim().split('\n').map((l) => `"${l}\\n"`).join('\n');

function bytes(buf) {
  const lines = [];
  for (let i = 0; i < buf.length; i += 20) lines.push('  ' + [...buf.subarray(i, i + 20)].map((b) => '0x' + b.toString(16).padStart(2, '0')).join(','));
  return lines.join(',\n');
}

// 接收器版的網頁：同一份 phone.html / phone.js，只是多一個旗標，換成接收器模式
function webFiles() {
  const html = read(path.join(PUBLIC, 'phone.html'))
    .replace('<script src="phone.js">', '<script>window.PTR_DONGLE = true;</script>\n  <script src="phone.js">')
    .replace('<meta name="apple-mobile-web-app-title" content="投影筆">', '<meta name="apple-mobile-web-app-title" content="投影筆 USB">');
  const manifest = read(path.join(PUBLIC, 'manifest.webmanifest'))
    .replace('"name": "iPhone 投影筆"', '"name": "iPhone 投影筆（USB 接收器）"')
    .replace('"short_name": "投影筆"', '"short_name": "投影筆 USB"');
  const list = [
    ['/phone.html', 'text/html; charset=utf-8', Buffer.from(html)],
    ['/phone.css', 'text/css; charset=utf-8', fs.readFileSync(path.join(PUBLIC, 'phone.css'))],
    ['/phone.js', 'text/javascript; charset=utf-8', fs.readFileSync(path.join(PUBLIC, 'phone.js'))],
    ['/sw.js', 'text/javascript; charset=utf-8', fs.readFileSync(path.join(PUBLIC, 'sw.js'))],
    ['/manifest.webmanifest', 'application/manifest+json', Buffer.from(manifest)],
    ['/icons/icon-180.png', 'image/png', fs.readFileSync(path.join(PUBLIC, 'icons', 'icon-180.png'))],
    ['/icons/icon-192.png', 'image/png', fs.readFileSync(path.join(PUBLIC, 'icons', 'icon-192.png'))],
    ['/icons/icon-512.png', 'image/png', fs.readFileSync(path.join(PUBLIC, 'icons', 'icon-512.png'))],
  ];
  let total = 0;
  const arrays = list.map(([p, , data], i) => {
    const gz = zlib.gzipSync(data, { level: 9 });
    total += gz.length;
    return `static const uint8_t WF_${i}[] = {\n${bytes(gz)}\n};`;
  });
  const table = list.map(([p, type], i) => `  { "${p}", "${type}", WF_${i}, sizeof(WF_${i}) },`).join('\n');
  const h = `// 由 tools/build-dongle.js 產生，不要手動修改。\n#pragma once\n#include <stdint.h>\n#include <stddef.h>\n\n` +
    `struct WebFile { const char *path; const char *type; const uint8_t *data; size_t len; };\n\n` +
    arrays.join('\n\n') + `\n\nstatic const WebFile WEB_FILES[] = {\n${table}\n};\n` +
    `static const size_t WEB_FILE_COUNT = sizeof(WEB_FILES) / sizeof(WEB_FILES[0]);\n`;
  fs.writeFileSync(path.join(OUT, 'web_files.h'), h);
  return { count: list.length, total };
}

const c = await dongleCert();
const exp = c.expires.toISOString().slice(0, 10);
fs.writeFileSync(path.join(OUT, 'cert.h'),
  `// 由 tools/build-dongle.js 產生，不要手動修改。\n#pragma once\n\n` +
  `#define CERT_EXPIRES "${exp}"\n\n` +
  `static const char SERVER_CERT[] =\n${cString(c.cert)};\n\n` +
  `static const char SERVER_KEY[] =\n${cString(c.key)};\n`);
const w = webFiles();
console.log(`憑證：${DONGLE_IP}，到期 ${exp}`);
console.log(`網頁：${w.count} 個檔案，壓縮後 ${(w.total / 1024).toFixed(1)} KB`);
console.log(`已寫入 ${path.relative(ROOT, OUT)}\\cert.h 與 web_files.h`);
