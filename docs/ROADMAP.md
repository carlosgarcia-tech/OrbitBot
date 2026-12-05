# OrbitBot — Roadmap de mejoras

> Estado de referencia: **v10.0.0** (2026-12-04). Plan vivo: cada semana se cierra con una PR, tests verdes y, si aplica, release.

Este documento ordena el trabajo que queda después de la semana 1. No es un calendario contractual: las semanas son bloques de esfuerzo con un criterio de salida verificable. Si un bloque descubre un bloqueo (por ejemplo, Termux/arm64), se ajusta el orden antes de abrir el siguiente.

## Cómo leerlo

- **Semana 1** ya está cerrada y publicada.
- Cada bloque tiene objetivo, tareas, criterio de salida y riesgos.
- Una tarea solo se marca `[x]` cuando el código, los tests y la documentación están en `main`.
- El trabajo de Rust se limita al **encoder WebP animado + ladder de ajuste**. No se reescriben SQLite, el pipeline de mensajes, los subbots ni el canvas.

## Estado actual

| Área | Estado |
|---|---|
| Runtime y build | Node 24, `dist/` compilado, Docker multi-stage |
| Persistencia principal | `node:sqlite` con WAL |
| Panel | Solo loopback por defecto; auth y CORS endurecidos |
| Medios | Sin `sharp` ni `wa-sticker-formatter`; WebP animado con `node-webpmux` + canvas/libwebp WASM |
| Termux/arm64 | Código compatible; imagen arm64 validada; **falta dispositivo Termux real** |
| `DB_TYPE=json` | Retirado en v10.0.0; migración automática a SQLite |
| Rust | Baseline, contrato y sidecar v0 implementados; shadow y CI listos para revisión |

## Resumen

| Semana | Estado | Foco | Criterio de salida |
|---|---|---|---|
| **1** | ✅ Cerrada | Plataforma, panel, SQLite, build, medios sin `sharp` | v9.1.0 en `main`, CI y release verdes |
| **2** | 🟡 Casi cerrada | Termux/arm64, Docker multi-arch, `sharp` transitivo | Docker multi-arch y smoke arm64 verdes; falta dispositivo Termux real |
| **3** | ✅ Cerrada | Retirar `DB_TYPE=json` y migrar a SQLite | Solo SQLite/Mongo; migración y e2e verdes (v10.0.0) |
| **4** | ✅ Cerrada | Baseline, paridad y contrato del sidecar | Métricas, fixtures, arnés y flag `STICKER_ENGINE` listos |
| **5–6** | 🟡 En revisión | Sidecar Rust v0 (WebP animado) + shadow mode | Sidecar, shadow y CI listos; falta CI verde y validación Termux |
| **7–8** | ⏳ Pendiente | Canary y retirada del path TS | 100 % durante 2 semanas con métricas objetivo |

**Estimación:** 3 semanas de preparación antes de escribir Rust (2–4) y 4–5 semanas de integración/rollout. Total: **7–8 semanas** desde v9.1.0, sin contar imprevistos de Termux/arm64.

---

## Semana 2 — Termux/arm64 y plataforma

**Objetivo:** que la instalación en Termux y la imagen Docker arm64 sean reproducibles, y que el `sharp` transitivo de Baileys no rompa la instalación.

### Tareas

- [x] Revisar `install-termux.sh`: evitar que npm instale el peer `sharp` de Baileys (`--omit=peer` o equivalente), conservar el lockfile cuando sea posible y mantener el fallback de instalación mínima.
- [ ] Verificar en Termux real: `npm ci`, `npm run postinstall`, arranque con `tsx`, stickers estático/animado, `!saudio` y `!dev`. **Bloqueado: sin dispositivo Termux disponible.**
- [x] Confirmar que `img2webp`/`libwebp` están disponibles y que el comando responde `IMG2WEBP_MISSING` con un mensaje claro si faltan.
- [x] Añadir build multi-arch (`linux/amd64,linux/arm64`) en CI y en el workflow de release.
- [x] Añadir un smoke test de la imagen arm64: importar `@napi-rs/canvas`, `@resvg/resvg-js`, `node-webpmux` y comprobar `ffmpeg`.
- [x] Actualizar README/`docs/ORBITBOT.md` con el resultado real de Termux y las limitaciones que queden.

### Criterio de salida

- `npm run check`, `npm test` y `npm audit --omit=dev --audit-level=high` verdes.
- Instalación en Termux completada sin `sharp`.
- Imagen `linux/arm64` construida y smoke test OK.
- CI de la PR verde y documentación actualizada.

### Riesgos

- `sharp` puede seguir apareciendo por otra dependencia transitiva.
- `@napi-rs/canvas`/`@resvg/resvg-js` pueden requerir binarios distintos en bionic (Termux) y glibc (Docker).
- El build arm64 bajo QEMU puede ser lento; si el coste en cada PR es alto, se ejecuta en `main`/release y se deja un smoke local documentado.

---

## Semana 3 — Retirar `DB_TYPE=json`

**Objetivo:** eliminar el backend JSON legacy y dejar una sola ruta de datos principal (SQLite), con MongoDB opcional.

### Tareas

- [x] Añadir migración explícita de `data/database.json` a SQLite (una sola ejecución, idempotente y con backup).
- [x] Eliminar `JsonDatabase`, `BatchWriter` y la opción `json` de `DB_TYPE` en config, `.env.example`, README y `docs/DATABASE.md`.
- [x] Rehacer `tests/e2e/harness/boot.ts`, que hoy fuerza `DB_TYPE=json` para evitar arrancar SQLite, usando una base SQLite temporal.
- [x] Actualizar tests de entorno y de base de datos; añadir regresión para la migración y para el rechazo de `DB_TYPE=json`.
- [x] Decidir el nivel SemVer: retirar un backend es **breaking** (probablemente 10.0.0) o se hace con una ventana de deprecación documentada.

**Resultado:** v10.0.0. `DB_TYPE=json` ya no es válido y cae a SQLite; la migración se dispara con `DB_TYPE=json` o `MIGRATE_JSON_DB=true`, deja copia en `data/backups/db_backup_<ts>.json` y marca `legacy_migrations`. Se añadieron las tablas `nsfw_toggle`, `game_state` y el soporte de colecciones `(key, data)` que antes se perdían en SQLite.

### Criterio de salida

- Solo quedan `sqlite` y `mongodb` como backends.
- La migración desde JSON está probada con datos reales de fixture.
- e2e y suite completa verdes sin `DB_TYPE=json`.

### Riesgos

- Usuarios con `data/database.json` activo pueden perder datos si la migración no es cuidadosa.
- El harness e2e dependía del backend JSON; ya usa una base SQLite temporal.

---

## Semana 4 — Baseline, paridad y contrato del sidecar

**Objetivo:** medir el pipeline actual y preparar todo lo necesario para comparar Rust contra TypeScript sin cambiar el comportamiento.

### Tareas

- [x] Instrumentar métricas del pipeline de stickers: p50/p95, CPU-segundos por sticker, RSS pico, tasa de fallo y distribución de tamaño de salida.
- [x] Crear fixtures doradas: estático, animado, alpha, con audio, oversize y casos límite (1 frame, muchos frames, dimensiones impares).
- [x] Definir el contrato del sidecar: framing stdio, handshake de versión, timeouts, límites de frames/píxeles/bytes y códigos de error.
- [x] Crear el esqueleto del flag `STICKER_ENGINE=rust|ts` con fallback automático a TS.
- [x] Definir la matriz CI amd64/arm64 y el empaquetado de binarios (musl/glibc, Termux/bionic).
- [x] Documentar el plan de rollback y el kill switch.

**Resultado:** `sticker:benchmark` y `sticker:parity` reproducen la línea base y comparan SSIM/duración/hash sobre 9 fixtures. `STICKER_ENGINE` existe con fallback a TS y el panel expone `/api/metrics/stickers`. El contrato y la matriz de empaquetado están en `docs/STICKER_SIDECAR.md`; los números de referencia, en `docs/STICKER_BASELINE.md`.

### Criterio de salida

- Hay una línea base numérica reproducible.
- El arnés de paridad compara bytes, duración y SSIM sobre las fixtures.
- El flag existe y el path TS sigue siendo el default.
- El contrato y la matriz de empaquetado están documentados.

### Riesgos

- Sin baseline, cualquier mejora de Rust es una opinión.
- El IPC por stdio puede pesar más de lo previsto; el baseline debe medir también el coste de serialización.

---

## Semanas 5–6 — Sidecar Rust v0

**Objetivo:** implementar el encoder WebP animado + ladder de ajuste como sidecar de vida larga, detrás del flag y en shadow mode.

### Tareas

- [x] Crear `native/sticker-core` (lógica pura, sin I/O) y `native/sticker-cli` (framing stdio).
- [x] Implementar `WebPAnimEncoder` con límites de frames, píxeles, bytes y deadline.
- [x] Mantener el ladder de `animatedStickerFitter` en Node y usar el sidecar como encoder de una rung, con delays exactos.
- [x] Integrar `StickerEncoderClient` en `StickerService` sin cambiar su API pública, con override de motor para paridad.
- [x] Ejecutar shadow mode: Rust y TS en paralelo sobre tráfico muestreado, comparando tamaño, duración y SSIM.
- [x] Tests Rust (`cargo test`, `clippy`, `rustfmt`) y tests de integración Node.
- [x] Empaquetar el binario en Docker y CI (amd64/arm64); los artefactos de release quedan para el canary.

### Criterio de salida

- Paridad <0.1 %, fallback <1 % y sin regresiones de crash.
- El path TS sigue disponible y es el default.
- La imagen Docker no crece más de 15 MB.

### Riesgos

- Diferencias de versión de libwebp entre el binario Rust y el WASM actual.
- El binario debe funcionar en Termux/bionic y en Docker glibc/musl.
- Un crash del sidecar no puede tumbar Node; el cliente debe reiniciarlo o caer a TS.

---

## Semanas 7–8 — Canary y retirada del path TS

**Objetivo:** pasar el sidecar a producción de forma gradual y retirar el path TS solo con evidencia.

### Tareas

- [ ] Canary 5 % → 50 % → 100 % con fallback automático.
- [ ] Mantener el 100 % durante 2 semanas con paridad verde.
- [ ] Vigilar p95, CPU/sticker, RSS, tamaño de salida, fallback y crashes.
- [ ] Retirar el path TS del encoder animado si se cumplen las métricas.
- [ ] Actualizar documentación, CHANGELOG y release.

### Criterio de salida

- p95 −30 %, CPU/sticker −40 %, tamaño de salida +≤5 %, fallback <1 %, cero regresiones de crash.
- 2 semanas al 100 % sin incidentes.
- Release con el cambio y rollback documentado.

---

## Checklist antes de escribir Rust

- [ ] Baseline medido y reproducible.
- [ ] Fixtures doradas y arnés de paridad.
- [ ] Contrato stdio, timeouts, límites y fallback.
- [ ] Empaquetado amd64/arm64 y Termux/bionic.
- [ ] Flag `STICKER_ENGINE` y kill switch.
- [ ] Path TS estable y validado en Termux.
- [x] `DB_TYPE=json` retirado o con migración cerrada.
- [ ] Observabilidad de fallback, errores y latencia.
- [ ] Plan de rollback probado.

## Fuera de alcance

- Exponer el panel a Internet: queda interno por diseño; la guía futura está en `docs/PANEL_INTERNET.md`.
- Reescribir SQLite, el pipeline de mensajes, los subbots o el canvas en Rust.
- Eliminar FFmpeg: sigue siendo necesario para video, audio y miniaturas.
- Portar el módulo de medios completo: solo el encoder WebP animado y su ladder.

## Métricas objetivo

| Métrica | Objetivo |
|---|---|
| p95 de stickers | −30 % |
| CPU por sticker | −40 % |
| Tamaño de salida | +≤5 % |
| Divergencia de paridad | <0.1 % |
| Tasa de fallback | <1 % |
| Tamaño de imagen Docker | +≤15 MB |
| Regresiones de crash | 0 |

## Riesgos transversales

- **Termux/bionic:** binarios nativos y enlaces distintos a glibc; validar antes de Rust.
- **`sharp` transitivo:** Baileys lo declara como peer; el instalador debe evitar que rompa Termux.
- **Multi-arch:** el build arm64 bajo QEMU es lento; medir el coste en CI.
- **libwebp:** mantener la misma versión/semántica entre WASM y el binario Rust.
- **Datos:** la migración JSON → SQLite debe ser reversible y con backup.
- **Alcance:** no convertir el sidecar en una reescritura del módulo de medios.

## Referencias

- `docs/ORBITBOT.md` — pipeline de medios y comandos.
- `docs/DATABASE.md` — persistencia y migraciones.
- `docs/PANEL_INTERNET.md` — exposición futura del panel.
- `Dockerfile`, `docker-compose.yml`, `deploy.sh` — despliegue.
- `install-termux.sh` — instalación en Android.
- `.github/workflows/ci.yml` y `.github/workflows/release.yml` — CI y publicación.
- `src/services/media/StickerService.ts`, `src/services/media/webpAnimation.ts` — pipeline actual.
