import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Adds `processor_index` to `notification_log` for per-entry email idempotency
 * (#4433). A multi-email form (applicant confirmation + MDA notification) shares
 * one submission_id across two entries, so deduping a resend needs the entry
 * index: before sending, the email processor skips when the same (submission_id,
 * processor_index) already recorded a successful send. Nullable — rows written
 * before this column have none.
 */
export class AddProcessorIndexToNotificationLog1796659200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_log" ADD COLUMN IF NOT EXISTS "processor_index" integer`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "notification_log" DROP COLUMN IF EXISTS "processor_index"`,
    );
  }
}
