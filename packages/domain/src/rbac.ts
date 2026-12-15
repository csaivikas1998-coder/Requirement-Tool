import { z } from 'zod';

/** Project-level roles. Phase 1 RBAC is project scoped; per-state locks come from item types. */
export const ROLES = ['admin', 'author', 'reviewer', 'viewer'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const PERMISSIONS = [
  'project.read',
  'project.manage', // settings, item types, members
  'artifact.create',
  'artifact.edit',
  'artifact.edit_locked', // edit artifacts whose status is a locked status
  'artifact.delete',
  'artifact.renumber', // change an item's ID, only before the project is published
  'document.create',
  'document.edit', // structure and metadata
  'document.delete',
  'audit.read',
  'audit.verify',
  'link.create',
  'link.delete',
  'link.clear_suspect', // review a suspect link and record a rationale
  'baseline.create',
  // Phase 3: workflows, reviews & compliance
  'comment.create',
  'comment.resolve', // resolve/reopen any thread
  'review.create', // open a review package
  'review.respond', // a reviewer approves or requests changes on a package they're assigned to
  'review.close', // close a review package once every reviewer has responded
  'signature.create', // sign a transition, baseline, baseline set, or review
  'baseline_set.create',
  'evidence.create',
  'evidence.delete',
  'view.manage_project', // create/edit/delete project-visibility (shared) saved views
  // Phase 4: interoperability, variants & V&V
  'test_run.create', // open a test run
  'test_run.record', // record results in an open run (manually or from CI)
  'test_run.close', // close a run; its results become final
  'interchange.import', // import ReqIF / Word / Excel into a document
  'external_ref.create', // link a commit, PR, build or ticket to an item
  'external_ref.delete',
  'integration.manage', // API tokens, webhooks, Git hook settings
  'variant.manage', // feature model, variants, applicability rules
  'document.branch', // branch a document into a copy with provenance
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const MATRIX: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set(PERMISSIONS),
  author: new Set<Permission>([
    'project.read',
    'artifact.create',
    'artifact.edit',
    'artifact.delete',
    'document.create',
    'document.edit',
    'audit.read',
    'link.create',
    'link.delete',
    'link.clear_suspect',
    'baseline.create',
    'comment.create',
    'comment.resolve',
    'review.create',
    'review.close',
    'signature.create',
    'baseline_set.create',
    'evidence.create',
    'evidence.delete',
    'view.manage_project',
    'test_run.create',
    'test_run.record',
    'test_run.close',
    'interchange.import',
    'external_ref.create',
    'external_ref.delete',
    'variant.manage',
    'document.branch',
  ]),
  reviewer: new Set<Permission>(['project.read', 'audit.read', 'comment.create', 'comment.resolve', 'review.respond', 'signature.create']),
  viewer: new Set<Permission>(['project.read', 'audit.read']),
};

export function roleAllows(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return MATRIX[role].has(permission);
}

export function permissionsFor(role: Role | null | undefined): Permission[] {
  return role ? PERMISSIONS.filter((p) => MATRIX[role].has(p)) : [];
}
