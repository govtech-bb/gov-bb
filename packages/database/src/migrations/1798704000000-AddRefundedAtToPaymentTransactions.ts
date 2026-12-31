import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Records which charge was refunded (#4413). A refund is entered on the payment,
 * but a payment can have several charges, and one made after a refund still
 * counts. `status` keeps what EzPay last said, which is never a refund. Null =
 * not refunded.
 */
export class AddRefundedAtToPaymentTransactions1798704000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment_transactions" ADD COLUMN IF NOT EXISTS "refunded_at" timestamp`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment_transactions" DROP COLUMN IF EXISTS "refunded_at"`,
    );
  }
}
