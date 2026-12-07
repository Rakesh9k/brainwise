/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

delete process.env.HTTP_PROXY;
delete process.env.HTTPS_PROXY;
delete process.env.http_proxy;
delete process.env.https_proxy;
process.env.NO_PROXY = '127.0.0.1,localhost';

import assert from 'node:assert/strict';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'brainwise-ai-marketing-engine';
const EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!EMULATOR_HOST) {
  throw new Error('FIRESTORE_EMULATOR_HOST must be set (run via firebase emulators:exec)');
}

if (getApps().length === 0) {
  initializeApp({ projectId: PROJECT_ID });
}
const adminDb = getFirestore();

function makeEmulatorJwt(uid: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      auth_time: now,
      user_id: uid,
      sub: uid,
      iat: now,
      exp: now + 3600,
      email: `${uid}@brainwise.test`,
      email_verified: true,
    })
  ).toString('base64url');
  return `${header}.${payload}.`;
}

async function restGet(docPath: string, uid?: string): Promise<number> {
  const url = `http://${EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const headers: Record<string, string> = {};
  if (uid) headers.Authorization = `Bearer ${makeEmulatorJwt(uid)}`;
  const resp = await fetch(url, { method: 'GET', headers });
  return resp.status;
}

async function restWrite(docPath: string, fields: Record<string, unknown>, uid?: string): Promise<number> {
  const url = `http://${EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (uid) headers.Authorization = `Bearer ${makeEmulatorJwt(uid)}`;
  const resp = await fetch(url, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ fields }),
  });
  return resp.status;
}

async function main(): Promise<void> {
  const wsId = `ws_rules_${Date.now()}`;
  const ownerUid = 'usr_owner_1';
  const memberUid = 'usr_member_1';
  const outsiderUid = 'usr_outsider_1';
  const now = new Date().toISOString();

  // Seed workspace, memberships, and Phase 2-7 documents via Admin SDK
  await adminDb.doc(`workspaces/${wsId}`).set({
    workspaceId: wsId,
    ownerUserId: ownerUid,
    workspaceName: 'Rules Test Workspace',
    workspaceStatus: 'active',
    createdAt: now,
    updatedAt: now,
  });

  await adminDb.doc(`workspaceMembers/${ownerUid}_${wsId}`).set({
    workspaceId: wsId,
    userId: ownerUid,
    role: 'owner',
    membershipStatus: 'active',
    createdAt: now,
    updatedAt: now,
  });

  await adminDb.doc(`workspaceMembers/${memberUid}_${wsId}`).set({
    workspaceId: wsId,
    userId: memberUid,
    role: 'member',
    membershipStatus: 'active',
    createdAt: now,
    updatedAt: now,
  });

  await adminDb.doc(`workspaces/${wsId}/businessFacts/fact_1`).set({ factId: 'fact_1', status: 'VERIFIED' });
  await adminDb.doc(`workspaces/${wsId}/businessFactHistory/hist_1`).set({ factId: 'fact_1', version: 1 });
  await adminDb.doc(`workspaces/${wsId}/knowledgeIndex/idx_1`).set({ id: 'idx_1', embedding: [0.1, 0.2] });
  await adminDb.doc(`workspaces/${wsId}/outcomeEvents/out_1`).set({ outcomeId: 'out_1', actualValue: 10 });
  await adminDb.doc(`workspaces/${wsId}/consentRecords/cons_1`).set({ consentId: 'cons_1', granted: false });
  await adminDb.doc(`workspaces/${wsId}/dataAccessAudits/aud_1`).set({ auditId: 'aud_1', action: 'EXPORT' });

  // 1. Unauthenticated access must be denied (403)
  assert.equal(await restGet(`workspaces/${wsId}/businessFacts/fact_1`), 403);
  assert.equal(await restGet(`workspaces/${wsId}/knowledgeIndex/idx_1`), 403);
  assert.equal(await restGet(`workspaces/${wsId}/consentRecords/cons_1`), 403);

  // 2. Outsider access must be denied (403)
  assert.equal(await restGet(`workspaces/${wsId}/businessFacts/fact_1`, outsiderUid), 403);
  assert.equal(await restGet(`workspaces/${wsId}/outcomeEvents/out_1`, outsiderUid), 403);
  assert.equal(await restGet(`workspaces/${wsId}/consentRecords/cons_1`, outsiderUid), 403);

  // 3. Member can read facts/history/outcomes (200), but cannot write (403)
  assert.equal(await restGet(`workspaces/${wsId}/businessFacts/fact_1`, memberUid), 200);
  assert.equal(await restGet(`workspaces/${wsId}/businessFactHistory/hist_1`, memberUid), 200);
  assert.equal(await restGet(`workspaces/${wsId}/outcomeEvents/out_1`, memberUid), 200);
  assert.equal(
    await restWrite(`workspaces/${wsId}/businessFacts/fact_1`, { status: { stringValue: 'CONFIRMED' } }, memberUid),
    403
  );

  // 4. Member cannot read consentRecords/dataAccessAudits (403), Owner can read (200) but not write (403)
  assert.equal(await restGet(`workspaces/${wsId}/consentRecords/cons_1`, memberUid), 403);
  assert.equal(await restGet(`workspaces/${wsId}/dataAccessAudits/aud_1`, memberUid), 403);
  assert.equal(await restGet(`workspaces/${wsId}/consentRecords/cons_1`, ownerUid), 200);
  assert.equal(await restGet(`workspaces/${wsId}/dataAccessAudits/aud_1`, ownerUid), 200);
  assert.equal(
    await restWrite(`workspaces/${wsId}/dataAccessAudits/aud_1`, { action: { stringValue: 'TAMPER' } }, ownerUid),
    403
  );

  // 5. knowledgeIndex (embeddings) strictly server-only: even Owner read & write denied (403)
  assert.equal(await restGet(`workspaces/${wsId}/knowledgeIndex/idx_1`, ownerUid), 403);
  assert.equal(
    await restWrite(`workspaces/${wsId}/knowledgeIndex/idx_1`, { id: { stringValue: 'idx_1' } }, ownerUid),
    403
  );

  // 6. Phase 4C-01: workspaces/{wsId}.planId and workspaceStatus are immutable from client SDK; paid plan create denied
  await adminDb.doc(`workspaces/${wsId}`).update({ planId: 'starter' });
  assert.equal(
    await restWrite(
      `workspaces/${wsId}`,
      { planId: { stringValue: 'professional' }, workspaceName: { stringValue: 'Rules Test Workspace' } },
      ownerUid
    ),
    403
  );
  assert.equal(
    await restWrite(
      `workspaces/${wsId}`,
      { workspaceStatus: { stringValue: 'suspended' }, workspaceName: { stringValue: 'Rules Test Workspace' } },
      ownerUid
    ),
    403
  );
  const paidWsId = `ws_paid_attempt_${Date.now()}`;
  assert.equal(
    await restWrite(
      `workspaces/${paidWsId}`,
      {
        workspaceId: { stringValue: paidWsId },
        ownerUserId: { stringValue: ownerUid },
        workspaceName: { stringValue: 'Self Escalated WS' },
        planId: { stringValue: 'professional' },
        createdAt: { stringValue: now },
        updatedAt: { stringValue: now },
      },
      ownerUid
    ),
    403
  );

  // 7. Phase 4C-02: competitors & snapshots are client read-only (members 200, outsider 403); direct client writes denied (403)
  await adminDb.doc(`workspaces/${wsId}/competitors/comp_1`).set({
    competitorId: 'comp_1',
    workspaceId: wsId,
    name: 'Server Seeded Rival',
    createdAt: now,
  });
  assert.equal(await restGet(`workspaces/${wsId}/competitors/comp_1`, memberUid), 200);
  assert.equal(await restGet(`workspaces/${wsId}/competitors/comp_1`, outsiderUid), 403);
  assert.equal(
    await restWrite(
      `workspaces/${wsId}/competitors/comp_bypass`,
      { competitorId: { stringValue: 'comp_bypass' }, workspaceId: { stringValue: wsId }, name: { stringValue: 'Bypass' } },
      ownerUid
    ),
    403
  );
  assert.equal(
    await restWrite(
      `workspaces/${wsId}/competitors/comp_1/snapshots/snap_1`,
      { snapshotId: { stringValue: 'snap_1' } },
      memberUid
    ),
    403
  );

  // 8. Server-only entitlementQuota & billing writes denied for all clients
  await adminDb.doc(`workspaces/${wsId}/entitlementQuota/state`).set({ workspaceId: wsId, initialized: true });
  assert.equal(await restGet(`workspaces/${wsId}/entitlementQuota/state`, ownerUid), 403);
  assert.equal(
    await restWrite(`workspaces/${wsId}/entitlementQuota/state`, { initialized: { booleanValue: false } }, ownerUid),
    403
  );
  assert.equal(
    await restWrite(`workspaces/${wsId}/creditWallet/rootWallet`, { balance: { integerValue: '99999' } }, ownerUid),
    403
  );
  assert.equal(
    await restWrite(`workspaces/${wsId}/subscriptions/rootSubscription`, { planId: { stringValue: 'business' } }, ownerUid),
    403
  );

  // 9. users/{uid}.isSuperAdmin cannot be self-elevated
  assert.equal(
    await restWrite(
      `users/${outsiderUid}`,
      {
        uid: { stringValue: outsiderUid },
        email: { stringValue: `${outsiderUid}@brainwise.test` },
        isSuperAdmin: { booleanValue: true },
      },
      outsiderUid
    ),
    403
  );

  console.log('✓ All Firebase Emulator firestore.rules assertions PASSED (Phase 4C.1: planId immutability, server-only competitors, entitlementQuota, superAdmin, isolation).');
}

main().catch((err) => {
  console.error('Emulator rules test failed:', err);
  process.exit(1);
});
