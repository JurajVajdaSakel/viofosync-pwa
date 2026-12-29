import { request as undiciRequest } from 'undici';
import { Inject, Injectable } from '@nestjs/common';
import type { PlaceGlyphKind } from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { LogsService } from '../logs/logs.service.js';
import { haversineMeters } from './mp4-gps.js';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse';
const MIN_INTERVAL_MS = 1050;
const CACHE_PRECISION = 3;

function roundCoord(v: number): number {
  const f = 10 ** CACHE_PRECISION;
  return Math.round(v * f) / f;
}

function formatNominatimLabel(data: Record<string, unknown>): string | null {
  const addr = (data.address as Record<string, string | undefined> | undefined) ?? {};
  const street = addr.road || addr.pedestrian || addr.residential || addr.suburb || addr.neighbourhood || addr.hamlet;
  const town = addr.town || addr.city || addr.village || addr.municipality || addr.county;
  if (street && town && street !== town) return `${street}, ${town}`;
  return street || town || (typeof data.display_name === 'string' ? data.display_name : null);
}

@Injectable()
export class GeocodeService {
  private lastRequestAt = 0;
  private queueChain: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(DbService) private readonly db: DbService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(LogsService) private readonly logs: LogsService,
  ) {}

  resolvePlaceInstant(lat: number, lon: number): { label: string | null; kind: PlaceGlyphKind } {
    const locations = this.settings.get().LOCATIONS;
    for (const loc of locations) {
      if (haversineMeters(lat, lon, loc.lat, loc.lon) <= Math.max(loc.radius_m, 75)) {
        return { label: loc.name, kind: loc.is_home ? 'home' : 'named' };
      }
    }
    const row = this.db.sqlite
      .prepare('SELECT label FROM geocode_cache WHERE lat_key = ? AND lon_key = ?')
      .get(roundCoord(lat), roundCoord(lon)) as { label: string } | undefined;
    if (row?.label) return { label: row.label, kind: 'geocoded' };
    return { label: null, kind: null };
  }

  private async fetchRemoteLabel(lat: number, lon: number): Promise<string | null> {
    const snap = this.settings.get();
    const waitMs = MIN_INTERVAL_MS - (Date.now() - this.lastRequestAt);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    const params = new URLSearchParams({
      format: 'jsonv2',
      lat: lat.toFixed(6),
      lon: lon.toFixed(6),
      zoom: '14',
      addressdetails: '1',
    });
    if (snap.NOMINATIM_EMAIL) params.set('email', snap.NOMINATIM_EMAIL);
    try {
      const res = await undiciRequest(`${NOMINATIM_URL}?${params.toString()}`, {
        method: 'GET',
        headers: { 'user-agent': 'viofosync/3.0 (https://github.com/RobXYZ/viofosync)' },
        headersTimeout: 10_000,
        bodyTimeout: 10_000,
      });
      this.lastRequestAt = Date.now();
      if (res.statusCode !== 200) {
        await res.body.dump();
        return null;
      }
      const data = (await res.body.json()) as Record<string, unknown>;
      return formatNominatimLabel(data);
    } catch (err) {
      this.lastRequestAt = Date.now();
      // Never log coordinates into app_log (public debug bundle privacy guarantee)
      this.logs.warn('geocode', `reverse geocode failed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  reverseGeocode(lat: number, lon: number): Promise<{ label: string | null; kind: PlaceGlyphKind }> {
    const instant = this.resolvePlaceInstant(lat, lon);
    if (instant.label || !this.settings.get().GEOCODE_ENABLED) {
      return Promise.resolve(instant);
    }

    const run = async (): Promise<{ label: string | null; kind: PlaceGlyphKind }> => {
      const cachedAgain = this.resolvePlaceInstant(lat, lon);
      if (cachedAgain.label) return cachedAgain;
      const label = await this.fetchRemoteLabel(lat, lon);
      if (label) {
        this.db.sqlite
          .prepare('INSERT OR REPLACE INTO geocode_cache (lat_key, lon_key, label, fetched_at) VALUES (?, ?, ?, ?)')
          .run(roundCoord(lat), roundCoord(lon), label, Math.floor(Date.now() / 1000));
        return { label, kind: 'geocoded' };
      }
      return { label: null, kind: null };
    };

    const next = this.queueChain.then(run, run);
    this.queueChain = next.catch(() => undefined);
    return next;
  }

  searchCachedTiles(query: string): Array<{ latKey: number; lonKey: number; label: string }> {
    const rows = this.db.sqlite
      .prepare('SELECT lat_key, lon_key, label FROM geocode_cache WHERE label LIKE ?')
      .all(`%${query}%`) as Array<{ lat_key: number; lon_key: number; label: string }>;
    return rows.map((r) => ({ latKey: r.lat_key, lonKey: r.lon_key, label: r.label }));
  }
}
