# USB 接收器版（電腦完全不用裝軟體）

把一片拇指大小的 ESP32-S3 開發板做成「簡報筆接收器」，原理和羅技簡報筆一樣：

- 插在電腦上，電腦只看到 **一個 USB 鍵盤加一個滑鼠**，Windows、Mac 都是插上就能用，不用裝軟體、不用驅動、不用管理員權限。
- 接收器自己發出 Wi‑Fi，iPhone 直接連它，**不需要場地網路**。
- 手機畫面和原本的 App 一樣，只是換了一個網址。

## 和電腦版有什麼不同

| | 電腦版（現在用的） | USB 接收器版 |
|---|---|---|
| 電腦要裝東西 | 要（Node.js + 伺服器） | 不用 |
| 場地網路 | 手機和電腦要在同一個 Wi‑Fi | 不需要 |
| 雷射光點 | 自己畫的光點，可以調大小顏色，任何畫面都能用 | 用簡報軟體內建的雷射筆（PowerPoint、Google 簡報），**只有投影播放中才有** |
| 翻頁 | 有 | 有（Page Up／Page Down，幾乎所有簡報軟體和 PDF 都通用） |

光點的差別是一定會有的：不裝軟體，就沒辦法在螢幕上畫東西，只能借用簡報軟體自己的雷射筆。

## 1. 要買什麼（越小越好）

晶片一定要是 **ESP32-S3**（或 ESP32-S2）。一般 ESP32、ESP32-C3 沒有 USB 功能，不能用。

注意接頭是「公頭」還是「母座」：電腦上的 USB 孔是母座，所以接收器那一端必須是**公頭**才能直接插。

| 板子 | 大小 | 板子上的 USB | 怎麼插電腦 |
|---|---|---|---|
| **LILYGO T-Dongle-S3** 或 **Waveshare ESP32-S3-GEEK** | 隨身碟大小（約 6 公分） | **USB-A 公頭** | 直接插，不用任何配件。有外殼，最像羅技接收器 |
| ESP32-S3 Super Mini | 約 22.5 × 18 mm | USB-C **母座** | 一定要加「雙公頭」轉接頭（USB-A 公 ↔ USB-C 公），或一條很短的 USB 線 |
| Waveshare ESP32-S3-Zero | 約 23.5 × 18 mm | USB-C **母座** | 同 Super Mini |

- 想要插上就用、不用配件：買 **T-Dongle-S3 或 ESP32-S3-GEEK**（板子上的小螢幕這個韌體用不到，不影響）。
- 想要電路板最小：Super Mini 加一個 USB-A 公轉 USB-C 公的雙公頭轉接頭。這種轉接頭比較少見，買的時候要確認**支援資料傳輸**，不是只能充電的；買不到就用 10–15 公分的短線。

## 2. 產生韌體需要的檔案（在你自己的電腦做一次）

接收器的網頁要用 HTTPS（iPhone 規定陀螺儀只能在 HTTPS 下使用），憑證用的是 iPhone **已經安裝並信任** 的那個本機 CA，所以手機不用再裝任何東西。

在專案資料夾開 PowerShell：

```powershell
node tools/build-dongle.js
```

會產生 `firmware/pointer-dongle/cert.h` 和 `web_files.h`。以後改了手機畫面，重跑這一行再重新燒錄就好。

## 3. 燒錄（只在你自己的電腦做一次，簡報用的電腦不用）

1. 安裝 [Arduino IDE](https://www.arduino.cc/en/software)。
2. 「檔案 → 偏好設定 → 額外的開發板管理員網址」填入
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
3. 「工具 → 開發板 → 開發板管理員」搜尋 **esp32**，安裝 *esp32 by Espressif Systems*。
4. 打開 `firmware/pointer-dongle/pointer-dongle.ino`。
5. 「工具」選單設定：
   - 開發板：**ESP32S3 Dev Module**
   - USB Mode：**USB-OTG (TinyUSB)**
   - USB CDC On Boot：**Disabled**
   - Flash Size：**4MB**（Super Mini 是 4MB）
6. **按住板子上的 BOOT 鍵，再插上 USB**，放開。選出現的 COM 埠，按「上傳」。
7. 上傳完成後拔掉重插，接收器就開始工作了。

> 燒錄後板子會變成鍵盤滑鼠，不再出現 COM 埠。以後要重新燒錄，一樣「按住 BOOT 再插上」。

想改 Wi‑Fi 密碼、頻道，改 `firmware/pointer-dongle/config.h` 再重新燒錄。

## 4. iPhone 第一次設定

1. 把接收器插在任何一台電腦上（只是供電，不用做任何事）。
2. iPhone「設定 → Wi‑Fi」，連 **Pointer-xxxx**，密碼是 `config.h` 裡的 `WIFI_PASSWORD`（預設 `pointer2026`）。
   iPhone 會顯示「無網際網路連線」，這是正常的；手機上網會自動改用行動網路。
3. Safari 打開 **https://192.168.4.1**，分享 → 加入主畫面。主畫面會多一個「投影筆 USB」。

之後每次簡報：插上接收器 → iPhone 連 Pointer-xxxx → 打開「投影筆 USB」。

## 5. 使用

- **上一頁／下一頁**：送出 Page Up／Page Down。
- **按住中間**：在設定裡選簡報軟體——
  - **PowerPoint**：按住時送 Ctrl+L（游標變紅色雷射筆），放開時送 Ctrl+H（隱藏游標）。
  - **Google 簡報**：按下和放開各送一次 L（切換雷射筆）。
  - **只移動滑鼠游標**：不按任何快捷鍵。
- PowerPoint 的 Ctrl+L／Ctrl+H 只在「投影播放中」是雷射筆；在編輯畫面它們是「靠左對齊」和「取代」。所以沒在播放時，請選「只移動滑鼠游標」。

## 注意

- 憑證到期日會顯示在手機的設定最下面（目前是 2029-03-10）。快到期時重跑 `node tools/build-dongle.js` 再燒錄一次。
- 如果把 `data/` 資料夾刪掉，本機 CA 會換新，iPhone 要重新安裝 CA，接收器也要重新燒錄。
