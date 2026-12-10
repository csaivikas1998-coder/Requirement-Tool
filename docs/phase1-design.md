# Phase 1 design: core repository and dual authoring

This is the "before implementing" summary required by section 8 of `agent_instructions.md`: the entities, migrations, endpoints and invariant checks for Phase 1.

Phase 1 scope (section 5): projects, custom schemas, atomic artifacts with permanent IDs, document tree with document view and grid view, immutable version history, basic RBAC, audit log.

## Stack

TypeScript monorepo (pnpm workspaces).

| Path | What |
| --- | --- |
| `packages/domain` | Zod schemas and pure domain logic shared by API and web: item type / attribute schemas and validation, schema-evolution rule, RBAC matrix, rich-text helpers, fractional ranks, canonical JSON, API request contracts and response types. |
| `apps/api` | NestJS REST API, Kysely + `pg`, plain SQL forward-only migrations. |
| `apps/web` | React + Vite, TanStack Query, TipTap editor, `oidc-client-ts` for Keycloak. |
| `deploy` | Docker Compose for PostgreSQL 16 and Keycloak with a ready `rm` realm. |

## Entities (migration `0001_core.sql`)

| Table | Purpose | Mutability |
| --- | --- | --- |
| `users` | Provisioned just-in-time from OIDC claims (`subject` = `issuer|sub`). | Updated (last seen, name); never deleted. |
| `projects` | Isolation boundary. `key` (e.g. `BRAKE`) is permanent. | Name/description editable with ETag; key immutable; soft delete only. |
| `project_members` | Role per user per project: `admin`, `author`, `reviewer`, `viewer`. | Current state; every change audited. |
| `item_types` | Project-defined artifact types: key, ID prefix, presentation (heading / text / requirement), attributes, statuses, initial status, locked statuses. | Definition can only grow; key and prefix immutable. |
| `item_type_versions` | Every schema version ever published. | Append-only. |
| `id_counters` | One counter per (project, prefix). | Only moves forward; never deleted. |
| `artifacts` | Identity of an atomic item: permanent key (`SYS-0042`), type, head pointer, `version_number` (ETag), soft-delete tombstone. | Only the head pointer, update stamps and tombstone change. |
| `artifact_versions` | Full content of each version: title, ProseMirror JSON body, plain text, status, priority, custom attributes, `content_hash`, change reason, author, schema version used. | Append-only. |
| `documents` | Module / LiveDoc: title, description, `version_number` (ETag for the tree). | Soft delete only. |
| `document_nodes` | Ordered tree of artifact references: `parent_node_id` + fractional `rank` (`COLLATE "C"`). | Moves change parent/rank; removal is soft and final. |
| `audit_events` | Per-project SHA-256 hash chain: `seq`, actor, UTC time, action, entity, before/after snapshots, reason, `prev_hash`, `hash`. | Append-only. |

### Decisions taken (confirm or change)

1. **IDs (changed 2026-12-10, migration 0003):** prefix per item type, counter per project and prefix, zero-padded to 4 digits (`SYS-0001`), allocated inside the creating transaction so a rolled-back creation does not burn a number. A project is **published** when its first baseline is created (`projects.published_at`, set by a database trigger, never cleared).
   - *Before publication:* an admin (`artifact.renumber`) can change an item's ID (`POST …/artifacts/{key}/renumber` with a reason): same prefix, not held by another live item, audited as `artifact.renumbered`. Deleted items never block an ID (any number not held by a live item is free for renumbering), and the counter follows the highest live number, so new items get max live + 1. A clash with a live item returns 409 with `details.holder` (key, title, status, documents) and the web links to it. Deleted items keep their key for history, so a key can belong to one live item and to deleted ones; lookups by key return the live item.
   - *After publication:* keys can't change (trigger), counters only move forward (trigger), and at publication each counter jumps past the highest number ever used, deleted items included. A deleted item's key is retired: the database refuses any other item with it. `GET …/artifacts/retired` lists retired IDs.
   - `GET …/item-types` returns `nextKey`, shown in the add form.
2. **Versioning:** every change to an artifact (including status and priority) appends a version. A request that changes nothing creates no version.
3. **Content hash:** SHA-256 of canonical JSON of title, body and the attributes marked `semantic` in the item type. Status, priority and non-semantic attributes do not change it. Phase 2 suspect links will compare these hashes.
4. **Schema evolution:** item type definitions only grow. Attributes can be added or retired, enum options and statuses can be added, but nothing can be removed or retyped, so every stored version stays valid. Each change bumps `schema_version`, and each artifact version records the schema version it was written against.
5. **Unknown attributes are rejected, never dropped** (zero silent data loss). A retired attribute keeps its value but cannot be changed.
6. **Reuse:** an artifact can be placed in several documents as a live reference (at most once per document). Branched copies are deferred to Phase 4 variants.
7. **Deleting:** an artifact still placed in a document cannot be deleted; remove it from the documents first (the document view offers "remove and delete if unused" in one step). Every delete needs a reason.
8. **RBAC:** project-scoped roles. Admin: everything. Author: create/edit/delete unlocked artifacts and documents. Reviewer, Viewer: read only (reviewers gain review and signatures in Phase 3). Non-members get 404, not 403, so project existence does not leak. A project always keeps at least one admin.
9. **Locked statuses:** each item type lists statuses that lock an artifact (default `Approved`). Moving into or out of a locked status, or editing or deleting a locked artifact, needs `artifact.edit_locked` (admins). This is the Phase 1 stand-in for Phase 3 workflow guards.
10. **Audit chain:** one chain per project, appends serialised with a transaction-scoped advisory lock. `GET /audit/verify` recomputes the chain and reports the first broken entry.
11. **Auth:** Keycloak OIDC (authorization code + PKCE in the web app, JWT verified against the realm JWKS in the API). `AUTH_MODE=dev` adds a password-less login for local use only; it is off by default and the dev route does not exist in OIDC mode.

## Invariants and where they are enforced

| Invariant (spec section) | Database | API | Test |
| --- | --- | --- | --- |
| Versions, item type versions and audit events are append-only (3.1.5, 3.1.7) | `BEFORE UPDATE/DELETE` row triggers and `BEFORE TRUNCATE` triggers raise | No write endpoints for versions or audit | `immutability.test.ts` |
| No hard deletes (3.1.5) | Triggers on users, projects, item types, counters, artifacts, documents, nodes | Soft delete with mandatory reason | `immutability.test.ts`, `documents.test.ts` |
| Keys unique; frozen and never reused once published (3.1.2) | Unique key among live items, key/counter/retired-key triggers keyed on `published_at` | Allocation inside the create transaction; admin-only renumber before publication | concurrent creation, failed creation, `numbering.test.ts` |
| Head pointer consistency | Trigger + deferred constraint trigger: head is a version of this artifact with the same number, advancing by one | — | `immutability.test.ts` |
| Single ACID transaction for version + audit (6.2) | — | Every mutation runs version insert, head move and audit append in one transaction | rejected change writes no audit entry; lost race rolls back artifact and key |
| Optimistic locking (6.4) | — | `If-Match` required on every update (428 without, 412 when stale); document structure has its own version | `concurrency-audit.test.ts` |
| Reordering never changes IDs (3.1.3) | Node always points at the same artifact (trigger) | Moves change parent/rank only | `documents.test.ts` |
| Tree integrity | Parent in same document, artifact in same project (trigger); one live node per artifact per document; unique sibling ranks | Cycle check on move | `documents.test.ts` |
| Tamper evidence (3.1.7) | — | Hash chain + verify endpoint | tamper test bypasses the trigger and checks detection |
| RBAC at project and state level (7) | — | `AccessService.require` on every route; locked-status checks in the artifact service | `authorization.test.ts` |
| OIDC token validation | — | Issuer, audience, algorithm and expiry checked against JWKS | `oidc.test.ts` |

## Endpoints (`/api/v1`)

All routes except health, auth config and dev login need a bearer token. Updates take `If-Match: "<version>"` and return `ETag`.

| Method and path | Permission | Notes |
| --- | --- | --- |
| `GET /auth/config` | public | Tells the web app whether to use Keycloak or dev login |
| `POST /dev/login` | public, dev mode only | 404 in OIDC mode |
| `GET /me` | signed in | |
| `GET /projects`, `POST /projects` | signed in | Creator becomes admin; default item types are seeded |
| `GET/PATCH /projects/{P}` | read / manage | |
| `GET /projects/{P}/members`, `PUT/DELETE /projects/{P}/members/{username}` | read / manage | |
| `GET/POST /projects/{P}/item-types`, `GET/PATCH .../{TypeKey}` | read / manage | PATCH enforces the grow-only rule (422 with reasons) |
| `GET/POST /projects/{P}/artifacts` | read / create | Filters: `itemType`, `status`, `q` (key or full text), `includeDeleted` |
| `GET/PATCH/DELETE /projects/{P}/artifacts/{KEY}` | read / edit / delete | Stable URI per artifact; DELETE is soft and needs a reason |
| `GET /projects/{P}/artifacts/{KEY}/versions[/{n}]` | read | Stable URI per version |
| `GET/POST /projects/{P}/documents`, `GET/PATCH/DELETE .../{id}` | read / create / edit / delete | |
| `GET /projects/{P}/documents/{id}/tree` | read | Rows in outline order with computed outline numbers, depth and reuse count. Both views use this. |
| `POST .../{id}/nodes` | document.edit (+ artifact.create for new items) | New artifact or `artifactKey` reuse, at `{parentNodeId, afterNodeId}` |
| `POST .../{id}/nodes/{nodeId}/move` | document.edit | Reorder / re-parent; cycle-safe |
| `DELETE .../{id}/nodes/{nodeId}` | document.edit (+ artifact.delete) | Removes the subtree; optional `deleteArtifacts` for items used nowhere else |
| `GET /projects/{P}/audit`, `GET /projects/{P}/audit/verify` | audit.read / audit.verify | |

## Web app

- **Document view:** continuous specification. Headings with outline numbers, prose blocks and requirement blocks (key, status, priority, lock and reuse badges). Double-click or Edit opens the TipTap editor in place; saving creates the next version. Hover actions add items after or as a child, move up/down, indent/outdent, remove, and open details.
- **Grid view:** hierarchical table with indentation, a column picker (saved per document in the browser), a filter per column, and inline editing of title, status, priority and every custom attribute with the right input for its type.
- Both views share one query and one set of mutations, so an edit in one shows in the other immediately. A 412 conflict reloads the data and tells the user.
- **Details panel:** current state, attributes, content hash, stable URI, documents that use the artifact, full version history and the artifact's audit trail.
- Item types (JSON editor for the definition, guarded by the server), members, and the audit log with chain verification.

## Not in Phase 1

Links and suspect links, impact analysis, traceability matrix, baselines and diff (Phase 2); workflows with guards, reviews, electronic signatures, saved views and query language (Phase 3); ReqIF, Word/Excel, variants and integrations (Phase 4). The schema leaves room for them: versions are already hashed, nodes already have stable IDs for baselines to pin, and the audit chain already covers every entity.

## Backward compatibility

`0001_core.sql` is the first migration, so there is nothing to migrate from. The runner records a checksum per migration and refuses to start if an applied migration file was edited.
