# Sticker baseline (week 4)

Reproducible starting point for the Rust sidecar. The numbers are a **reference
machine snapshot**, not a guarantee: use the command below on the target host
before comparing engines.

## How to reproduce

```bash
npm ci
sudo apt-get install -y ffmpeg webp   # `webp` provides img2webp for !saudio
npm run sticker:benchmark -- --iterations 3 --out reports/sticker-baseline.json
npm run sticker:parity -- --self-check
```

The JSON report is written to `reports/` (git-ignored). `docs/STICKER_BASELINE.md`
is the reviewed summary; the raw file stays local or as a CI artifact.

## Reference run

- Date: 2026-12-04
- Node: v26.13.1
- Platform: linux x64
- ffmpeg: 9.1
- `STICKER_ENGINE=ts`
- Iterations: 3 per fixture (after one warm-up)

| Fixture | p50 | p95 | CPU p50 | Output p50 | Fail |
|---|---:|---:|---:|---:|---:|
| static (512×512 PNG) | 354 ms | 373 ms | 0.034 s | 6.7 KB | 0 |
| alpha (256×256 RGBA PNG) | 357 ms | 383 ms | 0.024 s | 570 B | 0 |
| odd (513×257 PNG) | 363 ms | 394 ms | 0.028 s | 3.4 KB | 0 |
| oversize (2048×1536 PNG) | 524 ms | 525 ms | 0.034 s | 8.6 KB | 0 |
| one-frame (1-frame GIF) | 758 ms | 766 ms | 0.048 s | 5.7 KB | 0 |
| animation (10-frame GIF) | 1050 ms | 1066 ms | 0.057 s | 77.7 KB | 0 |
| many-frames (60-frame GIF) | 1680 ms | 1690 ms | 0.060 s | 110.5 KB | 0 |
| video (2 s MP4) | 1687 ms | 1708 ms | 0.066 s | 82.9 KB | 0 |
| audio (1 s Opus + GIF) | — | — | — | — | skipped¹ |

¹ `img2webp` was not installed on the reference host, so `!saudio` could not
animate. CI installs the `webp` package and runs this fixture; a local run
without it reports `skip` instead of a false failure.

Peak RSS p95 of the Node process during the run: **≈295 MB**. It is dominated by
the runtime and the WebP WASM decoder, so compare it only against another run of
the same app version.

## What the numbers mean

- **Duration** is wall-clock time for the full public call, including ffmpeg
  spawns and temp-file I/O.
- **CPU** is `process.cpuUsage()` of the Node process. ffmpeg is a child
  process, so its CPU is **not** included; Rust will be in-process and therefore
  more directly comparable to this column. Use duration for end-to-end
  comparisons.
- **RSS** is sampled every 25 ms while the call runs.
- **Output** is the final sticker size after the ladder; the pipeline caps video
  stickers at 450 KB and audio visuals at the remaining audio budget.

## Parity thresholds

`sticker-parity.ts` compares two outputs with:

| Dimension | Default |
|---|---|
| SSIM (`All`) | ≥ 0.995 |
| Duration delta | ≤ 50 ms |
| Size ratio | ≤ 15 % |
| Dimensions | exact match |
| Bytes | reported, not required |

Byte-identical output is reported but not enforced: libwebp output changes
between versions and platforms. The self-check runs TS against TS and must stay
at SSIM 1.0 with identical hashes; it validates the harness, not the encoder.

## Known gaps

- The audio fixture needs `img2webp`; Termux validity still needs a real device.
- CPU does not include ffmpeg; a future revision may measure the process tree.
- arm64 timings must be collected on native hardware; QEMU numbers are not a
  baseline.
