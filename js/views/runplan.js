// Run programs: the program editor (#/run-plan/<id>) and the day's run screen
// (shown by the workout route when a session belongs to a run program).

import { get, getState, list, upsert, remove, runSessions, skipRestsTo } from '../store.js';
import { esc, dateKey, num, prettyDate, uid } from '../util.js';
import { icons, sheet, toast, confirmSheet, speak, unlockAudio } from '../ui.js';
import { backLink } from './common.js';
import { Draft } from '../drafts.js';
import { runIntervals } from '../intervals.js';
import {
  TEMPLATES, EDITABLE, standardProgram, parsePace, paceText, speedText, paces, describeDay,
  segmentsFor, totalSecs, estimateDistance, dayAt, segSpeed, speedUnit, SHIFT_DEFAULT, programState, workoutFrom,
} from '../run.js';

// Progress of a saved program as of today (see programState in run.js).
export const progressOf = (plan, key = dateKey()) => programState(plan, plan.id ? runSessions(plan) : [], key);

const shortDate = (key) => (key === dateKey() ? 'today' : prettyDate(key));

// "Do day 5 now" (or "Skip rest, do day 5 now"): go straight on to the next workout.
export function doNowButton(plan, st = progressOf(plan), primary = false) {
  const target = workoutFrom(plan, st.next);
  if (!target) return '';
  const skipsRest = st.nextType === 'rest';
  return `<button class="btn ${primary ? 'primary' : 'small'}" data-act="runDoNow" data-plan="${plan.id}">${icons.play} ${skipsRest ? 'Skip rest, do' : 'Do'} day ${target} now: ${esc(describeDay(dayAt(plan, target)))}</button>`;
}

const unitLabel = (u) => (u === 'km' ? 'km' : 'mile');
const autoName = (plan) => `${paceText(plan.pace)} ${plan.paceUnit === 'km' ? 'per km' : 'Mile'} Program`;
const say = (text) => { const st = getState().settings; if (st.voice !== false) speak(text, st); };

export function pacesCard(plan) {
  const p = paces(plan);
  const u = plan.paceUnit || 'mi';
  const row = (label, sec) => `<div class="pace-row"><span>${label}</span><b>${speedText(sec, u)}</b><span class="muted">${paceText(sec)} /${u}</span></div>`;
  return `
    <div class="paces">
      ${row('Target', p.target)}
      ${row('Speed work', p.speed)}
      ${row('Easy', p.easy)}
    </div>`;
}

// ---- program editor ------------------------------------------------------------------------

let draft = null;
const ed = new Draft('runplan');

function newProgram() {
  const st = getState().settings;
  const plan = { id: null, kind: 'run', name: '', pace: 480, paceUnit: st.distUnit || 'mi', active: true,
    startDate: dateKey(), program: standardProgram(), items: [], days: [], ramp: [] };
  plan.name = autoName(plan);
  return plan;
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = value;
}

// Status line for one day: done (with the date you did it), rest taken/skipped, up next, planned.
function dayStatus(p) {
  if (!p) return '';
  switch (p.status) {
    case 'done': return `<span class="ok small">${icons.check} Done ${esc(prettyDate(p.date))}${p.session.run.mileTime ? ` · mile ${paceText(p.session.run.mileTime)}` : ''}</span>`;
    case 'skipped': return '<span class="muted small">Skipped</span>';
    case 'rested': return `<span class="muted small">Rested ${esc(prettyDate(p.date))}</span>`;
    case 'next': return `<span class="small"><span class="tag">Up next</span> ${esc(shortDate(p.date))}</span>`;
    default: return `<span class="muted small">Planned ${esc(prettyDate(p.date))}</span>`;
  }
}

function dayRow(day, i, state) {
  const n = i + 1;
  const fields = EDITABLE[day.type] || [];
  const t = TEMPLATES[day.type];
  return `
    <div class="run-day ${day.type === 'rest' ? 'rest' : ''} ${state.days[i]?.status === 'next' ? 'is-next' : ''}">
      <div class="run-day-head">
        <span><b>Day ${n}</b></span>
        ${dayStatus(state.days[i])}
      </div>
      <div class="run-day-fields">
        <select data-bind="program.${i}.type" aria-label="Day ${n} workout">
          ${Object.entries(TEMPLATES).map(([k, v]) => `<option value="${k}" ${k === day.type ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
        </select>
        ${fields.includes('reps') ? `<label class="mini-field"><input type="number" inputmode="numeric" min="1" max="30" data-bind="program.${i}.reps" value="${day.reps ?? t.reps}" aria-label="Rounds"><span>rounds</span></label>` : ''}
        ${fields.includes('work') ? `<label class="mini-field"><input type="number" inputmode="decimal" min="0.5" step="any" data-bind="program.${i}.workMin" value="${Math.round(((day.work ?? t.work) / 60) * 10) / 10}" aria-label="Minutes"><span>min</span></label>` : ''}
      </div>
    </div>`;
}

export const editView = {
  enter({ id }) {
    const plan = id === 'new' ? newProgram() : get('plans', id);
    draft = plan ? ed.begin(plan.id, structuredClone(plan)) : null;
    if (id === 'new') ed.markUnsaved(); // a full program exists from the start: don't lose it silently
    if (ed.restored) setTimeout(() => toast('Restored your unsaved changes', 3500));
  },

  render() {
    if (!draft) return `${backLink('#/plans', 'Plans')}<p>Program not found.</p>`;
    ed.persist();
    const d = draft;
    const u = d.paceUnit || 'mi';
    const state = progressOf(d);
    return `
      ${backLink('#/plans', 'Plans')}
      <header class="page-head"><h1>${d.id ? 'Run program' : 'New run program'}</h1>
        <p class="muted small">Builds up to your target pace with run/walk intervals, sprints, speed work and tempo runs, ending with a 1-mile time trial.</p></header>

      <section class="card form">
        <div class="field-grid">
          <label class="field"><span>Target pace (min per ${unitLabel(u)})</span>
            <input data-bind="paceText" inputmode="decimal" value="${paceText(d.pace)}" placeholder="8:00" autocomplete="off"></label>
          <label class="field"><span>Units</span>
            <select data-bind="paceUnit">
              <option value="mi" ${u === 'mi' ? 'selected' : ''}>Miles</option>
              <option value="km" ${u === 'km' ? 'selected' : ''}>Kilometers</option>
            </select></label>
        </div>
        ${pacesCard(d)}
        <p class="muted small">Treadmill: set the speed shown. Outdoors: aim for the pace.</p>
        <label class="field"><span>Treadmill speed-change time (seconds)</span>
          <input type="number" inputmode="numeric" min="0" max="20" step="1" data-bind="shiftSecs" value="${d.shiftSecs ?? SHIFT_DEFAULT}"></label>
        <p class="muted small">Adds a short "Speed up" / "Slow down" countdown before each run and walk, so every interval is timed at full speed. Use 0 outdoors.</p>
        <label class="field"><span>Name</span>
          <input data-bind="name" value="${esc(d.name)}" autocomplete="off"></label>
        <label class="field"><span>Start date</span>
          <input type="date" data-bind="startDate" value="${esc(d.startDate || '')}"></label>
        <p class="muted small">Day 1 can be done from this date. After that, each day follows the one before.</p>
        <label class="field inline"><span>Active</span>
          <span class="switch"><input type="checkbox" data-bind="active" ${d.active ? 'checked' : ''}><span></span></span></label>
      </section>

      ${d.id && !state.finished ? `<div class="btn-col">${doNowButton(d, state, true)}</div>` : ''}
      <h2 class="section-title">${d.program.length} days · ${state.finished ? 'finished' : `up next: day ${state.next}`}</h2>
      <section class="card run-days">
        ${d.program.map((day, i) => dayRow(day, i, state)).join('')}
        <div class="btn-row">
          <button class="btn small" data-act="runAddDay">${icons.plus} Add a day</button>
          <button class="btn small" data-act="runRemoveDay" ${d.program.length <= 1 ? 'disabled' : ''}>Remove last day</button>
        </div>
        <button class="btn small ghost" data-act="runResetDays">Reset to the standard 18 days</button>
      </section>
      <p class="muted small">Every workout day starts with a 5-minute walking warm-up and ends with a 5-minute cool-down. Listen to your body: repeat a day or take an extra rest day whenever you need to.</p>

      <div class="btn-col">
        <button class="btn primary wide" data-act="saveRunPlan">Save program</button>
        ${d.id ? `<button class="btn wide" data-act="runRestart">Restart program from today</button>
          <button class="btn ghost danger-text" data-act="deleteRunPlan">Delete program</button>` : ''}
      </div>`;
  },

  onInput(el, type) {
    const bind = el.dataset.bind;
    if (bind === 'paceText') {
      const sec = parsePace(el.value);
      if (sec >= 120 && sec <= 1800) {
        const wasAuto = draft.name === autoName(draft);
        draft.pace = sec;
        if (wasAuto) draft.name = autoName(draft);
      }
      ed.persist();
      return type === 'change'; // redraw speeds once typing is done
    }
    if (bind === 'paceUnit') {
      const wasAuto = draft.name === autoName(draft);
      draft.paceUnit = el.value;
      if (wasAuto) draft.name = autoName(draft);
      ed.persist();
      return true;
    }
    let v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? num(el.value) : el.value;
    if (bind.endsWith('.workMin')) {
      setPath(draft, bind.replace('.workMin', '.work'), Math.max(30, Math.round(v * 60)));
    } else {
      if (bind.endsWith('.reps')) v = Math.max(1, Math.round(v));
      setPath(draft, bind, v);
      // A new workout type starts from that type's defaults.
      const m = bind.match(/^program\.(\d+)\.type$/);
      if (m) draft.program[+m[1]] = { type: v };
    }
    ed.persist();
    return type === 'change' && (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'date');
  },

  isDirty: () => ed.dirty(),
  discard: () => ed.discard(),
  commit() {
    if (!draft.name.trim()) { toast('Give the program a name'); return false; }
    if (!draft.pace) { toast('Enter a target pace like 8:00'); return false; }
    draft.name = draft.name.trim();
    const saved = upsert('plans', structuredClone(draft));
    draft.id = saved.id;
    draft.updatedAt = saved.updatedAt;
    ed.saved(saved.id);
    toast('Program saved');
    return true;
  },

  actions: {
    runAddDay() { draft.program.push({ type: 'rest' }); },
    runRemoveDay() { if (draft.program.length > 1) draft.program.pop(); },
    async runResetDays() {
      if (await confirmSheet('Reset the days?', 'Replaces the day-by-day schedule with the standard 18 days. Your pace and start date stay.', 'Reset')) {
        draft.program = standardProgram();
      }
    },
    saveRunPlan() { if (editView.commit()) location.hash = '#/plans'; },
    async runRestart() {
      if (!(await confirmSheet('Restart the program?', 'Day 1 becomes today and every day starts fresh. Runs you logged stay in Walks & runs.', 'Restart'))) return;
      draft.cycle = uid(); // a new round of the program: earlier "done" marks don't carry over
      draft.startDate = dateKey();
      if (editView.commit()) toast('Program restarted: day 1 is up next');
    },
    async deleteRunPlan() {
      if (!(await confirmSheet('Delete program?', `"${draft.name}" will be removed. Runs you logged stay in Walks & runs.`, 'Delete', true))) return;
      remove('plans', draft.id);
      ed.discard();
      location.hash = '#/plans';
    },
  },
};

// ---- the day's run screen --------------------------------------------------------------------

function segmentRows(all, u) {
  const segs = all.filter((x) => x.kind !== 'shift');
  const shift = all.find((x) => x.kind === 'shift');
  const rows = shift ? [`<p class="muted small">Includes a ${shift.secs}-second speed change before each run and walk.</p>`] : [];
  const fmt = (s) => (s.secs ? `${Math.floor(s.secs / 60)}:${String(s.secs % 60).padStart(2, '0')}` : '');
  const speed = (s) => `${segSpeed(s)} ${speedUnit(u)}`;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.round === 1 && s.rounds > 1) {
      const rest = segs[i + 1]?.round === 1 && segs[i + 1].kind !== s.kind ? segs[i + 1] : null;
      rows.push(`<div class="seg-row"><b>${s.rounds} ×</b><span>${esc(s.label)} ${fmt(s)} · <b>${speed(s)}</b> <span class="muted">(${paceText(s.pace)}/${u})</span>${rest ? `<br>${esc(rest.label)} ${fmt(rest)} · ${speed(rest)}` : ''}</span></div>`);
      while (segs[i + 1]?.round) i++; // skip the rest of the rounds
    } else if (!s.round || s.rounds === 1) {
      const detail = s.kind === 'trial' ? `${esc(s.note)} · <b>${speed(s)}</b>` : s.kind === 'run' ? `<b>${speed(s)}</b> <span class="muted">(${paceText(s.pace)}/${u})</span>` : `${esc(s.note)} · ${speed(s)}`;
      rows.push(`<div class="seg-row"><b>${fmt(s) || '1 mi'}</b><span>${esc(s.label)} · ${detail}</span></div>`);
    }
  }
  return rows.join('');
}

export function renderRunSession(s) {
  const plan = get('plans', s.planId);
  if (!plan) return `${backLink('#/today', 'Today')}<p>This run program was deleted.</p>`;
  const n = runDay(s, plan);
  const day = dayAt(plan, n) || { type: 'rest' };
  const segs = segmentsFor(plan, day);
  const u = plan.paceUnit || 'mi';
  const act = s.run.activityId ? get('activities', s.run.activityId) : null;
  const isToday = s.date === dateKey();
  return `
    ${backLink(isToday ? '#/today' : '#/progress', isToday ? 'Today' : 'Progress')}
    <header class="page-head">
      <p class="muted">${esc(plan.name)} · Day ${n} of ${plan.program.length} · ${esc(prettyDate(s.date))}</p>
      <h1>${esc(describeDay(day))}</h1>
      ${segs.length ? `<p class="muted small">About ${Math.round(totalSecs(segs) / 60)} minutes${day.type === 'trial' ? ' plus your mile' : ''}</p>` : ''}
    </header>

    ${s.run.done ? `
      <section class="card done-card">
        <p class="ok">${icons.check} <b>Done</b></p>
        ${act ? `<p class="small">${act.distance ? `${act.distance} ${u}` : ''}${act.duration ? ` · ${Math.round(act.duration / 60)} min` : ''}</p>` : ''}
        ${s.date === dateKey() && !progressOf(plan).finished ? doNowButton(plan) : ''}
        ${s.run.mileTime ? `<p><b>Mile time: ${paceText(s.run.mileTime)}</b> <span class="muted small">(goal ${paceText(Math.round(plan.pace * (u === 'km' ? 1.609 : 1)))})</span></p>` : ''}
      </section>` : ''}

    ${segs.length ? `
      <section class="card">${pacesCard(plan)}</section>
      <h2 class="section-title">Workout</h2>
      <section class="card segs">${segmentRows(segs, u)}</section>
      <div class="btn-col">
        <button class="btn primary wide" data-act="startRun" data-id="${s.id}">${icons.play} ${s.run.done ? 'Do it again' : 'Start guided workout'}</button>
        <button class="btn wide" data-act="logRunManual" data-id="${s.id}">${s.run.done ? 'Edit logged run' : 'I ran it on my own: log it'}</button>
        <button class="btn ghost danger-text" data-act="deleteSession">Delete this workout</button>
      </div>`
    : '<section class="card"><p>Rest day. Recovery is part of getting faster.</p></section>'}`;
}

// Which program day a session is: fixed once done; otherwise follows the program's dates.
const runDay = (s) => s.run.day;

async function logRunSheet(s, result) {
  const plan = get('plans', s.planId);
  s.run.day = runDay(s, plan);
  const u = plan.paceUnit || 'mi';
  const day = dayAt(plan, s.run.day) || { type: 'rest' };
  const segs = segmentsFor(plan, day);
  // Only the run logged for this same date is edited; a redo on another date gets its own entry.
  const linked = s.run.activityId ? get('activities', s.run.activityId) : null;
  const prev = linked && linked.date === s.date ? linked : null;
  const isTrial = day.type === 'trial';
  const elapsed = prev?.duration || result?.elapsed || totalSecs(segs);
  const est = prev?.distance || estimateDistance(segs, result?.trialSecs || 0, u);
  const mile = result?.trialSecs || s.run.mileTime || 0;
  const { value, form } = await sheet({
    title: result && !result.finished ? 'Log what you did' : 'Log your run',
    body: `
      ${isTrial ? `<label class="field"><span>Mile time (m:ss)</span>
        <input name="mile" inputmode="decimal" value="${mile ? paceText(mile) : ''}" placeholder="8:00" autocomplete="off"></label>` : ''}
      <div class="field-grid">
        <label class="field"><span>Distance (${u})</span>
          <input name="distance" type="number" inputmode="decimal" min="0" step="any" value="${est || ''}"></label>
        <label class="field"><span>Total time (minutes)</span>
          <input name="minutes" type="number" inputmode="decimal" min="0" step="any" value="${Math.round((elapsed / 60) * 10) / 10}"></label>
      </div>
      <p class="muted small">Distance is an estimate. Use the treadmill's display if it shows one.</p>
      <label class="field"><span>Date</span>
        <input name="date" type="date" value="${esc(s.date)}" max="${dateKey()}"></label>
      <label class="field inline"><span>Count day ${s.run.day} as done</span>
        <span class="switch"><input type="checkbox" name="done" ${!result || result.finished || result.workDone >= 0.5 || s.run.done ? 'checked' : ''}><span></span></span></label>`,
    buttons: [{ label: 'Save run', value: 'save', cls: 'primary' }, { label: 'Skip', value: null }],
  });
  if (value !== 'save') return;
  const fresh = saveRun(s, {
    distance: Math.round(num(form.distance) * 100) / 100,
    duration: Math.round(num(form.minutes) * 60),
    date: form.date && form.date <= dateKey() ? form.date : s.date,
    done: form.done === 'on',
    mileTime: isTrial ? parsePace(form.mile) || 0 : 0,
  });
  toast(fresh.run.done ? `Day ${fresh.run.day} done 🏃` : `Run saved. Day ${fresh.run.day} is NOT marked done.`, 4500);
}

// Record a run for a program day: the Walks & runs entry (one per date) and the day's status.
function saveRun(s, { distance, duration, date, done, mileTime }) {
  const plan = get('plans', s.planId);
  const linked = s.run.activityId ? get('activities', s.run.activityId) : null;
  let activityId = linked && linked.date === s.date ? linked.id : null;
  if (distance || duration) {
    const a = upsert('activities', {
      ...(activityId ? { id: activityId } : {}),
      type: 'Run', date, distance, duration, notes: `${plan.name} · Day ${s.run.day}`,
    });
    activityId = a.id;
  }
  const fresh = get('sessions', s.id);
  fresh.date = date;
  fresh.run = { ...fresh.run, done, activityId, mileTime: mileTime || 0 };
  return upsert('sessions', fresh);
}

// The guided workout ended: save it straight away (so it counts even if the log sheet is
// closed, or iOS closes the app), then show the sheet to adjust the details.
function workoutEnded(sessionId, result) {
  const s = get('sessions', sessionId);
  if (!s) return;
  const plan = get('plans', s.planId);
  const day = dayAt(plan, s.run.day) || { type: 'rest' };
  const segs = segmentsFor(plan, day);
  const done = result.finished || result.workDone >= 0.5 || s.run.done;
  if (done || result.elapsed >= 60) {
    saveRun(s, {
      distance: estimateDistance(segs, result.trialSecs || 0, plan.paceUnit || 'mi'),
      duration: result.elapsed,
      date: s.date,
      done,
      mileTime: day.type === 'trial' ? result.trialSecs : 0,
    });
    if (done) toast(`Day ${s.run.day} saved as done ✓`, 3000);
  }
  return logRunSheet(get('sessions', sessionId), result);
}

// ---- guided workout that survives iOS closing the app ----------------------------------------

const ACTIVE = 'fittrack:activeRun';

function runGuided(s, resume) {
  const plan = get('plans', s.planId);
  const n = runDay(s, plan);
  const day = dayAt(plan, n);
  const profile = localStorage.getItem('fittrack:current');
  runIntervals({
    title: `Day ${n} · ${describeDay(day)}`,
    segments: segmentsFor(plan, day),
    unit: plan.paceUnit || 'mi',
    say,
    resume,
    onState: (st) => {
      try {
        if (st) localStorage.setItem(ACTIVE, JSON.stringify({ profile, sessionId: s.id, ...st }));
        else localStorage.removeItem(ACTIVE);
      } catch { /* storage full: carry on without resume */ }
    },
    onExit: (result) => workoutEnded(s.id, result),
  });
}

// On app start: if a guided workout was running when the app closed, pick it up again. The clock
// keeps counting, so if it would already have finished, it ends (and is saved) right away.
export function resumeActiveRun() {
  let a = null;
  try { a = JSON.parse(localStorage.getItem(ACTIVE)); } catch { /* ignore */ }
  if (!a) return;
  if (a.profile !== localStorage.getItem('fittrack:current') || !getState()) return; // not this profile (or none loaded)
  const s = get('sessions', a.sessionId);
  if (!s || !s.run || s.run.done) {
    localStorage.removeItem(ACTIVE);
    return;
  }
  location.hash = `#/workout/${s.id}`;
  runGuided(s, a);
  toast('Picked up your workout where it left off. Tap the screen to turn the voice back on.', 5000);
  document.getElementById('overlay').addEventListener('click', () => unlockAudio(), { once: true });
}

export const runActions = {
  startRun({ el }) {
    unlockAudio();
    runGuided(get('sessions', el.dataset.id));
    return false;
  },
  logRunManual({ el }) { return logRunSheet(get('sessions', el.dataset.id), null); },

  // Start the next workout now; rest days before it are marked skipped.
  runDoNow({ el }) {
    // On the program screen, save edits first so the run uses what's on screen.
    if (location.hash.startsWith('#/run-plan/') && editView.isDirty() && !editView.commit()) return false;
    const s = skipRestsTo(get('plans', el.dataset.plan), dateKey());
    if (s) location.hash = `#/workout/${s.id}`;
    return false;
  },

  async runRestartPlan({ el }) {
    const plan = get('plans', el.dataset.plan);
    if (!(await confirmSheet('Restart the program?', `Day 1 of "${plan.name}" becomes today. Runs you logged stay in Walks & runs.`, 'Restart'))) return;
    plan.cycle = uid();
    plan.startDate = dateKey();
    plan.active = true;
    upsert('plans', plan);
    toast('Program restarted: day 1 is today');
  },

};

// Today / Plans helpers -----------------------------------------------------------------------

// Where a run program is today: { state: 'before'|'workout'|'rest'|'finished', n, day }
export function programStatus(plan, key = dateKey()) {
  const st = progressOf(plan, key);
  if (st.finished) return { state: 'finished', n: plan.program.length, st };
  if (!st.started && plan.startDate > key) return { state: 'before', n: 0, st };
  return { state: st.nextType === 'rest' ? 'rest' : 'workout', n: st.next, day: dayAt(plan, st.next), st };
}

export function bestMile(plan) {
  const times = list('sessions').filter((s) => s.planId === plan.id && s.run?.mileTime).map((s) => s.run.mileTime);
  return times.length ? Math.min(...times) : 0;
}
