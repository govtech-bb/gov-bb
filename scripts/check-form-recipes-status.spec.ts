import {
  formRecipesStatusProblems,
  formRecipesStatusSummary,
  needsAnotherRead,
  READ_TAKES_UNDER_MS,
  STALE_READ_AFTER_MS,
} from "./check-form-recipes-status";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const minutesAgo = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const NO_DIFFERENCES = {
  missingFromApiV2: [],
  differing: [],
  extraInApiV2: [],
};

/** api v1's answer from `GET /monitoring/recipes`, in its usual envelope. */
const answer = (data: Record<string, unknown>) => ({
  status: "success",
  message: "Form recipes status retrieved",
  statusCode: 200,
  data: {
    mode: "shadow",
    lastSuccessfulReadAt: minutesAgo(1),
    lastFailure: null,
    installed: null,
    differences: NO_DIFFERENCES,
    ...data,
  },
});

describe("formRecipesStatusProblems", () => {
  it("finds nothing wrong with a recent shadow read that matched the files", () => {
    expect(formRecipesStatusProblems(answer({}), NOW)).toEqual([]);
  });

  it("finds nothing wrong with a recent read in api_v2 mode", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          mode: "api_v2",
          installed: { forms: 95, at: minutesAgo(30) },
          differences: null,
        }),
        NOW,
      ),
    ).toEqual([]);
  });

  it("finds nothing to check in files mode, where api v1 reads nothing", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          mode: "files",
          lastSuccessfulReadAt: null,
          differences: null,
        }),
        NOW,
        { importedAt: new Date(minutesAgo(3)) },
      ),
    ).toEqual([]);
  });

  it("says when api v1 is not in the mode it should be in", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          mode: "files",
          lastSuccessfulReadAt: null,
          differences: null,
        }),
        NOW,
        { expectedMode: "api_v2" },
      ),
    ).toEqual(['api v1 reports RECIPE_SOURCE "files", not "api_v2".']);
    expect(
      formRecipesStatusProblems(answer({}), NOW, { expectedMode: "files" }),
    ).toEqual(['api v1 reports RECIPE_SOURCE "shadow", not "files".']);
    expect(
      formRecipesStatusProblems(answer({}), NOW, { expectedMode: "shadow" }),
    ).toEqual([]);
  });

  describe("after an import", () => {
    const importedAt = new Date(minutesAgo(2));
    const readAt = (msAfterImport: number) =>
      new Date(importedAt.getTime() + msAfterImport).toISOString();

    it("counts only a read that ended long enough after the import to have begun after it", () => {
      const justBefore = answer({
        lastSuccessfulReadAt: readAt(READ_TAKES_UNDER_MS),
      });
      const after = answer({
        lastSuccessfulReadAt: readAt(READ_TAKES_UNDER_MS + 1),
      });

      expect(needsAnotherRead(justBefore, importedAt)).toBe(true);
      expect(needsAnotherRead(after, importedAt)).toBe(false);
      expect(formRecipesStatusProblems(after, NOW, { importedAt })).toEqual([]);
      expect(
        formRecipesStatusProblems(justBefore, NOW, { importedAt }),
      ).toEqual([
        `api v1 has not read form recipes from api_v2 since the import at ${importedAt.toISOString()}. Its last read was at ${readAt(READ_TAKES_UNDER_MS)}.`,
      ]);
    });

    it("does not wait for a read in files mode, or for an answer that is not a status", () => {
      expect(
        needsAnotherRead(
          answer({ mode: "files", lastSuccessfulReadAt: null }),
          importedAt,
        ),
      ).toBe(false);
      expect(needsAnotherRead({ status: "error" }, importedAt)).toBe(false);
    });

    it("reports the differences the read after the import found", () => {
      expect(
        formRecipesStatusProblems(
          answer({
            lastSuccessfulReadAt: readAt(60_000),
            differences: { ...NO_DIFFERENCES, differing: ["get-id-card"] },
          }),
          NOW,
          { importedAt },
        ),
      ).toEqual([
        "1 form has a stored recipe that differs from its file: get-id-card",
      ]);
    });
  });

  it("says when api v1 has not yet read api_v2", () => {
    expect(
      formRecipesStatusProblems(
        answer({ lastSuccessfulReadAt: null, differences: null }),
        NOW,
      ),
    ).toEqual(["api v1 has not read form recipes from api_v2 yet."]);
  });

  it("says when the last read is older than the limit, and not when it is on it", () => {
    const limitMinutes = STALE_READ_AFTER_MS / 60_000;

    expect(
      formRecipesStatusProblems(
        answer({ lastSuccessfulReadAt: minutesAgo(limitMinutes) }),
        NOW,
      ),
    ).toEqual([]);
    expect(
      formRecipesStatusProblems(
        answer({ lastSuccessfulReadAt: minutesAgo(limitMinutes + 1) }),
        NOW,
      ),
    ).toEqual([
      `api v1 last read form recipes from api_v2 ${limitMinutes + 1} minutes ago, at ${minutesAgo(limitMinutes + 1)}. It reads every minute.`,
    ]);
  });

  it("reports a current failure with its message", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          lastFailure: { at: minutesAgo(1), message: "api_v2 answered 401" },
        }),
        NOW,
      ),
    ).toEqual([
      `api v1's last read of api_v2 failed at ${minutesAgo(1)}: api_v2 answered 401`,
    ]);
  });

  it("names each form that differs, is missing or is extra", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          differences: {
            missingFromApiV2: ["a-new-form"],
            differing: ["get-birth-certificate", "get-death-certificate"],
            extraInApiV2: ["a-retired-form"],
          },
        }),
        NOW,
      ),
    ).toEqual([
      "1 form has a recipe file that api_v2 does not have: a-new-form",
      "2 forms have a stored recipe that differs from their file: get-birth-certificate, get-death-certificate",
      "1 form is stored in api_v2 with no recipe file: a-retired-form",
    ]);
  });

  it("says when shadow mode has no comparison to show", () => {
    expect(
      formRecipesStatusProblems(answer({ differences: null }), NOW),
    ).toEqual([
      "api v1 is in shadow mode but has not compared its files with api_v2 yet.",
    ]);
  });

  it("reports every problem at once", () => {
    expect(
      formRecipesStatusProblems(
        answer({
          lastSuccessfulReadAt: minutesAgo(90),
          lastFailure: { at: minutesAgo(1), message: "request timed out" },
          differences: { ...NO_DIFFERENCES, differing: ["get-id-card"] },
        }),
        NOW,
      ),
    ).toHaveLength(3);
  });

  it("refuses an answer that is not the status", () => {
    expect(
      formRecipesStatusProblems({ status: "error", statusCode: 401 }, NOW),
    ).toEqual([
      "api v1's answer is not a form recipes status. Check the URL and the monitoring token.",
    ]);
    expect(formRecipesStatusProblems("OK", NOW)).toHaveLength(1);
    expect(
      formRecipesStatusProblems({ status: "success", data: {} }, NOW),
    ).toEqual([
      "api v1's answer is not a form recipes status. Check the URL and the monitoring token.",
    ]);
    expect(
      formRecipesStatusProblems(
        answer({ differences: { differing: "get-id-card" } }),
        NOW,
      ),
    ).toHaveLength(1);
  });

  it("sums up each mode in one line", () => {
    expect(formRecipesStatusSummary(answer({}))).toBe(
      `api v1 is in shadow mode: its read at ${minutesAgo(1)} found every stored recipe matches its file. It serves its files.`,
    );
    expect(
      formRecipesStatusSummary(
        answer({
          mode: "api_v2",
          installed: { forms: 96, at: minutesAgo(30) },
          differences: null,
        }),
      ),
    ).toBe(
      `api v1 serves 96 form recipes from api_v2, installed at ${minutesAgo(30)}. Its last read was at ${minutesAgo(1)}.`,
    );
    expect(formRecipesStatusSummary(answer({ mode: "files" }))).toBe(
      "api v1 is in files mode: it serves its recipe files and reads nothing from api_v2.",
    );
  });
});
