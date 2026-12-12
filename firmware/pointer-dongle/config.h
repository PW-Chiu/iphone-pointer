// 可以自己改的設定。改完要重新燒錄。
#pragma once

// 接收器發出的 Wi‑Fi 名稱（後面會自動加上 4 碼序號，例如 Pointer-3FA2）
#define WIFI_NAME "Pointer"

// Wi‑Fi 密碼（至少 8 個字）。建議改成自己的，別人才連不上你的接收器。
#define WIFI_PASSWORD "pointer2026"

// Wi‑Fi 頻道（1、6、11 擇一）。現場很多人用 Wi‑Fi 時可以換一個試試。
#define WIFI_CHANNEL 6

// 發射功率。小板子天線小，功率太大反而不穩；一般教室 11dBm 就夠。
// 可選：WIFI_POWER_8_5dBm、WIFI_POWER_11dBm、WIFI_POWER_15dBm、WIFI_POWER_19_5dBm
#define WIFI_TX_POWER WIFI_POWER_11dBm

// 游標移動倍率。手機 App 裡的靈敏度不夠調時，才改這裡。
#define MOUSE_SCALE 1.0f
