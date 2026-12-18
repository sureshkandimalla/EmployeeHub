import { todayLocalISO } from "./dateFormat";

// getProjects returns one flattened row per (project, work order) pair — a
// project whose work order ended 9/30 and whose replacement starts 10/1 comes
// back as two rows carrying the same projectId, same project name and same
// employee, differing only in wageId/bill rate/dates. The Projects grid is a
// list of *projects* (WorkOrderDetails.jsx is the per-work-order view), so
// those rows have to collapse back to one row per project — otherwise the
// project is listed twice and its bill rate is counted twice in the totals.
//
// Which work order represents the project is whichever one is in effect:
//   1. the one covering today (startDate <= today <= endDate, no endDate =
//      open-ended),
//   2. else the next one due to start,
//   3. else the most recently ended one.
// Ties — and rows with no usable dates — fall back to the highest wageId, the
// most recently created work order.

const CURRENT = 0;
const FUTURE = 1;
const PAST = 2;

// Stored dates are "yyyy-MM-dd", but tolerate a full ISO timestamp so the
// string comparisons below stay day-granular either way.
const dateOnly = (value) => (value ? String(value).split("T")[0] : "");

const effectiveness = (row, today) => {
  const startDate = dateOnly(row.startDate);
  const endDate = dateOnly(row.endDate);
  if (startDate && startDate > today) return FUTURE;
  if (endDate && endDate < today) return PAST;
  return CURRENT;
};

const isBetter = (candidate, incumbent, today) => {
  const candidateRank = effectiveness(candidate, today);
  const incumbentRank = effectiveness(incumbent, today);
  if (candidateRank !== incumbentRank) return candidateRank < incumbentRank;

  if (candidateRank === FUTURE) {
    // Soonest to start.
    const candidateStart = dateOnly(candidate.startDate);
    const incumbentStart = dateOnly(incumbent.startDate);
    if (candidateStart !== incumbentStart) return candidateStart < incumbentStart;
  } else if (candidateRank === PAST) {
    // Most recently ended.
    const candidateEnd = dateOnly(candidate.endDate);
    const incumbentEnd = dateOnly(incumbent.endDate);
    if (candidateEnd !== incumbentEnd) return candidateEnd > incumbentEnd;
  }

  return (candidate.wageId || 0) > (incumbent.wageId || 0);
};

// Collapses getProjects rows to one per projectId, keeping each project's
// effective work order. Rows with no projectId are passed through untouched,
// and the first-seen order of the remaining projects is preserved.
export const dedupeProjectRows = (rows) => {
  if (!Array.isArray(rows)) return [];
  const today = todayLocalISO();
  const result = [];
  const indexByProjectId = new Map();

  rows.forEach((row) => {
    const projectId = row?.projectId;
    if (projectId === null || projectId === undefined) {
      result.push(row);
      return;
    }
    const existingIndex = indexByProjectId.get(projectId);
    if (existingIndex === undefined) {
      indexByProjectId.set(projectId, result.length);
      result.push(row);
      return;
    }
    if (isBetter(row, result[existingIndex], today)) result[existingIndex] = row;
  });

  return result;
};
