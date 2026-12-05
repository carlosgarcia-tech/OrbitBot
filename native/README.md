# Rust sticker sidecar

Native encoder for OrbitBot's animated stickers. It is **optional**: the
TypeScript pipeline (`img2webp`) stays the default and the fallback. The
authoritative wire contract lives in [`../docs/STICKER_SIDECAR.md`](../docs/STICKER_SIDECAR.md).

## Layout

```
native/
├── Cargo.toml          workspace (resolver 2)
├── sticker-core/       pure logic: protocol validation + WebP encoding
│   └── src/
│       ├── protocol.rs framing limits, request/response types
│       ├── encode.rs   PNG → RGBA → WebPAnimEncoder
│       └── error.rs    stable wire codes
└── sticker-cli/        long-lived stdio process
    ├── src/main.rs     --stdio / --version / --help
    ├── src/server.rs   length-prefixed read loop
    └── tests/stdio.rs  end-to-end over real pipes
```

The ladder, ffmpeg frame extraction and the byte budget stay in Node. The
sidecar receives PNG frames plus exact `delayMs` values and returns one WebP.

## Build

```bash
cargo build --release --manifest-path native/Cargo.toml
./native/target/release/orbit-sticker --version
```

`libwebp-sys` vendors libwebp and compiles it statically, so the resulting
binary only depends on the system C library (`libc`, `libm`, `libgcc_s`). The
release profile strips symbols; the size is ~1.3 MB on x86-64. A C toolchain
(`cc`) is the only build requirement.

## Test

```bash
cargo fmt --manifest-path native/Cargo.toml --all -- --check
cargo clippy --manifest-path native/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path native/Cargo.toml
```

`tests/stdio.rs` spawns the real binary, performs `hello`/`ping`/`shutdown`,
encodes two PNG frames and checks the `RIFF`/`WEBP` header. Core tests cover
PNG layouts (RGBA/RGB), limit validation and the error codes.

Node integration is covered by
`tests/services/media/stickerSidecar.integration.test.ts`, which runs only when
a release build exists.

## Protocol in one paragraph

Both directions send `u32be headerLength || UTF-8 JSON header || payload`.
Requests carry `id`, `op` (`hello`, `ping`, `encode`, `shutdown`), `protocol: 1`
and, for `encode`, `width`, `height`, `quality`, `loop`, `frames[]` with
`{ bytes, delayMs }` and a `payloadLength` that must equal the sum of `bytes`.
The payload is the concatenation of the PNG frames. Responses echo the `id`, set
`ok`, `code`, `payloadLength` and an optional `meta`, and the encode payload is
the WebP. Logs go to stderr; stdout is protocol-only.

## Using it from Node

```bash
export STICKER_ENGINE=rust                       # or shadow
export STICKER_SIDECAR_PATH=$PWD/native/target/release/orbit-sticker
npm run dev
```

Without `STICKER_SIDECAR_PATH`, the client checks
`native/target/release/orbit-sticker`, `native/target/debug/orbit-sticker` and
`bin/orbit-sticker` relative to the working directory and the app root. Docker
ships it at `/app/bin/orbit-sticker`.

## Parity

```bash
# Same fixture, both engines, one process
npm run sticker:parity -- --engines ts,rust

# Only a subset
npm run sticker:parity -- --engines ts,rust --fixtures animation,many-frames
```

The exit code is `1` when any fixture is outside the SSIM/size/duration
thresholds. `img2webp` must be installed for the TS side of animated fixtures.
