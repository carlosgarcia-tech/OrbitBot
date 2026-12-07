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

| Fixture                    |     p50 |     p95 | CPU p50 | Output p50 |     Fail |
| -------------------------- | ------: | ------: | ------: | ---------: | -------: |
| static (512×512 PNG)       |  354 ms |  373 ms | 0.034 s |     6.7 KB |        0 |
| alpha (256×256 RGBA PNG)   |  357 ms |  383 ms | 0.024 s |      570 B |        0 |
| odd (513×257 PNG)          |  363 ms |  394 ms | 0.028 s |     3.4 KB |        0 |
| oversize (2048×1536 PNG)   |  524 ms |  525 ms | 0.034 s |     8.6 KB |        0 |
| one-frame (1-frame GIF)    |  758 ms |  766 ms | 0.048 s |     5.7 KB |        0 |
| animation (10-frame GIF)   | 1050 ms | 1066 ms | 0.057 s |    77.7 KB |        0 |
| many-frames (60-frame GIF) | 1680 ms | 1690 ms | 0.060 s |   110.5 KB |        0 |
| video (2 s MP4)            | 1687 ms | 1708 ms | 0.066 s |    82.9 KB |        0 |
| audio (1 s Opus + GIF)     |       — |       — |       — |          — | skipped¹ |

¹ `img2webp` was not installed on the reference host, so `!saudio` could not
animate. CI installs the `webp` package and runs this fixture; a local run
without it reports `skip` instead of a false failure.

Peak RSS p95 of the Node process during the run: **≈295 MB**. It is dominated by
the runtime and the WebP WASM decoder, so compare it only against another run of
the same app version.

## Rust vs TypeScript measurement (2026-12-06)

Purpose: decide the repo default for the animated encoder with a measured table,
not an impression. Only `!saudio` reaches the swapped encoder; static and video
stickers stay on ffmpeg/libwebp in both modes, so they are not part of the
comparison. Rust and TS produced byte-identical output in every test below.

Environment: openSUSE Tumbleweed, Linux x64, 8 CPUs, Node v26.13.1, ffmpeg 9.1,
WebP tools 1.6.0 (`img2webp`), Rust sidecar release build from `native/`.

### Isolated encode step (the only step the default changes)

20 PNG frames at 320×320, q95, 40 interleaved runs after 3 warm-ups:

| Encoder         |       p50 |       p95 |       p99 |      Mean |   Output | Hash        |
| --------------- | --------: | --------: | --------: | --------: | -------: | ----------- |
| `img2webp` (TS) | 271.44 ms | 301.15 ms | 326.37 ms | 274.33 ms | 97,504 B | `e68510d6…` |
| Rust sidecar    | 223.82 ms | 254.54 ms | 265.63 ms | 227.15 ms | 97,504 B | `e68510d6…` |

Rust is **~17.5 % faster** at p50 (15.5 % at p95, 18.6 % at p99) and
byte-identical.

### End-to-end `!saudio` (what the user waits for)

Same fixture, alternating engines in one process, 20 interleaved runs each:

| Engine |      p50 |      p95 |      p99 |        Min / max |    Output | Hash        |
| ------ | -------: | -------: | -------: | ---------------: | --------: | ----------- |
| TS     | 7,366 ms | 7,684 ms | 7,706 ms | 6,710 / 7,706 ms | 157,256 B | `a6479e60…` |
| Rust   | 7,353 ms | 8,165 ms | 8,556 ms | 6,720 / 8,556 ms | 157,256 B | `a6479e60…` |

The encoder saving disappears: the call spends most of its time in the ffmpeg
frame-extraction passes. p50 is statistically identical (−13 ms, −0.2 %) and
the Rust tail is worse (+6.3 % at p95, +11 % at p99).

### Full fixture suite and parity

- Full 9-fixture benchmark, 10 iterations each: **0 failures and 0 fallbacks**
  in both modes. Only the `audio` fixture records `engine=rust` in Rust mode;
  the rest are TS by design.
- `npm run sticker:parity -- --engines ts,rust`: **9/9 pass**, audio
  **SSIM 1.0000**, identical hash and size.

### Decision

The repo default stays **`STICKER_ENGINE=ts`**. Rust wins the isolated encode
but not the user-visible `!saudio` call, adds a child process and restart budget,
and only affects that one path. Rust remains opt-in through `.env`; Docker ships
the binary and hosts without it (Termux, slim images) fall back to TS
automatically with `rust-not-available`.

Reproduce both sides (the benchmark now probes the requested engine and closes
the sidecar on exit):

```bash
STICKER_ENGINE=ts   npm run sticker:benchmark -- --iterations 10 --out reports/sticker-ts.json
STICKER_ENGINE=rust npm run sticker:benchmark -- --iterations 10 --out reports/sticker-rust.json
npm run sticker:parity -- --engines ts,rust
```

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

| Dimension      | Default                |
| -------------- | ---------------------- |
| SSIM (`All`)   | ≥ 0.995                |
| Duration delta | ≤ 50 ms                |
| Size ratio     | ≤ 15 %                 |
| Dimensions     | exact match            |
| Bytes          | reported, not required |

Byte-identical output is reported but not enforced: libwebp output changes
between versions and platforms. The self-check runs TS against TS and must stay
at SSIM 1.0 with identical hashes; it validates the harness, not the encoder.

## Known gaps

- The audio fixture needs `img2webp`; Termux validity still needs a real device.
- CPU does not include ffmpeg; a future revision may measure the process tree.
- arm64 timings must be collected on native hardware; QEMU numbers are not a
  baseline.
