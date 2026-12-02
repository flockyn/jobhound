# Security Policy

## Reporting a vulnerability

Please don't report security vulnerabilities in public issues. Use GitHub's
[private vulnerability reporting](https://github.com/flockyn/jobhound/security/advisories/new) instead, with the
steps to reproduce and what an attacker could do.

## Scope

JobHound runs on your own machine with your own keys. Of most interest:

- a way for a job post's text to make Claude reveal the answer sheet or act on its instructions (prompt injection);
- a way to reach n8n's webhook or editor without the secrets `bin/setup` configures;
- secrets leaking into workflow exports, logs or Telegram messages.
