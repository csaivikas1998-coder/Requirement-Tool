# Phase 2 design: traceability, suspect links and baselines

This is the "before implementing" summary required by section 8 of `agent_instructions.md` for Phase 2.

Phase 2 scope (section 5): typed bidirectional links, automatic suspect link propagation and clearing, N-hop impact analysis, traceability matrix, immutable document baselines and side-by-side diff.

Phase 2 builds on Phase 1 (`docs/phase1-design.md`) without changing any Phase 1 table. Everything new is in migration `0002_traceability.sql`.

## Direction convention

A link always reads **source → target** in its forward name, and the **target is upstream**:

| Link type | Forward (source → target) | Reverse (target → source) | Typical use |
| --- | --- | --- | --- |
| `satisfies` | satisfies | satisfied by | SW-0001 satisfies SYS-0001 |
| `derives_from` | derives from | derived to | SYS-0003 derives from STK-0001 |
| `verifies` | verifies | verified by | TC-0001 verifies SW-0001 |
| `mitigates` | mitigates | mitigated by | SYS-0004 mitigates RSK-0001 |
| `implements` | implements | implemented by | SW-0002 implements SYS-0002 |

So "downstream of X" means every item that links *to* X (and, recursively, items linking to those). "Upstream of X" means every item X links to. Projects can add their own link types; the convention is the same for every type.

## Entities (migration `0002_traceability.sql`)

| Table | Purpose | Mutability |
| --- | --- | --- |
| `link_types` | Per project: key (`satisfies`), forward and reverse names, description, and two suspect switches: flag when the source changes, flag when the target changes. | Names, description and switches editable with ETag (audited). Key immutable. Retire, never delete. |
| `links` | `(source, target, link type)` plus the version and content hash of each end as of creation or last review, `is_suspect`, `suspect_since`, ETag `version_number`. | Only suspect state, tracked versions and tombstone change. Endpoints, type and creation are immutable (trigger). Soft delete only, and a deleted link stays deleted. |
| `baselines` | Immutable snapshot header for a document: name, description, document title and structure version at the time, creator, and a SHA-256 `snapshot_hash`. | Append-only (trigger). |
| `baseline_nodes` | The tree at that moment: node, parent, artifact, **exact artifact version**, rank, position and outline number. | Append-only. |
| `baseline_links` | Every live link touching an artifact in the document: type, both ends, both ends' current versions, suspect flag. | Append-only. |

A `system` user is added for automatic actions (seeding default link types into projects that existed before Phase 2). It cannot sign in: it has no OIDC subject that any issuer can produce.

Indexes: `links (source_id, link_type_id)` and `links (target_id, link_type_id)` for live links (section 6.5), plus a unique index so one live link exists per `(source, target, type)`.

## Rules

### Links

1. A link connects two live artifacts of the same project; self-links are rejected (DB check + trigger).
2. Creating a link records both ends' current version and content hash.
3. **Locked items:** a link belongs to its source, like a Polarion work-item link. Creating or deleting a link whose source is in a locked status (default `Approved`) needs `artifact.edit_locked` (admins). Linking *to* an approved item is allowed for authors.
4. Deleting a link is a soft delete with a mandatory reason.
5. When an artifact is soft-deleted, its live links are soft-deleted in the same transaction, each with its own audit entry and the artifact's delete reason. The items on the other end then show as uncovered in the matrix, which is the right signal.

### Suspect links (section 4.1)

1. In the same transaction as an artifact edit (new version + head move + audit), if the **content hash** changed, every live, non-suspect link where that artifact is the target (and the type flags target changes) or the source (and the type flags source changes) is set `is_suspect = true` when the tracked hash differs from the new one. Each flagged link gets its own `link.suspect_flagged` audit entry, and the artifact's `artifact.updated` entry lists the flagged links.
2. The content hash covers only title, body and attributes marked `semantic`, so status, priority and non-semantic attributes (for example `source` on stakeholder requirements) never make links suspect.
3. Both switches default to on for every default link type, so a change on either end flags the link, as the spec asks ("incoming/outgoing"). Admins can turn either off per link type.
4. A suspect flag stays until someone clears it, even if the text is later changed back.
5. **Clearing** (`POST .../links/{id}/clear-suspect`) needs a non-empty rationale and the link's ETag. It re-points the tracked versions and hashes at both ends' current versions, sets `is_suspect = false`, and writes a `link.suspect_cleared` audit entry with the before/after versions and the rationale. A database trigger refuses to clear a suspect flag unless the tracked versions are the artifacts' current versions, so no code path can clear without re-reviewing.
6. Lock order is artifacts first, then links, in edits, link creation and clearing, so a concurrent edit and clear cannot deadlock, and an edit that commits after a clear re-flags the link.

### Impact analysis (section 4.4)

`GET .../artifacts/{KEY}/impact?direction=downstream|upstream|both&depth=1..20&linkTypes=...`

A recursive CTE walks live links with a depth limit (default 5, max 20) and a visited-path array, so it terminates on cyclic graphs. A path that reaches a node already on it is reported as a **cycle** and not followed further. The walk stops after 5,000 paths and says `truncated: true`. The answer lists every reached item once, with its smallest hop count and the path that reached it, every link crossed (with its suspect flag), and every cycle found.

### Traceability and coverage (section 4.4)

- **Coverage** `GET .../traceability/coverage?chain=StakeholderReq,SystemReq,SoftwareReq,TestCase` (that chain is the default). For each level, each live item lists its upstream items in the previous level and downstream items in the next level, with suspect flags. An item is **covered** when it has at least one downstream item in the next level (not applicable to the last level) and **orphan** when it has no upstream item in the previous level (not applicable to the first level). Each level has totals: items, covered, uncovered, orphans, suspect links.
- **Verification roll-up:** until Phase 4 brings test runs, a test case's result is its `result` attribute (`Pass`, `Fail`, `Not Run`; not semantic, so recording a result never makes links suspect). New projects get this attribute on `TestCase`. For projects created before Phase 2, an admin can add it with one click on the Traceability page. Each requirement rolls up all test cases reachable downstream through the chain: **Fail** if any failed, else **Not Run** if any not run, else **Pass**; **No tests** if none is reachable.
- **Matrix** `GET .../traceability/matrix?rows=SystemReq&cols=SoftwareReq`: rows × columns grid with a cell per link between them (either direction), marked suspect where applicable, plus the empty rows and columns.
- **Suspect links queue** `GET .../links?suspect=true`.

### Baselines (sections 3.1.6, 6.3)

1. `POST .../documents/{id}/baselines {name, description}` snapshots the document in **one SQL statement** (so the tree, versions and links are read from a single consistent snapshot): every live node with the exact `artifact_version_id`, its parent, rank, position and outline, and every live link touching those artifacts with both ends' current versions.
2. `snapshot_hash` is SHA-256 over canonical JSON of the document id, nodes (with each pinned version's content hash) and links. `GET .../baselines/{id}/verify` recomputes it from the stored rows.
3. Baseline names are unique per document. Creating one needs `baseline.create` (admins and authors) and writes a `baseline.created` audit entry with the hash.
4. Baselines are readable even after the document is soft-deleted, so `GET .../baselines` lists them per project too.

### Diff (section 6.3)

`GET .../documents/{id}/diff?from=<baselineId>&to=<baselineId|live>`

Both sides become the same snapshot shape, matched by artifact (one live node per artifact per document, so the artifact is the stable identity of a "row"):

- **Added / removed:** artifact only on one side.
- **Moved:** parent changed, or the item is out of order relative to its siblings that exist on both sides (the longest common subsequence of sibling order stays put; everything else moved). Inserting a new item above does not mark later items as moved.
- **Modified:** pinned version differs and a field differs. Per field: title, body, status, priority, each attribute. Bodies get a deterministic word-level diff (LCS); a formatting-only change is reported as such. `semanticChange` says whether the content hash changed.
- **Links:** added, removed and suspect-state changes among links touching the document.

The diff logic is pure and lives in `packages/domain/src/diff.ts`.

## Endpoints added (`/api/v1/projects/{P}`)

| Method and path | Permission |
| --- | --- |
| `GET /link-types`, `POST /link-types`, `PATCH /link-types/{key}` | read / manage / manage |
| `GET /links?artifact=&type=&suspect=` | read |
| `POST /links` `{linkType, sourceKey, targetKey}` | `link.create` (+ `artifact.edit_locked` if source is locked) |
| `GET /links/{id}` | read |
| `DELETE /links/{id}` `{reason}` with `If-Match` | `link.delete` (+ locked check) |
| `POST /links/{id}/clear-suspect` `{rationale}` with `If-Match` | `link.clear_suspect` |
| `GET /artifacts/{KEY}/links` | read |
| `GET /artifacts/{KEY}/impact` | read |
| `GET /traceability/coverage`, `GET /traceability/matrix` | read |
| `GET /documents/{id}/baselines`, `POST /documents/{id}/baselines` | read / `baseline.create` |
| `GET /baselines`, `GET /baselines/{id}`, `GET /baselines/{id}/tree`, `GET /baselines/{id}/verify` | read |
| `GET /documents/{id}/diff?from=&to=` | read |

The document tree rows now also carry link counts and the number of suspect links per artifact, so both document views show a suspect badge.

## RBAC additions

| Permission | admin | author | reviewer | viewer |
| --- | --- | --- | --- | --- |
| `link.create`, `link.delete`, `link.clear_suspect` | ✓ | ✓ | | |
| `baseline.create` | ✓ | ✓ | | |

Link types are managed with the existing `project.manage` (admins).

## Invariants and where they are enforced

| Invariant | Database | API | Test |
| --- | --- | --- | --- |
| Baselines and their rows are immutable | Append-only + no-truncate triggers | No write endpoints | `baselines.test.ts` |
| Links never hard-deleted; identity immutable; deleted stays deleted | Triggers | Soft delete with reason | `links.test.ts` |
| Links stay inside a project, no self-links, one live link per (source, target, type) | Check, trigger, unique index | — | `links.test.ts` |
| Suspect cannot be cleared without re-pointing at current versions | Trigger | Rationale required | `suspect.test.ts` |
| Semantic edits flag links, non-semantic edits do not; flag + version + audit in one transaction | — | `ArtifactsService.update` | `suspect.test.ts` |
| Impact walk terminates on cycles and respects depth | Recursive CTE with path array and depth limit | — | `impact-traceability.test.ts` |
| Baseline freezes exact versions and tree order after edits, moves, removals and document delete | Pinned version ids | Single-statement snapshot | `baselines.test.ts` |
| Diff is exact and deterministic | — | Pure functions | `domain.test.ts`, `baselines.test.ts` |
| RBAC for links, suspect clearing, baselines, locked sources | — | `AccessService.require` + locked checks | `authorization.test.ts`, `links.test.ts` |

## Not in Phase 2

Transition guards such as "cannot approve with unresolved suspect links" and electronic signatures on baselines (Phase 3), baseline sets across documents (Phase 3), test execution runs (Phase 4; the `result` attribute is the stand-in).

## Backward compatibility

`0002_traceability.sql` only adds tables, triggers and the `system` user. No Phase 1 table or row changes. On start, the API adds the default link types to every project that has none, as the `system` user, with audit entries. Existing projects keep their `TestCase` type unchanged until an admin adds the `result` attribute.
