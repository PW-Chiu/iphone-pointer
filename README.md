# iPhone 投影筆

把 iPhone 變成簡報遙控器和雷射筆。不用裝 App：用 Safari 開網頁，再加入主畫面，就是全螢幕的遙控器。

畫面上只有三個按鈕：**上一頁**、**下一頁**、中間的**雷射圓鈕**。
按住圓鈕、對著螢幕在空中揮動手機，電腦螢幕上會出現雷射光點並跟著移動，放開就消失。

## 需要什麼

- Windows 電腦，裝好 [Node.js](https://nodejs.org/)（選 LTS 版，一路按下一步即可）
- iPhone，和電腦連同一個 Wi‑Fi

## 電腦端

1. 到 [Releases](https://github.com/PW-Chiu/iphone-pointer/releases) 下載最新版的 **Source code (zip)**，解壓縮到任何資料夾。
2. 雙擊資料夾裡的 **`start.bat`**。第一次會自動安裝需要的套件，並為這台電腦產生專屬的憑證。

（熟悉指令的話，也可以在資料夾裡執行 `npm install`，再執行 `npm start`。）

電腦會打開配對頁 `http://localhost:3001/`，上面有 QR 碼。
第一次執行時 Windows 防火牆會詢問，請勾 **私人網路** 並允許。

## 手機端安裝（只需要做一次）

1. 手機和電腦連同一個 Wi‑Fi，用 iPhone 相機掃描配對頁上的 QR 碼（「第一次安裝」）。
2. 在打開的安裝頁點 **下載憑證**，出現提示選 **允許**。
3. 打開 **設定** App → 最上方 **已下載描述檔** → **安裝**（輸入手機密碼）。
4. **設定 → 一般 → 關於本機 → 憑證信任設定**，打開 **iPhone Pointer Local CA**。
   回到安裝頁，第 1 步會自動變成 ✓。
5. 點 **開啟遙控器**，再點 Safari 的 **分享 → 加入主畫面**。
6. 之後從主畫面的「投影筆」圖示開啟，第一次點一下中間的圓鈕，允許 **動作與方向** 權限。

之後每次使用：電腦執行 `npm start`，iPhone 從主畫面開「投影筆」即可。

### 為什麼要信任憑證？

iOS 只在 HTTPS 下開放陀螺儀，主畫面 App 也不接受「仍要前往」的未信任憑證。
所以程式會在 `data/` 建立一個本機 CA。這個 CA 加了 Name Constraints，只能簽發私有 IP（192.168.x.x、10.x.x.x 等）與 `*.local` 的憑證，
就算 `data/ca-key.pem` 外洩也無法拿來偽造任何公開網站。不想用時，到 iPhone **設定 → 一般 → VPN 與裝置管理** 刪除描述檔即可。

## 操作

| 手機 | 電腦 |
| --- | --- |
| 上一頁 / 下一頁 | ← / → 鍵（PowerPoint、Google 簡報、PDF 都適用） |
| 按住圓鈕並揮動 | 雷射光點出現並跟著移動，放開消失 |
| 右上角齒輪 | 開啟設定：靈敏度、反轉方向、光點大小與顏色、是否隱藏滑鼠箭頭 |
| 點左上角的電腦名稱 | 選擇要控制哪一台電腦、新增電腦 |

連線燈：綠色＝已連線，黃色＝連線中，紅色閃爍＝斷線（會自動重連）。

## 好幾台電腦

同一個網路上有兩台以上的電腦都在跑這個程式時，手機可以選擇要控制哪一台：

1. 每台電腦的配對頁（`http://localhost:3001/`）可以設定 **電腦名稱**，例如「會議室電腦」。預設是 Windows 的電腦名稱。
2. 第一台照上面的「手機端安裝」設定。
3. 第二台以後：
   - 用 iPhone 的 Safari 掃描那台電腦配對頁上的「第一次安裝」QR 碼，照步驟**信任它的憑證**（每台電腦的憑證都不一樣）。不用再加入主畫面。
   - 打開主畫面的「投影筆」App，點左上角的電腦名稱 → **新增電腦**，輸入那台電腦配對頁上顯示的 **配對碼**。
4. 之後點左上角的電腦名稱，就能在清單裡切換，清單會顯示每台電腦是否在線上。

主畫面 App 和 Safari 的資料是分開的，所以第二台以後的電腦要在 App 裡輸入配對碼，不能只靠掃 QR 碼加入。

光點偏離手機方向時：放開圓鈕，把手機對準光點，再重新按住（和羅技 Spotlight 一樣）。

## 注意

- 配對碼存在 `data/token.txt`，重開電腦不會變，主畫面 App 可以一直用。刪掉這個檔案就會產生新配對碼（手機需重新加入主畫面）。
- **換 Wi‑Fi 不用重裝**：App 的網址固定是 `https://iphone-pointer.local:3443`。電腦用 mDNS（Bonjour）廣播這個名稱，
  不管在哪個網路，名稱都會指向電腦當下的 IP；電腦換網路時程式會自動更新，不用重開。
  - 少數公共 Wi‑Fi 會擋 Bonjour：App 畫面存在手機上（Service Worker），會自動改用之前記住的電腦 IP；
    第一次到這種網路，點右上角齒輪 → 在「電腦位址」填配對頁顯示的 IP。
  - 有「用戶端隔離」的 Wi‑Fi（飯店、部分校園網路）手機根本連不到電腦，這時請改用 iPhone 個人熱點，讓電腦連手機的熱點。
  - 每台電腦另外還有一個專屬名稱（例如 `iphone-pointer-3fa2c1d0.local`），同一個網路有好幾台電腦時，App 用它找到你選的那台。
- iOS 主畫面 App 仍會顯示最上方的時間與電池列，這是 iOS 的限制。
- 雷射光點是程式畫在最上層的透明視窗，任何程式都看得到。若程式被強制關閉、滑鼠箭頭沒出現，重新執行 `npm start` 就會恢復。
- 目前只支援 Windows 電腦。

## 架構

- `server.js`：HTTPS 遙控器 + WebSocket；HTTP 安裝頁、CA 下載（區網）與配對頁（只限本機）。
- `src/certs.js`：本機 CA 與伺服器憑證。
- `src/controller.js` + `src/pointer.ps1`：常駐 PowerShell，透過 Win32 API 移動游標、送按鍵、畫雷射光點。
- `public/phone.*`：手機遙控器；`public/setup.html`：手機安裝引導；`public/host.html`：電腦配對頁。
- `src/mdns.js`：在區網廣播固定名稱 `iphone-pointer.local`。
- `public/sw.js`：讓 App 畫面離線也能開啟。
- `public/demo.html`：模擬畫面（iPhone 遙控器＋投影幕），`npm start` 後在電腦開 `http://localhost:3001/demo.html`，加 `?auto=1` 自動播放示範。
- `tools/make-icons.js`：產生主畫面圖示。
- `tools/simulate-iphone.mjs`：模擬 iPhone 連線，測試穩定性與成功率（先關掉 `npm start` 再執行，結果存在 `simulation-report.json`）。

### 穩定性設計

- 按住雷射時，手機每 0.5 秒送一次心跳；電腦 1.5 秒沒收到就自動熄滅光點，手機斷網或 App 被切走也不會讓光點卡在螢幕上。
- 電腦每 5 秒確認手機還在，沒回應就斷開；App 斷線後會自動重連（固定名稱 → 記住的 IP → 退避重試）。

環境變數：`PORT`（預設 3443）、`HOST_PORT`（預設 3001）、`TOKEN`（指定配對碼）、`NO_OPEN=1`（不自動開配對頁）、
`PTR_NAME`（固定名稱，預設 `iphone-pointer`）、`PTR_DRY_RUN=1`（測試模式，不動滑鼠鍵盤）。

## 不開視窗、在背景執行

| 檔案 | 作用 |
|---|---|
| `start.bat` | 有視窗的啟動方式，會打開配對頁（第一次安裝手機時用） |
| `start-background.vbs` | 在背景啟動，沒有任何視窗；紀錄寫在 `data\server.log` |
| `stop.bat` | 關閉背景執行中的伺服器 |
| `autostart-on.bat` | 設定開機登入後自動在背景啟動（並且馬上啟動一次） |
| `autostart-off.bat` | 取消開機自動啟動 |

已經在執行時再啟動一次，不會開第二份，只會打開配對頁。

## 陀螺儀軸向

iPhone Safari 的 `rotationRate` 和規格不同（alpha=x、beta=y、gamma=z），程式會自動判斷 iPhone 並換算。
若方向仍錯亂，可在瀏覽器的 `localStorage.ptrCfg` 設定 `axes: "std"` 或 `"ios"` 強制指定。

## USB 接收器版（電腦不用裝軟體）

用一片 ESP32-S3 小板子做成像羅技簡報筆那樣的 USB 接收器，插上任何電腦就能用。做法見 [firmware/README.md](firmware/README.md)。
