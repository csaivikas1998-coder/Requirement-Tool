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
  ]),
  // Reviewers will gain comment/sign permissions in Phase 3.
  reviewer: new Set<Permission>(['project.read', 'audit.read']),
  viewer: new Set<Permission>(['project.read', 'audit.read']),
};

export function roleAllows(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return MATRIX[role].has(permission);
}

export function permissionsFor(role: Role | null | undefined): Permission[] {
  return role ? PERMISSIONS.filter((p) => MATRIX[role].has(p)) : [];
}
