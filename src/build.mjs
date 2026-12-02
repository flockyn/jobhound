// Builds workflows/digest.json, approvals.json and telegram.json from lib.js, the Code nodes' glue and prompts/prepare.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Run from anywhere: node src/build.mjs. Edit this, lib.js and prompts/prepare.md, never the JSON by hand.
const repo = process.argv[2] || new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const here = new URL('.', import.meta.url).pathname;
const lib = readFileSync(here + 'lib.js', 'utf8').replace(/^\/\/ Shared helpers.*\n/, '').replace(/\nif \(typeof module[\s\S]*$/, '\n');
const prompt = readFileSync(repo + '/prompts/prepare.md', 'utf8').trim();

const CRED = {
  postgres: { postgres: { id: 'jobsDb0000000001', name: 'jobs-db' } },
  anthropic: { anthropicApi: { id: 'anthropic0000001', name: 'anthropic' } },
  openai: { openAiApi: { id: 'openai0000000001', name: 'openai' } },
  gmail: { gmailOAuth2: { id: 'gmail00000000001', name: 'gmail' } },
  telegramHook: { httpHeaderAuth: { id: 'telegramHook0001', name: 'telegram-webhook' } },
};

function uuid(seed) {
  const h = createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function workflow(id, name, nodes, edges) {
  const connections = {};
  for (const [from, to, out = 0, input = 0] of edges) {
    if (!nodes.find((n) => n.name === from) || !nodes.find((n) => n.name === to)) throw new Error(`edge ${from} -> ${to}`);
    const c = (connections[from] ??= { main: [] });
    while (c.main.length <= out) c.main.push([]);
    c.main[out].push({ node: to, type: 'main', index: input });
  }
  // Lay out left to right by distance from a trigger, branches stacked, each trigger's nodes in a band of
  // their own; a trigger that reaches nothing new (Run now) sits under the one before. In execution order v1,
  // branches run top to bottom, so a node listed earlier runs before its sibling.
  const fed = new Set(edges.map((e) => e[1]));
  const place = {};
  let base = 0;
  let band = null;
  for (const root of nodes.filter((n) => !fed.has(n.name))) {
    const depth = { [root.name]: 0 };
    const queue = [root.name];
    while (queue.length) {
      const from = queue.shift();
      for (const out of connections[from]?.main ?? []) {
        for (const c of out) {
          if (depth[c.node] === undefined && place[c.node] === undefined) { depth[c.node] = depth[from] + 1; queue.push(c.node); }
        }
      }
    }
    if (Object.keys(depth).length > 1 || !band) { base = band ? band.bottom + 400 : 0; band = { rows: {}, bottom: base }; }
    for (const n of nodes.filter((x) => depth[x.name] !== undefined)) {
      const d = depth[n.name];
      band.rows[d] = (band.rows[d] ?? -1) + 1;
      place[n.name] = [260 * d, base + 200 * band.rows[d]];
      band.bottom = Math.max(band.bottom, place[n.name][1]);
    }
  }
  nodes.forEach((n) => {
    n.id ??= uuid(`${id}/${n.name}`);
    n.position = place[n.name];
  });
  return {
    id, name, active: false, nodes, connections, pinData: {},
    settings: { executionOrder: 'v1', errorWorkflow: 'errors0000000001' },
    tags: [],
  };
}

// lib.js as top-level blocks (with their leading comments), so each Code node carries only what it uses.
const blocks = [];
for (const chunk of lib.split(/\n(?=(?:\/\/[^\n]*\n)*(?:function|const) )/)) {
  const m = /^(?:\/\/[^\n]*\n)*(?:function|const) (\w+)/.exec(chunk.trim());
  if (m) blocks.push({ name: m[1], text: chunk.trim() });
}
function uses(text, seen = new Set()) {
  for (const b of blocks) {
    if (!seen.has(b.name) && new RegExp(`\\b${b.name}\\b`).test(text)) { seen.add(b.name); uses(b.text, seen); }
  }
  return seen;
}
const code = (name, body, extra = {}) => {
  const need = uses(body);
  const helpers = blocks.filter((b) => need.has(b.name)).map((b) => b.text).join('\n\n');
  return {
    name, type: 'n8n-nodes-base.code', typeVersion: 2,
    parameters: { jsCode: `${helpers ? helpers + '\n\n' : ''}${body.trim()}\n` }, ...extra,
  };
};

// Starts the workflow by hand from the editor, and lets `n8n execute` start it.
const runNow = { name: 'Run now', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, parameters: {}, id: 'run-now' };

const sql = (name, query, params, extra = {}) => ({
  name, type: 'n8n-nodes-base.postgres', typeVersion: 2.6,
  parameters: { operation: 'executeQuery', query: query.trim(), options: params ? { queryReplacement: `={{ [ ${params} ] }}` } : {} },
  credentials: CRED.postgres, ...extra,
});

// Telegram's Bot API, through the sub-workflow telegram (below), which tries a call again after 10, 30 and 60 s when
// the connection fails or Telegram answers 429 or 5xx. Each item is one run of telegram, the next starting once
// it is done, so a batch's calls keep their order. The node's output is Telegram's answer ({ ok, result }), as HTTP
// Request's was; a call that still failed fails the node.
const TELEGRAM = 'telegramCall0001';
const tg = (name, method, body, extra = {}) => ({
  name, type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1.2,
  parameters: {
    source: 'database', workflowId: { __rl: true, mode: 'id', value: TELEGRAM },
    workflowInputs: {
      mappingMode: 'defineBelow', value: { method, body: `={{ JSON.stringify(${body}) }}` }, matchingColumns: [],
      schema: ['method', 'body'].map((id) => ({
        id, displayName: id, required: false, defaultMatch: false, display: true, canBeUsedToMatch: true, type: 'string', removed: false,
      })),
      attemptToConvertTypes: false, convertFieldsToString: true,
    },
    mode: 'each', options: { waitForSubWorkflow: true },
  },
  ...extra,
});
const MESSAGE = `chat_id: $json.chat_id, text: $json.text, parse_mode: "HTML", link_preview_options: { is_disabled: true },
  reply_markup: $json.keyboard || undefined`;
const tgSend = (name) => tg(name, 'sendMessage', `{ ${MESSAGE},
  reply_parameters: $json.reply_to ? { message_id: Number($json.reply_to), allow_sending_without_reply: true } : undefined }`);
// "message is not modified" when a tap changes nothing visible: nothing to do.
const tgEdit = (name) => tg(name, 'editMessageText', `{ ${MESSAGE}, message_id: Number($json.message_id) }`, { onError: 'continueRegularOutput' });
const route = (name, outputs, expr) => ({
  name, type: 'n8n-nodes-base.switch', typeVersion: 3.2,
  parameters: { mode: 'expression', numberOutputs: outputs, output: `={{ ${expr} }}` },
});
const readFile = (name, path) => ({
  name, type: 'n8n-nodes-base.readWriteFile', typeVersion: 1, parameters: { operation: 'read', fileSelector: path, options: {} },
});

const BATCH_JOBS = `json_build_object('n', digest_number, 'id', id, 'title', title, 'company', company, 'score', score,
      'reason', reason, 'route', route, 'route_target', route_target, 'source', source, 'source_url', source_url,
      'description', description, 'prepared', prepared) order by digest_number`;
const CHAT_ID = `(select value from jobs.settings where key = 'chat_id')`;
const REPORT_FIELDS = `id, digest_id, digest_number as n, title, company, status, status_reason`;

// ---------------------------------------------------------------- prepare, shared
// digest prepares each job of a new batch, so the batch shows what the sheet does not cover; approvals
// prepares a ticked job again only when the answer sheet changed since (prepared.sheet_sha).

const answerSheet = () => [
  readFile('Read answer sheet', '/files/answers.md'),
  {
    name: 'Answer sheet text', type: 'n8n-nodes-base.extractFromFile', typeVersion: 1,
    parameters: { operation: 'text', options: {} },
  },
];
// pick: JS that sets picked = [{ job, sheet, pairedItem }], the jobs to prepare and the sheet's text.
const prepareJobs = (pick) => code('Prepare jobs', `
const PROMPT = ${JSON.stringify(prompt)};
const today = localDate(new Date(), $env.GENERIC_TIMEZONE || 'UTC');
${pick.trim()}
return picked.map(({ job, sheet, pairedItem }) => ({
  json: { job_id: job.id, sheet_sha: sha256(sheet), request: prepareRequest(job, sheet, PROMPT, today, { provider: $env.AI_PROVIDER, model: $env.AI_PREPARE_MODEL }) },
  pairedItem,
}));`);
// The call, by AI_PROVIDER: Prepare to Claude's Messages API, Prepare (OpenAI-compatible) to AI_BASE_URL's Chat
// Completions. Both go on to Read prepared, which reads either answer.
const prepareCalls = () => [route('AI provider', 2, "$env.AI_PROVIDER === 'openai-compatible' ? 1 : 0"), prepareCall(), {
  ...prepareCall(), name: 'Prepare (OpenAI-compatible)',
  parameters: {
    ...prepareCall().parameters,
    url: "={{ $env.AI_BASE_URL.replace(/\\/+$/, '') }}/chat/completions", nodeCredentialType: 'openAiApi',
    sendHeaders: false, headerParameters: undefined,
  },
  credentials: CRED.openai,
}];
const prepareEdges = [
  ['Prepare jobs', 'AI provider'], ['AI provider', 'Prepare', 0], ['AI provider', 'Prepare (OpenAI-compatible)', 1],
  ['Prepare', 'Read prepared'], ['Prepare (OpenAI-compatible)', 'Read prepared'],
];
const prepareCall = () => ({
  name: 'Prepare', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
  parameters: {
    method: 'POST', url: 'https://api.anthropic.com/v1/messages',
    authentication: 'predefinedCredentialType', nodeCredentialType: 'anthropicApi',
    sendHeaders: true,
    headerParameters: { parameters: [
      { name: 'anthropic-version', value: '2023-06-01' },
      { name: 'anthropic-beta', value: 'server-side-fallback-2026-07-01' },
    ] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}',
    // Two calls start every 2 s (a batch of 10 is under way in 8 s), each given 5 minutes.
    options: { timeout: 300000, batching: { batch: { batchSize: 2, batchInterval: 2000 } } },
  },
  credentials: CRED.anthropic,
  retryOnFail: true, maxTries: 2, waitBetweenTries: 5000,
  // A failed call marks that job, not the whole run.
  onError: 'continueRegularOutput',
});
const readPreparedCode = () => code('Read prepared', `
return $input.all().map((item, i) => {
  const req = $('Prepare jobs').itemMatching(i).json;
  const r = readPrepared(item.json);
  return {
    json: {
      job_id: req.job_id, prepared: r.prepared ? { ...r.prepared, sheet_sha: req.sheet_sha } : null, failed: r.failed || null,
      uncovered_reason: r.prepared && r.prepared.uncovered.length ? uncoveredReason(r.prepared) : null,
    },
    pairedItem: i,
  };
});`);
// A failed call fails the ticked job.
const storePreparedApply = () => sql('Store prepared', `
update jobs.jobs set prepared = coalesce($2::jsonb, prepared),
  status = case when $2::jsonb is null then 'failed' else status end,
  status_reason = case when $2::jsonb is null then $3::text else status_reason end,
  status_at = case when $2::jsonb is null then now() else status_at end
where id = $1::bigint
returning id`, `$json.job_id, $json.prepared, $json.failed`);

// ---------------------------------------------------------------- digest

const digest = workflow('digest0000000001', 'digest', [
  {
    name: 'At 09:00, 13:00 and 16:00', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2,
    parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 9,13,16 * * *' }] } },
  },
  runNow,
  ...answerSheet(),
  code('Start', `
return [{ json: { state: { prepared: 0, failed: [] } } }];`),
  // Only jobs the answer sheet fully covers go in a batch. A round: the candidates, best first, then
  // prepare the ones needed to know the best 10 (Plan), or open the batch. Prepared jobs with uncovered
  // questions are skipped for good; a failed call leaves the job for the next digest. A run left with
  // nothing to send says so (No batch counts): Candidates outputs an empty item when it finds no job, as n8n
  // runs no node after one that outputs nothing, and Plan routes it, or a plan with nothing to send, there.
  sql('Candidates', `
-- A batch whose message never went out (Telegram failed) gives its jobs back after 30 minutes.
with stale as (
  update jobs.digests set closed_at = now()
  where message_id is null and closed_at is null and sent_at < now() - interval '30 minutes'
  returning id
), released as (
  update jobs.jobs set digest_id = null, digest_number = null
  where digest_id in (select id from stale) and status = 'new'
  returning id
)
select id, title, company, route, route_target, description, prepared, $1::jsonb as state
from jobs.jobs
where status = 'new' and digest_id is null and location_ok
  and score >= (select value::int from jobs.settings where key = 'threshold')
  and posted_at > now() - interval '7 days'
order by score desc, posted_at desc, id
limit 60`, `JSON.stringify($json.state)`, { alwaysOutputData: true }),
  code('Plan', `
const rows = $input.all().map((item) => item.json);
return digestStep(rows, sha256($('Answer sheet text').first().json.data)).map((json) => ({ json, pairedItem: 0 }));`),
  route('Next step', 3, `$json.kind === "prepare" ? 0 : $json.kind === "assign" ? 1 : 2`),
  prepareJobs(`
const sheet = $('Answer sheet text').first().json.data;
const picked = $input.all().map((item, i) => ({ job: item.json.job, sheet, pairedItem: i }));`),
  ...prepareCalls(),
  readPreparedCode(),
  sql('Store prepared', `
update jobs.jobs set prepared = coalesce($2::jsonb, prepared),
  status = case when $3::text is not null then 'skipped' else status end,
  status_reason = case when $3::text is not null then $3::text else status_reason end,
  status_at = case when $3::text is not null then now() else status_at end
where id = $1::bigint
returning id, $2::jsonb is null as failed`,
  `$json.job_id, $json.prepared && ($json.prepared.cover || $json.uncovered_reason) ? $json.prepared : null, $json.uncovered_reason`),
  code('Tally', `
const state = $('Plan').first().json.state;
const items = $input.all();
const failed = items.filter((item) => item.json.failed).map((item) => String(item.json.id));
return [{ json: { state: { prepared: state.prepared + items.length, failed: [...state.failed, ...failed] } } }];`),
  sql('Open batch', `
with ids as (
  select t.id::bigint as id, t.n from jsonb_array_elements_text($1::jsonb) with ordinality as t(id, n)
), batch as (
  insert into jobs.digests (message_id) select null where exists (select 1 from ids)
  returning id
), assigned as (
  update jobs.jobs j set digest_id = b.id, digest_number = ids.n
  from batch b, ids where j.id = ids.id and j.status = 'new' and j.digest_id is null
  returning j.digest_id
)
select distinct digest_id from assigned`, `JSON.stringify($json.ids)`),
  sql('Batch jobs', `
select id, digest_id, digest_number, title, company, score, reason, route, source, source_url, ${CHAT_ID} as chat_id
from jobs.jobs where digest_id = $1::bigint order by digest_number`, `$json.digest_id`),
  code('Build batch', `
const rows = $input.all().map((i) => i.json);
const id = rows[0].digest_id;
const jobs = rows.map((r) => ({ ...r, n: r.digest_number }));
return [{
  json: {
    digest_id: id, chat_id: rows[0].chat_id,
    text: digestText({ digest_id: id, jobs }),
    keyboard: replyMarkup(digestKeyboard(id, jobs.map((j) => j.n), [])),
  },
  pairedItem: rows.map((_, i) => i),
}];`),
  tgSend('Send batch'),
  sql('Save message id', `update jobs.digests set message_id = $1::bigint where id = $2::bigint`,
    `$json.result.message_id, $('Build batch').item.json.digest_id`),
  // Nothing to send: the jobs at or over the threshold of the window Candidates reads, and where they went.
  sql('No batch counts', `
with s as (select value::int as threshold from jobs.settings where key = 'threshold'),
up as (
  select j.digest_id, j.status from jobs.jobs j, s
  where j.location_ok and j.score >= s.threshold and j.posted_at > now() - interval '7 days'
)
select (select threshold from s) as threshold, ${CHAT_ID} as chat_id,
  (select count(*) from up where digest_id is not null)::int as sent,
  (select count(*) from up where digest_id is null and status = 'skipped')::int as skipped,
  (select count(*) from up where digest_id is null and status = 'new')::int as waiting`),
  code('No batch notice', `
const d = $input.first().json;
return [{ json: { chat_id: d.chat_id, text: noBatchText(d), keyboard: null }, pairedItem: 0 }];`),
  tgSend('Send notice'),
], [
  ['At 09:00, 13:00 and 16:00', 'Read answer sheet'],
  ['Run now', 'Read answer sheet'],
  ['Read answer sheet', 'Answer sheet text'],
  ['Answer sheet text', 'Start'],
  ['Start', 'Candidates'],
  ['Candidates', 'Plan'],
  ['Plan', 'Next step'],
  ['Next step', 'Prepare jobs', 0],
  ['Next step', 'Open batch', 1],
  ['Next step', 'No batch counts', 2],
  ...prepareEdges,
  ['Read prepared', 'Store prepared'],
  ['Store prepared', 'Tally'],
  ['Tally', 'Candidates'],
  ['Open batch', 'Batch jobs'],
  ['Batch jobs', 'Build batch'],
  ['Build batch', 'Send batch'],
  ['Send batch', 'Save message id'],
  ['No batch counts', 'No batch notice'],
  ['No batch notice', 'Send notice'],
]);

// ---------------------------------------------------------------- approvals

const approvals = workflow('approvals0000001', 'approvals', [
  // Telegram pushes each tap here, one update a call (setWebhook, docs/development.md), to
  // /webhook/telegram/<TELEGRAM_WEBHOOK_PATH>. n8n reads the path from its environment when it publishes the
  // workflow, so a changed path needs bin/load again, which bin/setup runs whenever TELEGRAM_WEBHOOK_PATH changes. n8n
  // itself refuses a call without the X-Telegram-Bot-Api-Secret-Token that the credential telegram-webhook holds,
  // with 403 and no run, and answers Telegram as soon as the update is in: an Apply runs for minutes, and
  // Telegram sends a call it got no answer to again.
  {
    name: 'Telegram taps', type: 'n8n-nodes-base.webhook', typeVersion: 2.1, webhookId: uuid('approvals0000001/Telegram taps/webhook'),
    parameters: {
      httpMethod: 'POST', path: "={{ 'telegram/' + $env.TELEGRAM_WEBHOOK_PATH }}", authentication: 'headerAuth',
      responseMode: 'onReceived', options: {},
    },
    credentials: CRED.telegramHook,
  },
  sql('Owner chat', `select ${CHAT_ID} as chat_id`),
  code('Read taps', `
return readTaps([$('Telegram taps').first().json.body], $input.first().json.chat_id).map((t) => ({ json: t }));`),
  code('Button taps', `
return $input.all().filter((item) => item.json.query_id).map((item) => ({ json: item.json, pairedItem: item.pairedItem }));`),
  route('Route tap', 6, `["tick", "skip", "apply", "filled", "status"].indexOf($json.kind) < 0 ? 5 : ["tick", "skip", "apply", "filled", "status"].indexOf($json.kind)`),
  // A tap older than Telegram's answer window cannot be answered; the rest still runs.
  tg('Answer taps', 'answerCallbackQuery', '{ callback_query_id: $json.query_id }', { onError: 'continueRegularOutput' }),

  // tick
  sql('Toggle tick', `
with d as (
  update jobs.digests
  set selected = case when $2::int = any(selected) then array_remove(selected, $2::int) else array_append(selected, $2::int) end
  where id = $1::bigint and message_id = $3::bigint and closed_at is null
    and exists (select 1 from jobs.jobs where digest_id = $1::bigint and digest_number = $2::int)
  returning id, message_id, selected
)
select d.id as digest_id, d.message_id, d.selected, ${CHAT_ID} as chat_id,
  (select json_agg(${BATCH_JOBS}) from jobs.jobs where digest_id = d.id) as jobs
from d`, `$json.digest_id, $json.number, $json.message_id`),
  code('Ticked batch', `
// One tap a run; were there several on one batch, only the last state would be shown.
const items = $input.all();
const last = new Map(items.map((item, i) => [String(item.json.digest_id), i]));
return [...last.values()].map((i) => {
  const d = items[i].json;
  return {
    json: {
      chat_id: d.chat_id, message_id: d.message_id,
      text: digestText({ digest_id: d.digest_id, jobs: d.jobs }),
      keyboard: replyMarkup(digestKeyboard(d.digest_id, d.jobs.map((j) => j.n), d.selected)),
    },
    pairedItem: i,
  };
});`),
  tgEdit('Show ticks'),

  // skip all
  sql('Skip batch', `
with d as (
  update jobs.digests set closed_at = now()
  where id = $1::bigint and message_id = $2::bigint and closed_at is null
  returning id, message_id
), s as (
  update jobs.jobs set status = 'skipped', status_at = now()
  where digest_id in (select id from d) and status = 'new'
  returning id
)
select d.id as digest_id, d.message_id, ${CHAT_ID} as chat_id, (select count(*) from s)::int as skipped,
  (select json_agg(${BATCH_JOBS}) from jobs.jobs where digest_id = d.id) as jobs
from d`, `$json.digest_id, $json.message_id`),
  code('Skipped batch', `
return $input.all().map((item, i) => {
  const d = item.json;
  return { json: { chat_id: d.chat_id, message_id: d.message_id, text: digestText({ ...d, state: 'skipped' }) }, pairedItem: i };
});`),
  tgEdit('Close skipped batch'),

  // apply selected
  sql('Close batch', `
with d as (
  update jobs.digests set closed_at = now()
  where id = $1::bigint and message_id = $2::bigint and closed_at is null
  returning id, message_id, selected
), s as (
  update jobs.jobs j set status = 'skipped', status_at = now()
  from d where j.digest_id = d.id and j.status = 'new' and not (j.digest_number = any(d.selected))
  returning j.id
)
select d.id as digest_id, d.message_id, d.selected, ${CHAT_ID} as chat_id, (select count(*) from s)::int as skipped,
  (select json_agg(${BATCH_JOBS}) from jobs.jobs where digest_id = d.id) as jobs
from d`, `$json.digest_id, $json.message_id`),
  code('Applied batch', `
return $input.all().map((item, i) => {
  const d = item.json;
  const ticked = d.jobs.filter((j) => d.selected.includes(j.n)).length;
  return { json: { chat_id: d.chat_id, message_id: d.message_id, text: digestText({ ...d, state: 'applying', ticked }) }, pairedItem: i };
});`),
  tgEdit('Close applied batch'),
  ...answerSheet(),
  prepareJobs(`
const picked = [];
$input.all().forEach((item, i) => {
  const d = $('Close batch').itemMatching(i).json;
  const ticked = d.jobs.filter((j) => d.selected.includes(j.n));
  for (const job of stalePrepared(ticked, sha256(item.json.data))) picked.push({ job, sheet: item.json.data, pairedItem: i });
});`),
  ...prepareCalls(),
  readPreparedCode(),
  storePreparedApply(),
  // Every ticked job, prepared now or by digest: Load ticked sits below Read answer sheet, so in execution
  // order v1 it runs once the preparing is done.
  sql('Load ticked', `
select j.id, j.route, j.prepared
from jobs.jobs j join jobs.digests d on d.id = j.digest_id
where d.id = $1::bigint and j.digest_number = any(d.selected) and j.status = 'new'
order by j.digest_number`, `$json.digest_id`),
  code('Check prepared', `
return $input.all().map((item, i) => {
  const reason = checkPrepared(item.json.prepared);
  return { json: { job_id: item.json.id, outcome: reason ? 'failed' : item.json.route, reason }, pairedItem: i };
});`),
  sql('Save outcome', `
update jobs.jobs set
  status = case when $2::text = 'failed' then 'failed' else status end,
  status_reason = case when $2::text = 'failed' then $3::text else status_reason end,
  status_at = case when $2::text = 'failed' then now() else status_at end
where id = $1::bigint
returning ${REPORT_FIELDS}, route_target, prepared, $2::text as outcome`, `$json.job_id, $json.outcome, $json.reason`),
  route('Route by outcome', 3, `["email", "form", "failed"].indexOf($json.outcome)`),

  // email
  {
    name: 'Find template', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    parameters: {
      method: 'GET', url: 'https://gmail.googleapis.com/gmail/v1/users/me/drafts',
      authentication: 'predefinedCredentialType', nodeCredentialType: 'gmailOAuth2',
      sendQuery: true,
      queryParameters: { parameters: [{ name: 'q', value: 'subject:"[template] application"' }, { name: 'maxResults', value: '1' }] },
      options: { timeout: 30000 },
    },
    credentials: CRED.gmail,
    onError: 'continueRegularOutput',
  },
  code('Template found', `
return $input.all().map((item, i) => {
  const r = item.json;
  if (r.error) return { json: { problem: 'template lookup failed: ' + clip(r.error.message || JSON.stringify(r.error), 200) }, pairedItem: i };
  const draft = (r.drafts || [])[0];
  return { json: draft ? { draft_id: draft.id } : { problem: 'template draft missing' }, pairedItem: i };
});`),
  route('Has template', 2, `$json.problem ? 1 : 0`),
  {
    name: 'Read template', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    parameters: {
      method: 'GET', url: '=https://gmail.googleapis.com/gmail/v1/users/me/drafts/{{ encodeURIComponent($json.draft_id) }}',
      authentication: 'predefinedCredentialType', nodeCredentialType: 'gmailOAuth2',
      sendQuery: true, queryParameters: { parameters: [{ name: 'format', value: 'full' }] },
      options: { timeout: 30000 },
    },
    credentials: CRED.gmail,
    onError: 'continueRegularOutput',
  },
  code('Fill template', `
return $input.all().map((item, i) => {
  const job = $('Route by outcome').itemMatching(i).json;
  const draft = item.json;
  const subject = ((draft.message && draft.message.payload && draft.message.payload.headers) || [])
    .find((h) => h.name.toLowerCase() === 'subject');
  if (draft.error || !subject || subject.value.trim() !== '[template] application') {
    return { json: { job_id: job.id, problem: 'template draft missing' }, pairedItem: i };
  }
  const t = fillTemplate(draft, job, job.prepared.cover, job.prepared.answers);
  return { json: { job_id: job.id, to: job.route_target, ...t }, pairedItem: i };
});`),
  route('Template ok', 2, `$json.problem ? 1 : 0`),
  readFile('Read CV', '/files/cv.pdf'),
  {
    name: 'CV as base64', type: 'n8n-nodes-base.extractFromFile', typeVersion: 1,
    parameters: { operation: 'binaryToPropery', binaryPropertyName: 'data', destinationKey: 'cv', options: {} },
  },
  // Built here rather than by the Gmail node, which sends HTML without a plain text alternative.
  code('Build email', `
return $input.all().map((item, i) => {
  const t = $('Fill template').itemMatching(i).json;
  const attachment = { name: 'cv.pdf', type: 'application/pdf', base64: item.json.cv };
  return { json: { raw: buildMime({ to: t.to, subject: t.subject, text: t.body, html: t.html, attachment }) }, pairedItem: i };
});`),
  {
    name: 'Send email', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    parameters: {
      method: 'POST', url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      authentication: 'predefinedCredentialType', nodeCredentialType: 'gmailOAuth2',
      sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify({ raw: $json.raw }) }}',
      options: { timeout: 60000 },
    },
    credentials: CRED.gmail,
    onError: 'continueErrorOutput',
  },
  sql('Mark applied', `
update jobs.jobs set status = 'applied', status_reason = null, status_at = now()
where id = $1::bigint
returning ${REPORT_FIELDS}`, `$('Fill template').item.json.job_id`),
  sql('Fail email job', `
update jobs.jobs set status = 'failed', status_reason = $2::text, status_at = now()
where id = $1::bigint
returning ${REPORT_FIELDS}`,
  `$('Route by outcome').item.json.id, $json.problem || ('send failed: ' + (($json.error && ($json.error.message || $json.error)) || 'unknown'))`),

  // form
  sql('Mark approved', `
update jobs.jobs set status = 'approved', status_at = now()
where id = $1::bigint and status = 'new'
returning id as job_id, digest_id, digest_number as n, title, company, route_target, prepared, status`, `$json.id`),
  code('Build to-fill', `
const chatId = $('Owner chat').first().json.chat_id;
const groups = new Map();
$input.all().forEach((item, i) => {
  const g = groups.get(String(item.json.digest_id)) || { jobs: [], items: [] };
  g.jobs.push(item.json); g.items.push(i);
  groups.set(String(item.json.digest_id), g);
});
const out = [];
for (const [digestId, g] of groups) {
  const chunks = fillMessages(digestId, g.jobs);
  chunks.forEach((text, k) => {
    const last = k === chunks.length - 1;
    out.push({
      json: { digest_id: digestId, chat_id: chatId, text, keyboard: last ? replyMarkup(fillKeyboard(g.jobs)) : null, job_ids: g.jobs.map((j) => String(j.job_id)) },
      pairedItem: g.items,
    });
  });
}
return out;`),
  tgSend('Send to-fill'),
  code('Collect to-fill', `
const groups = new Map();
$input.all().forEach((item, i) => {
  const b = $('Build to-fill').itemMatching(i).json;
  const g = groups.get(b.digest_id) || { digest_id: b.digest_id, job_ids: b.job_ids, message_ids: [], items: [] };
  g.message_ids.push(String(item.json.result.message_id)); g.items.push(i);
  groups.set(b.digest_id, g);
});
return [...groups.values()].map((g) => ({ json: { digest_id: g.digest_id, message_ids: g.message_ids, job_ids: g.job_ids }, pairedItem: g.items }));`),
  sql('Save to-fill', `
with f as (
  insert into jobs.fill_messages (digest_id, message_ids)
  values ($1::bigint, array(select jsonb_array_elements_text($2::jsonb)::bigint))
  returning id
)
update jobs.jobs j set fill_message_id = f.id
from f where j.id in (select jsonb_array_elements_text($3::jsonb)::bigint)
returning j.${REPORT_FIELDS.split(', ').join(', j.').replace('j.digest_number as n', 'j.digest_number as n')}`,
  `$json.digest_id, JSON.stringify($json.message_ids), JSON.stringify($json.job_ids)`),

  // The reply to the batch, read back once every ticked job is done: Batch outcome sits below the prepare
  // branch, so in execution order v1 it runs after all of it.
  sql('Batch outcome', `
select d.id as digest_id, d.message_id, ${CHAT_ID} as chat_id,
  json_agg(json_build_object('n', j.digest_number, 'title', j.title, 'company', j.company, 'status', j.status,
    'status_reason', j.status_reason) order by j.digest_number) as jobs
from jobs.digests d join jobs.jobs j on j.digest_id = d.id and j.digest_number = any(d.selected)
where d.id = $1::bigint
group by d.id`, `$json.digest_id`),
  code('Apply report', `
return $input.all().map((item, i) => {
  const b = item.json;
  return { json: { chat_id: b.chat_id, reply_to: b.message_id, text: applyReport(b.digest_id, b.jobs), keyboard: null }, pairedItem: i };
});`),
  tgSend('Reply to batch'),

  // /status
  sql('Status counts', `
-- This week: since Monday 00:00 in the owner's time zone (setting timezone), by when a job reached its status.
with s as (select value::int as threshold from jobs.settings where key = 'threshold'),
w as (select date_trunc('week', now() at time zone (select value from jobs.settings where key = 'timezone')) at time zone (select value from jobs.settings where key = 'timezone') as since),
b as (
  select case
      when j.status = 'new' and j.score is null then 'unscored'
      when j.status = 'new' and j.digest_id is not null then 'asked'
      when j.status = 'new' and j.location_ok and j.score >= s.threshold and j.posted_at > now() - interval '7 days' then 'up'
      when j.status = 'new' then 'not_up'
      else j.status
    end as bucket,
    j.status_at >= w.since as this_week
  from jobs.jobs j, s, w
  union all
  select 'skipped_uncovered', j.status_at >= w.since
  from jobs.jobs j, w where j.status = 'skipped' and j.status_reason like 'uncovered:%'
)
select (select threshold from s) as threshold,
  (select json_object_agg(bucket, json_build_object('week', week, 'all', total))
     from (select bucket, count(*) filter (where this_week) as week, count(*) as total from b group by bucket) x) as counts,
  (select coalesce(json_agg(json_build_object('digest_id', digest_id, 'n', digest_number, 'title', title, 'company', company,
     'link', route_target) order by digest_id, digest_number), '[]') from jobs.jobs where status = 'approved') as to_fill,
  (select coalesce(json_agg(json_build_object('digest_id', d.id, 'sent', to_char(d.sent_at at time zone (select value from jobs.settings where key = 'timezone'), 'Dy DD Mon HH24:MI'),
     'ticked', cardinality(d.selected), 'jobs', (select count(*) from jobs.jobs where digest_id = d.id)) order by d.id), '[]')
     from jobs.digests d where d.closed_at is null and d.message_id is not null) as open`),
  code('Status reply', `
return $input.all().map((item, i) => {
  const tap = $('Route tap').itemMatching(i).json;
  return { json: { chat_id: tap.chat_id, reply_to: tap.message_id, text: statusText(item.json), keyboard: null }, pairedItem: i };
});`),
  tgSend('Send status'),

  // applied / failed on the to-fill message
  sql('Mark filled', `
with upd as (
  update jobs.jobs
  set status = $2::text, status_reason = case when $2::text = 'failed' then 'failed by owner' end, status_at = now()
  where id = $1::bigint and status = 'approved' and fill_message_id is not null
  returning id, fill_message_id, status
), fm as (
  select f.* from jobs.fill_messages f where f.id in (select fill_message_id from upd)
), js as (
  select j.id, j.digest_number, j.title, j.company, j.route_target, j.prepared, coalesce(u.status, j.status) as status
  from jobs.jobs j join fm on j.fill_message_id = fm.id left join upd u on u.id = j.id
), closed as (
  update jobs.fill_messages set closed_at = now()
  where id in (select id from fm) and not exists (select 1 from js where status = 'approved')
  returning id
)
select fm.id as fill_id, fm.digest_id, fm.message_ids[array_length(fm.message_ids, 1)] as message_id,
  ${CHAT_ID} as chat_id, exists (select 1 from closed) as closed,
  (select json_agg(json_build_object('job_id', id, 'n', digest_number, 'title', title, 'company', company,
    'route_target', route_target, 'prepared', prepared, 'status', status)) from js) as jobs
from fm`, `$json.job_id, $json.outcome`),
  code('Marked to-fill', `
const items = $input.all();
const last = new Map(items.map((item, i) => [String(item.json.fill_id), i]));
return [...last.values()].map((i) => {
  const f = items[i].json;
  const chunks = fillMessages(f.digest_id, f.jobs);
  return { json: { chat_id: f.chat_id, message_id: f.message_id, text: chunks[chunks.length - 1], keyboard: replyMarkup(fillKeyboard(f.jobs)) }, pairedItem: i };
});`),
  tgEdit('Show marks'),
], [
  ['Telegram taps', 'Owner chat'],
  ['Owner chat', 'Read taps'],
  ['Read taps', 'Button taps'],
  ['Read taps', 'Route tap'],
  ['Button taps', 'Answer taps'],
  ['Route tap', 'Status counts', 4],
  ['Status counts', 'Status reply'],
  ['Status reply', 'Send status'],
  ['Route tap', 'Toggle tick', 0],
  ['Route tap', 'Skip batch', 1],
  ['Route tap', 'Close batch', 2],
  ['Route tap', 'Mark filled', 3],
  ['Toggle tick', 'Ticked batch'],
  ['Ticked batch', 'Show ticks'],
  ['Skip batch', 'Skipped batch'],
  ['Skipped batch', 'Close skipped batch'],
  ['Close batch', 'Applied batch'],
  ['Applied batch', 'Close applied batch'],
  ['Close batch', 'Read answer sheet'],
  ['Close batch', 'Load ticked'],
  ['Close batch', 'Batch outcome'],
  ['Batch outcome', 'Apply report'],
  ['Read answer sheet', 'Answer sheet text'],
  ['Answer sheet text', 'Prepare jobs'],
  ...prepareEdges,
  ['Read prepared', 'Store prepared'],
  ['Load ticked', 'Check prepared'],
  ['Check prepared', 'Save outcome'],
  ['Save outcome', 'Route by outcome'],
  ['Route by outcome', 'Find template', 0],
  ['Route by outcome', 'Mark approved', 1],
  ['Find template', 'Template found'],
  ['Template found', 'Has template'],
  ['Has template', 'Read template', 0],
  ['Has template', 'Fail email job', 1],
  ['Read template', 'Fill template'],
  ['Fill template', 'Template ok'],
  ['Template ok', 'Read CV', 0],
  ['Template ok', 'Fail email job', 1],
  ['Read CV', 'CV as base64'],
  ['CV as base64', 'Build email'],
  ['Build email', 'Send email'],
  ['Send email', 'Mark applied', 0],
  ['Send email', 'Fail email job', 1],
  ['Mark approved', 'Build to-fill'],
  ['Build to-fill', 'Send to-fill'],
  ['Send to-fill', 'Collect to-fill'],
  ['Collect to-fill', 'Save to-fill'],
  ['Apply report', 'Reply to batch'],
  ['Mark filled', 'Marked to-fill'],
  ['Marked to-fill', 'Show marks'],
]);

// ---------------------------------------------------------------- telegram
// One Bot API call, a method and its JSON body in, Telegram's answer out, for digest and approvals. n8n's own
// Retry On Fail waits at most 5 s between tries, so the loop is here: a call with no answer (a reset or refused
// connection, a timeout), or answered 429 or 5xx, is tried again after 10, 30 and 60 s; then, or on any other 4xx, the
// run fails with the error, and so the caller's node. Waits under 65 s stay in the run, which is never parked. Called
// through HTTP Request: the Telegram node takes no built keyboard (its inline keyboard is a fixed form), and the
// telegramApi credential cannot sign an HTTP Request (the token goes in the URL path), so the token comes from the
// container's environment. No error workflow: errors would hear of every failed call, those a caller goes on past too,
// and the caller's own failure reaches it already.

const telegram = workflow(TELEGRAM, 'telegram', [
  {
    name: 'Telegram call', type: 'n8n-nodes-base.executeWorkflowTrigger', typeVersion: 1.1,
    parameters: { inputSource: 'workflowInputs', workflowInputs: { values: [{ name: 'method' }, { name: 'body' }] } },
  },
  {
    name: 'Call Telegram', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    parameters: {
      method: 'POST', url: "=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/{{ $('Telegram call').first().json.method }}",
      sendBody: true, specifyBody: 'json', jsonBody: "={{ $('Telegram call').first().json.body }}",
      // Any status comes out to be read, and no answer as { error }.
      options: { timeout: 30000, response: { response: { fullResponse: true, neverError: true } } },
    },
    onError: 'continueRegularOutput',
  },
  code('Read answer', `
return [{ json: telegramNext($input.first().json, $runIndex, $('Telegram call').first().json.method) }];`),
  route('Next', 3, `$json.wait ? 1 : $json.error ? 2 : 0`),
  code('Answer', `
return [{ json: $input.first().json.answer }];`),
  {
    name: 'Wait', type: 'n8n-nodes-base.wait', typeVersion: 1.1, webhookId: uuid(`${TELEGRAM}/Wait/webhook`),
    parameters: { resume: 'timeInterval', amount: '={{ $json.wait }}', unit: 'seconds' },
  },
  {
    name: 'Fail', type: 'n8n-nodes-base.stopAndError', typeVersion: 1,
    parameters: { errorType: 'errorMessage', errorMessage: '={{ $json.error }}' },
  },
], [
  ['Telegram call', 'Call Telegram'],
  ['Call Telegram', 'Read answer'],
  ['Read answer', 'Next'],
  ['Next', 'Answer', 0],
  ['Next', 'Wait', 1],
  ['Next', 'Fail', 2],
  ['Wait', 'Call Telegram'],
]);
delete telegram.settings.errorWorkflow;

for (const wf of [digest, approvals, telegram]) {
  writeFileSync(`${repo}/workflows/${wf.name}.json`, JSON.stringify(wf, null, 2) + '\n');
}
