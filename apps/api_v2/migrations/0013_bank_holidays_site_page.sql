-- The bank holiday calendar is in no category (#4010, Kelly 3 Dec): the
-- homepage features it, and Work and employment no longer lists it. With no
-- category it is a site page, as `/terms-conditions` is, and keeps its
-- address. The editor cannot make that change: a page with a category must
-- keep one, so it cannot become a site page. So this does it.
-- A save sends the page's category, so an open revision would write it back
-- when published: its open and rejected revisions that still say Work and
-- employment change too, as in 0010.
-- Changing the live page moves its `updated_at`, and a revision is the page's
-- current one only while its `live_updated_at` matches. So a revision that
-- was current before this keeps up with the page, and an approver can still
-- reject or publish it, as before the move.
-- A sub-page is always in its parent's category, so the calendar's sub-pages
-- leave it too, and their revisions keep up in the same way. A revision that
-- moves its page out of the calendar keeps the category it says.
-- It changes nothing unless it moves the page, which it does only while the
-- page is still under Work and employment. So it runs again as a no-op,
-- keeps a category an editor has chosen since, live or pending, and leaves a
-- database without the page alone. The page's history records the change as
-- `system`, as for any change.
-- Editors can be writing while this runs. It takes the lock their writes
-- take, in a statement of its own, so the next statement starts after any
-- edit it waited for and sees it.
SELECT pg_advisory_xact_lock(hashtext('content_pages.parent_id'));
--> statement-breakpoint
WITH RECURSIVE "before" AS (
  SELECT "page"."id", "page"."parent_id", "page"."category_id", "page"."updated_at"
  FROM "content_pages" AS "page"
  JOIN "categories" AS "category" ON "category"."id" = "page"."category_id"
  WHERE "page"."url" = '/bank-holiday-calendar'
    AND "category"."slug" = 'work-employment'
  UNION ALL
  SELECT "child"."id", "child"."parent_id", "child"."category_id", "child"."updated_at"
  FROM "content_pages" AS "child"
  JOIN "before" ON "before"."id" = "child"."parent_id"
), "moved" AS (
  UPDATE "content_pages" AS "page"
  SET "category_id" = NULL
  FROM "before"
  WHERE "page"."id" = "before"."id"
  RETURNING "page"."id", "page"."updated_at"
)
UPDATE "page_revisions" AS "revision"
SET "fields" = CASE
      WHEN "revision"."fields" ->> 'category_id' = "before"."category_id"::text
        AND (
          "revision"."fields" ->> 'parent_id' IS NOT DISTINCT FROM "before"."parent_id"::text
          OR "revision"."fields" ->> 'parent_id' IN (SELECT "id"::text FROM "before")
        )
        THEN jsonb_set("revision"."fields", '{category_id}', 'null')
      ELSE "revision"."fields"
    END,
    "live_updated_at" = CASE
      WHEN "revision"."live_updated_at" = "before"."updated_at"
        THEN "moved"."updated_at"
      ELSE "revision"."live_updated_at"
    END
FROM "before"
JOIN "moved" ON "moved"."id" = "before"."id"
WHERE "revision"."page_id" = "before"."id"
  AND "revision"."status" IN ('draft', 'submitted', 'rejected')
  AND (
    "revision"."fields" ->> 'category_id' = "before"."category_id"::text
    OR "revision"."live_updated_at" = "before"."updated_at"
  );
