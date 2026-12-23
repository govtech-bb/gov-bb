/**
 * The per-IP limit on each public EzPay route (#3024). Every call can reach
 * EzPay, so neither route is unlimited, but the limit sits well above what a
 * payer reloading their receipt or EzPay retrying a callback needs. `short` is a
 * sixth of `medium`, so neither quietly caps the other (#2420).
 */
export const EZPAY_ROUTE_THROTTLE = {
  short: { limit: 20, ttl: 10_000 },
  medium: { limit: 120, ttl: 60_000 },
};
