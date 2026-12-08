import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { apiV2Base, landingToken } from '@/lib/api-v2-page'
import { readPublic } from '@/lib/api-v2-reader'
import { DEFAULT_SEVERANCE_RATES } from './compute'
import type { InsurableCeiling, SeveranceRates } from './compute'

/**
 * The calculator's rates, read from api_v2's `severance-rates` collection at
 * request time (#4070, ADR 0140), so a rate changed in editor_v2 is used with
 * no deploy. Each record is one rate: `key`, `label` and a `number` `value`.
 *
 * - api_v2 unset: the in-code rates (`DEFAULT_SEVERANCE_RATES`).
 * - The collection is not there (404, not imported yet): the in-code rates,
 *   and a warning.
 * - A record missing, or not a positive number: the in-code value for that
 *   rate, and a warning naming it. A wrong rate is never used.
 * - Any other failure: an error, so the visitor gets the error page.
 */

export const SEVERANCE_RATES_COLLECTION = 'severance-rates'

/** Only what this reads of `GET /collections/:key/records`; each value is checked below. */
const Records = z.object({
  records: z.array(
    z.object({
      record_key: z.string(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
})

/** The rates as the collection's records hold them: value by record key. */
export function rateRecords(rates: SeveranceRates): Record<string, number> {
  const records: Record<string, number> = {
    'max-years-counted': rates.maxYearsCounted,
    'tier-1-last-year': rates.tierBoundaries.tier1,
    'tier-2-last-year': rates.tierBoundaries.tier2,
    'tier-1-weeks-per-year': rates.weeksPerYear.tier1,
    'tier-2-weeks-per-year': rates.weeksPerYear.tier2,
    'tier-3-weeks-per-year': rates.weeksPerYear.tier3,
  }
  for (const [year, { weekly, monthly }] of Object.entries(
    rates.insurableCeilings,
  )) {
    records[`insurable-ceiling-${year}-weekly`] = weekly
    records[`insurable-ceiling-${year}-monthly`] = monthly
  }
  return records
}

/** `rateRecords` the other way: the years are the in-code ones. */
function fromRateRecords(values: Record<string, number>): SeveranceRates {
  const insurableCeilings: Record<number, InsurableCeiling> = {}
  for (const year of Object.keys(DEFAULT_SEVERANCE_RATES.insurableCeilings))
    insurableCeilings[Number(year)] = {
      weekly: values[`insurable-ceiling-${year}-weekly`],
      monthly: values[`insurable-ceiling-${year}-monthly`],
    }
  return {
    insurableCeilings,
    maxYearsCounted: values['max-years-counted'],
    tierBoundaries: {
      tier1: values['tier-1-last-year'],
      tier2: values['tier-2-last-year'],
    },
    weeksPerYear: {
      tier1: values['tier-1-weeks-per-year'],
      tier2: values['tier-2-weeks-per-year'],
      tier3: values['tier-3-weeks-per-year'],
    },
  }
}

function warn(detail: Record<string, unknown>) {
  console.warn(
    JSON.stringify({
      event: 'api_v2_collection_fallback',
      level: 'warn',
      collection: SEVERANCE_RATES_COLLECTION,
      ...detail,
    }),
  )
}

/** The collection's rates, each one it can't give replaced by its in-code value. */
export async function resolveSeveranceRates(
  base: string | null,
  fetchImpl: typeof fetch = fetch,
  token?: string,
): Promise<SeveranceRates> {
  if (!base) return DEFAULT_SEVERANCE_RATES
  const result = await readPublic(
    base,
    `/collections/${SEVERANCE_RATES_COLLECTION}/records`,
    Records,
    fetchImpl,
    token,
  )
  if (result.kind === 'miss') {
    if (result.reason !== 'not_found')
      throw new Error(
        `api_v2 ${result.reason} for collection ${SEVERANCE_RATES_COLLECTION}`,
      )
    warn({ reason: 'not_found' })
    return DEFAULT_SEVERANCE_RATES
  }

  const stored = new Map(
    result.value.records.map((record) => [
      record.record_key,
      record.data.value,
    ]),
  )
  const values = rateRecords(DEFAULT_SEVERANCE_RATES)
  const fellBack: string[] = []
  for (const key of Object.keys(values)) {
    const value = stored.get(key)
    if (typeof value === 'number' && Number.isFinite(value) && value > 0)
      values[key] = value
    else fellBack.push(key)
  }
  if (fellBack.length) warn({ reason: 'invalid_record', records: fellBack })
  return fromRateRecords(values)
}

/** Server function: `resolveSeveranceRates` against the configured api_v2. */
export const getSeveranceRates = createServerFn().handler(() =>
  resolveSeveranceRates(apiV2Base(), fetch, landingToken()),
)
