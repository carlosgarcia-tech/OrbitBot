# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [10.17.6] - 2026-12-31

### Fixed

- `install-termux.sh` is now idempotent: it checks installed Termux packages, Python modules and `node_modules`, skips `pkg update`, `pip install` and `npm rebuild` when everything is present, and repairs partial installs in place without deleting existing `node_modules`.
- `ws` was updated to 8.23.4 to clear high-severity production audit advisories in the WebSocket dependency tree.

## [10.17.5] - 2026-12-29

### Changed

- `install-termux.sh` now animates a "Milky Way" night sky: multi-galaxy wide and narrow frames with shooting stars, a script-style `𝓞𝓡𝓑𝓘𝓣 𝓑𝓞𝓣` title, and a developer name rendered with a blue-to-green fade (boxed logo, compact lettering or plain text depending on terminal width). The spinner, headers and farewell use the same blue/green/red palette, and `--no-anim` still renders the static first frame without escape codes.
- Terminal width detection uses `stty` before `tput`, so Termux no longer needs `ncurses-utils` for rules and responsive layouts.

## [10.17.4] - 2026-12-29

### Added

- `install-termux.sh` now configures `.env` interactively: asks for the owner number/JID (required), extra owners, pairing-code or QR auth, bot phone number, `OWNER_JID`, bot name, prefix and optional Groq API key, marking each value as required or optional and explaining where to get the optional API keys. It writes the file with permissions `600`, generates `PANEL_WEBHOOK_TOKEN` and `SESSION_ENCRYPTION_KEY`, and never echoes or logs the secrets.
- New installer flags: `--configure-only`, `--reconfigure` (backs up the previous `.env`), `--no-input` (writes a documented template for CI or unattended installs), and `--no-anim` (static banner for non-animated terminals; `NO_COLOR=1` also disables colors).
- Animated Termux installer: orbit banner, staged progress headers, live spinner with elapsed time for slow package/npm steps, typed status lines and an orbit farewell.

### Fixed

- `install-termux.sh` hardening: `set -euo pipefail`, safe `pkg`/npm failure handling with `--ignore-scripts` fallback, bridge patch applied after native rebuild and verified via `package.json`, disk/Node version checks, correct `src/orbit.ts` verification, and normalized/validated phone numbers and JIDs.
- Replaced the vulnerable `google-play-scraper` and `mumaker` dependency trees with direct implementations: `PlayStoreService` reads Google Play's embedded search payload itself, and `EphotoService` handles the ephoto360 text-maker flow with `htmlparser2`. Production `npm audit --audit-level=high` is clean again, and both services are covered by unit tests.

## [10.17.3] - 2026-12-10

### Fixed

- `!profile` reads the country, state and street catalog from the bundled `data/americas.json`. The file is tracked again (it was hidden by the `data/*.json` ignore rule) and a copy lives in `/app/static/americas.json`, outside the `orbit_database` volume that shadows `/app/data` on existing deploys. Logs now report the catalog path and the resolved country/state, so a missing file is visible immediately. Result: a `+505` number gets a Nicaraguan address instead of Hawaii, and `+52` picks from all 32 states instead of falling back to CDMX.
- A sender addressed by LID whose phone is not in the contact cache is resolved through Baileys' LID store before building the card, so the phone (and therefore the country) is not lost.
- `!profile` / `!me` no longer drops a valid avatar after two seconds: the picture lookup waits for WhatsApp's real answer (bounded), and `!profile` renders the card once instead of querying the picture in the background. When the sender is addressed by LID, the paired phone form is queried in parallel, so a picture that only resolves for one identifier still appears.
- Picture lookups are cached (ten minutes for a hit, three for a miss) and never hang: each attempt is bounded at four seconds, so a user without a privacy token falls back to the packaged avatar quickly instead of stalling the command.
- The avatar download is bounded at six seconds and falls back to the packaged image, so a slow or expired WhatsApp CDN link no longer blocks the render.
- `ImageHelper` treats WhatsApp's `not-authorized` / `item-not-found` replies as an expected privacy outcome and logs them at debug level instead of reporting them as errors.

### Removed

- `data/americas.sqlite` was replaced by `data/americas.json`; the SQLite reader (and its `node:sqlite` dependency) is gone. `AMERICAS_DB_PATH` is now `AMERICAS_JSON_PATH`.

### Changed

- `!profile` renders the license as JPEG instead of PNG. On the same machine, encoding drops from ~350 ms to ~25 ms and the upload from ~1.2 MB to ~190 KB, which removes the multi-second wait for the image to send. The template is decoded once per process, downloaded avatars are cached for ten minutes, and the picture lookup now runs in parallel with the database reads.
- `!balcard` also renders as JPEG (~70 ms encoding saved, ~115 KB → ~70 KB) and fetches the avatar in parallel with the database reads. Both cards now share one bounded, cached image loader instead of duplicating the download logic.

## [10.17.2] - 2026-12-10

### Fixed

- Owner detection no longer fails when WhatsApp addresses the owner by LID: the LID is resolved through the contact cache, Baileys' LID store and a reverse phone→LID lookup, and the result is cached. Owner checks now also run for private chats and on the first message, so owner-only commands such as `!owner` work again.
- `OWNERS` accepts a plain phone number and matches the legacy Mexican `521…` form, so `OWNERS=52…` recognises a JID reported as `521…@s.whatsapp.net`.
- `!profile` shows the owner as `owner` instead of `novice` with level 1 and zero stats, because the canonical phone record is found and promoted.
- Group participant warmups are shared across concurrent callers and retried after a failure instead of being marked as loaded forever. Failed LID lookups are remembered briefly so they cannot add a round-trip to every message.

### Changed

- The `!profile` license address is now built from `data/americas.sqlite`: the country is resolved by calling code (using area codes to tell `+1` countries apart), and a deterministic state and street are picked from the catalog. A `+52` number no longer always gets a Mexico City address, and every American country gets its own state names instead of a hardcoded city. The static table still covers the rest of the world and Hawaii remains the fallback.

## [10.17.1] - 2026-12-09

### Fixed

- `!profile`, `.menu` and `!balcard` now resolve the sender across WhatsApp's LID and phone-number forms instead of reading a fresh `User` row: the real name, `@username`, phone and country are found, and `NAME` no longer shows the `User` placeholder. The license address follows the phone's calling code (`+52` → CDMX) instead of always falling back to Honolulu.
- `UserService` canonicalises LID senders to their phone-number record, so economy and progression stay on one row after the LID migration.

### Changed

- Larger licence typography for the filled fields (name, dates, physical attributes, address, phone profile panel) and compact money/XP formatting in billions, with the labels no longer clipping.

## [10.17.0] - 2026-12-09

### Added

- `!profile` now renders a 1248×830 Hawaii driver's license on top of `data/assets/plantillaProfile.jpeg`: the real WhatsApp avatar, the user's name and signature, the `@username` handle and a user profile panel with level, XP, money and role.
- Deterministic `LicenseData` filler: a stable UUID v5-shaped identifier, coherent birth/issue/expiry dates, physical attributes and an address derived from the phone's calling code (`+52` → CDMX, `+1` → Honolulu, with Hawaii as the fallback). The same user always gets the same filler.
- Unit tests for the UUID, phone-prefix locale mapping, date coherence and license render, plus profile/balance command coverage.

### Changed

- `ProfileCardService` is now the license renderer. The previous phone-screen balance card moved to `BalanceCardService`, so `!balcard` keeps its original look; `!profile` and `!balcard` no longer share a renderer.

## [10.16.0] - 2026-12-09

### Added

- `.menu` (`.help`) now shows the sender's full profile next to the profile picture: name, WhatsApp `@username` when exposed, a tappable phone mention, role, level, XP and wallet. The mention uses the participant JID, so WhatsApp highlights it and opens the profile.
- Contact sync events (`contacts.upsert` / `contacts.update`) feed the `ContactsCache` username and LID→phone maps, for both the main bot and SubBots. A partial sync event never erases a name or username stored by a previous one.
- Shared `getUserRole` helper used by `.menu` and `!profile`, replacing the private copy in `ProfileCommand`.

### Changed

- `!profile` is now a phone screen: a 720×1280 rendered device with a status bar, cover, avatar, name, WhatsApp username, phone, role pill, three stat tiles, a level progress bar and an account section. The caption adds the same identity data and keeps the detailed economy, RPG and rewards sections.

## [10.15.1] - 2026-12-09

### Fixed

- Panel command table: `GET /api/commands/metrics` now reads the pipeline's `CommandMetricsEntry[]` as an array. Rows show the real command name and timings instead of numeric keys (`/0`), `undefinedms` and `null`; each entry exposes `totalTime` and `avgTime` is `0` (not `NaN`) for commands that never ran.
- Panel groups: names created as the generic `"Group"` are resolved once from WhatsApp group metadata, persisted in `GroupService`, and reused on later reads. When the lookup fails or returns a placeholder, the panel keeps the stored name and falls back to the JID instead of showing `"Group"`.

### Changed

- `./deploy.sh develop update` reuses a persistent BuildKit cache in `data/.docker-cache`, so a deploy stops re-downloading packages already fetched. The Dockerfile now keeps apt lists, pip wheels and the cargo registry/git checkouts across builds and runs `npm ci` with `--prefer-offline`. The first build populates the cache; opt out with `ORBIT_BUILD_CACHE=0` or relocate it with `ORBIT_BUILD_CACHE_DIR`.

### Added

- Regression tests for the deploy build cache, the Dockerfile cache mounts and the panel command/group payloads.

## [10.15.0] - 2026-12-09

### Added

- `!ttmp3` (`!ttaudio`, `!tiktokmp3`) downloads only the sound of a TikTok post and sends it as MP3. It uses tikwm's `data.music` (normalized to MP3 with ffmpeg) and falls back to `yt-dlp -x` behind the existing TikTok guard; the previously unused `TikTokDownloader.downloadAudio()` now works and respects the serial queue, persistent breaker and impersonation rotation.
- `!audio` (`!toaudio`, `!getaudio`, `!extraeraudio`) extracts the MP3 track of a WhatsApp video. It works replying to the video or sending it with `!audio` as caption, and reads the cached original when WhatsApp strips the CDN URL from the quote.
- Shared `QuotedMedia` helper (cache-first quoted-media resolution) and `safeMediaFileName` title sanitizer; `!saudio` and `!ytmp3` now reuse them instead of keeping their own copies.

## [10.14.5] - 2026-12-08

### Changed

- `MainMessagePipeline` is now an orchestrator. Inbound filtering and side effects live in `pipeline/InboundMessageGate`, the guard chain in `pipeline/MessageGuards`, command resolution and execution in `pipeline/CommandExecutor`, the middleware chain in `pipeline/MiddlewareChain`, and stats in `pipeline/PipelineMetrics`; no file carries more than one responsibility.
- `pipeline/MessageClassifier` owns the command/non-command decision and lane choice, and `pipeline/CommandResolver` owns the registry/lazy-loader lookup that classification and execution previously duplicated.
- Behaviour is unchanged: the existing pipeline tests are the characterization suite. Added direct tests for `CommandResolver` and `PipelineMetrics`, plus antilink characterisation for the kick-fallback and owner exemption.

## [10.14.4] - 2026-12-08

### Added

- `npm run typecheck:tests` type-checks `tests/` with a dedicated `tsconfig.test.json`; `npm run check` and the CI `typecheck` job now run it, so a test with invalid types fails the pipeline instead of only failing at runtime.

### Fixed

- Test files no longer rely on runtime-only behaviour that the compiler rejected: 249 type errors across 26 files were corrected (`Either` accessors, Vitest mock signatures, `response.json()` bodies, Baileys disconnect payloads, optional fixtures). No production behaviour changed.

## [10.14.3] - 2026-12-08

### Fixed

- `BotPermissionChecker` no longer reports the bot as admin just because another participant is admin: when the bot is not in the participant list the answer is now `false/ false`. It also matches the bot by `sock.user.lid`, which was received but never used, so a LID-listed bot is recognised.
- `GET /api/moderation/actions` clamps `limit` to 1–100 and falls back to 50 for malformed values. A negative value previously reached SQLite as "no limit" and could expose every moderation row.

### Added

- Unit tests for `UserPermissionChecker`, `BotPermissionChecker` and `LidResolver`: owner/phone/LID matching, admin and superadmin resolution, metadata fallbacks and fail-closed paths.
- HTTP tests for `GroupRouter`, `ModerationRouter` and `WebhookRouter`: token gate (including the fail-closed tokenless webhook), payload mapping, 404/500/501 branches, the 100-row cap and the clamped pagination window.

## [10.14.2] - 2026-12-08

### Changed

- `release.yml` now runs a `verify` job (manifest check, build, type-check, lint, format and the full test suite) before publishing; the Docker job `needs: verify`, so a tag can no longer ship code the CI gates would reject. The tag must also match `package.json`, and a release in progress is never cancelled.
- `ci.yml` defaults `GITHUB_TOKEN` to `contents: read` and elevates per job, cancels superseded pull-request runs (never `main` pushes), and adds `dependency-review-action` to block pull requests that introduce a high or critical advisory.
- `.husky/pre-commit` is no longer empty: it runs ESLint (with the Prettier rule) on the staged TypeScript under `src/`, so lint and formatting drift fail before the commit.
- README describes the release verification, dependency review, pre-commit hook and the real test count.

## [10.14.1] - 2026-12-08

### Fixed

- `!report`, `!bugreport` and `!feedback` no longer fall back to the original author's hardcoded LID when `OWNER_JID` is unset: the destination is `OWNER_JID` and then the first configured owner. `OWNERS` is now required for the bot to have an owner, and the three commands share one delivery path instead of three copies.

### Changed

- `.env.example` documents `OWNER_JID` and `SESSION_ENCRYPTION_KEY`, adds the TMDB/Anime/Flirt keys, and drops options the code never read (`CONNECTION_TIMEOUT`, `KEEP_ALIVE_INTERVAL`, `RETRY_DELAY`, `DB_CACHE_MAX_SIZE`, `DB_SAVE_DELAY`, `DB_FORCE_SAVE_INTERVAL`, `GEMINI_API_KEY`, `OLLAMA_URL`).
- README configuration tables now cover SQLite backups, session encryption and the real test count; `docs/ORBITBOT.md` no longer pins a migration range and `docs/DATABASE.md` uses `!resumirchat`.

### Removed

- Dead environment schema keys: `PREFIX`, `GEMINI_API_KEY`, `CONNECT_TIMEOUT`, `KEEP_ALIVE_INTERVAL`, `RETRY_DELAY`, `DB_CACHE_MAX_SIZE`, `DB_SAVE_DELAY`, `DB_FORCE_SAVE_INTERVAL`.

## [10.14.0] - 2026-12-08

### Added

- Health probe `database_backup`: `/api/health/detailed` now warns when the newest SQLite snapshot is missing or older than twice `DB_BACKUP_INTERVAL_HOURS`, and stays quiet when backups are disabled on purpose.

## [10.13.0] - 2026-12-08

### Added

- Automatic SQLite backups: every 6 hours (configurable) the bot writes a consistent `VACUUM INTO` snapshot to `data/backups/sqlite_backup_<timestamp>.db`, validates it with `PRAGMA integrity_check` and keeps the newest 7. `DB_BACKUP_ENABLED`, `DB_BACKUP_INTERVAL_HOURS`, `DB_BACKUP_RETENTION` and `DB_BACKUP_PATH` control it; MongoDB deployments skip it.
- `npm run db:restore -- --file <snapshot> --yes` restores an offline snapshot after validating its header and integrity, preserving the previous database as `orbit.db.pre-restore_<timestamp>`.
- `GET /api/health/detailed` now reports the last database snapshot.

## [10.12.0] - 2026-12-08

### Added

- `PANEL_TRUST_PROXY` lets the panel rate limit key on the real client IP behind a reverse proxy (default off; `true` means one trusted hop, never "trust everything").
- `npm run panel:load-test` measures rps and p50/p95/p99 against the panel API with a bounded worker pool and exits non-zero on failed or non-2xx requests.
- `express.urlencoded` now shares the explicit 1 MB body limit used by JSON.

## [10.11.0] - 2026-12-08

### Added

- Sticker metrics history: the hourly cleanup stores one `sticker_metrics_snapshots` row per active hour (engine, canary percentage, p50/p95/p99, fallback, failures and the Rust/TS split), prunes it after 30 days and exposes it at `GET /api/metrics/stickers/history?hours=168`. The panel's Stickers tab renders the last 7 days so the 5 → 50 → 100 canary rollout survives restarts.
- Canary runbook (`docs/CANARY_RUNBOOK.md`) with the rollout steps, thresholds, abort criteria and evidence log.

## [10.10.0] - 2026-12-08

### Added

- Sticker sidecar canary: `STICKER_ENGINE=canary` sends `STICKER_CANARY_PERCENT` (default 5%) of the audio-sticker encodes to Rust and keeps the rest on TypeScript, with per-request fallback and the real engine split in `/api/metrics/stickers`. Raise the percentage from 5 to 50 to 100 without changing code.

## [10.9.0] - 2026-12-08

### Added

- `deploy.sh` can deploy the lean `core` image with `ORBIT_VARIANT=core`: local builds use the `core` target and production pulls the `core-<version>` tag published by CI. `DOCKER_TARGET` still allows debugging other Dockerfile stages, and the script warns that document commands are unavailable on the lean variant.

## [10.8.0] - 2026-12-08

### Added

- Lean `core` Docker image (`:core`, `:core-<version>`) without LibreOffice, Poppler and PyMuPDF: about 1 GB smaller, enough for messaging, media, stickers, TTS and the panel. `docker build --target core` builds it locally; the default target is still the full image used by `docker-compose.yml`.
- CI now publishes an SPDX SBOM, scans committed secrets with gitleaks, audits the Rust dependencies with `cargo audit` and builds both Docker targets on every pull request.
- Table retention in the hourly sweep: dedup entries older than 7 days and moderation history older than 90 days are pruned, so the database no longer grows with traffic forever.

### Changed

- CI runs the test suite once with coverage instead of twice; the thresholds in `vitest.config.ts` fail the job when coverage drops.
- **Sequential commands are serialized per chat.** A slow economy, moderation or group-settings command no longer stalls every other conversation; the lane keeps strict FIFO order inside each chat and still caps how many chats run such commands at once (4).

### Fixed

- `processed_messages` is keyed by `(message_id, bot_id)`. With `message_id` alone, the second bot to see a message replaced the first bot's dedup row, so one of them could replay commands after a reconnect.
- Added the missing indexes for moderation history (`userId`/`groupId` + `timestamp`), active mutes per group and the `(bot_id, processed_at)` dedup lookup.

## [10.7.0] - 2026-12-07

### Added

- `!tts` now accepts long messages: the default cap grows from 500 to **1.500 characters** and is configurable with `TTS_MAX_TEXT_LENGTH` (100-5000). The limit is measured after removing links and emojis, so they no longer waste the budget.
- Optional Rust synthesis sidecar `orbit-tts` (`native/tts-cli`) built on `edge-tts-rust`. Set `TTS_ENGINE=rust` to use it; any failure falls back to the TypeScript engine for a cooldown. The Docker image ships the binary and enables Rust by default.
- The TypeScript engine splits long text at sentence boundaries, retries a failed chunk and concatenates the MP3 frames before the single ffmpeg OGG/Opus transcode. Edge used to drop the final frame around 1.500 characters in one request.

### Changed

- TTS logic now lives in `src/services/external/tts/` (text rules, chunking, Edge/Rust engines, fallback and audio helpers). `src/commands/fun/TTSCommand.ts` only validates input and sends the voice note, and the duplicated synthesis code in `src/services/external/TTSService.ts` is gone.
- `!tts` runs in the heavy lane, so a slow synthesis no longer holds up other commands.
- Documented `TTS_ENGINE`, `TTS_SIDECAR_PATH`, `TTS_MAX_TEXT_LENGTH` and `TTS_EN_VOICE` in `.env.example` and `docs/ORBITBOT.md`.

## [10.6.0] - 2026-12-07

### Added

- `!instagram` now downloads image-only posts and photo carousels. yt-dlp reports `No video formats found` for those, so the downloader resolves every slide through the public embed pages (the post plus each carousel child named in the yt-dlp error), downloads it from Instagram's own CDNs and sends it as an image. Slides outside `cdninstagram.com` / `fbcdn.net` are rejected.
- `!tiktok` now downloads photo slideshows exposed by tikwm as `data.images`, instead of failing while looking for a video format.
- Both commands send the slides one by one (the first carries the caption), capped at 10 images per post to avoid flooding the chat.

## [10.5.3] - 2026-12-06

### Fixed

- `npm run sticker:benchmark` now probes the requested sticker engine before measuring and closes the sidecar on exit. Previously `STICKER_ENGINE=rust npm run sticker:benchmark` silently reported `rust-not-available` and measured TS, and a successful probe would leave the CLI hanging on the child process.

### Changed

- Documented the Rust vs TypeScript measurement in `docs/STICKER_BASELINE.md`. The repo default stays `STICKER_ENGINE=ts`: Rust is ~17.5 % faster at the isolated encode step and byte-identical, but the end-to-end `!saudio` p50 is unchanged and its p95/p99 are worse because ffmpeg frame extraction dominates. Rust remains opt-in through `.env`.

## [10.5.2] - 2026-12-06

### Changed

- The per-message lateral work now runs **after** the cheap validity gate. Own messages, duplicates and pre-startup echoes no longer pay for contacts, media buffering, audio handling or anti-delete; the bot's own media stays in the quoted-media cache as a documented exception.
- `handleAudioResponse` tests its keyword triggers in memory **before** reading group settings, so ordinary group chatter no longer performs a `getGroup()` lookup per message.
- `mediaMessageCache.put()` rejects plain text before the `seen` diagnostics, so text chatter no longer pays for the diagnostic ring or the LRU bookkeeping. Media and view-once caching are unchanged.
- Anti-delete media downloads are bounded by a small semaphore, and media whose advertised `fileLength` already exceeds the 8 MB cap is stored as metadata without downloading. Existing caps (500 messages / 8 MB / 24 h) are unchanged.
- The periodic `[proc]` log now reports lateral messages skipped, audio settings reads avoided and anti-delete download state.

## [10.5.1] - 2026-12-06

### Changed

- Messages that are not commands no longer occupy a command lane. The command/non-command decision happens before any slot is taken, and guards (mute, orbit toggle, antilink, quiz/AI mention) run on a separate bounded guard lane (3 concurrent) with a 10 s per-guard deadline. A busy group can no longer delay state-mutating commands behind guard I/O, and a stuck guard no longer blocks the next message.
- Plain chatter no longer triggers the lazy plugin loader: only texts with a valid command prefix pay for the import.
- `getStats()` / the periodic log now report guard queue, active guards, non-command messages per minute and guard timeouts, with a `[guard]` log prefix.

## [10.5.0] - 2026-12-06

### Changed

- The web panel now runs on a **single server**: `PanelServer` on `PANEL_PORT` (loopback by default). The legacy `DashboardService` and the `!dashboard` owner command were removed, so there is no second unauthenticated server on port 3001.
- `GET /api/slots` and `GET /api/slot/:slot` now require `PANEL_WEBHOOK_TOKEN` like the rest of the panel API. `/api/health` remains public for container probes.
- `GET /api/stats` now includes occupied sub-bots and cache counters, so the overview's bot and cache cards keep working without the removed service.

### Removed

- `DashboardService` (open CORS, no token, no rate limit, bound to `0.0.0.0`) and the `!dashboard` command that started it.

## [10.4.0] - 2026-12-06

### Changed

- The web panel now uses the **Dark Liquid Glass** design system: a near-black canvas with liquid blobs and film grain, frosted-glass surfaces, Inter plus IBM Plex Mono, an achromatic hierarchy and colour reserved for state.
- The panel shell was rebuilt end to end: sticky glass navbar, KPI cards, segmented tabs, data panels, tables, badges, health checks, logs, empty states and the token gate. The overview charts now use a neutral white/slate palette, and the Stickers tab keeps its encoder, sidecar, latency and shadow views under the new material and typography.

### Fixed

- Panel-generated HTML now escapes API-provided names, reasons, group ids, slot data and log messages, and restricts API-provided CSS classes to known status and level values. The token input exposes `aria-invalid` while the token error is visible.

## [10.3.0] - 2026-12-05

### Added

- Sticker metrics on the main web panel: `GET /api/metrics/stickers` is now served on `PANEL_PORT` behind `PANEL_WEBHOOK_TOKEN`, and a new **Stickers** tab shows the active encoder, sidecar state, latency by kind/engine, fallbacks and shadow parity.
- One log line per completed sticker naming the backend that actually encoded it (`[StickerService] sticker kind=audio engine=rust`), so the log answers "Rust or TS?" without opening the panel.

### Fixed

- `!dashboard on` failed under Express 5 with `Missing parameter name at index 1: *`; the SPA fallback now uses the named splat route, and `DashboardService.getPort()` exposes the bound port.
- The sticker metrics shape test no longer depends on a local `STICKER_ENGINE` value.

## [10.2.0] - 2026-12-05

### Added

- Optional Rust sticker sidecar (`native/`): a long-lived `orbit-sticker` process that encodes one animated WebP rung from PNG frames and exact per-frame delays, with a length-prefixed JSON protocol, strict frame/pixel/byte limits and stable wire error codes.
- Node client `stickerSidecarClient.ts`: binary discovery, handshake, serialized requests, timeouts, crash handling and a restart budget with cooldown.
- `STICKER_ENGINE=rust` now actually uses the sidecar and falls back to TypeScript on any failure; `STICKER_ENGINE=shadow` keeps the TS output and samples Rust in the background.
- Shadow sampling controls: `STICKER_SHADOW_RATE` (default `0.01`) and `STICKER_SHADOW_SSIM` (off by default); `STICKER_SIDECAR_PATH` overrides discovery.
- `/api/metrics/stickers` now reports the resolved engine, sidecar state, per-code fallback counts and shadow size/SSIM/hash aggregates.
- `npm run sticker:parity -- --engines ts,rust` compares both encoders on the same fixture in one process.
- Rust CI job (`fmt`, `clippy -D warnings`, `cargo test`, release build) on amd64 and arm64, plus the binary in the Docker image.
- `native/README.md` with build, test and protocol notes.

### Changed

- The sticker ladder, ffmpeg extraction and byte budget stay in Node; only the encode step is swappable.
- `docs/STICKER_SIDECAR.md` now matches the implemented protocol (PNG frames and delays instead of raw RGBA plus fps).

### Fixed

- Animated WebP duration is preserved per frame; the final frame is flushed at the total duration so libwebp cannot close the animation at timestamp 0.

## [10.1.0] - 2026-12-04

### Added

- Sticker pipeline metrics: p50/p95/p99 latency, Node CPU seconds, peak RSS, failure rate and output-size buckets, exposed at `GET /api/metrics/stickers` and shared with the benchmark CLI.
- `npm run sticker:benchmark` measures the committed golden fixtures and writes a JSON report; `npm run sticker:parity` compares two outputs or self-checks TS against itself with SHA-256, duration and SSIM thresholds.
- Nine golden fixtures (static, alpha, odd dimensions, oversize, 1 frame, animation, 60 frames, video, audio) plus their manifest and regeneration instructions.
- `STICKER_ENGINE=ts|rust` flag. TypeScript remains the default; `rust` resolves to TS with an explicit fallback reason until the sidecar lands.
- `docs/STICKER_BASELINE.md` (reference numbers and methodology) and `docs/STICKER_SIDECAR.md` (stdio framing, handshake, limits, error codes, packaging matrix and rollback plan).

### Changed

- Callers of the sticker pipeline now get a sample per public call; nested helpers are not counted twice.

## [10.0.0] - 2026-12-04

### Added

- One-shot migration from the removed JSON backend: starting with `DB_TYPE=json` (or `MIGRATE_JSON_DB=true`) copies `data/database.json` to `data/backups/db_backup_<ts>.json`, imports every supported collection inside a transaction and records `json-database-v1` in `legacy_migrations`.
- `nsfw_toggle` and `game_state` now have SQLite tables, and collections shaped as `(key, data)` round-trip their whole document instead of the wrapper row.
- `./deploy.sh save-images` exports `alpine`, the Redis image and the OrbitBot image to a `.tgz`, and `./deploy.sh load-images <archivo.tgz>` restores them, for hosts where pulling is impractical.
- CI and the release workflow publish the Docker image for `linux/amd64` and `linux/arm64`. An arm64 smoke test imports `@napi-rs/canvas`, `@resvg/resvg-js` and `node-webpmux`, and checks that `ffmpeg` and `img2webp` are present.

### Changed

- **BREAKING:** `DB_TYPE` only accepts `sqlite` or `mongodb`. The old `json` value falls back to SQLite so the importer can run; an unknown value also falls back instead of preventing startup.
- The e2e harness boots against a temporary SQLite database instead of forcing `DB_TYPE=json`, and the env tests exercise the real schema.
- `deploy.sh` prefetches `alpine` and the Redis image in parallel while the OrbitBot image is prepared, skips pulls for images already present and uses BuildKit for local builds. The update flow checks container state with `docker inspect` and waits up to 30 s for sessions or the SQLite database instead of sleeping a fixed 6 s.

### Removed

- **BREAKING:** the JSON database backend. `JsonDatabase`, `BatchWriter`, `DatabaseMigration` and the `json` option of `DB_TYPE` are gone; SQLite is the only built-in store, with MongoDB still optional.

### Fixed

- SQLite no longer silently drops reminders, polls, listas, `game_state` and `nsfw_toggle`: the adapter detects `(key, data)` tables and stores the complete value.
- The Termux installer keeps `package-lock.json` and runs `npm ci --omit=peer`, so npm no longer tries to build Baileys' `sharp` peer (which has no Android build) while still installing the optional `canvas`/`resvg` binaries that `!dev` and the media pipeline need.

## [9.1.0] - 2026-12-04

### Added

- `docs/PANEL_INTERNET.md` documents how to expose the dashboard safely when it is eventually needed: private access first (SSH tunnel or VPN), TLS reverse proxy, firewall allow-list, a strong `PANEL_WEBHOOK_TOKEN`, exact CORS origins and the remaining hardening steps.

### Changed

- The web panel is internal by default. `PanelServer` binds to `127.0.0.1`, and both Compose and `deploy.sh` publish `127.0.0.1:${PANEL_PORT}:3000`, so the dashboard is not reachable from the network unless the operator opts in. The container still listens on `0.0.0.0` so the loopback port mapping works.
- The media pipeline no longer needs `sharp` or `wa-sticker-formatter`. Static stickers use FFmpeg + libwebp, cards use `@resvg/resvg-js` + `@napi-rs/canvas`, and animated stickers are re-encoded with `node-webpmux` (libwebp WASM). This keeps the bot working on Termux/arm64 without compiling native image libraries.
- Static alpha stickers are written with `-frames:v 1`, so FFmpeg produces a plain `VP8X + ALPH + VP8 ` container instead of an `ANIM`/`ANMF` animation that older decoders reject.

### Fixed

- Animated stickers with audio are scaled and recompressed without FFmpeg's `webp_anim` decoder. Every `ANMF` frame is decoded, scaled and re-encoded through libwebp WASM, preserving frame count, delays, offsets, blend/dispose flags and transparency.
- Sticker dimensions are read from the WebP header in JavaScript, with `ffprobe` as a fallback, so animated WebP files no longer depend on the FFmpeg build.
- Animated detection uses `isAnimatedWebp` instead of searching for the raw `ANIM` bytes, avoiding false positives on still alpha images.

## [9.0.0] - 2026-12-04

### Added

- `npm run build` compiles the project to `dist/` with `tsc` + `tsc-alias` (the alias step is required because Node does not resolve the `@/` paths). `npm run start:dist` runs that build locally, and `ORBIT_RUNTIME=dist` makes the supervisor launch `dist/index.js` instead of `tsx`.
- The Docker image is now built in two stages: one compiles `dist/` and prunes dev dependencies, the other ships only production modules and the compiled output. `src/` and the TypeScript toolchain are no longer present at runtime.
- CI gained a production audit job (`npm audit --omit=dev --audit-level=high`), a Prettier check, coverage floors (35% statements, 23.5% branches, 35% functions, 35.5% lines), a smoke test of the compiled entry and a guard against unresolved path aliases.
- Dependabot opens grouped weekly PRs for npm minor/patch updates and GitHub Actions. Major npm bumps stay manual.

### Changed

- **BREAKING:** Node.js **24+** is now required (Node 20 is end-of-life). `engines`, the Dockerfile, every CI job and the Termux installer were updated together.
- `vitest` and `@vitest/coverage-v8` 2 → 5, `zod` 3 → 4, `sharp` 0.34 → 0.35, `wa-sticker-formatter` 4 → 5 and `file-type` 19 → 22.
- `docker-compose.yml` volumes, network, Redis service and resource limits now match what `deploy.sh` actually creates, so a plain `docker compose up` no longer writes to different volumes than the deploy script.
- SQLite now runs on **`node:sqlite` with WAL** instead of sql.js. Every commit is durable (no 30-second whole-file export), readers no longer block the writer, `forceSave()` only checkpoints the WAL, and the runtime no longer ships a WebAssembly engine or a native module. The existing `orbit.db` opens as-is.
- Zod 4 applies `.default()` after `.transform()` as an output value; the numeric and boolean env defaults now use their real types.

### Fixed

- Video stickers use `-fps_mode passthrough` instead of the removed `-vsync 0`, so sticker generation works on ffmpeg 9+ (`Unrecognized option 'vsync'` is gone).
- Vitest 5 test migrations: options moved to the second argument, the function-scoped `vi.mock` helper removed, the duplicated import merged and the `msedge-tts` mock made constructable.

### Security

- `npm audit` goes from **42 advisories (1 critical, 37 high)** to **0** in both production and development dependencies: `sharp` clears the libvips/libheif CVEs, `wa-sticker-formatter` 5 removes the vulnerable `axios`/`image-size` chain, `zod` 4.6.7 fixes oversized-collection memory exhaustion, and Vitest 5 clears the `tinypool`/`vite` advisories.

## [8.6.2] - 2026-12-04

### Security

- The web panel now requires `PANEL_WEBHOOK_TOKEN` on every `/api` endpoint except `/api/health`, which stays public for container healthchecks. Previously the stats, slots, logs, command metrics and settings reads were unauthenticated and exposed runtime data, masked phone numbers and slot ownership.
- CORS no longer defaults to `*`. An unset `PANEL_ALLOWED_ORIGINS` now means same-origin only; cross-origin hosts must be listed explicitly, and configuring `*` logs a startup warning.

## [8.6.1] - 2026-12-04

### Fixed

- `deploy.sh` no longer leaves the bot down when Redis is missing or unhealthy: it resolves and validates the Redis image (`REDIS_IMAGE`, with retries and a timeout), starts or restarts `orbit-redis` **before** swapping `orbit`, and waits for `PONG` so update mode never starts the bot against a missing Redis.
- Subbot session migration now reads the volumes at their real mount points (`orbit_database/subbot-sessions` → `orbit_subbot_sessions`) and counts entries with `find`, so hidden files are included and empty volumes are no longer reported as populated.
- `deploy.sh` validates Docker and `.env` before touching containers, creates the network and volumes up front, and prints the last 40 `orbit` logs when the container does not come up. Docker errors are surfaced instead of being discarded.

## [8.6.0] - 2026-12-01

### Added

- `!saudio` and `!saudiohd` now accept an **existing sticker** as the visual: reply to the audio that quotes a sticker (`sticker ← audio ← .sa`) or to the sticker that quotes an audio (`audio ← sticker ← .sa`). An animated sticker keeps its own frames, timing and transparency; it is only rescaled and recompressed (512 → 192px, quality 80 → 1) when the audio leaves it no room. Stickers already carrying audio are refused, and a sticker quoted without audio asks for one.

## [8.5.0] - 2026-11-30

### Added

- `!saudiohd` (aliases `!sahd`, `!saudio-hd`): sticker with sound that puts picture quality first. It uses at most the first **10 seconds**, a dedicated `HD_LADDER` (up to 512px for very short clips, 15 fps for ordinary footage, 12 or 10 only for very busy footage, strong denoise only for very busy footage) and chases 98% of the byte budget. Audio and the 500 KB limit are the same as `!saudio`.

## [8.4.0] - 2026-11-29

### Changed

- `!saudio` now caps clips at **50 seconds** instead of 60: the byte budget is fixed, so every extra second was costing picture quality.
- Clips over **30 seconds** use a dedicated 9-rung ladder (`LONG_CLIP_LADDER`) fixed at 8 fps, from 256px at quality 30 down to 128px at quality 0. With so few bytes per second, fewer clean frames read better on a phone than more blocky ones.
- Clips up to **20 seconds** use `SHORT_CLIP_LADDER`: no rung blurs the picture (light denoise only) until the strong-denoise fallback for very busy footage, 20 or 15 fps, and the canvas shrinks a little before quality collapses. They also chase **97%** of the budget with quality steps of 16, 8, 4, 2 and 1, capped at quality 95, so the spare bytes go to sharpness instead of being left unused.
- The WebP quality fill now also runs on long clips, so they spend their spare bytes on sharpness instead of leaving them unused.
- The `!saudio` log line reports the chosen size and frame rate instead of a rung number.

## [8.3.0] - 2026-11-28

### Added

- `!saudio` accepts clips up to **60 seconds**, and the animation covers the whole track instead of the first 20s. The visual is encoded with a 16-rung quality ladder (320px at 20 fps, quality 55, down to 128px at 8 fps, quality 0) and a binary search over the rungs: frame rate is spent first, then size and quality, and shortening the clip is the last resort.
- The sticker and its audio now share the 500 KB budget (with 2 KB reserved for the pack EXIF). The audio is mono 48 kHz with a peak limiter, and its bitrate follows the real length (64k up to 10s, 48k up to 15s, 40k up to 20s, 32k up to 30s, 28k up to 45s, 24k beyond), leaving the remaining bytes to the animation.
- Up to 30 seconds, `!saudio` spends the bytes a clip leaves unused on WebP quality: after the ladder picks a rung, up to three extra encodes raise only the quality (steps of 8, 4 and 2), keeping size, frame rate, denoise and length. A 15s clip went from q5 to q9 (428 KB to 477 KB); longer clips skip the extra work.
- Every sticker's info sheet now carries a decorated OrbitBot card: the bot name, the author, the repository and portfolio, and an optional `STICKER_CONTACT` (up to 60 characters; hidden when empty). A single `stickerBranding` module replaces the three different texts used by `!sticker`, `!saudio`, `StickerHelper` and `!take`, and `!sticker` no longer writes the metadata twice.
- Animated frames are assembled with `img2webp` and exact per-frame delays, so the webp loops in sync with the audio. This adds `img2webp` as a system dependency (`webp` on Debian/Ubuntu, `libwebp-tools` on Fedora, `libwebp` on Arch and Termux); Docker, CI, `OrbitBot.sh`, `install-termux.sh` and the README install it, and the command reports `IMG2WEBP_MISSING` when it is absent.

### Changed

- Downloads and the frame encodes of `!saudio` share one limit of two external processes, so a download queued behind a long sticker is served between attempts instead of waiting for the whole search. Timed-out processes are killed with `SIGKILL`, so one that ignores `SIGTERM` cannot survive and keep using CPU.
- A fixed video collapses to a static 320×320 sticker instead of a one-frame animation, and still images that do not fit next to the audio are recompressed before giving up with `AUDIO_STICKER_TOO_BIG`.

### Fixed

- A visual shorter than the audio froze its last frame for the rest of the track. It now animates for its own length, and WhatsApp repeats the loop while the audio plays; the shorter encode is also smaller. `.webm` sources are covered too: they report no video-stream duration, so the animation now stops at the frames actually extracted (`frames / fps`).
- A command sent as an image or video caption was classified as `sequential` because only conversation and extended text were read. It now takes its real lane (`!saudio` in a caption runs in the heavy lane).

## [8.2.19] - 2026-11-27

### Added

- The pipeline traces every message at `info` level: arrival (id, chat, text), why it was discarded, the chosen lane with its flags and category, queue depth and who is running, start/finish with wait and duration, and every external process with the time it waited for a slot. `[msg]`, `[lane]`, `[cmd]` and `[proc]` prefixes make one command traceable end to end. Docker still defaults to `LOG_LEVEL=warn`, so set `LOG_LEVEL=info` in `.env` to see them.

### Fixed

- Commands that were not loaded yet at boot (only 190 are) were classified as `sequential` when the lane was chosen, because their flags were unknown: `!tt` and `!wm` ran one after the other even though they can overlap. The pipeline now imports and registers the command before choosing the lane, so lazy commands take their real lane on first use. Two-word names (`rules clk`) resolve lazily too.
- Two users running the same lazy command for the first time at once imported and instantiated it twice, so a constructor with side effects ran twice and the registry kept the last copy. Concurrent lookups now share one load.
- A command file that does not end in `Command.ts` was never scanned: `owner/system/LicenseCommands.ts` shipped three commands (`setplan`, `verplan`, `cancelar`) that did not exist at runtime. Renamed to `LicenseCommand.ts` so they load, and a test now fails if a file declaring a command breaks that naming rule.
- A command module that exports nothing valid (missing `name` or `execute`) is now logged with its path at boot instead of only surfacing as "command not found".
- `!wm` / `!take` no longer waits behind two downloads: renaming a sticker only downloads media and rewrites its metadata, so it now runs in the parallel lane instead of the heavy one.

## [8.2.18] - 2026-11-27

### Added

- YouTube downloads are cached on disk (`data/youtube_cache`): audio and video keyed by `videoId` (plus quality for video), 24 h TTL and a 1 GB budget (250 MB on Termux) with oldest-first eviction. Asking for the same video twice serves a local copy instead of running `yt-dlp` again. Every request gets its own temp copy, so the download commands can keep deleting what they send without emptying the cache.

### Changed

- All downloaders share a global limit of two external processes. A third `yt-dlp`/`ffmpeg` waits in FIFO order instead of competing for CPU, which is what a basic VPS and a phone running Termux can sustain, and the limit is honest because the slot is taken before the process is spawned.
- Commands now run in the parallel lane by default (up to 5 at once) instead of queueing behind each other. Only the categories that do read-modify-write on shared state (economy, games, RPG, moderation, group settings, admin, owner, subbots) and the commands that opt out explicitly stay on the sequential lane. This fixes the reported behaviour where a second command was not read until the first one finished.
- Media commands that do real work but had no `heavy` flag (audio effects, watermark, GIF, Spotify playlists/albums, Threads, to-anime, git clone) now use the heavy lane, so they cannot fill all parallel slots.
- Download errors keep only the last 8 KB of `yt-dlp` stderr, so a noisy run can no longer grow that string without bound. stdout is still returned whole because metadata calls parse it as JSON.
- The TikTok disk cache moved into a shared `MediaFileCache` (same TTL/eviction behaviour) so YouTube reuses it instead of duplicating the logic; cache keys that could escape the cache directory are rejected.

## [8.2.17] - 2026-11-26

### Changed

- Slow commands no longer hold up the fast ones. The message processor now keeps three lanes: sequential for state-changing commands, parallel (5 at a time) for read-only ones, and a new heavy lane (2 at a time) for downloads and ffmpeg. All 21 download commands and `!sticker` run in the heavy lane, so a running download can no longer fill the parallel lane and leave `!ping` waiting. The periodic queue log and the panel metrics report each lane separately.
- AI mention replies no longer block the bot: `handleMention` runs detached with at most two Groq requests in flight, so answering a mention in one group does not delay commands anywhere else.

### Fixed

- `!blackjack`, `!coinflip`, `!dice` and `!roulette` are sequential again. They updated the player's balance through `addMoney`/`removeMoney` (a read-modify-write) while marked parallelizable, so two simultaneous bets from the same user could lose a balance update.
- Concurrent sticker conversions no longer share temp files. Their filenames used `Date.now()`, so two conversions starting in the same millisecond overwrote each other's source and one deleted files still in use.

## [8.2.16] - 2026-11-26

### Fixed

- `!saudio` no longer stretches short clips: the animated visual now lasts exactly as long as the audio instead of being cut to the whole second reported by WhatsApp, and the reported duration rounds to the nearest second instead of always up. Sub-second audio stays untouched (the wire `seconds` field is an integer, so it can only report 1); a 1.2s clip is no longer shown and animated as 2s.

## [8.2.15] - 2026-11-26

### Fixed

- `!saudio` now combines media that cites another one: replying to an image/video that quotes an audio, or to an audio that quotes an image/video, reuses both pieces. It only looked at the directly quoted message, so it answered `NO_AUDIO`. Cached originals are preferred so the quoted media keeps its CDN url, and a quoted image with no audio now gets a clear instruction instead of the "ese video no tiene audio" message.

## [8.2.14] - 2026-11-26

### Changed

- Sticker framing always fills the square now, with no transparent bands. Landscape sources are scaled to full height and lose side strips; normal portrait photos keep their full height and fill the side gaps with a blurred copy of themselves; only full vertical sources (height / width > 1.6) are cropped top/bottom. Static and animated stickers, including the Jimp fallback.

## [8.2.13] - 2026-11-26

### Fixed

- `!sticker` (and the other sticker commands) no longer crops the top of normal photos: content is scaled to fit and padded with transparent bands, so the whole image survives. Only full vertical sources taller than 1.6:1 (16:9 vertical videos and the like) are still cropped to fill the square, since padding would shrink them to a sliver. Applies to static images and animated video stickers.

## [8.2.12] - 2026-11-25

### Fixed

- `!tiktok` accepts the URLs TikTok shares from the web app (`?is_from_webapp=1&sender_device=pc`). The shared URL validator rejected every `&` as a shell metacharacter, so direct `/video/<id>` links failed with "URL contiene patrones bloqueados" while `vt.tiktok.com` short links worked. Query separators are now allowed (yt-dlp is always spawned without a shell); the rest of the injection patterns stay blocked.

## [8.2.11] - 2026-11-25

### Fixed

- `!tiktok` no longer fails with `HTTP Error 403: Forbidden`: metadata and the no-watermark MP4 now come from tikwm.com first, which works from the server IP, and yt-dlp remains as fallback. A blocked metadata probe no longer opens the circuit breaker and blocks the download.
- `/etc/yt-dlp.conf` no longer forces a global `--cookies` file, so other sites (YouTube, Facebook) stop writing their cookies into TikTok's jar. TikTokGuard still passes its own jar per call.
- Impersonation-target rotation works with the real `yt-dlp --list-impersonate-targets` output (`Chrome-133`, not only lowercase names).

## [8.2.10] - 2026-11-25

### Changed

- `!ver` now states the real limitation for incoming view-once content: WhatsApp does not deliver it to linked devices (the bot only gets an `<unavailable type="view_once">` marker), and WA Web skips the resend for those by design. The reply no longer blames opening it on the phone, and the description no longer promises view-once support.

## [8.2.9] - 2026-11-25

### Changed

- Clarified the `!ver` reply for an already-unavailable view-once: it asks to use the command without opening the content on the phone next time.

## [8.2.8] - 2026-11-25

### Fixed

- `!ver` no longer waits ten seconds for a resend when WhatsApp already marked the quoted view-once as unavailable (`<unavailable type="view_once">`, recorded as `isViewOnce`). It now replies immediately saying the content never reached the bot.

### Added

- Recent inbound messages in the media-cache diagnostics also include `isViewOnce` and the sender `participant`.

## [8.2.7] - 2026-11-25

### Fixed

- `!ver` no longer waits ten seconds for a resend when the quoted stub was sent by the bot's own account. WhatsApp never delivers view-once content to other linked devices of the sender and their phone does not answer the request, so it fails immediately with an explanation.

## [8.2.6] - 2026-11-25

### Fixed

- `!ver` now requests a placeholder resend from the phone when the quoted message only arrived as an empty stub (`view_once_unavailable_fanout`) and polls the media cache for up to 10 seconds before reporting it as unavailable. Baileys deliberately skips its automatic resend request for that placeholder type, so view-once content never reached the cache.

### Added

- Recent inbound messages in the media-cache diagnostics also include `fromMe`, the stub type and its parameters.

## [8.2.5] - 2026-11-25

### Fixed

- `!ver` and media-cache diagnostics used `info`, but Docker starts the bot child with `LOG_LEVEL=warn`, so none of them reached `docker logs`. They are now warnings.

### Added

- The media cache remembers the last 20 inbound messages per process (id, keys, view-once flag). A `!ver` failure includes the recent ids for the chat, so it is visible whether the quoted message ever reached the bot at all.

## [8.2.4] - 2026-11-25

### Changed

- `!ver` failure logs now include `cacheSize` and `uptimeSeconds`, so an empty `cachedIds` can be traced to a bot restart instead of a lookup bug.
- The "original not in cache" reply now says exactly that and asks for a fresh view-once with the bot already running, instead of implying a download error.

## [8.2.3] - 2026-11-25

### Fixed

- The buffered logger passed `(message, meta)` straight to pino, which only reads fields from its first argument: every `logger.info/warn/error('text', { ... })` call was silently dropping its metadata. This is why `!ver` kept logging only `[VerCommand] fallo al reenviar` with no detail. Meta is now merged into one object and a bare `Error` is flattened (`name`, `message`, `stack`).

### Added

- `!ver` failures now include the ids of the messages cached for the chat (`cachedIds`), so a cache miss caused by an id/JID mismatch is visible.
- The media cache logs each view-once message it stores, with the inner keys and whether it carries `url`/`directPath`, to confirm the original ever reached the cache.

## [8.2.2] - 2026-11-25

### Added

- `!ver` now logs a structured diagnostic when it fails: cache hit/miss, which wrapper and inner keys arrived, whether the media carries `url`/`directPath`/`mediaKey`/`fileLength`, and the error's message, status and stack. Pino dropped the previous bare `Error` argument, which is why production only showed `[VerCommand] Error:`.

### Changed

- When the quoted stub has no `url`/`directPath` and the original is no longer cached, `!ver` explains that instead of a generic failure.

## [8.2.1] - 2026-11-25

### Fixed

- `!ver` rejected view-once videos whose cached copy had no CDN `url` (only `directPath`, which Baileys can still download). It now classifies by the media field itself and hands the whole original message — wrapper included — to `downloadMediaMessage`.
- The quoted-media cache also resolves by message id when the chat is addressed with another JID form (PN ↔ LID), which made view-once lookups miss.

## [8.2.0] - 2026-11-25

### Added

- `!ver` (`!img`, `!reenviar`) re-sends images, videos, voice notes/audio and text, including view-once content (`viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`).
- The quoted-media cache now stores view-once and disappearing-message envelopes, so their CDN url survives and the content can be re-sent.

### Fixed

- `!ver` always downloaded quoted content as an `imageMessage`, so quoted videos failed with a download error. It now picks the real media type and the original cached message instead of the url-less quote stub.

## [8.1.0] - 2026-11-25

### Added

- `!wm` / `!take` keeps audio stickers' sound: the renamed sticker is re-sent as an audio sticker with its original track, duration, waveform and dimensions (with the two-message fallback when the native relay fails).

### Fixed

- Baileys' generated protos drop the audio-sticker fields (26 inside `StickerMessage`, 134 wrapping it), so inbound audio stickers and replies quoting them lost their track before any command ran. The decoders now restore both fields, and the quoted-media cache recognises the wrapper.

## [8.0.1] - 2026-11-25

### Changed

- Sticker pack metadata is now minimal: title `ᴏʀʙɪᴛʙᴏᴛ` and publisher line `ʙʏ ᴄᴀʀʟᴏꜱ ɢ`, replacing the long multi-line branding.

## [8.0.0] - 2026-11-25

### Changed

- Project renamed to **OrbitBot**. Repository links, CI badge, package metadata, install scripts and the published Docker image (`ghcr.io/carlosgarcia-tech/orbitbot`) now point to [carlosgarcia-tech/OrbitBot](https://github.com/carlosgarcia-tech/OrbitBot). No references to the previous name remain.
- Group toggle commands are now `orbit-on`, `orbit-off` and `orbit-status` (hyphenated). The old spellings (`orbiton`, `orbitoff`, `orbitstatus`, `boton`, `botoff`, `encender`, `apagar`) keep working as aliases, and the off-state router accepts all of them.

### Added

- README and `.env.example` make the owner number requirement explicit: the bot only turns on for numbers listed in `OWNERS` / `OWNER_JIDS`.
- First activation in a group is documented and covered by an e2e test: the bot stays silent until its owner sends `.orbit-on` in that group.
- Native audio stickers (`!saudio`) with a fallback when the relay fails.

## [7.1.3] - 2026-10-01

### Changed

- Unified Docker image tag convention without the `v` prefix across both pipelines: `ci.yml` (push to main) and `release.yml` (Git tags) now publish the same `X.Y.Z`, `X.Y`, `X` and `latest` formats, following common Docker registry conventions.

### Fixed

- The `{{minor}}` pattern of `metadata-action` produced only the minor digit (junk tags `1`, `6`, `12`... on ghcr.io) instead of the floating minor; it now uses `{{major}}.{{minor}}` and each release publishes the `X.Y` tag.

### Removed

- The raw Git tag (`vX.Y.Z`) is no longer published on the release Docker image: the semver patterns cover the full version and the raw tag only duplicated the release under a different convention.

## [7.1.2] - 2026-10-01

### Added

- Quick install script `OrbitBot.sh` versioned in the repository, replacing the external gist from the quick start: resolves the version to install from the argument (with or without `v`), the local `package.json`, or the latest GitHub release; detects apt/dnf/pacman, requires Node.js 20+, applies the `whatsapp-rust-bridge` patch and creates an initial `.env` with pairing-code authentication.
- `OrbitBot.sh` included in the CI `shellcheck` job.

### Changed

- `install-termux.sh` now shows the project version read dynamically from `package.json` (header, help, log and banner) instead of a fixed version that went stale on every release, using the same dependency-free mechanism (`sed`) with a fallback when the file is missing.

### Fixed

- The README quick start URL pointed to a nonexistent gist (404); it now serves the script from `raw.githubusercontent.com` and the example is pinned to the release version.

## [7.1.1] - 2026-10-01

### Added

- `shellcheck` job in the CI pipeline validating the repository `.sh` scripts (`deploy.sh`, `entrypoint.sh`, `install-termux.sh`, `stop.sh`) on every push and PR, blocking the Docker image publication on failure.
- "Termux (Android)" section in the README with the one-command install and a troubleshooting section for typical Termux errors (bot stopped when the phone sleeps, `npm install` OOM, startup after install, Node version, storage permissions and conversions without LibreOffice).

### Changed

- `install-termux.sh` adapted to the 7.x series: Node.js 20+ requirement with explicit verification, installation of PyMuPDF, pdf2docx and python-pptx for the document conversion bridge, `python3` symlink for `PythonBridge`, initial `.env` with `PHONE_NUMBER` and `USE_PAIRING_CODE` (pairing instead of QR), creation of `data/assets` and `data/backups` directories, and a warning about the LibreOffice limitation on Android.
- Format cleanup in LICENSE (no decorative lines) and aligned README tables.

### Fixed

- `install-termux.sh`: `--minimal` mode did not apply the `whatsapp-rust-bridge` patch because `--ignore-scripts` skips the `postinstall` and the bot would not start; the patch is now always applied. `A && B || C` patterns replaced with explicit `if/else` (ShellCheck SC2015).
- `entrypoint.sh`: the shebang was on the second line, so running the Docker entrypoint directly failed because it could not find the interpreter (ShellCheck SC1128).
- `deploy.sh`: unused variables removed (`STEEL`, `DB_AFTER`, `mnt`) and `local` declarations separated from their assignments to avoid masking exit codes (ShellCheck SC2034/SC2155).

## [7.1.0] - 2026-10-01

### Added

- Owner command `!lottery reset` (alias `--reset`) that allows restarting the lottery from the chat, with state persistence across bot restarts.
- Lottery tickets with unique codes generated via `crypto.randomBytes`.
- End-to-end suite for the main pipeline (full `!ping`, prefixless commands, message deduplication, offline echo) built on a harness with a `FakeWASocket` injected through `WASocketFactory`.
- Dedicated `e2e` job in the CI pipeline that blocks Docker image publication until the end-to-end tests pass.
- Coverage report to Codecov plus CI and coverage badges in the README.

### Fixed

- The `ping` alias was shadowed by `HealthCommand`; it now resolves to `PingCommand`. A cross-collision test (command name vs alias) was added to the command uniqueness test.
- Fixed 14 alias collisions between commands (`kick` → moderation, `top` → leaderboards, `truth` → game, `search` → web search with `SearchCommand` renamed to `find`, `quote`, `backup`/`restore` split, subbots, `health`, `vote`, `translate`, `poetry`, `flirt`, `love`, `kickout`).

### Changed

- README rewritten to reflect the real state of the project (install, commands, architecture, deployment).
- Test coverage is reported in `lcov` format for Codecov submission.

## [7.0.1] - 2026-06-26

### Fixed

- `parseCommand` only accepted `config.prefix`, while the pipeline detected commands with `config.prefix`, `.` and `!`. If the used prefix did not match exactly, the command was silently dropped. `parseCommand` now looks for the first matching prefix among `[config.prefix, '.', '!']`.
- Null-safety in `loadReminders`, `loadPolls` and `loadLists` of `PersistenceService`: null or corrupted data in Redis caused exceptions of the type `Cannot read properties of null`. Property access is now pre-checked.
- Errors when instantiating commands in `PluginLoader` were logged without identifying the offending file; the error context now includes the file.

## [7.0.0] - 2026-06-23

- Launch of the 7.x series. Previous versions have no detailed changelog.
