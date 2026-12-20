// Copiá este archivo como include/config.h y completalo. config.h está en .gitignore:
// no lo subas nunca al repositorio porque lleva la clave del WiFi y el token.
#pragma once

#define WIFI_SSID      "mi-red"
#define WIFI_PASSWORD  "clave-del-wifi"

// Host de loro-cloud (sin https:// ni barra final) y el Flow a ejecutar.
#define LORO_HOST      "loro.hiletsconnect.com.ar"
#define LORO_FLOW      "timbre"
// Token creado en el panel (Tokens) con permiso único "flow:timbre".
#define LORO_TOKEN     "loro_..."

// Pines (ESP32 DevKit de 38 pines).
#define PIN_BUTTON     27   // pulsador entre GPIO27 y GND (usa pull-up interno)
#define PIN_RING       13   // DIN del aro WS2812 (con resistencia de 330 Ω en serie)
#define RING_LEDS      12   // cantidad de LEDs del aro
#define RING_BRIGHTNESS 60  // 0-255; con alimentación USB conviene no pasar de ~80

// Tiempos.
#define DEBOUNCE_MS    40     // estabilidad mínima del pulsador
#define COOLDOWN_MS    4000   // ignora toques repetidos durante este tiempo
