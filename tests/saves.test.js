// Checks that answers go to the right day and are never lost. Runs the real page against a pretend database, with made-up answers.
// In a folder outside this repo: npm install jsdom, then NODE_PATH=<that folder>/node_modules node tests/saves.test.js [path to index.html]
process.env.TZ = process.env.TZ || 'America/Chicago';
const fs = require('fs'), path = require('path'), { JSDOM } = require('jsdom');
const html = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const ext = { type: 'extreme_text', high_at: 9, low_at: 2, prompt: 'Why?' };
const base = { min_value: null, max_value: null, options: null, default_value: null, branch: null, help_text: null, morning_label: null, in_morning: false, in_evening: true, active: true, created_at: '2026-08-19T12:00:00Z' };
const QS = [
  { id: 'q1', key: 'enjoyment', section: 'outcomes', input_type: 'slider', min_value: 0, max_value: 10, branch: ext, in_morning: true },
  { id: 'q2', key: 'energy', section: 'outcomes', input_type: 'slider', min_value: 0, max_value: 10, in_morning: true },
  { id: 'q3', key: 'caffeine_mg', section: 'behaviors', input_type: 'number', default_value: 0, branch: { type: 'number_presets', values: [0, 100, 200] }, in_morning: true },
  { id: 'q4', key: 'supplement_stack', section: 'defaults', input_type: 'toggle', default_value: true, branch: { type: 'stack_list' }, options: { stack: [{ name: 'New item', type: 'supplement' }] } },
  { id: 'q5', key: 'junk_food', section: 'defaults', input_type: 'toggle', default_value: false },
  { id: 'q6', key: 'added_later', section: 'defaults', input_type: 'toggle', default_value: false, created_at: '2026-12-01T18:00:00Z' },
].map((q, i) => Object.assign({}, base, { label: q.key, sort_order: i * 10 }, q));
const KEY = { daily_entries: ['entry_date'], morning_entries: ['entry_date'], daily_answers: ['entry_date', 'question_id'], morning_answers: ['entry_date', 'question_id'] };

// opts: at (local start time), tab, db (rows by table), drafts (localStorage), signedIn
async function open(opts){
  const db = Object.assign({ survey_questions: QS, daily_entries: [], daily_answers: [], morning_entries: [], morning_answers: [], attributions: [], monthly_reflections: [], pings: [], hypotheses: [] }, JSON.parse(JSON.stringify(opts.db || {})));
  const p = { db, fail: null, delay: null, shift: Date.parse(opts.at) - Date.now() };
  const from = table => {
    const f = []; let op = 'select', body = null, one = false; const o = {};
    o.select = () => o; o.order = () => o;
    o.eq = (k, v) => { f.push(r => r[k] === v); return o; }; o.in = (k, v) => { f.push(r => v.includes(r[k])); return o; };
    o.maybeSingle = () => { one = true; return o; };
    ['upsert', 'insert', 'update'].forEach(m => o[m] = b => { op = m; body = JSON.parse(JSON.stringify(b)); return o; });
    o.delete = () => { op = 'delete'; return o; };
    o.then = (ok, no) => (async () => {
      const what = { table, op, body }; await sleep((p.delay && p.delay(what)) || 1);
      if(p.fail && p.fail(what)) return { data: null, error: { message: 'Load failed' } };
      const rows = db[table] || (db[table] = []), hit = r => f.every(x => x(r));
      if(op === 'select'){ const d = JSON.parse(JSON.stringify(p.anon ? [] : rows.filter(hit))); return { data: one ? d[0] || null : d, error: null }; }
      if(op === 'delete') db[table] = rows.filter(r => !hit(r));
      if(op === 'insert') rows.push(...[].concat(body));
      if(op === 'upsert') [].concat(body).forEach(b => { const i = rows.findIndex(r => KEY[table].every(k => r[k] === b[k])); if(i < 0) rows.push(b); else Object.assign(rows[i], b); });
      return { data: null, error: null };
    })().then(ok, no);
    return o;
  };
  const sb = { from, rpc: async f => (opts.rpc && opts.rpc[f]) ? { data: opts.rpc[f], error: null } : { data: null, error: { code: 'PGRST202' } }, auth: { getSession: async () => ({ data: { session: {} } }), onAuthStateChange(){}, signOut(){} } };
  const dom = new JSDOM(html.replace(/<script src=[^>]*><\/script>/, ''), { runScripts: 'dangerously', url: 'https://example.com/#' + (opts.tab || 'evening'), beforeParse(w){
    const D = w.Date; w.Date = class extends D { constructor(...a){ if(a.length) super(...a); else super(D.now() + p.shift); } static now(){ return D.now() + p.shift; } };
    w.supabase = { createClient: () => sb }; w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {}; w.matchMedia = () => ({ matches: true });
    Object.entries(opts.drafts || {}).forEach(([k, v]) => w.localStorage.setItem('lt_draft_v1_' + k, JSON.stringify(v)));
  } });
  const w = dom.window, d = w.document; p.w = w; p.d = d;
  p.q = s => d.querySelector(s);
  p.set = (s, v) => { const e = p.q(s); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); };
  p.rate = (k, v) => p.set('[data-k="' + k + '"][data-c="slider"]', String(v));
  p.tap = s => p.q(s).click();
  p.save = async () => { p.tap('#save, #msave'); await sleep(60); };
  p.wake = async () => { d.dispatchEvent(new w.Event('visibilitychange')); await sleep(60); };
  p.clock = t => { p.shift = Date.parse(t) - Date.now(); };
  p.val = (t, day, id) => (db[t].find(r => r.entry_date === day && r.question_id === id) || {}).value;
  p.touched = (t, day, id) => (db[t].find(r => r.entry_date === day && r.question_id === id) || {}).touched;
  await sleep(60); return p;
}
const ans = (day, o, touched = true) => Object.entries(o).map(([question_id, value]) => ({ entry_date: day, question_id, value, touched }));
const tests = [], test = (n, f) => tests.push([n, f]);
const eq = (a, b, m) => { if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error((m || '') + ' expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); };

test('page left open overnight does not save last night over the new day', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' });
  p.rate('enjoyment', 7); p.rate('energy', 6); await p.save();
  p.clock('2026-12-11T21:00:00'); await p.wake();
  if(p.q('#v_enjoyment')) eq(p.q('#v_enjoyment').textContent, '–', 'new day starts blank:');
  p.rate('energy', 3); await p.save();
  eq(p.val('daily_answers', '2026-12-10', 'q1'), 7); eq(p.val('daily_answers', '2026-12-11', 'q1'), undefined, 'yesterday copied into today:'); eq(p.val('daily_answers', '2026-12-11', 'q2'), 3);
});
test('a survey started before 4 AM and saved after it stays on the day it was started for', async () => {
  const p = await open({ at: '2026-12-11T03:58:00' });
  p.rate('enjoyment', 8); p.clock('2026-12-11T04:03:00'); await p.save();
  eq(p.val('daily_answers', '2026-12-10', 'q1'), 8); eq(p.db.daily_entries.map(e => e.entry_date), ['2026-12-10']);
});
test('saving from a page that was open while the watch finished the check-in keeps the watch answers', async () => {
  const p = await open({ at: '2026-12-10T08:00:00', tab: 'morning' }), day = '2026-12-10';
  p.db.morning_entries.push({ entry_date: day, submitted_at: '2026-12-10T14:05:00Z' }); p.db.morning_answers.push(...ans(day, { q1: 6, q2: 5, q3: 100 }));
  p.clock('2026-12-10T08:10:00'); p.rate('enjoyment', 7); await p.save();
  eq([p.val('morning_answers', day, 'q1'), p.val('morning_answers', day, 'q2'), p.val('morning_answers', day, 'q3')], [7, 5, 100]);
});
test('coming back to the page after the watch check-in shows it as saved', async () => {
  const p = await open({ at: '2026-12-10T08:00:00', tab: 'morning' }), day = '2026-12-10';
  p.db.morning_entries.push({ entry_date: day, submitted_at: '2026-12-10T14:05:00Z' }); p.db.morning_answers.push(...ans(day, { q1: 6, q2: 5, q3: 100 }));
  await p.wake(); eq(p.q('#v_enjoyment').textContent, '6'); eq(p.q('#msave').textContent, 'Update morning');
});
test('an older draft on this phone does not hide or erase answers saved later elsewhere', async () => {
  const day = '2026-12-10', p = await open({ at: '2026-12-10T09:00:00', tab: 'morning', drafts: { ['mo_' + day]: { a: { enjoyment: 4 }, t: ['enjoyment'], at: Date.parse('2026-12-10T14:00:00Z') } },
    db: { morning_entries: [{ entry_date: day, submitted_at: '2026-12-10T14:05:00Z' }], morning_answers: ans(day, { q1: 6, q2: 5, q3: 100 }) } });
  eq([p.q('#v_enjoyment').textContent, p.q('#v_energy').textContent], ['6', '5']); await p.save();
  eq([p.val('morning_answers', day, 'q1'), p.val('morning_answers', day, 'q2')], [6, 5]);
});
test('a newer draft still wins, and so does clearing an answer in it', async () => {
  const day = '2026-12-10', p = await open({ at: '2026-12-10T21:30:00', drafts: { ['ev_' + day]: { a: { enjoyment: 4 }, t: ['enjoyment'], l: ['enjoyment', 'energy'], b: {}, n: 'draft note', at: Date.parse('2026-12-11T03:20:00Z') } },
    db: { daily_entries: [{ entry_date: day, note: 'old', submitted_at: '2026-12-11T03:00:00Z' }], daily_answers: ans(day, { q1: 6, q2: 5 }) } });
  eq([p.q('#v_enjoyment').textContent, p.q('#v_energy').textContent, p.q('#note').value], ['4', '–', 'draft note']);
});
test('an update that fails halfway is still there after reopening', async () => {
  const day = '2026-12-10', db = { daily_entries: [{ entry_date: day, note: null, submitted_at: '2026-12-11T02:00:00Z' }], daily_answers: ans(day, { q1: 6, q2: 5 }) };
  const p = await open({ at: '2026-12-10T21:00:00', db }); p.rate('energy', 9); p.fail = x => x.table === 'daily_answers' && x.op === 'upsert'; await p.save();
  const p2 = await open({ at: '2026-12-10T21:05:00', db: p.db, drafts: { ['ev_' + day]: JSON.parse(p.w.localStorage.getItem('lt_draft_v1_ev_' + day)) } });
  eq(p2.q('#v_energy').textContent, '9');
});
test('a preset nobody tapped stays marked untouched when the day is updated', async () => {
  const day = '2026-12-10', p = await open({ at: '2026-12-10T21:00:00', db: { daily_entries: [{ entry_date: day, note: null, submitted_at: '2026-12-11T02:00:00Z' }], daily_answers: ans(day, { q1: 6 }).concat(ans(day, { q5: false }, false)) } });
  p.set('#note', 'x'); await p.save();
  eq([p.touched('daily_answers', day, 'q5'), p.touched('daily_answers', day, 'q1')], [false, true]);
});
test('tapping fast through days never shows one day under another', async () => {
  const p = await open({ at: '2026-12-10T21:00:00', db: { daily_entries: ['2026-12-08', '2026-12-09'].map(entry_date => ({ entry_date, submitted_at: entry_date + 'T03:00:00Z' })), daily_answers: ans('2026-12-09', { q1: 9 }).concat(ans('2026-12-08', { q1: 1 })) } });
  let n = 0; p.delay = () => ++n <= 6 ? 80 : 1;   // the first day asked for answers last
  p.tap('#dprev'); p.tap('#dprev'); await sleep(200);
  eq([p.q('#dpick').value, p.q('#v_enjoyment').textContent], ['2026-12-08', '1']);
});
test('a tap while the next day is loading goes to the day on screen', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }); p.delay = () => 60;
  p.tap('#dprev'); p.rate('enjoyment', 3); await sleep(150);
  eq([p.w.localStorage.getItem('lt_draft_v1_ev_2026-12-09'), !!p.w.localStorage.getItem('lt_draft_v1_ev_2026-12-10')], [null, true]);
});
test('an answer changed while the save is sending is kept as a draft', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }); p.rate('enjoyment', 5);
  p.delay = x => x.table === 'daily_answers' && x.op === 'upsert' ? 60 : 1; p.tap('#save'); await sleep(40); p.rate('enjoyment', 8); await sleep(120);
  const saved = p.val('daily_answers', '2026-12-10', 'q1'), dr = JSON.parse(p.w.localStorage.getItem('lt_draft_v1_ev_2026-12-10') || '{"a":{}}');
  eq([saved, dr.a.enjoyment], [5, 8]);
});
test('if the reason for an extreme day does not save, it says so and keeps the text', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }); p.rate('enjoyment', 10); p.set('[data-bk="enjoyment"]', 'made up reason');
  p.fail = x => x.table === 'attributions' && x.op === 'insert'; await p.save();
  eq([p.q('#toast').textContent, JSON.parse(p.w.localStorage.getItem('lt_draft_v1_ev_2026-12-10') || '{"b":{}}').b.enjoyment], ['Load failed', 'made up reason']);
});
test('the monthly reflection survives the evening save', async () => {
  const p = await open({ at: '2027-01-02T21:00:00' }); p.set('#mr_s', '7'); p.set('#mr_went', 'made up text');
  p.rate('enjoyment', 5); await p.save(); eq([p.q('#mr_went').value, p.q('#mr_v').textContent], ['made up text', '7']);
  p.tap('#mr_save'); await sleep(40); eq([p.db.monthly_reflections.length, p.db.monthly_reflections[0].score, p.w.localStorage.getItem('lt_draft_v1_mr_2027-01-01')], [1, 7, null]);
});
test('changing the stack answer on a past day keeps that day\'s own stack', async () => {
  const old = [{ name: 'Old item', type: 'supplement' }], day = '2026-12-05', p = await open({ at: '2026-12-10T21:00:00', db: { daily_entries: [{ entry_date: day, submitted_at: '2026-12-06T03:00:00Z' }], daily_answers: ans(day, { q4: { taken: true, stack: old } }) } });
  p.set('#dpick', day); p.q('#dpick').onchange(); await sleep(60); p.tap('[data-k="supplement_stack"][data-v="0"]'); await p.save();
  eq(p.val('daily_answers', day, 'q4').stack, old);
});
test('a question added later is not answered on an older day', async () => {
  const day = '2026-11-20', p = await open({ at: '2026-12-10T21:00:00', db: { daily_entries: [{ entry_date: day, submitted_at: '2026-11-21T03:00:00Z' }], daily_answers: ans(day, { q1: 6 }) } });
  p.set('#dpick', day); p.q('#dpick').onchange(); await sleep(60); p.set('#note', 'x'); await p.save();
  eq(p.val('daily_answers', day, 'q6'), undefined); eq(p.val('daily_answers', day, 'q5'), false);
});
test('an emptied number box does not save the number that was erased', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }); p.set('[data-c="num"]', '250'); p.set('[data-c="num"]', ''); await p.save();
  eq([p.val('daily_answers', '2026-12-10', 'q3'), p.touched('daily_answers', '2026-12-10', 'q3')], [0, false]);
});
test('moving the mouse over a scale without pressing sets nothing', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }), r = p.q('[data-rail="energy"]');
  r.getBoundingClientRect = () => ({ left: 0, width: 110 });
  const m = (t, x, buttons) => r.dispatchEvent(Object.assign(new p.w.MouseEvent(t, { bubbles: true, clientX: x, buttons })));
  m('pointerdown', 50, 1); m('pointermove', 90, 0); eq(p.q('#v_energy').textContent, '–');
  m('pointerdown', 50, 1); m('pointermove', 90, 1); m('pointerup', 90, 0); eq(p.q('#v_energy').textContent, '9');
});
test('today\'s suggestion timer stays off past days', async () => {
  const day = '2026-12-10', p = await open({ at: '2026-12-10T09:00:00', tab: 'morning', db: { morning_entries: [{ entry_date: day, submitted_at: '2026-12-10T14:00:00Z' }] },
    rpc: { lab_now: { opt: [], past: [], bells: [] }, today_pick: { day, title: 'Made up', choice: 'do', ends_at: '2026-12-10T23:00:00Z', minutes: 30 } } });
  eq(p.q('#todo').textContent.includes('Made up'), true); p.tap('#dprev'); await sleep(60); p.w.eval('paintTop()'); eq(p.q('#todo').textContent, '');
});
test('a lapsed sign-in shows "could not load", not an empty survey', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }); p.anon = true; p.tap('#dprev'); await sleep(60);
  eq(!!p.q('#retry'), true); p.anon = false; p.tap('#retry'); await sleep(60); eq(p.q('#dpick').value, '2026-12-09');
});
test('a plain day: first save, then an update', async () => {
  const p = await open({ at: '2026-12-10T21:00:00' }), day = '2026-12-10'; p.rate('enjoyment', 9); p.set('[data-bk="enjoyment"]', 'made up'); p.tap('[data-amt="caffeine_mg"][data-v="100"]'); await p.save();
  eq([p.val('daily_answers', day, 'q1'), p.val('daily_answers', day, 'q3'), p.val('daily_answers', day, 'q4').taken, p.touched('daily_answers', day, 'q4'), p.val('daily_answers', day, 'q2')], [9, 100, true, false, undefined]);
  eq([p.db.attributions.length, p.w.localStorage.length, p.q('#save').textContent], [1, 0, 'Update']);
  p.rate('enjoyment', 5); await p.save(); eq([p.val('daily_answers', day, 'q1'), p.db.attributions.length], [5, 0]);
});

(async () => {
  let bad = 0;
  for(const [n, f] of tests){ try{ await f(); console.log('PASS ' + n); }catch(e){ bad++; console.log('FAIL ' + n + ':', e.message); } }
  console.log(bad ? bad + ' of ' + tests.length + ' FAILED' : 'ALL ' + tests.length + ' PASSED'); process.exit(bad ? 1 : 0);
})();
