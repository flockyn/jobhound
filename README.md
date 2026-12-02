<h1 align="center">JobHound</h1>

<p align="center">
  <strong>A self-hosted job hunt in n8n: remote jobs found, scored by AI, and applied to with one tap on Telegram.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="https://n8n.io"><img src="https://img.shields.io/badge/n8n-2.48-EA4B71.svg" alt="n8n 2.48"></a>
  <a href="#choosing-an-ai"><img src="https://img.shields.io/badge/AI-Claude%20%7C%20OpenAI--compatible-D97757.svg" alt="AI: Claude or OpenAI-compatible"></a>
  <a href="https://docs.docker.com/compose/"><img src="https://img.shields.io/badge/runs%20on-Docker%20Compose-2496ED.svg" alt="Docker Compose"></a>
</p>

<p align="center">
  <a href="#about-jobhound">About</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#supported-sources">Sources</a> ·
  <a href="#installation">Installation</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#choosing-an-ai">AI</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#upgrading">Upgrading</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

## About JobHound

JobHound collects remote jobs from public boards, has an AI score each one against your profile, and sends the
best ones to Telegram in batches of 10. You tick the ones you want, and the AI writes a short cover note and answers
the screening questions **using only the facts in your answer sheet**. Jobs that apply by email go out from your
Gmail with your CV. For form jobs you get a ready-to-paste list.

It works for any field, not just software: you choose the boards, categories, search terms and the profile jobs are
scored against.

- **Any field**: design, support, marketing, engineering... each board's categories and search terms are settings.
- **Only jobs open to you**: filtered by country, region and time zone before the AI sees them.
- **Scored against your own profile**: a score from 0 to 100, a one-line reason and red flags for every job.
- **You decide**: nothing is sent without your tap on Telegram.
- **No made-up answers**: if your answer sheet doesn't cover a question, the job isn't sent; it comes back
  listing the facts to add.
- **Any AI**: Claude by default, or any OpenAI-compatible API: OpenAI, Gemini, OpenRouter, Groq, or a local model
  with Ollama.
- **Self-hosted**: n8n and Postgres in Docker Compose, your data on your machine.
- **Extensible**: a new board is one workflow file ([Adding a collector](CONTRIBUTING.md#adding-a-collector)).

## How it works

```mermaid
flowchart LR
  subgraph boards[Job boards]
    direction TB
    himalayas[Himalayas]
    remotive[Remotive]
    wwr[We Work Remotely]
    hn[HN Who is hiring]
  end
  boards -->|collect-*: last 7 days,<br/>open to your location| db[(jobs.jobs)]
  db -->|process-jobs, every 15 min| score[AI scores<br/>against profile.md]
  score --> db
  db -->|digest: 09:00, 13:00, 16:00| tg[Telegram batch of 10]
  tg -->|you tick jobs,<br/>Apply selected| prep[AI prepares from<br/>answers.md only]
  tg -->|Skip all| skipped([skipped])
  prep -->|a question it can't answer| failed([failed: add the fact,<br/>tick it again])
  prep -->|email job| gmail[Gmail sends,<br/>CV attached]
  prep -->|form job| fill[To-fill list:<br/>you submit it]
  gmail --> applied([applied])
  fill -->|Applied / Failed| applied
```

## Supported sources

None needs an account. Each job keeps its source URL, shown in its batch.

| Source | What it fetches | Setting | Fields |
|---|---|---|---|
| [Himalayas](https://himalayas.app) | Search API, newest first, last 7 days | `HIMALAYAS_TERMS`, `COUNTRY_CODE`, `UTC_OFFSET` | Any: it is a free-text search |
| [Remotive](https://remotive.com) | Public API, one call per category | `REMOTIVE_CATEGORIES` | software-dev, design, marketing, sales-business, customer-support, product, data, devops, finance, hr, qa, writing, all-others |
| [We Work Remotely](https://weworkremotely.com) | One RSS feed per category | `WWR_CATEGORIES` | back-end-programming, full-stack-programming, front-end-programming, design, customer-support, sales-and-marketing, product, management-and-finance, devops-sysadmin, all-other-remote |
| [HN "Who is hiring"](https://news.ycombinator.com/submitted?id=whoishiring) | The monthly thread's top-level comments that say REMOTE | none | Mostly tech: leave `hn` out of `SOURCES` otherwise |

Remotive asks for at most about 4 calls a day and the collector runs twice a day, so keep it to two categories.

Only jobs that are open to you are kept. Remotive and WWR jobs must match `LOCATION_PATTERN`, or list your `COUNTRY`
(WWR). Himalayas jobs must have no country limit or include `COUNTRY`, and no time zone limit or include
`UTC_OFFSET`. HN posts give no location, so the AI decides it from the text when scoring.

## Requirements

- Docker with Compose 2.23 or later, `jq` and `curl`. 1.5 GB of memory is enough.
- A public HTTPS address in front of `127.0.0.1:5678`: a reverse proxy (Caddy, nginx) or a tunnel (Cloudflare
  Tunnel, Tailscale Funnel). Telegram's webhook and Gmail's sign-in need it. Put access control on the editor
  (`/`), and leave `/webhook/` open: n8n checks Telegram's secret token on every call.
- An AI: a [Claude API key](https://console.anthropic.com), or any OpenAI-compatible API ([Choosing an AI](#choosing-an-ai)).
- A Telegram bot from [@BotFather](https://t.me/BotFather), and your chat id.
- Optional, for jobs that apply by email: a Google Cloud OAuth client (type Web application) with the Gmail API
  turned on, and redirect URI `<N8N_BASE_URL>/rest/oauth2-credential/callback`.

## Installation

```sh
git clone https://github.com/flockyn/jobhound.git && cd jobhound
cp .env.example .env && chmod 600 .env   # fill it in
cp examples/profile.md files/profile.md   # who you are and what you want, for scoring
cp examples/answers.md files/answers.md   # your facts, for applications
cp ~/my-cv.pdf files/cv.pdf              # attached to email applications
bin/setup
```

`bin/setup` is safe to rerun, and is how you apply any change to `.env` or `files/profile.md`. It applies the
database migrations, writes the settings, creates n8n's owner login and its credentials, loads and publishes the
workflows, and points Telegram's webhook at n8n.

Then, once:

1. **Gmail** (optional): open n8n at `N8N_BASE_URL`, sign in with `N8N_OWNER_EMAIL`, open the credential `gmail`
   and click *Sign in with Google*, using the address your CV gives.
2. **The email template**: in that Gmail account, create a draft with the subject `[template] application`. Its
   body's first line is `Subject: …`, the subject of the email to send, and the rest is the body. `{{title}}`,
   `{{company}}` and `{{cover_note}}` are filled in for each job. `{{answers}}`, on a line of its own, becomes the
   job's screening questions and answers, or nothing. The formatted body is sent, so bold text and links stay.
3. **`/status`** (optional): send `/status` to the bot to see the jobs per status. To have Telegram suggest the
   command, call `setMyCommands` once:
   `curl -s "https://api.telegram.org/bot$TOKEN/setMyCommands" -H 'content-type: application/json' -d '{"commands":[{"command":"status","description":"Jobs at a glance"}]}'`

## Configuration

Everything is in `.env`, and [`.env.example`](.env.example) explains each line. Rerun `bin/setup` after a change.

### Collectors and filters

| Setting | What it does |
|---|---|
| `SOURCES` | The boards to run, of `himalayas`, `remotive`, `wwr`, `hn` |
| `HIMALAYAS_TERMS` | Himalayas search terms, comma-separated |
| `REMOTIVE_CATEGORIES` | Remotive category slugs (at most two: Remotive allows about 4 calls a day) |
| `WWR_CATEGORIES` | We Work Remotely category slugs |
| `COUNTRY`, `COUNTRY_CODE` | Where you live, as the boards write it, and its ISO code |
| `UTC_OFFSET` | Your UTC offset, for Himalayas' time zone limits |
| `LOCATION_PATTERN` | A regular expression a job's allowed location must match (Remotive, WWR) |

### Batches

| Setting | What it does |
|---|---|
| `TIMEZONE` | Your IANA time zone: the batches go out at 09:00, 13:00 and 16:00 there |
| `THRESHOLD` | The lowest score, 0 to 100, that goes in a batch |

### Examples

**A product designer in Germany**

```sh
SOURCES=himalayas,remotive,wwr
HIMALAYAS_TERMS=product designer,ux designer
REMOTIVE_CATEGORIES=design
WWR_CATEGORIES=design
COUNTRY=Germany
COUNTRY_CODE=DE
UTC_OFFSET=1
LOCATION_PATTERN=worldwide|anywhere|global|europe|emea|germany|cet
TIMEZONE=Europe/Berlin
```

**A frontend developer in Brazil**

```sh
SOURCES=himalayas,remotive,wwr,hn
HIMALAYAS_TERMS=frontend developer,react
REMOTIVE_CATEGORIES=software-dev
WWR_CATEGORIES=front-end-programming,full-stack-programming
COUNTRY=Brazil
COUNTRY_CODE=BR
UTC_OFFSET=-3
LOCATION_PATTERN=worldwide|anywhere|global|latam|americas|brazil|(utc|gmt) ?- ?0?3
TIMEZONE=America/Sao_Paulo
```

## Choosing an AI

Two calls use the AI: scoring every new job (many short calls, so a fast, cheap model) and preparing the jobs you
tick (few calls that must follow the rules exactly, so a strong model).

| Setting | What it does |
|---|---|
| `AI_PROVIDER` | `anthropic` (the default) or `openai-compatible` |
| `ANTHROPIC_API_KEY` | For `anthropic` |
| `AI_BASE_URL`, `AI_API_KEY` | For `openai-compatible`: the API's base URL, and its key (empty for Ollama) |
| `AI_SCORE_MODEL`, `AI_PREPARE_MODEL` | The two models. Empty for Claude: `claude-haiku-5-5` and `claude-sonnet-5-5` |

```sh
# OpenAI
AI_PROVIDER=openai-compatible
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=sk-...
AI_SCORE_MODEL=gpt-5-mini
AI_PREPARE_MODEL=gpt-5

# Ollama on the same machine, no key, no cost
AI_PROVIDER=openai-compatible
AI_BASE_URL=http://host.docker.internal:11434/v1
AI_SCORE_MODEL=qwen3:8b
AI_PREPARE_MODEL=qwen3:32b
```

Gemini (`https://generativelanguage.googleapis.com/v1beta/openai`), OpenRouter (`https://openrouter.ai/api/v1`),
Groq, DeepSeek and LM Studio work the same way. The model must support JSON-schema output (`response_format`).

> [!IMPORTANT]
> Claude is the tested default. The rule that matters most, never inventing a fact and listing every question
> the answer sheet does not cover, depends on the model following instructions closely. Small local models are more
> likely to make up an answer, and that answer goes out under your name. With another model, check the first few
> prepared applications before you trust it, and consider a higher `THRESHOLD`.

## Usage

- Batches arrive at 09:00, 13:00 and 16:00 in `TIMEZONE`, at most 30 jobs a day. A run with nothing to send says so,
  with the counts.
- Getting too many weak jobs? Raise `THRESHOLD`. Getting too few? Lower it, widen `LOCATION_PATTERN`, or add terms
  and categories. Then rerun `bin/setup`.
- Send `/status` to the bot for the jobs per status.
- Mark a reply by hand:
  `docker compose exec postgres psql -U n8n -d n8n -c "update jobs.jobs set status = 'replied', status_at = now() where id = 42"`
- Back up the database with
  `docker compose exec -T postgres pg_dump -U n8n -d n8n -Fc > jobhound-$(date +%F).dump`, and keep
  `N8N_ENCRYPTION_KEY`: the credentials can't be read without it.

## Upgrading

Each version is a [release](https://github.com/flockyn/jobhound/releases), and [`CHANGELOG.md`](CHANGELOG.md) lists what changed
in each. `cat VERSION` shows the version you run. To upgrade, fetch the release and rerun setup, which applies any
new migration and reloads the workflows:

```sh
git fetch --tags && git checkout v0.2.0   # the release you want, from the releases page
bin/setup
```

Read the release notes first: a breaking change says what to update in `.env` or your files.

## Roadmap

- **LinkedIn**, through its job alert emails read from Gmail: LinkedIn has no public jobs API and does not allow
  scraping.
- More boards. [Adding a collector](CONTRIBUTING.md#adding-a-collector) is one workflow file; pull requests are
  welcome.

Ideas and requests go in [issues](https://github.com/flockyn/jobhound/issues).

## Contributing

Contributions are welcome, new collectors most of all. Read the [contribution guide](CONTRIBUTING.md) for how the
project is laid out, how to add a collector, and how to run the checks.

## Security Vulnerabilities

If you find a security vulnerability in JobHound, please report it privately as described in
[SECURITY.md](SECURITY.md), not in a public issue.

## License

JobHound is open-source software licensed under the [MIT license](LICENSE).
