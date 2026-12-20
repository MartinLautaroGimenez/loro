# Mediciones y validación física

Lo que los tests automáticos no pueden comprobar: cuánto tarda Alexa en correr
la rutina, cada cuánto se puede repetir un disparo y si acepta el puente.

## Checklist de la primera prueba

| Pregunta | Cómo se ve | Resultado |
|---|---|---|
| ¿Alexa acepta el puente con Vendor ID de prueba 0xFFF1? | La app termina de agregar *Loro* sin error | |
| ¿Aparecen los endpoints "Loro …" como sensor de contacto? | Dispositivos → Sensores | |
| ¿La skill en desarrollo aparece en Rutinas → Acción → Skills? | Si no, usar **Personalizada** → `abre mi loro` | |
| ¿Qué `locale` llega? | Registro → `alexa.launch` → `locale` | |
| ¿La rutina responde desde el Echo elegido en **Desde**? | Habla el Echo correcto | |

## Latencia

En el panel → **Registro**, cada anuncio deja:

- `announce.activated` con `ackMs`: cuánto tardó loro-casa en confirmar.
- `alexa.launch` con `sinceCreatedMs`: **demora total** desde el `POST` hasta
  que Alexa abrió la skill (a eso sumale ~1 s de habla).

Con un token `announce:cocina` en `$LORO_TOKEN`:

```bash
for i in $(seq 10); do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" -X POST $LORO/v1/announce -H "Authorization: Bearer $LORO_TOKEN" -H "Content-Type: application/json" -d "{\"speaker\":\"cocina\",\"text\":\"Prueba $i\"}"; sleep 10; done
```

## Intervalo mínimo de repetición

Repetí el bucle con `sleep 1`, `2`, `5` y `10` y contá cuántos `alexa.launch`
con `delivered: 1` aparecen. Los mensajes que no llegan vencen a los 30 s (no
quedan dando vueltas).

| Intervalo | Enviados | Hablados | Mediana `sinceCreatedMs` | Máx |
|---|---|---|---|---|
| 1 s | 10 | | | |
| 2 s | 10 | | | |
| 5 s | 10 | | | |
| 10 s | 10 | | | |

El sensor de contacto vuelve a *cerrado* solo después de
`LORO_CONTACT_PULSE_MS` (1000 ms por defecto); los disparos al mismo endpoint
se encolan, no se pisan. Si Alexa pierde disparos seguidos, probá subir el
pulso a 2000 ms en `/etc/loro/casa.env` y `systemctl restart loro-casa`.

## Si algo falla (sin Lambda ni APIs no oficiales)

| Falla | Alternativa |
|---|---|
| Alexa no acepta el puente sin certificar | No hay salida limpia sin Smart Home ni API interna: frenamos y decidimos. |
| El puente no anda pero un dispositivo Matter suelto sí | Un nodo Matter por endpoint (más emparejamientos). |
| La skill en desarrollo no aparece en Skills | Acción **Personalizada** con `abre mi loro`. |
| La demora es mucha | Bajar `LORO_CONTACT_PULSE_MS` y medir de nuevo; revisar el Wi-Fi del Echo. |
