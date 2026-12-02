<!-- Title: the target branch in brackets, then what changed, as in Laravel: "[0.x] Fix HN dates". -->

## What does this change?

<!-- A short description of the change, and the issue it closes, if any: "Closes #123". -->

## Why?

<!-- The problem it solves, or the use case behind it. -->

## How was it tested?

<!-- make check, plus how you ran it: a workflow run with Run now, a job board fetched, a batch on a test bot... -->

## Checklist

- [ ] `make check` passes.
- [ ] Changed `src/` or `prompts/prepare.md`? I ran `make build` and committed the built workflows.
- [ ] Changed logic in `src/lib.js`? I added or updated tests.
- [ ] Changed the prepare call? It works with both AI providers.
- [ ] Changed the schema? It's a new file in `migrations/`.
- [ ] No personal data, secrets or credentials, including in tests and workflow exports.
- [ ] Updated the README or CONTRIBUTING.md if behaviour or settings changed.
