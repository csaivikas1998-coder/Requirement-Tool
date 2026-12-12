import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ItemTypesService } from '../src/item-types/item-types.service';
import { Api, createTestApp, setupProject, withSql, type TestApp } from './helpers';

let t: TestApp;
let admin: Api;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'wfu-admin');
});
afterAll(() => t.close());

/** Make a project's SystemReq look like it was created before Phase 3: no transitions, no entry rules. */
async function stripWorkflow(projectKey: string): Promise<void> {
  await withSql(async (c) => {
    await c.query(
      `UPDATE item_types t SET definition = (t.definition - 'transitions') - 'entryRules'
         FROM projects p WHERE p.id = t.project_id AND p.key = $1 AND t.key = 'SystemReq'`,
      [projectKey],
    );
  });
}

async function systemReq(P: string) {
  const r = await admin.get(`/api/v1/projects/${P}/item-types`).expect(200);
  return (r.body as Array<{ key: string; schemaVersion: number; definition: { transitions: unknown[]; entryRules: Record<string, unknown> } }>).find((x) => x.key === 'SystemReq')!;
}

describe('Phase 3 workflow upgrade for older projects', () => {
  it('adds the default workflow to a built-in type that never had one', async () => {
    const P = await setupProject(t, admin);
    await stripWorkflow(P);
    // item_type_versions is append-only; pretend the original version never had transitions.
    await withSql((c) =>
      c.query(`ALTER TABLE item_type_versions DISABLE TRIGGER item_type_versions_append_only`).then(() =>
        c
          .query(
            `UPDATE item_type_versions v SET definition = (v.definition - 'transitions') - 'entryRules'
               FROM item_types t, projects p WHERE v.item_type_id = t.id AND p.id = t.project_id AND p.key = $1 AND t.key = 'SystemReq'`,
            [P],
          )
          .finally(() => c.query(`ALTER TABLE item_type_versions ENABLE TRIGGER item_type_versions_append_only`)),
      ),
    );
    const before = await systemReq(P);
    expect(before.definition.transitions).toEqual([]);

    await t.app.get(ItemTypesService).onApplicationBootstrap();

    const after = await systemReq(P);
    expect(after.schemaVersion).toBe(before.schemaVersion + 1);
    expect(after.definition.transitions.length).toBeGreaterThan(0);
    expect(after.definition.entryRules).toHaveProperty('Approved');

    // Running it again changes nothing.
    await t.app.get(ItemTypesService).onApplicationBootstrap();
    expect((await systemReq(P)).schemaVersion).toBe(after.schemaVersion);

    const audit = await admin.get(`/api/v1/projects/${P}/audit`).expect(200);
    expect(JSON.stringify(audit.body)).toContain('default workflow added by the Phase 3 upgrade');
  });

  it('leaves a type alone once it has had a workflow, even if an admin cleared it', async () => {
    const P = await setupProject(t, admin);
    await stripWorkflow(P); // current definition empty, but version 1 still had transitions
    const before = await systemReq(P);
    await t.app.get(ItemTypesService).onApplicationBootstrap();
    expect((await systemReq(P)).schemaVersion).toBe(before.schemaVersion);
  });
});
