import { dedupeProjectRows } from "./projectRows";

// Dates are built relative to "now" so the tests keep meaning the same thing
// (past / current / future work order) whenever they happen to run.
const isoDaysFromNow = (days) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${mm}-${dd}`;
};

const YESTERDAY = isoDaysFromNow(-1);
const LAST_YEAR = isoDaysFromNow(-365);
const LAST_MONTH = isoDaysFromNow(-30);
const NEXT_MONTH = isoDaysFromNow(30);
const NEXT_YEAR = isoDaysFromNow(365);

describe("dedupeProjectRows", () => {
  // The reported bug: one project, two work orders (one ended 9/30, the
  // replacement started 10/1) showed up as two rows in the Projects grid and
  // was counted twice in its bill-rate totals.
  it("collapses a project's back-to-back work orders into its current one", () => {
    const rows = [
      { projectId: 39, wageId: 51, billRate: 90, startDate: LAST_YEAR, endDate: YESTERDAY },
      { projectId: 39, wageId: 52, billRate: 100, startDate: isoDaysFromNow(0), endDate: null },
    ];

    expect(dedupeProjectRows(rows)).toEqual([rows[1]]);
  });

  it("prefers the work order covering today over a future one", () => {
    const current = { projectId: 1, wageId: 10, startDate: LAST_MONTH, endDate: NEXT_MONTH };
    const future = { projectId: 1, wageId: 11, startDate: NEXT_MONTH, endDate: NEXT_YEAR };

    expect(dedupeProjectRows([future, current])).toEqual([current]);
  });

  it("falls back to the next work order due to start when none covers today", () => {
    const ended = { projectId: 1, wageId: 10, startDate: LAST_YEAR, endDate: LAST_MONTH };
    const soon = { projectId: 1, wageId: 11, startDate: NEXT_MONTH, endDate: null };
    const later = { projectId: 1, wageId: 12, startDate: NEXT_YEAR, endDate: null };

    expect(dedupeProjectRows([ended, later, soon])).toEqual([soon]);
  });

  it("falls back to the most recently ended work order for a finished project", () => {
    const older = { projectId: 1, wageId: 10, startDate: LAST_YEAR, endDate: isoDaysFromNow(-200) };
    const newer = { projectId: 1, wageId: 11, startDate: isoDaysFromNow(-199), endDate: LAST_MONTH };

    expect(dedupeProjectRows([newer, older])).toEqual([newer]);
  });

  it("breaks ties on the highest wageId", () => {
    const first = { projectId: 1, wageId: 10, startDate: LAST_MONTH, endDate: null };
    const second = { projectId: 1, wageId: 11, startDate: LAST_MONTH, endDate: null };

    expect(dedupeProjectRows([first, second])).toEqual([second]);
    expect(dedupeProjectRows([second, first])).toEqual([second]);
  });

  it("treats a row with no dates as current rather than dropping it", () => {
    const undated = { projectId: 1, wageId: 10 };

    expect(dedupeProjectRows([undated])).toEqual([undated]);
  });

  it("tolerates full ISO timestamps, not just yyyy-MM-dd", () => {
    const ended = { projectId: 1, wageId: 10, startDate: `${LAST_YEAR}T00:00:00`, endDate: `${YESTERDAY}T00:00:00` };
    const open = { projectId: 1, wageId: 11, startDate: `${LAST_MONTH}T00:00:00`, endDate: null };

    expect(dedupeProjectRows([ended, open])).toEqual([open]);
  });

  it("keeps separate projects and the order they first appeared in", () => {
    const rows = [
      { projectId: 7, wageId: 1, startDate: LAST_MONTH, endDate: null },
      { projectId: 3, wageId: 2, startDate: LAST_MONTH, endDate: null },
      { projectId: 7, wageId: 3, startDate: LAST_YEAR, endDate: LAST_MONTH },
    ];

    expect(dedupeProjectRows(rows).map((row) => row.projectId)).toEqual([7, 3]);
  });

  it("passes through rows with no projectId instead of merging them", () => {
    const rows = [{ wageId: 1 }, { wageId: 2 }];

    expect(dedupeProjectRows(rows)).toEqual(rows);
  });

  it("returns an empty array for missing data", () => {
    expect(dedupeProjectRows(undefined)).toEqual([]);
    expect(dedupeProjectRows(null)).toEqual([]);
  });
});
