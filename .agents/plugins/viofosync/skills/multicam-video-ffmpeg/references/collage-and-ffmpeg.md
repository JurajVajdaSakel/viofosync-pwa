# 3-Channel Collage Layouts & FFmpeg FilterGraph Reference

## Collage Layout Presets (`1920x1080` or `3840x2160` base, scaled proportionally)
1. **Hero Top + Dual Split** (`hero_top_split`):
   - Front spans top `100% × 60%`; Rear bottom-left `50% × 40%`; Interior/Tele bottom-right `50% × 40%`.
   - Use `scale` with `force_original_aspect_ratio=decrease,pad=...` or `increase,crop=...` + `xstack=inputs=3:layout=0_0|0_h0|w1_h0`.
2. **Cinema Asymmetric** (`asymmetric`):
   - Front left `66.7% × 100%`; Rear top-right `33.3% × 50%`; Interior/Tele bottom-right `33.3% × 50%`.
3. **2×2 Quad + Live Map Tile** (`quad_map`):
   - Top-left Front, top-right Rear, bottom-left Interior/Tele, bottom-right static/animated MapLibre route tile or telemetry dashboard card rendered offscreen.
4. **Dual-PiP** (`dual_pip`):
   - Main camera fullscreen + up to 2 configurable corner/size/opacity insets (e.g., Front main + Rear top-right + Interior top-left), with optional `hflip` per lens.
5. **Vertical 9:16 3-Stack** (`vertical_stack`):
   - `1080×1920` output (`Front` top `1080×640`, `Rear` middle `1080×640`, `Interior/Tele` bottom `1080×640`) for mobile/Reels/WhatsApp sharing.

## Multi-Format Output Matrix
| Preset | Container / Video / Audio | Encoder Options |
| --- | --- | --- |
| Universal MP4 | `.mp4` / H.264 / AAC 128k | `libx264 -preset fast -crf 23` / `h264_qsv -global_quality 23` / `h264_vaapi -rc_mode CQP -qp 24` / `h264_nvenc -preset p5 -cq 23` / `h264_videotoolbox -q:v 65` |
| Archive 4K HEVC | `.mp4` or `.mkv` / H.265 / AAC 160k | `libx265 -crf 24 -tag:v hvc1` / `hevc_qsv` / `hevc_vaapi` / `hevc_nvenc` / `hevc_videotoolbox -q:v 65 -tag:v hvc1` |
| Web Share AV1/VP9 | `.webm` / AV1 or VP9 / Opus 96k | `libsvtav1 -crf 32 -preset 6` or `libvpx-vp9 -crf 34 -b:v 0` |
| Size-Targeted (<25 MB / <50 MB) | `.mp4` / H.264 / AAC 96k | `targetBps = floor((targetBytes * 8 * 0.92) / durationS) - 96_000`; clamp min 400 kbps (auto-step resolution `1080p -> 720p -> 540p` if below threshold) |
| Loop Clip | `.webp` or `.gif` | Animated WebP (`libwebp -q:v 70 -loop 0 -vf fps=12,scale=640:-1`) or 2-pass palette GIF (`palettegen` + `paletteuse`) |
| 3CH Evidence Snapshot | `.png` / `.jpg` | Extract synchronized frame per lens + `hstack`/`xstack` composite with timestamp/GPS header bar |
| Insurance Evidence ZIP | `.zip` | Exported `.mp4` + `.gpx` route + `.srt` soft telemetry subtitles + GeoJSON/CSV + `SHA256SUMS.txt` manifest |

## DeriveWorker Artifacts (Per Clip)
- **Thumbnail**: `.thumbs/<id>.jpg` (`320px` wide at `t=1s`).
- **Filmstrip Sprite**: `.filmstrips/<id>.jpg` + `<id>.json` (interval `8s`, `160×90` tiles; prefer single-pass `fps=1/8,scale=160:90,tile=Nx1` or fast keyframe-skip benchmarked on host).
- **Scrub Proxy (opt-in)**: `.proxies/<id>_540p.mp4` (`-vf scale=960:-2 -g 15 -bf 0 -movflags +faststart`).
- **Audio Waveform Peaks**: `.waveforms/<id>.json` (10–20 normalized peak buckets/sec extracted via FFmpeg `-ac 1 -ar 4000 -f s16le pipe:1`).
