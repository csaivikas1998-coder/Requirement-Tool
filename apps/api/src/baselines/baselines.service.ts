import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import {
  canonicalJson,
  compareRank,
  diffSnapshots,
  roleAllows,
  type ArtifactVersionView,
  type BaselineRowView,
  type BaselineTreeView,
  type BaselineVerifyView,
  type BaselineView,
  type CreateBaselineInput,
  type DiffSide,
  type DocumentDiffView,
  type Priority,
  type RichTextDoc,
  type SignatureRequestInput,
  type Snapshot,
  type SnapshotLink,
  type SnapshotRow,
  applies,
  completeSelection,
  type FeatureKind,
} from '@rm/domain';
import { DATABASE, type Database, type Tx } from '../db/database';
import { AuditService } from '../audit/audit.service';
import { SignaturesService } from '../signatures/signatures.service';
import { conflict, forbidden, notFound } from '../common/errors';
import { sha256 } from '../common/hash';
import type { ProjectContext } from '../access/access.service';

interface ActorCtx extends ProjectContext {
  actorId: string;
}

/** What a baseline pins, before ordering. Captured for live documents in one SQL statement. */
interface CapturedNode {
  nodeId: string;
  parentNodeId: string | null;
  artifactId: string;
  versionId: string;
  rank: string;
  contentHash: string;
  /** Phase 4: the pinned version's applicability rule (live capture only). */
  applicability?: string | null;
}

interface CapturedLink {
  linkId: string;
  linkTypeId: string;
  sourceId: string;
  targetId: string;
  sourceVersionId: string;
  targetVersionId: string;
  isSuspect: boolean;
}

interface OrderedNode extends CapturedNode {
  position: number;
  depth: number;
  outline: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Depth-first, rank-ordered, with outline numbers: the same order as the live document tree. */
function order(nodes: CapturedNode[]): OrderedNode[] {
  const children = new Map<string | null, CapturedNode[]>();
  for (const n of nodes) children.set(n.parentNodeId, [...(children.get(n.parentNodeId) ?? []), n]);
  for (const list of children.values()) list.sort((a, b) => compareRank(a.rank, b.rank));
  const out: OrderedNode[] = [];
  const walk = (parent: string | null, prefix: string, depth: number) => {
    (children.get(parent) ?? []).forEach((n, i) => {
      const outline = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      out.push({ ...n, position: out.length, depth, outline });
      walk(n.nodeId, outline, depth + 1);
    });
  };
  walk(null, '', 0);
  return out;
}

/** The baseline's fingerprint: tree, pinned versions (with their content hashes) and links. */
export function snapshotHash(documentId: string, nodes: OrderedNode[], links: CapturedLink[]): string {
  return sha256(
    canonicalJson({
      documentId,
      nodes: [...nodes]
        .sort((a, b) => a.position - b.position)
        .map((n) => ({
          nodeId: n.nodeId,
          parentNodeId: n.parentNodeId,
          artifactId: n.artifactId,
          versionId: n.versionId,
          contentHash: n.contentHash.trim(),
          rank: n.rank,
          position: n.position,
          outline: n.outline,
        })),
      links: [...links]
        .sort((a, b) => a.linkId.localeCompare(b.linkId))
        .map((l) => ({
          linkId: l.linkId,
          linkTypeId: l.linkTypeId,
          sourceId: l.sourceId,
          targetId: l.targetId,
          sourceVersionId: l.sourceVersionId,
          targetVersionId: l.targetVersionId,
          isSuspect: l.isSuspect,
        })),
    }),
  );
}

@Injectable()
export class BaselinesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly signatures: SignaturesService,
  ) {}

  /** Approve/Review/Verify a baseline as a whole (Section 4.3), bound to its snapshot hash. */
  async sign(ctx: { projectId: string; role: import('@rm/domain').Role; actorId: string }, id: string, input: SignatureRequestInput): Promise<void> {
    if (!roleAllows(ctx.role, 'signature.create')) throw forbidden(`role ${ctx.role} cannot sign (signature.create)`);
    if (!UUID_RE.test(id)) throw notFound(`baseline ${id}`);
    await this.db.transaction().execute(async (trx) => {
      const b = await trx.selectFrom('baselines').select(['id', 'snapshot_hash']).where('id', '=', id).where('project_id', '=', ctx.projectId).executeTakeFirst();
      if (!b) throw notFound(`baseline ${id}`);
      await this.signatures.sign(trx, {
        projectId: ctx.projectId,
        userId: ctx.actorId,
        meaning: input.meaning,
        entityType: 'baseline',
        entityId: b.id,
        entityHash: b.snapshot_hash.trim(),
        reauthToken: input.reauthToken,
        comment: input.comment,
      });
    });
  }

  private view(r: {
    id: string;
    document_id: string;
    name: string;
    description: string | null;
    document_title: string;
    document_version_number: number;
    node_count: number;
    link_count: number;
    snapshot_hash: string;
    created_at: Date;
    username: string;
    variant_id: string | null;
    variant_name: string | null;
    variant_features: string[] | null;
  }): BaselineView {
    return {
      id: r.id,
      documentId: r.document_id,
      name: r.name,
      description: r.description,
      documentTitle: r.document_title,
      documentVersionNumber: r.document_version_number,
      nodeCount: r.node_count,
      linkCount: r.link_count,
      snapshotHash: r.snapshot_hash.trim(),
      createdAt: r.created_at.toISOString(),
      createdBy: r.username,
      variant: r.variant_id ? { id: r.variant_id, name: r.variant_name!, features: r.variant_features ?? [] } : null,
    };
  }

  private baseQuery() {
    return this.db.selectFrom('baselines as b').innerJoin('users as u', 'u.id', 'b.created_by').selectAll('b').select('u.username');
  }

  async list(ctx: ProjectContext, documentId?: string): Promise<BaselineView[]> {
    let q = this.baseQuery().where('b.project_id', '=', ctx.projectId);
    if (documentId) {
      if (!UUID_RE.test(documentId)) throw notFound(`document ${documentId}`);
      q = q.where('b.document_id', '=', documentId);
    }
    return (await q.orderBy('b.created_at', 'desc').execute()).map((r) => this.view(r));
  }

  async get(ctx: ProjectContext, id: string): Promise<BaselineView> {
    if (!UUID_RE.test(id)) throw notFound(`baseline ${id}`);
    const r = await this.baseQuery().where('b.project_id', '=', ctx.projectId).where('b.id', '=', id).executeTakeFirst();
    if (!r) throw notFound(`baseline ${id}`);
    return this.view(r);
  }

  /** The live document's tree, versions and links, read in a single statement (one consistent snapshot). */
  private async captureLive(db: Tx | Database, documentId: string): Promise<{ nodes: CapturedNode[]; links: CapturedLink[] }> {
    const r = await sql<{ snap: { nodes: CapturedNode[]; links: CapturedLink[] } }>`
      WITH n AS (
        SELECT n.id, n.parent_node_id, n.artifact_id, n.rank, a.current_version_id, v.content_hash, v.applicability
          FROM document_nodes n
          JOIN artifacts a ON a.id = n.artifact_id
          JOIN artifact_versions v ON v.id = a.current_version_id
         WHERE n.document_id = ${documentId} AND n.removed_at IS NULL
      )
      SELECT json_build_object(
        'nodes', (SELECT coalesce(json_agg(json_build_object(
                    'nodeId', n.id, 'parentNodeId', n.parent_node_id, 'artifactId', n.artifact_id,
                    'versionId', n.current_version_id, 'rank', n.rank, 'contentHash', n.content_hash, 'applicability', n.applicability)), '[]'::json) FROM n),
        'links', (SELECT coalesce(json_agg(json_build_object(
                    'linkId', l.id, 'linkTypeId', l.link_type_id, 'sourceId', l.source_id, 'targetId', l.target_id,
                    'sourceVersionId', sa.current_version_id, 'targetVersionId', ta.current_version_id, 'isSuspect', l.is_suspect)), '[]'::json)
                    FROM links l
                    JOIN artifacts sa ON sa.id = l.source_id
                    JOIN artifacts ta ON ta.id = l.target_id
                   WHERE l.deleted_at IS NULL
                     AND (l.source_id IN (SELECT artifact_id FROM n) OR l.target_id IN (SELECT artifact_id FROM n)))
      ) AS snap`.execute(db);
    return r.rows[0]!.snap;
  }

  async create(ctx: ActorCtx, documentId: string, input: CreateBaselineInput): Promise<BaselineView> {
    if (!UUID_RE.test(documentId)) throw notFound(`document ${documentId}`);
    const id = await this.db.transaction().execute(async (trx) => {
      // FOR SHARE blocks structural edits (they lock the document FOR UPDATE) while we read.
      const d = await trx
        .selectFrom('documents')
        .selectAll()
        .where('id', '=', documentId)
        .where('project_id', '=', ctx.projectId)
        .where('deleted_at', 'is', null)
        .forShare()
        .executeTakeFirst();
      if (!d) throw notFound(`document ${documentId}`);
      const dup = await trx.selectFrom('baselines').select('id').where('document_id', '=', documentId).where('name', '=', input.name).executeTakeFirst();
      if (dup) throw conflict(`this document already has a baseline named "${input.name}"`);
      const cap = await this.captureLive(trx, documentId);
      let variant: { id: string; name: string; features: string[] } | null = null;
      if (input.variantId) {
        if (!UUID_RE.test(input.variantId)) throw notFound(`variant ${input.variantId}`);
        const v = await trx.selectFrom('variants').select(['id', 'name', 'features']).where('id', '=', input.variantId).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).executeTakeFirst();
        if (!v) throw notFound(`variant ${input.variantId}`);
        const model = await trx.selectFrom('features').select(['id', 'key', 'parent_id', 'kind', 'retired']).where('project_id', '=', ctx.projectId).execute();
        const keyOf = new Map(model.map((f) => [f.id, f.key]));
        variant = { id: v.id, name: v.name, features: completeSelection(model.map((f) => ({ key: f.key, parentKey: f.parent_id ? keyOf.get(f.parent_id)! : null, kind: f.kind as FeatureKind, retired: f.retired })), v.features) };
        // Keep the items the variant includes; leaving out a heading leaves out its section.
        const selected = new Set(variant.features);
        const kept = new Set<string>();
        for (const n of order(cap.nodes)) {
          if ((n.parentNodeId === null || kept.has(n.parentNodeId)) && applies(n.applicability, selected)) kept.add(n.nodeId);
        }
        const keptArtifacts = new Set(cap.nodes.filter((n) => kept.has(n.nodeId)).map((n) => n.artifactId));
        cap.nodes = cap.nodes.filter((n) => kept.has(n.nodeId));
        cap.links = cap.links.filter((l) => keptArtifacts.has(l.sourceId) || keptArtifacts.has(l.targetId));
      }
      const nodes = order(cap.nodes);
      const hash = snapshotHash(documentId, nodes, cap.links);
      const b = await trx
        .insertInto('baselines')
        .values({
          project_id: ctx.projectId,
          document_id: documentId,
          name: input.name,
          description: input.description ?? null,
          document_title: d.title,
          document_version_number: d.version_number,
          node_count: nodes.length,
          link_count: cap.links.length,
          snapshot_hash: hash,
          created_by: ctx.actorId,
          variant_id: variant?.id ?? null,
          variant_name: variant?.name ?? null,
          variant_features: variant?.features ?? null,
        })
        .returning(['id'])
        .executeTakeFirstOrThrow();
      for (let i = 0; i < nodes.length; i += 500) {
        await trx
          .insertInto('baseline_nodes')
          .values(
            nodes.slice(i, i + 500).map((n) => ({
              baseline_id: b.id,
              node_id: n.nodeId,
              parent_node_id: n.parentNodeId,
              artifact_id: n.artifactId,
              artifact_version_id: n.versionId,
              rank: n.rank,
              position: n.position,
              depth: n.depth,
              outline: n.outline,
            })),
          )
          .execute();
      }
      for (let i = 0; i < cap.links.length; i += 500) {
        await trx
          .insertInto('baseline_links')
          .values(
            cap.links.slice(i, i + 500).map((l) => ({
              baseline_id: b.id,
              link_id: l.linkId,
              link_type_id: l.linkTypeId,
              source_id: l.sourceId,
              target_id: l.targetId,
              source_version_id: l.sourceVersionId,
              target_version_id: l.targetVersionId,
              is_suspect: l.isSuspect,
            })),
          )
          .execute();
      }
      await this.audit.append(trx, {
        projectId: ctx.projectId,
        actorId: ctx.actorId,
        action: 'baseline.created',
        entityType: 'baseline',
        entityId: b.id,
        after: { documentId, documentTitle: d.title, name: input.name, documentVersion: d.version_number, nodes: nodes.length, links: cap.links.length, snapshotHash: hash, variant: variant ? { name: variant.name, features: variant.features } : null },
      });
      return b.id;
    });
    return this.get(ctx, id);
  }

  private async storedCapture(baselineId: string): Promise<{ nodes: OrderedNode[]; links: CapturedLink[] }> {
    const nodes = await this.db
      .selectFrom('baseline_nodes as n')
      .innerJoin('artifact_versions as v', 'v.id', 'n.artifact_version_id')
      .select(['n.node_id', 'n.parent_node_id', 'n.artifact_id', 'n.artifact_version_id', 'n.rank', 'n.position', 'n.depth', 'n.outline', 'v.content_hash'])
      .where('n.baseline_id', '=', baselineId)
      .orderBy('n.position')
      .execute();
    const links = await this.db.selectFrom('baseline_links').selectAll().where('baseline_id', '=', baselineId).execute();
    return {
      nodes: nodes.map((n) => ({
        nodeId: n.node_id,
        parentNodeId: n.parent_node_id,
        artifactId: n.artifact_id,
        versionId: n.artifact_version_id,
        rank: n.rank,
        contentHash: n.content_hash,
        position: n.position,
        depth: n.depth,
        outline: n.outline,
      })),
      links: links.map((l) => ({
        linkId: l.link_id,
        linkTypeId: l.link_type_id,
        sourceId: l.source_id,
        targetId: l.target_id,
        sourceVersionId: l.source_version_id,
        targetVersionId: l.target_version_id,
        isSuspect: l.is_suspect,
      })),
    };
  }

  async verify(ctx: ProjectContext, id: string): Promise<BaselineVerifyView> {
    const b = await this.get(ctx, id);
    const cap = await this.storedCapture(id);
    const recomputed = snapshotHash(b.documentId, cap.nodes, cap.links);
    return { ok: recomputed === b.snapshotHash, storedHash: b.snapshotHash, recomputedHash: recomputed };
  }

  /** Version rows (with keys and type keys) for a set of version ids. */
  private async versions(ids: string[]) {
    if (ids.length === 0) return new Map<string, ArtifactVersionView>();
    const rows = await this.db
      .selectFrom('artifact_versions as v')
      .innerJoin('artifacts as a', 'a.id', 'v.artifact_id')
      .innerJoin('item_types as t', 't.id', 'a.item_type_id')
      .innerJoin('users as u', 'u.id', 'v.created_by')
      .selectAll('v')
      .select(['a.key', 't.key as type_key', 'u.username', 'u.display_name', 'u.email'])
      .where('v.id', 'in', ids)
      .execute();
    return new Map(
      rows.map((v): [string, ArtifactVersionView] => [
        v.id,
        {
          id: v.id,
          artifactId: v.artifact_id,
          key: v.key,
          versionNumber: v.version_number,
          itemType: v.type_key,
          itemTypeSchemaVersion: v.item_type_schema_version,
          title: v.title,
          content: v.content as RichTextDoc,
          contentText: v.content_text,
          status: v.status,
          priority: v.priority as Priority | null,
          attributes: v.custom_attributes,
          contentHash: v.content_hash.trim(),
          changeReason: v.change_reason,
          createdAt: v.created_at.toISOString(),
          createdBy: { id: v.created_by, username: v.username, displayName: v.display_name, email: v.email },
          applicability: v.applicability,
        },
      ]),
    );
  }

  /** The document exactly as it was: pinned versions in pinned order, even if the document has since changed or been deleted. */
  async tree(ctx: ProjectContext, id: string): Promise<BaselineTreeView> {
    const baseline = await this.get(ctx, id);
    const cap = await this.storedCapture(id);
    const versions = await this.versions(cap.nodes.map((n) => n.versionId));
    const rows: BaselineRowView[] = cap.nodes.map((n) => ({
      nodeId: n.nodeId,
      parentNodeId: n.parentNodeId,
      depth: n.depth,
      outline: n.outline,
      artifact: versions.get(n.versionId)!,
    }));
    return { baseline, rows };
  }

  // ------------------------------------------------------------------ diff

  private async toSnapshot(cap: { nodes: OrderedNode[]; links: CapturedLink[] }): Promise<Snapshot> {
    const versionIds = new Set<string>(cap.nodes.map((n) => n.versionId));
    for (const l of cap.links) {
      versionIds.add(l.sourceVersionId);
      versionIds.add(l.targetVersionId);
    }
    const versions = await this.versions([...versionIds]);
    const linkTypeIds = [...new Set(cap.links.map((l) => l.linkTypeId))];
    const typeKeys = new Map(
      linkTypeIds.length ? (await this.db.selectFrom('link_types').select(['id', 'key']).where('id', 'in', linkTypeIds).execute()).map((t) => [t.id, t.key]) : [],
    );
    const artifactOfNode = new Map(cap.nodes.map((n) => [n.nodeId, n.artifactId]));
    const rows: SnapshotRow[] = cap.nodes.map((n) => {
      const v = versions.get(n.versionId)!;
      return {
        artifactId: n.artifactId,
        key: v.key,
        nodeId: n.nodeId,
        parentArtifactId: n.parentNodeId ? (artifactOfNode.get(n.parentNodeId) ?? null) : null,
        position: n.position,
        depth: n.depth,
        outline: n.outline,
        versionId: v.id,
        versionNumber: v.versionNumber,
        itemType: v.itemType,
        title: v.title,
        content: v.content,
        contentText: v.contentText,
        status: v.status,
        priority: v.priority,
        attributes: v.attributes,
        contentHash: v.contentHash,
      };
    });
    const links: SnapshotLink[] = cap.links.map((l) => ({
      linkId: l.linkId,
      linkType: typeKeys.get(l.linkTypeId) ?? l.linkTypeId,
      sourceKey: versions.get(l.sourceVersionId)!.key,
      targetKey: versions.get(l.targetVersionId)!.key,
      sourceVersionNumber: versions.get(l.sourceVersionId)!.versionNumber,
      targetVersionNumber: versions.get(l.targetVersionId)!.versionNumber,
      isSuspect: l.isSuspect,
    }));
    return { rows, links };
  }

  private async side(ctx: ProjectContext, documentId: string, ref: string): Promise<{ side: DiffSide; snapshot: Snapshot }> {
    if (ref === 'live') {
      const d = await this.db.selectFrom('documents').select(['id', 'updated_at']).where('id', '=', documentId).where('project_id', '=', ctx.projectId).where('deleted_at', 'is', null).executeTakeFirst();
      if (!d) throw notFound(`document ${documentId}`);
      const cap = await this.captureLive(this.db, documentId);
      return { side: { kind: 'live', id: null, name: 'Current document', createdAt: null }, snapshot: await this.toSnapshot({ nodes: order(cap.nodes), links: cap.links }) };
    }
    const b = await this.get(ctx, ref);
    if (b.documentId !== documentId) throw notFound(`baseline ${ref} of this document`);
    return { side: { kind: 'baseline', id: b.id, name: b.name, createdAt: b.createdAt }, snapshot: await this.toSnapshot(await this.storedCapture(b.id)) };
  }

  async diff(ctx: ProjectContext, documentId: string, from: string, to: string): Promise<DocumentDiffView> {
    if (!UUID_RE.test(documentId)) throw notFound(`document ${documentId}`);
    const exists = await this.db.selectFrom('documents').select('id').where('id', '=', documentId).where('project_id', '=', ctx.projectId).executeTakeFirst();
    if (!exists) throw notFound(`document ${documentId}`);
    const a = await this.side(ctx, documentId, from);
    const b = await this.side(ctx, documentId, to);
    return { documentId, from: a.side, to: b.side, ...diffSnapshots(a.snapshot, b.snapshot) };
  }
}
