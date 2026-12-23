import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";

/** How long a token works. The forms app gets a new one when it is refused. */
export const GEOCODE_TOKEN_TTL_MS = 30 * 60_000;

/**
 * Calls one token may make to the routes that call Google, on each API task.
 * Every call counts, even one the API answers from its cache. One address takes up to
 * about 25 searches (one per typing pause past 3 characters, 400 ms debounce)
 * and a place lookup; a pin adds a few reverse lookups. 100 covers three
 * addresses typed slowly, with room to spare, and stays far below the Google
 * daily caps (#3077), which are the hard limit.
 */
export const GEOCODE_TOKEN_BUDGET = 100;

interface TokenPayload {
  id: string;
  exp: number;
}

/**
 * Short-lived signed tokens for the billed geocode routes (#3091). A token is
 * `<payload>.<signature>`: the payload is base64url JSON (a random id and an
 * expiry), the signature is HMAC-SHA256 over it with GEOCODE_TOKEN_SECRET.
 *
 * Off while the secret is unset or blank: no token is issued and every call is
 * let through, as before the token existed. That lets the code ship before the
 * secret is set in each environment (#4485).
 *
 * The call budget is counted in memory, on this API task only.
 */
@Injectable()
export class GeocodeTokenService {
  private readonly secret = (process.env.GEOCODE_TOKEN_SECRET ?? "").trim();
  private readonly calls = new Map<string, TokenPayload & { count: number }>();

  constructor() {
    if (!this.secret)
      new Logger(GeocodeTokenService.name).warn(
        "GEOCODE_TOKEN_SECRET is not set: the geocode routes take calls without a token",
      );
  }

  get enabled(): boolean {
    return this.secret !== "";
  }

  /** A new token, or null while the check is off. */
  issue(): string | null {
    if (!this.enabled) return null;
    const payload: TokenPayload = {
      id: randomBytes(16).toString("base64url"),
      exp: Date.now() + GEOCODE_TOKEN_TTL_MS,
    };
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${body}.${this.sign(body)}`;
  }

  /** The token's payload when it is well formed, signed by us and unexpired. */
  verify(token: unknown): TokenPayload | null {
    if (typeof token !== "string") return null;
    const [body, signature, ...rest] = token.split(".");
    if (!body || !signature || rest.length) return null;

    const expected = Buffer.from(this.sign(body), "base64url");
    const given = Buffer.from(signature, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return null;

    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    const { id, exp } = (payload ?? {}) as Partial<TokenPayload>;
    if (typeof id !== "string" || typeof exp !== "number") return null;
    if (exp <= Date.now()) return null;
    return { id, exp };
  }

  /** Count one call against the token; false once its budget is spent. */
  spend(token: TokenPayload): boolean {
    let entry = this.calls.get(token.id);
    if (!entry) {
      this.forgetExpired();
      entry = { ...token, count: 0 };
      this.calls.set(token.id, entry);
    }
    if (entry.count >= GEOCODE_TOKEN_BUDGET) return false;
    entry.count++;
    return true;
  }

  private sign(body: string): string {
    return createHmac("sha256", this.secret).update(body).digest("base64url");
  }

  private forgetExpired(): void {
    const now = Date.now();
    for (const [id, entry] of this.calls) {
      if (entry.exp <= now) this.calls.delete(id);
    }
  }
}

/**
 * Guards the routes that call Google: 401 without a valid X-Geocode-Token,
 * 429 once the token's budget is spent. Lets everything through while
 * GEOCODE_TOKEN_SECRET is unset.
 */
@Injectable()
export class GeocodeTokenGuard implements CanActivate {
  constructor(private readonly tokens: GeocodeTokenService) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.tokens.enabled) return true;
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, unknown> }>();
    const token = this.tokens.verify(req.headers["x-geocode-token"]);
    if (!token)
      throw new UnauthorizedException("A valid geocode token is required");
    if (!this.tokens.spend(token))
      throw new HttpException(
        "This geocode token has made all the calls it can",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    return true;
  }
}
