/**
 * upload-cleanup.integration.spec.ts (#4156)
 *
 * Runs the upload-cleanup reference query against a REAL Postgres. The unit spec
 * (`upload-cleanup.service.spec.ts`) mocks `dataSource.query`, so it can't prove
 * the raw jsonb `?|` lookup actually round-trips through node-pg, nor that the
 * GIN index (#4104) is used. This does both, end to end through the service.
 *
 * DB-gated: it skips unless DB_HOST is set, so the normal `nx affected -t test`
 * run (no DB_HOST) skips it; CI runs it in a dedicated step against the Postgres
 * service (see .github/workflows/ci.yml). Locally:
 *   DB_HOST=localhost DB_PORT=5432 DB_USERNAME=postgres DB_PASSWORD=postgres \
 *   DB_NAME=postgres pnpm --filter @govtech-bb/api exec vitest run \
 *   src/jobs/upload-cleanup.integration.spec.ts --coverage.enabled=false
 *
 * It works in an isolated test database it creates and drops, so a developer's
 * own `form_submissions` / `form_drafts` are never touched.
 */
import { randomUUID } from "node:crypto";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { AddUploadKeyGinIndexes1796486400000 } from "@govtech-bb/database";
import { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import { FormDraftEntity } from "@/database/entities/form-draft.entity";
import { UploadCleanupService } from "./upload-cleanup.service";

const HAS_DB = !!process.env.DB_HOST;
const s3Mock = mockClient(S3Client);

const SERVER = {
  type: "postgres" as const,
  host: process.env.DB_HOST,
  port: parseInt(process.env.DB_PORT ?? "5432", 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
};
// Unique per run: a pid alone can repeat across containers sharing one server,
// and this suite must never drop a database another run created.
const TEST_DB = `upload_cleanup_itest_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

// A well-formed submission upload key (matches SUBMISSION_KEY_PATTERN).
const uploadKey = (name: string) =>
  `uploads/passport-renewal/details/police-cert/2026/01/00000000-0000-4000-8000-000000000000-${name}`;
const fileItem = (key: string) => ({
  key,
  name: "police-cert.pdf",
  size: 1234,
  type: "application/pdf",
});
/** A non-repeatable step referencing `key`. */
const nestedValues = (key: string) => ({
  details: { "police-cert": [fileItem(key)] },
});
/** A repeatable step (values is an array of instances) referencing `key`. */
const repeatableValues = (key: string) => ({
  documents: [{ proof: [fileItem(key)] }, { proof: [] }],
});

// Comfortably past the job's ~8-day cutoff, so every listed object is stale.
const OLD = new Date("2026-01-01T00:00:00.000Z");

(HAS_DB ? describe : describe.skip)(
  "UploadCleanupService (integration, real Postgres #4156)",
  () => {
    let admin: DataSource;
    let db: DataSource;
    // Set only once CREATE DATABASE succeeds, so teardown drops nothing it
    // didn't create.
    let created = false;

    beforeAll(async () => {
      // An isolated database so a developer's real tables are never touched.
      admin = new DataSource({
        ...SERVER,
        database: process.env.DB_NAME ?? "postgres",
        entities: [],
        synchronize: false,
      });
      await admin.initialize();
      await admin.query(`CREATE DATABASE "${TEST_DB}"`);
      created = true;

      db = new DataSource({
        ...SERVER,
        database: TEST_DB,
        // Registered so the service's getRepository(...).metadata.tableName
        // resolves; the rows are written/read with raw SQL, not the repo.
        entities: [FormSubmissionEntity, FormDraftEntity],
        synchronize: false,
      });
      await db.initialize();
      for (const table of ["form_submissions", "form_drafts"]) {
        await db.query(
          `CREATE TABLE "${table}" (
             "id" bigserial PRIMARY KEY,
             "created_at" TIMESTAMP NOT NULL DEFAULT now(),
             "values" jsonb NOT NULL
           )`,
        );
      }
      // Apply the REAL GIN-index migration, so the test exercises the shipped index.
      const qr = db.createQueryRunner();
      try {
        await new AddUploadKeyGinIndexes1796486400000().up(qr);
      } finally {
        await qr.release();
      }
    }, 60_000);

    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      if (admin?.isInitialized) {
        if (created) {
          await admin.query(
            `DROP DATABASE IF EXISTS "${TEST_DB}" WITH (FORCE)`,
          );
        }
        await admin.destroy();
      }
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    beforeEach(async () => {
      // S3 is mocked, so deletes are expected: pin the mode against a
      // developer's UPLOAD_CLEANUP_DRY_RUN (read in the service's constructor).
      vi.stubEnv("UPLOAD_CLEANUP_DRY_RUN", "false");
      s3Mock.reset();
      await db.query(`TRUNCATE "form_submissions", "form_drafts"`);
      // Echo each delete call's objects so `deleted` reflects the real set.
      s3Mock.on(DeleteObjectsCommand).callsFake((input) => ({
        Deleted: (input.Delete?.Objects ?? []).map((o: { Key?: string }) => ({
          Key: o.Key,
        })),
      }));
    });

    function makeService(): UploadCleanupService {
      const cfg: Record<string, unknown> = {
        "upload.bucket": "test-bucket",
        "upload.region": "us-east-1",
        "upload.endpoint": "http://localhost:4566",
        "upload.forcePathStyle": true,
      };
      return new UploadCleanupService(
        { get: (k: string) => cfg[k] } as unknown as ConfigService,
        db,
      );
    }

    const listStale = (keys: string[]) =>
      s3Mock.on(ListObjectsV2Command).resolves({
        Contents: keys.map((Key) => ({ Key, LastModified: OLD })),
        IsTruncated: false,
      });
    const insert = (table: string, values: unknown, createdAt = OLD) =>
      db.query(
        `INSERT INTO "${table}" ("created_at", "values") VALUES ($1, $2)`,
        [createdAt, JSON.stringify(values)],
      );
    const deletedKeys = (): (string | undefined)[] =>
      s3Mock
        .commandCalls(DeleteObjectsCommand)
        .flatMap(
          (c) => c.args[0].input.Delete?.Objects?.map((o) => o.Key) ?? [],
        );

    it("deletes an orphan but keeps keys referenced by a submission (any status) or a draft", async () => {
      const orphan = uploadKey("orphan.pdf");
      const inSubmission = uploadKey("in-submission.pdf");
      const inDraft = uploadKey("in-draft.pdf");
      listStale([orphan, inSubmission, inDraft]);
      await insert("form_submissions", nestedValues(inSubmission)); // nested
      await insert("form_drafts", repeatableValues(inDraft)); // repeatable step

      const counts = await makeService().run();

      expect(counts.kept).toBe(2);
      expect(counts.deleted).toBe(1);
      expect(deletedKeys()).toEqual([orphan]);
    });

    it("keeps a draft's reference even when the draft predates the upload (no created_at bound on drafts)", async () => {
      // A draft can be created BEFORE a file is uploaded into it, so the drafts
      // branch carries no created_at bound. A submissions-style bound here would
      // wrongly delete a live draft's file.
      const key = uploadKey("early-draft.pdf");
      listStale([key]);
      await insert("form_drafts", nestedValues(key), new Date("2025-06-01"));

      const counts = await makeService().run();

      expect(counts.kept).toBe(1);
      expect(deletedKeys()).toEqual([]);
    });

    it("keeps a key referenced by a submission created AFTER the oldest stale upload", async () => {
      // The submissions branch bounds on `created_at >= oldestStale`. Every other
      // row here sits exactly on OLD, so this test is what tells `>=` from `<=`:
      // a submission made after the oldest stale upload must still spare its
      // file. Flipping the bound to `<=` would delete the attachments of every
      // recent citizen submission. The next test covers a missing bound.
      const key = uploadKey("recent-submission.pdf");
      listStale([key]);
      await insert(
        "form_submissions",
        nestedValues(key),
        new Date("2026-01-05T00:00:00.000Z"), // after OLD (2026-01-01)
      );

      const counts = await makeService().run();

      expect(counts.kept).toBe(1);
      expect(deletedKeys()).toEqual([]);
    });

    it("does not count a submission created BEFORE the oldest stale upload (the bound is applied)", async () => {
      // Can't happen for real (a file is uploaded before its submission); this
      // pins that the bound is applied at all. Without it, this row would count
      // as a reference and its key would be kept.
      const key = uploadKey("before-cutoff.pdf");
      listStale([key]);
      await insert(
        "form_submissions",
        nestedValues(key),
        new Date("2025-12-30T00:00:00.000Z"), // before OLD (2026-01-01)
      );

      const counts = await makeService().run();

      expect(counts.kept).toBe(0);
      expect(deletedKeys()).toEqual([key]);
    });

    it("the service's OWN reference query uses both GIN indexes (catches expression drift)", async () => {
      // Capture the SQL + params the service actually sends and EXPLAIN those, so
      // an edit to the expression in referencedKeys (e.g. 'strict' → 'lax') that
      // drops the service off the index fails here — a hand-copied query would not.
      const key = uploadKey("x.pdf");
      listStale([key]);
      await insert("form_submissions", nestedValues(key));
      await insert("form_drafts", nestedValues(key));
      await db.query(`ANALYZE "form_submissions"`);
      await db.query(`ANALYZE "form_drafts"`);

      const spy = vi.spyOn(db, "query");
      await makeService().run();
      const call = spy.mock.calls.find(([q]) => String(q).includes("?|"));
      spy.mockRestore();
      expect(call, "the service issued its ?| reference query").toBeDefined();
      const [sql, params] = call!;

      const qr = db.createQueryRunner();
      let plan: { "QUERY PLAN": string }[];
      try {
        await qr.startTransaction();
        // Force the planner off a seq scan so the EXPLAIN proves the index is
        // usable for the service's exact query shape.
        await qr.query(`SET LOCAL enable_seqscan = off`);
        plan = await qr.query(`EXPLAIN ${sql}`, params);
      } finally {
        if (qr.isTransactionActive) await qr.rollbackTransaction();
        await qr.release();
      }

      const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
      expect(text).toContain(
        "Bitmap Index Scan on ix_form_submissions_upload_keys",
      );
      expect(text).toContain("Bitmap Index Scan on ix_form_drafts_upload_keys");
    });
  },
);
