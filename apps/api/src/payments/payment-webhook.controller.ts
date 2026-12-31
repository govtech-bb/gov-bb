import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  InternalServerErrorException,
  Logger,
  Post,
  RawBodyRequest,
  Req,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { sanitizeForLog } from "@/common/log-sanitize";
import { verifyEzpaySignature } from "../forms/submissions/processors/payment/ezpay/ezpay-signature";
import { EZPAY_ROUTE_THROTTLE } from "./ezpay-throttle";
import {
  PaymentWebhookService,
  EzpayCallbackBody,
} from "./payment-webhook.service";

// Auth for this endpoint is the HMAC signature, not IP-based limiting.
// The limit is well above the global default, so that EzPay's retries aren't
// dropped.
@ApiTags("Payments")
@Controller("payments/ezpay")
@Throttle(EZPAY_ROUTE_THROTTLE)
export class PaymentWebhookController {
  private readonly logger = new Logger(PaymentWebhookController.name);

  constructor(
    private readonly service: PaymentWebhookService,
    private readonly config: ConfigService,
  ) {}

  @Post("webhook")
  @HttpCode(200)
  async ezpayCallback(
    @Body() body: EzpayCallbackBody,
    @Headers("x-ezpay-signature") signature: string | undefined,
    @Req() req: RawBodyRequest<Request>,
  ): Promise<{ acknowledged: boolean }> {
    const verifyEnabled =
      this.config.get<string>("EZPAY_WEBHOOK_VERIFY_SIGNATURE") === "true";

    if (verifyEnabled) {
      if (!req.rawBody) {
        throw new InternalServerErrorException(
          "EzPay webhook signature verification is enabled but rawBody is unavailable",
        );
      }
      const secret = this.config.get<string>("EZPAY_WEBHOOK_SECRET") ?? "";
      const raw = req.rawBody.toString("utf8");
      if (!verifyEzpaySignature(raw, signature ?? "", secret)) {
        throw new ForbiddenException("Invalid EzPay signature");
      }
    } else {
      this.logger.warn(
        `EzPay webhook signature verification is DISABLED (reference=${sanitizeForLog(body._reference ?? "unknown")})`,
      );
    }

    return this.service.handleEzpayCallback(body);
  }
}
