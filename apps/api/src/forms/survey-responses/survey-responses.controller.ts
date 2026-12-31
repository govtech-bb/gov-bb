import {
  Body,
  Controller,
  Headers,
  HttpStatus,
  Param,
  Post,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  ApiHeader,
  ApiOperation,
  ApiResponse as ApiResponseDoc,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { ApiResponse } from "@/common/response";
import type { ApiResponseShape } from "@/common/response";
import { isValidSecretToken } from "@/common/secret-token";
import { ApiWrappedResponse } from "@/common/swagger";
import { SubmissionPayloadSizePipe } from "../submissions/submission-payload-size.pipe";
import {
  CompletedSurveyResponseDto,
  CompleteSurveyResponseDto,
  StartedSurveyResponseDto,
  StartSurveyResponseDto,
} from "./survey-responses.dto";
import { SurveyResponsesService } from "./survey-responses.service";

/**
 * The satisfaction survey, answered in two parts (#4022, ADR 0148): the first
 * answer is saved the moment it is given, and the rest completes the same row.
 * Public, like `/submissions`, which still takes the whole survey at once.
 */
@ApiTags("Survey responses")
@Controller("survey-responses")
export class SurveyResponsesController {
  constructor(
    private readonly surveyResponses: SurveyResponsesService,
    private readonly config: ConfigService,
  ) {}

  // Apart from the applications' limit, so survey clicks never use it up. The
  // hourly cap is above theirs because an office can share one address, and
  // below the global one so one address can't flood the satisfaction score.
  @Post()
  @Throttle({
    short: { limit: 5, ttl: 10_000 },
    medium: { limit: 20, ttl: 60_000 },
    long: { limit: 200, ttl: 3_600_000 },
  })
  @ApiOperation({ summary: "Save the survey's first answer" })
  @ApiHeader({
    name: "idempotency-key",
    description:
      "A random (v4) UUID per answer. A retry with the same key keeps the one " +
      "response and returns a new token; the earlier token stops working. If " +
      "`/complete` refuses a token with 404, send the first answer again with the same " +
      "key and use the token that returns.",
    required: true,
  })
  @ApiWrappedResponse({ status: 201, type: StartedSurveyResponseDto })
  @ApiResponseDoc({ status: 200, description: "A retry: already saved" })
  @ApiResponseDoc({ status: 400, description: "Unknown service or answer" })
  @ApiResponseDoc({ status: 404, description: "The survey is switched off" })
  @ApiResponseDoc({ status: 409, description: "A retry: already complete" })
  async start(
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-smoke-submission") smokeToken: string | undefined,
    @Body() body: StartSurveyResponseDto,
  ): Promise<ApiResponseShape<StartedSurveyResponseDto>> {
    const { created, ...data } = await this.surveyResponses.start({
      idempotencyKey,
      service: body.service,
      answer: body.answer,
      isTest: body.test === true || this.isSmoke(smokeToken),
    });
    return ApiResponse.success(data, {
      message: created ? "Survey response saved" : "Already saved",
      statusCode: created ? HttpStatus.CREATED : HttpStatus.OK,
    });
  }

  // Sends an email, so limited like `/submissions` and `/feedback`.
  @Post(":id/complete")
  @Throttle({
    short: { limit: 3, ttl: 10_000 },
    medium: { limit: 10, ttl: 60_000 },
    long: { limit: 50, ttl: 3_600_000 },
  })
  @ApiOperation({ summary: "Send the rest of the survey's answers, once" })
  @ApiWrappedResponse({ status: 200, type: CompletedSurveyResponseDto })
  @ApiResponseDoc({
    status: 400,
    description: "Malformed answers, or the survey is switched off",
  })
  @ApiResponseDoc({ status: 404, description: "Unknown ID or wrong token" })
  @ApiResponseDoc({
    status: 409,
    description: "Already complete, for example when the first reply was lost",
  })
  @ApiResponseDoc({ status: 422, description: "An answer is missing or wrong" })
  async complete(
    @Param("id") id: string,
    @Headers("x-smoke-submission") smokeToken: string | undefined,
    @Body(SubmissionPayloadSizePipe) body: CompleteSurveyResponseDto,
  ): Promise<ApiResponseShape<CompletedSurveyResponseDto>> {
    await this.surveyResponses.complete({
      id,
      completionToken: body.completionToken,
      values: body.values,
      isSmoke: this.isSmoke(smokeToken),
    });
    return ApiResponse.success({ id }, { message: "Survey response complete" });
  }

  private isSmoke(token: string | undefined): boolean {
    return isValidSecretToken(
      this.config.get<string>("SMOKE_SUBMISSION_TOKEN", ""),
      token,
    );
  }
}
