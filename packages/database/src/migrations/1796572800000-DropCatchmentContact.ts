import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Retires `catchment_contact` (#3967). #3966 removed the `catchment.mdaEmail`
 * recipient from every environmental-health recipe, and the seeded shared-inbox
 * addresses were blanked in production, so no code reads this table any more
 * (the `catchment` email recipient kind is gone). The live catchment *routing*
 * is unaffected — it never read this table.
 *
 * `down` restores the schema but deliberately does NOT re-seed: the original
 * seed (the shared test inbox on every serving catchment) was the data behind
 * the #3962 PII leak, so re-creating it on a rollback would reintroduce the risk.
 */
export class DropCatchmentContact1796572800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "catchment_contact"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "catchment_contact" (
        "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT NOW(),
        "catchment_name" varchar(100) NOT NULL,
        "mda_email" varchar(255) NOT NULL
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "ix_catchment_contact_catchment_name"
       ON "catchment_contact" ("catchment_name")`,
    );
  }
}
