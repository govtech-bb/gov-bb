import { Body, Controller, Headers, HttpCode, Post } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { ALL_THROTTLERS } from "@/common/throttlers";
import { JourneyService } from "./journey.service";

// First-party journey analytics for the landing, forms and chat sites, replacing
// Umami: page views, form starts, steps, drop-offs and searches, which only the
// browser sees. Each event becomes one JSON log line (log_type
// "journey_event"); dashboards are built from the logs.
//
// The path is deliberately neutral: ad blockers match words like "analytics",
// "track" and "collect", and every blocked request is a lost count.
@ApiTags("Journey")
@Controller("journey")
export class JourneyController {
  constructor(private readonly journeyService: JourneyService) {}

  @Post()
  @HttpCode(204)
  // No app-level throttle. It was skipped while apps/api did not set Express
  // `trust proxy`, when ThrottlerGuard keyed on the balancer hop and every
  // citizen on a task shared one bucket, so a busy hour would refuse real
  // events and undercount (#3022 review). main.ts now trusts the ALB hop, so a
  // per-citizen limit here is possible; adding one is a separate decision. Abuse is bounded by
  // the 64 KB text / 1 MB JSON body limits (main.ts) and 25 events per request
  // (schema).
  // The per-client-IP limit is a WAF rule (alpha-infra#724 for sandbox,
  // alpha-infra#727 for staging and prod).
  @SkipThrottle(ALL_THROTTLERS)
  @ApiOperation({
    summary:
      "Record first-party journey events (landing, forms and chat sites)",
  })
  record(
    @Body() body: unknown,
    @Headers("user-agent") userAgent?: string,
  ): void {
    this.journeyService.record(body, userAgent);
  }
}
