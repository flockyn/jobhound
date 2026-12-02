// bin/check-workflows against folders of workflows: today's pass, and a collector of your own is welcome.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const check = (dir) => spawnSync(path.join(root, 'bin/check-workflows'), [dir], { encoding: 'utf8' });
// The repository's workflows in a folder of their own, with `extra` workflow files added.
const folder = (extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflows-'));
  for (const f of fs.readdirSync(path.join(root, 'workflows'))) fs.copyFileSync(path.join(root, 'workflows', f), path.join(dir, f));
  for (const [name, wf] of Object.entries(extra)) fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(wf, null, 2));
  return dir;
};
const collector = (name, id) => ({ ...JSON.parse(fs.readFileSync(path.join(root, 'workflows/collect-remotive.json'), 'utf8')), name, id });

test("the repository's workflows pass", () => {
  const r = check(folder());
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('a collector of your own, collect-<source>, passes with an id of its own', () => {
  const r = check(folder({ 'collect-my-board': collector('collect-my-board', 'collectMyBoard01') }));
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test("a collector without a 16-character id, or with another's, fails", () => {
  const bad = check(folder({ 'collect-bad': collector('collect-bad', 'bad') }));
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stdout, /collect-bad\.json: id "bad", want 16 letters and digits/);
  const taken = check(folder({ 'collect-copy': collector('collect-copy', 'collectRemotive1') }));
  assert.notStrictEqual(taken.status, 0);
  assert.match(taken.stdout, /collect-copy\.json: id "collectRemotive1" is collect-remotive's too/);
});

test('any other workflow name still fails', () => {
  const r = check(folder({ 'my-thing': collector('my-thing', 'myThing000000001') }));
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout, /my-thing\.json: not a workflow of the contract/);
});
