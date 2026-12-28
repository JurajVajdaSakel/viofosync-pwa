---
name: multicam-video-ffmpeg
description: >-
  Use when building or modifying multi-channel synchronized video playback
  (Front/Rear/Tele/Interior), PiP or 3-channel collage layouts, 540p scrub
  proxies, audio waveforms, timeline NLE compositing, or single-pass
  hardware-accelerated FFmpeg exports (H.264, HEVC, AV1/WebM, size-targeted
  presets, GIF/WebP, 3CH snapshots, SRT/ASS telemetry HUDs, evidence ZIPs).
---

# Multi-Camera Video & FFmpeg Pipeline Skill

## Playback & Sync Principles
1. **Inline vs Attachment**: Stream `<video>` elements via `?inline=1` (no `Content-Disposition: attachment`). Reserve attachment headers strictly for user-initiated downloads.
2. **Master-Follower Multi-Cam Sync**:
   - Front `<video>` is the master (audio + GPS timeline clock).
   - Sync Rear / Tele / Interior followers via `requestVideoFrameCallback`:
     - `|drift| < 25 ms`: no-op.
     - `25 ms <= |drift| <= 120 ms`: gently steer follower `playbackRate` (`0.97`–`1.03`).
     - `|drift| > 120 ms` or seek: snap `follower.currentTime = targetOffset`.
     - If any visible video fires `waiting`, pause the group and resume together on `canplay`.
3. **Two-Tier Proxies & Gapless Cuts**:
   - Optional 540p H.264 `-g 15` scrub proxies (`.proxies/<id>_540p.mp4`, ~1.5 Mbps each) keep 3-channel scrubbing smooth (~4.5 Mbps vs ~110 Mbps raw 4K/2K). Swap to original 4K when paused or zoomed in (license-plate loupe).
   - Double-buffer next 60s capture segment 5s before EOF in hidden standby `<video>` elements for zero black flash across segment boundaries.

## FFmpeg Export Invariants
1. **Probe max resolution across ALL timeline pieces** — never use only `pieces[0]` (starting on a 1080p rear clip would silently downscale a 4K front timeline).
2. **Single-pass audio encoding**: Extract/cut timeline audio segments into lossless PCM `.wav`, concat, and encode AAC **once** during final mux (never AAC -> AAC).
3. **Consistent trim flags & GOP alignment**: Place `-ss` and `-t` consistently on every piece; verify QSV (`scale_qsv`/`overlay_qsv` with `x=/y=`), VAAPI (`-vaapi_device` + `format=nv12,hwupload`), NVENC, and VideoToolbox (`-q:v 65` quality mode, never hardcoded flat `8M` bitrate).
4. **Atomic staging**: Write outputs to `<id>.part.<ext>` (keeping the real extension so FFmpeg selects the muxer!) and rename with `os.replace` / `fs.rename` only after exit code `0` and non-zero size verification.
5. **See [references/collage-and-ffmpeg.md](./references/collage-and-ffmpeg.md)** for exact `xstack`/`overlay` filtergraphs, size-target bitrate math (<25MB / <50MB), 3CH snapshots, WebP/GIF, ASS/SRT telemetry HUDs, and SHA-256 evidence ZIPs.
