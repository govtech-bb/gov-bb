import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * GIN indexes on the upload keys inside each `values` jsonb blob, so the
 * upload-cleanup job's reference check (#4104) is a bounded, index-backed `?|`
 * lookup per batch instead of a scan of every row since launch.
 *
 * The indexed expression must match the job's query exactly
 * (`UploadCleanupService.referencedKeys`) or the planner will not use the index.
 *
 * NOTE: a plain CREATE INDEX briefly locks writes while it builds — fine for the
 * drafts table and acceptable here (it matches the repo's existing index-migration
 * convention). If `form_submissions` is large enough that the lock matters, build
 * it out-of-band with CREATE INDEX CONCURRENTLY instead.
 */
export class AddUploadKeyGinIndexes1796486400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "ix_form_submissions_upload_keys" ON "form_submissions" USING gin ((jsonb_path_query_array("values", 'strict $.**.key')))`,
    );
    await queryRunner.query(
      `CREATE INDEX "ix_form_drafts_upload_keys" ON "form_drafts" USING gin ((jsonb_path_query_array("values", 'strict $.**.key')))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_form_drafts_upload_keys"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "ix_form_submissions_upload_keys"`,
    );
  }
}
