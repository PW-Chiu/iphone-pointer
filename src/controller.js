// 啟動常駐的 PowerShell 程序來控制 Windows 滑鼠與鍵盤，並把白名單內的指令轉送過去。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 手機端送來的按鍵名稱 → [虛擬鍵碼, ...修飾鍵]
export const KEYS = {
  next: [39],            // →
  prev: [37],            // ←
  start: [116],          // F5 從頭放映
  startHere: [116, 16],  // Shift+F5 從目前投影片放映
  end: [27],             // Esc
  black: [66],           // B 黑屏
  white: [87],           // W 白屏
  pen: [80, 17],         // Ctrl+P 畫筆（PowerPoint 放映中）
  arrow: [65, 17],       // Ctrl+A 回到一般游標
  erase: [69],           // E 清除墨跡
};

export function createController({ log = console.log } = {}) {
  // 測試模式（PTR_DRY_RUN=1）或非 Windows：不動滑鼠鍵盤，只統計收到的指令
  if (process.platform !== 'win32' || process.env.PTR_DRY_RUN) {
    log('[控制器] 測試模式：不會真的移動滑鼠或按鍵。');
    const stats = {};
    return {
      stats,
      send: (cmd) => { const k = cmd.split(' ')[0]; stats[k] = (stats[k] || 0) + 1; },
      ready: Promise.resolve(),
      stop: async () => {},
    };
  }

  let proc;
  let stopped = false;
  let resolveReady;
  const ready = new Promise((r) => (resolveReady = r));

  function start() {
    proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'pointer.ps1')],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      for (const line of d.split(/\r?\n/)) {
        if (!line) continue;
        if (line === 'ready') { log('[控制器] 已就緒'); resolveReady(); }
        else log('[控制器]', line);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => log('[控制器錯誤]', d.trim()));
    proc.on('exit', (code) => {
      if (stopped) return;
      log(`[控制器] 程序結束（${code}），1 秒後重新啟動`);
      setTimeout(start, 1000);
    });
  }
  start();

  return {
    ready,
    send(cmd) {
      if (proc && proc.stdin.writable) proc.stdin.write(cmd + '\n');
    },
    // 正常結束：讓 PowerShell 自己收尾（還原系統游標、放開滑鼠鍵），逾時才強制結束
    stop() {
      if (stopped || !proc) return Promise.resolve();
      stopped = true;
      return new Promise((resolve) => {
        const t = setTimeout(() => { proc.kill(); resolve(); }, 1500);
        proc.once('exit', () => { clearTimeout(t); resolve(); });
        try { proc.stdin.end('L 0\nu\nq\n'); } catch { proc.kill(); }
      });
    },
  };
}
