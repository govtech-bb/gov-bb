import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { DataSource, In } from "typeorm";
import {
  AbandonedPaymentReminderService,
  REMINDER_LOCK_KEY,
} from "./abandoned-payment-reminder.service";
import { PaymentStatus } from "../database/entities/payment.entity";
import { PaymentReminderListener } from "@/email/payment-reminder.listener";
import { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { FormSubmissionRepository } from "@/forms/submissions/form-submission.repository";
import { EmailTemplateService } from "@/email/email-template.service";
import { SesMailer } from "@/email/ses-mailer";
import { NotificationLogRepository } from "@/forms/submissions/notification-log.repository";

describe("AbandonedPaymentReminderService.runOnce", () => {
  const paymentsRepo = { find: vi.fn() };
  const runner = { connect: vi.fn(), release: vi.fn(), query: vi.fn() };
  const dataSource = {
    createQueryRunner: vi.fn(() => runner),
    getRepository: vi.fn(() => paymentsRepo),
  } as unknown as DataSource;
  const events = {
    emitAsync: vi.fn(async () => []),
  } as unknown as EventEmitter2;
  let service: AbandonedPaymentReminderService;

  /** Lock query returns the given acquired flag; unlock returns []. */
  const withLock = (locked: boolean) =>
    runner.query.mockImplementation(async (sql: string) =>
      sql.includes("pg_try_advisory_lock")
        ? [{ pg_try_advisory_lock: locked }]
        : [],
    );

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AbandonedPaymentReminderService(dataSource, events);
  });

  it("skips without scanning when another instance holds the advisory lock", async () => {
    withLock(false);

    const result = await service.runOnce({});

    expect(result).toEqual({ skipped: true, reminded: 0 });
    expect(paymentsRepo.find).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
    expect(runner.release).toHaveBeenCalled();
  });

  it("emits payment.reminder per due payment, then releases the lock", async () => {
    withLock(true);
    paymentsRepo.find.mockResolvedValue([
      { submissionId: "s-1", formId: "f-1" },
      { submissionId: "s-2", formId: "f-2" },
    ]);

    const result = await service.runOnce({});

    expect(result).toEqual({ skipped: false, reminded: 2 });
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).toHaveBeenCalledWith("payment.reminder", {
      submissionId: "s-1",
      formId: "f-1",
    });
    expect(events.emitAsync).toHaveBeenCalledWith("payment.reminder", {
      submissionId: "s-2",
      formId: "f-2",
    });
    expect(runner.query).toHaveBeenCalledWith(`SELECT pg_advisory_unlock($1)`, [
      REMINDER_LOCK_KEY,
    ]);
    expect(runner.release).toHaveBeenCalled();
  });

  it("scans only still-unpaid payments in the [cancel, reminder] age window", async () => {
    withLock(true);
    paymentsRepo.find.mockResolvedValue([]);

    const before = Date.now();
    await service.runOnce({ reminderAfterHours: 24, cancelAfterHours: 72 });
    const after = Date.now();

    const where = paymentsRepo.find.mock.calls[0][0].where;
    expect(where.status).toEqual(
      In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
    );
    // createdAt BETWEEN (now-72h) and (now-24h).
    expect(where.createdAt.type).toBe("between");
    const [oldest, newest] = where.createdAt.value as [Date, Date];
    expect(newest.getTime()).toBeGreaterThanOrEqual(
      before - 24 * 60 * 60 * 1000,
    );
    expect(newest.getTime()).toBeLessThanOrEqual(after - 24 * 60 * 60 * 1000);
    expect(oldest.getTime()).toBeLessThanOrEqual(after - 72 * 60 * 60 * 1000);
    expect(oldest.getTime()).toBeLessThan(newest.getTime());
  });

  it("emits nothing when no payments are due", async () => {
    withLock(true);
    paymentsRepo.find.mockResolvedValue([]);

    const result = await service.runOnce({});

    expect(result).toEqual({ skipped: false, reminded: 0 });
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("holds the advisory lock until the REAL listener has recorded the send", async () => {
    // Regression for #4539: fire-and-forget `emit` released the lock before the
    // async send ran, letting a second task re-send. The fix is `emitAsync` on
    // the scan paired with `@OnEvent({ promisify: true })` on the listener.
    //
    // This boots the REAL PaymentReminderListener through EventEmitterModule, so
    // it fails if `promisify: true` is removed (a bare `.on` handler would be
    // awaited regardless and hide the regression). The unlock query must run
    // only AFTER the listener's send is recorded.
    const lockRunner = { connect: vi.fn(), release: vi.fn(), query: vi.fn() };
    lockRunner.query.mockImplementation(async (sql: string) =>
      sql.includes("pg_try_advisory_lock")
        ? [{ pg_try_advisory_lock: true }]
        : [],
    );
    const paymentRepo = {
      find: vi.fn().mockResolvedValue([{ submissionId: "s-1", formId: "f-1" }]),
      findOne: vi.fn().mockResolvedValue({
        submissionId: "s-1",
        formId: "f-1",
        status: PaymentStatus.INITIATED,
        providerUrl: "https://pay.example/xyz",
        expectedAmount: "50.00",
        description: "Fee",
      }),
    };
    const ds = {
      createQueryRunner: vi.fn(() => lockRunner),
      getRepository: vi.fn(() => paymentRepo),
    } as unknown as DataSource;

    // Slow mailer: signals when the send is in flight, resolves on a gate.
    let sendStarted!: () => void;
    const started = new Promise<void>((r) => (sendStarted = r));
    let releaseSend!: () => void;
    const gate = new Promise<void>((r) => (releaseSend = r));
    const mailer = {
      coatOfArmsUrl: undefined,
      sendSimple: vi.fn(async () => {
        sendStarted();
        await gate;
        return "ses-1";
      }),
    };

    let recorded = false;
    const notificationLog = {
      hasSentOfKind: vi.fn().mockResolvedValue(false),
      reserveSend: vi.fn().mockResolvedValue("row-1"),
      setProviderMessageId: vi.fn(async () => {
        recorded = true;
      }),
      markSendFailed: vi.fn(),
      record: vi.fn(),
    };
    const formDefs = {
      findByFormId: vi.fn().mockResolvedValue({
        title: "Form",
        processors: [
          { type: "payment", config: { customerEmailPath: "p.email" } },
        ],
      }),
    };
    const submissions = {
      findOne: vi.fn().mockResolvedValue({
        referenceCode: "R-1",
        values: { p: { email: "c@example.com" } },
      }),
    };
    const templateSvc = { render: vi.fn().mockReturnValue("<html></html>") };
    const config = { get: vi.fn().mockReturnValue("https://alpha.gov.bb") };

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        AbandonedPaymentReminderService,
        PaymentReminderListener,
        { provide: DataSource, useValue: ds },
        { provide: FormDefinitionsService, useValue: formDefs },
        { provide: FormSubmissionRepository, useValue: submissions },
        { provide: EmailTemplateService, useValue: templateSvc },
        { provide: SesMailer, useValue: mailer },
        { provide: NotificationLogRepository, useValue: notificationLog },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();
    await moduleRef.init();

    const svc = moduleRef.get(AbandonedPaymentReminderService);
    const run = svc.runOnce({});

    await started; // the send is in flight; the lock must still be held
    const unlockCalled = () =>
      lockRunner.query.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes("pg_advisory_unlock"),
      );
    expect(recorded).toBe(false);
    expect(unlockCalled()).toBe(false);

    releaseSend();
    await run;

    expect(recorded).toBe(true);
    expect(unlockCalled()).toBe(true);
    await moduleRef.close();
  });

  it("scheduled() swallows errors from runOnce and does not rethrow", async () => {
    withLock(true);
    paymentsRepo.find.mockRejectedValue(new Error("DB unavailable"));

    await expect(service.scheduled()).resolves.toBeUndefined();
  });
});
