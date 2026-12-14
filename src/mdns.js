// 用 mDNS（Bonjour）在區網廣播一個固定名稱，例如 iphone-pointer.local。
// iPhone 內建支援 .local 名稱，所以主畫面 App 永遠開同一個網址，
// 換到哪個 Wi‑Fi，這個名稱都會指向電腦當下的 IP。
import makeMdns from 'multicast-dns';

const toInt = (ip) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
const sameSubnet = (a, b, mask) => ((toInt(a) & toInt(mask)) >>> 0) === ((toInt(b) & toInt(mask)) >>> 0);

/**
 * 這個查詢該回答哪個 IP？
 *  - 問的人在某張網卡的網段裡 → 回那張網卡的 IP（例如 iPhone 在 Wi‑Fi 網段，就回 Wi‑Fi 的 IP）
 *  - 本機自己查詢、或都不符合（例如跨網段）→ 回主要網卡的 IP
 */
export function pickAddress(ifaces, from) {
  if (!ifaces.length) return null;
  if (ifaces.some((i) => i.address === from)) return ifaces[0].address;
  const match = ifaces.find((i) => i.netmask && sameSubnet(i.address, from, i.netmask));
  return (match || ifaces[0]).address;
}

/**
 * @param {string|string[]} name  例如 'iphone-pointer.local'；可以給多個名稱
 *   （共用名稱 + 這台電腦專屬的名稱，同一個網路有兩台電腦時手機才分得出來）
 * @param {() => {address: string, netmask: string}[]} getInterfaces 目前的區網介面
 */
export function startMdns(name, getInterfaces, log = console.log) {
  const names = [].concat(name);
  const lnames = names.map((n) => n.toLowerCase());
  let instances = [];
  let current = '';

  let ifaceList = [];
  const responderFor = (from) => pickAddress(ifaceList, from);

  // 每張網卡各開一個 socket，回答「自己這張網卡的 IP」，避免回錯網段
  function open(ifaces) {
    ifaceList = ifaces;
    for (const m of instances) try { m.destroy(); } catch {}
    instances = [];
    for (const { address } of ifaces) {
      let m;
      try {
        // loopback 開著：同一台電腦上的程式（例如連線測試）也收得到回覆
        m = makeMdns({ interface: address, reuseAddr: true, loopback: true });
      } catch (err) {
        log(`[mDNS] ${address} 無法啟動：${err.message}`);
        continue;
      }
      m.on('error', (err) => log(`[mDNS] ${address}：${err.message}`));
      m.on('query', (packet, rinfo) => {
        const asked = names.filter((n, i) => (packet.questions || []).some(
          (q) => q.name && q.name.toLowerCase() === lnames[i] && (q.type === 'A' || q.type === 'ANY')
        ));
        if (!asked.length) return;
        // 收到查詢的網卡負責回覆，但回答的是「問的人那個網段」的 IP
        const data = responderFor(rinfo.address);
        const answer = { answers: asked.map((n) => ({ name: n, type: 'A', ttl: 120, flush: true, data })) };
        // 一次性查詢（來源埠不是 5353）要直接回給對方；一般查詢用多播回覆
        if (rinfo.port !== 5353) m.respond(answer, { port: rinfo.port, address: rinfo.address });
        else m.respond(answer);
      });
      // 啟動時主動宣告一次（從各自的網卡送出），讓 iPhone 的快取更新到新 IP
      m.respond({ answers: names.map((n) => ({ name: n, type: 'A', ttl: 120, flush: true, data: address })) });
      instances.push(m);
    }
  }

  function refresh() {
    const ifaces = getInterfaces();
    const key = ifaces.map((i) => i.address).sort().join(',');
    if (key === current) return false;
    current = key;
    open(ifaces);
    log(`[mDNS] ${names.join('、')} → ${ifaces.map((i) => i.address).join(', ') || '（沒有網路）'}`);
    return true;
  }

  refresh();
  return {
    refresh,
    stop() { for (const m of instances) try { m.destroy(); } catch {} },
  };
}
