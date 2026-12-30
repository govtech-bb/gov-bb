import { createHash, randomBytes } from "node:crypto";
import { ConflictException, Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { TOOLS } from "@govtech-bb/umami-analytics";
import { z } from "zod";
import { writeBusinessLog } from "@/common/business-log";
import { AppError } from "@/common/errors";
import { isValidSecretToken } from "@/common/secret-token";
import {
  type FormSubmissionEntity,
  FormSubmissionStatus,
} from "@/database/entities/form-submission.entity";
import { SURVEY_FORM_ID } from "@/monitoring/mission6.service";
import { FormDefinitionsService } from "../form-definitions/form-definitions.service";
import { FormSubmissionRepository } from "../submissions/form-submission.repository";
import { smokeAllowedProcessors } from "../submissions/processors/webhook-mapping";
import { generateReferenceCode } from "../submissions/reference-code";
import { SubmissionPipelineService } from "../submissions/submission-pipeline.service";
import {
  SURVEY_KEY_PREFIX,
  type SubmissionCreatedEvent,
  type SubmissionValues,
} from "../submissions/submissions.types";

// Where the survey recipe keeps the first answer and what it is about, which is
// also where the satisfaction counts read them (mission6.service.ts).
const FIRST_STEP = "difficulty-rating";
const SERVICE_FIELD = "referring-service";
const ANSWER_FIELD = "satisfaction-rating";

// A form ID can't contain ":", so a tool can never be mistaken for a form.
const TOOL_PREFIX = "tool:";

const MAX_INSERT_ATTEMPTS = 5;

/** What a started response keeps in `meta`; completing adds the audit trail. */
interface SurveyResponseMeta extends Record<string, unknown> {
  completionTokenHash: string;
  test?: true;
}

@Injectable()
export class SurveyResponsesService {
  constructor(
    private readonly submissions: FormSubmissionRepository,
    private readonly formDefinitions: FormDefinitionsService,
    private readonly pipeline: SubmissionPipelineService,
    private readonly events: EventEmitter2,
  ) {}

  /** Saves the first answer as a `draft` row. Sends nothing. */
  async start(input: {
    idempotencyKey: string | undefined;
    service: string;
    answer: string;
    isTest: boolean;
  }): Promise<{ id: string; completionToken: string; created: boolean }> {
    // A retry is given a working token, so the key has to be unguessable.
    if (!z.uuidv4().safeParse(input.idempotencyKey).success) {
      throw AppError.badRequest(
        "Idempotency-Key header must be a random (v4) UUID",
      );
    }
    await this.checkFirstAnswer(input.service, input.answer);

    // The key is unique across every submission. Prefixed, so /submissions can
    // refuse it and never return a survey row. Hashed like the token, because
    // it can fetch one: nothing in the row is enough to complete it.
    const idempotencyKey = `${SURVEY_KEY_PREFIX}${sha256(input.idempotencyKey!)}`;
    const completionToken = randomBytes(32).toString("base64url");
    const meta: SurveyResponseMeta = {
      completionTokenHash: sha256(completionToken),
      ...(input.isTest && { test: true }),
    };

    for (let attempt = 0; attempt < MAX_INSERT_ATTEMPTS; attempt++) {
      const id = await this.insertIfNew({
        idempotencyKey,
        // Required and unique on every row. Only the team's email shows it.
        referenceCode: generateReferenceCode(SURVEY_FORM_ID),
        formId: SURVEY_FORM_ID,
        status: FormSubmissionStatus.DRAFT,
        values: {
          [FIRST_STEP]: {
            [SERVICE_FIELD]: input.service,
            [ANSWER_FIELD]: input.answer,
          },
        },
        meta,
      });
      if (id) {
        writeBusinessLog("business_event", {
          message: "survey response started",
          event: "survey_response_started",
          form_id: SURVEY_FORM_ID,
          submission_id: id,
          test: input.isTest,
        });
        return { id, completionToken, created: true };
      }

      const existing = await this.submissions.findOneBy({ idempotencyKey });
      if (existing) {
        await this.replaceToken(existing, meta.completionTokenHash);
        return { id: existing.id, completionToken, created: false };
      }
      // The reference was taken, not the key: try another.
    }
    throw new Error(
      `Could not save a survey response after ${MAX_INSERT_ATTEMPTS} attempts`,
    );
  }

  /** Adds the other answers to a started response, once, and emails it. */
  async complete(input: {
    id: string;
    completionToken: string;
    values: SubmissionValues;
    isSmoke: boolean;
  }): Promise<void> {
    const row = z.uuid().safeParse(input.id).success
      ? await this.submissions.findOneBy({
          id: input.id,
          formId: SURVEY_FORM_ID,
        })
      : null;
    const stored = row?.meta as SurveyResponseMeta | null | undefined;
    // One answer for both, so a wrong token doesn't say the ID exists.
    if (
      !row ||
      !isValidSecretToken(
        stored?.completionTokenHash ?? "",
        sha256(input.completionToken),
      )
    ) {
      throw AppError.notFound("Survey response");
    }
    if (row.status !== FormSubmissionStatus.DRAFT) throw alreadyComplete();

    const { contract, auditTrail, normalizedValues } = await this.pipeline.run({
      idempotencyKey: row.idempotencyKey,
      formId: SURVEY_FORM_ID,
      // The first answer is the one already saved, whatever was sent.
      values: {
        ...input.values,
        [FIRST_STEP]: (row.values as SubmissionValues)[FIRST_STEP],
      },
    });

    // The status check is in the update itself: of two requests at once, the
    // second finds no draft left, so only one sends the email.
    const { affected } = await this.submissions.update(
      { id: row.id, status: FormSubmissionStatus.DRAFT },
      {
        status: FormSubmissionStatus.SUBMITTED,
        submittedAt: new Date(),
        values: normalizedValues as object,
        meta: {
          ...auditTrail,
          ...stored,
          ...(input.isSmoke && { test: true }),
        } as object,
      },
    );
    if (affected !== 1) throw alreadyComplete();

    // The line /submissions writes for a whole survey, so its count still
    // covers every completed one.
    writeBusinessLog("business_event", {
      message: `submission accepted for ${SURVEY_FORM_ID}`,
      event: "submission_accepted",
      form_id: SURVEY_FORM_ID,
      form_version: null,
      submission_id: row.id,
      payment_required: false,
      smoke: input.isSmoke,
      test: stored?.test === true || input.isSmoke,
    });

    const processors = contract.processors ?? [];
    const event: SubmissionCreatedEvent = {
      submissionId: row.id,
      referenceCode: row.referenceCode,
      formId: SURVEY_FORM_ID,
      idempotencyKey: row.idempotencyKey,
      processors: input.isSmoke
        ? smokeAllowedProcessors(processors)
        : processors,
      values: normalizedValues,
      meta: auditTrail,
      isSmokeSubmission: input.isSmoke,
    };
    this.events.emit("submission.created", event);
  }

  /** Refuses a service we don't have, or an answer the survey doesn't offer. */
  private async checkFirstAnswer(
    service: string,
    answer: string,
  ): Promise<void> {
    // Also refuses while the survey is switched off, like any form.
    const survey = await this.formDefinitions.findByFormId({
      formId: SURVEY_FORM_ID,
    });
    const question = survey.steps
      .find((step) => step.stepId === FIRST_STEP)
      ?.elements.find((field) => field.fieldId === ANSWER_FIELD);
    if (!question?.options?.some((option) => option.value === answer)) {
      throw AppError.badRequest("answer is not one the survey offers");
    }

    const known = service.startsWith(TOOL_PREFIX)
      ? TOOLS.some((tool) => `${TOOL_PREFIX}${tool.id}` === service)
      : // Every form, not only the public ones: a form on preview, or closed
        // since the page was opened, still links to the survey.
        (await this.formDefinitions.findAll(true)).some(
          (form) => form.formId === service,
        );
    if (!known) throw AppError.badRequest("service is not a form or tool");
  }

  /** The new row's ID, or undefined if its key or its reference is taken. */
  private async insertIfNew(
    row: Pick<
      FormSubmissionEntity,
      | "idempotencyKey"
      | "referenceCode"
      | "formId"
      | "status"
      | "values"
      | "meta"
    >,
  ): Promise<string | undefined> {
    const { raw } = await this.submissions
      .createQueryBuilder()
      .insert()
      .values(row as object)
      .orIgnore()
      .returning("id")
      .execute();
    return (raw as { id: string }[])[0]?.id;
  }

  /**
   * Gives a retried first answer a token that works. Only the hash is stored,
   * so the first token can't be sent again. The stored answer stays.
   */
  private async replaceToken(
    row: FormSubmissionEntity,
    completionTokenHash: string,
  ): Promise<void> {
    const { affected } = await this.submissions.update(
      { id: row.id, status: FormSubmissionStatus.DRAFT },
      { meta: { ...row.meta, completionTokenHash } as object },
    );
    if (affected !== 1) throw alreadyComplete();
  }
}

// A plain hash is enough: the key and the token are random, so there is nothing
// to guess from it.
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function alreadyComplete(): ConflictException {
  return new ConflictException("This survey response is already complete");
}
