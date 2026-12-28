---
name: viofo-novatek-protocol
description: >-
  Use when modifying or porting Viofo/Novatek dashcam HTTP netapp commands,
  camera settings control, DESTRUCTIVE_CMDS safety rules, HTTP RangeReader MP4
  moov/GPS atom parsing, GPS triage, deceleration anomaly detection, RTSP live
  viewfinder streams, or primary/fallback CameraConnectionCoordinator failover.
---

# Viofo / Novatek Protocol & GPS Triage Skill

## Core Safety Rules
1. **Never send or expose `DESTRUCTIVE_CMDS`**: `3010` (format SD), `3011` (factory reset), `3013` (daemon wedge), `3018` (restart Wi-Fi), `3023` (kick client), `4003` (delete file — only via verified 3-guard delete path), `8230` (reboot), `9316` (delete SSD), `9317` (format SSD).
2. **Respect the ~3-connection HTTP ceiling**: The camera's single-threaded daemon resets sockets above ~3 concurrent connections and drops concurrent control calls. Always route through the shared semaphore (`CAMERA_HTTP_SEM` in Python / `CameraConnectionCoordinator` in NestJS: max 3 total, mutex 1 for control).
3. **Failover everywhere**: Try the hub's currently active online address first, then fall back from `ADDRESS` to `ADDRESS_FALLBACK` only on unreachable/network errors (never on 400/403 validation errors).
4. **Sensor tags**: Parse `FrontSensor`, `RearSensor`, `InteriorSensor`, **and** `TelephotoSensor` / `TeleSensor` (`F`, `R`, `I`, `T`) so A329 telephoto models resolve `F+R+T` / `F+I+T` / `F+R+I+T` tags from `command_map.json`.
5. **Active recording guard**: Never rely on `moov` presence alone as finalization proof on A229/A329 firmware (they pre-allocate `moov` near the front). Check `cmd=3014` pair `2001` (`0` = stopped, `1`/`None` = hold newest capture group) and keep the stream-outgrows-expected-size abort.

## Workflow & References
- See [references/protocol-and-atoms.md](./references/protocol-and-atoms.md) for the command ID table, MP4 `moov`/`mvhd`/`free`/`GPS ` binary atom layout, variable-offset `A{N,S}{E,W}` signature scanner, RTSP viewfinder endpoint, and `d(speed)/dt` hard-braking anomaly detection (`< -0.45g`).
- In TypeScript (`apps/api`), implement `RangeReader` over `undici` `Range: bytes=start-end` requests and binary scanning with `Buffer` / `DataView` (avoid string conversions of binary chunks).
- Keep `viofosync_lib/data/command_map.json` as the single source of truth for per-model command IDs and option enumerations.
