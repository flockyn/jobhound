// Shared helpers, inlined at the top of each Code node by build.mjs.
const LIMIT = 4096;
const SOURCES = { hn: 'HN', himalayas: 'Himalayas', remotive: 'Remotive', wwr: 'We Work Remotely' };

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function clip(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Bot API reply_markup for an inline keyboard, from rows of {text, data}.
function replyMarkup(rows) {
  return { inline_keyboard: rows.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) };
}

// The batch message. state: 'open', 'applying' or 'skipped'.
function digestText(d) {
  const jobs = [...d.jobs].sort((a, b) => a.n - b.n);
  const head = {
    open: `🗂 <b>Batch ${d.digest_id}</b> · ${jobs.length} job${jobs.length === 1 ? '' : 's'}\nTick the ones to apply to, then tap Apply.`,
    applying: `🗂 <b>Batch ${d.digest_id}</b> · applying to ${d.ticked}, skipped ${d.skipped}`,
    skipped: `🗂 <b>Batch ${d.digest_id}</b> · skipped all ${jobs.length}`,
  }[d.state || 'open'];
  const lines = jobs.map((j) => {
    const source = SOURCES[j.source] || j.source;
    const route = j.route === 'email' ? '📧 Email' : '📝 Form';
    return `<b>${j.n}. ${esc(clip(j.title, 80))}</b>\n` +
      `🏢 ${esc(clip(j.company, 40))} · ⭐ ${j.score}\n` +
      `💬 ${esc(clip(j.reason, 110))}\n` +
      `${route} · 🔗 <a href="${esc(j.source_url)}">${esc(source)}</a>`;
  });
  return [head, ...lines].join('\n\n');
}

function digestKeyboard(digestId, numbers, selected) {
  const ticked = new Set((selected || []).map(Number));
  const nums = [...numbers].map(Number).sort((a, b) => a - b);
  const rows = [];
  for (let i = 0; i < nums.length; i += 5) {
    rows.push(nums.slice(i, i + 5).map((n) => ({ text: ticked.has(n) ? `✅ ${n}` : String(n), data: `t:${digestId}:${n}` })));
  }
  rows.push([
    { text: ticked.size ? `Apply selected (${ticked.size})` : 'Apply selected', data: `a:${digestId}` },
    { text: 'Skip all', data: `s:${digestId}` },
  ]);
  return rows;
}

function parseCallback(data) {
  let m;
  if ((m = /^t:(\d+):(\d+)$/.exec(data || ''))) return { kind: 'tick', digest_id: m[1], number: Number(m[2]) };
  if ((m = /^a:(\d+)$/.exec(data || ''))) return { kind: 'apply', digest_id: m[1] };
  if ((m = /^s:(\d+)$/.exec(data || ''))) return { kind: 'skip', digest_id: m[1] };
  if ((m = /^j([af]):(\d+)$/.exec(data || ''))) return { kind: 'filled', job_id: m[2], outcome: m[1] === 'a' ? 'applied' : 'failed' };
  return { kind: 'ignore' };
}

// Button taps and /status from the owner's chat only; anything else is dropped unanswered. A webhook call
// carries one update: approvals passes [it].
function readTaps(updates, chatId) {
  const taps = [];
  for (const u of updates || []) {
    if (!u) continue;
    const q = u.callback_query;
    const m = u.message;
    if (q && q.message && String(q.message.chat.id) === String(chatId)) {
      taps.push({ update_id: u.update_id, query_id: q.id, chat_id: String(q.message.chat.id), message_id: q.message.message_id, ...parseCallback(q.data) });
    } else if (m && m.chat && String(m.chat.id) === String(chatId) && /^\/status(?:@\w+)?$/.test(String(m.text || '').trim())) {
      taps.push({ update_id: u.update_id, kind: 'status', chat_id: String(m.chat.id), message_id: m.message_id });
    }
  }
  return taps;
}

// The reply to /status: d = { threshold, counts: { bucket: { week, all } }, to_fill: [...], open: [...] }.
// Sections in pipeline order; a count line whose week and all are both 0 is left out, and so is a section left empty.
function statusText(d) {
  const counts = d.counts || {};
  const section = (heading, rows) => {
    const shown = rows.filter(([k]) => { const x = counts[k] || {}; return (x.week || 0) + (x.all || 0) > 0; })
      .map(([k, label]) => { const x = counts[k]; return `${label}: ${x.week || 0} · ${x.all || 0}`; });
    return shown.length ? ['', heading, ...shown] : [];
  };
  const body = [
    ...section('📥 <b>Pipeline</b>', [
      ['up', 'Waiting for a batch'],
      ['asked', 'In an open batch'],
      ['not_up', `Below threshold (${d.threshold})`],
      ['unscored', 'Not scored yet'],
    ]),
    ...section('✋ <b>Your decisions</b>', [
      ['applied', '✅ Applied'],
      ['approved', '📝 To fill'],
      ['skipped', '⏭ Skipped'],
      ['skipped_uncovered', '⚠️ Skipped, uncovered'],
      ['failed', '❌ Failed'],
      ['replied', '💬 Replied'],
    ]),
  ];
  const fill = d.to_fill || [];
  const open = d.open || [];
  if (!body.length && !fill.length && !open.length) return '📊 <b>Jobs</b> — nothing yet.';
  const lines = ['📊 <b>Jobs</b> — this week · all time', ...body];
  const tail = [];
  if (open.length) {
    tail.push('', '🗂 <b>Open batches</b>', ...open.map((b) => `• Batch ${b.digest_id} · ${esc(b.sent)} · ${b.ticked} of ${b.jobs} ticked`));
  }
  if (fill.length) {
    lines.push('', '📝 <b>To fill</b>');
    const room = LIMIT - 40 - [...lines, ...tail].join('\n').length;
    let used = 0;
    let shown = 0;
    for (const j of fill) {
      const entry = `• <a href="${esc(j.link)}">${esc(clip(j.title, 80))}</a> — ${esc(clip(j.company, 40))} (batch ${j.digest_id}, job ${j.n})`;
      if (used + entry.length + 1 > room) break;
      lines.push(entry);
      used += entry.length + 1;
      shown++;
    }
    if (shown < fill.length) lines.push(`and ${fill.length - shown} more`);
  }
  return [...lines, ...tail].join('\n');
}

const PREPARED_SCHEMA = {
  type: 'object',
  properties: {
    cover: { type: 'string' },
    answers: {
      type: 'array',
      items: {
        type: 'object',
        properties: { question: { type: 'string' }, answer: { type: 'string' } },
        required: ['question', 'answer'],
        additionalProperties: false,
      },
    },
    uncovered: { type: 'array', items: { type: 'string' } },
  },
  required: ['cover', 'answers', 'uncovered'],
  additionalProperties: false,
};

// The prepare call's body for the AI provider (AI_PROVIDER): anthropic, Claude's Messages API, the default; or
// openai-compatible, the Chat Completions API that OpenAI, Gemini, OpenRouter, Groq, Ollama and others serve.
function prepareRequest(job, answers, prompt, today, ai = {}) {
  const user = `Today: ${today}\n\n<answer_sheet>\n${answers}\n</answer_sheet>\n\n<job>\nTitle: ${job.title}\nCompany: ${job.company}\n` +
    `Apply by: ${job.route} (${job.route_target})\n\n${job.description}\n</job>`;
  if (ai.provider === 'openai-compatible') {
    return {
      model: ai.model,
      messages: [{ role: 'system', content: prompt }, { role: 'user', content: user }],
      response_format: { type: 'json_schema', json_schema: { name: 'prepared', strict: true, schema: PREPARED_SCHEMA } },
    };
  }
  return {
    model: ai.model || 'claude-sonnet-5-5',
    max_tokens: 8000,
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: PREPARED_SCHEMA } },
    system: prompt,
    messages: [{ role: 'user', content: user }],
  };
}

// The model's answer, or why the call failed.
function readPrepared(res) {
  if (!res || res.error) {
    const e = res && res.error;
    return { failed: `prepare failed: ${clip((e && (e.description || e.message)) || JSON.stringify(e) || 'no answer', 200)}` };
  }
  let text;
  if (Array.isArray(res.choices)) {
    // Chat Completions.
    const choice = res.choices[0] || {};
    const message = choice.message || {};
    if (message.refusal) return { failed: 'prepare refused by the model' };
    if (choice.finish_reason === 'length') return { failed: 'prepare cut off at the token limit' };
    text = String(message.content || '');
  } else {
    if (res.stop_reason === 'refusal') return { failed: 'prepare refused by the model' };
    if (res.stop_reason === 'max_tokens') return { failed: 'prepare cut off at max_tokens' };
    text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  // The object alone, or, from a model that wraps it in a code fence or a sentence, its outermost braces.
  const json = (s) => { try { return JSON.parse(s); } catch (e) { return undefined; } };
  let p = json(text);
  if (p === undefined) p = json(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  if (p === undefined) return { failed: 'prepare answered no JSON' };
  if (!p || typeof p.cover !== 'string' || !Array.isArray(p.answers) || !Array.isArray(p.uncovered)) {
    return { failed: 'prepare answered the wrong shape' };
  }
  return { prepared: { cover: p.cover.trim(), answers: p.answers, uncovered: p.uncovered.filter((q) => String(q).trim()) } };
}

// Why a prepared job cannot be sent, or null. Nothing is guessed: any uncovered question fails it.
function checkPrepared(prepared) {
  if (!prepared) return 'not prepared';
  if ((prepared.uncovered || []).length) return `uncovered: ${prepared.uncovered.join('; ')}`;
  if (!prepared.cover) return 'prepare wrote no cover paragraph';
  return null;
}

// What digest does next with its candidates (best first, each with any stored prepared): prepare the
// ones it must resolve to know the best `size` eligible jobs, at most `cap` calls a run, or, once that is
// known or the calls are spent, put the eligible ones in a batch. state: { prepared: calls so far, failed:
// ids whose call failed this run, left for the next digest }.
function planDigest(rows, sheetSha, state, size = 10, cap = 20) {
  const failed = new Set((state.failed || []).map(String));
  const ok = (r) => r.prepared && r.prepared.sheet_sha === sheetSha;
  const budget = Math.max(0, cap - (state.prepared || 0));
  const eligible = [];
  const todo = [];
  for (const r of rows) {
    if (eligible.length + (budget ? todo.length : 0) >= size) break;
    if (ok(r)) {
      if (checkPrepared(r.prepared) === null) eligible.push(String(r.id));
    } else if (budget && !failed.has(String(r.id))) {
      todo.push(r);
    }
  }
  if (todo.length) return { prepare: todo.slice(0, budget), assign: [] };
  return { prepare: [], assign: eligible };
}

// Plan's output: the jobs to prepare, the batch to open, or, when there is nothing left to send, one
// 'none' that the notice follows. rows are Candidates' rows; an empty item when it found none.
function digestStep(rows, sheetSha) {
  const jobs = rows.filter((r) => r && r.id != null);
  if (!jobs.length) return [{ kind: 'none' }];
  const state = jobs[0].state;
  const plan = planDigest(jobs, sheetSha, state);
  if (plan.prepare.length) return plan.prepare.map((job) => ({ kind: 'prepare', job, state }));
  if (plan.assign.length) return [{ kind: 'assign', ids: plan.assign, state }];
  return [{ kind: 'none' }];
}

// The notice for a digest run with no job to send: d = { threshold, sent, skipped, waiting }, the jobs at or
// over the threshold of the last 7 days, already in a batch, skipped, or still new and left for the next run.
function noBatchText(d) {
  const lines = ['📭 <b>No batch this time</b>: no new job qualified.',
    `Scored ${esc(d.threshold)} or more in the last 7 days: ${Number(d.sent) || 0} already sent, ${Number(d.skipped) || 0} skipped.`];
  if (Number(d.waiting) > 0) lines.push(`${Number(d.waiting)} left for the next run (prepare failed or capped).`);
  return lines.join('\n');
}

// status_reason of a job digest skips: the questions the sheet does not cover.
function uncoveredReason(prepared) {
  return clip(`uncovered: ${(prepared.uncovered || []).join('; ')}`, 300);
}

// The ticked jobs to prepare again at Apply: never prepared, or from another answer sheet.
function stalePrepared(jobs, sheetSha) {
  return jobs.filter((j) => !j.prepared || j.prepared.sheet_sha !== sheetSha);
}

// The telegram workflow's loop, after each try of a Bot API call: Telegram's answer to give back, the seconds to wait
// before trying again, or the error to fail with. res is HTTP Request's full response, or { error } when no answer came
// (a reset or refused connection, a timeout); tries, the tries that failed before this one. Only what a retry can fix
// is tried again: no answer, 429 and 5xx; any other 4xx ("message is not modified") fails at once.
const TELEGRAM_WAITS = [10, 30, 60];
function telegramNext(res, tries, method) {
  const status = res.statusCode;
  const answered = typeof status === 'number';
  if (answered && status < 400) return { answer: res.body };
  const why = answered
    ? `${status} ${(res.body && res.body.description) || (typeof res.body === 'string' ? res.body : JSON.stringify(res.body))}`
    : typeof res.error === 'string' ? res.error : (res.error && (res.error.message || res.error.code)) || JSON.stringify(res.error);
  const retry = !answered || status === 429 || status >= 500;
  if (retry && tries < TELEGRAM_WAITS.length) return { wait: TELEGRAM_WAITS[tries] };
  return { error: clip(`Telegram ${method}: ${why}${retry ? `, after ${tries + 1} tries` : ''}`, 500) };
}

// Today in the owner's time zone (an IANA name, such as Europe/Berlin), as the prepare prompt's overlap
// arithmetic needs it.
function localDate(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day} (${parts.weekday})`;
}

// SHA-256 of a string's UTF-8 bytes, hex: which answer sheet a job was prepared from. The Code node's
// sandbox has no crypto module.
function sha256(text) {
  const bytes = Array.from(unescape(encodeURIComponent(String(text))), (c) => c.charCodeAt(0));
  const K = [];
  const H = [];
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  for (let n = 2, found = 0; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (found < 8) H.push(frac(Math.sqrt(n)));
    K.push(frac(Math.cbrt(n)));
    found++;
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (bytes[off + 4 * i] << 24) | (bytes[off + 4 * i + 1] << 16) | (bytes[off + 4 * i + 2] << 8) | bytes[off + 4 * i + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) >>> 0; });
  }
  return H.map((v) => v.toString(16).padStart(8, '0')).join('');
}

function b64url(data) {
  return Buffer.from(String(data || '').replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

function partOf(payload, type) {
  if (!payload) return null;
  if (payload.mimeType === type && payload.body && payload.body.data) return b64url(payload.body.data);
  for (const p of payload.parts || []) {
    const found = partOf(p, type);
    if (found !== null) return found;
  }
  return null;
}

function unesc(s) {
  return String(s).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

// The HTML part without its "Subject: ..." line, wherever it sits: up to the next <br> or block tag, then
// the element it leaves empty and the blank lines after it.
function dropSubjectHtml(html) {
  const at = html.search(/Subject:/i);
  if (at < 0) return null;
  const rest = html.slice(at);
  const stop = /<br\s*\/?>|<\/?(?:div|p|h[1-6]|li|ul|ol|table|tr|td|blockquote)\b[^>]*>/i.exec(rest);
  const line = stop ? rest.slice(0, stop.index) : rest;
  const cut = stop ? (/^<br/i.test(stop[0]) ? stop.index + stop[0].length : stop.index) : rest.length;
  const subject = unesc(line.replace(/<[^>]*>/g, '')).replace(/^Subject:\s*/i, '').trim();
  let after = rest.slice(cut);
  let before = html.slice(0, at);
  // The element the Subject line sat in, now empty.
  const open = /<(div|p|span)\b[^>]*>\s*$/i.exec(before);
  if (open && new RegExp(`^\\s*</${open[1]}>`, 'i').test(after)) {
    before = before.slice(0, open.index);
    after = after.replace(new RegExp(`^\\s*</${open[1]}>`, 'i'), '');
  }
  const blank = /^\s*(?:<br\s*\/?>|<(div|p)\b[^>]*>\s*(?:<br\s*\/?>)?\s*<\/\1>)/i;
  while (blank.test(after)) after = after.replace(blank, '');
  return { subject, html: before + after };
}

// {{answers}}: a lead-in line, then "- Question: answer" lines.
function answerLines(answers, html) {
  const name = (q) => String(q).trim().replace(/[?:.\s]+$/, '');
  const lines = ['Quick answers to your questions:', ...(answers || []).map((a) => `- ${name(a.question)}: ${a.answer}`)];
  return html ? lines.map(esc).join('<br>') : lines.join('\n');
}

// No answers: {{answers}} goes with the blank line before it, or the element it sits alone in.
function dropAnswers(s, html) {
  const tag = '\\{\\{\\s*answers\\s*\\}\\}';
  if (!html) return s.replace(new RegExp(`\\n[ \\t]*\\n[ \\t]*${tag}[ \\t]*(?=\\n|$)`, 'g'), '').replace(new RegExp(tag, 'g'), '');
  return s.replace(new RegExp(`(?:<br\\s*/?>\\s*){2}${tag}`, 'gi'), '')
    .replace(new RegExp(`${tag}(?:\\s*<br\\s*/?>){2}`, 'gi'), '')
    .replace(new RegExp(`<(div|p)\\b[^>]*>\\s*${tag}\\s*</\\1>(?:\\s*<(div|p)\\b[^>]*>\\s*<br\\s*/?>\\s*</\\2>)?`, 'gi'), '')
    .replace(new RegExp(tag, 'g'), '');
}

function coverHtml(cover) {
  return String(cover ?? '').trim().split(/\n\s*\n/).map((p) => esc(p.trim()).replace(/\n/g, '<br>')).join('<br><br>');
}

// The [template] application draft: first body line "Subject: ...", the rest the body, in its plain text
// and, when it has one, its HTML part. Placeholders: {{title}}, {{company}}, {{cover_note}}, {{answers}}.
function fillTemplate(draft, job, cover, answers) {
  const payload = draft && draft.message && draft.message.payload;
  const text = partOf(payload, 'text/plain');
  const rawHtml = partOf(payload, 'text/html');
  if (text === null && rawHtml === null) return { problem: 'template draft has no body' };
  let subject = null;
  let body = null;
  if (text !== null) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    while (lines.length && !lines[0].trim()) lines.shift();
    const m = /^Subject:\s*(.+)$/i.exec((lines[0] || '').trim());
    if (m) { subject = m[1].trim(); body = lines.slice(1).join('\n').replace(/^\n+/, ''); }
  }
  let html = null;
  if (rawHtml !== null) {
    const d = dropSubjectHtml(rawHtml);
    if (d) { html = d.html; subject = subject || d.subject; }
  }
  if (!subject) return { problem: 'template draft has no Subject line' };
  const values = { title: job.title, company: job.company, cover_note: cover };
  if (!answers || !answers.length) {
    body = body === null ? null : dropAnswers(body, false);
    html = html === null ? null : dropAnswers(html, true);
  }
  const fill = (s) => s.replace(/\{\{\s*(title|company|cover_note|answers)\s*\}\}/g, (_, k) => (k === 'answers' ? answerLines(answers, false) : values[k]));
  const fillHtml = (s) => s.replace(/\{\{\s*(title|company|cover_note|answers)\s*\}\}/g, (_, k) =>
    (k === 'answers' ? answerLines(answers, true) : k === 'cover_note' ? coverHtml(cover) : esc(values[k])));
  return { subject: fill(subject), body: body === null ? null : fill(body), html: html === null ? null : fillHtml(html) };
}

function b64lines(s) {
  return s.replace(/.{1,76}/g, '$&\r\n');
}

// The email as Gmail's messages.send takes it (raw, base64url): a plain text and an HTML alternative when
// the template has both, the CV attached.
function buildMime(m) {
  const b = (n) => `=_n8n_${n}_${String(m.to).length}${String(m.subject).length}`;
  const head = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);
  const part = (type, content) => `Content-Type: ${type}; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n` +
    b64lines(Buffer.from(content).toString('base64'));
  let body;
  if (m.text !== null && m.html !== null) {
    body = `Content-Type: multipart/alternative; boundary="${b('alt')}"\r\n\r\n` +
      `--${b('alt')}\r\n${part('text/plain', m.text)}--${b('alt')}\r\n${part('text/html', m.html)}--${b('alt')}--\r\n`;
  } else {
    body = m.html !== null ? part('text/html', m.html) : part('text/plain', m.text);
  }
  const msg = `To: ${m.to}\r\nSubject: ${head(m.subject)}\r\nMIME-Version: 1.0\r\n` +
    `Content-Type: multipart/mixed; boundary="${b('mix')}"\r\n\r\n` +
    `--${b('mix')}\r\n${body}--${b('mix')}\r\n` +
    `Content-Type: ${m.attachment.type}; name="${m.attachment.name}"\r\nContent-Disposition: attachment; filename="${m.attachment.name}"\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n${b64lines(m.attachment.base64.replace(/\s+/g, ''))}--${b('mix')}--\r\n`;
  return Buffer.from(msg).toString('base64url');
}

// Code text, split so that no piece escapes past `max` characters.
function codePieces(text, max) {
  const out = [];
  let cur = '';
  for (const ch of String(text ?? '')) {
    if (esc(cur + ch).length > max) { out.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur || !out.length) out.push(cur);
  return out.map((p) => `<code>${esc(p)}</code>`);
}

// Pack whole lines into messages under Telegram's limit.
function pack(lines, limit) {
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > limit && cur) { chunks.push(cur); cur = line; } else { cur = next; }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// The to-fill list for one Apply: jobs [{job_id, n, title, company, route_target, prepared}].
function fillMessages(digestId, jobs, limit = LIMIT) {
  const sorted = [...jobs].sort((a, b) => a.n - b.n);
  const lines = [`📝 <b>Batch ${digestId}</b> · ${sorted.length} to fill`, 'Tap a grey block to copy it, then mark each job below.'];
  for (const j of sorted) {
    const p = j.prepared || {};
    lines.push('', `<b>${j.n}. ${esc(clip(j.title, 120))}</b> — ${esc(clip(j.company, 60))}`,
      `🔗 <a href="${esc(j.route_target)}">Open the form</a>`, '', '<i>Cover</i>');
    lines.push(...codePieces(p.cover, 3000));
    for (const a of p.answers || []) {
      lines.push('', `<i>${esc(clip(a.question, 300))}</i>`);
      lines.push(...codePieces(a.answer, 3000));
    }
  }
  return pack(lines, limit);
}

function fillKeyboard(jobs) {
  return [...jobs].sort((a, b) => a.n - b.n).map((j) => {
    if (j.status === 'applied') return [{ text: `✅ ${j.n}. applied`, data: 'x' }];
    if (j.status === 'failed') return [{ text: `❌ ${j.n}. failed`, data: 'x' }];
    return [{ text: `${j.n}. Applied`, data: `ja:${j.job_id}` }, { text: `${j.n}. Failed`, data: `jf:${j.job_id}` }];
  });
}

// The reply to the batch after Apply selected: jobs [{n, title, company, status, status_reason}].
function applyReport(digestId, jobs) {
  const sorted = [...jobs].sort((a, b) => a.n - b.n);
  const sent = sorted.filter((j) => j.status === 'applied');
  const fill = sorted.filter((j) => j.status === 'approved');
  const failed = sorted.filter((j) => j.status === 'failed');
  const name = (j) => `• ${j.n}. ${esc(clip(j.title, 80))} — ${esc(clip(j.company, 40))}`;
  const counts = [[sent, 'sent'], [fill, 'to fill'], [failed, 'failed']].filter(([l]) => l.length).map(([l, w]) => `${l.length} ${w}`);
  const lines = [`🗂 <b>Batch ${digestId}</b> · ${counts.length ? counts.join(' · ') : 'nothing applied'}`];
  if (sent.length) lines.push('', '📧 <b>Sent</b>', ...sent.map(name));
  if (fill.length) lines.push('', '📝 <b>To fill</b> (see the message below)', ...fill.map(name));
  if (failed.length) lines.push('', '❌ <b>Failed</b>', ...failed.flatMap((j) => [name(j), `   ${esc(clip(j.status_reason, 300))}`]));
  return pack(lines, LIMIT)[0];
}

if (typeof module !== 'undefined') {
  module.exports = { telegramNext, esc, clip, replyMarkup, digestText, digestKeyboard, parseCallback, readTaps, statusText, prepareRequest, readPrepared, checkPrepared, stalePrepared, planDigest, digestStep, noBatchText, uncoveredReason, localDate, sha256, fillTemplate, dropSubjectHtml, buildMime, codePieces, pack, fillMessages, fillKeyboard, applyReport, PREPARED_SCHEMA };
}
