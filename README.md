# Requirement Tool

An open-source requirements management platform in the spirit of DOORS Next and Polarion: document-style authoring on top of atomic, versioned, permanently identified requirements, with compliance-grade history and audit.

The full product brief is in [`agent_instructions.md`](agent_instructions.md). This repository implements **Phase 1** (core repository and dual authoring) and **Phase 2** (traceability, suspect links and baselines). The designs and their invariants are in [`docs/phase1-design.md`](docs/phase1-design.md) and [`docs/phase2-design.md`](docs/phase2-design.md). A walkthrough of the Phase 2 features is in [`docs/tutorial-phase2.md`](docs/tutorial-phase2.md).

New to the tool? Start with the step-by-step [tutorial](docs/tutorial.md).

## What works today

- Projects with members and four roles (admin, author, reviewer, viewer).
- Custom item types per project with typed attributes, statuses and locked statuses. Schemas can only grow, so history always stays valid.
- Artifacts with human-readable IDs (`SYS-0042`), numbered per project. An admin can correct IDs until the project's first baseline; from then on they are frozen and deleted IDs are never reused. Rich-text bodies and an immutable version for every change.
- Documents as ordered trees of artifacts, with a **document view** (LiveDoc style, inline TipTap editing) and a **grid view** (hierarchical table, column picker, filters, inline cell editing). Artifacts can be reused across documents.
- Optimistic locking on every update (`If-Match` / `ETag`).
- A tamper-evident, hash-chained audit log of every change, with a verify button.
- History tables are append-only and hard deletes are blocked **in the database itself**, not only in the API.
- Typed, bidirectional traceability links (satisfies, derives from, verifies, mitigates, implements, plus your own).
- Suspect links: editing an item's content flags its links ⚠ until someone reviews them and records why they still hold.
- N-hop upstream and downstream impact analysis that stops safely on circular links.
- Traceability coverage (covered, uncovered, orphans, Pass/Fail/Not Run roll-up) and a type-by-type matrix.
- Immutable document baselines with a verifiable SHA-256 fingerprint, and a side-by-side comparison of any two versions.

## Layout

```
apps/api          NestJS REST API (Kysely, PostgreSQL 16, SQL migrations in apps/api/migrations)
apps/web          React + Vite web app (TipTap, TanStack Query, Keycloak via oidc-client-ts)
packages/domain   Zod schemas and domain rules shared by API and web
deploy            Docker Compose for PostgreSQL and Keycloak (realm "rm" with test users)
docs              Design notes
```

## Try it on a Mac (no Docker, no Keycloak)

Uses Homebrew. Paste these into Terminal. If you don't have Homebrew yet, install it first from https://brew.sh.

One-time setup:

```bash
brew install node pnpm postgresql@16
brew services start postgresql@16
"$(brew --prefix postgresql@16)/bin/psql" postgres -c "CREATE ROLE rm LOGIN PASSWORD 'rm' CREATEDB;"
"$(brew --prefix postgresql@16)/bin/createdb" -O rm rm_dev

git clone https://github.com/csaivikas1998-coder/Requirement-Tool.git
cd Requirement-Tool
pnpm install
pnpm --filter @rm/domain build
```

The repository is private, so `git clone` asks you to sign in to GitHub. Running `gh auth login` first, or using GitHub Desktop, is the easiest way.

Then start the app in two Terminal windows, both opened in the `Requirement-Tool` folder:

```bash
# Window 1: the API with development sign-in (creates the database tables on first start)
cd ~/Requirement-Tool && pnpm demo:api
```

```bash
# Window 2: the web app
cd ~/Requirement-Tool && pnpm demo:web
```

Open http://localhost:5173 and sign in with any username, for example `coca`. Development sign-in has no password, so only use it on your own machine. To try roles, sign in as a second user in a private window, then add that user under **Members**.

To stop, press Ctrl+C in both windows. Your data stays in the local `rm_dev` database.

## Run it locally (Docker and Keycloak)

Requirements: Node 20+, pnpm 10, Docker (or your own PostgreSQL 16).

```bash
pnpm install
pnpm --filter @rm/domain build
docker compose -f deploy/docker-compose.yml up -d     # PostgreSQL on 5432, Keycloak on 8080
```

### With Keycloak (default)

```bash
cd apps/api
OIDC_ISSUER=http://localhost:8080/realms/rm OIDC_AUDIENCE=rm-api pnpm dev     # API on :3000, runs migrations on start
cd ../web && pnpm dev                                                          # web on http://localhost:5173
```

Sign in as `alice` / `alice` or `bob` / `bob`. Create a project, then add Bob under Members.

### Without Keycloak (development only)

```bash
cd apps/api && AUTH_MODE=dev pnpm dev
cd apps/web && pnpm dev
```

The login page then asks only for a username. Never run `AUTH_MODE=dev` anywhere real.

### API configuration

| Variable | Default | |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://rm:rm@localhost:5432/rm_dev` | |
| `PORT` | `3000` | |
| `AUTH_MODE` | `oidc` | `oidc` or `dev` |
| `OIDC_ISSUER` | | Required in `oidc` mode |
| `OIDC_AUDIENCE` | | Checked when set |
| `OIDC_JWKS_URL` | `<issuer>/protocol/openid-connect/certs` | |
| `CORS_ORIGIN` | `http://localhost:5173` | |
| `MIGRATE_ON_START` | `true` | Set `false` and run `pnpm db:migrate` yourself |

## Tests

```bash
pnpm --filter @rm/domain build
TEST_DATABASE_URL=postgres://rm:rm@localhost:5432/rm_test pnpm test
```

The API tests run against a real PostgreSQL database (the schema is rebuilt from the migrations on each run) and cover the section 7 checklist items that apply to Phase 1: immutability, authorization (project and locked-status level), optimistic locking and races, permanent ID allocation under concurrency, document tree operations and reuse, schema evolution, audit completeness and tamper detection, and OIDC token validation.
