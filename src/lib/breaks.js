import { one, run } from './db.js';
import { schoolYearOf, todayStr } from './util.js';

export async function breakCounts(env, studentId, today, period) {
  const year = schoolYearOf(today);
  const row = await one(env,
    `SELECT COUNT(*) AS total, COALESCE(SUM(reason = 'restroom'), 0) AS restroom, COALESCE(SUM(reason = 'water'), 0) AS water,
            COALESCE(SUM(break_date = ?), 0) AS today
       FROM break_log WHERE student_id = ? AND school_year = ?`, today, studentId, year);
  let inPeriod = null;
  if (period) {
    inPeriod = await one(env,
      `SELECT COUNT(*) AS total, COALESCE(SUM(reason = 'restroom'), 0) AS restroom, COALESCE(SUM(reason = 'water'), 0) AS water
         FROM break_log WHERE student_id = ? AND break_date BETWEEN ? AND ?`, studentId, period.start_date, period.end_date);
  }
  return { year: { total: row.total, restroom: row.restroom, water: row.water }, today: row.today, period: inPeriod };
}

// Called from the hourly job: a break still open after 3 hours was forgotten, so close it and mark it as auto-closed.
export async function closeStaleBreaks(env) {
  await run(env,
    "UPDATE break_log SET returned_at = left_at, status = 'returned', return_method = 'auto' WHERE status = 'out' AND left_at < ?",
    new Date(Date.now() - 3 * 3600 * 1000).toISOString());
}

// Starts a restroom/water break unless a student who must be kept apart from this one is out right now.
// One statement, so two students cannot slip out in the same instant. Returns false when blocked.
// (Throws a UNIQUE error if this student is already out.)
export async function startBreak(env, { studentId, reason, releasedBy, now = new Date() }) {
  const day = todayStr(env, now);
  const r = await run(env,
    `INSERT INTO break_log (student_id, reason, break_date, left_at, released_by, school_year)
     SELECT ?, ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM break_log b JOIN student_separations p
          ON (p.student_a = ? AND p.student_b = b.student_id) OR (p.student_b = ? AND p.student_a = b.student_id)
         WHERE b.status = 'out')`,
    studentId, reason, day, now.toISOString(), releasedBy, schoolYearOf(day), studentId, studentId);
  return r.meta.changes === 1;
}
export const WAIT_MESSAGE = 'Please wait. You cannot leave right now. Try again in a few minutes.';
