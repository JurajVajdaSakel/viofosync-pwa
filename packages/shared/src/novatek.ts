import { COMMAND_MAP, DEFAULT_CAMERA_MODEL } from './command-map.js';

export const DESTRUCTIVE_CMDS: Record<number, string> = {
  3010: 'CMD_FORMAT_SD_CARD — formats the SD card',
  3011: 'CMD_RESET_FACTORY — factory-resets settings',
  3013: 'undocumented; wedges the camera daemon',
  3018: 'CMD_RESTART_WIFI — drops the Wi-Fi connection',
  3023: 'CMD_REMOVE_USER — kicks the connected client',
  4003: 'CMD_DELETE_FILE — deletes a recording',
  8230: 'CMD_REBOOT_DEVICE — reboots the camera',
  9316: 'CMD_DELETE_SSD_FILE — deletes SSD files',
  9317: 'CMD_FORMAT_SSD — formats the external SSD',
};

export const CMD_RECORD_STATE = 2001;
export const CMD_SYSTEM_INFO = 3012;
export const CMD_QUERY_CUR_STATUS = 3014;
export const CMD_FILE_LIST = 3015;
export const CMD_DISK_FREE_SPACE = 3017;
export const CMD_GET_CARD_STATUS = 3024;
export const CMD_DELETE_ONE_FILE = 4003;
export const CMD_GET_GPS_INFO = 8058;
export const CMD_GET_SENSOR_NUMBER = 8260;
export const CMD_PARKING_GEOFENCING = 9350;
export const CMD_PARKING_GEOFENCING_ALT = 9355;

export const GEOFENCE_KEY = 'CMD_PARKING_GEOFENCING';
export const GEOFENCE_ZONES = 3;
export const GEOFENCE_RADIUS_MIN_M = 20;
export const GEOFENCE_RADIUS_MAX_M = 500;

export const RECORD_GATED_CMDS: ReadonlySet<number> = new Set([2003, 8200, 8222]);

export const UNSUPPORTED_CMDS: Readonly<Record<number, string>> = {
  8222: "Resolution can't be changed over Wi-Fi",
  8220: "Exposure isn't adjustable through this interface",
};

export const LENS_DEPENDENT_CMDS: Readonly<Record<number, string>> = {
  9319: 'R',
  9322: 'I',
  9333: 'I',
  9339: 'I',
};

export const MULTI_LENS_CMDS: ReadonlySet<number> = new Set([9342]);

export function isDestructiveCmd(cmd: number): boolean {
  return Object.prototype.hasOwnProperty.call(DESTRUCTIVE_CMDS, cmd);
}

/**
 * Longest model-key match against command_map.json so e.g. A329S beats A329.
 */
export function detectModel(firmwareString: string | null | undefined): string {
  if (!firmwareString) return DEFAULT_CAMERA_MODEL;
  const upper = firmwareString.toUpperCase();
  const keys = Object.keys(COMMAND_MAP.models).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (upper.includes(key.toUpperCase())) return key;
    const compact = key.replace(/\s+/g, '').toUpperCase();
    if (compact.length >= 4 && upper.includes(compact)) return key;
  }
  return DEFAULT_CAMERA_MODEL;
}

export interface SensorCountsInput {
  FrontSensor?: string | number | null;
  RearSensor?: string | number | null;
  InteriorSensor?: string | number | null;
  TelephotoSensor?: string | number | null;
  TeleSensor?: string | number | null;
  Total?: string | number | null;
}

function isSensorPresent(val: string | number | null | undefined): boolean {
  if (val === null || val === undefined) return false;
  const s = String(val).trim();
  return s !== '' && s !== '0';
}

export function resolveSensorTag(sensors: SensorCountsInput): string {
  const parts: string[] = [];
  if (isSensorPresent(sensors.FrontSensor)) parts.push('F');
  if (isSensorPresent(sensors.RearSensor)) parts.push('R');
  if (isSensorPresent(sensors.InteriorSensor)) parts.push('I');
  if (isSensorPresent(sensors.TelephotoSensor) || isSensorPresent(sensors.TeleSensor)) parts.push('T');
  return parts.length > 0 ? parts.join('+') : 'F';
}

export function commandSupportStatus(
  cmd: number,
  cameraTag: string | null | undefined,
): { supported: boolean; reason: string | null } {
  if (UNSUPPORTED_CMDS[cmd]) {
    return { supported: false, reason: UNSUPPORTED_CMDS[cmd] };
  }
  const tag = (cameraTag ?? '').toUpperCase();
  const need = LENS_DEPENDENT_CMDS[cmd];
  if (need && !tag.includes(need)) {
    const lens = need === 'R' ? 'rear' : need === 'I' ? 'interior' : need === 'T' ? 'tele' : need;
    return { supported: false, reason: `Needs the ${lens} camera` };
  }
  if (MULTI_LENS_CMDS.has(cmd)) {
    const letterCount = (tag.match(/[A-Z]/g) ?? []).length;
    if (letterCount < 2) {
      return { supported: false, reason: 'Needs a second camera' };
    }
  }
  return { supported: true, reason: null };
}
