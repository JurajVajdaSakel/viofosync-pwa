import type { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { PlaceGlyphKind } from '@viofosync/shared';

interface JourneyLabelFields {
  start_lat: number;
  start_lon: number;
  end_lat: number;
  end_lon: number;
  start_label: string | null;
  end_label: string | null;
  start_place_kind: PlaceGlyphKind;
  end_place_kind: PlaceGlyphKind;
}

async function tryGeocodeEndpoint<T extends JourneyLabelFields>(
  http: HttpClient,
  j: T,
  which: 'start' | 'end',
): Promise<boolean> {
  const labelKey = which === 'start' ? 'start_label' : 'end_label';
  const kindKey = which === 'start' ? 'start_place_kind' : 'end_place_kind';
  if (j[labelKey] || j[kindKey] !== null) return false;
  const lat = which === 'start' ? j.start_lat : j.end_lat;
  const lon = which === 'start' ? j.start_lon : j.end_lon;
  try {
    const res = await firstValueFrom(
      http.get<{ label: string | null; kind: PlaceGlyphKind }>('/api/archive/geocode', {
        params: { lat: String(lat), lon: String(lon) },
      }),
    );
    if (!res.label) return false;
    j[labelKey] = res.label;
    j[kindKey] = res.kind;
    return true;
  } catch {
    return false;
  }
}

export async function resolveMissingJourneyLabels<T extends JourneyLabelFields>(
  http: HttpClient,
  list: readonly T[],
  maxCount = 6,
): Promise<{ changed: boolean; items: T[] }> {
  let changed = false;
  const items = list.map((j) => ({ ...j }));
  for (const j of items.slice(0, maxCount)) {
    const s = await tryGeocodeEndpoint(http, j, 'start');
    const e = await tryGeocodeEndpoint(http, j, 'end');
    changed = changed || s || e;
  }
  return { changed, items };
}
