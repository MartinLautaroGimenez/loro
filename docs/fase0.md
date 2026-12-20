# Fase 0: prueba mínima

Objetivo: comprobar con valores fijos, sin base de datos ni panel, que la
cadena **curl → loro-cloud → WSS → loro-casa → Matter → rutina de Alexa →
skill → Echo habla** funciona sin AWS.

## Qué hay en esta fase

| Pieza | Dónde | Qué hace |
|---|---|---|
| `packages/cloud` | Railway | `/v0/say`, `/v0/trigger`, `/alexa` (firma verificada), WSS `/bridge`, `/health` |
| `packages/casa` | LXC en Proxmox | Puente Matter (matter.js 0.18.2) con 2 endpoints fijos + conexión WSS saliente |
| `packages/protocol` | compartido | Mensajes `hello` / `activate` / `ack` validados con zod |

Endpoints Matter fijos (dentro de un Aggregator, Vendor ID de prueba 0xFFF1):

- **Loro Contacto**: sensor de contacto (0x0015). En reposo está *cerrado*;
  un disparo lo *abre* durante `LORO_CONTACT_PULSE_MS` (1000 ms por defecto)
  y vuelve a cerrar solo.
- **Loro Boton**: Generic Switch (0x000F), momentáneo con release. Un disparo
  emite una pulsación corta (`LORO_BUTTON_PRESS_MS`, 200 ms por defecto).

Speaker fijo: `prueba`. El primer Echo que abre la skill con un mensaje
pendiente queda emparejado con él (ver `GET /v0/pairing`).

## Datos de la documentación oficial que usa el código

- Firma: headers `SignatureCertChainUrl` y `Signature-256` (SHA-256 del cuerpo),
  URL `https://s3.amazonaws.com/echo.api/…` en el puerto 443, `echo-api.amazon.com`
  en el SAN y timestamp dentro de 150 s.
- Respuesta: hasta 120 KB, 8000 caracteres de voz y hasta 5 audios. Cada audio
  tiene que ser MP3 MPEG-2 a 48 kbps y 16000, 22050 o 24000 Hz, por HTTPS,
  con 240 s en total como máximo.
- Nombre de invocación: no se permite una sola palabra, por eso se usa **"mi loro"**.
- La documentación de Alexa sobre Matter (13/11/2026) menciona el sensor de contacto
  (0x0015), el Generic Switch (0x000F) y los puentes (Aggregator 0x000E con
  Bridged Node 0x0013). **No dice** si acepta el Vendor ID de prueba 0xFFF1. Eso
  se comprueba en el paso 3.

## Paso 1: tokens (en tu máquina)

```bash
openssl rand -hex 32
```

Correlo tres veces: `API_TOKEN`, `BRIDGE_TOKEN` y uno de reserva. Guardalos en
tu gestor de contraseñas. No los pegues en el chat ni en el repo.

## Paso 2: loro-cloud en Railway (requiere tu OK)

1. railway.com → **New Project** → **Empty Project**.
2. **+ Create** → **GitHub Repo** → `MartinLautaroGimenez/loro`. Dejá el *Root
   Directory* vacío: es un monorepo compartido y `railway.json` define el start.
3. **Variables**: `API_TOKEN`, `BRIDGE_TOKEN` y `ALEXA_SKILL_ID` (por ahora
   cualquier texto de 16 o más caracteres; se cambia en el paso 4).
4. **Settings** → verificá que **Serverless** esté desactivado.
5. **Settings → Networking → Generate Domain** para probar con `*.up.railway.app`.
   El dominio propio `loro.hiletsconnect.com.ar` se agrega después, con tu OK.
6. Cuando el deploy quede en verde:

```bash
curl -s https://TU-DOMINIO/health
```

Tiene que responder `{"ok":true,"bridge":{"connected":false,...}}`.

### Dominio propio y el Worker de páginas de error (requiere tu OK)

Revisión de solo lectura de la zona `hiletsconnect.com.ar` (20/12/2026):

- Ruta `*.hiletsconnect.com.ar/*` → Worker `orion-error-page`. **Cubre `loro.`**.
- Hoy no existe ningún registro `loro` ni un comodín `*`.

Según la documentación de Cloudflare, una ruta de Worker solo se ejecuta sobre
registros **proxied** (nube naranja). Por eso el registro tiene que ser:

| Tipo | Nombre | Destino | Proxy |
|---|---|---|---|
| CNAME | `loro` | el destino que indique Railway en *Custom Domain* | **DNS only** (nube gris) |

Así TLS lo termina Railway con su propio certificado (válido para Alexa) y ni el
Worker ni el proxy de Cloudflare tocan las respuestas de la API, de Alexa ni el
WebSocket. No hay que modificar el Worker. Verificación después de crearlo:

```bash
curl -sI https://loro.hiletsconnect.com.ar/health
```

No tiene que aparecer el header `cf-ray`, y `/health` tiene que devolver el JSON de loro.

## Paso 3: loro-casa en Proxmox (requiere tu OK)

Requisitos: LXC Debian 12 sin privilegios, en la **misma red/VLAN que los Echo**,
con **IPv6 habilitado en la LAN** (requisito de Matter) y Node.js 24 LTS.

Dentro del LXC:

```bash
adduser --system --group --home /opt/loro loro
```

```bash
git clone https://github.com/MartinLautaroGimenez/loro /opt/loro && cd /opt/loro && npm ci --omit=dev
```

```bash
chown -R loro:loro /opt/loro && install -d -o loro -g loro -m 700 /var/lib/loro /etc/loro
```

```bash
cp deploy/casa.env.example /etc/loro/casa.env && chmod 600 /etc/loro/casa.env && chown loro:loro /etc/loro/casa.env
```

Editá `/etc/loro/casa.env`: `LORO_CLOUD_URL=wss://TU-DOMINIO/bridge` y
`LORO_BRIDGE_TOKEN`.

```bash
cp deploy/loro-casa.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now loro-casa
```

```bash
journalctl -u loro-casa -f
```

Tenés que ver el QR y el **código manual** de emparejamiento, y luego
`link.open`. `/health` en Railway pasa a `"connected":true`.

### Emparejar con Alexa

App Alexa → **Dispositivos** → **+** → **Agregar dispositivo** → **Matter**
(o "Otro" → Matter, según la versión de la app) → escaneá el QR o ingresá el
código manual. Tienen que aparecer **Loro Contacto** y **Loro Boton**.

Anotá si aparece alguna advertencia de "dispositivo no certificado" y si lo
acepta. **Si Alexa lo rechaza por el Vendor ID de prueba, frená y avisame.**

## Paso 4: skill "mi loro" (consola de desarrollador de Alexa)

1. developer.amazon.com/alexa/console/ask → **Create Skill**.
2. Nombre: `Loro`. Idioma principal: **el mismo que tu Echo** (ver paso 6).
3. Tipo **Other → Custom** (o "Custom" directamente). Hosting: **Provision your
   own**. Plantilla: **Start from scratch**.
4. **Invocations → Skill Invocation Name**: `mi loro` → Save.
5. **Endpoint** → **HTTPS** → Default Region: `https://TU-DOMINIO/alexa`.
   Certificado: *My development endpoint has a certificate from a trusted
   certificate authority* → Save.
6. Copiá el **Skill ID** (`amzn1.ask.skill…`) a la variable `ALEXA_SKILL_ID` en
   Railway. El servicio se redespliega solo.
7. **Build → Build skill**. Luego **Test** → habilitá testing en **Development**.
8. Agregá los idiomas `es-US`, `es-MX` y `es-ES` (Language settings), con el
   mismo endpoint, y hacé Build en cada uno.

Prueba directa: decile al Echo **"Alexa, abre mi loro"**. Tiene que decir
"No hay mensajes." y en `GET /v0/log` aparece `alexa.launch` con el `locale`.

## Paso 5: rutinas (app Alexa)

Rutina A (contacto):
- **Cuando**: Dispositivo inteligente → *Loro Contacto* → **Abierto**.
- **Acción**: **Skills** → *Loro* (si no aparece en la lista: **Personalizada**
  → escribí `abre mi loro`).
- **Desde**: el Echo físico donde querés escucharlo.

Rutina B (botón): igual, con *Loro Boton* → **Presionado** (o el evento que
ofrezca la app).

Anotá exactamente qué opciones te ofrece la app para cada uno. Es parte del
resultado de la prueba.

## Paso 6: idioma

La cuenta y el Echo determinan el `locale` que llega en el pedido. Para Argentina
(dato a confirmar con tu cuenta, no está en la documentación que leí), lo habitual es cuenta de Amazon.com (EE. UU.) con
el Echo en **Español (Estados Unidos)**, que es `es-US`. La skill responde en todos
los idiomas que tenga configurados; el log muestra cuál llegó. Decime qué ves en
la app (**Dispositivos → tu Echo → Idioma**) para fijarlo.

## Paso 7: el curl que tiene que funcionar

```bash
curl -s -X POST https://TU-DOMINIO/v0/say -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" -d '{"text":"Hay una persona en la puerta","via":"contacto"}'
```

Respuestas posibles:
- `202 {"id":…,"appliedAt":…}`: el puente confirmó. El Echo tiene que hablar.
- `503 bridge-offline`: loro-casa no está conectado. No se finge el envío.
- `504 ack-timeout`: el puente no confirmó en 5 s.

La primera vez que el Echo abre la skill con un mensaje, queda emparejado con el
speaker `prueba`:

```bash
curl -s https://TU-DOMINIO/v0/pairing -H "Authorization: Bearer $API_TOKEN"
```

## Paso 8: mediciones

Disparo sin voz (solo rutina):

```bash
curl -s -X POST https://TU-DOMINIO/v0/trigger -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" -d '{"endpoint":"contacto"}'
```

`GET /v0/log` registra, con milisegundos:
- `trigger.activated` / `say.activated`: momento del disparo y demora del ack.
- `alexa.launch` con `sinceActivationMs`: **demora total** desde el disparo
  hasta que Alexa abre la skill.

Protocolo: para cada endpoint, 10 disparos a intervalos de 1, 2, 5, 10 y 30 s.
Contá cuántos `alexa.launch` llegan. Con eso se completa:

| Endpoint | Intervalo | Disparos | Launch recibidos | Demora mediana | Demora máx |
|---|---|---|---|---|---|
| Contacto | 1 s | 10 | | | |
| Contacto | 2 s | 10 | | | |
| … | | | | | |
| Botón | 1 s | 10 | | | |

Script para el intervalo (ejemplo 5 s, contacto):

```bash
for i in $(seq 10); do curl -s -o /dev/null -w "%{http_code}\n" -X POST https://TU-DOMINIO/v0/trigger -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" -d '{"endpoint":"contacto"}'; sleep 5; done
```

El contacto no puede dispararse más rápido que `LORO_CONTACT_PULSE_MS`: los
disparos se encolan y esperan a que el sensor vuelva a reposo.

## Si algo falla (alternativas sin Lambda)

| Falla | Alternativa |
|---|---|
| Alexa no acepta el puente sin certificar | No hay forma limpia sin Smart Home ni API interna: frenamos y decidimos. |
| Bridge no funciona pero un dispositivo directo sí | Un nodo Matter por endpoint (más emparejamientos). |
| La skill en desarrollo no aparece en Acciones → Skills | Acción **Personalizada** con "abre mi loro". |
| El botón no aparece como disparador | Usar solo sensores de contacto. |
| La demora supera lo aceptable | Probar `LORO_CONTACT_PULSE_MS` menor y medir. |

## Tests automáticos

```bash
npm test
```

40 tests: firma de Alexa (incluye los ejemplos de URL de la documentación),
vencimiento y consumo único, emparejamiento sin cruces, autenticación y
reconexión del puente, duplicados y vencidos, y un recorrido de punta a punta
con un LaunchRequest firmado.

Lo que **no** cubren: el puente Matter real. matter.js necesita IPv6 y el entorno
donde se escribió esto no lo tiene; se prueba en el LXC (paso 3).
