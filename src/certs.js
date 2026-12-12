// 本機憑證：建立一個「只能簽發區網位址」的本機 CA，再用它簽發伺服器憑證。
// iPhone 安裝並信任這個 CA 一次後，Safari 與主畫面 App 都不會再出現憑證警告。
// CA 加了 Name Constraints，只允許私有 IP 與 localhost / *.local，
// 就算 CA 私鑰外洩，也無法拿來偽造任何公開網站。
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto, randomBytes } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { AsnConvert } from '@peculiar/asn1-schema';
import { NameConstraints, GeneralSubtrees, GeneralSubtree, GeneralName, id_ce_nameConstraints } from '@peculiar/asn1-x509';

x509.cryptoProvider.set(webcrypto);

const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', publicExponent: new Uint8Array([1, 0, 1]), modulusLength: 2048 };
const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8'];
const PRIVATE_DNS = ['localhost', 'local'];

const serial = () => randomBytes(8).toString('hex').replace(/^[89a-f]/, '1');
const addDays = (d) => new Date(Date.now() + d * 86400000);

function nameConstraintsExtension() {
  const permitted = new GeneralSubtrees([
    ...PRIVATE_RANGES.map((ip) => new GeneralSubtree({ base: new GeneralName({ iPAddress: ip }) })),
    ...PRIVATE_DNS.map((dns) => new GeneralSubtree({ base: new GeneralName({ dNSName: dns }) })),
  ]);
  const der = AsnConvert.serialize(new NameConstraints({ permittedSubtrees: permitted }));
  return new x509.Extension(id_ce_nameConstraints, true, der);
}

async function exportKey(key) {
  const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', key);
  return x509.PemConverter.encode(pkcs8, 'PRIVATE KEY');
}
async function importKey(pem) {
  const der = x509.PemConverter.decode(pem)[0];
  return webcrypto.subtle.importKey('pkcs8', der, ALG, true, ['sign']);
}

async function createCA() {
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    name: 'CN=iPhone Pointer Local CA, O=iPhone Pointer',
    notBefore: addDays(-1),
    notAfter: addDays(3650),
    keys,
    signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      nameConstraintsExtension(),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { cert: cert.toString('pem'), key: await exportKey(keys.privateKey) };
}

async function createServerCert(ca, hosts) {
  const caCert = new x509.X509Certificate(ca.cert);
  const caKey = await importKey(ca.key);
  const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const altNames = hosts.map((h) => (/^[\d.]+$/.test(h) ? { type: 'ip', value: h } : { type: 'dns', value: h }));
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: `CN=${hosts[0]}`,
    issuer: caCert.subject,
    notBefore: addDays(-1),
    notAfter: addDays(397), // Apple 規定伺服器憑證效期不超過 398 天
    publicKey: keys.publicKey,
    signingKey: caKey,
    signingAlgorithm: ALG,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.keyEncipherment, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension(altNames),
      await x509.AuthorityKeyIdentifierExtension.create(caCert),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  return { cert: cert.toString('pem'), key: await exportKey(keys.privateKey) };
}

/**
 * 讀取或建立 CA 與伺服器憑證。CA 永久保存（iPhone 只需信任一次）；
 * 伺服器憑證在 IP 改變或快到期時自動重簽。
 */
export async function loadCerts(dir, hosts) {
  fs.mkdirSync(dir, { recursive: true });
  const f = (n) => path.join(dir, n);
  const read = (n) => { try { return fs.readFileSync(f(n), 'utf8'); } catch { return null; } };

  let ca = { cert: read('ca.pem'), key: read('ca-key.pem') };
  if (!ca.cert || !ca.key) {
    ca = await createCA();
    fs.writeFileSync(f('ca.pem'), ca.cert);
    fs.writeFileSync(f('ca-key.pem'), ca.key);
    fs.rmSync(f('server.pem'), { force: true });
  }

  let server = { cert: read('server.pem'), key: read('server-key.pem') };
  let ok = false;
  if (server.cert && server.key) {
    try {
      const c = new x509.X509Certificate(server.cert);
      const san = c.getExtension(x509.SubjectAlternativeNameExtension);
      const names = (san?.names.items || []).map((n) => n.value);
      ok = hosts.every((h) => names.includes(h)) && c.notAfter > addDays(30);
    } catch {}
  }
  if (!ok) {
    server = await createServerCert(ca, hosts);
    fs.writeFileSync(f('server.pem'), server.cert);
    fs.writeFileSync(f('server-key.pem'), server.key);
  }

  const caDer = Buffer.from(new x509.X509Certificate(ca.cert).rawData);
  const chain = [server.cert, ca.cert].map((p) => p.trim()).join('\n') + '\n';
  return { key: server.key, cert: chain, caPem: ca.cert, caDer };
}
