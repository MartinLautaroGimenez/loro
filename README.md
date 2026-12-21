# Loro

Puente personal entre HTTP y las rutinas de Alexa. Sin AWS, sin skill Smart Home
y sin la API interna de la app Alexa.

- **Routine Triggers**: un `POST` ejecuta una rutina de Alexa.
- **Speakers**: un `POST` hace hablar a un Echo (texto o audio).
- **Flows**: pasos encadenados en un editor visual (Start, Speech, Audio,
  Routine Trigger, Wait, Set Variable, Question, Condition, Web Request).

## Cómo funciona

```
ESP32 / curl ──HTTPS──► loro-cloud (Railway) ──WSS saliente──► loro-casa (LXC en Proxmox)
                          │   Postgres                            │ puente Matter (matter.js)
                          │                                       ▼
                          │                         Alexa ve un sensor que se activa
                          │                         y corre tu rutina "abre mi loro" EN el Echo
                          ▼                                       │
               skill Custom "mi loro" ◄──── LaunchRequest firmado ─┘
               responde con el mensaje pendiente de ESE Echo
```

1. La API guarda el mensaje pendiente (vence a los 30 s) y le pide a loro-casa
   que active el endpoint Matter del Speaker.
2. Alexa detecta el cambio y corre la rutina: **Cuando** el sensor del Speaker
   se abre → **abrir la skill "mi loro"** desde un Echo físico.
3. La skill recibe el `deviceId` de ese Echo, busca el Speaker asociado y
   consume el mensaje de forma atómica (una sola vez). Responde con SSML/audio.

Dos anuncios simultáneos en Echos distintos no se cruzan: cada Echo solo puede
tomar mensajes de su propio Speaker. Si loro-casa está desconectado, la API
responde `503 bridge-offline` en vez de fingir el envío.

| Pieza | Dónde | Qué hace |
|---|---|---|
| `packages/cloud` | Railway | API `/v1`, panel, motor de Flows, endpoint de la skill `/alexa`, WebSocket `/bridge`, `/health`. API y worker en **un solo servicio** (menos costo; la cola vive en Postgres con `FOR UPDATE SKIP LOCKED`). |
| `packages/panel` | Railway (lo sirve cloud) | Panel en español, React + React Flow. |
| `packages/casa` | LXC en Proxmox | Puente Matter con matter.js 0.18.2. Un endpoint por Speaker y por Routine Trigger. Conexión WSS **saliente**; no abre puertos. |
| `packages/protocol` | compartido | Mensajes `hello` / `sync` / `synced` / `activate` / `ack`. |
| `firmware/timbre` | ESP32 | Timbre: botón + aro de LEDs, ejecuta el Flow `timbre`. |

### Por qué matter.js directo y no Matterbridge

Matterbridge (3.11.8) es una aplicación con su propia interfaz web (puerto 8283)
y un sistema de plugins que no pueden importar `@matter` directamente. Loro
necesita solo un Aggregator con endpoints que se agregan y quitan en caliente y
una conexión saliente propia: con `@matter/main` es menos código, menos
superficie expuesta en la LAN y una dependencia menos.

## Costo estimado en Railway

Plan Hobby: USD 5 por mes con USD 5 de uso incluidos. Precios de uso (docs de
Railway): RAM USD 10/GB-mes, CPU USD 20/vCPU-mes, volumen USD 0,15/GB-mes,
egress USD 0,05/GB.

| Recurso | Consumo típico | USD/mes aprox. |
|---|---|---|
| loro-cloud (Node, ~120 MB, CPU casi en reposo) | 0,12 GB + ~0,02 vCPU | 1,2 + 0,4 |
| Postgres (~150 MB RAM, < 1 GB disco) | 0,15 GB + ~0,02 vCPU + 1 GB | 1,5 + 0,4 + 0,15 |
| Egress | < 1 GB | < 0,05 |
| **Total** | | **≈ 3 a 4,5** (dentro de los USD 5 incluidos) |

No se usa Redis: Postgres alcanza como cola para un solo usuario.
**Serverless tiene que estar desactivado**: el WebSocket del puente tiene que
quedar siempre abierto.

---

## 1. Desplegar loro-cloud en Railway

> Requiere tu confirmación antes de crear el proyecto (es un recurso pago).

1. railway.com → **New Project** → **Deploy from GitHub repo** →
   `MartinLautaroGimenez/loro`. Dejá *Root Directory* vacío: `railway.json`
   define build, start y healthcheck (`/health`).
2. En el proyecto: **+ Create** → **Database** → **PostgreSQL**.
3. En el servicio `loro` → **Variables** (ver `deploy/cloud.env.example`):
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}` (literal; Railway lo resuelve).
   - `BRIDGE_TOKEN`: generalo en tu máquina con `openssl rand -hex 32`.
   - `ALEXA_SKILL_ID`: por ahora cualquier texto; lo cambiás en el paso 3.
   - `ADMIN_PASSWORD_HASH`: ver abajo.
4. **Settings** → **Serverless**: desactivado.
5. **Settings → Networking → Generate Domain** para probar con `*.up.railway.app`.
6. Cuando el deploy esté en verde:

```bash
curl -s https://TU-DOMINIO/health
```

Respuesta esperada: `{"ok":true,"db":true,"bridge":{"connected":false,...}}`.

Las migraciones corren solas al arrancar (con lock de Postgres, así no chocan
dos instancias).

### Contraseña del panel

En cualquier máquina con el repo y Node 22.13+ (también sirve el LXC del paso 2):

```bash
npm run -w @loro/cloud hash-password
```

Escribí la contraseña (mínimo 12 caracteres) y pegá la línea `scrypt$...`
resultante en `ADMIN_PASSWORD_HASH`. La contraseña no se guarda en ningún lado.

### Dominio propio `loro.hiletsconnect.com.ar`

> Requiere tu confirmación antes de tocar DNS.

En la zona hay una ruta `*.hiletsconnect.com.ar/*` hacia el Worker
`orion-error-page`, que también cubriría `loro.`. Las rutas de Workers solo se
ejecutan sobre registros **proxied** (nube naranja), así que el registro va en
**DNS only**: el Worker no toca la API, ni a Alexa, ni el WebSocket, y no hay
que modificarlo.

1. Railway → servicio → **Settings → Networking → Custom Domain** →
   `loro.hiletsconnect.com.ar`. Railway muestra el destino del CNAME.
2. Cloudflare → `hiletsconnect.com.ar` → **DNS** → **Add record**:
   Tipo `CNAME`, Nombre `loro`, Destino el que mostró Railway,
   Proxy **DNS only** (nube gris).
3. Si Railway pide un registro TXT de verificación, agregalo igual que lo indica.
4. Verificación:

```bash
curl -sI https://loro.hiletsconnect.com.ar/health
```

No tiene que aparecer `cf-ray` ni `server: cloudflare`.

## 2. Instalar loro-casa en Proxmox

> Requiere tu confirmación antes de crear el contenedor. Necesito saber en qué
> red/VLAN están los Echo y si esa red tiene IPv6 (Matter lo exige). No cambio
> tu red, VLANs ni firewall.

Contenedor: LXC Debian 12 sin privilegios, 1 vCPU, 512 MB RAM, 4 GB disco,
interfaz en el **mismo bridge/VLAN que los Echo**, IPv6 en **SLAAC** o DHCP
(al menos una dirección link-local; sirve aunque no haya IPv6 a internet).

Dentro del LXC, como root:

```bash
apt update && apt install -y curl git ca-certificates
```

Node.js 24 LTS desde nodejs.org (binario oficial):

```bash
curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep linux-x64.tar.xz
```

Descargá el archivo que figura ahí, verificá el SHA-256 y descomprimilo en `/usr/local`:

```bash
cd /tmp && F=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | awk '/linux-x64.tar.xz/{print $2}') && curl -fsSLO https://nodejs.org/dist/latest-v24.x/$F && curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep " $F" | sha256sum -c - && tar -xJf $F -C /usr/local --strip-components=1 && node -v
```

Usuario, código y directorios:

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

Editá `/etc/loro/casa.env` con `nano`: `LORO_CLOUD_URL` y `LORO_BRIDGE_TOKEN`
(el mismo valor que `BRIDGE_TOKEN` en Railway). Después:

```bash
cp deploy/loro-casa.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now loro-casa
```

```bash
journalctl -u loro-casa -f
```

Tenés que ver el QR y el **código manual** de emparejamiento y luego
`link.open`. El panel pasa a mostrar **Puente conectado**.

### Emparejar con Alexa (una sola vez)

App Alexa → **Dispositivos** → **+** → **Agregar dispositivo** → **Matter**
(en algunas versiones: **Otro** → **Matter**) → escaneá el QR o escribí el
código manual del log.

El puente usa el Vendor ID de prueba `0xFFF1` (sin certificación). La
documentación de Alexa no dice si lo acepta: si la app lo rechaza, frená y
avisame; no hay alternativa limpia sin las piezas que excluimos.

Los Speakers y Routine Triggers que crees después aparecen solos en Alexa: el
puente los agrega en caliente, sin volver a emparejar. La identidad y el
emparejamiento quedan en `/var/lib/loro/matter`.

## 3. Skill "mi loro" (consola de Alexa)

1. developer.amazon.com/alexa/console/ask → **Create Skill**.
2. Nombre `Loro`. Idioma: el de tus Echo (en Argentina suele ser **Español
   (Estados Unidos)**; confirmalo en la app: Dispositivos → tu Echo → Idioma).
3. Tipo **Custom**. Hosting **Provision your own**. Plantilla **Start from scratch**.
4. **Invocations → Skill Invocation Name**: `mi loro` → **Save**.
   (No se permiten nombres de una sola palabra.)
5. **Interaction Model → Intents**: verificá que estén `AMAZON.YesIntent` y
   `AMAZON.NoIntent` (si no, **+ Add Intent** → *Use an existing intent from
   Alexa's built-in library*). Son para el nodo Question.
6. **Endpoint** → **HTTPS** → Default Region: `https://loro.hiletsconnect.com.ar/alexa`
   → certificado: *My development endpoint has a certificate from a trusted
   certificate authority* → **Save**.
7. Copiá el **Skill ID** a `ALEXA_SKILL_ID` en Railway (se redespliega solo).
8. **Build skill**. Luego pestaña **Test** → *Skill testing is enabled in*:
   **Development**.
9. Opcional: agregá `es-MX` y `es-ES` en *Language settings* con el mismo
   endpoint y hacé Build en cada uno.

La skill queda en modo desarrollo: sin publicación, sin certificación y sin
account linking (no hace falta: el `deviceId` alcanza para saber qué Echo es).

Prueba: "**Alexa, abre mi loro**" → tiene que decir "Este dispositivo todavía
no está asociado…" o "No hay mensajes." y cerrarse.

### Panel: página Asistente

En el panel, **Dispositivos → Asistente** muestra qué proveedor está activo y
permite probar preguntas sin Alexa. También ajusta proveedor, modelo, búsqueda
web, tiempo máximo, la frase después de cada respuesta y un sonido de "sigo
escuchando". Muestra la demora de las últimas preguntas y por qué terminó cada
conversación, y copia el modelo de interacción para la consola de Alexa. Las
claves de API no se cargan ahí: solo en las Variables de Railway. Los ajustes
del panel reemplazan a `OPENAI_MODEL`, `GEMINI_MODEL`, `OPENAI_SEARCH`,
`GEMINI_SEARCH` y `AI_TIMEOUT_MS`.

### Más funciones del panel

- **Asistente → Memoria de la casa:** datos fijos que el asistente usa para responder. Se mandan al
  proveedor en cada pregunta, así que no pongas contraseñas importantes.
- **Asistente → Acciones por voz:** frases que disparan un Routine Trigger o un Flow, sin IA y sin costo.
  Por ejemplo: "Alexa, pídele a mi loro que prenda la luz del patio". Coinciden por palabras clave,
  los verbos se igualan (prende = enciende) y por defecto piden confirmación con sí o no.
- **Asistente → Límites:** máximo de preguntas por día y gasto estimado por mes. El costo se estima
  con los precios publicados de `gpt-6-luna`.
- **Horarios:** corren un Flow ciertos días a cierta hora (hora de Argentina).
- **Speakers → No molestar:** una franja horaria por Speaker. Los avisos se guardan y se dicen juntos
  al terminar, o se descartan. Las preguntas de un Flow no se hacen.
- **Historial:** los anuncios de los últimos 30 días, con su estado y un botón **Repetir**.
- **Conectar:** atajos para iPhone y Android, y webhooks. `POST /v1/hook/<flow>` con cualquier JSON;
  en el Flow, los campos se leen como `{{hook.campo}}`. El token va siempre en el header.
- **Flows → Nuevo flow:** plantillas de timbre, recordatorio, pregunta sí o no y aviso por webhook.

Después de actualizar, copiá de nuevo el modelo de interacción (Asistente → **Copiar JSON**) y pegalo
en la consola de Alexa: se agregaron los intents de acciones.

### Preguntas libres con OpenAI (opcional)

Con `OPENAI_API_KEY` cargada, "mi loro" responde preguntas con la API de OpenAI
(modelo `gpt-6-luna`, el más barato con búsqueda web). Si están las dos claves,
se usa OpenAI.

1. platform.openai.com → **API keys** → **Create new secret key**. No la pegues
   en ningún chat.
2. Railway → servicio `loro` → **Variables**: `OPENAI_API_KEY` = la clave.
   Opcionales: `OPENAI_MODEL` (`gpt-6-luna`), `OPENAI_REASONING_EFFORT` (`none`),
   `OPENAI_SEARCH=off` (sin búsqueda web) y `AI_TIMEOUT_MS` (`6500`).
3. El modelo de interacción de Alexa es el mismo de la sección de Gemini.

Costo según la página de precios de OpenAI: USD 0,10 por millón de tokens de
entrada y USD 0,50 por millón de salida; cada búsqueda web cuesta USD 10 cada
1.000 (1 centavo) más los tokens del contenido encontrado. El modelo decide
cuándo buscar. Si se acaba el saldo, el registro muestra
`429 credit_balance_exhausted`.

### Preguntas libres con Gemini (opcional)

Con `GEMINI_API_KEY` cargada, "mi loro" también responde preguntas usando la
API de Gemini de Google (no usa AWS). Alexa lee la respuesta con su propia voz.
Alexa no deriva sola a otra skill las preguntas que no sabe responder: tenés que
nombrar la skill.

1. aistudio.google.com → **Get API key** → **Create API key**. No la pegues en
   ningún chat.
2. Railway → servicio `loro` → **Variables** → **New Variable**:
   `GEMINI_API_KEY` = la clave. Opcionales: `GEMINI_MODEL` (por defecto
   `gemini-helium`), `GEMINI_THINKING_LEVEL` (`minimal`), `GEMINI_TIMEOUT_MS`
   (`6500`) y `GEMINI_SEARCH=off` para no buscar en Google.

La búsqueda en Google (para datos actuales) solo funciona si el proyecto de
Google tiene facturación activada: en el nivel gratuito Google la marca como "Not
available" y responde 429. En ese caso Loro responde igual, sin buscar, y vuelve a
intentar la búsqueda cada 30 minutos. Con facturación incluye 5.000 búsquedas
gratis por mes; pasado eso cuesta USD 14 cada 1.000.
3. Consola de Alexa → tu skill → **Build** → **Interaction Model** →
   **JSON Editor**. Reemplazá todo por el contenido de
   [`docs/alexa-modelo-interaccion.json`](docs/alexa-modelo-interaccion.json),
   después tocá **Save** y **Build skill**.
4. Probá: "**Alexa, abre mi loro**" → "Hola. ¿Qué querés saber?" →
   "**por qué el cielo es azul**". También en una sola frase:
   "**Alexa, pregúntale a mi loro quién inventó el teléfono**".

Mientras Gemini está activo, abrir la skill sin mensajes pendientes saluda y deja
el micrófono abierto en vez de cerrarse. El registro guarda `alexa.ask` con
la latencia (`ms`), pero no guarda la pregunta ni la respuesta.

## 4. Speakers y rutinas

En el panel → **Speakers** → **Nuevo speaker** (por ejemplo `Cocina`, slug `cocina`).
Aparece en Alexa como **Loro Cocina**.

Rutina en la app Alexa → **Más** → **Rutinas** → **+**:
- **Cuando**: **Dispositivo inteligente** → *Loro Cocina* → **Abierto**.
- **Acción**: **Skills** → *Loro*. Si no aparece: **Personalizada** →
  `abre mi loro`.
- **Desde**: el Echo Dot de la cocina.

Asociar el Echo con el Speaker: en el panel tocá **Emparejar** y en los
siguientes 2 minutos tocá **Probar** (o decí "Alexa, abre mi loro" en ese Echo).
El primer Echo que abre la skill queda asociado. Con 2 Echo Dot, creá dos
Speakers, dos rutinas y emparejalos de a uno.

Routine Triggers: igual, pero la rutina hace lo que quieras (luces, música…) y
no abre la skill. El panel tiene la guía paso a paso en **Guía de rutinas**.

## 5. Uso de la API

Creá un token en **Tokens** con el permiso mínimo. Permisos: `announce:<speaker>`,
`trigger:<trigger>`, `flow:<flow>`, `*` en vez del nombre para todos, `read`
para consultar. El token se ve una sola vez; se guarda hasheado y se puede revocar.
Siempre en el header `Authorization`, nunca en la URL.

```bash
export LORO=https://loro.hiletsconnect.com.ar
```

```bash
read -rs LORO_TOKEN && export LORO_TOKEN
```

Hacer hablar a un Echo:

```bash
curl -s -X POST $LORO/v1/announce -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -d '{"speaker":"cocina","text":"La comida está lista"}'
```

Con audio antes del texto (MP3 por HTTPS, MPEG-2, 48 kbps, 16/22,05/24 kHz) y voz:

```bash
curl -s -X POST $LORO/v1/announce -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -d '{"speaker":"cocina","audioUrl":"https://ejemplo.com/campana.mp3","text":"Hola","voice":"Lupe"}'
```

Con un sonido de la biblioteca de Alexa (sin alojar nada; la lista está en el
panel, nodo Sonido, o en `packages/protocol/src/sounds.ts`):

```bash
curl -s -X POST $LORO/v1/announce -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -d '{"speaker":"cocina","sound":"home/amzn_sfx_doorbell_chime_01","text":"Hay una persona en la puerta"}'
```

Ejecutar una rutina:

```bash
curl -s -X POST $LORO/v1/trigger -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -d '{"trigger":"luces-patio"}'
```

Ejecutar un Flow con variables (en el Flow: `{{quien}}`):

```bash
curl -s -X POST $LORO/v1/flow -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -H "Idempotency-Key: $(openssl rand -hex 16)" -d '{"flow":"timbre","variables":{"quien":"el cartero"}}'
```

Consultas (token con `read`):

```bash
curl -s $LORO/v1/devices -H "Authorization: Bearer $LORO_TOKEN"
```

```bash
curl -s $LORO/v1/flows -H "Authorization: Bearer $LORO_TOKEN"
```

```bash
curl -s $LORO/v1/runs/ID_DE_LA_EJECUCION -H "Authorization: Bearer $LORO_TOKEN"
```

Respuestas:

| Código | `error` | Significado |
|---|---|---|
| 202 | — | Aceptado. En announce/trigger, el puente ya confirmó la activación. |
| 400 | `invalid-body`, `bad-idempotency-key` | Datos inválidos (el detalle viene en `issues`). |
| 401 / 403 | `unauthorized`, `forbidden` | Token inválido/revocado o sin permiso para ese recurso. |
| 404 | `not-found` | No existe el Speaker, Trigger o Flow. |
| 409 | `idempotency-in-progress` | Otro pedido con la misma clave todavía se está procesando. |
| 422 | `idempotency-mismatch`, `invalid-flow` | Misma clave con otro cuerpo, o Flow inválido. |
| 429 | `rate-limited` | Demasiados pedidos (header `Retry-After`). |
| 503 | `bridge-offline` | loro-casa no está conectado. No se guarda nada. |
| 504 | `ack-timeout` | El puente no confirmó a tiempo. |

`Idempotency-Key` (opcional, 1–128 caracteres): reenviar el mismo pedido con la
misma clave devuelve la respuesta original con `idempotent-replayed: true` y no
ejecuta nada de nuevo. Los errores 5xx no se guardan, así que se pueden reintentar.

## 6. Flows

Panel → **Flows** → **Nuevo flow**. Arrastrá nodos desde la paleta y conectá las
salidas. **Validar** revisa el Flow; **Guardar** crea una versión nueva;
**Probar** lo ejecuta y muestra el estado de cada nodo.

- Nodos: **Hablar**, **Sonido** (biblioteca oficial de Alexa con vista previa,
  o un MP3 propio), **Preguntar**, **Rutina**, **Esperar**, **Condición**,
  **Variable** y **Pedido web**.
- Sonido y Hablar consecutivos en el mismo parlante se juntan en **un solo anuncio**
  (el timbre: campana + "Hay una persona en la puerta" en una sola activación).
- **Audio propio:** en Sonido → **MP3 propio** → **Subir audio** (cualquier formato,
  hasta 15 MB) o pegá un link y tocá **Convertir este link**. Loro lo convierte con
  ffmpeg al formato que pide Alexa (MP3 MPEG-2, 48 kbps, 24000 Hz, hasta 240 s) y
  lo sirve en `https://<tu dominio>/media/<id>.mp3`. Si pegás un link sin convertir,
  el panel avisa cuando el formato no sirve. Si preferís convertirlo vos, Amazon
  recomienda: `ffmpeg -i entrada -ac 2 -codec:a libmp3lame -b:a 48k -ar 24000 -write_xing 0 salida.mp3`.
- Question deja la sesión abierta y sigue por `sí`, `no` o `sin_respuesta`.
- Web Request bloquea IPs privadas, `localhost` y redirecciones hacia ellas.
- Límites: 100 nodos por Flow, 200 pasos por ejecución, sin ciclos.
- Las ejecuciones sobreviven reinicios: quedan en Postgres y se retoman.

## 7. Timbre con ESP32

Ver [firmware/timbre/README.md](firmware/timbre/README.md).

## 8. Home Assistant

Loro puede **controlar** Home Assistant (prender, apagar, abrir, escenas, scripts…) y **leer**
el estado de cualquier entidad. Lo hace loro-casa, que está en tu red, contra la API REST local
de HA (`/api/states`, `/api/services/<dominio>/<servicio>`). La nube nunca habla con HA directo,
no se abre ningún puerto y el token queda solo en `/etc/loro/casa.env`.

- **Panel → Home Assistant:** estado de la conexión, lista de entidades con botones y **Voz**
  para crear una acción de voz en un clic.
- **Flows:** nodo **Home Assistant** (controla una entidad, con datos extra opcionales como
  `{"brightness_pct": 40}`) y nodo **Estado de HA** (guarda el estado en una variable:
  `{{puerta.state}}`, `{{puerta.attributes.temperature}}`). Los dos tienen salidas `ok` y `error`.
- **Voz:** una acción de tipo Home Assistant apunta a una entidad y el verbo decide:
  «prendé / activá / abrí» → prender o abrir, «apagá / cerrá» → apagar o cerrar, sin verbo → alternar.
  Por ejemplo: «Alexa, pedile a mi loro que apague la luz del living».
- **Seguridad:** por defecto Loro **no** puede controlar cerraduras ni alarmas. La lista de
  dominios permitidos está en `LORO_HA_DOMAINS` (ver `deploy/casa.env.example`).

### Conectarlo

1. En Home Assistant: tu **perfil** (abajo a la izquierda) → **Seguridad** → **Tokens de acceso
   de larga duración** → **Crear token** → nombre `loro` → copialo (HA lo muestra una sola vez).
2. En el LXC de loro-casa, comprobá que llega a HA (tiene que responder `401`, que significa
   "llego pero falta el token"):

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://IP-DE-HA:8123/api/
```

3. Actualizá loro-casa:

```bash
cd /opt/loro && git pull && npm ci --omit=dev && chown -R loro:loro /opt/loro
```

4. Agregá a `/etc/loro/casa.env` (con `nano`) `LORO_HA_URL=http://IP-DE-HA:8123` y
   `LORO_HA_TOKEN=` con el token, y reiniciá:

```bash
systemctl restart loro-casa && journalctl -u loro-casa -n 20
```

   Tenés que ver una línea `"kind":"ha","configured":true`. En el panel, **Home Assistant** pasa
   a **Conectado**.

## Copias de seguridad

- **Postgres** (Speakers, Flows, tokens, registro): en Railway, la base →
  **Backups** si tu plan lo ofrece, o desde tu máquina con la URL pública de la
  base (Variables → `DATABASE_PUBLIC_URL`, no la pegues en ningún lado):

```bash
pg_dump --no-owner --format=custom "$DATABASE_PUBLIC_URL" -f loro-$(date +%F).dump
```

- **Identidad Matter** (si se pierde hay que volver a emparejar): en el LXC,

```bash
systemctl stop loro-casa && tar -czf /root/loro-matter-$(date +%F).tgz /var/lib/loro /etc/loro && systemctl start loro-casa
```

  o un backup `vzdump` del contenedor desde Proxmox. Guardalo cifrado: contiene
  el token del puente.

## Problemas comunes

| Síntoma | Qué revisar |
|---|---|
| `503 bridge-offline` | `journalctl -u loro-casa -f` en el LXC. ¿`BRIDGE_TOKEN` coincide? ¿`LORO_CLOUD_URL` es `wss://…/bridge`? |
| El puente no aparece al emparejar | El LXC tiene que estar en la misma red/VLAN que los Echo y con IPv6 (`ip -6 addr`). Si hay varias interfaces, `MATTER_MDNS_NETWORKINTERFACE`. |
| La rutina no corre | ¿La rutina usa **Abierto** del sensor correcto? Probá el Routine Trigger desde el panel y mirá el historial de la rutina en la app. |
| El Echo dice "todavía no está asociado" | Panel → Speakers → **Emparejar** y abrí la skill en ese Echo dentro de 2 minutos. |
| El Echo dice "No hay mensajes." | El mensaje venció (30 s) o lo tomó otra apertura. Mirá **Registro**. |
| La skill dice que hubo un problema | Registro → eventos `alexa.*`. ¿`ALEXA_SKILL_ID` es el correcto? ¿El endpoint es `/alexa`? |
| `/health` responde con `cf-ray` | El CNAME quedó proxied (naranja): pasalo a DNS only. |
| Audio no suena | MP3 MPEG-2, 48 kbps, 16000/22050/24000 Hz, por HTTPS con certificado válido. |

## Borrar todo

1. App Alexa: borrá las rutinas de Loro y luego **Dispositivos** → *Loro* (el
   puente) → **Eliminar**. Se van todos los endpoints.
2. Consola de Alexa: skill Loro → **Delete**.
3. Cloudflare: borrá el registro `CNAME loro`.
4. Railway: proyecto → **Settings** → **Danger** → **Delete Project** (borra el
   servicio, la base y sus datos).
5. Proxmox: `systemctl disable --now loro-casa` y borrá el contenedor.
6. Borrá tus copias de seguridad y el token guardado en el ESP32 (volvé a
   flashearlo o borrá la flash con `pio run -t erase`).

## Desarrollo

Requiere Node.js 22.13+ (producción: 24 LTS) y, para los tests, un Postgres local
(`TEST_DATABASE_URL`, por defecto `postgres://loro:loro@127.0.0.1:5432/loro_test`).

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run build
```

Servidor local (panel en `packages/panel`, `npm run -w @loro/panel dev`):

```bash
DATABASE_URL=postgres://loro:loro@127.0.0.1:5432/loro_dev BRIDGE_TOKEN=dev-bridge-token-0000 ALEXA_SKILL_ID=amzn1.ask.skill.dev INSECURE_COOKIES=1 npm run -w @loro/cloud start
```

Mediciones de latencia y repetición, y qué hacer si Alexa no acepta algo:
[docs/mediciones.md](docs/mediciones.md).

Los tests cubren: firma de Alexa (incluye los ejemplos de URL de la
documentación), vencimiento y consumo atómico concurrente, que dos Echos no se
crucen, idempotencia, permisos y rate limit, reconexión y deduplicación del
puente, motor de Flows (fusión de audio y voz, reanudación tras reinicio,
preguntas, SSRF). El puente Matter real se prueba en el LXC: este repo se
desarrolló en un entorno sin IPv6.
