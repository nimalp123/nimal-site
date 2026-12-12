export const commitTimezone = "America/Los_Angeles";

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: commitTimezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function commitDay(instant) {
  const parts = dayFormat.formatToParts(instant);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${fields.year.padStart(4, "0")}-${fields.month}-${fields.day}`;
}

export function validateCommitActivity(input) {
  const invalid = () => { throw new Error("Invalid commit activity snapshot"); };
  const isDate = (date) => {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const parsed = new Date(date);
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
  };
  if (input?.version !== 1 || typeof input.scannedAt !== "string" || !Array.isArray(input.daily)
    || !Number.isSafeInteger(input.repositories) || input.repositories < 1) invalid();
  const scanned = new Date(input.scannedAt);
  if (!Number.isFinite(+scanned) || scanned.toISOString() !== input.scannedAt) invalid();
  const through = commitDay(scanned);
  let previous = "";
  const daily = input.daily.map(({ date, commits, branchOnly }) => {
    if (!isDate(date) || date <= previous || date > through
      || !Number.isSafeInteger(commits) || commits < 1
      || !Number.isSafeInteger(branchOnly) || branchOnly < 0 || branchOnly > commits) invalid();
    previous = date;
    return { date, commits, branchOnly };
  });
  // Explicitly reconstruct every field before publishing.
  return { version: 1, scannedAt: input.scannedAt, repositories: input.repositories, daily };
}
