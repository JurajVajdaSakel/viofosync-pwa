# Novatek HTTP Protocol & MP4 Binary Atom Reference

## Safe Read-Only Commands (`?custom=1&cmd=<id>`)
| Cmd | Name | Response | Notes |
| --- | --- | --- | --- |
| `3012` | `CMD_SYSTEM_INFO` | `<String>` firmware string | Longest match against `command_map.json` model keys (`A329S` beats `A329`) |
| `3014` | `CMD_QUERY_CUR_STATUS` | Repeated `<Cmd>N</Cmd><Status>V</Status>` | Pair `2001` is record state (`1`=recording, `0`=stopped) |
| `3015` | XML file listing | `<File><NAME/FPATH/SIZE/TIMECODE/TIME/ATTR>` | `ATTR == 33` means read-only (`RO/`); slower than HTML scraping |
| `3017` | `CMD_DISK_FREE_SPACE` | `<Value>` bytes | Free space on SD card |
| `3024` | `CMD_GET_CARD_STATUS` | `<Value>` `0=removed`, `1=inserted`, `2=locked` | Display warning when `!= 1` |
| `8058` | `CMD_GET_GPS_INFO` | `<lat>/<lng>/<alt>/<spd>/<timestamp>` + `<SAT>` | Unsigned magnitude on some firmware — restore signs via saved reference locations |
| `8260` | `CMD_GET_SENSOR_NUMBER` | `FrontSensor`, `RearSensor`, `InteriorSensor`, `TelephotoSensor`/`TeleSensor`, `Total` | Maps to `F+R+I+T` tags in `command_map.json` |
| `9350` | `CMD_PARKING_GEOFENCING` | `<Zone1..3>`, `<GPS1..3>lat,lon,radius` | `9355` on S330/S340; supports `str=on|off&zone=0..2` and `str=update&zone=0..2&range=20..500` |

## HTML Directory Listing (Fast Mode)
- Paths: `/DCIM/Movie`, `/DCIM/Movie/Parking`, `/DCIM/Movie/RO`
- Caveat: sizes are rounded to MB (`"102.00 MB"`). Always verify exact size via `HEAD` before trusting auto-delete guards.
- Filename layouts:
  - `YYYY_MMDD_HHMMSS_NNNN[PE]?[FRTI].MP4` (standard)
  - `YYYYMMDD_HHMMSS_NNNN[PE]?[FRTI].MP4` (no year separator)
  - `YYYY_MMDD_HHMMSS_[FRTI].MP4` (sequence-less, e.g. A139 Pro)
  - `YYYYMMDDHHMMSS_NNNNNN.MP4` (compact single-channel = GPS-bearing front lens)

## MP4 Binary Atom Parsing (`moov` / `mvhd` / `gps `)
- Walk top-level boxes `[uint32be size][4s type]`. Handle `size == 1` (64-bit largesize) and `size == 0` (to EOF) cleanly; bail out if `size < headerLen`.
- **Duration fast path (`moov/mvhd`)**:
  - v0 header: skip 4B version/flags + 4B ctime + 4B mtime -> `uint32be timescale`, `uint32be duration`.
  - v1 header: skip 4B version/flags + 8B ctime + 8B mtime -> `uint32be timescale`, `uint64be duration`.
  - Ignore all-1s sentinel (`0xFFFFFFFF` / `0xFFFFFFFFFFFFFFFF`).
- **GPS track (`moov/gps ` -> `free` + `GPS ` boxes)**:
  - Each 8B entry inside `gps ` gives `[uint32be atom_pos][uint32be atom_size]`.
  - At `atom_pos`, verify `atom_size1 == atom_size`, type `'free'`, magic `'GPS '`.
  - Variable-offset scanner (A329S+): scan backward for `'A'` followed by `N|S` and `E|W`, then `offset = pointer - 24`.
  - Payload (little-endian): `hour, minute, second` (`3×u32`), `year, month, day` (`3×u32`), `active, latHemi, lonHemi, pad` (`4×c`), `latRaw, lonRaw` (`2×f32`, DDMM.MMMM), `speedKnots, bearing` (`2×f32`).
  - Speed conversion: `speedMps = speedKnots * 0.514444`.
  - Apply 5-point median spatial outlier filter (`OUTLIER_RETURN_RADIUS_M = 150.0`).
  - Rebase atom clock onto filename wall-clock (snapped to 30-min granularity) because firmware varies between UTC and local clock.

## Hard-Braking / Incident Auto-Tagging (v3 GPS Triage)
- Over consecutive 1 Hz moving fixes (`dt` in `[0.5, 2.5]` s):
  - `accel_g = ((v2_mps - v1_mps) / dt) / 9.80665`.
  - Flag **hard braking** when `accel_g <= -0.45` (configurable threshold), **hard accel** when `>= 0.40`, or **sharp turn** via heading rate.
  - Auto-prioritize all sibling lenses (`F`/`R`/`T`/`I`) of flagged captures to the front of the download queue.

## Live Camera Viewfinder (RTSP — v3)
- Novatek station-mode RTSP URL (typically `rtsp://<camera-ip>/xxxx.mov` or `rtsp://<camera-ip>/live` depending on firmware; confirm via model probe and stop recording briefly only if required by firmware).
- Bridge server-side with FFmpeg (`-rtsp_transport tcp -c:v copy -f mp4 -movflags frag_keyframe+empty_moov+default_base_moof`) over WebSocket/HLS to avoid browser RTSP limitations.
