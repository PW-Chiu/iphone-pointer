// iPhone 投影筆 · USB 接收器（ESP32-S3）
//
// 插在電腦上，電腦只會看到「一個 USB 鍵盤 + 滑鼠」，不用裝任何軟體或驅動。
// 接收器自己發出 Wi‑Fi，iPhone 連上後打開 https://192.168.4.1 就是遙控器。
//
// 手機送來的指令（和電腦版相同）：
//   m dx dy   移動游標（只有雷射按住時有效）
//   L 1 / L 0 雷射開／關（按住期間每 0.5 秒重送 L 1 當心跳）
//   k prev / k next  上一頁／下一頁
//   c / d / u 點一下、按下、放開滑鼠左鍵
//   P ppt|gslides|none  按雷射時要按哪個快捷鍵（簡報軟體）
//   ping
//
// 編譯：開發板選 ESP32S3 Dev Module，USB Mode 選「USB-OTG (TinyUSB)」。
// web_files.h 與 cert.h 由 `node tools/build-dongle.js` 產生，不要手動改。

#include <WiFi.h>
#include <Preferences.h>
#include "USB.h"
#include "USBHIDKeyboard.h"
#include "USBHIDMouse.h"
#include <esp_https_server.h>
#include "config.h"
#include "cert.h"
#include "web_files.h"

USBHIDKeyboard Keyboard;
USBHIDMouse Mouse;
Preferences prefs;
SemaphoreHandle_t hidLock;

// ---------- 狀態 ----------
enum Mode { MODE_PPT = 0, MODE_GSLIDES = 1, MODE_NONE = 2 };
volatile int mode = MODE_PPT;
volatile bool laserOn = false;
volatile uint32_t laserBeat = 0;   // 最後一次收到 L 1 的時間
float carryX = 0, carryY = 0;      // 小於 1 的移動量累積起來，避免慢慢移動時被吃掉

static void hidBegin() { xSemaphoreTake(hidLock, portMAX_DELAY); }
static void hidEnd() { xSemaphoreGive(hidLock); }

// 按一個組合鍵（例如 Ctrl+L）
static void chord(uint8_t mod, uint8_t key) {
  if (mod) Keyboard.press(mod);
  Keyboard.press(key);
  delay(8);
  Keyboard.releaseAll();
}

// 雷射開／關：依簡報軟體送不同的快捷鍵，讓游標變成軟體內建的雷射光點
static void setLaser(bool on) {
  hidBegin();
  if (on == laserOn) { hidEnd(); return; }
  laserOn = on;
  carryX = carryY = 0;
  if (mode == MODE_PPT) {
    // PowerPoint 投影中：Ctrl+L = 雷射筆，Ctrl+H = 立刻隱藏游標
    chord(KEY_LEFT_CTRL, on ? 'l' : 'h');
  } else if (mode == MODE_GSLIDES) {
    // Google 簡報 簡報模式：L 切換雷射筆
    chord(0, 'l');
  }
  hidEnd();
}

static void moveBy(float dx, float dy) {
  hidBegin();
  carryX += dx * MOUSE_SCALE;
  carryY += dy * MOUSE_SCALE;
  int x = (int)carryX, y = (int)carryY;
  carryX -= x;
  carryY -= y;
  // 一次 USB 報告最多 ±127，大的移動拆成幾次送
  while (x || y) {
    int sx = constrain(x, -127, 127), sy = constrain(y, -127, 127);
    Mouse.move(sx, sy);
    x -= sx;
    y -= sy;
  }
  hidEnd();
}

static void handleCommand(char *msg, httpd_req_t *req) {
  char *p0 = strtok(msg, " ");
  if (!p0) return;
  char *p1 = strtok(nullptr, " ");
  char *p2 = strtok(nullptr, " ");

  if (!strcmp(p0, "m")) {
    if (!laserOn || !p1 || !p2) return;  // 放開後才到的移動一律丟掉，避免游標被推一下
    moveBy(atof(p1), atof(p2));
  } else if (!strcmp(p0, "L")) {
    if (p1 && p1[0] == '1') { laserBeat = millis(); setLaser(true); }
    else setLaser(false);
  } else if (!strcmp(p0, "k") && p1) {
    hidBegin();
    if (!strcmp(p1, "next")) chord(0, KEY_PAGE_DOWN);
    else if (!strcmp(p1, "prev")) chord(0, KEY_PAGE_UP);
    hidEnd();
  } else if (!strcmp(p0, "c")) {
    hidBegin(); Mouse.click(MOUSE_LEFT); hidEnd();
  } else if (!strcmp(p0, "d")) {
    hidBegin(); Mouse.press(MOUSE_LEFT); hidEnd();
  } else if (!strcmp(p0, "u")) {
    hidBegin(); Mouse.release(MOUSE_LEFT); hidEnd();
  } else if (!strcmp(p0, "P") && p1) {
    int m = !strcmp(p1, "gslides") ? MODE_GSLIDES : !strcmp(p1, "none") ? MODE_NONE : MODE_PPT;
    if (m != mode) {
      setLaser(false);  // 先用舊模式關掉，避免兩邊狀態對不上
      mode = m;
      prefs.putUChar("mode", m);
    }
  } else if (!strcmp(p0, "ping")) {
    httpd_ws_frame_t out = {};
    out.type = HTTPD_WS_TYPE_TEXT;
    out.payload = (uint8_t *)"pong";
    out.len = 4;
    httpd_ws_send_frame(req, &out);
  }
}

// ---------- 網頁伺服器（HTTPS + WebSocket）----------
static esp_err_t wsHandler(httpd_req_t *req) {
  if (req->method == HTTP_GET) {
    // 剛連上：告訴手機這是接收器，以及憑證到期日
    char hello[64];
    snprintf(hello, sizeof hello, "dongle %s %d", CERT_EXPIRES, (int)mode);
    httpd_ws_frame_t out = {};
    out.type = HTTPD_WS_TYPE_TEXT;
    out.payload = (uint8_t *)hello;
    out.len = strlen(hello);
    httpd_ws_send_frame(req, &out);
    return ESP_OK;
  }
  httpd_ws_frame_t pkt = {};
  pkt.type = HTTPD_WS_TYPE_TEXT;
  esp_err_t r = httpd_ws_recv_frame(req, &pkt, 0);
  if (r != ESP_OK) return r;
  if (pkt.len == 0) return ESP_OK;
  if (pkt.len > 120) return ESP_FAIL;  // 不正常的長訊息：直接斷線
  char buf[128];
  pkt.payload = (uint8_t *)buf;
  r = httpd_ws_recv_frame(req, &pkt, pkt.len);
  if (r != ESP_OK) return r;
  if (pkt.type != HTTPD_WS_TYPE_TEXT) return ESP_OK;
  buf[pkt.len] = 0;
  handleCommand(buf, req);
  return ESP_OK;
}

static esp_err_t fileHandler(httpd_req_t *req) {
  const char *uri = req->uri;
  char path[64];
  strlcpy(path, uri, sizeof path);
  char *q = strchr(path, '?');
  if (q) *q = 0;
  if (!strcmp(path, "/") || !strcmp(path, "/index.html")) strcpy(path, "/phone.html");

  for (size_t i = 0; i < WEB_FILE_COUNT; i++) {
    const WebFile &f = WEB_FILES[i];
    if (strcmp(path, f.path)) continue;
    httpd_resp_set_type(req, f.type);
    httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
    httpd_resp_set_hdr(req, "Cache-Control", "no-cache");
    return httpd_resp_send(req, (const char *)f.data, f.len);
  }
  httpd_resp_send_404(req);
  return ESP_OK;
}

static void startServer() {
  httpd_ssl_config_t conf = HTTPD_SSL_CONFIG_DEFAULT();
  conf.servercert = (const uint8_t *)SERVER_CERT;
  conf.servercert_len = sizeof(SERVER_CERT);  // PEM 要含結尾的 \0
  conf.prvtkey_pem = (const uint8_t *)SERVER_KEY;
  conf.prvtkey_len = sizeof(SERVER_KEY);
  conf.httpd.max_open_sockets = 5;
  conf.httpd.lru_purge_enable = true;
  conf.httpd.uri_match_fn = httpd_uri_match_wildcard;
  conf.httpd.stack_size = 10240;

  httpd_handle_t server = nullptr;
  if (httpd_ssl_start(&server, &conf) != ESP_OK) return;

  httpd_uri_t ws = {};
  ws.uri = "/ws";
  ws.method = HTTP_GET;
  ws.handler = wsHandler;
  ws.is_websocket = true;
  httpd_register_uri_handler(server, &ws);

  httpd_uri_t files = {};
  files.uri = "/*";
  files.method = HTTP_GET;
  files.handler = fileHandler;
  httpd_register_uri_handler(server, &files);
}

// ---------- 開機 ----------
void setup() {
  hidLock = xSemaphoreCreateMutex();
  prefs.begin("pointer", false);
  mode = prefs.getUChar("mode", MODE_PPT);

  // USB 名稱刻意用一般名稱：電腦上看到的就是普通的鍵盤和滑鼠
  USB.manufacturerName("DIY");
  USB.productName("Presenter");
  Keyboard.begin();
  Mouse.begin();
  USB.begin();

  // Wi‑Fi 名稱加上晶片序號後四碼，兩支接收器放在一起也分得出來
  WiFi.mode(WIFI_AP);
  uint8_t mac[6];
  WiFi.softAPmacAddress(mac);
  char ssid[33];
  snprintf(ssid, sizeof ssid, "%s-%02X%02X", WIFI_NAME, mac[4], mac[5]);
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));
  WiFi.softAP(ssid, WIFI_PASSWORD, WIFI_CHANNEL, 0, 2);
  WiFi.setSleep(false);  // 不省電，延遲最低
  WiFi.setTxPower(WIFI_TX_POWER);

  startServer();
}

void loop() {
  // 保險：1.5 秒沒收到心跳（手機斷線、App 被關掉）就自動關掉雷射
  if (laserOn && millis() - laserBeat > 1500) setLaser(false);
  delay(50);
}
