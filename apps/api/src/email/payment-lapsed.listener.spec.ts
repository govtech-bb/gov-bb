import type { Mocked } from "vitest";
import type { ConfigService } from "@nestjs/config";
import { PaymentLapsedListener } from "./payment-lapsed.listener";
import type { SesMailer } from "./ses-mailer";
import type { EmailTemplateService } from "./email-template.service";
import type { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import type { FormSubmissionRepository } from "../forms/submissions/form-submission.repository";
import type { ServiceContract } from "@govtech-bb/form-types";
import type { PaymentLapsedEvent } from "../forms/submissions/submissions.types";
import type { NotificationLogRepository } from "../forms/submissions/notification-log.repository";

const EVENT: PaymentLapsedEvent = {
  submissionId: "sub-1",
  formId: "birth-certificate",
};

function makeFormDefs(
  title = "Birth Certificate",
  customerEmailPath: string | undefined = "personal.email",
): Mocked<FormDefinitionsService> {
  return {
    // Mirror the real service: `processors` come back only when the caller
    // passes `includeProcessors: true` (otherwise they're stripped). This makes
    // the "sends the email" tests fail if the listener drops that flag — the bug
    // that previously recorded every lapse as no_recipient.
    findByFormId: vi.fn().mockImplementation(({ includeProcessors } = {}) =>
      Promise.resolve({
        title,
        processors:
          includeProcessors && customerEmailPath
            ? [{ type: "payment", config: { customerEmailPath } }]
            : [],
      } as unknown as ServiceContract),
    ),
  } as unknown as Mocked<FormDefinitionsService>;
}

function makeSubmissions(
  submission: unknown = {
    referenceCode: "BC-20260617-000001",
    values: { personal: { email: "citizen@example.com" } },
  },
): Mocked<FormSubmissionRepository> {
  return {
    findOne: vi.fn().mockResolvedValue(submission),
  } as unknown as Mocked<FormSubmissionRepository>;
}

function makeTemplateService(
  html: string | null = "<h1>Not submitted</h1>",
): Mocked<EmailTemplateService> {
  return {
    render: vi.fn().mockReturnValue(html),
  } as unknown as Mocked<EmailTemplateService>;
}

function makeMailer(
  coatOfArmsUrl: string | undefined = undefined,
): Mocked<SesMailer> {
  return {
    coatOfArmsUrl,
    sendSimple: vi.fn().mockResolvedValue("ses-lapse-001"),
  } as unknown as Mocked<SesMailer>;
}

function makeNotificationLog(): Mocked<NotificationLogRepository> {
  return {
    record: vi.fn().mockResolvedValue(undefined),
  } as unknown as Mocked<NotificationLogRepository>;
}

function makeConfig(
  landingUrl: string | undefined = "https://alpha.gov.bb",
): Mocked<ConfigService> {
  return {
    get: vi.fn().mockReturnValue(landingUrl),
  } as unknown as Mocked<ConfigService>;
}

function makeListener(parts: {
  formDefs?: Mocked<FormDefinitionsService>;
  submissions?: Mocked<FormSubmissionRepository>;
  templateSvc?: Mocked<EmailTemplateService>;
  mailer?: Mocked<SesMailer>;
  notificationLog?: Mocked<NotificationLogRepository>;
  config?: Mocked<ConfigService>;
}) {
  return new PaymentLapsedListener(
    parts.formDefs ?? makeFormDefs(),
    parts.submissions ?? makeSubmissions(),
    parts.templateSvc ?? makeTemplateService(),
    parts.mailer ?? makeMailer(),
    parts.notificationLog ?? makeNotificationLog(),
    parts.config ?? makeConfig(),
  );
}

describe("PaymentLapsedListener", () => {
  it("renders payment-lapsed and sends it once to the citizen, using the reference and title", async () => {
    const templateSvc = makeTemplateService();
    const mailer = makeMailer("https://forms.gov.bb/images/coat-of-arms.png");
    const submissions = makeSubmissions();
    const listener = makeListener({ templateSvc, mailer, submissions });

    await listener.handlePaymentLapsed(EVENT);

    expect(submissions.findOne).toHaveBeenCalledWith({
      where: { id: "sub-1" },
    });
    expect(templateSvc.render).toHaveBeenCalledWith(
      "payment-lapsed",
      expect.objectContaining({
        formTitle: "Birth Certificate",
        referenceCode: "BC-20260617-000001",
        landingUrl: "https://alpha.gov.bb",
        coatOfArmsUrl: "https://forms.gov.bb/images/coat-of-arms.png",
      }),
    );
    expect(mailer.sendSimple).toHaveBeenCalledTimes(1);
    expect(mailer.sendSimple).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "citizen@example.com",
        subject: expect.stringContaining("Birth Certificate"),
        html: "<h1>Not submitted</h1>",
        tags: [{ Name: "submissionId", Value: "sub-1" }],
      }),
    );
  });

  it("falls back to the prod landing origin for the start-again link when the landing URL is unset", async () => {
    const templateSvc = makeTemplateService();
    const listener = makeListener({
      templateSvc,
      config: makeConfig(undefined),
    });

    await listener.handlePaymentLapsed(EVENT);

    expect(templateSvc.render).toHaveBeenCalledWith(
      "payment-lapsed",
      expect.objectContaining({ landingUrl: "https://alpha.gov.bb" }),
    );
  });

  it("records a sent row with the SES MessageId so SES events can match it", async () => {
    const notificationLog = makeNotificationLog();
    const listener = makeListener({ notificationLog });

    await listener.handlePaymentLapsed(EVENT);

    expect(notificationLog.record).toHaveBeenCalledTimes(1);
    expect(notificationLog.record).toHaveBeenCalledWith({
      submissionId: "sub-1",
      formId: "birth-certificate",
      referenceCode: "BC-20260617-000001",
      recipientKind: "payment-lapsed",
      recipient: "citizen@example.com",
      outcome: "sent",
      error: null,
      providerMessageId: "ses-lapse-001",
    });
  });

  it("records a failed row and does not throw when the send fails (best-effort)", async () => {
    const mailer = makeMailer();
    mailer.sendSimple.mockRejectedValueOnce(new Error("SES throttled"));
    const notificationLog = makeNotificationLog();
    const listener = makeListener({ mailer, notificationLog });

    await expect(listener.handlePaymentLapsed(EVENT)).resolves.toBeUndefined();
    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientKind: "payment-lapsed",
        outcome: "failed",
        error: "SES throttled",
        providerMessageId: null,
      }),
    );
  });

  it("records no_recipient and does not send when the email cannot be resolved", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    // Submission has no email at the configured path.
    const submissions = makeSubmissions({
      referenceCode: "BC-20260617-000001",
      values: { personal: {} },
    });
    const listener = makeListener({ mailer, notificationLog, submissions });

    await listener.handlePaymentLapsed(EVENT);

    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientKind: "payment-lapsed",
        outcome: "no_recipient",
        recipient: null,
      }),
    );
  });

  it("does not send or throw when the submission is gone", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    const submissions = makeSubmissions(null);
    const listener = makeListener({ mailer, notificationLog, submissions });

    await expect(listener.handlePaymentLapsed(EVENT)).resolves.toBeUndefined();
    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).not.toHaveBeenCalled();
  });

  it("skips the send and does not throw when the template fails to render", async () => {
    const mailer = makeMailer();
    const listener = makeListener({
      mailer,
      templateSvc: makeTemplateService(null),
    });

    await expect(listener.handlePaymentLapsed(EVENT)).resolves.toBeUndefined();
    expect(mailer.sendSimple).not.toHaveBeenCalled();
  });
});
