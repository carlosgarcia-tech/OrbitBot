# Sticker sidecar contract

Status: **draft for week 5**. The TypeScript pipeline is still the default; this
document defines what the Rust sidecar must implement before any code is
written.

Scope is deliberately narrow: the sidecar encodes an animated WebP from raw
frames and runs the size/quality ladder. It does **not** download media, decode
videos, build pack EXIF, crop, or touch SQLite. Node keeps the input pipeline and
the WhatsApp send path.

---

## 1. Transport and framing

The sidecar is a long-lived child process started with `--stdio`. Messages are
binary-safe, length-prefixed frames over stdin/stdout; no newline or JSON-only
framing, because the payload is raw RGBA.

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
  "width": 512,
  "height": 512,
  "frames": 10,
  "fps": 15,
  "quality": 75,
  "loop": 0
}
```

`op` is one of `hello`, `encode`, `ping`, `shutdown`.

### Response header

```json
{
  "id": 42,
  "ok": true,
  "protocol": 1,
  "payloadLength": 77734,
  "code": "OK",
  "durationMs": 41,
  "meta": { "width": 512, "height": 512, "frames": 10, "quality": 75 }
}
```

On failure, `ok` is `false`, `payloadLength` is `0` and `code` is one of the
error codes below. `message` is optional human context and must not be parsed.

---

## 2. Handshake

1. Node spawns the binary with `--stdio`.
2. Node sends `hello` with `protocol: 1`, its own version and supported
   capabilities.
3. The sidecar answers `hello` with `ok: true`, its version, protocol and
   capabilities (`webp-anim`, `lossy`, `lossless`, `alpha`).
4. Any protocol mismatch, non-zero exit or 2-second silence disables Rust for
   that boot and falls back to TS.

The handshake is repeated after a restart. A restarted sidecar starts with no
state: every `encode` is self-contained.

---

## 3. Encode payload

`payload` is the concatenation of exactly `frames` RGBA buffers:

```
frame[i] := width * height * 4 bytes, row-major, top-left origin, no alpha
            premultiplication
```

Rules:

- All frames share `width` and `height`.
- `fps` is the target frame rate; the sidecar derives frame delays.
- `quality` is 0–100 and maps to libwebp's `quality`.
- `loop` is 0 for infinite or a positive count.
- The response payload is the encoded WebP bytes (animated or still).

Node owns the ladder: it retries with lower `width`, `fps` or `quality` and
sends one request per rung. The sidecar does not search for a size budget on its
own, which keeps timing and fallback deterministic.

---

## 4. Timeouts, concurrency and limits

| Item | Value |
|---|---|
| Handshake timeout | 2 s |
| Encode soft timeout | 30 s |
| Encode hard kill | 60 s (SIGKILL) |
| Idle shutdown | 10 min |
| Concurrent requests | 1 (Node serialises) |
| Max frames | 1 000 |
| Max frame dimension | 1 024 px |
| Max pixels per frame | 1 048 576 |
| Max input payload | 64 MiB |
| Max output payload | 8 MiB |
| Max header | 64 KiB |
| Restart budget | 3 per hour |

A limit violation is rejected **before** allocating the payload; the sidecar
must not trust `payloadLength` blindly.

---

## 5. Error codes

| Code | Meaning | Node reaction |
|---|---|---|
| `E_PROTOCOL` | Bad framing, unknown op or malformed header | Disable Rust, fall back |
| `E_VERSION` | Unsupported protocol/capability | Disable Rust until next boot |
| `E_TIMEOUT` | Soft timeout expired | Kill, fall back, restart |
| `E_LIMIT_FRAMES` | `frames` over the cap | Fall back for this request |
| `E_LIMIT_PIXELS` | Dimensions over the cap | Fall back for this request |
| `E_LIMIT_BYTES` | Payload or output over the cap | Fall back for this request |
| `E_ENCODE` | libwebp failed | Fall back for this request |
| `E_UNSUPPORTED` | Valid request the build cannot encode | Fall back for this request |
| `E_CANCELLED` | Node cancelled the request | Ignore, request already abandoned |
| `E_CRASH` | Process exited or signal | Restart, then fall back |

`E_ENCODE`, `E_UNSUPPORTED`, `E_LIMIT_*` and `E_TIMEOUT` fall back per request
and increment `fallback` metrics. `E_PROTOCOL`, `E_VERSION` and repeated crashes
open a **5-minute cooldown** where every request goes straight to TS.

---

## 6. Fallback and kill switch

- `STICKER_ENGINE=ts` (default): never spawn the sidecar.
- `STICKER_ENGINE=rust`: try the sidecar; any failure falls back to TS for that
  request and records the reason in the sticker metrics.
- If the sidecar is unavailable at startup, `stickerEngine.ts` resolves to TS
  with `reason: rust-not-available`; the panel exposes the decision at
  `GET /api/metrics/stickers`.
- Kill switch: set `STICKER_ENGINE=ts` and restart. No code change, no deploy.
- Week 5 shadow mode keeps `active=ts` and runs Rust on a copy of the frames to
  collect parity data without affecting users.

---

## 7. Packaging and CI matrix

Binary name: `orbit-sticker-<libc>-<arch>`.

| Target | Libc | Built on | Notes |
|---|---|---|---|
| `linux-amd64` | glibc | `ubuntu-latest` | Docker/compose default |
| `linux-arm64` | glibc | `ubuntu-24.04-arm` or buildx/QEMU | Native runner preferred |
| `linux-amd64-musl` | musl | `rust:alpine` | Fully static; Docker slim |
| `linux-arm64-musl` | musl | `rust:alpine` + QEMU | Fully static |
| `termux-aarch64` | bionic | Termux `cargo` | No glibc; validate on a real device |

Rules:

- Release artifacts are checksummed (`sha256`) and versioned with the app.
- The parity harness runs on `amd64` and `arm64` for every artifact; a failed
  parity job blocks the release.
- The Docker image ships the musl build matching its target architecture.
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

---

## 9. Observability

Every request contributes one sticker sample with `engine`, `kind`,
`durationMs`, `cpuSeconds`, `rssPeakBytes`, `inputBytes`, `outputBytes` and
`ok`. The panel aggregates p50/p95/p99, failure rate, size buckets and a
per-engine split. Shadow mode adds `parity` fields (SSIM, duration delta, size
ratio) without changing the user-visible output.
