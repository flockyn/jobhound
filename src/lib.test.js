const test = require('node:test');
const assert = require('node:assert');
const L = require('./lib.js');

const job = (n, extra = {}) => ({ n, title: `Designer ${n}`, company: `Co <${n}>`, score: 90 - n, reason: 'fits', route: n % 2 ? 'email' : 'form', source: 'wwr', source_url: `https://w.test/${n}`, ...extra });

test('digest text: numbered lines with title, company, score, reason, route and source link, escaped', () => {
  const t = L.digestText({ digest_id: '7', jobs: [job(2), job(1)] });
  assert.ok(t.startsWith('🗂 <b>Batch 7</b> · 2 jobs\nTick the ones to apply to, then tap Apply.'), t);
  assert.ok(t.includes('<b>1. Designer 1</b>\n🏢 Co &lt;1&gt; · ⭐ 89\n💬 fits\n📧 Email · 🔗 <a href="https://w.test/1">We Work Remotely</a>'), t);
  assert.ok(t.includes('<b>2. Designer 2</b>\n🏢 Co &lt;2&gt; · ⭐ 88\n💬 fits\n📝 Form · 🔗 <a href="https://w.test/2">We Work Remotely</a>'), t);
  assert.ok(L.digestText({ digest_id: 7, jobs: [job(1)], state: 'applying', ticked: 1, skipped: 0 }).startsWith('🗂 <b>Batch 7</b> · applying to 1, skipped 0'));
  assert.ok(L.digestText({ digest_id: 7, jobs: [job(1)], state: 'skipped' }).startsWith('🗂 <b>Batch 7</b> · skipped all 1'));
  assert.ok(t.indexOf('1. ') < t.indexOf('2. '));
  assert.ok(L.digestText({ digest_id: 7, jobs: Array.from({ length: 10 }, (_, i) => job(i + 1, { title: 'x'.repeat(500), reason: 'y'.repeat(500) })) }).length < 4096);
});

test('digest keyboard: 1-10 in two rows, ticks shown, then Apply selected and Skip all', () => {
  const rows = L.digestKeyboard('7', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [3, 10]);
  assert.deepStrictEqual(rows.map((r) => r.map((b) => b.text)), [
    ['1', '2', '✅ 3', '4', '5'], ['6', '7', '8', '9', '✅ 10'], ['Apply selected (2)', 'Skip all']]);
  assert.strictEqual(rows[0][2].data, 't:7:3');
  assert.strictEqual(L.digestKeyboard('7', [1, 2], [])[1][0].text, 'Apply selected');
  assert.strictEqual(L.digestKeyboard('7', [1, 2], [2])[1][0].text, 'Apply selected (1)');
  assert.deepStrictEqual(rows[2].map((b) => b.data), ['a:7', 's:7']);
  const k = L.replyMarkup(rows);
  assert.deepStrictEqual(k.inline_keyboard[0][0], { text: '1', callback_data: 't:7:1' });
  assert.strictEqual(k.inline_keyboard.length, 3);
});

test('callback data parses; unknown is ignored', () => {
  assert.deepStrictEqual(L.parseCallback('t:12:3'), { kind: 'tick', digest_id: '12', number: 3 });
  assert.deepStrictEqual(L.parseCallback('a:12'), { kind: 'apply', digest_id: '12' });
  assert.deepStrictEqual(L.parseCallback('s:12'), { kind: 'skip', digest_id: '12' });
  assert.deepStrictEqual(L.parseCallback('ja:55'), { kind: 'filled', job_id: '55', outcome: 'applied' });
  assert.deepStrictEqual(L.parseCallback('jf:55'), { kind: 'filled', job_id: '55', outcome: 'failed' });
  assert.strictEqual(L.parseCallback('x').kind, 'ignore');
  assert.strictEqual(L.parseCallback('t:1:2; drop').kind, 'ignore');
});

test('taps: the one update a webhook call carries, from the owner chat only', () => {
  const tick = { update_id: 10, callback_query: { id: 'q1', data: 't:1:2', message: { message_id: 5, chat: { id: 424242 } } } };
  assert.deepStrictEqual(L.readTaps([tick], '424242'), [{ update_id: 10, query_id: 'q1', chat_id: '424242', message_id: 5, kind: 'tick', digest_id: '1', number: 2 }]);
  assert.deepStrictEqual(L.readTaps([{ update_id: 11, callback_query: { id: 'q2', data: 'a:1', message: { message_id: 5, chat: { id: 999 } } } }], '424242'), []);
  assert.deepStrictEqual(L.readTaps([{ update_id: 12, message: { text: 'hi', chat: { id: 424242 } } }], '424242'), []);
  assert.deepStrictEqual(L.readTaps([{ update_id: 13, message: { message_id: 6, text: '/status@jobhound_bot', chat: { id: 424242 } } }], '424242'),
    [{ update_id: 13, kind: 'status', chat_id: '424242', message_id: 6 }]);
  assert.deepStrictEqual(L.readTaps([undefined], '424242'), []);
  // No offset to keep: Telegram pushes each update once.
  assert.strictEqual(L.nextOffset, undefined);
});

test('prepare: covered, uncovered, errors', () => {
  const ok = { cover: 'Hi', answers: [{ question: 'Years of Figma?', answer: '6' }], uncovered: [] };
  const res = (p, extra = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(p) }], ...extra });
  assert.deepStrictEqual(L.readPrepared(res(ok)), { prepared: ok });
  assert.strictEqual(L.checkPrepared(ok), null);
  const un = L.readPrepared(res({ ...ok, uncovered: ['Salary in EUR?', 'Visa?'] }));
  assert.strictEqual(un.failed, undefined);
  assert.deepStrictEqual(un.prepared.uncovered, ['Salary in EUR?', 'Visa?']);
  assert.strictEqual(L.checkPrepared(un.prepared), 'uncovered: Salary in EUR?; Visa?');
  assert.strictEqual(L.checkPrepared({ ...ok, cover: '' }), 'prepare wrote no cover paragraph');
  assert.strictEqual(L.checkPrepared(null), 'not prepared');
  assert.match(L.readPrepared({ error: { message: 'boom' } }).failed, /^prepare failed: boom/);
  assert.strictEqual(L.readPrepared(res(ok, { stop_reason: 'refusal' })).failed, 'prepare refused by the model');
  assert.strictEqual(L.readPrepared({ content: [{ type: 'text', text: 'nope' }] }).failed, 'prepare answered no JSON');
  const r = L.prepareRequest({ title: 'T', company: 'C', route: 'email', route_target: 'a@b', description: 'D' }, 'SHEET', 'PROMPT', '2026-11-18 (Wednesday)');
  assert.match(r.messages[0].content, /^Today: 2026-11-18 \(Wednesday\)\n\n<answer_sheet>/);
  assert.strictEqual(r.model, 'claude-sonnet-5-5');
  assert.strictEqual(r.system, 'PROMPT');
  assert.match(r.messages[0].content, /<answer_sheet>\nSHEET\n<\/answer_sheet>/);
  assert.strictEqual(r.output_config.format.type, 'json_schema');
});

test('template: Subject line, placeholders filled', () => {
  const b = (s) => Buffer.from(s).toString('base64url');
  const draft = { message: { payload: { mimeType: 'multipart/alternative', parts: [
    { mimeType: 'text/plain', body: { data: b('Subject: Application: {{title}} at {{ company }}\r\n\r\nHello {{company}},\r\n\r\n{{cover_note}}\r\n\r\nSam') } },
    { mimeType: 'text/html', body: { data: b('<p>x</p>') } }] } } };
  assert.deepStrictEqual(L.fillTemplate(draft, { title: 'Designer', company: 'Acme' }, 'My cover.'), {
    subject: 'Application: Designer at Acme', body: 'Hello Acme,\n\nMy cover.\n\nSam', html: null });
  const noSubject = { message: { payload: { mimeType: 'text/plain', body: { data: b('Hello') } } } };
  assert.strictEqual(L.fillTemplate(noSubject, {}, '').problem, 'template draft has no Subject line');
});

test('prepare, OpenAI-compatible: request, answers, errors', () => {
  const ok = { cover: 'Hi', answers: [{ question: 'Years of Figma?', answer: '4' }], uncovered: [] };
  const job = { title: 'T', company: 'C', route: 'form', route_target: 'https://f', description: 'D' };
  const r = L.prepareRequest(job, 'SHEET', 'PROMPT', '2026-11-18 (Wednesday)', { provider: 'openai-compatible', model: 'gpt-x' });
  assert.strictEqual(r.model, 'gpt-x');
  assert.deepStrictEqual(r.messages.map((m) => m.role), ['system', 'user']);
  assert.strictEqual(r.messages[0].content, 'PROMPT');
  assert.match(r.messages[1].content, /^Today: 2026-11-18 \(Wednesday\)\n\n<answer_sheet>\nSHEET\n<\/answer_sheet>/);
  assert.strictEqual(r.response_format.type, 'json_schema');
  assert.strictEqual(r.response_format.json_schema.strict, true);
  assert.strictEqual(r.system, undefined);
  const res = (content, extra = {}) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content }, ...extra }] });
  assert.deepStrictEqual(L.readPrepared(res(JSON.stringify(ok))), { prepared: ok });
  // A model that wraps its JSON in a code fence or a sentence still counts.
  assert.deepStrictEqual(L.readPrepared(res('```json\n' + JSON.stringify(ok) + '\n```')), { prepared: ok });
  assert.strictEqual(L.readPrepared(res('nope')).failed, 'prepare answered no JSON');
  assert.strictEqual(L.readPrepared(res(null, { message: { refusal: 'no' } })).failed, 'prepare refused by the model');
  assert.strictEqual(L.readPrepared(res(JSON.stringify(ok), { finish_reason: 'length' })).failed, 'prepare cut off at the token limit');
  assert.match(L.readPrepared({ error: { message: 'Invalid API key' } }).failed, /^prepare failed: Invalid API key/);
  // Anthropic stays the default, with the model given.
  assert.strictEqual(L.prepareRequest(job, 'S', 'P', 'd', { model: 'claude-x' }).model, 'claude-x');
});

test('to-fill: one message per Apply, answers as code, split past 4096 with whole lines', () => {
  const p = { cover: 'Cover & more', answers: [{ question: 'Rate?', answer: '<50 USD/h>' }], uncovered: [] };
  const one = L.fillMessages('3', [{ job_id: 9, n: 4, title: 'B', company: 'C', route_target: 'https://f.test/4', prepared: p }, { job_id: 8, n: 2, title: 'A', company: 'C', route_target: 'https://f.test/2', prepared: p }]);
  assert.strictEqual(one.length, 1);
  assert.ok(one[0].startsWith('📝 <b>Batch 3</b> · 2 to fill\nTap a grey block to copy it, then mark each job below.'), one[0]);
  assert.ok(one[0].indexOf('<b>2. A</b> — C') < one[0].indexOf('<b>4. B</b> — C'));
  assert.ok(one[0].includes('<b>2. A</b> — C\n🔗 <a href="https://f.test/2">Open the form</a>\n\n<i>Cover</i>\n<code>Cover &amp; more</code>\n\n<i>Rate?</i>\n<code>&lt;50 USD/h&gt;</code>'), one[0]);
  const big = { cover: 'c'.repeat(2500), answers: [{ question: 'Q', answer: 'a'.repeat(5000) }], uncovered: [] };
  const many = L.fillMessages('3', [1, 2, 3].map((n) => ({ job_id: n, n, title: 'T', company: 'C', route_target: 'u', prepared: big })));
  assert.ok(many.length >= 4);
  for (const m of many) {
    assert.ok(m.length <= 4096, `chunk ${m.length}`);
    assert.strictEqual((m.match(/<code>/g) || []).length, (m.match(/<\/code>/g) || []).length);
  }
  assert.strictEqual(many.join('').match(/<code>[^<]*<\/code>/g).join('').replace(/<\/?code>/g, '').replace(/[^a]/g, '').length, 15000);
});

test('fill keyboard: Applied/Failed per job, marks once set', () => {
  const rows = L.fillKeyboard([{ job_id: 5, n: 3, status: 'approved' }, { job_id: 6, n: 1, status: 'applied' }, { job_id: 7, n: 8, status: 'failed' }]);
  assert.deepStrictEqual(rows, [
    [{ text: '✅ 1. applied', data: 'x' }],
    [{ text: '3. Applied', data: 'ja:5' }, { text: '3. Failed', data: 'jf:5' }],
    [{ text: '❌ 8. failed', data: 'x' }]]);
});

test('apply report: sent, to fill, failed with reasons', () => {
  const t = L.applyReport('4', [
    { n: 2, title: 'A', company: 'X', status: 'applied' },
    { n: 1, title: 'B', company: 'Y', status: 'approved' },
    { n: 3, title: 'C', company: 'Z', status: 'failed', status_reason: 'uncovered: Visa?' }]);
  assert.strictEqual(t, [
    '🗂 <b>Batch 4</b> · 1 sent · 1 to fill · 1 failed',
    '',
    '📧 <b>Sent</b>',
    '• 2. A — X',
    '',
    '📝 <b>To fill</b> (see the message below)',
    '• 1. B — Y',
    '',
    '❌ <b>Failed</b>',
    '• 3. C — Z',
    '   uncovered: Visa?',
  ].join('\n'));
  assert.strictEqual(L.applyReport('4', [{ n: 1, title: 'A', company: 'X', status: 'applied' }]), '🗂 <b>Batch 4</b> · 1 sent\n\n📧 <b>Sent</b>\n• 1. A — X');
});

const b64 = (s) => Buffer.from(s).toString('base64url');
const gmailDraft = (parts) => ({ message: { payload: { mimeType: 'multipart/alternative', parts } } });
const ANSWERS = [{ question: 'Years of Figma?', answer: '6' }, { question: 'Rate', answer: '40 USD/h <net>' }];

test('template HTML: Subject line gone, bold kept, values escaped, cover as paragraphs, answers as a list', () => {
  const draft = gmailDraft([
    { mimeType: 'text/plain', body: { data: b64('Subject: {{title}} at {{company}}\r\n\r\nHi {{company}},\r\n\r\n{{cover_note}}\r\n\r\n{{answers}}\r\n\r\n*Sam Lee*\r\n') } },
    { mimeType: 'text/html', body: { data: b64('<div dir="ltr">Subject: {{title}} at {{company}}<div><br></div><div>Hi {{company}},</div><div><br></div><div>{{cover_note}}</div><div>{{answers}}</div><div><br></div><div><b>Sam Lee</b></div></div>') } }]);
  const t = L.fillTemplate(draft, { title: 'UX & UI designer', company: 'A<B>' }, 'Para one\nline two.\n\nPara two.', ANSWERS);
  assert.strictEqual(t.subject, 'UX & UI designer at A<B>');
  assert.strictEqual(t.html, '<div dir="ltr"><div>Hi A&lt;B&gt;,</div><div><br></div><div>Para one<br>line two.<br><br>Para two.</div>' +
    '<div>Quick answers to your questions:<br>- Years of Figma: 6<br>- Rate: 40 USD/h &lt;net&gt;</div><div><br></div><div><b>Sam Lee</b></div></div>');
  assert.strictEqual(t.body, 'Hi A<B>,\n\nPara one\nline two.\n\nPara two.\n\nQuick answers to your questions:\n- Years of Figma: 6\n- Rate: 40 USD/h <net>\n\n*Sam Lee*\n');
});

test('template HTML: Subject in its own element, and an HTML-only draft', () => {
  const d = L.dropSubjectHtml('<p>Subject: Hello &amp; welcome</p><p></p><p>Body</p>');
  assert.deepStrictEqual(d, { subject: 'Hello & welcome', html: '<p>Body</p>' });
  const t = L.fillTemplate(gmailDraft([{ mimeType: 'text/html', body: { data: b64('<div>Subject: Re {{title}}<br>Dear {{company}}</div>') } }]), { title: 'T', company: 'C' }, 'x', []);
  assert.deepStrictEqual(t, { subject: 'Re T', body: null, html: '<div>Dear C</div>' });
  const plain = L.fillTemplate(gmailDraft([{ mimeType: 'text/plain', body: { data: b64('Subject: S {{title}}\n\nNo answers here') } }]), { title: 'T', company: 'C' }, 'x', ANSWERS);
  assert.deepStrictEqual(plain, { subject: 'S T', body: 'No answers here', html: null });
});

test('MIME: plain and HTML alternatives with the CV, or one part', () => {
  const raw = L.buildMime({ to: 'hr@x.test', subject: 'Héllo', text: 'plain', html: '<b>bold</b>', attachment: { name: 'cv.pdf', type: 'application/pdf', base64: Buffer.from('%PDF').toString('base64') } });
  const msg = Buffer.from(raw, 'base64url').toString();
  assert.match(msg, /^To: hr@x\.test\r\nSubject: =\?UTF-8\?B\?SMOpbGxv\?=\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/mixed/);
  assert.match(msg, /multipart\/alternative[\s\S]*text\/plain[\s\S]*text\/html[\s\S]*filename="cv\.pdf"/);
  assert.ok(msg.includes(Buffer.from('<b>bold</b>').toString('base64')));
  const one = Buffer.from(L.buildMime({ to: 'a@b', subject: 'S', text: 'p', html: null, attachment: { name: 'cv.pdf', type: 'application/pdf', base64: 'JVBERg==' } }), 'base64url').toString();
  assert.ok(!one.includes('multipart/alternative') && one.includes('text/plain'));
});

// A draft as Gmail saves it, shortened.
const G = 'class="gmail_default" style="font-family:arial,sans-serif"';
const OWNER_HTML = `<div ${G}>Subject: Application: {{title}} at {{company}}</div><div ${G}><br></div><div ${G}>Hi {{company}} team,<br><br>{{cover_note}}<br><br>{{answers}}<br><br>I&#39;m based in Portugal (UTC+0) and work fully remotely. My CV is attached.<br><br>GitHub: <a href="https://github.com/x">github.com/x</a><br><br>Thanks for your time,<br>--</div><div class="gmail_signature"><b>Sam Lee</b></div>`;
const OWNER_TEXT = 'Subject: Application: {{title}} at {{company}}\r\n\r\nHi {{company}} team,\r\n\r\n{{cover_note}}\r\n\r\n{{answers}}\r\n\r\nI\'m based in Portugal (UTC+0) and work fully remotely. My CV is attached.\r\n\r\nThanks for your time,\r\n--\r\n*Sam Lee*\r\n';
const ownerDraft = gmailDraft([{ mimeType: 'text/plain', body: { data: b64(OWNER_TEXT) } }, { mimeType: 'text/html', body: { data: b64(OWNER_HTML) } }]);

test("owner's draft with answers: lead-in and lines in place of {{answers}}", () => {
  const t = L.fillTemplate(ownerDraft, { title: 'Designer', company: 'R&D Co' }, 'Cover.', ANSWERS);
  assert.strictEqual(t.subject, 'Application: Designer at R&D Co');
  assert.strictEqual(t.html, `<div ${G}>Hi R&amp;D Co team,<br><br>Cover.<br><br>Quick answers to your questions:<br>- Years of Figma: 6<br>- Rate: 40 USD/h &lt;net&gt;<br><br>I&#39;m based in Portugal (UTC+0) and work fully remotely. My CV is attached.<br><br>GitHub: <a href="https://github.com/x">github.com/x</a><br><br>Thanks for your time,<br>--</div><div class="gmail_signature"><b>Sam Lee</b></div>`);
  assert.match(t.body, /^Hi R&D Co team,\n\nCover\.\n\nQuick answers to your questions:\n- Years of Figma: 6\n- Rate: 40 USD\/h <net>\n\nI'm based/);
});

test("owner's draft without answers: {{answers}} and its gap gone", () => {
  const t = L.fillTemplate(ownerDraft, { title: 'Designer', company: 'Co' }, 'Cover.', []);
  assert.ok(t.html.includes('Cover.<br><br>I&#39;m based') && !t.html.includes('answers') && !t.html.includes('<br><br><br>'), t.html);
  assert.ok(t.body.includes('Cover.\n\nI\'m based') && !t.body.includes('\n\n\n'), t.body);
});

test('/status: from the owner chat only, with or without the bot name; other text ignored', () => {
  const msg = (id, chat, text) => ({ update_id: id, message: { message_id: 50 + id, chat: { id: chat }, text } });
  const taps = L.readTaps([msg(1, 424242, '/status'), msg(2, 424242, '/status@jobs_bot'), msg(3, 999, '/status'),
    msg(4, 424242, 'hello'), msg(5, 424242, '/statusx'), { update_id: 6, message: { message_id: 9, chat: { id: 424242 } } }], '424242');
  assert.deepStrictEqual(taps, [
    { update_id: 1, kind: 'status', chat_id: '424242', message_id: 51 },
    { update_id: 2, kind: 'status', chat_id: '424242', message_id: 52 }]);
});

const STATUS = {
  threshold: 70,
  counts: { up: { week: 2, all: 3 }, not_up: { week: 1, all: 9 }, asked: { week: 4, all: 4 }, unscored: { week: 1, all: 1 },
    skipped: { week: 5, all: 20 }, approved: { week: 1, all: 2 }, applied: { week: 1, all: 6 }, failed: { week: 0, all: 2 } },
  to_fill: [{ digest_id: 3, n: 2, title: 'UX <designer>', company: 'A&B', link: 'https://f.test/2' }, { digest_id: 4, n: 1, title: 'Copywriter', company: 'C', link: 'https://f.test/1' }],
  open: [{ digest_id: 5, sent: 'Wed 18 Nov 09:00', ticked: 2, jobs: 10 }],
};

test('status text: grouped sections with icons, zero lines hidden, titles as links', () => {
  const t = L.statusText(STATUS);
  assert.strictEqual(t, [
    '📊 <b>Jobs</b> — this week · all time',
    '',
    '📥 <b>Pipeline</b>',
    'Waiting for a batch: 2 · 3',
    'In an open batch: 4 · 4',
    'Below threshold (70): 1 · 9',
    'Not scored yet: 1 · 1',
    '',
    '✋ <b>Your decisions</b>',
    '✅ Applied: 1 · 6',
    '📝 To fill: 1 · 2',
    '⏭ Skipped: 5 · 20',
    '❌ Failed: 0 · 2',
    '',
    '📝 <b>To fill</b>',
    '• <a href="https://f.test/2">UX &lt;designer&gt;</a> — A&amp;B (batch 3, job 2)',
    '• <a href="https://f.test/1">Copywriter</a> — C (batch 4, job 1)',
    '',
    '🗂 <b>Open batches</b>',
    '• Batch 5 · Wed 18 Nov 09:00 · 2 of 10 ticked',
  ].join('\n'));
  const empty = L.statusText({ threshold: 70, counts: {}, to_fill: [], open: [] });
  assert.strictEqual(empty, '📊 <b>Jobs</b> — nothing yet.');
});

test('status text: a long to-fill list is clipped under 4096 with "and N more"', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ digest_id: 1, n: (i % 10) + 1, title: 'T'.repeat(90), company: 'C', link: 'https://f.test/' + 'x'.repeat(60) }));
  const t = L.statusText({ ...STATUS, to_fill: many });
  assert.ok(t.length <= 4096, t.length);
  const shown = (t.match(/\(batch 1, job /g) || []).length;
  assert.ok(shown > 5 && t.includes(`and ${200 - shown} more`), shown);
  assert.ok(t.includes('<b>Open batches</b>'));
});

test('sha256 of the answer sheet, as Node computes it', () => {
  const crypto = require('node:crypto');
  for (const text of ['', 'abc', '# Answer sheet\n- Figma: 6 years — Berlin, CET ✓\n', 'x'.repeat(1000)]) {
    assert.strictEqual(L.sha256(text), crypto.createHash('sha256').update(text, 'utf8').digest('hex'));
  }
});

test("today's date in the owner's time zone, for the overlap arithmetic", () => {
  assert.strictEqual(L.localDate(new Date('2026-11-18T14:59:00Z'), 'Asia/Tokyo'), '2026-11-18 (Wednesday)');
  assert.strictEqual(L.localDate(new Date('2026-11-18T15:00:00Z'), 'Asia/Tokyo'), '2026-11-19 (Thursday)');
  assert.strictEqual(L.localDate(new Date('2026-11-18T17:00:00Z'), 'America/New_York'), '2026-11-18 (Wednesday)');
});

test('which ticked jobs to prepare again: none, or another sheet', () => {
  const jobs = [{ id: 1, prepared: { cover: 'c', sheet_sha: 'aa' } }, { id: 2, prepared: { cover: 'c', sheet_sha: 'bb' } }, { id: 3, prepared: null }];
  assert.deepStrictEqual(L.stalePrepared(jobs, 'aa').map((j) => j.id), [2, 3]);
});

test('digest plan: prepare in score order until 10 can be known, reuse what this sheet prepared, at most 20 calls', () => {
  const sha = 'aa';
  const fine = { cover: 'c', answers: [], uncovered: [], sheet_sha: sha };
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, prepared: null }));
  rows[0].prepared = fine; // reused, no call
  rows[1].prepared = { ...fine, sheet_sha: 'old' }; // another sheet: prepared again
  let plan = L.planDigest(rows, sha, { prepared: 0, failed: [] });
  assert.deepStrictEqual(plan.prepare.map((r) => r.id), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // Round 2: 2, 4, 6 came back uncovered (now skipped, gone from the candidates), 3 failed; the rest fine.
  const after = rows.filter((r) => ![2, 4, 6].includes(r.id)).map((r) => (r.id <= 10 && r.id !== 3 ? { ...r, prepared: fine } : r));
  plan = L.planDigest(after, sha, { prepared: 9, failed: [3] });
  assert.deepStrictEqual(plan.prepare.map((r) => r.id), [11, 12, 13, 14]);
  const done = after.map((r) => (r.id >= 11 && r.id <= 14 ? { ...r, prepared: fine } : r));
  plan = L.planDigest(done, sha, { prepared: 13, failed: [3] });
  assert.deepStrictEqual(plan, { prepare: [], assign: ['1', '5', '7', '8', '9', '10', '11', '12', '13', '14'] });
});

test('digest plan: the cap of 20 calls, then whatever is eligible; none, no batch', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, prepared: null }));
  assert.strictEqual(L.planDigest(rows, 'aa', { prepared: 15, failed: [] }).prepare.length, 5);
  assert.deepStrictEqual(L.planDigest(rows, 'aa', { prepared: 20, failed: [] }), { prepare: [], assign: [] });
  const some = rows.map((r, i) => (i === 30 ? { ...r, prepared: { cover: 'c', answers: [], uncovered: [], sheet_sha: 'aa' } } : r));
  assert.deepStrictEqual(L.planDigest(some, 'aa', { prepared: 20, failed: [] }), { prepare: [], assign: ['31'] });
  assert.strictEqual(L.uncoveredReason({ uncovered: ['A?', 'B?'] }), 'uncovered: A?; B?');
});

test('batch lines carry no warnings, and stay under 4096', () => {
  const worst = L.digestText({ digest_id: 7, jobs: Array.from({ length: 10 }, (_, i) => job(i + 1, {
    title: 'x'.repeat(500), company: 'c'.repeat(200), reason: 'y'.repeat(500), source_url: 'https://e.test/' + 'u'.repeat(200),
    prepared: { cover: 'c', answers: [], uncovered: ['q'] } })) });
  assert.ok(!worst.includes('⚠'));
  // Telegram's 4096 counts the text after its HTML is parsed: tags and link targets do not count.
  assert.ok(worst.replace(/<[^>]*>/g, '').length < 4096, worst.replace(/<[^>]*>/g, '').length);
});

test('digest step: prepare, assign, or none once nothing is left to send', () => {
  const fine = { cover: 'c', answers: [], uncovered: [], sheet_sha: 'aa' };
  const state = { prepared: 0, failed: [] };
  assert.deepStrictEqual(L.digestStep([{ id: 1, prepared: null, state }], 'aa').map((s) => s.kind), ['prepare']);
  assert.deepStrictEqual(L.digestStep([{ id: 1, prepared: fine, state }], 'aa'), [{ kind: 'assign', ids: ['1'], state }]);
  // Candidates found no job: n8n's always-output item, empty.
  assert.deepStrictEqual(L.digestStep([{}], 'aa'), [{ kind: 'none' }]);
  assert.deepStrictEqual(L.digestStep([], 'aa'), [{ kind: 'none' }]);
  // Every candidate's call failed this run, or the calls are spent: nothing to send either.
  assert.deepStrictEqual(L.digestStep([{ id: 1, prepared: null, state: { prepared: 1, failed: ['1'] } }], 'aa'), [{ kind: 'none' }]);
  assert.deepStrictEqual(L.digestStep([{ id: 1, prepared: null, state: { prepared: 20, failed: [] } }], 'aa'), [{ kind: 'none' }]);
});

test('no-batch notice: short, with the threshold and what took the jobs over it', () => {
  assert.strictEqual(L.noBatchText({ threshold: 70, sent: 12, skipped: 3, waiting: 0 }),
    '📭 <b>No batch this time</b>: no new job qualified.\nScored 70 or more in the last 7 days: 12 already sent, 3 skipped.');
  assert.strictEqual(L.noBatchText({ threshold: '75', sent: 0, skipped: 1, waiting: 2 }),
    '📭 <b>No batch this time</b>: no new job qualified.\nScored 75 or more in the last 7 days: 0 already sent, 1 skipped.\n2 left for the next run (prepare failed or capped).');
  assert.ok(L.noBatchText({ threshold: '<b>', sent: 0, skipped: 0 }).includes('Scored &lt;b&gt; or more'));
});

// telegram's loop: one try's answer (HTTP Request's full response, or { error } when none came) and the tries
// failed before it, in; the answer, the wait before the next try, or the error to fail with, out.
const answer = (statusCode, body) => ({ statusCode, statusMessage: '', headers: {}, body });
const reset = { error: { message: 'read ECONNRESET', code: 'ECONNRESET' } };

test('telegram retry: a reset, then an answer, waits 10 s once and gives back Telegram\'s answer', () => {
  assert.deepStrictEqual(L.telegramNext(reset, 0, 'sendMessage'), { wait: 10 });
  const ok = { ok: true, result: { message_id: 42 } };
  assert.deepStrictEqual(L.telegramNext(answer(200, ok), 1, 'sendMessage'), { answer: ok });
});

test('telegram retry: waits 10, 30 and 60 s, then fails with the last error after 4 tries', () => {
  assert.deepStrictEqual([0, 1, 2].map((tries) => L.telegramNext(reset, tries, 'sendMessage')), [{ wait: 10 }, { wait: 30 }, { wait: 60 }]);
  assert.deepStrictEqual(L.telegramNext({ error: { message: 'timeout of 30000ms exceeded', code: 'ECONNABORTED' } }, 3, 'sendMessage'),
    { error: 'Telegram sendMessage: timeout of 30000ms exceeded, after 4 tries' });
  // HTTP Request sometimes gives the error as its message alone.
  assert.deepStrictEqual(L.telegramNext({ error: 'connect ECONNREFUSED 149.154.166.110:443' }, 3, 'editMessageText'),
    { error: 'Telegram editMessageText: connect ECONNREFUSED 149.154.166.110:443, after 4 tries' });
});

test('telegram retry: 429 and 5xx are tried again, any other 4xx fails at once', () => {
  assert.deepStrictEqual(L.telegramNext(answer(429, { ok: false, error_code: 429, description: 'Too Many Requests: retry after 5' }), 0, 'sendMessage'), { wait: 10 });
  for (const code of [500, 502, 503, 504]) {
    assert.deepStrictEqual(L.telegramNext(answer(code, '<html>Bad Gateway</html>'), 1, 'sendMessage'), { wait: 30 }, code);
  }
  assert.deepStrictEqual(L.telegramNext(answer(502, '<html>Bad Gateway</html>'), 3, 'sendMessage'),
    { error: 'Telegram sendMessage: 502 <html>Bad Gateway</html>, after 4 tries' });
  assert.deepStrictEqual(L.telegramNext(answer(400, { ok: false, error_code: 400, description: 'Bad Request: message is not modified' }), 0, 'editMessageText'),
    { error: 'Telegram editMessageText: 400 Bad Request: message is not modified' });
  for (const code of [401, 403, 404, 409]) {
    assert.ok(L.telegramNext(answer(code, { ok: false, description: 'no' }), 0, 'sendMessage').error, code);
  }
});
