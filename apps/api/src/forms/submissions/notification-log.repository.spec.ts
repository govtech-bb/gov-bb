import type { Mock } from "vitest";
import { DataSource, EntityManager, In } from "typeorm";
import { NotificationLogRepository } from "./notification-log.repository";
import {
  NotificationLogEntity,
  NotificationDeliveryStatus,
  NotificationOutcome,
} from "@/database/entities/notification-log.entity";

function makeRepo(): NotificationLogRepository {
  const fakeManager = { transaction: vi.fn() } as unknown as EntityManager;
  const dataSource = {
    createEntityManager: vi.fn().mockReturnValue(fakeManager),
  } as unknown as DataSource;
  return new NotificationLogRepository(dataSource);
}

/** Chainable query-builder stub whose execute() is observable. */
function makeQb() {
  const execute = vi.fn().mockResolvedValue({ affected: 1 });
  const qb: Record<string, Mock> = {};
  for (const m of ["update", "set", "where", "andWhere"]) {
    qb[m] = vi.fn().mockReturnValue(qb);
  }
  qb.execute = execute;
  return { qb, execute };
}

describe("NotificationLogRepository.reconcileDeliveryStatus", () => {
  it("returns 'unmatched' and does not update when no row has the message id", async () => {
    const repo = makeRepo();
    (repo as any).count = vi.fn().mockResolvedValue(0);
    const qbSpy = vi.fn();
    (repo as any).createQueryBuilder = qbSpy;

    const result = await repo.reconcileDeliveryStatus(
      "missing-id",
      NotificationDeliveryStatus.BOUNCED,
    );

    expect(result).toBe("unmatched");
    expect(qbSpy).not.toHaveBeenCalled();
  });

  it("returns 'matched' and runs a guarded UPDATE when a row exists", async () => {
    const repo = makeRepo();
    (repo as any).count = vi.fn().mockResolvedValue(1);
    const { qb, execute } = makeQb();
    (repo as any).createQueryBuilder = vi.fn().mockReturnValue(qb);

    const result = await repo.reconcileDeliveryStatus(
      "ses-1",
      NotificationDeliveryStatus.DELIVERED,
    );

    expect(result).toBe("matched");
    expect(qb.update).toHaveBeenCalledWith(NotificationLogEntity);
    expect(qb.set).toHaveBeenCalledWith({
      deliveryStatus: NotificationDeliveryStatus.DELIVERED,
    });
    // The guard clause carries the "don't downgrade to delivered" condition.
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining("delivery_status IS NULL"),
      expect.objectContaining({
        status: NotificationDeliveryStatus.DELIVERED,
        delivered: NotificationDeliveryStatus.DELIVERED,
      }),
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("NotificationLogRepository.findRecent", () => {
  function withFind() {
    const repo = makeRepo();
    const find = vi.fn().mockResolvedValue([]);
    (repo as any).find = find;
    return { repo, find };
  }

  it("returns the newest 200 by default, newest first with id breaking ties", async () => {
    const { repo, find } = withFind();
    await repo.findRecent();
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        order: { createdAt: "DESC", id: "DESC" },
        take: 200,
        skip: 0,
      }),
    );
  });

  it("skips the newest rows by offset to page back", async () => {
    const { repo, find } = withFind();
    await repo.findRecent(50, 100);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ take: 50, skip: 100 }),
    );
  });

  it("clamps limit to 1..500 and offset to 0..1,000,000, treating bad values as the defaults", async () => {
    const { repo, find } = withFind();
    await repo.findRecent(9999, -5);
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 500, skip: 0 }),
    );
    await repo.findRecent(Number.NaN, Number.NaN);
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 200, skip: 0 }),
    );
    await repo.findRecent(10, 5_000_000);
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 10, skip: 1_000_000 }),
    );
  });
});

describe("NotificationLogRepository.hasSentOfKind", () => {
  function withCount(n: number) {
    const repo = makeRepo();
    const count = vi.fn().mockResolvedValue(n);
    (repo as any).count = count;
    return { repo, count };
  }

  it("filters on submission, kind, and only the SENT/DEFAULTED outcomes", async () => {
    // If the recipientKind filter were dropped, the first pay-link email (kind
    // `payment`) would count as a reminder; if FAILED counted, a failed send
    // would never retry. Pin the exact where clause.
    const { repo, count } = withCount(0);
    await repo.hasSentOfKind("sub-1", "payment-reminder");
    expect(count).toHaveBeenCalledWith({
      where: {
        submissionId: "sub-1",
        recipientKind: "payment-reminder",
        outcome: In([NotificationOutcome.SENT, NotificationOutcome.DEFAULTED]),
      },
    });
  });

  it("returns true when a matching terminal-success row exists", async () => {
    const { repo } = withCount(1);
    await expect(repo.hasSentOfKind("sub-1", "payment-reminder")).resolves.toBe(
      true,
    );
  });

  it("returns false when none exists", async () => {
    const { repo } = withCount(0);
    await expect(repo.hasSentOfKind("sub-1", "payment-reminder")).resolves.toBe(
      false,
    );
  });
});
