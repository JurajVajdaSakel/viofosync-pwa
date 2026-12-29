import commandMapRaw from './data/command_map.json' with { type: 'json' };

export interface CommandOption {
  index: number;
  value: string;
  camera_tag?: string | null;
}

export interface CommandEntry {
  key: string;
  description?: string;
  options: CommandOption[];
}

export interface ModelCommandMap {
  commands: Record<string, CommandEntry>;
}

export interface CommandMapCatalog {
  _provenance?: string;
  models: Record<string, ModelCommandMap>;
}

export const COMMAND_MAP = commandMapRaw as unknown as CommandMapCatalog;

export const DEFAULT_CAMERA_MODEL = 'A329S';

export function getModelCommands(model: string): Record<string, CommandEntry> {
  return COMMAND_MAP.models[model]?.commands ?? COMMAND_MAP.models[DEFAULT_CAMERA_MODEL]?.commands ?? {};
}

export function getModelOptions(
  model: string,
  cmd: number,
  cameraTag?: string | null,
): Array<{ index: number; value: string; camera_tag: string | null }> {
  const entry = getModelCommands(model)[String(cmd)];
  if (!entry?.options?.length) return [];
  const byIndex = new Map<number, { index: number; value: string; camera_tag: string | null }>();
  for (const o of entry.options) {
    const tag = o.camera_tag ?? null;
    if (!byIndex.has(o.index) || (cameraTag && tag === cameraTag)) {
      byIndex.set(o.index, { index: o.index, value: o.value, camera_tag: tag });
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

export function resolveModelCommand(
  model: string,
  keyOrCmd: string | number,
): { cmd: number; key: string } | null {
  const commands = getModelCommands(model);
  const s = String(keyOrCmd).trim();
  if (/^\d+$/.test(s)) {
    const cmd = Number(s);
    const entry = commands[s];
    return { cmd, key: entry?.key ?? `CMD_${cmd}` };
  }
  const upper = s.toUpperCase();
  for (const [cmdStr, entry] of Object.entries(commands)) {
    if (entry.key.toUpperCase() === upper) {
      return { cmd: Number(cmdStr), key: entry.key };
    }
  }
  return null;
}
