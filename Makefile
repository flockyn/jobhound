.PHONY: build test check

## build   Write workflows/digest.json, approvals.json and telegram.json from src/ and prompts/prepare.md
build:
	node src/build.mjs

## test    Test the built workflows' logic
test:
	node --test src/*.test.js

## check   Test, then check the workflow exports, the Compose file and the scripts
check: test
	bin/check-workflows
	N8N_BASE_URL=https://x TELEGRAM_BOT_TOKEN=x TELEGRAM_WEBHOOK_PATH=x POSTGRES_PASSWORD=x N8N_ENCRYPTION_KEY=x \
		docker compose config -q
	if command -v shellcheck >/dev/null; then shellcheck bin/setup bin/load bin/check-workflows .github/scripts/commit-file; \
	else docker run --rm -v "$$PWD:/mnt:ro" -w /mnt koalaman/shellcheck:stable bin/setup bin/load bin/check-workflows .github/scripts/commit-file; fi
