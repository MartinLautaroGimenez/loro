# Loro

Puente personal entre HTTP y las rutinas de Alexa, sin AWS.

```
curl ─► loro-cloud (Railway) ─WSS─► loro-casa (LXC, Matter) ─► Alexa ejecuta la rutina
                ▲                                                   │
                └──────── LaunchRequest de la skill "mi loro" ◄─────┘
```

- **loro-cloud** (`packages/cloud`): API, endpoint HTTPS de la skill Custom y
  WebSocket del puente. TypeScript + Fastify.
- **loro-casa** (`packages/casa`): puente Matter con matter.js. Abre una
  conexión WSS **saliente**; no expone puertos a internet.
- **protocol** (`packages/protocol`): mensajes entre ambos.

Estado: **Fase 0** (prueba mínima). Guía completa y pasos manuales en
[docs/fase0.md](docs/fase0.md).

## Desarrollo

Requiere Node.js 22.13 o superior (en producción, 24 LTS).

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

Los secretos van en variables de entorno (ver `deploy/*.env.example`), nunca
en el repo.
