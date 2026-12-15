import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  DEFAULT_TRACE_CHAIN,
  IMPACT_MAX_PATHS,
  VERIFICATION_RESULTS,
  type ArtifactRef,
  type CoverageItem,
  type CoverageLevel,
  type CoverageTrace,
  type CoverageView,
  type ImpactDirection,
  type ImpactEdge,
  type ImpactNode,
  type ImpactView,
  type ItemTypeDefinition,
  type MatrixCell,
  type MatrixView,
  type RollupResult,
} from '@rm/domain';
import { DATABASE, type Database, liveFirst } from '../db/database';
import { notFound, unprocessable } from '../common/errors';
import type { ProjectContext } from '../access/access.service';
import { LinksService } from './links.service';
import { TestRunsService } from '../verification/test-runs.service';

interface WalkRow {
  artifact_id: string;
  depth: number;
  path: string[];
  link_id: string;
  is_cycle: boolean;
}

interface LiveLink {
  id: string;
  source_id: string;
  target_id: string;
  type_key: string;
  is_suspect: boolean;
}

@Injectable()
export class TraceabilityService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly links: LinksService,
    private readonly testRuns: TestRunsService,
  ) {}

  // ------------------------------------------------------------------ impact analysis

  /**
   * N-hop walk over live links with a recursive CTE (section 6.5): depth limit,
   * visited-path array so cycles terminate, and a cap on the number of paths.
   * Downstream follows links into the item (target = item, next = source).
   */
  private async walk(rootId: string, dir: 'downstream' | 'upstream', depth: number, types: string[] | null): Promise<{ rows: WalkRow[]; truncated: boolean }> {
    const next = dir === 'downstream' ? sql.ref('l.source_id') : sql.ref('l.target_id');
    const from = dir === 'downstream' ? sql.ref('l.target_id') : sql.ref('l.source_id');
    const r = await sql<WalkRow>`
      WITH RECURSIVE walk(artifact_id, depth, path, link_id, is_cycle) AS (
        SELECT ${rootId}::uuid, 0, ARRAY[${rootId}::uuid], NULL::uuid, false
        UNION ALL
        SELECT ${next}, w.depth + 1, w.path || ${next}, l.id, ${next} = ANY(w.path)
          FROM walk w
          JOIN links l ON ${from} = w.artifact_id AND l.deleted_at IS NULL
          JOIN link_types t ON t.id = l.link_type_id
         WHERE NOT w.is_cycle
           AND w.depth < ${depth}
           AND (${types}::text[] IS NULL OR t.key = ANY(${types}::text[]))
      )
      SELECT artifact_id, depth, path, link_id, is_cycle FROM walk WHERE depth > 0
      LIMIT ${IMPACT_MAX_PATHS + 1}`.execute(this.db);
    const truncated = r.rows.length > IMPACT_MAX_PATHS;
    return { rows: truncated ? r.rows.slice(0, IMPACT_MAX_PATHS) : r.rows, truncated };
  }

  async impact(ctx: ProjectContext, key: string, q: { direction: ImpactDirection; depth: number; linkTypes?: string[] }): Promise<ImpactView> {
    const root = await this.db.selectFrom('artifacts').select('id').where('project_id', '=', ctx.projectId).where('key', '=', key).orderBy(liveFirst).orderBy('deleted_at', 'desc').executeTakeFirst();
    if (!root) throw notFound(`artifact ${key}`);
    const dirs: ('downstream' | 'upstream')[] = q.direction === 'both' ? ['downstream', 'upstream'] : [q.direction];
    const walks = await Promise.all(dirs.map(async (d) => ({ d, ...(await this.walk(root.id, d, q.depth, q.linkTypes ?? null)) })));
    const allIds = new Set<string>([root.id]);
    const linkIds = new Set<string>();
    for (const w of walks) for (const r of w.rows) {
      r.path.forEach((p) => allIds.add(p));
      linkIds.add(r.link_id);
    }
    const refs = await this.links.refs([...allIds]);
    const linkRows = linkIds.size
      ? await this.db
          .selectFrom('links as l')
          .innerJoin('link_types as t', 't.id', 'l.link_type_id')
          .select(['l.id', 'l.source_id', 'l.target_id', 'l.is_suspect', 't.key as type_key'])
          .where('l.id', 'in', [...linkIds])
          .execute()
      : [];
    const edgeOf = new Map<string, ImpactEdge>(
      linkRows.map((l) => [l.id, { linkId: l.id, linkType: l.type_key, sourceKey: refs.get(l.source_id)!.key, targetKey: refs.get(l.target_id)!.key, isSuspect: l.is_suspect }]),
    );
    const keyOf = (id: string) => refs.get(id)!.key;
    const nodes: ImpactNode[] = [];
    const cycles: ImpactView['cycles'] = [];
    for (const w of walks) {
      const seen = new Set<string>([root.id]);
      for (const r of w.rows) {
        if (r.is_cycle) {
          cycles.push({ direction: w.d, path: r.path.map(keyOf) });
          continue;
        }
        if (seen.has(r.artifact_id)) continue; // rows come breadth-first, so the first hit is the shortest
        seen.add(r.artifact_id);
        nodes.push({ artifact: refs.get(r.artifact_id)!, direction: w.d, depth: r.depth, path: r.path.map(keyOf), via: edgeOf.get(r.link_id)! });
      }
    }
    nodes.sort((a, b) => (a.direction === b.direction ? a.depth - b.depth || a.artifact.key.localeCompare(b.artifact.key) : a.direction === 'downstream' ? -1 : 1));
    return {
      root: refs.get(root.id)!,
      direction: q.direction,
      maxDepth: q.depth,
      nodes,
      edges: [...edgeOf.values()].sort((a, b) => `${a.sourceKey}${a.targetKey}`.localeCompare(`${b.sourceKey}${b.targetKey}`)),
      cycles,
      truncated: walks.some((w) => w.truncated),
    };
  }

  // ------------------------------------------------------------------ coverage and matrix

  private async typesByKey(ctx: ProjectContext, keys: string[]): Promise<Map<string, { id: string; definition: ItemTypeDefinition }>> {
    const rows = await this.db.selectFrom('item_types').select(['id', 'key', 'definition']).where('project_id', '=', ctx.projectId).where('key', 'in', keys).execute();
    const out = new Map(rows.map((r) => [r.key, { id: r.id, definition: r.definition as ItemTypeDefinition }]));
    const missing = keys.filter((k) => !out.has(k));
    if (missing.length) throw unprocessable(`unknown item type(s): ${missing.join(', ')}`);
    return out;
  }

  private async liveItems(typeIds: string[]) {
    const rows = await this.db
      .selectFrom('artifacts as a')
      .innerJoin('artifact_versions as v', 'v.id', 'a.current_version_id')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .select(['a.id', 'a.key', 'a.version_number', 'v.title', 'v.status', 'v.custom_attributes', 't.key as type_key'])
      .where('a.item_type_id', 'in', typeIds)
      .where('a.deleted_at', 'is', null)
      .execute();
    rows.sort((x, y) => x.key.localeCompare(y.key, 'en', { numeric: true }));
    return rows.map((r) => ({
      ref: { id: r.id, key: r.key, title: r.title, itemType: r.type_key, status: r.status, versionNumber: r.version_number, deleted: false } as ArtifactRef,
      attributes: r.custom_attributes,
    }));
  }

  private async liveLinksAmong(ids: string[], types: string[] | null): Promise<LiveLink[]> {
    if (ids.length === 0) return [];
    const r = await sql<LiveLink>`
      SELECT l.id, l.source_id, l.target_id, t.key AS type_key, l.is_suspect
        FROM links l JOIN link_types t ON t.id = l.link_type_id
       WHERE l.deleted_at IS NULL
         AND l.source_id = ANY(${ids}::uuid[]) AND l.target_id = ANY(${ids}::uuid[])
         AND (${types}::text[] IS NULL OR t.key = ANY(${types}::text[]))`.execute(this.db);
    return r.rows;
  }

  /**
   * Coverage along a chain of item types. A link in either direction between
   * items of adjacent levels counts as a trace (the convention is that the
   * lower level is the source).
   */
  async coverage(ctx: ProjectContext, q: { chain?: string[]; linkTypes?: string[]; resultAttribute: string }): Promise<CoverageView> {
    const chain = q.chain ?? DEFAULT_TRACE_CHAIN;
    const types = await this.typesByKey(ctx, chain);
    const items = await this.liveItems([...types.values()].map((t) => t.id));
    const links = await this.liveLinksAmong(items.map((i) => i.ref.id), q.linkTypes ?? null);
    const byId = new Map(items.map((i) => [i.ref.id, i]));
    const level = (typeKey: string) => items.filter((i) => i.ref.itemType === typeKey);
    const lastType = types.get(chain[chain.length - 1]!)!;
    const resultDef = lastType.definition.attributes.find((a) => a.key === q.resultAttribute);

    const tracesBetween = (id: string, otherType: string): CoverageTrace[] =>
      links
        .filter((l) => (l.source_id === id || l.target_id === id) && byId.get(l.source_id === id ? l.target_id : l.source_id)?.ref.itemType === otherType)
        .map((l) => ({ key: byId.get(l.source_id === id ? l.target_id : l.source_id)!.ref.key, linkId: l.id, linkType: l.type_key, isSuspect: l.is_suspect }))
        .sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }) || a.linkType.localeCompare(b.linkType));

    // Leaf results, then roll up level by level from the bottom. Phase 4: the latest
    // test-run result wins; the result attribute is the fallback for items never run.
    const lastLevelIds = items.filter((i) => i.ref.itemType === chain[chain.length - 1]).map((i) => i.ref.id);
    const runResults = await this.testRuns.latestResults(lastLevelIds);
    const leafResult = (id: string, attrs: Record<string, unknown>): 'Pass' | 'Fail' | 'Not Run' => {
      const run = runResults.get(id)?.row.result;
      if (run) return run === 'Pass' || run === 'Fail' ? run : 'Not Run';
      const v = attrs[q.resultAttribute];
      return (VERIFICATION_RESULTS as readonly string[]).includes(v as string) ? (v as 'Pass' | 'Fail' | 'Not Run') : 'Not Run';
    };
    const keyToId = new Map(items.map((i) => [i.ref.key, i.ref.id]));
    const leaves = new Map<string, Set<string>>(); // item id -> reachable leaf ids
    const levels: CoverageLevel[] = [];
    const draft: CoverageItem[][] = chain.map(() => []);
    for (let li = chain.length - 1; li >= 0; li--) {
      const typeKey = chain[li]!;
      for (const it of level(typeKey)) {
        const upstream = li > 0 ? tracesBetween(it.ref.id, chain[li - 1]!) : [];
        const downstream = li < chain.length - 1 ? tracesBetween(it.ref.id, chain[li + 1]!) : [];
        const reach = new Set<string>();
        if (li === chain.length - 1) reach.add(it.ref.id);
        else for (const d of downstream) for (const x of leaves.get(keyToId.get(d.key)!) ?? []) reach.add(x);
        leaves.set(it.ref.id, reach);
        const results = [...reach].map((id) => leafResult(id, byId.get(id)!.attributes));
        const verification: RollupResult =
          results.length === 0 ? 'No tests' : results.includes('Fail') ? 'Fail' : results.includes('Not Run') ? 'Not Run' : 'Pass';
        draft[li]!.push({
          artifact: it.ref,
          upstream,
          downstream,
          covered: li < chain.length - 1 ? downstream.length > 0 : null,
          orphan: li > 0 ? upstream.length === 0 : null,
          verification,
        });
      }
    }
    chain.forEach((typeKey, li) => {
      const list = draft[li]!;
      const suspectIds = new Set<string>();
      for (const it of list) for (const t of [...it.upstream, ...it.downstream]) if (t.isSuspect) suspectIds.add(t.linkId);
      levels.push({
        itemType: typeKey,
        name: types.get(typeKey)!.definition.name,
        items: list,
        totals: {
          items: list.length,
          covered: list.filter((i) => i.covered === true).length,
          uncovered: list.filter((i) => i.covered === false).length,
          orphans: list.filter((i) => i.orphan === true).length,
          suspectLinks: suspectIds.size,
          pass: list.filter((i) => i.verification === 'Pass').length,
          fail: list.filter((i) => i.verification === 'Fail').length,
          notRun: list.filter((i) => i.verification === 'Not Run').length,
          noTests: list.filter((i) => i.verification === 'No tests').length,
        },
      });
    });
    return { chain, linkTypes: q.linkTypes ?? null, resultAttribute: q.resultAttribute, resultAttributeDefined: !!resultDef, levels };
  }

  async matrix(ctx: ProjectContext, q: { rows: string; cols: string; linkTypes?: string[] }): Promise<MatrixView> {
    const types = await this.typesByKey(ctx, [...new Set([q.rows, q.cols])]);
    const items = await this.liveItems([...types.values()].map((t) => t.id));
    const rows = items.filter((i) => i.ref.itemType === q.rows).map((i) => i.ref);
    const cols = items.filter((i) => i.ref.itemType === q.cols).map((i) => i.ref);
    const rowIds = new Set(rows.map((r) => r.id));
    const colIds = new Set(cols.map((c) => c.id));
    const links = await this.liveLinksAmong(items.map((i) => i.ref.id), q.linkTypes ?? null);
    const keyOf = new Map(items.map((i) => [i.ref.id, i.ref.key]));
    const cells = new Map<string, MatrixCell>();
    const add = (rowId: string, colId: string, l: LiveLink, direction: 'row→col' | 'col→row') => {
      const k = `${rowId}|${colId}`;
      const c = cells.get(k) ?? { rowKey: keyOf.get(rowId)!, colKey: keyOf.get(colId)!, links: [] };
      if (!c.links.some((x) => x.linkId === l.id)) c.links.push({ linkId: l.id, linkType: l.type_key, direction, isSuspect: l.is_suspect });
      cells.set(k, c);
    };
    for (const l of links) {
      if (rowIds.has(l.source_id) && colIds.has(l.target_id)) add(l.source_id, l.target_id, l, 'row→col');
      if (rowIds.has(l.target_id) && colIds.has(l.source_id)) add(l.target_id, l.source_id, l, 'col→row');
    }
    const list = [...cells.values()].sort((a, b) => a.rowKey.localeCompare(b.rowKey, 'en', { numeric: true }) || a.colKey.localeCompare(b.colKey, 'en', { numeric: true }));
    return {
      rowType: q.rows,
      colType: q.cols,
      rows,
      cols,
      cells: list,
      totals: {
        rowsCovered: new Set(list.map((c) => c.rowKey)).size,
        colsCovered: new Set(list.map((c) => c.colKey)).size,
        suspect: new Set(list.flatMap((c) => c.links.filter((l) => l.isSuspect).map((l) => l.linkId))).size,
      },
    };
  }
}
