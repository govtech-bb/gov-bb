import type { Mocked } from "vitest";
import type { ConfigService } from "@nestjs/config";
import type { DataSource } from "typeorm";
import { PaymentReminderListener } from "./payment-reminder.listener";
import { PaymentStatus } from "../database/entities/payment.entity";
import type { SesMailer } from "./ses-mailer";
import type { EmailTemplateService } from "./email-template.service";
import type { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import type { FormSubmissionRepository } from "../forms/submissions/form-submission.repository";
import type { ServiceContract } from "@govtech-bb/form-types";
import type { PaymentReminderEvent } from "../forms/submissions/submissions.types";
import type { NotificationLogRepository } from "../forms/submissions/notification-log.repository";

const EVENT: PaymentReminderEvent = {
  submissionId: "sub-1",
  formId: "birth-certificate",
};

function makePayment(overrides: Record<string, unknown> = {}) {
  return {
    submissionId: "sub-1",
    formId: "birth-certificate",
    status: PaymentStatus.INITIATED,
    providerUrl: "https://pay.example.gov.bb/xyz",
    expectedAmount: "50.00",
    description: "Birth certificate fee",
    ...overrides,
  };
}

function makeDataSource(payment: unknown = makePayment()): Mocked<DataSource> {
  const repo = { findOne: vi.fn().mockResolvedValue(payment) };
  return {
    getRepository: vi.fn().mockReturnValue(repo),
  } as unknown as Mocked<DataSource>;
}

function makeFormDefs(
  title = "Birth Certificate",
  customerEmailPath: string | undefined = "personal.email",
): Mocked<FormDefinitionsService> {
  return {
    // Mirror the real service: `processors` come back only when the caller
    // passes `includeProcessors: true` (otherwise they're stripped). This makes
    // the "sends the reminder" tests fail if the listener drops that flag — the
    // bug that would record every reminder as no_recipient.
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
  html: string | null = "<h1>Reminder</h1>",
): Mocked<EmailTemplateService> {
  return {
    render: vi.fn().mockReturnValue(html),
  } as unknown as Mocked<EmailTemplateService>;
}

function makeMailer(): Mocked<SesMailer> {
  return {
    coatOfArmsUrl: undefined,
    sendSimple: vi.fn().mockResolvedValue("ses-reminder-001"),
  } as unknown as Mocked<SesMailer>;
}

function makeNotificationLog(
  alreadySent = false,
): Mocked<NotificationLogRepository> {
  return {
    record: vi.fn().mockResolvedValue(undefined),
    hasSentOfKind: vi.fn().mockResolvedValue(alreadySent),
    reserveSend: vi.fn().mockResolvedValue("row-1"),
    setProviderMessageId: vi.fn().mockResolvedValue(undefined),
    markSendFailed: vi.fn().mockResolvedValue(undefined),
  } as unknown as Mocked<NotificationLogRepository>;
}

function makeConfig(): Mocked<ConfigService> {
  return {
    get: vi.fn().mockReturnValue("https://alpha.gov.bb"),
  } as unknown as Mocked<ConfigService>;
}

function makeListener(parts: {
  dataSource?: Mocked<DataSource>;
  formDefs?: Mocked<FormDefinitionsService>;
  submissions?: Mocked<FormSubmissionRepository>;
  templateSvc?: Mocked<EmailTemplateService>;
  mailer?: Mocked<SesMailer>;
  notificationLog?: Mocked<NotificationLogRepository>;
  config?: Mocked<ConfigService>;
}) {
  return new PaymentReminderListener(
    parts.dataSource ?? makeDataSource(),
    parts.formDefs ?? makeFormDefs(),
    parts.submissions ?? makeSubmissions(),
    parts.templateSvc ?? makeTemplateService(),
    parts.mailer ?? makeMailer(),
    parts.notificationLog ?? makeNotificationLog(),
    parts.config ?? makeConfig(),
  );
}

describe("PaymentReminderListener", () => {
  it("sends the reminder once with the pay link, amount and reference, and records it", async () => {
    const templateSvc = makeTemplateService();
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    const listener = makeListener({ templateSvc, mailer, notificationLog });

    await listener.handlePaymentReminder(EVENT);

    expect(templateSvc.render).toHaveBeenCalledWith(
      "payment-reminder",
      expect.objectContaining({
        formTitle: "Birth Certificate",
        referenceCode: "BC-20260617-000001",
        amountDue: "$50.00",
        paymentUrl: "https://pay.example.gov.bb/xyz",
      }),
    );
    expect(mailer.sendSimple).toHaveBeenCalledTimes(1);
    expect(mailer.sendSimple).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "citizen@example.com",
        subject: expect.stringContaining("Birth Certificate"),
        tags: [{ Name: "submissionId", Value: "sub-1" }],
      }),
    );
    // Reserve-then-send: the row is written BEFORE the send (durable once-only),
    // then the SES message id is attached after it's accepted.
    expect(notificationLog.reserveSend).toHaveBeenCalledWith({
      submissionId: "sub-1",
      formId: "birth-certificate",
      referenceCode: "BC-20260617-000001",
      recipientKind: "payment-reminder",
      recipient: "citizen@example.com",
      outcome: "sent",
    });
    expect(notificationLog.setProviderMessageId).toHaveBeenCalledWith(
      "row-1",
      "ses-reminder-001",
    );
  });

  it("does not send when the payment is no longer pending/initiated (paid or cancelled since the scan)", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    const dataSource = makeDataSource(
      makePayment({ status: PaymentStatus.SUCCESS }),
    );
    const listener = makeListener({ dataSource, mailer, notificationLog });

    await listener.handlePaymentReminder(EVENT);

    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).not.toHaveBeenCalled();
  });

  it("does not send when a reminder was already recorded (sent once)", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog(true);
    const listener = makeListener({ mailer, notificationLog });

    await listener.handlePaymentReminder(EVENT);

    expect(notificationLog.hasSentOfKind).toHaveBeenCalledWith(
      "sub-1",
      "payment-reminder",
    );
    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).not.toHaveBeenCalled();
  });

  it("records no_recipient and does not send when the email cannot be resolved", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    const submissions = makeSubmissions({
      referenceCode: "BC-20260617-000001",
      values: { personal: {} },
    });
    const listener = makeListener({ mailer, notificationLog, submissions });

    await listener.handlePaymentReminder(EVENT);

    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientKind: "payment-reminder",
        outcome: "no_recipient",
        recipient: null,
      }),
    );
  });

  it("records failed and does not throw when the send fails (best-effort)", async () => {
    const mailer = makeMailer();
    mailer.sendSimple.mockRejectedValueOnce(new Error("SES throttled"));
    const notificationLog = makeNotificationLog();
    const listener = makeListener({ mailer, notificationLog });

    await expect(
      listener.handlePaymentReminder(EVENT),
    ).resolves.toBeUndefined();
    // The reserved row is flipped to FAILED so the next scan retries it.
    expect(notificationLog.reserveSend).toHaveBeenCalled();
    expect(notificationLog.markSendFailed).toHaveBeenCalledWith(
      "row-1",
      "SES throttled",
    );
  });

  it("does not send when the reserve insert fails (a lost log row can't cause hourly repeats)", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    notificationLog.reserveSend.mockRejectedValueOnce(
      new Error("insert failed"),
    );
    const listener = makeListener({ mailer, notificationLog });

    await expect(
      listener.handlePaymentReminder(EVENT),
    ).resolves.toBeUndefined();
    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.setProviderMessageId).not.toHaveBeenCalled();
    expect(notificationLog.markSendFailed).not.toHaveBeenCalled();
  });

  it("does not send or throw when there is no payment for the submission", async () => {
    const mailer = makeMailer();
    const notificationLog = makeNotificationLog();
    const dataSource = makeDataSource(null);
    const listener = makeListener({ dataSource, mailer, notificationLog });

    await expect(
      listener.handlePaymentReminder(EVENT),
    ).resolves.toBeUndefined();
    expect(mailer.sendSimple).not.toHaveBeenCalled();
    expect(notificationLog.record).not.toHaveBeenCalled();
  });
});
