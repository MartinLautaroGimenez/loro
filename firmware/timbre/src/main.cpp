// Timbre de Loro.
// Al apretar el pulsador ejecuta el Flow LORO_FLOW con POST https://LORO_HOST/v1/flow.
// - El pedido HTTPS corre en su propia tarea de FreeRTOS (núcleo 0): el loop principal
//   sigue leyendo el pulsador y animando el aro de LEDs sin bloquearse.
// - Valida el certificado del servidor contra las raíces de include/root_ca.h.
// - Cada toque genera una Idempotency-Key; los reintentos reutilizan la misma clave, así
//   un reintento nunca hace sonar el timbre dos veces.
// - El token va en el header Authorization, nunca en la URL.

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Adafruit_NeoPixel.h>
#include <esp_random.h>

#if __has_include("config.h")
#include "config.h"
#else
#error "Falta include/config.h: copiá include/config.example.h y completalo."
#endif
#include "root_ca.h"

enum Mode : uint8_t { M_BOOT, M_WIFI_DOWN, M_IDLE, M_SENDING, M_OK, M_ERROR };

static volatile Mode mode = M_BOOT;
static volatile uint32_t modeSince = 0;
static Adafruit_NeoPixel ring(RING_LEDS, PIN_RING, NEO_GRB + NEO_KHZ800);

struct Press {
  char key[33];
};
static QueueHandle_t pressQueue;

static void setMode(Mode m) {
  modeSince = millis();
  mode = m;
}

// ---------- Pedido HTTPS (tarea aparte) ----------

static void newKey(char out[33]) {
  static const char hex[] = "0123456789abcdef";
  for (int i = 0; i < 16; i++) {
    uint8_t b = (uint8_t)esp_random();
    out[i * 2] = hex[b >> 4];
    out[i * 2 + 1] = hex[b & 0x0f];
  }
  out[32] = 0;
}

// Devuelve el código HTTP, o un valor negativo si falló la conexión/TLS.
static int postFlow(const char *key) {
  WiFiClientSecure tls;
  tls.setCACert(LORO_ROOT_CA);
  tls.setTimeout(8);  // segundos
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(8000);
  http.setReuse(false);
  if (!http.begin(tls, "https://" LORO_HOST "/v1/flow")) return -100;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", "Bearer " LORO_TOKEN);
  http.addHeader("Idempotency-Key", key);
  int code = http.POST("{\"flow\":\"" LORO_FLOW "\"}");
  if (code > 0) {
    String body = http.getString();
    Serial.printf("[http] %d %s\n", code, body.substring(0, 160).c_str());
  } else {
    Serial.printf("[http] error %d (%s)\n", code, http.errorToString(code).c_str());
  }
  http.end();
  return code;
}

static bool retryable(int code) {
  // Errores de red/TLS, "en curso" (409), límite de tasa (429) y errores del servidor.
  return code < 0 || code == 409 || code == 429 || code >= 500;
}

static void httpTask(void *) {
  static const uint16_t backoff[] = {500, 1000, 2000, 4000};
  Press p;
  for (;;) {
    if (xQueueReceive(pressQueue, &p, portMAX_DELAY) != pdTRUE) continue;
    uint32_t start = millis();
    bool ok = false;
    for (int attempt = 0; attempt <= 4; attempt++) {
      // Sin WiFi esperamos hasta 5 s a que el loop lo reconecte.
      for (int i = 0; i < 50 && WiFi.status() != WL_CONNECTED; i++) vTaskDelay(pdMS_TO_TICKS(100));
      int code = WiFi.status() == WL_CONNECTED ? postFlow(p.key) : -1;
      if (code >= 200 && code < 300) {
        ok = true;
        break;
      }
      if (!retryable(code) || attempt == 4 || millis() - start > 20000) break;
      Serial.printf("[http] reintento %d con la misma Idempotency-Key\n", attempt + 1);
      vTaskDelay(pdMS_TO_TICKS(backoff[attempt]));
    }
    Serial.printf("[timbre] %s en %lu ms\n", ok ? "enviado" : "FALLÓ", (unsigned long)(millis() - start));
    setMode(ok ? M_OK : M_ERROR);
  }
}

// ---------- Pulsador ----------

static void pollButton() {
  static bool stable = HIGH, last = HIGH;
  static uint32_t changedAt = 0, lastFire = 0;
  static bool fired = false;
  bool raw = digitalRead(PIN_BUTTON);
  uint32_t now = millis();
  if (raw != last) {
    last = raw;
    changedAt = now;
  }
  if (now - changedAt < DEBOUNCE_MS || raw == stable) return;
  stable = raw;
  if (stable == LOW) {  // flanco de bajada estable: apretado
    if (fired && now - lastFire < COOLDOWN_MS) return;
    if (mode == M_SENDING) return;
    Press p;
    newKey(p.key);
    if (xQueueSend(pressQueue, &p, 0) == pdTRUE) {
      fired = true;
      lastFire = now;
      setMode(M_SENDING);
      Serial.printf("[timbre] toque, clave %s\n", p.key);
    }
  }
}

// ---------- Aro de LEDs ----------

static uint8_t tri(uint32_t t, uint32_t period) {  // onda triangular 0..255
  uint32_t x = t % period;
  uint32_t half = period / 2;
  return x < half ? (x * 255) / half : ((period - x) * 255) / half;
}

static void fill(uint8_t r, uint8_t g, uint8_t b) {
  for (int i = 0; i < RING_LEDS; i++) ring.setPixelColor(i, r, g, b);
}

static void animate() {
  static uint32_t lastFrame = 0;
  uint32_t now = millis();
  if (now - lastFrame < 20) return;  // ~50 fps
  lastFrame = now;
  uint32_t t = now - modeSince;
  ring.clear();
  switch (mode) {
    case M_BOOT:
    case M_WIFI_DOWN: {  // pulso azul lento
      uint8_t v = 10 + tri(t, 2400) / 5;
      fill(0, 0, v);
      break;
    }
    case M_IDLE: {  // brillo verde tenue y quieto
      fill(0, 18, 6);
      break;
    }
    case M_SENDING: {  // cometa amarillo girando
      int head = (t / 60) % RING_LEDS;
      for (int k = 0; k < 4; k++) {
        int i = (head - k + RING_LEDS) % RING_LEDS;
        uint8_t v = 255 >> (k * 2);
        ring.setPixelColor(i, v, (v * 3) / 4, 0);
      }
      break;
    }
    case M_OK: {  // verde que se apaga en 1,5 s
      if (t > 1500) {
        setMode(M_IDLE);
        break;
      }
      uint8_t v = 255 - (t * 255) / 1500;
      fill(0, v, v / 4);
      break;
    }
    case M_ERROR: {  // tres parpadeos rojos
      if (t > 1800) {
        setMode(WiFi.status() == WL_CONNECTED ? M_IDLE : M_WIFI_DOWN);
        break;
      }
      if ((t / 300) % 2 == 0) fill(200, 0, 0);
      break;
    }
  }
  ring.show();
}

// ---------- WiFi ----------

static void watchWifi() {
  static uint32_t lastTry = 0;
  bool up = WiFi.status() == WL_CONNECTED;
  if (up && (mode == M_WIFI_DOWN || mode == M_BOOT)) {
    Serial.printf("[wifi] conectado, IP %s\n", WiFi.localIP().toString().c_str());
    setMode(M_IDLE);
  } else if (!up) {
    if (mode == M_IDLE) setMode(M_WIFI_DOWN);
    if (millis() - lastTry > 10000) {  // reintento no bloqueante
      lastTry = millis();
      Serial.println("[wifi] reconectando…");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  ring.begin();
  ring.setBrightness(RING_BRIGHTNESS);
  ring.show();

  pressQueue = xQueueCreate(1, sizeof(Press));
  xTaskCreatePinnedToCore(httpTask, "loro-http", 12288, nullptr, 1, nullptr, 0);

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // menos latencia al apretar
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  // Hora por NTP: algunas configuraciones de TLS verifican la vigencia del certificado.
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  setMode(M_BOOT);
  Serial.println("[timbre] listo");
}

void loop() {
  pollButton();
  watchWifi();
  animate();
  delay(1);
}
