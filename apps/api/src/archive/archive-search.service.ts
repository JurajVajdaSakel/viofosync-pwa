import { Inject, Injectable } from '@nestjs/common';
import type {
  ArchiveCaptureGroupDto,
  ArchiveEventKind,
  ArchiveJourneyDto,
  GlobalSearchResultDto,
  SearchCaptureHitDto,
} from '@viofosync/shared';
import { SettingsService } from '../config/settings.service.js';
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
  ) {}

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
    const days = this.archive
      .listAllDayKeys()
      .filter((d) => (!params.from || d >= params.from) && (!params.to || d <= params.to));

    const journeys: ArchiveJourneyDto[] = [];
    const captures: SearchCaptureHitDto[] = [];
    for (const day of days) {
      if (captures.length >= ctx.limit && journeys.length >= ctx.limit) break;
      collectDayMatches(day, this.archive.getDayDetail(day), ctx, journeys, captures);
    }
    return { query, total_captures: captures.length, total_journeys: journeys.length, journeys, captures };
  }
}
