// Student logins (reset to a temporary PIN), check-out from the seating chart, and admin "keep apart" pairs.
import { state, api, h, raw, mount, $, $$, toast, fail, modal, confirmBox, studentPicker } from './core.js';
import { icon } from './icons.js';

const loading = (el) => mount(el, h`<div class="spinner">Loading…</div>`);

// ---------------------------------------------------------------------------------------
// Staff: Student logins
// ---------------------------------------------------------------------------------------
export function showNewPin(s, pin) {
  const m = modal(`Temporary PIN for ${s.first_name} ${s.last_name}`, h`
    <p class="muted">Give this to the student. It is shown <strong>only now</strong>. When they sign in with it, they will be asked to create a new password.</p>
    <div class="bigpin" aria-live="polite">${pin}</div>
    <div class="row end wrap"><button class="btn" id="np_copy" type="button">Copy</button><button class="btn" id="np_print" type="button">Print</button><button class="btn primary" id="np_done" type="button">Done</button></div>`);
  $('#np_copy', m.body).addEventListener('click', async () => { try { await navigator.clipboard.writeText(pin); toast('Copied.'); } catch { toast('Copy it by hand.', 'err'); } });
  $('#np_print', m.body).addEventListener('click', () => window.print());
  $('#np_done', m.body).addEventListener('click', m.close);
}

export async function studentLogins(el) {
  const all = state.me.user.role === 'admin' || state.me.user.classification === 'office';
  mount(el, h`<div class="page-head"><div><h1>${icon('lock', 28)} <span class="ml6">Student logins</span></h1>
    <p class="muted">Passwords and PINs are stored scrambled, so no one (not even an admin) can read a student's password. If a student forgot theirs, issue a <strong>new temporary PIN</strong> here. ${all ? 'You can reset any student.' : 'You can reset students in your classes.'}</p></div></div>
    <div class="card"><div class="field"><label for="ls_q">Find a student</label><input type="search" id="ls_q" placeholder="Last name, first name, or ID" autocomplete="off"></div>
      <div id="ls_out"><div class="spinner">Loading…</div></div></div>`);
  let seq = 0, timer = null;
  const run = async () => {
    const mine = ++seq;
    const q = $('#ls_q', el).value.trim();
    const d = await api('/student-logins?q=' + encodeURIComponent(q));
    if (mine !== seq) return;
    mount($('#ls_out', el), d.students.length ? h`<div class="table-wrap"><table><thead><tr><th>Student</th><th>Gr</th><th>ID</th><th>Login</th><th></th></tr></thead><tbody>
      ${d.students.map((s) => h`<tr><td><strong>${s.last_name}, ${s.first_name}</strong></td><td>${s.grade}</td><td>${s.student_id}</td>
        <td>${s.has_password ? h`<span class="chip ok">Made own password</span>` : s.has_pin ? h`<span class="chip gray">Using a PIN</span>` : h`<span class="chip c3">No login yet</span>`}</td>
        <td class="right"><button class="btn small primary" data-r="${s.student_id}" type="button">New temporary PIN</button></td></tr>`)}</tbody></table></div>
      ${d.students.length >= 60 ? h`<p class="muted small mt8">Showing the first 60. Type more of the name to narrow it down.</p>` : ''}`
      : h`<div class="empty"><strong>No students found</strong>${all ? '' : 'You can only see students who have joined your classes.'}</div>`);
    $$('[data-r]', el).forEach((b) => b.addEventListener('click', async () => {
      const s = d.students.find((x) => String(x.student_id) === b.dataset.r);
      if (!(await confirmBox(`Make a new temporary PIN for ${s.first_name} ${s.last_name}? Their current password or PIN stops working and they are signed out.`, { ok: 'Make new PIN' }))) return;
      try { const r = await api(`/student-logins/${s.student_id}/reset`, { method: 'POST', body: {} }); showNewPin(s, r.pin); run().catch(fail); } catch (e) { fail(e); }
    }));
  };
  $('#ls_q', el).addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => run().catch(fail), 250); });
  await run();
}

// ---------------------------------------------------------------------------------------
// Seating chart: check a student out
// ---------------------------------------------------------------------------------------
const KIND = { restroom: ['🚻', 'Restroom'], water: ['💧', 'Water'], charger: ['🔌', 'Charger'], computer: ['💻', 'Computer'] };
export const outLabel = (o) => (KIND[o.kind] ? `${KIND[o.kind][0]} ${KIND[o.kind][1]}` : o.kind);
const sinceText = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function deskCheckout(classId, m, done) {
  const outKinds = new Set((m.out || []).map((o) => o.kind));
  const isOutBreak = outKinds.has('restroom') || outKinds.has('water');
  const dlg = modal(`${m.first_name} ${m.last_name}`, h`
    ${(m.out || []).length ? h`<div class="card"><h3>Currently out</h3>${m.out.map((o) => h`<div class="row between"><span>${outLabel(o)} since ${sinceText(o.since)}</span>
      <button class="btn small primary" data-back="${o.kind === 'restroom' || o.kind === 'water' ? 'break' : o.kind}" type="button">Mark back</button></div>`)}</div>` : ''}
    <h3>Check out</h3>
    <div class="reason-btns" role="group" aria-label="Check out">
      ${['restroom', 'water', 'charger', 'computer'].map((k) => h`<button type="button" class="reason-btn" data-k="${k}" ${(k === 'restroom' || k === 'water' ? isOutBreak : outKinds.has(k)) ? raw('disabled') : ''}><span class="em">${KIND[k][0]}</span><span>${KIND[k][1]}</span></button>`)}
    </div><div class="error-text" id="co_err" role="alert"></div>`);
  const call = async (path, body) => {
    try { await api(`/classes/${classId}/${path}`, { method: 'POST', body }); dlg.close(); done(); } catch (e) { $('#co_err', dlg.body).textContent = e.message; }
  };
  $$('[data-k]', dlg.body).forEach((b) => b.addEventListener('click', () => call('checkout', { student_id: m.student_id, kind: b.dataset.k })));
  $$('[data-back]', dlg.body).forEach((b) => b.addEventListener('click', () => call('return', { student_id: m.student_id, kind: b.dataset.back })));
}

// ---------------------------------------------------------------------------------------
// Admin: keep-apart pairs
// ---------------------------------------------------------------------------------------
export async function separations(body, again) {
  const { pairs } = await api('/admin/separations');
  mount(body, h`
    <div class="card"><h2>Keep apart</h2>
      <p class="muted">Two students on this list can never be out of class (restroom or water) at the same time. If one is out, the other is told to wait when they try to go, and a teacher checking them out is told the same. Students are never told who the other student is.</p>
      <div class="form-grid"><div><label>First student</label><div id="sp_a"></div></div><div><label>Second student</label><div id="sp_b"></div></div></div>
      <div class="row"><button class="btn primary" id="sp_add" type="button">Add pair</button></div><div class="error-text" id="sp_err" role="alert"></div></div>
    <div class="card"><h2>Current pairs (${pairs.length})</h2>
      ${pairs.length ? h`<div class="table-wrap"><table><thead><tr><th>Student</th><th>Student</th><th></th></tr></thead><tbody>
        ${pairs.map((p) => h`<tr><td>${p.a_last}, ${p.a_first} <span class="muted">(Gr ${p.a_grade})</span></td><td>${p.b_last}, ${p.b_first} <span class="muted">(Gr ${p.b_grade})</span></td>
          <td class="right"><button class="btn small danger" data-rm="${p.id}" type="button">Remove</button></td></tr>`)}</tbody></table></div>`
        : h`<div class="empty"><strong>No pairs yet</strong>Add two students above.</div>`}</div>`);
  let a = null, b = null;
  studentPicker($('#sp_a', body), { onChange: (l) => { a = l[0] || null; } });
  studentPicker($('#sp_b', body), { onChange: (l) => { b = l[0] || null; } });
  $('#sp_add', body).addEventListener('click', async () => {
    const err = $('#sp_err', body); err.textContent = '';
    if (!a || !b) { err.textContent = 'Pick both students.'; return; }
    try { await api('/admin/separations', { method: 'POST', body: { student_a: a.student_id, student_b: b.student_id } }); toast('Pair added.'); again(); } catch (e) { err.textContent = e.message; }
  });
  $$('[data-rm]', body).forEach((x) => x.addEventListener('click', async () => {
    if (!(await confirmBox('Remove this pair? They will be able to be out at the same time.', { ok: 'Remove', danger: true }))) return;
    try { await api('/admin/separations/' + x.dataset.rm, { method: 'DELETE' }); toast('Removed.'); again(); } catch (e) { fail(e); }
  }));
}
