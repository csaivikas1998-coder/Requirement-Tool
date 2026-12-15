import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  combineResults,
  rollupResults,
  type ArtifactRef,
  type ArtifactVerificationView,
  type CiInfo,
  type CreateTestRunInput,
  type ItemTypeDefinition,
  type JUnitImportView,
  type RecordResultsInput,
  type TestResult,
  type TestRunCaseView,
  type TestRunDetailView,
  type TestRunResultView,
  type TestRunView,
  type VerificationEntry,
} from '@rm/domain';
import { DATABASE, json, liveFirst, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { LinksService } from '../links/links.service';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import { parseJUnit } from './junit';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

interface RunRow {
  id: string;
  number: number;
  name: string;
  description: string | null;
  status: string;
  source: string;
  ci: Record<string, unknown> | null;
  baseline_id: string | null;
  variant_id?: string | null;
  created_at: Date;
  created_by: string;
  closed_at: Date | null;
  username: string;
}

interface ResultRow {
  id: string;
  run_id: string;
  artifact_id: string;
  result: string;
  notes: string | null;
  duration_ms: number | null;
  external_ref: string | null;
  recorded_at: Date;
  recorded_by: string;
  username: string;
  tested_version: number;
}

/** Item types whose items are executed: TestCase, and any type with a `result` attribute. */
export function isTestType(key: string, def: ItemTypeDefinition): boolean {
  return key === 'TestCase' || def.attributes.some((a) => a.key === 'result');
}

@Injectable()
export class TestRunsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly links: LinksService,
  ) {}

  // ------------------------------------------------------------------ reads

  private runQuery(trx?: Tx | Database) {
    return (trx ?? this.db).selectFrom('test_runs as r').innerJoin('users as u', 'u.id', 'r.created_by').selectAll('r').select('u.username');
  }

  private resultQuery(trx?: Tx | Database) {
    return (trx ?? this.db)
      .selectFrom('test_results as x')
      .innerJoin('users as u', 'u.id', 'x.recorded_by')
      .innerJoin('artifact_versions as v', 'v.id', 'x.artifact_version_id')
      .select(['x.id', 'x.run_id', 'x.artifact_id', 'x.result', 'x.notes', 'x.duration_ms', 'x.external_ref', 'x.recorded_at', 'x.recorded_by', 'u.username', 'v.version_number as tested_version']);
  }

  private resultView(r: ResultRow): TestRunResultView {
    return {
      id: r.id,
      result: r.result as TestResult,
      notes: r.notes,
      durationMs: r.duration_ms,
      externalRef: r.external_ref,
      testedVersionNumber: r.tested_version,
      recordedAt: r.recorded_at.toISOString(),
      recordedBy: { id: r.recorded_by, username: r.username },
    };
  }

  /** Latest result per (run, artifact). */
  private latestPerCase(rows: ResultRow[]): Map<string, ResultRow> {
    const out = new Map<string, ResultRow>();
    for (const r of rows) {
      const k = `${r.run_id}|${r.artifact_id}`;
      const cur = out.get(k);
      if (!cur || r.recorded_at > cur.recorded_at) out.set(k, r);
    }
    return out;
  }

  private async views(runs: RunRow[]): Promise<TestRunView[]> {
    if (runs.length === 0) return [];
    const ids = runs.map((r) => r.id);
    const results = (await this.resultQuery().where('x.run_id', 'in', ids).execute()) as ResultRow[];
    const latest = this.latestPerCase(results);
    const planned = await this.db.selectFrom('test_run_cases').select(['run_id', 'artifact_id']).where('run_id', 'in', ids).execute();
    return runs.map((r) => {
      const cases = new Set<string>(planned.filter((p) => p.run_id === r.id).map((p) => p.artifact_id));
      for (const x of results) if (x.run_id === r.id) cases.add(x.artifact_id);
      const totals = { total: cases.size, pass: 0, fail: 0, blocked: 0, notRun: 0 };
      for (const c of cases) {
        const res = latest.get(`${r.id}|${c}`)?.result ?? 'Not Run';
        if (res === 'Pass') totals.pass++;
        else if (res === 'Fail') totals.fail++;
        else if (res === 'Blocked') totals.blocked++;
        else totals.notRun++;
      }
      return {
        id: r.id,
        number: r.number,
        name: r.name,
        description: r.description,
        status: r.status as 'open' | 'closed',
        source: r.source as 'manual' | 'ci',
        ci: (r.ci as CiInfo | null) ?? null,
        baselineId: r.baseline_id,
        variantId: r.variant_id ?? null,
        createdAt: r.created_at.toISOString(),
        createdBy: { id: r.created_by, username: r.username },
        closedAt: r.closed_at ? r.closed_at.toISOString() : null,
        totals,
      };
    });
  }

  async list(ctx: ProjectContext): Promise<TestRunView[]> {
    const runs = (await this.runQuery().where('r.project_id', '=', ctx.projectId).orderBy('r.number', 'desc').execute()) as RunRow[];
    return this.views(runs);
  }

  private async loadRun(ctx: ProjectContext, id: string, trx?: Tx | Database): Promise<RunRow> {
    let q = this.runQuery(trx).where('r.project_id', '=', ctx.projectId);
    q = /^\d+$/.test(id) ? q.where('r.number', '=', Number(id)) : /^[0-9a-f-]{36}$/i.test(id) ? q.where('r.id', '=', id) : q.where(sql<boolean>`false`);
    const r = (await q.executeTakeFirst()) as RunRow | undefined;
    if (!r) throw notFound(`test run ${id}`);
    return r;
  }

  async get(ctx: ProjectContext, id: string): Promise<TestRunDetailView> {
    const run = await this.loadRun(ctx, id);
    const [view] = await this.views([run]);
    const results = (await this.resultQuery().where('x.run_id', '=', run.id).orderBy('x.recorded_at', 'desc').execute()) as ResultRow[];
    const planned = await this.db.selectFrom('test_run_cases').select('artifact_id').where('run_id', '=', run.id).execute();
    const ids = [...new Set([...planned.map((p) => p.artifact_id), ...results.map((r) => r.artifact_id)])];
    const refs = await this.links.refs(ids);
    const plannedSet = new Set(planned.map((p) => p.artifact_id));
    const cases: TestRunCaseView[] = ids.map((aid) => {
      const history = results.filter((r) => r.artifact_id === aid);
      const latest = history[0] ?? null;
      const ref = refs.get(aid)!;
      return {
        testCase: ref,
        planned: plannedSet.has(aid),
        latest: latest ? this.resultView(latest) : null,
        stale: !!latest && latest.tested_version !== ref.versionNumber,
        history: history.map((h) => this.resultView(h)),
      };
    });
    cases.sort((a, b) => a.testCase.key.localeCompare(b.testCase.key, 'en', { numeric: true }));
    return { ...view!, cases };
  }

  // ------------------------------------------------------------------ writes

  private async testCaseIds(trx: Tx, ctx: ProjectContext, keys: string[]): Promise<Map<string, { id: string; versionId: string }>> {
    const out = new Map<string, { id: string; versionId: string }>();
    if (keys.length === 0) return out;
    const rows = await trx
      .selectFrom('artifacts')
      .select(['id', 'key', 'current_version_id'])
      .where('project_id', '=', ctx.projectId)
      .where('key', 'in', keys)
      .where('deleted_at', 'is', null)
      .execute();
    for (const r of rows) out.set(r.key, { id: r.id, versionId: r.current_version_id });
    return out;
  }

  async create(ctx: ActorCtx, input: CreateTestRunInput, source: 'manual' | 'ci' = 'manual'): Promise<TestRunDetailView> {
    const id = await this.db.transaction().execute((trx) => this.createInTx(trx, ctx, input, source));
    return this.get(ctx, id);
  }

  private async createInTx(trx: Tx, ctx: ActorCtx, input: CreateTestRunInput, source: 'manual' | 'ci'): Promise<string> {
    // Serialise run numbering per project.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.projectId}::text, 404))`.execute(trx);
    const last = await trx.selectFrom('test_runs').select((eb) => eb.fn.max('number').as('n')).where('project_id', '=', ctx.projectId).executeTakeFirst();
    const number = Number(last?.n ?? 0) + 1;
    if (input.baselineId) {
      const b = await trx.selectFrom('baselines').select('id').where('id', '=', input.baselineId).where('project_id', '=', ctx.projectId).executeTakeFirst();
      if (!b) throw notFound(`baseline ${input.baselineId}`);
    }
    if (input.variantId) {
      const v = await sql<{ id: string }>`SELECT id FROM variants WHERE id = ${input.variantId} AND project_id = ${ctx.projectId} AND deleted_at IS NULL`.execute(trx);
      if (!v.rows.length) throw notFound(`variant ${input.variantId}`);
    }
    const scope = new Set<string>();
    const keys = input.testCases ?? [];
    const found = await this.testCaseIds(trx, ctx, keys);
    const missing = keys.filter((k) => !found.has(k));
    if (missing.length) throw unprocessable(`unknown item(s): ${missing.join(', ')}`);
    for (const f of found.values()) scope.add(f.id);
    if (input.documentId) {
      const d = await trx.selectFrom('documents').select('id').where('id', '=', input.documentId).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).executeTakeFirst();
      if (!d) throw notFound(`document ${input.documentId}`);
      const rows = await trx
        .selectFrom('document_nodes as n')
        .innerJoin('artifacts as a', 'a.id', 'n.artifact_id')
        .innerJoin('item_types as t', 't.id', 'a.item_type_id')
        .select(['a.id', 't.key', 't.definition'])
        .where('n.document_id', '=', input.documentId)
        .where('n.removed_at', 'is', null)
        .where('a.deleted_at', 'is', null)
        .execute();
      for (const r of rows) if (isTestType(r.key, r.definition as ItemTypeDefinition)) scope.add(r.id);
    }
    const run = await trx
      .insertInto('test_runs')
      .values({
        project_id: ctx.projectId,
        number,
        name: input.name,
        description: input.description ?? null,
        source,
        ci: input.ci ? json(input.ci) : null,
        baseline_id: input.baselineId ?? null,
        created_by: ctx.actorId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (input.variantId) await sql`UPDATE test_runs SET variant_id = ${input.variantId} WHERE id = ${run.id}`.execute(trx);
    if (scope.size) {
      await trx
        .insertInto('test_run_cases')
        .values([...scope].map((artifact_id) => ({ run_id: run.id, artifact_id, added_by: ctx.actorId })))
        .execute();
    }
    await this.audit.append(trx, {
      projectId: ctx.projectId,
      actorId: ctx.actorId,
      action: 'test_run.created',
      entityType: 'test_run',
      entityId: run.id,
      after: { number, name: input.name, source, planned: scope.size, baselineId: input.baselineId ?? null, variantId: input.variantId ?? null, ci: input.ci ?? null },
    });
    return run.id;
  }

  private async lockOpenRun(trx: Tx, ctx: ProjectContext, id: string): Promise<RunRow> {
    const run = await this.loadRun(ctx, id, trx);
    await trx.selectFrom('test_runs').select('id').where('id', '=', run.id).forUpdate().execute();
    if (run.status !== 'open') throw conflict(`test run ${run.number} is closed: results can no longer be recorded`);
    return run;
  }

  /** Record results in an open run. Each pins the item's current version (what was executed). */
  async record(ctx: ActorCtx, id: string, input: RecordResultsInput): Promise<TestRunDetailView> {
    const runId = await this.db.transaction().execute((t) => this.recordInTx(t, ctx, id, input));
    return this.get(ctx, runId);
  }

  private async recordInTx(t: Tx, ctx: ActorCtx, id: string, input: RecordResultsInput): Promise<string> {
    {
      const run = await this.lockOpenRun(t, ctx, id);
      const keys = [...new Set(input.results.map((r) => r.testCase))];
      const found = await this.testCaseIds(t, ctx, keys);
      const missing = keys.filter((k) => !found.has(k));
      if (missing.length) throw unprocessable(`unknown item(s): ${missing.join(', ')}`);
      for (const r of input.results) {
        const a = found.get(r.testCase)!;
        await t
          .insertInto('test_results')
          .values({
            project_id: ctx.projectId,
            run_id: run.id,
            artifact_id: a.id,
            artifact_version_id: a.versionId,
            result: r.result,
            notes: r.notes ?? null,
            duration_ms: r.durationMs ?? null,
            external_ref: r.externalRef ?? null,
            recorded_by: ctx.actorId,
          })
          .execute();
      }
      await this.audit.append(t, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'test_run.results_recorded',
        entityType: 'test_run',
        entityId: run.id,
        after: { number: run.number, results: input.results.map((r) => ({ testCase: r.testCase, result: r.result })) },
      });
      return run.id;
    }
  }

  async close(ctx: ActorCtx, id: string, reason?: string): Promise<TestRunDetailView> {
    const runId = await this.db.transaction().execute(async (trx) => {
      const run = await this.lockOpenRun(trx, ctx, id);
      const now = new Date();
      await trx.updateTable('test_runs').set({ status: 'closed', closed_at: now, closed_by: ctx.actorId }).where('id', '=', run.id).execute();
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'test_run.closed',
        entityType: 'test_run',
        entityId: run.id,
        before: { status: 'open' },
        after: { number: run.number, status: 'closed', closedAt: now.toISOString() },
        reason: reason ?? null,
      });
      return run.id;
    });
    return this.get(ctx, runId);
  }

  /**
   * Import a JUnit XML report (the format nearly every test runner and CI system
   * writes). Each <testcase> is matched to an item by an ID in its name, classname
   * or an `rm.key`/`requirement` property. Several tests for one item combine.
   */
  async importJUnit(
    ctx: ActorCtx,
    xml: string,
    opts: { runId?: string; name?: string; ci?: CiInfo; close?: boolean },
  ): Promise<JUnitImportView> {
    let cases;
    try {
      cases = parseJUnit(xml);
    } catch (e) {
      throw badRequest(`not a JUnit XML report: ${(e as Error).message}`);
    }
    const byKey = new Map<string, { results: TestResult[]; notes: string[]; duration: number; names: string[] }>();
    const unmatched: JUnitImportView['unmatched'] = [];
    const candidates = new Set<string>();
    for (const c of cases) for (const k of c.keys) candidates.add(k);
    const live = await this.db.selectFrom('artifacts').select(['key']).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).where('key', 'in', candidates.size ? [...candidates] : ['-']).execute();
    const liveKeys = new Set(live.map((r) => r.key));
    for (const c of cases) {
      const keys = c.keys.filter((k) => liveKeys.has(k));
      if (keys.length === 0) {
        unmatched.push({ name: c.name, classname: c.classname, reason: c.keys.length ? `no item ${c.keys.join(', ')} in this project` : 'no item ID in the test name, classname or properties' });
        continue;
      }
      for (const k of keys) {
        const e = byKey.get(k) ?? { results: [], notes: [], duration: 0, names: [] };
        e.results.push(c.result);
        e.names.push(c.classname ? `${c.classname}.${c.name}` : c.name);
        if (c.message) e.notes.push(`${c.name}: ${c.message}`);
        e.duration += c.durationMs ?? 0;
        byKey.set(k, e);
      }
    }
    const result = await this.db.transaction().execute(async (trx) => {
      let runId = opts.runId;
      if (!runId) {
        runId = await this.createInTx(trx, ctx, { name: opts.name ?? `CI ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, ci: opts.ci, testCases: [...byKey.keys()] }, 'ci');
      }
      if (byKey.size) {
        await this.recordInTx(
          trx,
          ctx,
          runId,
          {
            results: [...byKey.entries()].map(([testCase, e]) => ({
              testCase,
              result: combineResults(e.results),
              notes: (e.notes.length ? e.notes.join('\n') : `${e.names.length} test(s): ${e.names.slice(0, 20).join(', ')}`).slice(0, 10_000),
              durationMs: Math.round(e.duration),
              externalRef: e.names[0]!.slice(0, 500),
            })),
          },
        );
      }
      if (opts.close) {
        const run = await this.lockOpenRun(trx, ctx, runId);
        const now = new Date();
        await trx.updateTable('test_runs').set({ status: 'closed', closed_at: now, closed_by: ctx.actorId }).where('id', '=', run.id).execute();
        await this.audit.append(trx, {
          projectId: ctx.projectId,
          actorId: ctx.actorId,
          action: 'test_run.closed',
          entityType: 'test_run',
          entityId: run.id,
          before: { status: 'open' },
          after: { number: run.number, status: 'closed', closedAt: now.toISOString() },
          reason: 'closed by the JUnit import',
        });
      }
      return runId;
    });
    const run = await this.get(ctx, result);
    const { cases: _c, ...runView } = run;
    return {
      run: runView,
      recorded: [...byKey.entries()].map(([testCase, e]) => ({ testCase, result: combineResults(e.results), tests: e.results.length })),
      unmatched,
    };
  }

  // ------------------------------------------------------------- verification

  /** Latest result per artifact across all runs (closed or open), for roll-ups. */
  async latestResults(artifactIds: string[], trx?: Tx | Database): Promise<Map<string, { row: ResultRow; run: { id: string; number: number; name: string; status: string } }>> {
    const out = new Map<string, { row: ResultRow; run: { id: string; number: number; name: string; status: string } }>();
    if (artifactIds.length === 0) return out;
    const rows = (await this.resultQuery(trx)
      .innerJoin('test_runs as r', 'r.id', 'x.run_id')
      .select(['r.number as run_number', 'r.name as run_name', 'r.status as run_status'])
      .where('x.artifact_id', 'in', artifactIds)
      .orderBy('x.recorded_at', 'desc')
      .execute()) as (ResultRow & { run_number: number; run_name: string; run_status: string })[];
    for (const r of rows) {
      if (!out.has(r.artifact_id)) out.set(r.artifact_id, { row: r, run: { id: r.run_id, number: r.run_number, name: r.run_name, status: r.run_status } });
    }
    return out;
  }

  private entry(x: { row: ResultRow; run: { id: string; number: number; name: string; status: string } }, current: ArtifactRef): VerificationEntry {
    return {
      run: { id: x.run.id, number: x.run.number, name: x.run.name, status: x.run.status as 'open' | 'closed' },
      result: this.resultView(x.row),
      stale: x.row.tested_version !== current.versionNumber,
    };
  }

  async forArtifact(ctx: ProjectContext, key: string): Promise<ArtifactVerificationView> {
    const a = await this.db.selectFrom('artifacts').select('id').where('project_id', '=', ctx.projectId).where('key', '=', key).orderBy(liveFirst).orderBy('deleted_at', 'desc').executeTakeFirst();
    if (!a) throw notFound(`artifact ${key}`);
    const own = (await this.resultQuery()
      .innerJoin('test_runs as r', 'r.id', 'x.run_id')
      .select(['r.number as run_number', 'r.name as run_name', 'r.status as run_status'])
      .where('x.artifact_id', '=', a.id)
      .orderBy('x.recorded_at', 'desc')
      .execute()) as (ResultRow & { run_number: number; run_name: string; run_status: string })[];
    const linked = await sql<{ other: string; type_key: string }>`
      SELECT CASE WHEN l.source_id = ${a.id} THEN l.target_id ELSE l.source_id END AS other, t.key AS type_key
        FROM links l JOIN link_types t ON t.id = l.link_type_id
       WHERE l.deleted_at IS NULL AND (l.source_id = ${a.id} OR l.target_id = ${a.id})`.execute(this.db);
    const otherIds = [...new Set(linked.rows.map((r) => r.other))];
    const refs = await this.links.refs([a.id, ...otherIds]);
    const types = await this.db
      .selectFrom('artifacts as a')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .select(['a.id', 't.key', 't.definition'])
      .where('a.id', 'in', [a.id, ...otherIds])
      .execute();
    const testIds = new Set(types.filter((t) => isTestType(t.key, t.definition as ItemTypeDefinition)).map((t) => t.id));
    const latest = await this.latestResults([...testIds]);
    const self = refs.get(a.id)!;
    const linkedTests = linked.rows
      .filter((r) => testIds.has(r.other) && !refs.get(r.other)!.deleted)
      .map((r) => {
        const tc = refs.get(r.other)!;
        const l = latest.get(r.other);
        return { testCase: tc, linkType: r.type_key, latest: l ? this.entry(l, tc) : null };
      })
      .sort((x, y) => x.testCase.key.localeCompare(y.testCase.key, 'en', { numeric: true }));
    const results = own.map((r) => this.entry({ row: r, run: { id: r.run_id, number: r.run_number, name: r.run_name, status: r.run_status } }, self));
    const rollup = testIds.has(a.id) && linkedTests.length === 0 ? rollupResults([results[0]?.result.result ?? null]) : rollupResults(linkedTests.map((t) => t.latest?.result.result ?? null));
    return { artifact: self, results, linkedTests, rollup };
  }
}
