import {
  auditReport,
  type CheckIo,
  type CheckOptions,
  nextStep,
  notChecked,
  runCheck,
} from "./check-cams-programmes";

const STAGING: CheckOptions = { envLabel: "staging", reportOnly: false };
const PRODUCTION: CheckOptions = { envLabel: "production", reportOnly: true };

const CHECKED_AT = "2026-12-16T12:00:05.300Z";
const TOKEN = "s3cret-monitoring-token";

const PROBLEM = {
  formId: "youth-grant",
  ministryKey: "youth",
  code: "BYAC_NORTH",
  kind: "missing",
};
const UNREACHABLE = {
  ministryKey: "health",
  reason: "GET /api/programmes not deployed",
};

/** `data.programmes` as #3986's api v1 reports it. */
const programmes = (fields: Record<string, unknown> = {}) => ({
  checkedAt: CHECKED_AT,
  failedAt: null,
  ok: true,
  problems: [],
  unreachable: [],
  ...fields,
});

/** api v1's answer from `GET /monitoring/webhook-destinations`. */
const answer = (programmesField?: unknown) => ({
  status: "success",
  statusCode: 200,
  data: {
    parseIssues: [],
    missingMinistries: [],
    ...(programmesField === undefined ? {} : { programmes: programmesField }),
  },
});

describe("nextStep", () => {
  it("is done once api v1 serves an audit", () => {
    const audit = programmes();
    expect(nextStep(200, answer(audit), STAGING)).toEqual({
      kind: "done",
      programmes: audit,
    });
  });

  it("waits for a release that has no programme audit, or has not run it", () => {
    for (const body of [
      answer(),
      answer(programmes({ checkedAt: null })),
      // A release before failedAt: it cannot say whether its result is current.
      answer(programmes({ failedAt: undefined })),
    ])
      expect(nextStep(200, body, STAGING)).toEqual({
        kind: "wait",
        reason:
          "api v1 answered without a programme audit yet (an older release, or the audit has not run)",
      });
    // A 200 whose body is not JSON.
    expect(nextStep(200, undefined, STAGING).kind).toBe("wait");
  });

  it("waits when checkedAt is not a time, with no AUDIT_AFTER", () => {
    for (const checkedAt of ["", "yesterday", 1_765_886_405_000])
      expect(nextStep(200, answer(programmes({ checkedAt })), STAGING)).toEqual(
        {
          kind: "wait",
          reason:
            "api v1 answered without a programme audit yet (an older release, or the audit has not run)",
        },
      );
  });

  it("waits while api v1's latest audit has failed, however recent its result", () => {
    const failed = answer(programmes({ failedAt: "2026-12-16T12:01:00.000Z" }));
    for (const auditAfter of [undefined, new Date("2026-12-16T12:00:00Z")])
      expect(nextStep(200, failed, STAGING, auditAfter)).toEqual({
        kind: "wait",
        reason:
          "api v1's latest programme audit failed, so the result it holds is from an earlier audit",
      });
  });

  it("stops at once when api v1 refuses the token", () => {
    for (const status of [401, 403])
      expect(nextStep(status, undefined, STAGING)).toEqual({
        kind: "stop",
        reason: `api v1 refused the monitoring token (HTTP ${status}). Check that the secret equals staging api v1's MONITORING_API_TOKEN.`,
      });
  });

  it("waits through an error or no answer while tasks change", () => {
    expect(nextStep(502, undefined, STAGING)).toEqual({
      kind: "wait",
      reason: "GET /monitoring/webhook-destinations returned HTTP 502",
    });
    expect(nextStep(null, undefined, STAGING)).toEqual({
      kind: "wait",
      reason: "GET /monitoring/webhook-destinations got no answer",
    });
  });

  describe("with AUDIT_AFTER", () => {
    const auditAfter = new Date("2026-12-16T12:00:05Z");
    const at = (checkedAt: string) =>
      nextStep(200, answer(programmes({ checkedAt })), STAGING, auditAfter)
        .kind;

    it("waits for an audit that ran before it", () => {
      expect(at("2026-12-16T12:00:04.999Z")).toBe("wait");
      expect(at("2026-12-16T11:59:00Z")).toBe("wait");
      expect(
        nextStep(
          200,
          answer(programmes({ checkedAt: "2026-12-16T11:59:00Z" })),
          STAGING,
          auditAfter,
        ),
      ).toMatchObject({
        reason: expect.stringContaining(
          "without a programme audit run after 2026-12-16T12:00:05.000Z yet",
        ),
      });
    });

    it("takes an audit at it or after it, with or without milliseconds", () => {
      expect(at("2026-12-16T12:00:05Z")).toBe("done");
      expect(at("2026-12-16T12:00:05.300Z")).toBe("done");
      expect(at("2026-12-16T12:01:00Z")).toBe("done");
    });

    it("waits when checkedAt is not a time", () => {
      expect(at("yesterday")).toBe("wait");
    });
  });
});

describe("auditReport", () => {
  it("passes a clean audit", () => {
    expect(auditReport(programmes(), STAGING)).toEqual({
      summary: `## CaMS programme codes (staging)\n\nAudit run at ${CHECKED_AT}.\n\n✅ Every recipe's programme code is in its CaMS.\n`,
      log: [
        "CaMS programme check for staging: 0 problem(s), 0 CaMS not reached.",
      ],
      fail: false,
    });
  });

  it("fails on a problem and names the form and the code", () => {
    const outcome = auditReport(
      programmes({
        ok: false,
        problems: [
          PROBLEM,
          { ...PROBLEM, code: "E2E_X", kind: "test_mismatch" },
          { ...PROBLEM, code: "OLD", kind: "team_archived" },
        ],
      }),
      STAGING,
    );
    expect(outcome.fail).toBe(true);
    expect(outcome.summary).toContain("❌ 3 programme code problem(s):");
    expect(outcome.summary).toContain(
      "| Form | Ministry | Code | Problem |\n|------|----------|------|---------|\n| youth-grant | youth | BYAC_NORTH | missing |\n| youth-grant | youth | E2E_X | test_mismatch |\n| youth-grant | youth | OLD | team_archived |\n",
    );
    expect(outcome.log).toEqual([
      "::error title=CaMS programme code::Form youth-grant (ministry youth): code BYAC_NORTH is not a programme in its CaMS.",
      "::error title=CaMS programme code::Form youth-grant (ministry youth): code E2E_X has a test flag that does not match its code (E2E_ codes must be test programmes, other codes must not).",
      "::error title=CaMS programme code::Form youth-grant (ministry youth): code OLD belongs to a programme whose team is archived.",
      "CaMS programme check for staging: 3 problem(s), 0 CaMS not reached.",
    ]);
  });

  it("reports a problem as a warning in production and does not fail", () => {
    const outcome = auditReport(
      programmes({ ok: false, problems: [PROBLEM] }),
      PRODUCTION,
    );
    expect(outcome.fail).toBe(false);
    expect(outcome.log[0]).toBe(
      "::warning title=CaMS programme code::Form youth-grant (ministry youth): code BYAC_NORTH is not a programme in its CaMS.",
    );
  });

  it("passes with warnings when a CaMS was not reached", () => {
    const outcome = auditReport(
      programmes({ unreachable: [UNREACHABLE] }),
      STAGING,
    );
    expect(outcome.fail).toBe(false);
    expect(outcome.summary).toContain(
      "No problems found among the programme codes checked. Some ministries could not be checked.",
    );
    expect(outcome.summary).not.toContain("Every recipe's programme code");
    expect(outcome.summary).toContain(
      "⚠️ CaMS not reached (reported, does not fail the deploy):\n\n| Ministry | Reason |\n|----------|--------|\n| health | GET /api/programmes not deployed |\n",
    );
    expect(outcome.log).toEqual([
      "::warning title=CaMS not reached::Ministry health: GET /api/programmes not deployed. Its forms' codes were not checked.",
      "CaMS programme check for staging: 0 problem(s), 1 CaMS not reached.",
    ]);
  });

  it("takes an audit with no unreachable list", () => {
    const { unreachable: _, ...withoutUnreachable } = programmes();
    expect(auditReport(withoutUnreachable, STAGING).fail).toBe(false);
  });

  it("does not pass an audit that is not in the expected shape", () => {
    for (const fields of [
      { problems: undefined },
      { problems: "none" },
      { problems: [PROBLEM, "x"] },
      { problems: [null] },
      { unreachable: {} },
      { unreachable: ["health"] },
    ])
      expect(auditReport(programmes(fields), STAGING)).toEqual(
        notChecked(
          "api v1's programme audit is not in the expected shape.",
          STAGING,
        ),
      );
  });

  describe("values from recipes and CaMS", () => {
    const outcome = auditReport(
      programmes({
        problems: [
          {
            formId: "a\n::error::injected",
            ministryKey: "50%25 off\r\n%0A::warning::x",
            code: "A|B\\C",
            kind: "new_kind\n::error::y",
          },
          { formId: "", ministryKey: null, kind: "missing" },
        ],
        unreachable: [{ ministryKey: "", reason: "line one\r\nline two" }],
      }),
      STAGING,
    );

    it("cannot start a workflow command of their own", () => {
      for (const line of outcome.log) expect(line).not.toMatch(/[\r\n]/);
      expect(outcome.log.slice(0, 3)).toEqual([
        "::error title=CaMS programme code::Form a ::error::injected (ministry 50%2525 off %250A::warning::x): code A|B\\C is reported as new_kind ::error::y.",
        "::error title=CaMS programme code::Form (none) (ministry null): code null is not a programme in its CaMS.",
        "::warning title=CaMS not reached::Ministry (none): line one line two. Its forms' codes were not checked.",
      ]);
    });

    it("do not break the summary table", () => {
      expect(outcome.summary).toContain(
        "| a ::error::injected | 50%25 off %0A::warning::x | A\\|B\\\\C | new_kind ::error::y |\n| (none) | null | null | missing |\n",
      );
      expect(outcome.summary).toContain("| (none) | line one line two |\n");
    });
  });
});

describe("notChecked", () => {
  it("fails in sandbox and staging, and warns in production", () => {
    expect(notChecked("no audit", STAGING)).toEqual({
      summary:
        "## CaMS programme codes (staging)\n\n⚠️ Not checked: no audit\n",
      log: ["::error title=CaMS programme check::no audit"],
      fail: true,
    });
    expect(notChecked("no audit", PRODUCTION)).toEqual({
      summary:
        "## CaMS programme codes (production)\n\n⚠️ Not checked: no audit\n",
      log: ["::warning title=CaMS programme check::no audit"],
      fail: false,
    });
  });
});

describe("runCheck", () => {
  const ENV = {
    API_V1_URL: "https://api.staging.alpha.gov.bb/",
    ENV_LABEL: "staging",
    MONITORING_API_TOKEN: TOKEN,
  };

  /** A reply from api v1: a status and body, or no answer. */
  type Reply = [number, unknown] | "no answer";

  /**
   * Runs the check against these replies, in order, on a clock that moves
   * only when it sleeps. The last reply repeats.
   */
  async function run(
    env: Record<string, string | undefined>,
    replies: Reply[],
  ) {
    let clock = 0;
    const lines: string[] = [];
    let summary = "";
    const fetch = vi.fn(async () => {
      const reply =
        replies[Math.min(fetch.mock.calls.length - 1, replies.length - 1)];
      if (reply === "no answer") throw new TypeError("fetch failed");
      const [status, body] = reply;
      return new Response(
        typeof body === "string" ? body : JSON.stringify(body),
        { status },
      );
    });
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const io: CheckIo = {
      fetch: fetch as unknown as typeof globalThis.fetch,
      sleep,
      now: () => clock,
      log: (line) => lines.push(line),
      summary: (markdown) => {
        summary += markdown;
      },
    };
    const code = await runCheck(env, io);
    return { code, lines, summary, fetch, sleep };
  }

  const clean: Reply = [200, answer(programmes())];
  const withProblem: Reply = [
    200,
    answer(programmes({ ok: false, problems: [PROBLEM] })),
  ];
  const notRun: Reply = [200, answer(programmes({ checkedAt: null }))];
  const failedRefresh: Reply = [
    200,
    answer(programmes({ failedAt: "2026-12-16T12:01:00.000Z" })),
  ];

  it("passes a clean audit, masking the token and sending it only in the header", async () => {
    const { code, lines, summary, fetch } = await run(ENV, [clean]);
    expect(code).toBe(0);
    expect(lines[0]).toBe(`::add-mask::${TOKEN}`);
    expect(lines.slice(1).join("\n")).not.toContain(TOKEN);
    expect(summary).not.toContain(TOKEN);
    expect(fetch).toHaveBeenCalledWith(
      "https://api.staging.alpha.gov.bb/monitoring/webhook-destinations",
      expect.objectContaining({
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    );
  });

  it("asks again until the audit has run, then passes", async () => {
    const { code, fetch, sleep, lines } = await run(ENV, [
      notRun,
      notRun,
      clean,
    ]);
    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[15_000], [15_000]]);
    expect(lines).toContain(
      "api v1 answered without a programme audit yet (an older release, or the audit has not run); asking again in 15s…",
    );
  });

  it("waits through an older release, a 502 and no answer, then fails on a problem", async () => {
    const { code, fetch, lines } = await run(ENV, [
      [200, answer()],
      [502, "<html>Bad Gateway</html>"],
      "no answer",
      withProblem,
    ]);
    expect(code).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(lines).toContain(
      "::error title=CaMS programme code::Form youth-grant (ministry youth): code BYAC_NORTH is not a programme in its CaMS.",
    );
  });

  it("fails when the audit never comes within WAIT_SECONDS", async () => {
    const { code, fetch, lines, summary } = await run(
      { ...ENV, WAIT_SECONDS: "30", POLL_SECONDS: "10" },
      [[503, {}]],
    );
    expect(code).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(4); // at 0, 10, 20 and 30 s
    const reason =
      "no programme audit from api v1 within 30s. Last: GET /monitoring/webhook-destinations returned HTTP 503.";
    expect(lines).toContain(`::error title=CaMS programme check::${reason}`);
    expect(summary).toContain(`⚠️ Not checked: ${reason}`);
  });

  it("fails at once when api v1 refuses the token", async () => {
    const { code, fetch, sleep } = await run(ENV, [[401, {}], clean]);
    expect(code).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("fails without asking when the token is not set", async () => {
    const { code, fetch, lines } = await run(
      { ...ENV, MONITORING_API_TOKEN: "" },
      [clean],
    );
    expect(code).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(lines).toEqual([
      "::error title=CaMS programme check::the monitoring token secret for staging is not set, so api v1's programme audit could not be read.",
    ]);
  });

  it("fails on an audit that is not in the expected shape", async () => {
    const { code, lines } = await run(ENV, [
      [200, answer(programmes({ problems: "none" }))],
    ]);
    expect(code).toBe(1);
    expect(lines).toContain(
      "::error title=CaMS programme check::api v1's programme audit is not in the expected shape.",
    );
  });

  it("refuses to run without its inputs", async () => {
    for (const env of [
      { ...ENV, API_V1_URL: undefined },
      { ...ENV, ENV_LABEL: "" },
      { ...ENV, WAIT_SECONDS: "five" },
      { ...ENV, AUDIT_AFTER: "after the import" },
    ]) {
      const { code, fetch } = await run(env, [clean]);
      expect(code).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  describe("with REPORT_ONLY (production)", () => {
    const PROD_ENV = { ...ENV, ENV_LABEL: "production", REPORT_ONLY: "true" };

    it.each<[string, Record<string, string>, Reply[]]>([
      ["a problem", {}, [withProblem]],
      ["a missing token", { MONITORING_API_TOKEN: "" }, [clean]],
      ["no audit within the wait", { WAIT_SECONDS: "30" }, [notRun]],
      ["a refused token", {}, [[403, {}]]],
      ["only failed refreshes", { WAIT_SECONDS: "30" }, [failedRefresh]],
    ])("exits 0 with warnings on %s", async (_, env, replies) => {
      const { code, lines } = await run({ ...PROD_ENV, ...env }, replies);
      expect(code).toBe(0);
      expect(lines.some((line) => line.startsWith("::warning "))).toBe(true);
      expect(lines.some((line) => line.startsWith("::error"))).toBe(false);
    });
  });

  it("fails when every answer is an old result kept after a failed refresh", async () => {
    const { code, fetch, lines } = await run(
      { ...ENV, WAIT_SECONDS: "30", POLL_SECONDS: "10" },
      [failedRefresh],
    );
    expect(code).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(lines.at(-1)).toBe(
      "::error title=CaMS programme check::no programme audit from api v1 within 30s. Last: api v1's latest programme audit failed, so the result it holds is from an earlier audit.",
    );
  });

  it("asks again past a failed refresh and passes on the next success", async () => {
    const { code, fetch } = await run(ENV, [failedRefresh, clean]);
    expect(code).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  describe("with AUDIT_AFTER (every deploy workflow)", () => {
    const AFTER_ENV = { ...ENV, AUDIT_AFTER: "2026-12-16T12:00:05Z" };
    const auditAt = (checkedAt: string): Reply => [
      200,
      answer(programmes({ checkedAt })),
    ];

    it("asks again past a stale audit and passes on a fresh one", async () => {
      const { code, fetch } = await run(AFTER_ENV, [
        auditAt("2026-12-16T11:59:30.000Z"),
        auditAt("2026-12-16T12:00:05.300Z"),
      ]);
      expect(code).toBe(0);
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("fails when every answer is an old clean audit", async () => {
      const { code, fetch, lines } = await run(
        { ...AFTER_ENV, WAIT_SECONDS: "30" },
        [auditAt("2026-12-16T11:59:30.000Z")],
      );
      expect(code).toBe(1);
      expect(fetch).toHaveBeenCalledTimes(3); // at 0, 15 and 30 s
      expect(lines.at(-1)).toBe(
        "::error title=CaMS programme check::no programme audit from api v1 within 30s. Last: api v1 answered without a programme audit run after 2026-12-16T12:00:05.000Z yet (an older release, or the audit has not run).",
      );
    });
  });
});
