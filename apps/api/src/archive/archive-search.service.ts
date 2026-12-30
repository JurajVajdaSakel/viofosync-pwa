import { Inject, Injectable } from '@nestjs/common';
import type {
  ArchiveCaptureGroupDto,
  ArchiveEventKind,
  ArchiveJourneyDto,
  GlobalSearchResultDto,
  SearchCaptureHitDto,
} from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
import { DbService } from '../db/db.service.js';
import { GeocodeService } from '../gps/geocode.service.js';
import { haversineMeters } from '../gps/mp4-gps.js';
import { ArchiveService } from './archive.service.js';

export interface SearchQueryParams {
  q?: string;
  from?: string;
  to?: string;
  kind?: ArchiveEventKind;
  anomaly?: string;
  minSpeedKmh?: number;
  limit?: number;
}

interface SearchContext {
  qLower: string;
  minSpeedMps: number;
  kind?: ArchiveEventKind;
  anomaly?: string;
  limit: number;
  namedMatches: ReadonlyArray<{ lat: number; lon: number; radius_m: number; name: string }>;
  tileMatches: ReadonlyArray<{ latKey: number; lonKey: number; label: string }>;
}

function journeyMatchesText(j: ArchiveJourneyDto, ctx: SearchContext): string | null {
  if (!ctx.qLower) return j.start_label ?? j.end_label;
  if (j.start_label?.toLowerCase().includes(ctx.qLower)) return j.start_label;
  if (j.end_label?.toLowerCase().includes(ctx.qLower)) return j.end_label;
  const named = ctx.namedMatches.find((loc) =>
    j.points.some((p) => haversineMeters(p.lat, p.lon, loc.lat, loc.lon) <= Math.max(loc.radius_m, 120)),
  );
  if (named) return named.name;
  const tile = ctx.tileMatches.find((t) =>
    j.points.some((p) => Math.abs(p.lat - t.latKey) < 0.002 && Math.abs(p.lon - t.lonKey) < 0.002),
  );
  return tile ? tile.label : null;
}

function matchesCaptureFilter(
  cap: ArchiveCaptureGroupDto,
  ctx: SearchContext,
  jHit: { label: string | null; maxSpeed: number } | undefined,
): boolean {
  if (ctx.kind && cap.kind !== ctx.kind) return false;
  if (ctx.anomaly && !cap.anomalies.some((a) => a.kind === ctx.anomaly)) return false;
  if (ctx.minSpeedMps > 0 && !jHit) return false;
  if (!ctx.qLower || jHit) return true;
  return Object.values(cap.slots).some((s) => s?.basename.toLowerCase().includes(ctx.qLower));
}

function matchJourney(
  j: ArchiveJourneyDto,
  ctx: SearchContext,
): { label: string | null; maxSpeed: number } | null {
  if (ctx.minSpeedMps > 0 && j.max_speed_mps < ctx.minSpeedMps) return null;
  if (ctx.anomaly && j.anomaly_count === 0) return null;
  const hitLabel = journeyMatchesText(j, ctx);
  if (ctx.qLower && !hitLabel) return null;
  return { label: hitLabel ?? j.start_label ?? j.end_label, maxSpeed: j.max_speed_mps };
}

function collectDayMatches(
  day: string,
  detail: ReturnType<ArchiveService['getDayDetail']>,
  ctx: SearchContext,
  journeys: ArchiveJourneyDto[],
  captures: SearchCaptureHitDto[],
): void {
  const matchedJourneyKeys = new Map<number, { label: string | null; maxSpeed: number }>();
  for (const j of detail.journeys) {
    const meta = matchJourney(j, ctx);
    if (!meta) continue;
    if (journeys.length < ctx.limit) journeys.push(j);
    for (const ck of j.capture_keys) matchedJourneyKeys.set(ck, meta);
  }
  for (const cap of detail.captures) {
    if (captures.length >= ctx.limit) break;
    const jHit = matchedJourneyKeys.get(cap.key_ts);
    if (!matchesCaptureFilter(cap, ctx, jHit)) continue;
    captures.push({ ...cap, day, place_label: jHit?.label ?? null, max_speed_mps: jHit?.maxSpeed ?? null });
  }
}

@Injectable()
export class ArchiveSearchService {
  constructor(
    @Inject(ArchiveService) private readonly archive: ArchiveService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(GeocodeService) private readonly geocode: GeocodeService,
    @Inject(DbService) private readonly db: DbService,
  ) {}

  private daysMatchingSpeed(minSpeedMps: number): Set<string> {
    const rows = this.db.sqlite
      .prepare('SELECT DISTINCT day_key FROM journey_summaries WHERE max_speed_mps >= ?')
      .all(minSpeedMps) as Array<{ day_key: string }>;
    return new Set(rows.map((r) => r.day_key));
  }

  private daysMatchingAnomaly(anomaly: string): Set<string> {
    const rows = this.db.sqlite
      .prepare(
        `SELECT DISTINCT COALESCE(c.day_key, date(c.timestamp, 'unixepoch', 'localtime')) AS dk
         FROM clip_anomalies a
         JOIN clip_index c ON c.id = a.clip_id
         WHERE a.kind = ?`,
      )
      .all(anomaly) as Array<{ dk: string }>;
    return new Set(rows.map((r) => r.dk));
  }

  private daysMatchingText(query: string): Set<string> {
    const like = `%${query.trim()}%`;
    const hitDays = new Set<string>();
    const jRows = this.db.sqlite
      .prepare(
        `SELECT DISTINCT day_key FROM journey_summaries
         WHERE COALESCE(start_label, '') LIKE ? OR COALESCE(end_label, '') LIKE ?`,
      )
      .all(like, like) as Array<{ day_key: string }>;
    for (const r of jRows) hitDays.add(r.day_key);
    const cRows = this.db.sqlite
      .prepare(
        `SELECT DISTINCT COALESCE(day_key, date(timestamp, 'unixepoch', 'localtime')) AS dk
         FROM clip_index WHERE basename LIKE ?`,
      )
      .all(like) as Array<{ dk: string }>;
    for (const r of cRows) hitDays.add(r.dk);
    return hitDays;
  }

  private narrowCandidateDays(days: string[], params: SearchQueryParams, ctx: SearchContext): string[] {
    if (days.length === 0) return [];
    const hasSummaries = Boolean(this.db.sqlite.prepare('SELECT 1 FROM journey_summaries LIMIT 1').get());
    let allowed = new Set(days);

    if (ctx.minSpeedMps > 0 && hasSummaries) {
      const sSet = this.daysMatchingSpeed(ctx.minSpeedMps);
      allowed = new Set([...allowed].filter((d) => sSet.has(d)));
    }
    if (ctx.anomaly && allowed.size > 0) {
      const aSet = this.daysMatchingAnomaly(ctx.anomaly);
      allowed = new Set([...allowed].filter((d) => aSet.has(d)));
    }
    if (ctx.qLower && !ctx.namedMatches.length && !ctx.tileMatches.length && allowed.size > 0) {
      const hitDays = this.daysMatchingText(params.q ?? '');
      if (hitDays.size > 0 || hasSummaries) {
        allowed = new Set([...allowed].filter((d) => hitDays.has(d)));
      }
    }
    return days.filter((d) => allowed.has(d));
  }

  search(params: SearchQueryParams): GlobalSearchResultDto {
    const query = (params.q ?? '').trim();
    const qLower = query.toLowerCase();
    const ctx: SearchContext = {
      qLower,
      minSpeedMps: params.minSpeedKmh && params.minSpeedKmh > 0 ? params.minSpeedKmh / 3.6 : 0,
      kind: params.kind,
      anomaly: params.anomaly,
      limit: Math.max(1, Math.min(200, params.limit ?? 50)),
      namedMatches: qLower ? this.settings.get().LOCATIONS.filter((l) => l.name.toLowerCase().includes(qLower)) : [],
      tileMatches: qLower ? this.geocode.searchCachedTiles(query) : [],
    };
    const dateFiltered = this.archive
      .listAllDayKeys()
      .filter((d) => (!params.from || d >= params.from) && (!params.to || d <= params.to));
    const days = this.narrowCandidateDays(dateFiltered, params, ctx);

    const journeys: ArchiveJourneyDto[] = [];
    const captures: SearchCaptureHitDto[] = [];
    for (const day of days) {
      if (captures.length >= ctx.limit && journeys.length >= ctx.limit) break;
      collectDayMatches(day, this.archive.getDayDetail(day), ctx, journeys, captures);
    }
    return { query, total_captures: captures.length, total_journeys: journeys.length, journeys, captures };
  }
}
