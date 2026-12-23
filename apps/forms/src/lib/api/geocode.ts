import { API_URL } from "../../config/api";

/** One Barbados address suggestion from the `/geocode` proxy. */
export interface GeocodeResult {
  /** Full formatted address. */
  label: string;
  /**
   * The coordinate. Absent on a place suggestion (`placeId` set) — look it up
   * with {@link resolvePlace} once the applicant picks it.
   */
  lat?: string;
  lon?: string;
  /** Primary address line (name + street). */
  line1: string;
  /** Locality (town / district). */
  line2: string;
  /** Parish select value (e.g. `st-michael`), or "" when not resolved. */
  parish: string;
  /** Set on a Google place suggestion. */
  placeId?: string;
  /** The place's name, shown bold in the dropdown. */
  mainText?: string;
  /** Where it is, shown after the name. */
  secondaryText?: string;
  /** Spans of `mainText` that match what was typed. */
  matches?: { start: number; end: number }[];
}

/** The coordinate (and parish) of a picked place suggestion. */
export interface ResolvedPlace {
  lat: string;
  lon: string;
  parish: string;
}

/** A routing coordinate as the API accepts it (`isRoutingCoordinate`). */
export const ROUTING_COORDINATE = /^-?\d+\.\d+,-?\d+\.\d+$/;

// Picked places whose coordinate is still being looked up, by address field id,
// so Continue waits for the answer rather than refusing the pick as not located.
const placesBeingLocated = new Map<string, Promise<void>>();

/** Record that `fieldId`'s picked place is being located until `lookup` settles. */
export function locatingPlace(fieldId: string, lookup: Promise<unknown>): void {
  const settled: Promise<void> = lookup
    .then(() => {})
    .catch(() => {})
    .finally(() => {
      if (placesBeingLocated.get(fieldId) === settled) {
        placesBeingLocated.delete(fieldId);
      }
    });
  placesBeingLocated.set(fieldId, settled);
}

/** Settles once `fieldId`'s picked place is located; undefined if none is pending. */
export const placeBeingLocated = (fieldId: string): Promise<void> | undefined =>
  placesBeingLocated.get(fieldId);

// The token the lookups that call Google need (#3091), fetched on the first
// lookup and shared by every address field until the page is left. Memory
// only. Null while the API issues none (its signing secret is unset).
let geocodeToken: Promise<string | null> | undefined;

// After a failed token request, wait this long before asking again, so a
// refused request (429: too many from this address) is not repeated on every
// typing pause. Lookups fail in the meantime, and the field offers the map pin.
const TOKEN_RETRY_MS = 30_000;
let tokenRetryAt = 0;

function currentToken(): Promise<string | null> {
  if (!geocodeToken && Date.now() < tokenRetryAt)
    return Promise.reject(new Error("geocode token request failed recently"));
  geocodeToken ??= fetch(`${API_URL}/geocode/token`, { method: "POST" })
    .then(async (res) => {
      // An API from before the token route needs none. If it starts needing
      // one, the lookup gets a 401 and asks again.
      if (res.status === 404) return null;
      if (!res.ok)
        throw new Error(`geocode token request failed: ${res.status}`);
      return ((await res.json()) as { token: string | null }).token;
    })
    .catch((error: unknown) => {
      geocodeToken = undefined;
      tokenRetryAt = Date.now() + TOKEN_RETRY_MS;
      throw error;
    });
  return geocodeToken;
}

/**
 * GET a lookup that calls Google, with the token. A refused token (401, it
 * expired or the API's secret changed) is swapped for a new one and the
 * request sent once more. A 429 (the token's calls are used up) is returned
 * like any other failure.
 */
async function billedLookup(
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  const send = async (): Promise<[Response, Promise<string | null>]> => {
    const used = currentToken();
    const token = await used;
    const res = await fetch(url, {
      signal,
      headers: token ? { "X-Geocode-Token": token } : undefined,
    });
    return [res, used];
  };
  const [res, used] = await send();
  if (res.status !== 401) return res;
  // Another lookup may have replaced the token already; keep its new one.
  if (geocodeToken === used) geocodeToken = undefined;
  return (await send())[0];
}

/** Minimum characters before we query — avoids noisy one/two-letter lookups. */
export const MIN_QUERY_LENGTH = 3;

/**
 * Fetch Barbados-only address suggestions. Returns `[]` for a query shorter
 * than {@link MIN_QUERY_LENGTH}. Throws on a network/HTTP failure so the field
 * can show a "suggestions unavailable" note; an aborted request rejects with an
 * `AbortError`, which the caller ignores. `session` groups the applicant's
 * keystrokes and their pick into one billed lookup session.
 */
export async function searchAddresses(
  q: string,
  signal?: AbortSignal,
  session?: string,
): Promise<GeocodeResult[]> {
  const query = q.trim();
  if (query.length < MIN_QUERY_LENGTH) return [];

  const params = new URLSearchParams({ q: query });
  if (session) params.set("session", session);
  const res = await billedLookup(`${API_URL}/geocode?${params}`, signal);
  if (!res.ok) throw new Error(`geocode request failed: ${res.status}`);
  return (await res.json()) as GeocodeResult[];
}

/** Look up the coordinate of a picked place suggestion. Throws on failure. */
export async function resolvePlace(
  placeId: string,
  session?: string,
): Promise<ResolvedPlace> {
  const params = session ? `?${new URLSearchParams({ session })}` : "";
  const res = await billedLookup(
    `${API_URL}/geocode/place/${encodeURIComponent(placeId)}${params}`,
  );
  if (!res.ok) throw new Error(`place lookup failed: ${res.status}`);
  return (await res.json()) as ResolvedPlace;
}

/**
 * The address at a point — for a pin the applicant placed on the map. Throws
 * when there is none (404) or the lookup fails.
 */
export async function reverseGeocode(
  lat: number,
  lon: number,
): Promise<GeocodeResult> {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  const res = await billedLookup(`${API_URL}/geocode/reverse?${params}`);
  if (!res.ok) throw new Error(`reverse lookup failed: ${res.status}`);
  return (await res.json()) as GeocodeResult;
}

/**
 * The polyclinic an application at this point is routed to. Throws when none
 * serves it (404) or the lookup fails.
 */
export async function lookupPolyclinic(
  lat: number,
  lon: number,
): Promise<string> {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  const res = await fetch(`${API_URL}/geocode/polyclinic?${params}`);
  if (!res.ok) throw new Error(`polyclinic lookup failed: ${res.status}`);
  return ((await res.json()) as { polyclinic: string }).polyclinic;
}
