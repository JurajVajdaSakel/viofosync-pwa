import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { XMLParser } from 'fast-xml-parser';
import { request as undiciRequest } from 'undici';
import { Inject, Injectable } from '@nestjs/common';
import {
  CMD_AUTO_POWER_OFF,
  CMD_DELETE_ONE_FILE,
  CMD_DISK_FREE_SPACE,
  CMD_FILE_LIST,
  CMD_GET_ACC_CONNECT_STATUS,
  CMD_GET_CARD_STATUS,
  CMD_GET_CURRENT_VOLTAGE,
  CMD_GET_FILE_BY_FOLDER,
  CMD_GET_FILE_LIST_BY_PAGE,
  CMD_GET_GPS_INFO,
  CMD_GET_HDR_TIME,
  CMD_GET_PLATE_NUMBER,
  CMD_GET_SENSOR_NUMBER,
  CMD_GET_SSD_FREE_SPACE,
  CMD_HEARTBEAT,
  CMD_MODECHANGE,
  CMD_MOVIE_GET_LIVEVIEW_FMT,
  CMD_MOVIE_LIVEVIEW_START,
  CMD_MOVIE_RECORDING_TIME,
  CMD_MOVIE_REC_TRIGGER_RAWENC,
  CMD_QUERY_CUR_STATUS,
  CMD_RECORD_STATE,
  CMD_SCREEN,
  CMD_SET_DATE,
  CMD_SET_HDR_TIME,
  CMD_SET_TIME,
  CMD_SYSTEM_INFO,
  CMD_THUMB,
  CMD_WATERMARK_CUSTOM,
  CMD_WATERMARK_CUSTOM_TXT,
  CMD_WATERMARK_PLATE_NUMBER,
  CMD_WIFI_FREQUENCY,
  DESTRUCTIVE_CMDS,
  GEOFENCE_KEY,
  GEOFENCE_RADIUS_MAX_M,
  GEOFENCE_RADIUS_MIN_M,
  GEOFENCE_ZONES,
  RECORD_GATED_CMDS,
  commandSupportStatus,
  detectModel,
  getModelCommands,
  getModelOptions,
  isDestructiveCmd,
  isRoSource,
  modelSupportsCmd,
  resolveModelCommand,
  resolveSensorTag,
  type CameraCatalogDto,
  type CameraGeofenceDto,
  type CameraGeofenceZoneDto,
  type CameraGpsDto,
  type CameraHdrScheduleDto,
  type CameraInfoDto,
  type CameraPowerOffResultDto,
  type CameraWatermarksDto,
  type ClockSyncResultDto,
  type ListingMode,
} from '@viofosync/shared';
import {
  CameraConnectionCoordinator,
  CameraUnreachableError,
} from '../cameras/coordinator.service.js';
import {
  cameraPathBasename,
  formatClockStrings,
  isValidJpegBuffer,
  normalizeHdrTime,
  parseAccConnected,
  parseHdrSchedule,
  parseLiveViewRtspPath,
  parseNonNegativeInt,
  parsePagedFileCount,
  parseStatusOk,
  parseVoltageVolts,
  sanitizeWatermarkText,
  toCameraDrivePath,
  toCameraWindowsPath,
} from './novatek-parsers.js';

export class DestructiveCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DestructiveCommandError';
  }
}

export class CameraValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CameraValidationError';
  }
}

export class GeofenceNoFixError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeofenceNoFixError';
  }
}

export class DownloadDeferredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DownloadDeferredError';
  }
}

export class PagedListingUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PagedListingUnsupportedError';
  }
}

export interface RemoteRecording {
  name: string;
  filepath: string;
  sizeBytes: number;
  timecode: number;
  recordedAt: number;
  attr: number;
  isRo: boolean;
}

const UA = 'viofosync-control/3.0';
const DCIM_DIRS = ['/DCIM/Movie', '/DCIM/Movie/Parking'];
const DCIM_DIRS_RO = ['/DCIM/Movie/RO'];
const TAG_RE = /<(\w+)>([^<]*)<\/\1>/g;
const PAIR_RE = /<Cmd>(\d+)<\/Cmd>\s*<Status>(-?\d+)<\/Status>/g;
const SAT_RE = /<SAT>\s*<SatNum>(\d+)<\/SatNum>\s*<SNR>(-?\d+)<\/SNR>\s*<\/SAT>/g;
const ZONE_GPS_RE = /^(-?[\d.]+),(-?[\d.]+),(\d+)$/;
const HTML_FILE_RE = /<a href="([^"]+\.MP4)"><b>([^<]+)<\/b><\/a><td align=right>\s*([\d.]+)\s*([KMGT]?B)/gi;
const FW_MAIN_RE = /(?:^|_)(V\d+(?:\.\d+)*)_(\d{6}|\d{8})$/;
const FW_EXTRA_RE = /^(V\d+(?:\.\d+)*)(?:_\d+)?$/;

const SIZE_MULT: Record<string, number> = {
  B: 1,
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
};

const xmlParser = new XMLParser({ ignoreAttributes: true, parseTagValue: false });

export function normalizeBaseUrl(address: string): string {
  const trimmed = address.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function flatTags(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(TAG_RE)) {
    if (!(m[1] in out)) out[m[1]] = m[2].trim();
  }
  return out;
}

export function parseFirmware(raw: string | null): { version: string; date: string | null; extra: string[] } | null {
  if (!raw) return null;
  const [first, ...rest] = raw.split(';');
  const m = FW_MAIN_RE.exec(first);
  if (!m) return null;
  const digits = m[2].length === 8 ? m[2] : `20${m[2]}`;
  const year = Number(digits.slice(0, 4));
  const month = Number(digits.slice(4, 6));
  const day = Number(digits.slice(6, 8));
  const dt = new Date(Date.UTC(year, month - 1, day));
  const dateValid =
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
  const extra = rest
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const em = FW_EXTRA_RE.exec(p);
      return em ? em[1] : p;
    });
  return {
    version: m[1],
    date: dateValid ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : null,
    extra,
  };
}

function signedCoords(
  lat: number,
  lon: number,
  refs: ReadonlyArray<[number, number]>,
): [number, number] {
  if (refs.length === 0 || lat < 0 || lon < 0) return [lat, lon];
  const dist = (a: [number, number], b: [number, number]) => {
    const dlon = (((a[1] - b[1] + 180) % 360) + 360) % 360 - 180;
    const midLat = ((a[0] + b[0]) / 2) * (Math.PI / 180);
    return Math.hypot(a[0] - b[0], dlon * Math.cos(midLat));
  };
  let best: [number, number] = [lat, lon];
  let bestDist = Infinity;
  for (const sl of [1, -1]) {
    for (const so of [1, -1]) {
      const cand: [number, number] = [sl * lat, so * lon];
      const d = Math.min(...refs.map((r) => dist(cand, r)));
      if (d < bestDist) {
        bestDist = d;
        best = cand;
      }
    }
  }
  return best;
}

export interface ByteRangeReader {
  size(): Promise<number>;
  read(start: number, length: number): Promise<Buffer>;
}

export class BufferRangeReader implements ByteRangeReader {
  constructor(private readonly buf: Buffer) {}

  async size(): Promise<number> {
    return this.buf.length;
  }

  async read(start: number, length: number): Promise<Buffer> {
    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.min(this.buf.length, clampedStart + Math.max(0, length));
    return this.buf.subarray(clampedStart, clampedEnd);
  }
}

export class FileRangeReader implements ByteRangeReader {
  private readonly fd: number;
  private readonly fileSize: number;

  constructor(filePath: string) {
    this.fd = fs.openSync(filePath, 'r');
    this.fileSize = fs.fstatSync(this.fd).size;
  }

  async size(): Promise<number> {
    return this.fileSize;
  }

  async read(start: number, length: number): Promise<Buffer> {
    if (length <= 0 || start >= this.fileSize) return Buffer.alloc(0);
    const toRead = Math.min(length, this.fileSize - start);
    const buf = Buffer.alloc(toRead);
    const bytesRead = fs.readSync(this.fd, buf, 0, toRead, start);
    return buf.subarray(0, bytesRead);
  }

  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      // Ignore
    }
  }
}

const THUMB_NEG_CACHE_TTL_MS = 5 * 60_000;
const THUMB_BREAKER_FAIL_LIMIT = 3;
const THUMB_BREAKER_TTL_MS = 10 * 60_000;

@Injectable()
export class NovatekService {
  private readonly thumbNegCache = new Map<string, number>();
  private readonly thumbHostBreaker = new Map<string, { fails: number; openUntil: number }>();

  constructor(
    @Inject(CameraConnectionCoordinator) private readonly coordinator: CameraConnectionCoordinator,
  ) {}

  private async httpGet(url: string, timeoutMs = 10_000): Promise<string> {
    try {
      const res = await undiciRequest(url, {
        method: 'GET',
        headers: { 'user-agent': UA },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      const text = await res.body.text();
      if (res.statusCode >= 500) {
        throw new CameraUnreachableError(`HTTP ${res.statusCode} from ${url}`);
      }
      return text;
    } catch (err) {
      if (err instanceof CameraUnreachableError) throw err;
      throw new CameraUnreachableError(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
    }
  }

  private async sendRaw(
    address: string,
    cmd: number,
    opts?: { par?: string | number; str?: string; extra?: Record<string, string | number>; timeoutMs?: number },
  ): Promise<string> {
    if (isDestructiveCmd(cmd)) {
      throw new DestructiveCommandError(`cmd ${cmd} is destructive (${DESTRUCTIVE_CMDS[cmd]}); refused`);
    }
    const qs = new URLSearchParams({ custom: '1', cmd: String(cmd) });
    if (opts?.par !== undefined) qs.set('par', String(opts.par));
    if (opts?.str !== undefined) qs.set('str', opts.str);
    for (const [k, v] of Object.entries(opts?.extra ?? {})) {
      qs.set(k, String(v));
    }
    const url = `${normalizeBaseUrl(address)}/?${qs.toString()}`;
    return this.coordinator.runControl(address, () => this.httpGet(url, opts?.timeoutMs));
  }

  private async sendTags(
    address: string,
    cmd: number,
    opts?: { par?: string | number; str?: string; extra?: Record<string, string | number>; timeoutMs?: number },
  ): Promise<Record<string, string>> {
    return flatTags(await this.sendRaw(address, cmd, opts));
  }

  private async tryReadNumericTag(
    address: string,
    cmd: number,
    tag: string,
    timeoutMs?: number,
  ): Promise<number | null> {
    try {
      const val = (await this.sendTags(address, cmd, { timeoutMs }))[tag];
      return val && /^-?\d+$/.test(val) ? Number(val) : null;
    } catch (err) {
      if (err instanceof CameraUnreachableError) return null;
      throw err;
    }
  }

  private async tryReadSensors(
    address: string,
    timeoutMs?: number,
  ): Promise<{ sensors: CameraInfoDto['sensors']; camera_tag: string | null }> {
    try {
      const s = await this.sendTags(address, CMD_GET_SENSOR_NUMBER, { timeoutMs });
      return {
        sensors: {
          front: s.FrontSensor ?? null,
          rear: s.RearSensor ?? null,
          interior: s.InteriorSensor ?? null,
          tele: s.TelephotoSensor ?? s.TeleSensor ?? null,
          total: s.Total ?? null,
        },
        camera_tag: resolveSensorTag(s),
      };
    } catch (err) {
      if (err instanceof CameraUnreachableError) return { sensors: null, camera_tag: null };
      throw err;
    }
  }

  private cardStatusLabel(val: number | null): string | null {
    const labels: Record<number, string> = { 0: 'removed', 1: 'inserted', 2: 'locked' };
    return val !== null ? (labels[val] ?? null) : null;
  }

  async ping(address: string, timeoutMs = 3_000): Promise<{ ok: boolean; latency_ms: number }> {
    const started = Date.now();
    const raw = await this.sendRaw(address, CMD_HEARTBEAT, { timeoutMs });
    const tags = flatTags(raw);
    return { ok: parseStatusOk(tags), latency_ms: Date.now() - started };
  }

  async getLiveViewFormat(address: string, timeoutMs = 3_000): Promise<string | null> {
    const raw = await this.sendRaw(address, CMD_MOVIE_GET_LIVEVIEW_FMT, { timeoutMs });
    return parseLiveViewRtspPath(flatTags(raw));
  }

  async setLiveViewActive(address: string, active: boolean, timeoutMs = 3_000): Promise<boolean> {
    try {
      const tags = await this.sendTags(address, CMD_MOVIE_LIVEVIEW_START, {
        par: active ? 1 : 0,
        timeoutMs,
      });
      return parseStatusOk(tags);
    } catch {
      return false;
    }
  }

  async triggerSnapshot(address: string): Promise<{ ok: boolean; raw_status: string | null }> {
    const tags = await this.sendTags(address, CMD_MOVIE_REC_TRIGGER_RAWENC);
    return { ok: parseStatusOk(tags), raw_status: tags.Status ?? null };
  }

  async getVideoSourceControl(address: string, timeoutMs = 2_000): Promise<{
    cmd: number;
    current: number | null;
    options: Array<{ index: number; value: string }>;
  } | null> {
    const firmware = (await this.sendTags(address, CMD_SYSTEM_INFO, { timeoutMs })).String ?? null;
    const model = detectModel(firmware);
    const resolved = resolveModelCommand(model, 'CMD_CHANGE_VIDEO_SOURCE');
    if (!resolved) return null;
    const { camera_tag } = await this.tryReadSensors(address, timeoutMs);
    const opts = getModelOptions(model, resolved.cmd, camera_tag);
    if (opts.length === 0) return null;
    const pairs = await this.readStatusPairs(address);
    const found = pairs.find(([c]) => c === resolved.cmd);
    return {
      cmd: resolved.cmd,
      current: found ? found[1] : null,
      options: opts.map((o) => ({ index: o.index, value: o.value })),
    };
  }

  private async trySendTags(address: string, cmd: number, timeoutMs?: number): Promise<Record<string, string> | null> {
    try {
      return await this.sendTags(address, cmd, { timeoutMs });
    } catch (err) {
      if (err instanceof CameraUnreachableError) return null;
      throw err;
    }
  }

  async readTelemetry(
    address: string,
    model: string,
    timeoutMs?: number,
  ): Promise<{
    ssd_free_space_bytes: number | null;
    voltage_v: number | null;
    acc_connected: boolean | null;
    recording_elapsed_s: number | null;
  }> {
    let ssdFree: number | null = null;
    let voltageV: number | null = null;
    let accConnected: boolean | null = null;
    let recElapsed: number | null = null;

    if (modelSupportsCmd(model, CMD_GET_SSD_FREE_SPACE)) {
      const tags = await this.trySendTags(address, CMD_GET_SSD_FREE_SPACE, timeoutMs);
      if (tags) ssdFree = parseNonNegativeInt(tags, 'Value');
    }
    if (modelSupportsCmd(model, CMD_GET_CURRENT_VOLTAGE)) {
      const tags = await this.trySendTags(address, CMD_GET_CURRENT_VOLTAGE, timeoutMs);
      if (tags) voltageV = parseVoltageVolts(tags);
    }
    if (modelSupportsCmd(model, CMD_GET_ACC_CONNECT_STATUS)) {
      const tags = await this.trySendTags(address, CMD_GET_ACC_CONNECT_STATUS, timeoutMs);
      if (tags) accConnected = parseAccConnected(tags);
    }
    if (modelSupportsCmd(model, CMD_MOVIE_RECORDING_TIME)) {
      const tags = await this.trySendTags(address, CMD_MOVIE_RECORDING_TIME, timeoutMs);
      if (tags) recElapsed = parseNonNegativeInt(tags, 'Value');
    }

    return {
      ssd_free_space_bytes: ssdFree,
      voltage_v: voltageV,
      acc_connected: accConnected,
      recording_elapsed_s: recElapsed,
    };
  }

  async readInfo(address: string, timeoutMs?: number): Promise<CameraInfoDto> {
    const firmware = (await this.sendTags(address, CMD_SYSTEM_INFO, { timeoutMs })).String ?? null;
    const model = detectModel(firmware);
    const freeSpace = await this.tryReadNumericTag(address, CMD_DISK_FREE_SPACE, 'Value', timeoutMs);
    const cardStatus = await this.tryReadNumericTag(address, CMD_GET_CARD_STATUS, 'Value', timeoutMs);
    const { sensors, camera_tag } = await this.tryReadSensors(address, timeoutMs);
    const telemetry = await this.readTelemetry(address, model, timeoutMs);
    return {
      firmware,
      firmware_parts: parseFirmware(firmware),
      free_space_bytes: freeSpace,
      ssd_free_space_bytes: telemetry.ssd_free_space_bytes,
      voltage_v: telemetry.voltage_v,
      acc_connected: telemetry.acc_connected,
      recording_elapsed_s: telemetry.recording_elapsed_s,
      card_status: cardStatus,
      card_status_label: this.cardStatusLabel(cardStatus),
      sensors,
      camera_tag,
      model,
    };
  }

  async readStatusPairs(address: string): Promise<Array<[number, number]>> {
    const raw = await this.sendRaw(address, CMD_QUERY_CUR_STATUS);
    const pairs: Array<[number, number]> = [];
    for (const m of raw.matchAll(PAIR_RE)) {
      pairs.push([Number(m[1]), Number(m[2])]);
    }
    return pairs;
  }

  async readSyncStatusFlags(address: string): Promise<{ recordState: number | null; autoPowerOff: number | null }> {
    try {
      const pairs = await this.readStatusPairs(address);
      const rec = pairs.find(([cmd]) => cmd === CMD_RECORD_STATE);
      const autoOff = pairs.find(([cmd]) => cmd === CMD_AUTO_POWER_OFF);
      return {
        recordState: rec ? rec[1] : null,
        autoPowerOff: autoOff ? autoOff[1] : null,
      };
    } catch {
      return { recordState: null, autoPowerOff: null };
    }
  }

  async readRecordState(address: string): Promise<number | null> {
    return (await this.readSyncStatusFlags(address)).recordState;
  }

  async disarmAutoPowerOff(address: string): Promise<boolean> {
    const tags = await this.sendTags(address, CMD_AUTO_POWER_OFF, { par: 0 });
    return parseStatusOk(tags);
  }

  async powerOffCamera(address: string): Promise<CameraPowerOffResultDto> {
    const armTags = await this.sendTags(address, CMD_AUTO_POWER_OFF, { par: 1 });
    if (!parseStatusOk(armTags)) {
      return {
        ok: false,
        auto_power_off_armed: false,
        recording_stopped: false,
        wifi_disabled: false,
        message: 'Camera rejected auto power-off (cmd=3007=1).',
      };
    }
    const stopTags = await this.sendTags(address, CMD_RECORD_STATE, { par: 0 });
    if (!parseStatusOk(stopTags)) {
      try {
        await this.disarmAutoPowerOff(address);
      } catch {
        // Best-effort rollback
      }
      return {
        ok: false,
        auto_power_off_armed: false,
        recording_stopped: false,
        wifi_disabled: false,
        message: 'Camera refused to stop recording (cmd=2001=0); disarmed auto power-off.',
      };
    }
    let wifiDisabled = false;
    try {
      const wifiTags = await this.sendTags(address, CMD_WIFI_FREQUENCY, { par: 0 });
      wifiDisabled = parseStatusOk(wifiTags);
    } catch (err) {
      if (err instanceof CameraUnreachableError) {
        wifiDisabled = true;
      } else {
        throw err;
      }
    }
    return {
      ok: wifiDisabled,
      auto_power_off_armed: true,
      recording_stopped: true,
      wifi_disabled: wifiDisabled,
      message: wifiDisabled
        ? 'Wi-Fi disabled and auto power-off armed (~10 min idle shutdown).'
        : 'Armed auto power-off and stopped recording, but camera rejected Wi-Fi off (cmd=8201=0).',
    };
  }

  async readSettingsWithInfo(address: string, info: CameraInfoDto, modelOverride?: string) {
    const model = modelOverride ?? info.model;
    const cameraTag = info.camera_tag;
    const pairs = await this.readStatusPairs(address);
    const commands = getModelCommands(model);

    const settings = pairs.map(([cmd, value]) => {
      const entry = commands[String(cmd)];
      if (!entry) {
        return {
          cmd,
          key: null,
          value,
          label: null,
          writable: false,
          destructive: isDestructiveCmd(cmd),
          description: null,
        };
      }
      const opts = getModelOptions(model, cmd, cameraTag);
      const label = opts.find((o) => o.index === value)?.value ?? null;
      return {
        cmd,
        key: entry.key,
        value,
        label,
        writable: opts.length > 0 && !isDestructiveCmd(cmd),
        destructive: isDestructiveCmd(cmd),
        description: entry.description ?? null,
      };
    });

    const recording = settings.find((s) => s.cmd === CMD_RECORD_STATE)?.value ?? null;
    return { model, camera_tag: cameraTag, recording, settings };
  }

  async readSettings(address: string, modelOverride?: string) {
    const info = await this.readInfo(address);
    return this.readSettingsWithInfo(address, info, modelOverride);
  }

  async writableCatalogWithInfo(
    address: string,
    info: CameraInfoDto,
    modelOverride?: string,
  ): Promise<CameraCatalogDto> {
    const snap = await this.readSettingsWithInfo(address, info, modelOverride);
    const currentByCmd = new Map(snap.settings.map((s) => [s.cmd, s]));
    const commands = getModelCommands(snap.model);
    const items: CameraCatalogDto['settings'] = [];

    for (const [cmdStr, entry] of Object.entries(commands).sort(([a], [b]) => Number(a) - Number(b))) {
      const cmd = Number(cmdStr);
      if (isDestructiveCmd(cmd) || entry.key === GEOFENCE_KEY) continue;
      const opts = getModelOptions(snap.model, cmd, snap.camera_tag);
      if (opts.length === 0) continue;
      const cur = currentByCmd.get(cmd);
      const support = commandSupportStatus(cmd, snap.camera_tag);
      items.push({
        cmd,
        key: entry.key,
        description: entry.description ?? null,
        options: opts.map((o) => ({ index: o.index, value: o.value })),
        current: cur?.value ?? null,
        current_label: cur?.label ?? null,
        supported: support.supported,
        unsupported_reason: support.reason,
      });
    }

    return {
      model: snap.model,
      camera_tag: snap.camera_tag,
      recording: snap.recording,
      settings: items,
    };
  }

  async writableCatalog(address: string, modelOverride?: string): Promise<CameraCatalogDto> {
    const info = await this.readInfo(address);
    return this.writableCatalogWithInfo(address, info, modelOverride);
  }

  async setSetting(address: string, keyOrCmd: string | number, value: string | number) {
    const numeric = /^\d+$/.test(String(keyOrCmd).trim()) ? Number(String(keyOrCmd).trim()) : null;
    if (numeric !== null && isDestructiveCmd(numeric)) {
      throw new DestructiveCommandError(`cmd ${numeric} is destructive (${DESTRUCTIVE_CMDS[numeric]}); refused`);
    }

    const info = await this.readInfo(address);
    const model = info.model;
    const resolved = resolveModelCommand(model, keyOrCmd);
    if (!resolved) {
      throw new CameraValidationError(`Unknown setting: ${keyOrCmd}`);
    }
    if (isDestructiveCmd(resolved.cmd)) {
      throw new DestructiveCommandError(
        `${resolved.key} (cmd ${resolved.cmd}) is destructive (${DESTRUCTIVE_CMDS[resolved.cmd]}); refused`,
      );
    }
    if (resolved.key === GEOFENCE_KEY) {
      throw new CameraValidationError("Geofence zones aren't a plain setting; use the geofence controls");
    }

    const opts = getModelOptions(model, resolved.cmd, info.camera_tag);
    if (opts.length === 0) {
      throw new CameraValidationError(`${resolved.key} (cmd ${resolved.cmd}) is not an enumerated setting`);
    }
    const want = String(value).trim();
    const match = opts.find((o) => want === String(o.index) || want.toLowerCase() === o.value.toLowerCase());
    if (!match) {
      throw new CameraValidationError(
        `value '${value}' invalid for ${resolved.key}; allowed: ${opts.map((o) => `${o.index}=${o.value}`).join(', ')}`,
      );
    }

    let applyResult = await this.applyAndVerify(address, resolved.cmd, match.index);
    let recordCycled = false;

    if (!applyResult.verified && RECORD_GATED_CMDS.has(resolved.cmd) && resolved.cmd !== CMD_RECORD_STATE) {
      if ((await this.readRecordState(address)) === 1) {
        recordCycled = true;
        try {
          await this.sendTags(address, CMD_RECORD_STATE, { par: 0 });
          await new Promise((r) => setTimeout(r, 1000));
          applyResult = await this.applyAndVerify(address, resolved.cmd, match.index);
        } finally {
          try {
            await this.sendTags(address, CMD_RECORD_STATE, { par: 1 });
          } catch {
            // Best-effort restore
          }
        }
      }
    }

    return {
      ok: applyResult.sentOk,
      cmd: resolved.cmd,
      key: resolved.key,
      requested_index: match.index,
      requested_value: value,
      applied_index: applyResult.applied,
      verified: applyResult.verified,
      raw_status: applyResult.status,
      record_cycled: recordCycled,
    };
  }

  private async applyAndVerify(address: string, cmd: number, index: number) {
    const reply = await this.sendTags(address, cmd, { par: index });
    const status = reply.Status ?? null;
    const sentOk = status !== null && /^-?\d+$/.test(status) && Number(status) === 0;
    let verified: boolean | null = null;
    let applied: number | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      await new Promise((r) => setTimeout(r, 400));
      let pairs: Array<[number, number]>;
      try {
        pairs = await this.readStatusPairs(address);
      } catch {
        break;
      }
      const found = pairs.find(([c]) => c === cmd);
      if (found) {
        applied = found[1];
        verified = found[1] === index;
      }
      if (verified) break;
    }
    return { sentOk, verified, applied, status };
  }

  private parseFiniteNumber(raw: string | undefined): number | null {
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  private parseGpsTimestamp(raw: string | undefined): number | null {
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return n > 0 ? n : null;
  }

  async readGps(address: string, refs: ReadonlyArray<[number, number]> = []): Promise<CameraGpsDto> {
    const raw = await this.sendRaw(address, CMD_GET_GPS_INFO);
    const tags = flatTags(raw);
    if (!('lat' in tags) && !('lng' in tags)) return { supported: false };

    const latRaw = this.parseFiniteNumber(tags.lat);
    const lonRaw = this.parseFiniteNumber(tags.lng);
    const fix = latRaw !== null && lonRaw !== null && (latRaw !== 0 || lonRaw !== 0);
    const [lat, lon] = fix ? signedCoords(latRaw, lonRaw, refs) : [null, null];
    const satellites = [...raw.matchAll(SAT_RE)].map((m) => ({ num: Number(m[1]), snr: Number(m[2]) }));

    return {
      supported: true,
      fix,
      lat,
      lon,
      sign_inferred: Boolean(fix && (lat !== latRaw || lon !== lonRaw)),
      sign_reference: refs.length > 0,
      timestamp: this.parseGpsTimestamp(tags.timestamp),
      altitude_m: fix ? this.parseFiniteNumber(tags.alt) : null,
      speed: fix ? this.parseFiniteNumber(tags.spd) : null,
      satellites,
      tracked: satellites.filter((s) => s.snr > 0).length,
      in_view: satellites.length,
    };
  }

  private geofenceCmdFor(model: string): number | null {
    for (const [cmdStr, entry] of Object.entries(getModelCommands(model))) {
      if (entry.key === GEOFENCE_KEY) return Number(cmdStr);
    }
    return null;
  }

  private parseZones(
    tags: Record<string, string>,
    refs: ReadonlyArray<[number, number]>,
  ): CameraGeofenceZoneDto[] | null {
    if (!('Zone1' in tags)) return null;
    const zones: CameraGeofenceZoneDto[] = [];
    for (let n = 1; n <= GEOFENCE_ZONES; n++) {
      const m = ZONE_GPS_RE.exec(tags[`GPS${n}`] ?? '');
      let lat = m ? Number(m[1]) : 0;
      let lon = m ? Number(m[2]) : 0;
      const radius = m ? Number(m[3]) : 0;
      const configured = radius > 0 && (lat !== 0 || lon !== 0);
      if (configured) [lat, lon] = signedCoords(lat, lon, refs);
      zones.push({
        zone: n,
        enabled: tags[`Zone${n}`] === '1',
        configured,
        lat: configured ? lat : null,
        lon: configured ? lon : null,
        radius_m: configured ? radius : null,
      });
    }
    return zones;
  }

  async readGeofenceWithInfo(
    address: string,
    info: CameraInfoDto,
    refs: ReadonlyArray<[number, number]> = [],
  ): Promise<CameraGeofenceDto> {
    const cmd = this.geofenceCmdFor(info.model);
    if (cmd === null) return { supported: false, zones: [] };
    const zones = this.parseZones(await this.sendTags(address, cmd), refs);
    return zones ? { supported: true, zones } : { supported: false, zones: [] };
  }

  async readGeofence(address: string, refs: ReadonlyArray<[number, number]> = []): Promise<CameraGeofenceDto> {
    const info = await this.readInfo(address);
    return this.readGeofenceWithInfo(address, info, refs);
  }

  async setRecording(address: string, active: boolean) {
    const res = await this.applyAndVerify(address, CMD_RECORD_STATE, active ? 1 : 0);
    return {
      ok: res.sentOk,
      recording: res.applied,
      verified: res.verified,
      raw_status: res.status,
    };
  }

  async syncClock(address: string, now = new Date()): Promise<ClockSyncResultDto> {
    const { yyyyMmDd, yyMmDd, hhMmSs } = formatClockStrings(now);
    let dateTags = await this.sendTags(address, CMD_SET_DATE, { str: yyyyMmDd });
    let usedDate = yyyyMmDd;
    if (!parseStatusOk(dateTags)) {
      dateTags = await this.sendTags(address, CMD_SET_DATE, { str: yyMmDd });
      usedDate = yyMmDd;
    }
    const timeTags = await this.sendTags(address, CMD_SET_TIME, { str: hhMmSs });
    const dateOk = parseStatusOk(dateTags);
    const timeOk = parseStatusOk(timeTags);
    return {
      ok: dateOk && timeOk,
      date: usedDate,
      time: hhMmSs,
      date_status: dateTags.Status ?? null,
      time_status: timeTags.Status ?? null,
    };
  }

  async readHdrScheduleWithInfo(address: string, info: CameraInfoDto): Promise<CameraHdrScheduleDto> {
    if (!modelSupportsCmd(info.model, CMD_GET_HDR_TIME)) {
      return { supported: false, start: null, end: null };
    }
    const tags = await this.trySendTags(address, CMD_GET_HDR_TIME);
    const parsed = tags ? parseHdrSchedule(tags) : null;
    if (!parsed) return { supported: false, start: null, end: null };
    return { supported: true, start: parsed.start, end: parsed.end };
  }

  async setHdrSchedule(address: string, start: string, end: string) {
    const normStart = normalizeHdrTime(start);
    const normEnd = normalizeHdrTime(end);
    if (!normStart || !normEnd) {
      throw new CameraValidationError('HDR schedule times must be HH:MM or HH:MM:SS');
    }
    const info = await this.readInfo(address);
    if (!modelSupportsCmd(info.model, CMD_SET_HDR_TIME)) {
      throw new CameraValidationError(`${info.model} does not support Auto-HDR schedule`);
    }
    const tags = await this.sendTags(address, CMD_SET_HDR_TIME, { str: `${normStart}-${normEnd}` });
    const sentOk = parseStatusOk(tags);
    const readback = await this.readHdrScheduleWithInfo(address, info);
    const verified = readback.supported ? readback.start === normStart && readback.end === normEnd : null;
    return {
      ok: sentOk,
      verified,
      start: readback.start ?? normStart,
      end: readback.end ?? normEnd,
      raw_status: tags.Status ?? null,
    };
  }

  private async readWatermarkTag(address: string, cmd: number): Promise<string | null> {
    const tags = await this.trySendTags(address, cmd);
    if (!tags) return null;
    if (tags.Status !== undefined && !parseStatusOk(tags)) return null;
    return tags.String ?? tags.Value ?? '';
  }

  async readWatermarksWithInfo(address: string, info: CameraInfoDto): Promise<CameraWatermarksDto> {
    const plateSupported = modelSupportsCmd(info.model, CMD_GET_PLATE_NUMBER);
    const customSupported = modelSupportsCmd(info.model, CMD_WATERMARK_CUSTOM_TXT);
    const plate = plateSupported ? await this.readWatermarkTag(address, CMD_GET_PLATE_NUMBER) : null;
    const custom = customSupported ? await this.readWatermarkTag(address, CMD_WATERMARK_CUSTOM_TXT) : null;
    const plateOk = plateSupported && plate !== null;
    const customOk = customSupported && custom !== null;
    return {
      supported: plateOk || customOk,
      plate_supported: plateOk,
      custom_supported: customOk,
      plate: plateOk ? plate : null,
      custom: customOk ? custom : null,
    };
  }

  private async applySingleWatermark(
    address: string,
    model: string,
    cmd: number,
    raw: string,
    maxLen: number,
    label: string,
  ): Promise<boolean> {
    if (!modelSupportsCmd(model, cmd)) {
      throw new CameraValidationError(`${model} does not support ${label} watermark`);
    }
    let clean: string;
    try {
      clean = sanitizeWatermarkText(raw, maxLen);
    } catch (err) {
      throw new CameraValidationError(err instanceof Error ? err.message : String(err));
    }
    return parseStatusOk(await this.sendTags(address, cmd, { str: clean }));
  }

  async setWatermarks(address: string, patch: { plate?: string; custom?: string }) {
    if (patch.plate === undefined && patch.custom === undefined) {
      throw new CameraValidationError('plate or custom text is required');
    }
    const info = await this.readInfo(address);
    let ok = true;
    if (patch.plate !== undefined) {
      ok = (await this.applySingleWatermark(address, info.model, CMD_WATERMARK_PLATE_NUMBER, patch.plate, 16, 'license plate')) && ok;
    }
    if (patch.custom !== undefined) {
      ok = (await this.applySingleWatermark(address, info.model, CMD_WATERMARK_CUSTOM, patch.custom, 20, 'custom')) && ok;
    }
    const watermarks = await this.readWatermarksWithInfo(address, info);
    return { ok, watermarks };
  }

  async readOverview(address: string, refs: ReadonlyArray<[number, number]> = []) {
    const info = await this.readInfo(address);
    const catalog = await this.writableCatalogWithInfo(address, info);
    const gps = await this.readGps(address, refs);
    const geofence = await this.readGeofenceWithInfo(address, info, refs);
    const hdr_schedule = await this.readHdrScheduleWithInfo(address, info);
    const watermarks = await this.readWatermarksWithInfo(address, info);
    return { info, catalog, gps, geofence, hdr_schedule, watermarks };
  }

  private async resolveGeofenceTarget(address: string, zone: number): Promise<number> {
    const info = await this.readInfo(address);
    const cmd = this.geofenceCmdFor(info.model);
    if (cmd === null) throw new CameraValidationError(`${info.model} has no geofence`);
    if (!Number.isInteger(zone) || zone < 1 || zone > GEOFENCE_ZONES) {
      throw new CameraValidationError(`zone must be 1-${GEOFENCE_ZONES}`);
    }
    return cmd;
  }

  private async sendGeofenceMutation(
    address: string,
    cmd: number,
    opts: { str: string; extra: Record<string, string | number> },
    refs: ReadonlyArray<[number, number]>,
  ): Promise<CameraGeofenceDto> {
    const tags = await this.sendTags(address, cmd, opts);
    if ((tags.Error ?? '').includes('GPS Not Available')) {
      throw new GeofenceNoFixError("The camera has no GPS fix, so it can't update the zone yet");
    }
    const zones = this.parseZones(tags, refs);
    if (!zones) {
      throw new Error(`Camera rejected the geofence change: ${tags.Error ?? tags.Status ?? 'no reply'}`);
    }
    return { supported: true, zones };
  }

  async setGeofenceZone(
    address: string,
    zone: number,
    enabled: boolean,
    refs: ReadonlyArray<[number, number]> = [],
  ): Promise<CameraGeofenceDto> {
    const cmd = await this.resolveGeofenceTarget(address, zone);
    return this.sendGeofenceMutation(address, cmd, { str: enabled ? 'on' : 'off', extra: { zone: zone - 1 } }, refs);
  }

  async captureGeofenceZone(
    address: string,
    zone: number,
    radiusM: number,
    refs: ReadonlyArray<[number, number]> = [],
  ): Promise<CameraGeofenceDto> {
    const cmd = await this.resolveGeofenceTarget(address, zone);
    if (!Number.isInteger(radiusM) || radiusM < GEOFENCE_RADIUS_MIN_M || radiusM > GEOFENCE_RADIUS_MAX_M) {
      throw new CameraValidationError(`radius must be ${GEOFENCE_RADIUS_MIN_M}-${GEOFENCE_RADIUS_MAX_M} m`);
    }
    return this.sendGeofenceMutation(
      address,
      cmd,
      { str: 'update', extra: { zone: zone - 1, range: radiusM } },
      refs,
    );
  }

  private parseXmlRecordingItems(raw: string, includeNormal: boolean, includeRo: boolean): RemoteRecording[] {
    return this.extractXmlFiles(raw)
      .map((f) => {
        const attr = Number(f.ATTR ?? 0);
        const isRo = attr === 33;
        return {
          name: String(f.NAME ?? ''),
          filepath: String(f.FPATH ?? ''),
          sizeBytes: Number(f.SIZE ?? 0),
          timecode: Number(f.TIMECODE ?? 0),
          recordedAt: this.parseViofoTime(f.TIME),
          attr,
          isRo,
        };
      })
      .filter((r) => Boolean(r.filepath) && (r.isRo ? includeRo : includeNormal));
  }

  async listRecordingsPaged(
    address: string,
    opts: { includeNormal?: boolean; includeRo?: boolean; pageSize?: number; timeoutMs?: number } = {},
  ): Promise<RemoteRecording[]> {
    const includeNormal = opts.includeNormal ?? true;
    const includeRo = opts.includeRo ?? true;
    const pageSize = Math.max(10, Math.min(200, opts.pageSize ?? 100));
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const countRaw = await this.sendRaw(address, CMD_GET_FILE_LIST_BY_PAGE, { str: 'querry', timeoutMs });
    const total = parsePagedFileCount(flatTags(countRaw));
    if (total === null) {
      throw new PagedListingUnsupportedError('cmd=9328&str=querry did not return a valid file count');
    }
    if (total === 0) return [];

    const byPath = new Map<string, RemoteRecording>();
    let page = 0;
    for (let start = 0; start < total && page < 500; start += pageSize, page += 1) {
      const end = Math.min(total - 1, start + pageSize - 1);
      const pageRaw = await this.sendRaw(address, CMD_GET_FILE_LIST_BY_PAGE, {
        str: 'list',
        extra: { start, end },
        timeoutMs,
      });
      const files = this.extractXmlFiles(pageRaw);
      if (files.length === 0) break;
      for (const item of this.parseXmlRecordingItems(pageRaw, includeNormal, includeRo)) {
        if (!byPath.has(item.filepath)) byPath.set(item.filepath, item);
      }
    }
    return [...byPath.values()];
  }

  private async fetchDirHtml(address: string, url: string, timeoutMs: number): Promise<string | null> {
    return this.coordinator.runHttp(address, async () => {
      const res = await undiciRequest(url, {
        method: 'GET',
        headers: { 'user-agent': UA },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      if (res.statusCode === 404) {
        await res.body.dump();
        return null;
      }
      if (res.statusCode !== 200) {
        await res.body.dump();
        throw new CameraUnreachableError(`HTTP ${res.statusCode} listing ${url}`);
      }
      return res.body.text();
    });
  }

  private parseHtmlRecordings(html: string, dir: string): RemoteRecording[] {
    const out: RemoteRecording[] = [];
    const now = Math.floor(Date.now() / 1000);
    for (const m of html.matchAll(HTML_FILE_RE)) {
      const filepath = m[1];
      const ro = isRoSource(filepath) || isRoSource(dir);
      out.push({
        name: m[2].trim(),
        filepath,
        sizeBytes: Math.round(Number(m[3]) * (SIZE_MULT[m[4].toUpperCase()] ?? 1)),
        timecode: 0,
        recordedAt: now,
        attr: ro ? 33 : 0,
        isRo: ro,
      });
    }
    return out;
  }

  private async listRecordingsHtml(
    address: string,
    includeNormal: boolean,
    includeRo: boolean,
    timeoutMs = 10_000,
  ): Promise<RemoteRecording[]> {
    const base = normalizeBaseUrl(address);
    const dirs = [...(includeNormal ? DCIM_DIRS : []), ...(includeRo ? DCIM_DIRS_RO : [])];
    const results: RemoteRecording[] = [];
    for (const dir of dirs) {
      try {
        const html = await this.fetchDirHtml(address, `${base}${dir}`, timeoutMs);
        if (html) results.push(...this.parseHtmlRecordings(html, dir));
      } catch (err) {
        if (err instanceof CameraUnreachableError) throw err;
        throw new CameraUnreachableError(err instanceof Error ? err.message : String(err));
      }
    }
    return results;
  }

  async listRecordings(
    address: string,
    opts: {
      useHtml: boolean;
      mode?: ListingMode;
      model?: string;
      includeNormal?: boolean;
      includeRo?: boolean;
      timeoutMs?: number;
    },
  ): Promise<RemoteRecording[]> {
    const includeNormal = opts.includeNormal ?? true;
    const includeRo = opts.includeRo ?? true;
    const mode = opts.mode ?? 'auto';
    const wantPaged =
      mode === 'paged' ||
      (mode === 'auto' && !opts.useHtml && Boolean(opts.model && modelSupportsCmd(opts.model, CMD_GET_FILE_LIST_BY_PAGE)));
    if (wantPaged) {
      try {
        return await this.listRecordingsPaged(address, { includeNormal, includeRo, timeoutMs: opts.timeoutMs });
      } catch (err) {
        if (!(err instanceof PagedListingUnsupportedError)) throw err;
        return opts.useHtml
          ? this.listRecordingsHtml(address, includeNormal, includeRo, opts.timeoutMs)
          : this.listRecordingsXml(address, includeNormal, includeRo, opts.timeoutMs);
      }
    }
    if (mode === 'xml' || (mode === 'auto' && !opts.useHtml)) {
      return this.listRecordingsXml(address, includeNormal, includeRo, opts.timeoutMs);
    }
    return this.listRecordingsHtml(address, includeNormal, includeRo, opts.timeoutMs);
  }

  async withStorageSource<T>(
    address: string,
    target: 'sd' | 'ssd',
    fn: () => Promise<T>,
  ): Promise<T> {
    if (target === 'sd') return fn();
    return this.coordinator.withStorageSwitchLock(address, async () => {
      const wasRecording = (await this.readRecordState(address)) === 1;
      await this.sendTags(address, CMD_MODECHANGE, { par: 2 });
      try {
        await this.sendTags(address, CMD_GET_FILE_BY_FOLDER, { par: 1 });
        return await fn();
      } finally {
        try {
          await this.sendTags(address, CMD_GET_FILE_BY_FOLDER, { par: 0 });
        } catch {
          // Best-effort restore
        }
        try {
          await this.sendTags(address, CMD_MODECHANGE, { par: 1 });
        } catch {
          // Best-effort restore
        }
        if (wasRecording) {
          try {
            await this.sendTags(address, CMD_RECORD_STATE, { par: 1 });
          } catch {
            // Best-effort restore
          }
        }
      }
    });
  }

  private async fetchThumbCmd(address: string, cmd: number, winPath: string, timeoutMs: number): Promise<Buffer | null> {
    const qs = new URLSearchParams({ custom: '1', cmd: String(cmd), str: winPath });
    const url = `${normalizeBaseUrl(address)}/?${qs.toString()}`;
    return this.coordinator.runHttp(address, async () => {
      const res = await undiciRequest(url, {
        method: 'GET',
        headers: { 'user-agent': UA },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      if (res.statusCode !== 200) {
        await res.body.dump();
        return null;
      }
      const buf = Buffer.from(await res.body.arrayBuffer());
      return isValidJpegBuffer(buf) ? buf : null;
    });
  }

  private isThumbBlocked(hostKey: string, negKey: string): boolean {
    const now = Date.now();
    const negUntil = this.thumbNegCache.get(negKey);
    if (negUntil && now < negUntil) return true;
    const breaker = this.thumbHostBreaker.get(hostKey);
    return Boolean(breaker && now < breaker.openUntil);
  }

  private recordThumbFailure(hostKey: string, negKey: string): void {
    const now = Date.now();
    this.thumbNegCache.set(negKey, now + THUMB_NEG_CACHE_TTL_MS);
    const prev = this.thumbHostBreaker.get(hostKey);
    const fails = (prev && prev.openUntil > 0 && now >= prev.openUntil ? 0 : (prev?.fails ?? 0)) + 1;
    this.thumbHostBreaker.set(hostKey, {
      fails,
      openUntil: fails >= THUMB_BREAKER_FAIL_LIMIT ? now + THUMB_BREAKER_TTL_MS : 0,
    });
  }

  async fetchRemoteThumbnail(address: string, filepath: string, timeoutMs = 5_000): Promise<Buffer | null> {
    const hostKey = normalizeBaseUrl(address).toLowerCase();
    const winPath = toCameraWindowsPath(filepath);
    const negKey = `${hostKey}|${winPath}`;
    if (this.isThumbBlocked(hostKey, negKey)) return null;

    try {
      const jpg =
        (await this.fetchThumbCmd(address, CMD_THUMB, winPath, timeoutMs)) ??
        (await this.fetchThumbCmd(address, CMD_SCREEN, winPath, timeoutMs));
      if (jpg) {
        this.thumbNegCache.delete(negKey);
        this.thumbHostBreaker.delete(hostKey);
        return jpg;
      }
    } catch {
      // Treat failed HTTP/timeout as unavailable thumbnail without crashing caller
    }
    this.recordThumbFailure(hostKey, negKey);
    return null;
  }

  private extractXmlFiles(raw: string): Array<Record<string, string>> {
    const parsed = xmlParser.parse(raw) as {
      LIST?: { ALLFile?: Array<{ File?: Record<string, string> }> | { File?: Record<string, string> } };
    };
    const allFile = parsed?.LIST?.ALLFile;
    if (!allFile) return [];
    const list = Array.isArray(allFile) ? allFile : [allFile];
    return list.map((item) => item?.File).filter((f): f is Record<string, string> => Boolean(f));
  }

  private parseViofoTime(raw: string | undefined): number {
    const m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw ?? '');
    if (!m) return Math.floor(Date.now() / 1000);
    return Math.floor(
      new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime() / 1000,
    );
  }

  private async listRecordingsXml(
    address: string,
    includeNormal: boolean,
    includeRo: boolean,
    timeoutMs = 15_000,
  ): Promise<RemoteRecording[]> {
    const raw = await this.sendRaw(address, CMD_FILE_LIST, { par: 1, timeoutMs });
    return this.parseXmlRecordingItems(raw, includeNormal, includeRo);
  }

  remoteFileUrl(address: string, filepath: string): string {
    const norm = filepath.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
    const cleanPath = norm.startsWith('/') ? norm : `/${norm}`;
    return `${normalizeBaseUrl(address)}${cleanPath}`;
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('Download aborted');
    }
  }

  private unlinkQuietly(filePath: string): void {
    try {
      fs.unlinkSync(filePath);
    } catch {
      // Ignore
    }
  }

  async headSize(address: string, filepath: string, timeoutMs = 10_000, signal?: AbortSignal): Promise<number | null> {
    this.throwIfAborted(signal);
    const url = this.remoteFileUrl(address, filepath);
    return this.coordinator.runHttp(address, async () => {
      const res = await undiciRequest(url, {
        method: 'HEAD',
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        ...(signal ? { signal } : {}),
      });
      await res.body.dump();
      if (res.statusCode !== 200) return null;
      const len = Number(res.headers['content-length']);
      return Number.isFinite(len) && len > 0 ? len : null;
    });
  }

  createRemoteRangeReader(address: string, filepath: string, timeoutMs = 15_000): ByteRangeReader {
    const url = this.remoteFileUrl(address, filepath);
    let cachedSize: number | null = null;
    const ensureSize = async (): Promise<number> => {
      if (cachedSize !== null) return cachedSize;
      const s = await this.headSize(address, filepath, timeoutMs);
      if (s === null) throw new CameraUnreachableError(`HEAD failed for ${url}`);
      cachedSize = s;
      return s;
    };
    return {
      size: ensureSize,
      read: async (start: number, length: number): Promise<Buffer> => {
        const total = await ensureSize();
        if (length <= 0 || start >= total) return Buffer.alloc(0);
        const end = Math.min(total - 1, start + length - 1);
        return this.coordinator.runHttp(address, async () => {
          const res = await undiciRequest(url, {
            method: 'GET',
            headers: { 'user-agent': UA, range: `bytes=${start}-${end}` },
            headersTimeout: timeoutMs,
            bodyTimeout: timeoutMs,
          });
          if (res.statusCode !== 206 && res.statusCode !== 200) {
            await res.body.dump();
            throw new CameraUnreachableError(`Range GET ${start}-${end} returned HTTP ${res.statusCode}`);
          }
          const ab = await res.body.arrayBuffer();
          return Buffer.from(ab);
        });
      },
    };
  }

  private async streamDownloadToFile(
    url: string,
    partPath: string,
    expected: number,
    opts: { timeoutMs?: number; signal?: AbortSignal; onProgress?: (bytesDone: number, totalBytes: number) => void },
  ): Promise<number> {
    this.throwIfAborted(opts.signal);
    const timeout = opts.timeoutMs ?? 30_000;
    const res = await undiciRequest(url, {
      method: 'GET',
      headers: { 'user-agent': UA },
      headersTimeout: timeout,
      bodyTimeout: timeout,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (res.statusCode !== 200) {
      await res.body.dump();
      throw new Error(`HTTP ${res.statusCode} downloading ${url}`);
    }
    const headerLen = Number(res.headers['content-length'] ?? expected);
    let written = 0;
    const out = fs.createWriteStream(partPath);
    const src = res.body;
    src.on('data', (chunk: Buffer) => {
      written += chunk.length;
      // Active-recording safety guard: abort if stream outgrows expected size
      if (headerLen > 0 && written > headerLen) {
        src.destroy(new DownloadDeferredError(`stream outgrew expected size (${written} > ${headerLen})`));
        return;
      }
      opts.onProgress?.(written, headerLen);
    });
    try {
      await pipeline(src, out, opts.signal ? { signal: opts.signal } : undefined);
    } catch (err) {
      out.destroy();
      this.unlinkQuietly(partPath);
      throw err;
    }
    const isShort = (headerLen > 0 && written !== headerLen) || (expected > 0 && written < expected);
    if (isShort) {
      this.unlinkQuietly(partPath);
      throw new Error(`incomplete download: got ${written} of ${headerLen || expected} bytes`);
    }
    return written;
  }

  async downloadFile(
    address: string,
    filepath: string,
    destPath: string,
    opts: {
      expectedSize?: number | null;
      timeoutMs?: number;
      signal?: AbortSignal;
      onProgress?: (bytesDone: number, totalBytes: number) => void;
    } = {},
  ): Promise<number> {
    this.throwIfAborted(opts.signal);
    const url = this.remoteFileUrl(address, filepath);
    const exactSize = await this.headSize(address, filepath, opts.timeoutMs ?? 15_000, opts.signal);
    const expected = exactSize ?? opts.expectedSize ?? 0;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const partPath = `${destPath}.part`;

    return this.coordinator.runDownload(address, async () => {
      const written = await this.streamDownloadToFile(url, partPath, expected, opts);
      if (opts.signal?.aborted) {
        this.unlinkQuietly(partPath);
        this.throwIfAborted(opts.signal);
      }
      fs.renameSync(partPath, destPath);
      return written;
    });
  }

  private assertCameraDeletePath(filepath: string, expectedFilename?: string): void {
    if (!filepath) {
      throw new CameraValidationError('empty remote filepath');
    }
    const norm = filepath.trim().replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
    if (norm.toLowerCase().startsWith('/import/')) {
      throw new CameraValidationError('Not a camera recording path');
    }
    if (expectedFilename && cameraPathBasename(filepath) !== expectedFilename) {
      throw new CameraValidationError('Not a camera recording path');
    }
  }

  private async sendDeleteOneFile(
    address: string,
    filepath: string,
    expectedFilename?: string,
  ): Promise<boolean> {
    this.assertCameraDeletePath(filepath, expectedFilename);
    // Real Viofo firmware requires A:\DCIM\Movie\... with ':' left unencoded in str=.
    const drivePath = toCameraDrivePath(filepath);
    const encodedPath = encodeURIComponent(drivePath).replace(/%3A/gi, ':');
    const url = `${normalizeBaseUrl(address)}/?custom=1&cmd=${CMD_DELETE_ONE_FILE}&str=${encodedPath}`;
    const raw = await this.coordinator.runControl(address, () => this.httpGet(url));
    return parseStatusOk(flatTags(raw));
  }

  /**
   * Verified 3-guard delete (preferred path invoking cmd=4003):
   * 1. Explicit `roAllowed` guard for RO/ clips.
   * 2. Local file exists and matches exact remote HEAD size.
   * 3. Remote file path is a valid camera path and serialized through controlMutex.
   */
  async deleteRemoteVerified(
    address: string,
    filepath: string,
    localPath: string,
    opts: { roAllowed: boolean; expectedFilename?: string },
  ): Promise<boolean> {
    this.assertCameraDeletePath(filepath, opts.expectedFilename);
    if (isRoSource(filepath) && !opts.roAllowed) {
      throw new DestructiveCommandError('Refusing to delete RO/ clip because DELETE_RO_AFTER_DOWNLOAD is off');
    }
    if (!fs.existsSync(localPath)) {
      throw new CameraValidationError(`Refusing remote delete: local copy missing (${localPath})`);
    }
    const localSize = fs.statSync(localPath).size;
    const remoteSize = await this.headSize(address, filepath);
    if (remoteSize === null || remoteSize <= 0 || localSize !== remoteSize) {
      throw new CameraValidationError(
        `Refusing remote delete: size mismatch (local=${localSize}, remote=${remoteSize})`,
      );
    }
    return this.sendDeleteOneFile(address, filepath, opts.expectedFilename);
  }

  /**
   * Explicit user-confirmed unverified delete (for undownloaded clips).
   * Bypasses local-copy size verification ONLY when `userConfirmed === true`.
   */
  async deleteRemoteUnverified(
    address: string,
    filepath: string,
    opts: { roAllowed: boolean; userConfirmed: boolean; expectedFilename?: string },
  ): Promise<boolean> {
    if (!opts.userConfirmed) {
      throw new DestructiveCommandError('Refusing unverified remote delete without explicit user confirmation');
    }
    this.assertCameraDeletePath(filepath, opts.expectedFilename);
    if (isRoSource(filepath) && !opts.roAllowed) {
      throw new DestructiveCommandError('Refusing to delete RO/ clip without explicit confirmation');
    }
    return this.sendDeleteOneFile(address, filepath, opts.expectedFilename);
  }
}
