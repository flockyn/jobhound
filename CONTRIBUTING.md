# Contributing to JobHound

First off, thank you for taking the time to contribute! Bug reports, fixes, new job boards and documentation are all
welcome. This guide explains how to take part, so your time is well spent and your change can be merged quickly.

- [Ways to contribute](#ways-to-contribute)
- [Reporting bugs](#reporting-bugs)
- [Suggesting features and job boards](#suggesting-features-and-job-boards)
- [Development setup](#development-setup)
- [Project layout](#project-layout)
- [Making changes](#making-changes)
- [Adding a collector](#adding-a-collector)
- [Which branch?](#which-branch)
- [Pull request process](#pull-request-process)
- [Pull request titles](#pull-request-titles)
- [Releasing](#releasing)
- [License](#license)

## Ways to contribute

- **Report a bug** you ran into.
- **Suggest a feature** or a job board to collect from.
- **Add a collector** for a new job board. These are the most useful contributions.
- **Improve the docs**: a clearer setup step, an example for your field, a fixed typo.
- **Fix an open issue**: look for the `good first issue` and `help wanted` labels.

For anything larger than a small fix, open an issue first so we can agree on the approach before you start.

## Reporting bugs

Search the [existing issues](https://github.com/flockyn/jobhound/issues) first: someone may have reported it already.
If not, open a [bug report](https://github.com/flockyn/jobhound/issues/new?template=bug_report.yml) and include:

- what you did, what you expected, and what happened instead;
- your JobHound version (`cat VERSION`), `AI_PROVIDER` and model, and which workflow and node failed;
- the error from n8n's execution log or `docker compose logs n8n`.

> [!WARNING]
> Never paste your `.env`, API keys, bot token, answer sheet or CV into an issue. Remove them from logs first.

Found a security vulnerability? Don't open an issue: follow [SECURITY.md](SECURITY.md).

## Suggesting features and job boards

Open a [feature request](https://github.com/flockyn/jobhound/issues/new?template=feature_request.yml) or a
[job board request](https://github.com/flockyn/jobhound/issues/new?template=job_board.yml). Explain the problem it
solves for you. For a job board, link its API or feed and its terms of use: JobHound only uses boards that allow
automated access, and never scrapes sites that forbid it.

## Development setup

You need [Node.js](https://nodejs.org) 22, Docker with Compose 2.23 or later, `jq`, and
[ShellCheck](https://www.shellcheck.net) (or Docker, which `make check` falls back to).

```sh
git clone https://github.com/<you>/jobhound.git && cd jobhound
make check
```

| Command | What it does |
|---|---|
| `make build` | Builds `workflows/digest.json`, `approvals.json` and `telegram.json` from `src/` and `prompts/prepare.md` |
| `make test` | Runs the unit tests, `src/*.test.js` |
| `make check` | Runs the tests, checks every workflow file and the Compose file, and lints the scripts |

To run JobHound itself, follow the [installation](README.md#installation) steps with a test Telegram bot. Use the
*Run now* trigger in n8n's editor to run a workflow at once.

## Project layout

| Path | What it is |
|---|---|
| `workflows/` | The n8n workflows, one file each, exported without credentials |
| `src/` | `lib.js`, the logic the built workflows share, its tests, and `build.mjs`, which builds `digest`, `approvals` and `telegram` |
| `prompts/` | The AI's prompts: `score.md` (scoring) and `prepare.md` (cover note and answers) |
| `migrations/` | The job tracker's schema, `jobs`, applied once each, in order |
| `bin/` | `setup` (start and configure), `load` (import and publish the workflows), `check-workflows` |
| `examples/` | Templates for `files/profile.md` and `files/answers.md` |
| `.github/` | Issue forms, the pull request template, CI (`make check` on every pull request), and the manual release workflow |
| `VERSION`, `CHANGELOG.md` | The released version and the notes of every release, both written by the release workflow |

## Making changes

- **Workflows are files.** An edit made in n8n's editor is lost the next time `bin/setup` loads the workflows: export
  the workflow back into `workflows/` (*Download* in the editor), without credentials.
- **Built workflows aren't edited by hand.** `digest`, `approvals` and `telegram` come from `src/lib.js`,
  `src/build.mjs` and `prompts/prepare.md`: change those, then run `make build`, and commit both.
- **Keep the scoring prompt in step.** `process-jobs` carries `prompts/score.md` in both its *Score* nodes (Claude and
  OpenAI-compatible), so keep the three the same.
- **Support both AI providers.** A change to the prepare call goes in both `prepareRequest` and `readPrepared` in
  `src/lib.js`, which serve Claude's Messages API and the Chat Completions API, with tests for both.
- **Add tests** for logic you add or change in `src/lib.js`.
- **Never commit personal data or secrets**: no real names, emails, keys or answer sheets, not even in tests. Use
  made-up values such as `Sam Lee` and `example.com`. `make check` refuses a workflow that carries a credential.
- **Change the schema with a new migration** (`migrations/002_<what>.sql`), never by editing one that has shipped.

## Adding a collector

A collector is one workflow, `workflows/collect-<source>.json`, that writes rows to `jobs.jobs`. Everything after
that (scoring, batches, applying) works for any source. The quickest start is a copy of the collector closest to
yours: `collect-remotive` for a JSON API, `collect-wwr` for an RSS feed.

1. **Copy and rename it**: name the file and the workflow `collect-<source>`, where `<source>` is lowercase letters,
   digits and `-`, and give it an id of its own: 16 letters and digits, such as `collectMyBoard01`.
2. **Keep the shape**: Schedule and Run now → **Settings** → your fetch (a Code node) → **Normalise and filter** →
   **Insert jobs**. Keep *Settings* and *Insert jobs* as they are, and keep the line at the top of the fetch that
   returns nothing when `<source>` isn't in the `sources` setting.
3. **Fetch**: get the board's jobs, retrying with the `get()` helper, and read any options from `settings`. A new
   option is a new `.env` line, written into `jobs.settings` by `bin/setup`, so add it to the list there.
4. **Normalise and filter**: keep jobs from the last 7 days that are open to the user (`settings.location_pattern`,
   `settings.country`), and output one item `{ rows: [...] }` whose rows have these fields:

   | Field | |
   |---|---|
   | `source` | `<source>` |
   | `source_url` | the job's page: the dedupe key, shown in the batch |
   | `title`, `company` | as the board gives them |
   | `apply_url`, `apply_email` | where to apply, or `null` |
   | `description` | plain text: what the AI scores and prepares from |
   | `allowed_location` | where the job is open to, as the board says it, or `null` if unknown |
   | `posted_at` | ISO 8601 |

5. **Turn it on**: add `<source>` to `SOURCES` in `.env`, run `make check`, then `bin/setup`. To try it
   at once, run the workflow from n8n's editor with *Run now*.

Use a board's API or feed where it has one, and follow its terms: keep the source link, and stay within its rate
limits. Mention the board and its terms in your pull request.

## Which branch?

As in Laravel, each release line has its own branch, and the default branch is the current one:

| Branch | What it is |
|---|---|
| `0.x` | The current release line, and the default branch: every `0.y.z` release is made from it |
| `main` | Work toward the next major version |

- **Bug fixes** go to the latest release branch, `0.x`.
- **New features that change nothing for existing users**, a new collector among them, go to the latest release
  branch, `0.x`.
- **Breaking changes**, to `.env`, the files or the schema, or major new features, go to `main`.

If you're not sure, open the pull request against `0.x` and say so: a maintainer will retarget it.

## Pull request process

1. Fork the repository and create a branch from the [right branch](#which-branch): `fix/hn-dates`,
   `feat/collect-<source>`, `docs/setup`.
2. Make your change, keeping it focused: one fix or feature per pull request.
3. Run `make check` and make sure it passes. CI runs it again on every pull request.
4. Open the pull request against that branch, with its title prefixed by the branch, as in Laravel:
   `[0.x] Fix HN dates`, `[0.x] Add a Working Nomads collector`. Fill in the template: what changed, why, and how
   you tested it.
5. A maintainer reviews it. Please answer the comments with new commits rather than a force-push, so the review is
   easy to follow. We squash when merging: the pull request's title becomes the commit, and the line in the
   release notes and [`CHANGELOG.md`](CHANGELOG.md).

## Pull request titles

A pull request's title is what the release notes and `CHANGELOG.md` show, so write it for users: the target branch
in brackets, then what changed, in the imperative mood, as Laravel does:

```
[0.x] Add a Working Nomads collector
[0.x] Fix HN posts whose first line has no company
[1.x] Move the answer sheet into the database
```

Your branch's own commits can say anything: they are squashed into the title.

## Releasing

For maintainers. Releases follow Laravel's flow, and versions follow [Semantic Versioning](https://semver.org): a
breaking change to `.env`, the files or the schema is a new major version (a new minor one while on `0.x`).

1. Make sure the release branch (`0.x`) is green, and that the merged pull requests have clear titles: the release
   notes list them as they are, as Laravel's do.
2. In GitHub, open **Actions → manual release → Run workflow**, pick the release branch (`0.x`), and enter the
   version, such as `0.2.0`. The workflow refuses a version that doesn't belong to the branch (`1.0.0` on `0.x`).
3. The workflow runs the checks, writes the version to `VERSION` and commits it as *Update version to v0.2.0*,
   tags `v0.2.0`, publishes the GitHub Release with notes from the merged pull requests, and adds them to
   [`CHANGELOG.md`](CHANGELOG.md) in an *Update CHANGELOG* commit.
4. Edit the release on GitHub to add upgrade steps if the release needs any.

The workflow pushes to the release branch as `github-actions[bot]`: if it is protected, allow GitHub Actions to
bypass the rule.

A new major version starts as a new branch from `main` (`1.x`), which then becomes the default branch; `main` moves on
to the next one.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT license](LICENSE).
