import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Api, createTestApp, doc, setupProject, type TestApp } from './helpers';

let t: TestApp;
let admin: Api, author: Api, reviewer: Api, viewer: Api, outsider: Api;
let P: string;

beforeAll(async () => {
  t = await createTestApp();
  admin = await Api.as(t, 'authz-admin');
  author = await Api.as(t, 'authz-author');
  reviewer = await Api.as(t, 'authz-reviewer');
  viewer = await Api.as(t, 'authz-viewer');
  outsider = await Api.as(t, 'authz-outsider');
  P = await setupProject(t, admin);
  await admin.put(`/api/v1/projects/${P}/members/authz-author`, { role: 'author' }).expect(200);
  await admin.put(`/api/v1/projects/${P}/members/authz-reviewer`, { role: 'reviewer' }).expect(200);
  await admin.put(`/api/v1/projects/${P}/members/authz-viewer`, { role: 'viewer' }).expect(200);
});
afterAll(() => t.close());

describe('authentication', () => {
  it('rejects missing and forged tokens', async () => {
    await t.http.get('/api/v1/projects').expect(401);
    await t.http.get('/api/v1/projects').set('Authorization', 'Bearer not-a-jwt').expect(401);
    const forged = admin.bearer.slice(0, -4) + 'AAAA';
    await t.http.get('/api/v1/projects').set('Authorization', `Bearer ${forged}`).expect(401);
  });
  it('allows the public health and auth config endpoints', async () => {
    await t.http.get('/api/health').expect(200);
    await t.http.get('/api/v1/auth/config').expect(200);
  });
});

describe('project-level RBAC', () => {
  it('hides projects from non-members', async () => {
    await outsider.get(`/api/v1/projects/${P}`).expect(404);
    await outsider.get(`/api/v1/projects/${P}/artifacts`).expect(404);
    await outsider.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x' }).expect(404);
    const mine = await outsider.get('/api/v1/projects').expect(200);
    expect(mine.body.map((p: { key: string }) => p.key)).not.toContain(P);
  });

  it('lets every member read', async () => {
    for (const u of [admin, author, reviewer, viewer]) {
      await u.get(`/api/v1/projects/${P}/artifacts`).expect(200);
      await u.get(`/api/v1/projects/${P}/audit`).expect(200);
    }
  });

  it('only admins and authors write artifacts and documents', async () => {
    const a = await author.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'by author' }).expect(201);
    await reviewer.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x' }).expect(403);
    await viewer.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x' }).expect(403);
    await reviewer.patch(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { title: 'y' }, 1).expect(403);
    await viewer.delete(`/api/v1/projects/${P}/artifacts/${a.body.key}`, { reason: 'x' }).expect(403);
    await viewer.post(`/api/v1/projects/${P}/documents`, { title: 'x' }).expect(403);
    await author.post(`/api/v1/projects/${P}/documents`, { title: 'Author doc' }).expect(201);
  });

  it('only admins manage members, item types and verify the audit chain', async () => {
    await author.put(`/api/v1/projects/${P}/members/authz-viewer`, { role: 'admin' }).expect(403);
    await author.post(`/api/v1/projects/${P}/item-types`, { key: 'Hazard', prefix: 'HAZ', definition: { name: 'Hazard', presentation: 'requirement', statuses: ['Open'], initialStatus: 'Open' } }).expect(403);
    await author.get(`/api/v1/projects/${P}/audit/verify`).expect(403);
    await admin.get(`/api/v1/projects/${P}/audit/verify`).expect(200);
  });

  it('keeps at least one admin', async () => {
    await admin.put(`/api/v1/projects/${P}/members/authz-admin`, { role: 'author' }).expect(409);
    await admin.delete(`/api/v1/projects/${P}/members/authz-admin`, {}).expect(409);
  });

  it('applies role changes immediately', async () => {
    await admin.put(`/api/v1/projects/${P}/members/authz-viewer`, { role: 'author' }).expect(200);
    await viewer.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'now allowed' }).expect(201);
    await admin.put(`/api/v1/projects/${P}/members/authz-viewer`, { role: 'viewer' }).expect(200);
    await viewer.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'x' }).expect(403);
  });
});

describe('locked statuses', () => {
  it('authors cannot approve, edit or delete approved items; admins can', async () => {
    const a = await author.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'Lockable', content: doc('Lockable body') }).expect(201);
    const key = a.body.key;
    await author.patch(`/api/v1/projects/${P}/artifacts/${key}`, { status: 'In Review' }, 1).expect(200);
    // Moving into a locked status needs artifact.edit_locked.
    await author.patch(`/api/v1/projects/${P}/artifacts/${key}`, { status: 'Approved' }, 2).expect(403);
    await author.post(`/api/v1/projects/${P}/artifacts`, { itemType: 'SystemReq', title: 'pre-approved', status: 'Approved' }).expect(403);
    const { token } = (await admin.post('/api/v1/auth/reauth').expect(201)).body;
    const approved = await admin.patch(`/api/v1/projects/${P}/artifacts/${key}`, { status: 'Approved', signature: { reauthToken: token, meaning: 'Approved' } }, 2).expect(200);
    expect(approved.body.locked).toBe(true);
    await author.patch(`/api/v1/projects/${P}/artifacts/${key}`, { title: 'sneaky edit' }, 3).expect(403);
    await author.delete(`/api/v1/projects/${P}/artifacts/${key}`, { reason: 'x' }).expect(403);
    await admin.patch(`/api/v1/projects/${P}/artifacts/${key}`, { title: 'Admin correction', reason: 'typo' }, 3).expect(200);
  });
});
