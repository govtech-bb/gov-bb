-- The bank holiday calendar is in no category (#4010, Kelly 3 Dec): the
-- homepage features it, and Work and employment no longer lists it. With no
-- category it is a site page, as `/terms-conditions` is, and keeps its
-- address. The editor cannot make that change: a page with a category must
-- keep one, so it cannot become a site page. So this does it.
-- A save sends the page's category, so an open revision would write it back
-- when published: open and rejected revisions change too, as in 0010.
-- Only a page still filed under Work and employment changes, so it runs again
-- as a no-op, keeps a category an editor has chosen since, and leaves a
-- database without the page alone. The page's history records the change as
-- `system`, as for any change.
UPDATE "content_pages" AS "page"
SET "category_id" = NULL
FROM "categories" AS "category"
WHERE "page"."url" = '/bank-holiday-calendar'
  AND "page"."category_id" = "category"."id"
  AND "category"."slug" = 'work-employment';
--> statement-breakpoint
UPDATE "page_revisions" AS "revision"
SET "fields" = jsonb_set("revision"."fields", '{category_id}', 'null')
FROM "content_pages" AS "page", "categories" AS "category"
WHERE "revision"."page_id" = "page"."id"
  AND "page"."url" = '/bank-holiday-calendar'
  AND "revision"."status" IN ('draft', 'submitted', 'rejected')
  AND "revision"."fields" ->> 'category_id' = "category"."id"::text
  AND "category"."slug" = 'work-employment';
