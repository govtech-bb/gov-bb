import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { CatchmentRoutingService } from "@/catchment/catchment-routing.service";
import { GeocodeTokenGuard, GeocodeTokenService } from "./geocode-token";
import {
  GeocodeResult,
  GeocodeService,
  ResolvedPlace,
} from "./geocode.service";

// Autocomplete is naturally chattier than a page load — the global short bucket
// (5 req / 10s) trips on a few keystrokes and returns 429. Raise it to a bound
// that fits debounced typing while still capping abuse. (Cached and upstream-
// rate-limited server-side, so this only gates browser → API calls.)
@Throttle({
  short: { limit: 30, ttl: 10_000 },
  medium: { limit: 200, ttl: 60_000 },
})
@Controller("geocode")
export class GeocodeController {
  constructor(
    private readonly geocode: GeocodeService,
    private readonly routing: CatchmentRoutingService,
    private readonly tokens: GeocodeTokenService,
  ) {}

  /**
   * `POST /geocode/token` — a token for the routes that call Google (#3091).
   * `{ token: null }` while GEOCODE_TOKEN_SECRET is unset: those routes then
   * need none. A form needs one token per visit, so this is limited per IP
   * well below the searches, but not so low that many applicants behind one
   * address (carrier or office NAT) can't each get one.
   */
  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    medium: { limit: 30, ttl: 60_000 },
  })
  @Post("token")
  token(): { token: string | null } {
    return { token: this.tokens.issue() };
  }

  /**
   * `GET /geocode/polyclinic?lat=&lon=` — the polyclinic an application at a
   * located address is routed to, so the address field can say so. 404 for a
   * point no polyclinic serves. Needs no token: it reads our own catchment
   * map and calls no paid provider.
   */
  @Get("polyclinic")
  polyclinic(
    @Query("lat") lat?: string,
    @Query("lon") lon?: string,
  ): { polyclinic: string } {
    const polyclinic = this.routing.servingPolyclinicAt(
      Number(lat),
      Number(lon),
    );
    if (!polyclinic)
      throw new NotFoundException("No polyclinic serves that point");
    return { polyclinic };
  }

  /**
   * `GET /geocode?q=&session=` — Barbados-only address suggestions. `session`
   * groups one applicant's keystrokes and their pick into one billed session.
   */
  @Get()
  @UseGuards(GeocodeTokenGuard)
  search(
    @Query("q") q?: string,
    @Query("session") session?: string,
  ): Promise<GeocodeResult[]> {
    return this.geocode.search(q ?? "", session);
  }

  /**
   * `GET /geocode/reverse?lat=&lon=` — the address at a pin on the map. Always
   * carries the parish; the address lines are empty where none was found.
   */
  @Get("reverse")
  @UseGuards(GeocodeTokenGuard)
  reverse(
    @Query("lat") lat?: string,
    @Query("lon") lon?: string,
  ): Promise<GeocodeResult> {
    return this.geocode.reverse(Number(lat), Number(lon));
  }

  /** `GET /geocode/place/:placeId?session=` — the coordinate of a picked place. */
  @Get("place/:placeId")
  @UseGuards(GeocodeTokenGuard)
  resolve(
    @Param("placeId") placeId: string,
    @Query("session") session?: string,
  ): Promise<ResolvedPlace> {
    return this.geocode.resolve(placeId, session);
  }
}
