# Sticker golden fixtures

Small inputs used by the sticker benchmark and the parity harness. They are
committed as binaries so every machine measures the same bytes; the expected
shape of each output lives in `manifest.json`.

Regenerate them from the repository root with:

```bash
cd tests/fixtures/stickers
ffmpeg -y -v error -f lavfi -i "gradients=s=512x512:c0=0x1e3a8a:c1=0x22c55e" -frames:v 1 static.png
ffmpeg -y -v error -f lavfi -i "testsrc=s=513x257" -frames:v 1 odd.png
ffmpeg -y -v error -f lavfi -i "testsrc=s=2048x1536" -frames:v 1 oversize.png
ffmpeg -y -v error -f lavfi -i "color=c=black@0.0:s=256x256,format=rgba" \
  -vf "drawbox=x=64:y=64:w=128:h=128:color=red@1:t=fill" -frames:v 1 alpha.png
ffmpeg -y -v error -f lavfi -i "testsrc=s=240x240:d=1:r=10" -loop 0 animation.gif
ffmpeg -y -v error -f lavfi -i "testsrc=s=160x160" -frames:v 1 one-frame.gif
ffmpeg -y -v error -f lavfi -i "testsrc=s=128x128:d=3:r=20" -loop 0 many-frames.gif
ffmpeg -y -v error -f lavfi -i "testsrc=s=320x240:d=2:r=15" \
  -c:v libx264 -pix_fmt yuv420p -movflags +faststart video.mp4
ffmpeg -y -v error -f lavfi -i "sine=frequency=440:duration=1" \
  -c:a libopus -b:a 32k audio.ogg
```

The SSIM step of the parity harness needs an ffmpeg build with the `webp_anim`
decoder. Ubuntu CI ships it; Termux builds may not, in which case the harness
reports `ssim unavailable` instead of silently passing.
