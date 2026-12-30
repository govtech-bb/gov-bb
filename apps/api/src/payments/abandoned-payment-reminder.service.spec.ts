import { EventEmitter2 } from "@nestjs/event-emitter";
import { DataSource, In } from "typeorm";
import {
  AbandonedPaymentReminderService,
  REMINDER_LOCK_KEY,
} from "./abandoned-payment-reminder.service";
import { PaymentStatus } from "../database/entities/payment.entity";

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

  it("holds the advisory lock until the reminder send has finished", async () => {
    // Regression for #4539: fire-and-forget `emit` released the lock before the
    // async send ran, letting a second task re-send. With `emitAsync` the unlock
    // query must run only AFTER the (slow) handler completes.
    withLock(true);
    paymentsRepo.find.mockResolvedValue([
      { submissionId: "s-1", formId: "f-1" },
    ]);

    const realEvents = new EventEmitter2();
    let handlerStarted!: () => void;
    const started = new Promise<void>((r) => (handlerStarted = r));
    let releaseHandler!: () => void;
    const gate = new Promise<void>((r) => (releaseHandler = r));
    let handlerFinished = false;
    realEvents.on("payment.reminder", async () => {
      handlerStarted();
      await gate;
      handlerFinished = true;
    });

    const svc = new AbandonedPaymentReminderService(dataSource, realEvents);
    const run = svc.runOnce({});

    await started; // the send is in flight, lock still held
    const unlockCalled = () =>
      runner.query.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes("pg_advisory_unlock"),
      );
    expect(handlerFinished).toBe(false);
    expect(unlockCalled()).toBe(false);

    releaseHandler();
    await run;

    expect(handlerFinished).toBe(true);
    expect(unlockCalled()).toBe(true);
  });

  it("scheduled() swallows errors from runOnce and does not rethrow", async () => {
    withLock(true);
    paymentsRepo.find.mockRejectedValue(new Error("DB unavailable"));

    await expect(service.scheduled()).resolves.toBeUndefined();
  });
});
