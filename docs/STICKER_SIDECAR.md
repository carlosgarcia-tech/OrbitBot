# Sticker sidecar contract

Status: **implemented for week 5**. The TypeScript pipeline is still the
default; the sidecar is opt-in through `STICKER_ENGINE=rust` (or sampled with
`STICKER_ENGINE=shadow`).

Scope is deliberately narrow: the sidecar encodes an animated WebP from PNG
frames and its exact per-frame delays. It does **not** download media, extract
frames, search the size/quality ladder, build pack EXIF, crop, or touch SQLite.
Node keeps ffmpeg extraction, `animatedStickerFitter`, the byte budget and the
WhatsApp send path; only the encode step swaps.

---

## 1. Transport and framing

The sidecar is a long-lived child process started with `--stdio`. Messages are
binary-safe, length-prefixed frames over stdin/stdout; no newline or JSON-only
framing, because the payload is binary PNG data.

```
request  := headerLength:u32be  header:utf8(json)  payload:u8[payloadLength]
response := headerLength:u32be  header:utf8(json)  payload:u8[payloadLength]
```

- `headerLength` and `payloadLength` are unsigned 32-bit big-endian.
- The header is a UTF-8 JSON object; it must not contain a BOM.
- `payloadLength` is a header field, not implied by the frame size.
- Maximum header size: **64 KiB**. Larger headers are `E_PROTOCOL`.
- The sidecar must not write logs to stdout; stdout is protocol-only. Logs go
  to stderr.

### Request header

```json
{
  "id": 42,
  "op": "encode",
  "protocol": 1,
  "payloadLength": 1048576,
  "width": 320,
  "height": 320,
  "quality": 75,
  "loop": 0,
  "frames": [
    { "bytes": 12345, "delayMs": 66 },
    { "bytes": 12890, "delayMs": 67 }
  ]
}
```

`op` is one of `hello`, `encode`, `ping`, `shutdown`. `frames[].bytes` is the
PNG length inside the payload and `frames[].delayMs` is how long that frame
stays on screen. The sum of every `bytes` must equal `payloadLength`.

### Response header

```json
{
  "id": 42,
  "ok": true,
  "protocol": 1,
  "payloadLength": 77734,
  "code": "OK",
  "durationMs": 41,
  "meta": {
    "width": 320,
    "height": 320,
    "frames": 10,
    "bytes": 77734,
    "encoder": "orbit-sticker/0.1.0"
  }
}
```

On failure, `ok` is `false`, `payloadLength` is `0` and `code` is one of the
error codes below. `message` is optional human context and must not be parsed.

---

## 2. Handshake

1. Node spawns the binary with `--stdio`.
2. Node sends `hello` with `protocol: 1`, `client` and `capabilities`.
3. The sidecar answers with `ok: true`, `server: "orbit-sticker/<version>"` and
   capabilities (`webp-anim`, `png-frames`).
4. Any protocol mismatch, non-zero exit or 2-second silence makes Node fall
   back to TS (or disables shadow sampling) for that boot.

The handshake is repeated after a restart. A restarted sidecar starts with no
state: every `encode` is self-contained.

---

## 3. Encode payload

`payload` is the concatenation of the PNG frames listed in the header, in
order:

```
payload := frame[0] || frame[1] || ... || frame[n-1]
frame[i] := PNG bytes, `frames[i].bytes` long
```

Rules:

- All frames must decode to the declared `width` and `height`.
- PNG with an alpha channel is required for transparency; palette and 16-bit
  images are normalised to 8-bit RGBA inside the sidecar.
- `quality` is 0–100 and maps to libwebp's quality.
- `loop` is 0 for infinite or a positive count.
- Frame timing is exact: the sidecar preserves every `delayMs` and flushes the
  last frame at the total duration.
- The response payload is the encoded WebP bytes (animated or still).

Node owns the ladder: it encodes one rung at a time, checks the byte budget and
re-encodes with lower size, fps or quality. The sidecar never searches for a
size budget on its own, which keeps timing and fallback deterministic.

---

## 4. Timeouts, concurrency and limits

| Item | Value |
|---|---|
| Handshake timeout | 2 s |
| Encode soft timeout | 30 s |
| Concurrent requests | 1 (Node serialises) |
| Max frames | 1 000 |
| Max frame dimension | 1 024 px |
| Max pixels per frame | 1 048 576 |
| Max PNG per frame | 16 MiB |
| Max input payload | 64 MiB |
| Max output payload | 8 MiB |
| Max header | 64 KiB |
| Max frame delay | 60 s |
| Max total duration | 600 s |
| Restart budget | 3 per hour |
| Cooldown after budget | 5 min |

A limit violation is rejected **before** allocating the payload; the sidecar
must not trust `payloadLength` blindly. The Node client also rejects a response
header over 64 KiB or an output over 8 MiB.

---

## 5. Error codes

| Code | Meaning | Node reaction |
|---|---|---|
| `E_PROTOCOL` | Bad framing, unknown op or malformed header | Disable Rust, fall back |
| `E_VERSION` | Unsupported protocol | Disable Rust, fall back |
| `E_TIMEOUT` | Soft timeout expired | Kill, fall back, restart |
| `E_LIMIT_FRAMES` | `frames` over the cap | Fall back for this request |
| `E_LIMIT_PIXELS` | Dimensions over the cap | Fall back for this request |
| `E_LIMIT_BYTES` | Payload or output over the cap | Fall back for this request |
| `E_DECODE` | A PNG frame is malformed | Fall back for this request |
| `E_ENCODE` | libwebp failed | Fall back for this request |
| `E_UNSUPPORTED` | Valid request the build cannot encode | Fall back for this request |
| `E_CRASH` | Process exited or signal | Restart, then fall back |
| `E_UNAVAILABLE` | Binary not found | Disable Rust for the boot |
| `E_COOLDOWN` | Restart budget exhausted | Use TS until the cooldown ends |

`E_DECODE`, `E_ENCODE`, `E_UNSUPPORTED` and `E_LIMIT_*` fall back per request
and increment `fallback` metrics. `E_PROTOCOL`, `E_VERSION`, `E_CRASH`,
`E_TIMEOUT` and `E_UNAVAILABLE` mark Rust unavailable; repeated failures open
the cooldown where every request goes straight to TS.

---

## 6. Fallback and kill switch

- `STICKER_ENGINE=ts` (default): never spawn the sidecar.
- `STICKER_ENGINE=rust`: try the sidecar; any failure falls back to TS for that
  request and records the reason in the sticker metrics.
- `STICKER_ENGINE=shadow`: the user always receives the TS output; a fraction
  of rungs is re-encoded by Rust in the background.
  - `STICKER_SHADOW_RATE` (0–1, default `0.01`) sets the sampling rate.
  - `STICKER_SHADOW_SSIM=true` adds the ffmpeg SSIM pass (off by default).
- `STICKER_ENGINE=canary`: routes `STICKER_CANARY_PERCENT` (0–100, default `5`)
  of the requests to Rust and keeps the rest on TS. Every failed Rust request
  falls back to TS individually and records its reason, so the canary never
  sends a broken sticker.
  - Rollout: `5` → `50` → `100`, changing the variable and restarting between
    steps. Watch the `byEngine` split and the fallback rate at
    `GET /api/metrics/stickers`.
  - A `STICKER_CANARY_PERCENT=100` behaves like `rust`; `0` keeps TS.
- `STICKER_SIDECAR_PATH` overrides binary discovery. Without it, Node checks
  `native/target/release/orbit-sticker`, `native/target/debug/orbit-sticker`
  and `bin/orbit-sticker` under the working directory and the app root.
- If the sidecar is unavailable at startup, `stickerEngine.ts` resolves to TS
  with `reason: rust-not-available`; the panel exposes the decision at
  `GET /api/metrics/stickers`.
- Kill switch: set `STICKER_ENGINE=ts` and restart. No code change, no deploy.

---

## 7. Packaging and CI matrix

Binary name: `orbit-sticker` (the protocol is versioned, not the file name).

| Target | Libc | Built on | Notes |
|---|---|---|---|
| `linux-amd64` | glibc | `ubuntu-latest` | Docker/compose default |
| `linux-arm64` | glibc | `ubuntu-24.04-arm` | Native runner |
| `termux-aarch64` | bionic | Termux `cargo` | No glibc; validate on a real device |

Rules:

- CI runs `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test` and a
  release build on `amd64` and `arm64`; a failure blocks the release.
- `sticker-harness` builds the release binary and runs
  `npm run sticker:parity -- --engines ts,rust` against every fixture.
- The Docker image builds the sidecar in its own stage and copies the binary to
  `/app/bin/orbit-sticker`; the image growth must stay under 15 MB.
- Termux builds from source; it is the only target not covered by the Docker
  matrix.

---

## 8. Rollback plan

1. Set `STICKER_ENGINE=ts` and restart the bot; no data migration involved.
2. If a release is already in production, roll back to the previous image tag;
   the sidecar is optional and never owns persistent state.
3. Keep the last known-good sidecar checksum in the release notes.
4. After a rollback, the parity harness must reproduce the failing fixture
   before the flag is enabled again.

The step-by-step rollout, thresholds and abort criteria are in
[`CANARY_RUNBOOK.md`](./CANARY_RUNBOOK.md).

---

## 9. Observability

Every request contributes one sticker sample with `engine`, `kind`,
`durationMs`, `cpuSeconds`, `rssPeakBytes`, `inputBytes`, `outputBytes` and
`ok`. The panel aggregates p50/p95/p99, failure rate, size buckets and a
per-engine split.

`GET /api/metrics/stickers` adds:

- `engine`: `requested`, `active`, `fallback`, `shadow`, `canary`,
  `canaryPercent` and `reason`.
- `sidecar`: availability, path, build, last error and cooldown.
- `fallback`: count, rate and a per-code breakdown.
- `shadow`: sample count, failures, size-ratio p50/p95/max, SSIM p50/p95 and
  hash-equality rate.

`GET /api/metrics/stickers/history?hours=168` returns the persisted hourly
snapshots (oldest first, 7 days by default, `hours` capped at 720):

- `capturedAt`, `engine`, `canaryPercent`, `sampleCount`.
- `durationP50`, `durationP95`, `durationP99`, `outputP95`.
- `rustCount`, `tsCount`, `fallbackCount`, `fallbackRate`, `failureCount`,
  `failureRate`.

The hourly cleanup stores one row when the window has samples and prunes rows
older than 30 days, so a multi-day 5 → 50 → 100 rollout can be compared after a
restart. Idle hours store nothing. The panel's **Canary history** table renders
the last 7 days.

The endpoint is served by the web panel (`PANEL_PORT`, default `3000`)
under the existing `PANEL_WEBHOOK_TOKEN` gate, and the panel's **Stickers**
tab renders it. There is no second, unauthenticated metrics server.

Every completed sticker also writes one log line naming the backend that
actually produced it:

```
[StickerService] sticker kind=audio engine=rust
```

`engine=rust` only appears for audio stickers; image and video stickers always
report `ts` because the sidecar never handles them. A line saying `engine=ts`
after an audio sticker means that operation fell back (the fallback warning and
`/api/metrics/stickers` carry the reason).
