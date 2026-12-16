// One-time, idempotent migration from tg-fitness into GymPulse Cloud.
// Requires FIREBASE_ACCESS_TOKEN from an authorized Firebase CLI session.
// Only owner/staff Auth identities referenced by Firestore are queried. Their
// UID and email are retained, but password hashes are intentionally omitted;
// affected users will need to reset their password in the destination project.

const sourceProject = 'tg-fitness-7bb0c';
const targetProject = 'gympulse-cloud-2026-11';
const token = process.env.FIREBASE_ACCESS_TOKEN;
if (!token) throw new Error('Set FIREBASE_ACCESS_TOKEN for this migration run.');

const stats = {
  gymsCreated: 0,
  ownerProfilesCreated: 0,
  usersImported: 0,
  usersMappedToExistingAccount: 0,
  usersNeedingPasswordReset: 0,
  accountsWithoutPortableLogin: 0,
  submissionsCreated: 0,
  dataCreated: {},
  skippedExisting: 0,
  skippedUnscoped: {},
};

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function request(url, { method = 'GET', body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text;
    try {
      message = JSON.parse(text)?.error?.message || text;
    } catch (_) {}
    const error = new Error(`${response.status}: ${message.slice(0, 400)}`);
    error.status = response.status;
    throw error;
  }
  return text ? JSON.parse(text) : {};
}

function firestoreUrl(project, tail = '') {
  return `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/${tail}`;
}

async function getDocument(project, path) {
  try {
    return await request(firestoreUrl(project, `documents/${encodePath(path)}`));
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function listDocuments(project, collectionPath) {
  const rows = [];
  let pageToken;
  do {
    const query = new URLSearchParams({ pageSize: '300' });
    if (pageToken) query.set('pageToken', pageToken);
    const result = await request(
      firestoreUrl(project, `documents/${encodePath(collectionPath)}?${query}`),
    );
    rows.push(...(result.documents || []));
    pageToken = result.nextPageToken;
  } while (pageToken);
  return rows;
}

async function listCollectionIds(project, parentPath = '') {
  const actionPath = parentPath
    ? `documents/${encodePath(parentPath)}:listCollectionIds`
    : 'documents:listCollectionIds';
  const result = await request(firestoreUrl(project, actionPath), {
    method: 'POST',
    body: { pageSize: 1000 },
  });
  return result.collectionIds || [];
}

function decode(value) {
  if (!value) return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('mapValue' in value) {
    return Object.fromEntries(
      Object.entries(value.mapValue.fields || {}).map(([key, item]) => [key, decode(item)]),
    );
  }
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decode);
  return undefined;
}

function stringField(value) {
  return { stringValue: String(value ?? '') };
}

function boolField(value) {
  return { booleanValue: Boolean(value) };
}

function cleanFields(fields, { member = false, submission = false } = {}) {
  const result = structuredClone(fields || {});
  for (const key of ['tenantId', 'tenant_id', 'gymId', 'gym_id']) delete result[key];
  if (member) {
    for (const key of ['photo', 'photo_url', 'photo_path', 'photoUrl', 'photoPath']) {
      delete result[key];
    }
  }
  if (submission) {
    for (const key of Object.keys(result)) {
      if (/proof|screenshot|image/i.test(key)) delete result[key];
    }
  }
  for (const key of ['pin_hash', 'pin_salt', 'recovery_hash', 'password', 'passwordHash', 'passwordSalt']) {
    delete result[key];
  }
  return result;
}

async function putDocument(project, path, fields, { merge = false } = {}) {
  const existing = await getDocument(project, path);
  if (existing && !merge) {
    stats.skippedExisting++;
    return false;
  }
  if (existing) {
    const query = new URLSearchParams();
    for (const field of Object.keys(fields || {})) query.append('updateMask.fieldPaths', field);
    await request(firestoreUrl(project, `documents/${encodePath(path)}?${query}`), {
      method: 'PATCH',
      body: { fields },
    });
    return true;
  }
  const parts = path.split('/');
  const id = parts.pop();
  const parent = parts.join('/');
  const query = new URLSearchParams({ documentId: id });
  await request(firestoreUrl(project, `documents/${encodePath(parent)}?${query}`), {
    method: 'POST',
    body: { fields },
  });
  return true;
}

async function identityRequest(path, body) {
  return request(`https://identitytoolkit.googleapis.com/v1/${path}`, {
    method: 'POST',
    body,
  });
}

async function lookupSourceAccounts(uids) {
  const unique = [...new Set(uids.filter(Boolean))];
  const result = new Map();
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset, offset + 100);
    const response = await identityRequest('accounts:lookup', {
      targetProjectId: sourceProject,
      localId: batch,
    });
    for (const user of response.users || []) result.set(user.localId, user);
  }
  return result;
}

async function findTargetAccountByEmail(email) {
  if (!email) return null;
  const result = await identityRequest(`projects/${targetProject}/accounts:query`, {
    returnUserInfo: true,
    limit: '1',
    expression: [{ email }],
  });
  return result.userInfo?.[0] || null;
}

async function findTargetAccountByUid(uid) {
  const result = await identityRequest(`projects/${targetProject}/accounts:query`, {
    returnUserInfo: true,
    limit: '1',
    expression: [{ userId: uid }],
  });
  return result.userInfo?.[0] || null;
}

async function createPasswordlessAccounts(users) {
  if (!users.length) return;
  const projectConfig = await request(
    `https://identitytoolkit.googleapis.com/admin/v2/projects/${sourceProject}/config`,
  );
  const hashConfig = projectConfig.signIn?.hashConfig;
  if (!hashConfig?.algorithm || !hashConfig.signerKey || !hashConfig.saltSeparator) {
    throw new Error('The source Firebase Auth password import settings are unavailable.');
  }
  const response = await request(
    `https://identitytoolkit.googleapis.com/v1/projects/${targetProject}/accounts:batchCreate`,
    {
      method: 'POST',
      body: {
        hashAlgorithm: hashConfig.algorithm,
        signerKey: hashConfig.signerKey,
        saltSeparator: hashConfig.saltSeparator,
        ...(hashConfig.rounds ? { rounds: hashConfig.rounds } : {}),
        ...(hashConfig.memoryCost ? { memoryCost: hashConfig.memoryCost } : {}),
        users,
        allowOverwrite: false,
        sanityCheck: true,
      },
    },
  );
  const errors = response.errors || [];
  if (errors.length) {
    const failedIndexes = new Set(errors.map((item) => item.index));
    for (let index = 0; index < users.length; index++) {
      if (!failedIndexes.has(index)) continue;
      const user = users[index];
      const byEmail = user.email ? await findTargetAccountByEmail(user.email) : null;
      if (byEmail) {
        identityMap.set(user.localId, byEmail.localId);
        stats.usersMappedToExistingAccount++;
      } else {
        throw new Error(`Could not provision a gym owner/staff identity (account index ${index}).`);
      }
    }
  }
  const importedIds = new Set((response.localIds || []).filter(Boolean));
  for (const user of users) {
    const target = importedIds.has(user.localId)
      ? { localId: user.localId }
      : user.email ? await findTargetAccountByEmail(user.email) : null;
    if (target) {
      identityMap.set(user.localId, target.localId);
      knownTargetUids.add(target.localId);
      if (importedIds.has(user.localId)) {
        stats.usersImported++;
        stats.usersNeedingPasswordReset++;
        passwordResetUids.add(user.localId);
      }
    }
  }
}

const identityMap = new Map();
const knownTargetUids = new Set();
const passwordResetUids = new Set();

async function prepareAuthIdentities(selectedUids) {
  const sourceUsers = await lookupSourceAccounts(selectedUids);
  const toCreate = [];
  for (const uid of new Set(selectedUids)) {
    const sourceUser = sourceUsers.get(uid);
    if (!sourceUser) {
      stats.accountsWithoutPortableLogin++;
      continue;
    }
    const existingUid = await findTargetAccountByUid(uid);
    if (existingUid) {
      identityMap.set(uid, existingUid.localId);
      knownTargetUids.add(existingUid.localId);
      if (sourceUser.passwordHash && !sourceUser.salt) passwordResetUids.add(uid);
      continue;
    }
    const email = typeof sourceUser.email === 'string' ? sourceUser.email.trim().toLowerCase() : '';
    if (email) {
      const sameEmail = await findTargetAccountByEmail(email);
      if (sameEmail) {
        identityMap.set(uid, sameEmail.localId);
        knownTargetUids.add(sameEmail.localId);
        stats.usersMappedToExistingAccount++;
        continue;
      }
    }
    const passwordProvider = (sourceUser.providerUserInfo || []).some(
      (provider) => provider.providerId === 'password',
    );
    if (!email || !passwordProvider) {
      stats.accountsWithoutPortableLogin++;
      continue;
    }
    // Firebase's scoped user lookup omits each account's password salt in this
    // project. Importing a hash without its salt would silently break sign-in.
    // Create the same UID/email so users can use password recovery instead.
    toCreate.push({
      localId: uid,
      email,
      emailVerified: sourceUser.emailVerified === true,
      ...(sourceUser.displayName ? { displayName: sourceUser.displayName } : {}),
      ...(sourceUser.disabled === true ? { disabled: true } : {}),
    });
  }
  await createPasswordlessAccounts(toCreate);
  return sourceUsers;
}

function documentId(document) {
  return document.name.split('/').at(-1);
}

function gymIdFromFields(fields) {
  for (const key of ['tenantId', 'tenant_id', 'gymId', 'gym_id']) {
    const value = decode(fields?.[key]);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

const sourceGyms = new Map();
function workspaceFor(id) {
  if (!sourceGyms.has(id)) sourceGyms.set(id, { id, gym: null, tenant: null });
  return sourceGyms.get(id);
}

const rootGymDocuments = await listDocuments(sourceProject, 'gyms');
const tenantDocuments = await listDocuments(sourceProject, 'tenants');
for (const document of rootGymDocuments) workspaceFor(documentId(document)).gym = document;
for (const document of tenantDocuments) workspaceFor(documentId(document)).tenant = document;

const sourceOwnerUids = new Set();
const sourceStaffUids = new Set();
for (const workspace of sourceGyms.values()) {
  const rootFields = workspace.gym?.fields || {};
  const tenantFields = workspace.tenant?.fields || {};
  const ownerUid = decode(rootFields.ownerUid) || decode(tenantFields.ownerUid);
  if (ownerUid) sourceOwnerUids.add(ownerUid);
  if (workspace.gym) {
    const owners = await listDocuments(sourceProject, `gyms/${workspace.id}/gym_owners`);
    for (const owner of owners) {
      const uid = documentId(owner);
      if (decode(owner.fields?.role) === 'OWNER') sourceOwnerUids.add(uid);
      const subcollections = await listCollectionIds(
        sourceProject,
        `gyms/${workspace.id}/gym_owners/${uid}`,
      );
      if (subcollections.includes('staffs')) {
        for (const staff of await listDocuments(
          sourceProject,
          `gyms/${workspace.id}/gym_owners/${uid}/staffs`,
        )) sourceStaffUids.add(documentId(staff));
      }
    }
  }
  if (workspace.tenant) {
    const subcollections = await listCollectionIds(sourceProject, `tenants/${workspace.id}`);
    for (const name of ['staff_accounts', 'memberships']) {
      if (!subcollections.includes(name)) continue;
      for (const row of await listDocuments(sourceProject, `tenants/${workspace.id}/${name}`)) {
        const role = String(decode(row.fields?.role) || '').toUpperCase();
        if (name === 'staff_accounts' || role === 'STAFF') sourceStaffUids.add(documentId(row));
        if (name === 'memberships' && role === 'OWNER') sourceOwnerUids.add(documentId(row));
      }
    }
  }
}
for (const row of await listDocuments(sourceProject, 'staff_accounts')) {
  sourceStaffUids.add(documentId(row));
}

const selectedAuthUids = [...new Set([...sourceOwnerUids, ...sourceStaffUids])];
const selectedAuthProfiles = await prepareAuthIdentities(selectedAuthUids);

function mappedUid(sourceUid) {
  return identityMap.get(sourceUid) || sourceUid;
}

function profileEmail(uid) {
  return selectedAuthProfiles.get(uid)?.email || undefined;
}

function rawTimestampNow() {
  return { timestampValue: new Date().toISOString() };
}

function normalizedStaffFields(sourceFields, sourceUid, authUid) {
  const fields = cleanFields(sourceFields);
  const active = decode(fields.active) ?? decode(fields.enabled) ?? decode(fields.is_active) ?? true;
  fields.role = stringField('STAFF');
  fields.active = boolField(active);
  fields.id = stringField(authUid);
  fields.cloud_uid = stringField(authUid);
  if (sourceUid !== authUid) fields.legacyUid = stringField(sourceUid);
  return fields;
}

async function writeActivity(ownerPath, collection, rows, { staff = false } = {}) {
  if (!rows.length) return;
  const writes = [];
  for (const row of rows) {
    const oldId = documentId(row);
    const oldFields = row.fields || {};
    const oldUid = decode(oldFields.cloud_uid) || decode(oldFields.uid) || oldId;
    const newId = staff ? mappedUid(oldUid) : oldId;
    const targetPath = `${ownerPath}/${collection}/${newId}`;
    let fields = cleanFields(oldFields, { member: collection === 'members' });
    if (staff) fields = normalizedStaffFields(oldFields, oldUid, newId);
    if (collection === 'subscriptions') {
      const packageName = decode(fields.package);
      if (packageName && packageName !== 'Growth') fields.package = stringField('Growth');
    }
    writes.push(async () => {
      const written = await putDocument(targetProject, targetPath, fields);
      if (written) stats.dataCreated[collection] = (stats.dataCreated[collection] || 0) + 1;
      if (staff) {
        const pathParts = ownerPath.split('/');
        const gymId = pathParts[1];
        const ownerUid = pathParts[3];
        await writeStaffUserIndex(gymId, ownerUid, newId, fields);
      }
    });
  }
  for (let start = 0; start < writes.length; start += 10) {
    await Promise.all(writes.slice(start, start + 10).map((write) => write()));
  }
}

async function writeStaffUserIndex(gymId, ownerUid, staffUid, staffFields) {
  if (!knownTargetUids.has(staffUid)) return;
  const gym = await getDocument(targetProject, `gyms/${gymId}`);
  if (!gym) return;
  const gymFields = gym.fields || {};
  await putDocument(
    targetProject,
    `users/${staffUid}/gyms/${gymId}`,
    {
      tenantId: stringField(gymId),
      workspaceId: gymFields.workspaceId || stringField(gymId),
      name: gymFields.name || stringField('Gym'),
      userName: staffFields.name || stringField('Staff'),
      role: stringField('STAFF'),
      joinedAt: staffFields.joined_at || staffFields.joinedAt || rawTimestampNow(),
    },
    { merge: true },
  );
}

function mappedCollection(sourceName, fields) {
  if (sourceName === 'payment_report') return 'payment_reports';
  if (sourceName === 'attendance_report') return 'reports';
  if (sourceName === 'staff_accounts') return 'staffs';
  if (sourceName === 'memberships') {
    const role = String(decode(fields.role) || '').toUpperCase();
    if (role === 'STAFF') return 'staffs';
    if (role === 'OWNER') return null;
    if (decode(fields.memberId) || decode(fields.member_id)) return 'membership_history';
    return null;
  }
  const allowed = new Set([
    'gym_profile', 'plans', 'members', 'payments', 'payment_reports',
    'membership_history', 'attendance', 'reminder_rules', 'settings', 'reports',
  ]);
  return allowed.has(sourceName) ? sourceName : null;
}

async function copyLegacyRootCollections() {
  for (const name of [
    'members', 'attendance', 'payments', 'payment_report', 'attendance_report',
    'staff_accounts', 'memberships',
  ]) {
    for (const row of await listDocuments(sourceProject, name)) {
      const sourceGymId = gymIdFromFields(row.fields || {});
      if (!sourceGymId || !sourceGyms.has(sourceGymId)) {
        stats.skippedUnscoped[name] = (stats.skippedUnscoped[name] || 0) + 1;
        continue;
      }
      const workspace = sourceGyms.get(sourceGymId);
      const sourceOwner = decode(workspace.gym?.fields?.ownerUid)
        || decode(workspace.tenant?.fields?.ownerUid);
      if (!sourceOwner) continue;
      const collection = mappedCollection(name, row.fields || {});
      if (!collection) continue;
      let sourceUid = documentId(row);
      if (collection === 'staffs') {
        sourceUid = decode(row.fields?.cloud_uid) || decode(row.fields?.uid) || sourceUid;
      }
      const newUid = collection === 'staffs' ? mappedUid(sourceUid) : sourceUid;
      const fields = collection === 'staffs'
        ? normalizedStaffFields(row.fields || {}, sourceUid, newUid)
        : cleanFields(row.fields || {}, { member: collection === 'members' });
      const target = `gyms/${sourceGymId}/gym_owners/${mappedUid(sourceOwner)}/${collection}/${newUid}`;
      const written = await putDocument(targetProject, target, fields);
      if (written) stats.dataCreated[collection] = (stats.dataCreated[collection] || 0) + 1;
      if (collection === 'staffs') {
        await writeStaffUserIndex(sourceGymId, mappedUid(sourceOwner), newUid, fields);
      }
    }
  }
}

async function migrateWorkspace(workspace) {
  const sourceGymId = workspace.id;
  const gymFields = cleanFields(workspace.gym?.fields || {});
  const tenantFields = cleanFields(workspace.tenant?.fields || {});
  const oldOwnerUid = decode(gymFields.ownerUid) || decode(tenantFields.ownerUid);
  if (!oldOwnerUid) return;
  const ownerUid = mappedUid(oldOwnerUid);
  const rootOwnerPath = `gyms/${sourceGymId}/gym_owners`;
  let rootOwner = null;
  if (workspace.gym) {
    const rows = await listDocuments(sourceProject, rootOwnerPath);
    rootOwner = rows.find((row) => documentId(row) === oldOwnerUid) || rows[0] || null;
  }
  let tenantOwner = null;
  if (workspace.tenant) {
    tenantOwner = await getDocument(
      sourceProject,
      `tenants/${sourceGymId}/memberships/${oldOwnerUid}`,
    );
  }
  const ownerName = decode(gymFields.ownerName)
    || decode(rootOwner?.fields?.name)
    || decode(tenantOwner?.fields?.name)
    || decode(tenantFields.ownerName)
    || decode(gymFields.name)
    || decode(tenantFields.name)
    || 'Gym owner';
  const gymName = decode(gymFields.name) || decode(tenantFields.name) || 'Gym';

  const targetGymPath = `gyms/${sourceGymId}`;
  const existingGym = await getDocument(targetProject, targetGymPath);
  const existingOwnerUid = decode(existingGym?.fields?.ownerUid);
  if (existingGym && existingOwnerUid && existingOwnerUid !== ownerUid) {
    throw new Error(`Gym ID collision for ${sourceGymId}; destination owner does not match.`);
  }
  const canonicalGym = {
    ...(workspace.tenant ? tenantFields : {}),
    ...gymFields,
    name: stringField(gymName),
    ownerUid: stringField(ownerUid),
    ownerName: stringField(ownerName),
    workspaceId: gymFields.workspaceId || tenantFields.workspaceId || stringField(sourceGymId),
    schemaVersion: { integerValue: '2' },
    migratedFromProject: stringField(sourceProject),
  };
  await putDocument(targetProject, targetGymPath, canonicalGym, { merge: true });
  if (!existingGym) stats.gymsCreated++;

  const ownerFields = {
    ...cleanFields(rootOwner?.fields || {}),
    ...cleanFields(tenantOwner?.fields || {}),
    role: stringField('OWNER'),
    active: boolField(true),
    name: stringField(ownerName),
    joinedAt: rootOwner?.fields?.joinedAt || tenantOwner?.fields?.joinedAt || rawTimestampNow(),
    ...(profileEmail(oldOwnerUid) ? { email: stringField(profileEmail(oldOwnerUid)) } : {}),
  };
  await putDocument(
    targetProject,
    `gyms/${sourceGymId}/gym_owners/${ownerUid}`,
    ownerFields,
    { merge: true },
  );
  stats.ownerProfilesCreated++;

  if (knownTargetUids.has(ownerUid)) {
    const userGymFields = {
      tenantId: stringField(sourceGymId),
      workspaceId: canonicalGym.workspaceId,
      name: stringField(gymName),
      userName: stringField(ownerName),
      role: stringField('OWNER'),
      joinedAt: ownerFields.joinedAt,
    };
    await putDocument(
      targetProject,
      `users/${ownerUid}/gyms/${sourceGymId}`,
      userGymFields,
      { merge: true },
    );
  }

  const ownerPath = `gyms/${sourceGymId}/gym_owners/${ownerUid}`;
  const workspaceStaffUids = new Set();
  if (rootOwner) {
    const collections = await listCollectionIds(
      sourceProject,
      `gyms/${sourceGymId}/gym_owners/${documentId(rootOwner)}`,
    );
    for (const collection of collections) {
      if (collection === 'staffs') {
        const rows = await listDocuments(
          sourceProject,
          `gyms/${sourceGymId}/gym_owners/${documentId(rootOwner)}/staffs`,
        );
        for (const row of rows) workspaceStaffUids.add(documentId(row));
        await writeActivity(ownerPath, 'staffs', rows, { staff: true });
      } else if (
        ['gym_profile', 'plans', 'members', 'payments', 'payment_reports',
          'membership_history', 'attendance', 'reminder_rules', 'settings', 'reports'].includes(collection)
      ) {
        await writeActivity(
          ownerPath,
          collection,
          await listDocuments(
            sourceProject,
            `gyms/${sourceGymId}/gym_owners/${documentId(rootOwner)}/${collection}`,
          ),
        );
      } else if (collection === 'subscriptions') {
        let rows = await listDocuments(
          sourceProject,
          `gyms/${sourceGymId}/gym_owners/${documentId(rootOwner)}/subscriptions`,
        );
        rows = rows.map((row) => ({
          ...row,
          name: row.name.replace(`/gym_owners/${documentId(rootOwner)}/`, `/gym_owners/${ownerUid}/`),
        }));
        await writeActivity(ownerPath, 'subscriptions', rows);
      }
    }
  }

  if (workspace.tenant) {
    const tenantCollections = await listCollectionIds(sourceProject, `tenants/${sourceGymId}`);
    for (const sourceName of tenantCollections) {
      if (sourceName === 'subscriptions' || sourceName === 'subscription') {
        const rows = await listDocuments(sourceProject, `tenants/${sourceGymId}/${sourceName}`);
        const targetRows = rows.map((row, index) => ({
          ...row,
          name: `projects/${targetProject}/databases/(default)/documents/${ownerPath}/subscriptions/${sourceName === 'subscription' ? 'current' : documentId(row) || index}`,
        }));
        await writeActivity(ownerPath, 'subscriptions', targetRows);
        continue;
      }
      const collection = mappedCollection(sourceName, {});
      if (collection && sourceName !== 'staff_accounts' && sourceName !== 'memberships') {
        await writeActivity(
          ownerPath,
          collection,
          await listDocuments(sourceProject, `tenants/${sourceGymId}/${sourceName}`),
        );
      } else if (sourceName === 'staff_accounts') {
        const rows = await listDocuments(sourceProject, `tenants/${sourceGymId}/staff_accounts`);
        for (const row of rows) workspaceStaffUids.add(documentId(row));
        await writeActivity(ownerPath, 'staffs', rows, { staff: true });
      } else if (sourceName === 'memberships') {
        const rows = await listDocuments(sourceProject, `tenants/${sourceGymId}/memberships`);
        for (const role of ['STAFF', 'MEMBER']) {
          const selected = rows.filter((row) => {
            const rowRole = String(decode(row.fields?.role) || '').toUpperCase();
            return role === 'STAFF' ? rowRole === 'STAFF' : rowRole !== 'OWNER' && rowRole !== 'STAFF';
          });
          if (selected.length) {
            if (role === 'STAFF') {
              for (const row of selected) workspaceStaffUids.add(documentId(row));
            }
            await writeActivity(
              ownerPath,
              role === 'STAFF' ? 'staffs' : 'membership_history',
              selected,
              { staff: role === 'STAFF' },
            );
          }
        }
      }
    }
  }

  const migrationFields = {
    completed: boolField(true),
    sourceProject: stringField(sourceProject),
    sourceGymId: stringField(sourceGymId),
    completedAt: rawTimestampNow(),
    passwordResetRequiredForImportedAccounts: boolField(
      passwordResetUids.has(oldOwnerUid)
        || [...workspaceStaffUids].some((uid) => passwordResetUids.has(uid)),
    ),
  };
  await putDocument(
    targetProject,
    `${ownerPath}/_meta/migration`,
    migrationFields,
    { merge: true },
  );
  await putDocument(
    targetProject,
    `${ownerPath}/_meta/root_collection_migration_v1`,
    {
      completed: boolField(true),
      source: stringField('cross-project-legacy-import'),
      completedAt: rawTimestampNow(),
    },
    { merge: true },
  );
}

for (const workspace of sourceGyms.values()) await migrateWorkspace(workspace);
await copyLegacyRootCollections();

stats.usersNeedingPasswordReset = passwordResetUids.size;

for (const row of await listDocuments(sourceProject, 'subscription_payment_submissions')) {
  const sourceGymId = gymIdFromFields(row.fields || {});
  if (!sourceGymId || !sourceGyms.has(sourceGymId)) continue;
  const fields = cleanFields(row.fields || {}, { submission: true });
  const ownerUid = decode(fields.ownerUid);
  if (ownerUid) fields.ownerUid = stringField(mappedUid(ownerUid));
  const targetId = documentId(row);
  if (await putDocument(targetProject, `subscription_payment_submissions/${targetId}`, fields)) {
    stats.submissionsCreated++;
  }
}

console.log(JSON.stringify({
  sourceProject,
  targetProject,
  sourceWorkspaces: sourceGyms.size,
  ...stats,
}, null, 2));
