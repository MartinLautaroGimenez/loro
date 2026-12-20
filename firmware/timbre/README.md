# Timbre con ESP32

Un pulsador ejecuta el Flow `timbre` (campana + "Hay una persona en la puerta").
PlatformIO + Arduino, ESP32 DevKit de 38 pines.

## Conexiones

| ESP32 | Va a |
|---|---|
| GPIO27 | un lado del pulsador (el otro a GND; usa el pull-up interno) |
| GPIO13 | DIN del aro WS2812 a través de una resistencia de 330 Ω |
| 5V (VIN) | 5V del aro (con un capacitor de 470–1000 µF entre 5V y GND cerca del aro) |
| GND | GND del aro y del pulsador |

Cambiá los pines en `include/config.h` si usás otros. Evitá GPIO 0, 2, 5, 12 y 15
(pines de arranque) y 6–11 (flash).

## Qué hace

- El pedido HTTPS corre en una tarea propia: el botón y la animación del aro no
  se traban mientras espera.
- Valida el certificado del servidor contra las raíces de Let's Encrypt
  (`include/root_ca.h`).
- Antirrebote de 40 ms y 4 s de espera entre toques.
- Si se cae el Wi-Fi, reconecta solo.
- Reintenta hasta 4 veces (0,5 / 1 / 2 / 4 s) ante errores de red, 409, 429 o
  5xx **con la misma Idempotency-Key**: un reintento nunca hace sonar dos veces.
  Un 401/403/404/422 no se reintenta (es un error de configuración).

Aro: azul que late = sin Wi-Fi · verde tenue = listo · cometa amarillo =
enviando · verde que se apaga = enviado · rojo que parpadea = falló.

## Pasos

1. En el panel → **Tokens** → token con un único permiso `flow:timbre`.
   Así, si alguien saca el token del ESP32, solo puede tocar el timbre.
2. Copiá `include/config.example.h` a `include/config.h` y completalo
   (Wi-Fi, host y token). `config.h` está en `.gitignore`.
3. Compilá y grabá:

```bash
pio run -t upload
```

```bash
pio device monitor
```

## Certificado

Railway emite los certificados de dominios propios con Let's Encrypt. Después
del deploy, comprobá la raíz real:

```bash
openssl s_client -connect loro.hiletsconnect.com.ar:443 -servername loro.hiletsconnect.com.ar -showcerts </dev/null 2>/dev/null | grep -E "^ *[si]:"
```

La última línea `i:` tiene que decir `ISRG Root X1` o `ISRG Root X2` (o un
intermedio de Let's Encrypt firmado por ellas). Si dice otra CA, reemplazá
`include/root_ca.h` por la raíz de esa CA. Las raíces vencen en 2035 (X1) y
2040 (X2).
