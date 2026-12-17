/**
 * Is a position inside a stadium? Worked out on the phone, so a position
 * outside every stadium is never sent anywhere.
 */

import type { StadiumGeofenceRow } from '../schemas/index.js';

type Ring = readonly (readonly number[])[];

/** Even-odd rule. GeoJSON points are `[longitude, latitude]`. */
function inRing(ring: Ring, latitude: number, longitude: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi = 0, yi = 0] = ring[i] ?? [];
    const [xj = 0, yj = 0] = ring[j] ?? [];
    if (yi > latitude !== yj > latitude && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** The first ring is the outline; any others are holes. */
const inPolygon = (rings: readonly Ring[], latitude: number, longitude: number): boolean =>
  rings.length > 0 &&
  inRing(rings[0]!, latitude, longitude) &&
  !rings.slice(1).some((hole) => inRing(hole, latitude, longitude));

/** The active stadium whose boundary contains the position, or `null`. */
export function findStadium(
  stadiums: readonly StadiumGeofenceRow[],
  latitude: number,
  longitude: number,
): string | null {
  for (const stadium of stadiums) {
    const shape = stadium.boundary as { type?: string; coordinates?: unknown } | null;
    if (!stadium.active || !shape || !Array.isArray(shape.coordinates)) continue;
    const polygons =
      shape.type === 'Polygon' ? [shape.coordinates] : shape.type === 'MultiPolygon' ? shape.coordinates : [];
    if (polygons.some((rings) => inPolygon(rings as Ring[], latitude, longitude))) return stadium.id;
  }
  return null;
}
