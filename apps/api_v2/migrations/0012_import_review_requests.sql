-- What a page's revision asks for (#4570): an `edit`, as every one so far is,
-- or a request from `import-pages` to change the page's visibility or remove
-- the page. `markdown_pages` is what the last import wrote, and where.
-- IF NOT EXISTS: a revert never drops them, so a re-land must not fail on them.
CREATE TABLE IF NOT EXISTS "markdown_pages" (
	"url" text PRIMARY KEY NOT NULL,
	"page_id" uuid NOT NULL,
	"visibility" "page_visibility" NOT NULL
);
--> statement-breakpoint
ALTER TABLE "page_revisions" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'edit' NOT NULL;--> statement-breakpoint
ALTER TABLE "page_revisions" DROP CONSTRAINT IF EXISTS "page_revisions_kind_check";--> statement-breakpoint
ALTER TABLE "page_revisions" ADD CONSTRAINT "page_revisions_kind_check" CHECK ("page_revisions"."kind" in ('edit', 'visibility', 'removal'));
