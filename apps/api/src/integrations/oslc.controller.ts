import { Controller, Get, Inject, Param, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { sql } from 'kysely';
import type { ArtifactView } from '@rm/domain';
import { APP_CONFIG, type AppConfig } from '../config';
import { DATABASE, type Database } from '../db/database';
import { AccessService, type ProjectContext } from '../access/access.service';
import { Public, User, type CurrentUser } from '../auth/auth.guard';
import { ArtifactsService } from '../artifacts/artifacts.service';
import { notFound } from '../common/errors';

/**
 * OSLC RM 2.0 readiness: a read-only OSLC Requirements Management provider, so
 * tools that speak OSLC (test managers, change managers, ALM suites) can discover
 * projects, query requirements and follow stable resource URIs. RDF/XML by
 * default, JSON-LD when asked for. Authentication is the normal bearer token
 * (a person's, or a project API token).
 */
const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  dcterms: 'http://purl.org/dc/terms/',
  oslc: 'http://open-services.net/ns/core#',
  oslc_rm: 'http://open-services.net/ns/rm#',
  jd: 'http://jazz.net/xmlns/prod/jazz/discovery/1.0/',
  rm: 'urn:rm-platform:ns#',
};

/** Standard OSLC RM predicates for the default link types. [on the source, on the target]. */
const STANDARD: Record<string, [string | null, string | null]> = {
  satisfies: ['oslc_rm:satisfies', 'oslc_rm:satisfiedBy'],
  verifies: [null, 'oslc_rm:validatedBy'],
  implements: [null, 'oslc_rm:implementedBy'],
  derives_from: ['oslc_rm:elaborates', 'oslc_rm:elaboratedBy'],
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function xmlns(): string {
  return Object.entries(NS)
    .map(([k, v]) => `xmlns:${k}="${v}"`)
    .join(' ');
}

interface Triple {
  p: string;
  /** Literal value, or a resource URI when `ref` is set. */
  v: string;
  ref?: boolean;
}

function rdfXml(type: string, about: string, triples: Triple[]): string {
  const body = triples.map((t) => (t.ref ? `    <${t.p} rdf:resource="${esc(t.v)}"/>` : `    <${t.p}>${esc(t.v)}</${t.p}>`)).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rdf:RDF ${xmlns()}>\n  <${type} rdf:about="${esc(about)}">\n${body}\n  </${type}>\n</rdf:RDF>\n`;
}

function jsonLd(type: string, about: string, triples: Triple[]): Record<string, unknown> {
  const out: Record<string, unknown> = { '@context': NS, '@id': about, '@type': type };
  for (const t of triples) {
    const v = t.ref ? { '@id': t.v } : t.v;
    const cur = out[t.p];
    out[t.p] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
  }
  return out;
}

function wantsJson(req: Request): boolean {
  const a = req.headers.accept ?? '';
  return /application\/(ld\+)?json/.test(a) && !/application\/rdf\+xml/.test(a);
}

@Controller('oslc')
export class OslcController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly access: AccessService,
    private readonly artifacts: ArtifactsService,
  ) {}

  private base(req: Request): string {
    return (this.config.PUBLIC_BASE_URL ?? `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  }

  private send(req: Request, res: Response, type: string, about: string, triples: Triple[]): void {
    res.setHeader('OSLC-Core-Version', '2.0');
    if (wantsJson(req)) {
      res.type('application/ld+json').send(JSON.stringify(jsonLd(type, about, triples)));
    } else {
      res.type('application/rdf+xml').send(rdfXml(type, about, triples));
    }
  }

  @Public()
  @Get('rootservices')
  rootservices(@Req() req: Request, @Res() res: Response): void {
    const b = this.base(req);
    this.send(req, res, 'rdf:Description', `${b}/oslc/rootservices`, [
      { p: 'dcterms:title', v: 'RM platform OSLC root services' },
      { p: 'oslc_rm:rmServiceProviders', v: `${b}/oslc/catalog`, ref: true },
    ]);
  }

  @Get('catalog')
  async catalog(@Req() req: Request, @Res() res: Response, @User() user: CurrentUser): Promise<void> {
    const b = this.base(req);
    const projects = await this.db
      .selectFrom('projects as p')
      .innerJoin('project_members as m', 'm.project_id', 'p.id')
      .select(['p.key', 'p.name'])
      .where('m.user_id', '=', user.id)
      .where('p.deleted_at', 'is', null)
      .orderBy('p.key')
      .execute();
    this.send(req, res, 'oslc:ServiceProviderCatalog', `${b}/oslc/catalog`, [
      { p: 'dcterms:title', v: 'Requirements projects' },
      { p: 'oslc:domain', v: NS.oslc_rm, ref: true },
      ...projects.map((p) => ({ p: 'oslc:serviceProvider', v: `${b}/oslc/projects/${p.key}/provider`, ref: true })),
    ]);
  }

  @Get('projects/:projectKey/provider')
  async provider(@Param('projectKey') projectKey: string, @Req() req: Request, @Res() res: Response, @User() user: CurrentUser): Promise<void> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const b = this.base(req);
    const p = `${b}/oslc/projects/${ctx.projectKey}`;
    this.send(req, res, 'oslc:ServiceProvider', `${p}/provider`, [
      { p: 'dcterms:title', v: ctx.projectKey },
      { p: 'oslc:domain', v: NS.oslc_rm, ref: true },
      { p: 'oslc:queryBase', v: `${p}/requirements`, ref: true },
      { p: 'oslc:resourceShape', v: `${b}/oslc/shapes/requirement`, ref: true },
      { p: 'oslc:resourceType', v: `${NS.oslc_rm}Requirement`, ref: true },
      { p: 'rm:restApi', v: `${b}/api/v1/projects/${ctx.projectKey}`, ref: true },
    ]);
  }

  @Public()
  @Get('shapes/requirement')
  shape(@Req() req: Request, @Res() res: Response): void {
    const b = this.base(req);
    this.send(req, res, 'oslc:ResourceShape', `${b}/oslc/shapes/requirement`, [
      { p: 'dcterms:title', v: 'Requirement' },
      { p: 'oslc:describes', v: `${NS.oslc_rm}Requirement`, ref: true },
      ...['dcterms:identifier', 'dcterms:title', 'dcterms:description', 'dcterms:created', 'dcterms:modified', 'rm:status', 'rm:itemType', 'rm:version', 'oslc_rm:satisfiedBy', 'oslc_rm:validatedBy', 'oslc_rm:implementedBy'].map((v) => ({ p: 'oslc:property', v })),
    ]);
  }

  private async triples(ctx: ProjectContext, a: ArtifactView, b: string, version?: number): Promise<Triple[]> {
    const p = `${b}/oslc/projects/${ctx.projectKey}/requirements`;
    const t: Triple[] = [
      { p: 'dcterms:identifier', v: a.key },
      { p: 'dcterms:title', v: a.title },
      { p: 'dcterms:description', v: a.contentText },
      { p: 'dcterms:created', v: a.createdAtFirst },
      { p: 'dcterms:modified', v: a.createdAt },
      { p: 'rm:status', v: a.status },
      { p: 'rm:itemType', v: a.itemType },
      { p: 'rm:version', v: String(a.versionNumber) },
      { p: 'rm:contentHash', v: a.contentHash },
      { p: 'rm:restResource', v: `${b}${a.uri}`, ref: true },
      { p: 'oslc:serviceProvider', v: `${b}/oslc/projects/${ctx.projectKey}/provider`, ref: true },
    ];
    if (version === undefined) t.push({ p: 'rm:currentVersion', v: `${p}/${a.key}/versions/${a.versionNumber}`, ref: true });
    if (a.priority) t.push({ p: 'rm:priority', v: a.priority });
    for (const [k, v] of Object.entries(a.attributes)) t.push({ p: 'rm:attribute', v: `${k}=${Array.isArray(v) ? v.join(',') : String(v)}` });
    if (version !== undefined) return t;
    const links = await sql<{ type_key: string; source_key: string; target_key: string; is_suspect: boolean; outgoing: boolean }>`
      SELECT t.key AS type_key, s.key AS source_key, g.key AS target_key, l.is_suspect, l.source_id = ${a.artifactId} AS outgoing
        FROM links l JOIN link_types t ON t.id = l.link_type_id
        JOIN artifacts s ON s.id = l.source_id JOIN artifacts g ON g.id = l.target_id
       WHERE l.deleted_at IS NULL AND (l.source_id = ${a.artifactId} OR l.target_id = ${a.artifactId})
       ORDER BY t.key, s.key, g.key`.execute(this.db);
    for (const l of links.rows) {
      const [onSource, onTarget] = STANDARD[l.type_key] ?? [null, null];
      const other = `${p}/${l.outgoing ? l.target_key : l.source_key}`;
      const pred = l.outgoing ? onSource ?? `rm:${l.type_key}` : onTarget ?? `rm:${l.type_key}_by`;
      t.push({ p: pred, v: other, ref: true });
      if (l.is_suspect) t.push({ p: 'rm:suspectLink', v: other, ref: true });
    }
    const refs = await this.db.selectFrom('external_refs').select(['kind', 'url']).where('artifact_id', '=', a.artifactId).where('deleted_at', 'is', null).execute();
    for (const r of refs) t.push({ p: r.kind === 'issue' ? 'oslc_rm:trackedBy' : 'oslc_rm:implementedBy', v: r.url, ref: true });
    return t;
  }

  @Get('projects/:projectKey/requirements')
  async query(
    @Param('projectKey') projectKey: string,
    @Query() q: Record<string, string>,
    @Req() req: Request,
    @Res() res: Response,
    @User() user: CurrentUser,
  ): Promise<void> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const b = this.base(req);
    const pageSize = Math.min(Math.max(Number(q['oslc.pageSize']) || 100, 1), 500);
    const page = Math.max(Number(q.page) || 1, 1);
    // oslc.where: only `dcterms:identifier="KEY"` (or `in [...]`) is supported; enough for link resolution.
    const where = q['oslc.where'] ?? '';
    const ids = [...where.matchAll(/"([A-Z][A-Z0-9]{0,7}-\d{4,})"/g)].map((m) => m[1]!);
    const list = await this.artifacts.list(ctx, { q: q['oslc.searchTerms'] || undefined, limit: ids.length ? 500 : pageSize, offset: ids.length ? 0 : (page - 1) * pageSize });
    const items = ids.length ? list.items.filter((i) => ids.includes(i.key)) : list.items;
    const queryUri = `${b}/oslc/projects/${ctx.projectKey}/requirements`;
    const members = items.map((i) => ({ p: 'rdfs:member', v: `${queryUri}/${i.key}`, ref: true }));
    const info: Triple[] = [{ p: 'oslc:totalCount', v: String(ids.length ? items.length : list.total) }];
    if (!ids.length && page * pageSize < list.total) info.push({ p: 'oslc:nextPage', v: `${queryUri}?oslc.pageSize=${pageSize}&page=${page + 1}`, ref: true });
    res.setHeader('OSLC-Core-Version', '2.0');
    if (wantsJson(req)) {
      res.type('application/ld+json').send(
        JSON.stringify({ '@context': { ...NS, rdfs: 'http://www.w3.org/2000/01/rdf-schema#' }, '@id': queryUri, 'oslc:responseInfo': jsonLd('oslc:ResponseInfo', `${req.originalUrl}`, info), 'rdfs:member': items.map((i) => ({ '@id': `${queryUri}/${i.key}`, 'dcterms:identifier': i.key, 'dcterms:title': i.title })) }),
      );
      return;
    }
    const memberXml = members.map((m) => `    <rdfs:member rdf:resource="${esc(m.v)}"/>`).join('\n');
    const infoXml = info.map((t) => (t.ref ? `    <${t.p} rdf:resource="${esc(t.v)}"/>` : `    <${t.p}>${esc(t.v)}</${t.p}>`)).join('\n');
    res.type('application/rdf+xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<rdf:RDF ${xmlns()} xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#">\n  <rdf:Description rdf:about="${esc(queryUri)}">\n${memberXml}\n  </rdf:Description>\n  <oslc:ResponseInfo rdf:about="${esc(b + req.originalUrl)}">\n${infoXml}\n  </oslc:ResponseInfo>\n</rdf:RDF>\n`,
    );
  }

  @Get('projects/:projectKey/requirements/:key')
  async requirement(@Param('projectKey') projectKey: string, @Param('key') key: string, @Req() req: Request, @Res() res: Response, @User() user: CurrentUser): Promise<void> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const a = await this.artifacts.get(ctx, key);
    const b = this.base(req);
    res.setHeader('ETag', `"${a.versionNumber}"`);
    this.send(req, res, 'oslc_rm:Requirement', `${b}/oslc/projects/${ctx.projectKey}/requirements/${a.key}`, await this.triples(ctx, a, b));
  }

  /** A stable URI for one immutable version. */
  @Get('projects/:projectKey/requirements/:key/versions/:n')
  async requirementVersion(
    @Param('projectKey') projectKey: string,
    @Param('key') key: string,
    @Param('n') n: string,
    @Req() req: Request,
    @Res() res: Response,
    @User() user: CurrentUser,
  ): Promise<void> {
    const ctx = await this.access.require(projectKey, user, 'project.read');
    const cur = await this.artifacts.get(ctx, key);
    const v = await this.artifacts.version(ctx, key, Number(n));
    if (!v) throw notFound(`version ${n} of ${key}`);
    const b = this.base(req);
    const view: ArtifactView = { ...cur, ...v, uri: `${cur.uri}/versions/${v.versionNumber}` };
    const t = await this.triples(ctx, view, b, v.versionNumber);
    t.push({ p: 'rm:versionOf', v: `${b}/oslc/projects/${ctx.projectKey}/requirements/${cur.key}`, ref: true });
    this.send(req, res, 'oslc_rm:Requirement', `${b}/oslc/projects/${ctx.projectKey}/requirements/${cur.key}/versions/${v.versionNumber}`, t);
  }
}
