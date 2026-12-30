# Novatek HTTP Protocol & MP4 Binary Atom Reference

## Safe Read-Only Commands (`?custom=1&cmd=<id>`)
| Cmd | Name | Response | Notes |
| --- | --- | --- | --- |
| `2016` | `CMD_MOVIE_RECORDING_TIME` | `<Value>` seconds | Elapsed seconds in active loop recording segment |
| `2019` | `CMD_MOVIE_GET_LIVEVIEW_FMT` | `<MovieLiveViewLink>` / `<String>` | Auto-discovers RTSP stream path (validated before passing to FFmpeg) |
| `3012` | `CMD_SYSTEM_INFO` | `<String>` firmware string | Longest match against `command_map.json` model keys (`A329S` beats `A329`) |
| `3014` | `CMD_QUERY_CUR_STATUS` | Repeated `<Cmd>N</Cmd><Status>V</Status>` | Pair `2001` is record state (`1`=recording, `0`=stopped) |
| `3015` | XML file listing | `<File><NAME/FPATH/SIZE/TIMECODE/TIME/ATTR>` | `ATTR == 33` means read-only (`RO/`); slower than HTML scraping |
| `3016` | `CMD_HEARTBEAT` | `<Status>0</Status>` | Fast reachability probe for multi-address failover & test-dashcam |
| `3017` | `CMD_DISK_FREE_SPACE` | `<Value>` bytes | Free space on SD card |
| `3024` | `CMD_GET_CARD_STATUS` | `<Value>` `0=removed`, `1=inserted`, `2=locked` | Display warning when `!= 1` |
| `4001` / `4002` | `CMD_THUMB` / `CMD_SCREEN` | Raw JPEG bytes | Requires uppercase `A:\DCIM\...` path; validate `FF D8 FF` magic, cache & negative-cache with per-host circuit breaker |
| `8058` | `CMD_GET_GPS_INFO` | `<lat>/<lng>/<alt>/<spd>/<timestamp>` + `<SAT>` | Unsigned magnitude on some firmware — restore signs via saved reference locations |
| `8228` / `8229` | `CMD_GET_PLATE_NUMBER` / `CMD_WATERMARK_CUSTOM_TXT` | `<String>` | Current license-plate and custom watermark strings |
| `8252` | `CMD_GET_HDR_TIME` | `<Start>`, `<End>` (`HH:MM:SS`) | Auto-HDR schedule readback |
| `8260` | `CMD_GET_SENSOR_NUMBER` | `FrontSensor`, `RearSensor`, `InteriorSensor`, `TelephotoSensor`/`TeleSensor`, `Total` | Maps to `F+R+I+T` tags in `command_map.json` |
| `9326` | `CMD_GET_SSD_FREE_SPACE` | `<Value>` bytes | External USB-C SSD free space (A329 series) |
| `9328` | `CMD_GET_FILE_LIST_BY_PAGE` | `str=querry` (`<Value>` count) / `str=list&start=S&end=E` | Exact sizes & timestamps without `3015` timeouts; falls back to HTML/`3015` if unsupported |
| `9344` | `CMD_GET_CURRENT_VOLTAGE` | `<Value>` / `<String>` | Normalize volts / deci-volts (`100..360`) / millivolts (`5000..36000`); valid range `5.0..36.0 V` |
| `9345` | `CMD_GET_ACC_CONNECT_STATUS` | `<Value>` `1=hardwired`, `0=USB` | Hardwire kit ACC detection |
| `9350` | `CMD_PARKING_GEOFENCING` | `<Zone1..3>`, `<GPS1..3>lat,lon,radius` | `9355` on S330/S340; supports `str=on|off&zone=0..2` and `str=update&zone=0..2&range=20..500` |

## Safe Action & String Control Commands
| Cmd | Name | Parameters | Safety Notes |
| --- | --- | --- | --- |
| `2001` | `CMD_RECORD` | `par=1\|0` | Explicit Start/Stop Recording; verify via `3014` |
| `2015` | `CMD_MOVIE_LIVEVIEW_START` | `par=1\|0` | Best-effort start on viewfinder open, stop on close |
| `2017` | `CMD_MOVIE_REC_TRIGGER_RAWENC` | none | Trigger still snapshot onto camera SD card |
| `3001` | `CMD_MODECHANGE` | `par=0\|1\|2` | Only use Playback (`2`) for opt-in SSD pass (`SYNC_SSD_ENABLED`); restore Movie (`1`) & recording in `finally` |
| `3005` / `3006` | `CMD_SET_DATE` / `CMD_SET_TIME` | `str=YYYY-MM-DD` (fallback `YY-MM-DD`), `HH:mm:ss` | Optional 12h auto-sync when no GPS fix |
| `8202` / `3028` | `CMD_CHANGE_VIDEO_SOURCE` | `par=<index>` | Preview lens/PiP source switching inside viewfinder |
| `8218` / `8219` | `CMD_WATERMARK_PLATE_NUMBER` / `CMD_WATERMARK_CUSTOM` | `str=<ascii>` | Printable ASCII only; reject XML special chars (`< > & " '`) |
| `8251` | `CMD_SET_HDR_TIME` | `str=HH:MM:SS-HH:MM:SS` | Validate range and read back via `8252` |
| `9327` | `CMD_GET_FILE_BY_FOLDER` | `par=0` (SD) / `par=1` (SSD) | Strictly opt-in & interlocked via `withStorageSwitchLock` (refused while downloads active) |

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
