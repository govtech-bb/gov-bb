const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function ordinal(day: number): string {
  if (day >= 11 && day <= 13) return `${day}th`;
  const endings: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };
  return `${day}${endings[day % 10] ?? "th"}`;
}

/** A local date in the content style guide's written format, e.g.
 * "December 11th, 2026"; today when no date is given. A numeric date like
 * 11/12/2026 reads as 12 November to anyone used to US dates. */
export function formatWrittenDate(date = new Date()): string {
  return `${MONTHS[date.getMonth()]} ${ordinal(date.getDate())}, ${date.getFullYear()}`;
}
