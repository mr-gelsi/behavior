// Staff tools: student login resets, teacher check-outs from the seating chart, and "keep apart" pairs.
import { add } from '../router.js';
import { all, one, run, audit } from '../lib/db.js';
import { V, bad, HttpError, todayStr, schoolYearOf } from '../lib/util.js';
import { hashPin, randomPin } from '../lib/crypto.js';
import { endAllSessions, clearFailures } from '../lib/auth.js';
import { startBreak } from '../lib/breaks.js';

const seesAll = (u) => u.role === 'admin' || u.classification === 'office';
const KINDS = ['restroom', 'water', 'charger', 'computer'];

// ---- Student logins -----------------------------------------------------------------------
// Passwords and PINs are stored scrambled (hashed), so nobody can read them back. Staff can see whether a student has
// made their own password, and can issue a fresh temporary PIN, which is shown once.
async function loginAllowed(c, studentId) {
  if (seesAll(c.user)) return true;
  return !!(await one(c.env,
    `SELECT 1 AS x FROM class_members m JOIN classes k ON k.id = m.class_id
      WHERE m.student_id = ? AND k.owner_id = ? AND k.archived = 0`, studentId, c.user.id));
}

add('GET', '/api/student-logins', 'staff', async (c) => {
  const q = (c.url.searchParams.get('q') || '').trim().slice(0, 40);
  const like = `%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`;
  const scope = seesAll(c.user) ? '' : 'AND s.student_id IN (SELECT m.student_id FROM class_members m JOIN classes k ON k.id = m.class_id WHERE k.owner_id = ? AND k.archived = 0)';
  const args = seesAll(c.user) ? [] : [c.user.id];
  const where = q
    ? `AND (CAST(s.student_id AS TEXT) LIKE ? ESCAPE '\\' OR s.last_name LIKE ? ESCAPE '\\' OR s.first_name LIKE ? ESCAPE '\\' OR (s.first_name || ' ' || s.last_name) LIKE ? ESCAPE '\\' OR (s.last_name || ', ' || s.first_name) LIKE ? ESCAPE '\\')`
    : '';
  const qa = q ? [like, like, like, like, like] : [];
  const students = await all(c.env,
    `SELECT s.student_id, s.last_name, s.first_name, s.grade, (s.pw_hash IS NOT NULL) AS has_password, (s.pin_hash IS NOT NULL) AS has_pin
       FROM students s WHERE s.active = 1 ${scope} ${where} ORDER BY s.last_name, s.first_name LIMIT 60`, ...args, ...qa);
  return { students, scope: seesAll(c.user) ? 'all' : 'mine' };
});

add('POST', '/api/student-logins/:id/reset', 'staff', async (c) => {
  const id = V.int(c.params.id, 'id', { min: 1 });
  const s = await one(c.env, 'SELECT student_id, last_name, first_name, grade FROM students WHERE student_id = ? AND active = 1', id);
  if (!s || !(await loginAllowed(c, id))) throw new HttpError(404, 'Student not found.');
  const pin = randomPin();
  await run(c.env, 'UPDATE students SET pin_hash = ?, pw_hash = NULL WHERE student_id = ?', await hashPin(pin, id, c.env), id);
  await endAllSessions(c.env, 'student', id);
  await clearFailures(c.env, `student:${id}`);
  await audit(c.env, c.actor, 'student.login_reset', `student=${id}`);
  return { pin, student: s };
});

// ---- Check a student out from the seating chart ----------------------------------------------
async function ownClass(c) {
  const id = V.int(c.params.id, 'class id', { min: 1 });
  const cls = await one(c.env, 'SELECT * FROM classes WHERE id = ?', id);
  if (!cls || (c.user.role !== 'admin' && cls.owner_id !== c.user.id)) throw new HttpError(404, 'Class not found.');
  return cls;
}
async function memberOf(c, cls) {
  const sid = V.int(c.body.student_id, 'Student', { min: 1 });
  const m = await one(c.env, 'SELECT s.student_id FROM class_members m JOIN students s ON s.student_id = m.student_id WHERE m.class_id = ? AND m.student_id = ? AND s.active = 1', cls.id, sid);
  if (!m) throw bad('That student is not in this class.');
  return sid;
}

add('POST', '/api/classes/:id/checkout', 'staff', async (c) => {
  const cls = await ownClass(c);
  const sid = await memberOf(c, cls);
  const kind = V.oneOf(c.body.kind, 'Kind', KINDS);
  const now = new Date();
  const day = todayStr(c.env, now);
  try {
    if (kind === 'restroom' || kind === 'water') {
      if (!(await startBreak(c.env, { studentId: sid, reason: kind, releasedBy: c.user.id, now }))) {
        await audit(c.env, c.actor, 'break.blocked', `student=${sid} reason=${kind}`);
        throw new HttpError(409, 'This student has to wait. A student they must be kept apart from is out of class right now.');
      }
    } else {
      await run(c.env, 'INSERT INTO equipment_log (student_id, item, log_date, checked_out_at, released_by, school_year) VALUES (?,?,?,?,?,?)',
        sid, kind, day, now.toISOString(), c.user.id, schoolYearOf(day));
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (/UNIQUE/i.test(String(e && e.message))) throw bad(kind === 'restroom' || kind === 'water' ? 'That student is already out.' : `That student already has a ${kind} checked out.`);
    throw e;
  }
  await audit(c.env, c.actor, 'teacher.checkout', `student=${sid} kind=${kind} class=${cls.id}`);
  return { ok: true };
});

add('POST', '/api/classes/:id/return', 'staff', async (c) => {
  const cls = await ownClass(c);
  const sid = await memberOf(c, cls);
  const kind = V.oneOf(c.body.kind, 'Kind', ['break', 'charger', 'computer']);
  const now = new Date().toISOString();
  const r = kind === 'break'
    ? await run(c.env, "UPDATE break_log SET returned_at = ?, status = 'returned', return_method = 'staff' WHERE student_id = ? AND status = 'out'", now, sid)
    : await run(c.env, "UPDATE equipment_log SET returned_at = ?, status = 'returned', return_method = 'staff' WHERE student_id = ? AND item = ? AND status = 'out'", now, sid, kind);
  if (!r.meta.changes) throw bad('That student is not checked out.');
  await audit(c.env, c.actor, 'teacher.return', `student=${sid} kind=${kind} class=${cls.id}`);
  return { ok: true };
});

// ---- Admin: students who must not be out at the same time -----------------------------------
add('GET', '/api/admin/separations', 'admin', async ({ env }) => ({
  pairs: await all(env,
    `SELECT p.id, a.student_id AS a_id, a.last_name AS a_last, a.first_name AS a_first, a.grade AS a_grade,
            b.student_id AS b_id, b.last_name AS b_last, b.first_name AS b_first, b.grade AS b_grade, p.created_at,
            EXISTS (SELECT 1 FROM break_log x WHERE x.status = 'out' AND x.student_id IN (a.student_id, b.student_id)) AS someone_out
       FROM student_separations p JOIN students a ON a.student_id = p.student_a JOIN students b ON b.student_id = p.student_b
      ORDER BY a.last_name, a.first_name, b.last_name`),
}));
add('POST', '/api/admin/separations', 'admin', async (c) => {
  const x = V.int(c.body.student_a, 'First student', { min: 1 }), y = V.int(c.body.student_b, 'Second student', { min: 1 });
  if (x === y) throw bad('Pick two different students.');
  const [lo, hi] = x < y ? [x, y] : [y, x];
  for (const id of [lo, hi]) if (!(await one(c.env, 'SELECT 1 AS n FROM students WHERE student_id = ?', id))) throw new HttpError(404, 'Student not found.');
  const r = await run(c.env, 'INSERT OR IGNORE INTO student_separations (student_a, student_b, created_by) VALUES (?,?,?)', lo, hi, c.actor);
  if (!r.meta.changes) throw bad('Those two students are already on the list.');
  await audit(c.env, c.actor, 'separation.add', `${lo},${hi}`);
  return { ok: true };
});
add('DELETE', '/api/admin/separations/:id', 'admin', async (c) => {
  const id = V.int(c.params.id, 'id', { min: 1 });
  const r = await run(c.env, 'DELETE FROM student_separations WHERE id = ?', id);
  if (!r.meta.changes) throw new HttpError(404, 'Not found.');
  await audit(c.env, c.actor, 'separation.remove', `id=${id}`);
  return { ok: true };
});
