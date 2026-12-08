# Canary runbook: Rust sticker encoder

Operational steps to take the audio-sticker encoder from 0 % to 100 % Rust
without sending a broken sticker. The mechanism lives in
[`STICKER_SIDECAR.md`](./STICKER_SIDECAR.md); this page is the checklist.

## Current default

`STICKER_ENGINE=ts` (TypeScript, kill switch). Nothing changes until the
operator opts in.

## Prerequisites

- The sidecar reports `available: true` in `GET /api/metrics/stickers`.
- `shadow` mode has run long enough to have parity data: hash-equal rate at
  100 % and size ratio p95 within ±10 % of TS.
- The hourly history table is receiving rows (see `canary history` below).

## Rollout

| Step | Configuration                                       | Minimum evidence before moving on                                 |
| ---- | --------------------------------------------------- | ----------------------------------------------------------------- |
| 0    | `STICKER_ENGINE=shadow`, rate `0.05`                | hash-equal 100 %, SSIM ≥ 0.98 if enabled, no decode errors        |
| 1    | `STICKER_ENGINE=canary`, `STICKER_CANARY_PERCENT=5` | 24 h: failure rate ≤ 1 %, fallback rate ≤ 2 %, p95 ≤ TS p95 × 1.2 |
| 2    | `STICKER_CANARY_PERCENT=50`                         | 72 h with the same thresholds                                     |
| 3    | `STICKER_CANARY_PERCENT=100`                        | 2 weeks green, then retire the TS path in a separate PR           |

Every step needs a restart: the percentage is read at boot. Change one
variable at a time and write down the instant in the evidence log.

## What to watch

`GET /api/metrics/stickers` (live window):

- `engine.active`: expected `RUST` with `canary: true`.
- `byEngine.rust.count` / `byEngine.ts.count`: must match the configured
  percentage within sampling noise.
- `fallback.count` and `fallback.byReason`: a rising `spawn`, `timeout` or
  `decode` reason means the sidecar is unhealthy.
- `failure.rate`: stickers that produced no output at all.
- `durationMs`: compare p95 against the TS-only baseline.

`GET /api/metrics/stickers/history?hours=168` (persisted hours):

- One row per active hour with the engine, canary percentage and the
  Rust/TS split, so a restart does not erase the evidence.
- Compare the 5 %, 50 % and 100 % windows side by side.

Panel: **Stickers** tab → engine card, latency table and **Canary history**.

## Abort criteria

Roll back to `STICKER_ENGINE=ts` and restart if any of these happens:

- `failure.rate` above 1 % over a full hour.
- `fallback.rate` above 5 % for two consecutive hours.
- A parity regression: hash-equal rate below 100 % or SSIM p95 below 0.98.
- Sidecar crashes, restart loops or `available: false`.

The kill switch is per process: TS never depends on Rust for a successful
sticker, so a rollback only costs one restart.

## Evidence log

Keep one line per step in the PR or an issue:

```
2026-12-08T18:00Z  canary 5%   samples=1200 rust=61 ts=1139 fallback=0.8% fail=0.0% p95=210ms
2026-12-09T18:00Z  canary 50%  samples=1350 rust=671 ts=679  fallback=0.9% fail=0.1% p95=205ms
...
```

## Retiring the TS path

Only after two weeks at 100 % with the thresholds above:

1. Remove `img2webp`/TS audio-encode fallback from the audio sticker path.
2. Keep `STICKER_ENGINE=ts` as an emergency switch until the Rust path has its
   own independent fallback (or accept a hard dependency on the sidecar).
3. Update `STICKER_SIDECAR.md`, `ROADMAP.md` and the CHANGELOG.
