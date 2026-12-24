import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Lets the status lookup find a reference typed with look-alike characters
 * (#3601): O read as 0, I and L read as 1.
 *
 * The indexed expression must match `canonicalReferenceSql` in the api's
 * `reference-code.ts` exactly, or the planner will not use the index.
 *
 * Unique, so two applications can never share a look-alike reference and a
 * lookup can never answer with someone else's. The name keeps "reference_code"
 * in it: that is what makes minting retry on a collision
 * (`SubmissionsService.saveWithUniqueReference`).
 *
 * NOTE: a plain CREATE INDEX briefly locks writes while it builds, as in the
 * repo's other index migrations.
 */
export class AddCanonicalReferenceIndex1798030471000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_form_submissions_reference_code_canonical" ON "form_submissions" (translate("reference_code", 'OIL', '011'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "UQ_form_submissions_reference_code_canonical"`,
    );
  }
}
