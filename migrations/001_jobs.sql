-- The job tracker, beside n8n's own tables in database n8n. bin/setup applies each file here once, in order, and
-- seeds jobs.settings from .env and files/profile.md; the workflows read and write it through the credential jobs-db.
create schema jobs;

-- The owner's settings (README), as n8n's community edition has no variables.
create table jobs.settings (
  key text primary key,
  value text not null
);

-- One Telegram batch of up to 10 jobs.
create table jobs.digests (
  id bigserial primary key,
  message_id bigint,                      -- the batch message
  selected int[] not null default '{}',   -- ticked numbers, 1..10
  sent_at timestamptz not null default now(),
  closed_at timestamptz                   -- Apply selected or Skip all
);

-- One Apply's to-fill list of form jobs, in as many messages as Telegram's 4096 characters need.
create table jobs.fill_messages (
  id bigserial primary key,
  digest_id bigint not null references jobs.digests,
  message_ids bigint[] not null,          -- the last one carries the buttons
  sent_at timestamptz not null default now(),
  closed_at timestamptz                   -- every job marked
);

create table jobs.jobs (
  id bigserial primary key,
  source text not null check (source ~ '^[a-z0-9-]+$'),  -- the collector's name: collect-<source>
  source_url text not null unique,
  title text not null,
  company text not null,
  apply_url text,
  apply_email text,
  description text not null,
  allowed_location text,                  -- null: unknown (HN)
  posted_at timestamptz not null,
  created_at timestamptz not null default now(),
  -- scoring (process-jobs)
  claimed_at timestamptz,
  attempts int not null default 0,        -- at most 3
  score int check (score between 0 and 100),
  reason text,
  red_flags jsonb,
  location_ok boolean,
  route text check (route in ('email', 'form')),
  route_target text,                      -- the email address or the form link
  -- asking and applying (digest, approvals)
  digest_id bigint references jobs.digests,
  digest_number int check (digest_number between 1 and 10),
  fill_message_id bigint references jobs.fill_messages,
  prepared jsonb,                         -- {"cover": "...", "answers": [{"question": "...", "answer": "..."}], "uncovered": ["..."]}
  status text not null default 'new' check (status in ('new', 'skipped', 'approved', 'applied', 'failed', 'replied')),
  status_reason text,                     -- why failed
  status_at timestamptz not null default now()
);

-- The dedupe beside source_url: the collectors insert with ON CONFLICT DO NOTHING, no target, so either stops a row.
create unique index jobs_company_title on jobs.jobs (lower(company), lower(title));

