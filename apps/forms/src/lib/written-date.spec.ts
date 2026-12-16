/**
 * written-date.spec.ts
 *
 * Covers formatWrittenDate: every ordinal ending, and the local date rather
 * than UTC.
 */

import { formatWrittenDate } from "./written-date";

describe("formatWrittenDate", () => {
  it.each([
    [1, "January 1st, 2026"],
    [2, "January 2nd, 2026"],
    [3, "January 3rd, 2026"],
    [4, "January 4th, 2026"],
    [11, "January 11th, 2026"],
    [12, "January 12th, 2026"],
    [13, "January 13th, 2026"],
    [21, "January 21st, 2026"],
    [22, "January 22nd, 2026"],
    [23, "January 23rd, 2026"],
    [31, "January 31st, 2026"],
  ])("writes day %i as %s", (day, expected) => {
    expect(formatWrittenDate(new Date(2026, 0, day, 12))).toBe(expected);
  });

  describe("uses the local date, not UTC", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("just after midnight, when UTC is still on the day before", () => {
      vi.stubEnv("TZ", "Asia/Tokyo");
      // 00:05 on December 11th in Tokyo is 15:05 on December 10th in UTC.
      expect(formatWrittenDate(new Date(Date.UTC(2026, 11, 10, 15, 5)))).toBe(
        "December 11th, 2026",
      );
    });

    it("late in the evening in Barbados, when UTC is on the next day", () => {
      vi.stubEnv("TZ", "America/Barbados");
      // 23:30 on December 11th in Barbados is 03:30 on December 12th in UTC.
      expect(formatWrittenDate(new Date(Date.UTC(2026, 11, 12, 3, 30)))).toBe(
        "December 11th, 2026",
      );
    });
  });
});
