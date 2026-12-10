# Project Agent Instructions: Open-Source Requirements Management (RM) Platform

## 1. Mission & Product Vision

You are an engineering agent building an open-source, enterprise-grade **Requirements Management (RM)** platform inspired by **IBM Engineering Requirements Management DOORS / DOORS Next** and **Siemens Polarion ALM**.

The platform must combine:
- **Document-centric authoring** (Polarion LiveDocs / DOORS Modules) so engineers can read, write, and review structured specifications naturally.
- **Object-centric granularity** (atomic requirements/work items) so every individual paragraph, requirement, risk, or test case has a permanent ID, typed attributes, version history, workflow state, and bidirectional traceability links.
- **Compliance-grade integrity** (immutable baselines, suspect link detection, electronic signatures, and tamper-evident audit logs) suitable for safety-critical domains (automotive ISO 26262, aerospace DO-178C, medical IEC 62304 / FDA 21 CFR Part 11, rail EN 50128).

---

## 2. Project Stack & Environment (User-Configurable)

> Update the placeholders below to match your repository before delegating implementation tasks.

- **Backend Language & Framework:** `[e.g., Go / Rust / TypeScript (NestJS) / Python (FastAPI)]`
- **Frontend Framework:** `[e.g., React + TypeScript / Vue / SvelteKit]`
- **Primary Database:** `[e.g., PostgreSQL 16+ (with recursive CTEs or Apache AGE) / Git-backed + SQLite/Postgres index]`
- **Rich-Text Editor:** `[e.g., ProseMirror / TipTap / Lexical]`
- **Authentication & RBAC:** `[e.g., OIDC / Keycloak / Lucia]`
- **Repository Layout:** `[e.g., /apps/api, /apps/web, /packages/domain, /packages/reqif]`

---

## 3. Core Domain Model & Data Invariants

Every schema, API endpoint, and UI feature must respect these non-negotiable domain invariants:

### 3.1 Entities
1. **Project & Space:** Top-level isolation boundary. Projects define custom item types, attribute schemas, link types, and workflow state machines.
2. **Artifact / Work Item (Atomic Object):**
   - Must have a **human-readable Key/ID** (e.g., `SYS-0042`, `SW-1089`), numbered per project and per item type prefix. Until the project is first published (its first baseline), only a project Admin may change an ID, with a uniqueness check and an audit entry. From publication on, IDs are frozen: new items continue the numbering, existing IDs can never be altered, and the ID of a deleted item is retired and never reused.
   - Must have an `item_type` (e.g., `Heading`, `Information`, `StakeholderReq`, `SystemReq`, `SoftwareReq`, `TestCase`, `Risk`, `ChangeRequest`).
   - Stores structured `content` (rich text/ProseMirror JSON or Markdown + embedded tables/images/LaTeX), `status`, `priority`, `custom_attributes` (JSONB validated against project schema), and `content_hash` (SHA-256 of canonical semantic fields).
3. **Document / Module (Hierarchical Tree):**
   - A Document is an ordered tree of references to Artifacts (headings, informational text, and requirements).
   - Hierarchy is represented via `parent_node_id` and deterministic fractional indexing (e.g., LexoRank) or `outline_number` (`1.2.3`) so reordering nodes does not mutate the requirement's permanent ID.
   - Supports **reuse**: the same Artifact may be referenced in multiple Documents (as a read-only/synced reference or branched copy with explicit provenance).
4. **Typed Bidirectional Links (Traceability Graph):**
   - Links connect `(source_artifact_id, target_artifact_id, link_type)` with explicit semantic roles (e.g., `satisfies` / `satisfied_by`, `derives_from` / `derived_to`, `verifies` / `verified_by`, `mitigates` / `mitigated_by`, `implements` / `implemented_by`).
   - Every link records `source_version_id` and `target_version_id` (or `source_content_hash` and `target_content_hash`) at the moment the link was created or last reviewed.
5. **Version & History (Append-Only):**
   - Every mutation to an Artifact's semantic fields creates a new immutable `ArtifactVersion` record.
   - Never perform destructive `UPDATE` or `DELETE` on historical versions. Deletion is strictly soft-delete (`deleted_at`, `deleted_by`) with tombstones preserved for auditability.
6. **Baseline & Baseline Set (Configuration Management):**
   - A **Baseline** is an immutable, cryptographically verifiable snapshot of a Document (pinning exact `artifact_version_id`s, tree structure, and links at a point in time).
   - A **Baseline Set / Global Configuration** groups baselines across multiple Documents/Modules (e.g., System Spec v2.0 + Software Spec v1.4 + Test Plan v1.2) to guarantee cross-document traceability consistency.
7. **Audit Log (Tamper-Evident):**
   - Every create, update, state transition, link change, baseline creation, permission change, and signature writes an append-only audit event (`actor_id`, `timestamp_utc`, `action`, `entity_type`, `entity_id`, `before_snapshot`, `after_snapshot`, `reason`).

---

## 4. Mandatory Behavioral Rules (DOORS & Polarion Parity)

### 4.1 Suspect Link Detection & Clearing
- Whenever an Artifact's semantic fields (title, body text, or configured suspect-triggering attributes) are modified, **automatically flag all linked artifacts' incoming/outgoing links as `is_suspect = true`** (configurable per link direction/type).
- Non-semantic edits (e.g., comments, internal tags) must **not** trigger suspect flags.
- Clearing a suspect flag requires an explicit user action (`clearSuspect(linkId, rationale)`), which updates the link's tracked version/hash to the current version and records an audit entry.

### 4.2 Dual-View Synchronization (LiveDoc + Grid/Table)
- Any Document must be viewable and editable in at least two synchronized modes backed by the same underlying API:
  1. **Document View (Polarion LiveDoc style):** Continuous scrollable specification with inline headings, prose, and embedded requirement blocks.
  2. **Grid / Module View (DOORS Classic style):** Spreadsheet-like hierarchical table with configurable columns, inline cell editing, multi-column filtering, and saved Views.

### 4.3 Workflows, Approvals & Electronic Signatures
- Artifacts follow configurable finite state machines (e.g., `Draft -> In Review -> Approved -> Implemented -> Verified -> Deprecated`).
- Guard conditions must be enforceable on transitions (e.g., cannot transition to `Approved` if mandatory attributes are empty or if unresolved suspect links exist).
- Approval actions in regulated mode require **Electronic Signatures**: re-authentication (or signed token challenge), signer identity, UTC timestamp, signature meaning (`Reviewed`, `Approved`, `Verified`), and cryptographic binding to the exact `artifact_version_id` or `baseline_id`.

### 4.4 Traceability Matrix & Impact Analysis
- Support real-time **Coverage & Traceability Matrices** (e.g., `StakeholderReq -> SystemReq -> SoftwareReq -> TestCase`) showing:
  - Covered vs. uncovered (orphan) requirements.
  - Suspect link indicators.
  - Verification status roll-ups (Pass/Fail/Not Run).
- Support **N-hop Upstream and Downstream Impact Analysis** with cycle detection so engineers can see every downstream requirement, design item, and test case affected by a proposed change.

### 4.5 Interoperability & Round-Trip Exchange
- **ReqIF 1.2 (`.reqif` / `.reqifz`):** Implement deterministic import and export preserving `SPEC-OBJECTS`, `SPEC-HIERARCHIES`, `SPEC-RELATIONS`, `DATATYPE-DEFINITIONS`, and embedded XHTML/attachments. Preserve external `IDENTIFIER` UUIDs to enable clean supplier/OEM round-trip merges without duplicating items.
- **Word (`.docx`) & Excel (`.xlsx`) Import/Export:** Support structured import (heading hierarchy -> document tree; style/regex rules -> requirement extraction) and template-based export with round-trip ID matching.
- **API & Webhooks / OSLC Readiness:** Expose versioned REST or GraphQL APIs with stable URIs per artifact and version so external tools (Git, Jira, Jenkins/GitHub Actions, test runners) can link directly to requirements.

---

## 5. Phased Implementation Roadmap

Build incrementally. Do not add Phase 3–4 complexity until the preceding phase passes all unit and integration tests.

| Phase | Milestone | Core Scope |
| :--- | :--- | :--- |
| **Phase 1** | Core Repository & Dual Authoring | Projects, custom schemas, atomic Artifacts with permanent IDs, Document tree (LiveDoc + Grid view), immutable version history, basic RBAC, Audit Log. |
| **Phase 2** | Traceability, Suspect Links & Baselines | Typed bidirectional links, automatic suspect link propagation & clearing, N-hop Impact Analysis, Traceability Matrix, immutable Document Baselines & side-by-side Diff. |
| **Phase 3** | Workflows, Reviews & Compliance | Configurable state machines with transition guards, comment threads & review packages, Electronic Signatures, Baseline Sets, saved Views & advanced query language. |
| **Phase 4** | Interoperability, Variants & V&V | ReqIF 1.2 round-trip import/export, Word/Excel round-trip, Test Execution / V&V runs linked to requirements, branching/reuse & Variant Management (feature models), OSLC / Git / CI integrations. |

---

## 6. Engineering & Coding Standards for the Agent

1. **Schema-First & Strongly Typed:** Define domain models, state transitions, and API contracts with strict schemas (e.g., Zod, Pydantic, OpenAPI, or Protobuf) before writing UI or persistence code.
2. **Transactional Integrity:** Any mutation that creates an `ArtifactVersion`, flags suspect links, and writes an `AuditLog` entry must execute inside a **single ACID database transaction**.
3. **Deterministic Diffing:** Implement structural diffing for both Document trees (added, removed, moved, modified nodes) and rich-text requirement bodies so baseline comparisons are exact and readable.
4. **Concurrency Control:** Use optimistic locking (`version_number` / `ETag`) on all artifact and document-tree updates to prevent silent overwrites when multiple engineers edit concurrently.
5. **Query Performance:** Index link tables bidirectionally `(source_id, link_type)` and `(target_id, link_type)`. Use recursive CTEs with depth limits and visited-node arrays to prevent infinite loops on cyclic graphs.
6. **Zero Silent Data Loss:** Never drop unknown attributes during ReqIF or Word/Excel round-trip imports; preserve unmapped metadata in an extension bag so round-trip exports remain lossless.

---

## 7. Required Verification & Testing Checklist

Before marking any feature complete, write and run automated tests covering:
- **Immutability Tests:** Verify historical `ArtifactVersion`, `Baseline`, and `AuditLog` records cannot be mutated or hard-deleted via any API endpoint.
- **Suspect Link Tests:** Verify semantic edits set `is_suspect = true` on linked items, non-semantic edits do not, and clearing requires rationale and logs an audit event.
- **Graph & Traceability Tests:** Test multi-hop upstream/downstream traversal, orphan detection, and cyclic link safety.
- **Baseline & Diff Tests:** Verify creating a baseline freezes exact artifact versions and tree order even after the live document is subsequently edited, reordered, or soft-deleted.
- **Round-Trip Interoperability Tests:** For ReqIF/Word/Excel features, verify `export -> modify -> re-import` preserves permanent IDs, hierarchy, and link integrity without duplication.
- **Authorization Tests:** Verify RBAC enforcement at both project and document/workflow-state levels (e.g., locked/approved items reject unauthorized edits).

---

## 8. Agent Operating Protocol

- **Before implementing a new feature:** Summarize the affected domain entities, database migrations, API endpoints, and invariant checks.
- **When trade-offs arise:** Prioritize **data integrity, auditability, and traceability accuracy** over UI polish or shortcuts.
- **When modifying core schemas:** Always provide forward migrations, backward-compatibility notes, and updated seed/fixture data.
- **When ambiguous:** Ask the user before inventing proprietary workflow rules, compliance standards, or storage engines not specified in Section 2.
