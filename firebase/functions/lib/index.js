"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendWhatsappRemindersNow = exports.dispatchWhatsappReminders = exports.dispatchWebReminders = exports.unregisterWebReminderToken = exports.registerWebReminderToken = exports.deleteGymAsset = exports.createGymAssetDownloadUrl = exports.createGymAssetUploadUrl = exports.memberWebAttendance = exports.compactGymCloudData = exports.setStaffAccountActive = exports.createStaffAccount = exports.resetLoginDeviceLimit = exports.registerLoginDevice = exports.createGym = void 0;
const node_crypto_1 = require("node:crypto");
const app_1 = require("firebase-admin/app");
const auth_1 = require("firebase-admin/auth");
const firestore_1 = require("firebase-admin/firestore");
const messaging_1 = require("firebase-admin/messaging");
const storage_1 = require("firebase-admin/storage");
const https_1 = require("firebase-functions/v2/https");
const params_1 = require("firebase-functions/params");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const client_s3_1 = require("@aws-sdk/client-s3");
const s3_request_presigner_1 = require("@aws-sdk/s3-request-presigner");
(0, app_1.initializeApp)();
const db = (0, firestore_1.getFirestore)();
const auth = (0, auth_1.getAuth)();
const storage = (0, storage_1.getStorage)();
const r2AccountId = (0, params_1.defineSecret)('R2_ACCOUNT_ID');
const r2AccessKeyId = (0, params_1.defineSecret)('R2_ACCESS_KEY_ID');
const r2SecretAccessKey = (0, params_1.defineSecret)('R2_SECRET_ACCESS_KEY');
const gupshupApiKey = (0, params_1.defineSecret)('GUPSHUP_API_KEY');
const r2Bucket = 'gympulse';
const defaultGupshupConfig = {
    appId: '1d414484-75be-445c-8365-142a8cee76de',
    appName: 'WhatsAppAPIv1',
    sourcePhone: '919486361101',
    defaultMonthlyLimit: 400,
};
function r2Client() {
    return new client_s3_1.S3Client({
        region: 'auto',
        endpoint: `https://${r2AccountId.value()}.r2.cloudflarestorage.com`,
        credentials: {
            accessKeyId: r2AccessKeyId.value(),
            secretAccessKey: r2SecretAccessKey.value(),
        },
    });
}
const packageLimits = {
    Growth: { monthly: 499, yearly: 4990, members: 500, staff: 5 },
};
function requireString(value, name) {
    if (typeof value !== 'string' || value.trim().length < 2) {
        throw new https_1.HttpsError('invalid-argument', `Invalid ${name}.`);
    }
    return value.trim();
}
exports.createGym = (0, https_1.onCall)(async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to continue.');
    const name = requireString(request.data?.name, 'gym name');
    const ownerName = typeof request.data?.ownerName === 'string'
        ? request.data.ownerName.trim().slice(0, 100)
        : '';
    const requestedPackage = typeof request.data?.package === 'string'
        ? request.data.package
        : 'Growth';
    if (!Object.hasOwn(packageLimits, requestedPackage)) {
        throw new https_1.HttpsError('invalid-argument', 'Choose an available GymPulse package.');
    }
    const workspaceId = requireString(request.data?.workspaceId, 'workspace');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(workspaceId)) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid workspace identifier.');
    }
    const gymMappings = db.collection(`users/${uid}/gyms`);
    const existing = await gymMappings
        .where('workspaceId', '==', workspaceId)
        .limit(1)
        .get();
    if (!existing.empty)
        return { tenantId: existing.docs[0].data().tenantId };
    const tenantId = (0, node_crypto_1.randomUUID)();
    const tenant = db.doc(`gyms/${tenantId}`);
    const userGym = db.doc(`users/${uid}/gyms/${tenantId}`);
    const membership = tenant.collection('gym_owners').doc(uid);
    const now = firestore_1.FieldValue.serverTimestamp();
    await db.runTransaction(async (transaction) => {
        transaction.create(tenant, {
            name,
            ownerUid: uid,
            ownerName: ownerName || name,
            schemaVersion: 2,
            createdAt: now,
            trialStartedAt: now,
            trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            subscription: { status: 'trial', package: requestedPackage },
        });
        transaction.create(membership, {
            role: 'OWNER',
            active: true,
            name: ownerName || name,
            joinedAt: now,
        });
        transaction.set(userGym, {
            tenantId,
            workspaceId,
            name,
            userName: ownerName || name,
            role: 'OWNER',
            joinedAt: now,
        });
    });
    return { tenantId };
});
const maxLoginDevices = 3;
const platformAdminEmail = 'techgajana@gmail.com';
async function loginDeviceTenantAccess(tenantId, uid, email) {
    const gym = db.doc(`gyms/${tenantId}`);
    const gymSnapshot = await gym.get();
    if (gymSnapshot.exists) {
        const access = await webReminderTenantAccess(tenantId, uid, email);
        const snapshot = await access.gym.get();
        return {
            tenantId,
            ref: access.gym,
            targetCollection: 'gyms',
            name: String(snapshot.data()?.name ?? 'GymPulse gym'),
            control: snapshot.data()?.adminControl ?? {},
        };
    }
    const tenant = db.doc(`tenants/${tenantId}`);
    const [tenantSnapshot, membership] = await Promise.all([
        tenant.get(),
        tenant.collection('memberships').doc(uid).get(),
    ]);
    const row = tenantSnapshot.data();
    const profile = membership.data();
    const role = String(profile?.role ?? '').toUpperCase();
    if (!tenantSnapshot.exists || !row || !profile?.active ||
        !['OWNER', 'STAFF'].includes(role) ||
        (role === 'OWNER' && row.ownerUid !== uid)) {
        throw new https_1.HttpsError('permission-denied', 'This account is not an active member of the gym.');
    }
    return {
        tenantId,
        ref: tenant,
        targetCollection: 'tenants',
        name: String(row.name ?? 'GymPulse gym'),
        control: row.adminControl ?? {},
    };
}
exports.registerLoginDevice = (0, https_1.onCall)(async (request) => {
    const uid = request.auth?.uid;
    const email = request.auth?.token.email;
    if (!uid || typeof email !== 'string' || !email.trim()) {
        throw new https_1.HttpsError('unauthenticated', 'Sign in with your gym email first.');
    }
    const deviceId = request.data?.deviceId;
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(deviceId)) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid device identifier.');
    }
    const platformValue = request.data?.platform;
    const allowedPlatforms = new Set(['web', 'android', 'windows', 'ios', 'macos', 'linux']);
    const platform = typeof platformValue === 'string' && allowedPlatforms.has(platformValue)
        ? platformValue
        : 'unknown';
    const requestedTenantIds = request.data?.tenantIds;
    if (!Array.isArray(requestedTenantIds) || requestedTenantIds.length > 30 ||
        requestedTenantIds.some((value) => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value))) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid gym access list.');
    }
    let tenantIds = [...new Set(requestedTenantIds)];
    if (tenantIds.length === 0) {
        const mappings = await db.collection(`users/${uid}/gyms`).limit(30).get();
        tenantIds = [...new Set(mappings.docs.map((item) => String(item.data().tenantId ?? item.id)))];
    }
    const authorizedGyms = await Promise.all(tenantIds.map(async (tenantId) => {
        return loginDeviceTenantAccess(tenantId, uid, email.toLowerCase());
    }));
    const deviceCollection = db.collection('login_devices').doc(uid).collection('devices');
    const deviceRef = deviceCollection.doc(deviceId);
    const deviceState = await db.runTransaction(async (transaction) => {
        const [knownDevice, devices] = await Promise.all([
            transaction.get(deviceRef),
            transaction.get(deviceCollection),
        ]);
        if (knownDevice.exists) {
            transaction.update(deviceRef, {
                email: email.toLowerCase(),
                platform,
                lastSeenAt: firestore_1.FieldValue.serverTimestamp(),
            });
            return { allowed: true, count: devices.size };
        }
        if (devices.size >= maxLoginDevices) {
            return { allowed: false, count: devices.size };
        }
        transaction.create(deviceRef, {
            email: email.toLowerCase(),
            platform,
            firstSeenAt: firestore_1.FieldValue.serverTimestamp(),
            lastSeenAt: firestore_1.FieldValue.serverTimestamp(),
        });
        return { allowed: true, count: devices.size + 1 };
    });
    if (deviceState.allowed)
        return { allowed: true, deviceLimit: maxLoginDevices };
    const alertRef = db.collection('platform_alerts').doc(`device-limit-${uid}`);
    const oldAlert = await alertRef.get();
    const previousControls = oldAlert.data()?.status === 'open' && Array.isArray(oldAlert.data()?.previousControls)
        ? oldAlert.data().previousControls
        : authorizedGyms.map(({ tenantId, targetCollection, control }) => ({ tenantId, targetCollection, control }));
    const batch = db.batch();
    for (const gym of authorizedGyms) {
        const oldStatus = String(gym.control.status ?? 'active');
        if (oldStatus !== 'stopped') {
            batch.update(gym.ref, {
                'adminControl.status': 'paused',
                'adminControl.message': `Access paused automatically: this email tried to sign in from a fourth device. The limit is ${maxLoginDevices} devices per email. Contact GymPulse support to review registered devices.`,
                'adminControl.reason': 'device_limit_exceeded',
                'adminControl.deviceLimit': maxLoginDevices,
                'adminControl.pausedUid': uid,
                'adminControl.updatedAt': firestore_1.FieldValue.serverTimestamp(),
            });
        }
    }
    batch.set(alertRef, {
        type: 'login_device_limit_exceeded',
        status: 'open',
        uid,
        email: email.toLowerCase(),
        tenantIds: authorizedGyms.map((gym) => gym.tenantId),
        gyms: authorizedGyms.map(({ tenantId, name }) => ({ tenantId, name })),
        attemptedDeviceId: deviceId,
        attemptedPlatform: platform,
        deviceLimit: maxLoginDevices,
        registeredDeviceCount: deviceState.count,
        reason: `A fourth unique device attempted to sign in with ${email.toLowerCase()}. Access was paused automatically because the limit is ${maxLoginDevices} devices per email.`,
        previousControls,
        createdAt: firestore_1.FieldValue.serverTimestamp(),
        lastAttemptAt: firestore_1.FieldValue.serverTimestamp(),
        attemptCount: firestore_1.FieldValue.increment(1),
    }, { merge: true });
    await batch.commit();
    throw new https_1.HttpsError('resource-exhausted', `This email is already registered on ${deviceState.count} devices. Gym access has been paused and the superadmin has been notified. Contact GymPulse support to review the devices.`);
});
exports.resetLoginDeviceLimit = (0, https_1.onCall)(async (request) => {
    const caller = request.auth;
    if (!caller || caller.token.email?.toLowerCase() !== platformAdminEmail ||
        caller.token.email_verified !== true) {
        throw new https_1.HttpsError('permission-denied', 'Only the verified platform superadmin can reset device access.');
    }
    const alertId = requireString(request.data?.alertId, 'device limit alert');
    const alertRef = db.collection('platform_alerts').doc(alertId);
    const alert = await alertRef.get();
    if (!alert.exists || alert.data()?.type !== 'login_device_limit_exceeded' || alert.data()?.status !== 'open') {
        throw new https_1.HttpsError('not-found', 'The open device limit alert could not be found.');
    }
    const data = alert.data();
    const uid = String(data.uid ?? '');
    if (!uid)
        throw new https_1.HttpsError('failed-precondition', 'The alert has no account identifier.');
    const deviceRows = await db.collection(`login_devices/${uid}/devices`).get();
    const previousControls = Array.isArray(data.previousControls) ? data.previousControls : [];
    const gyms = await Promise.all(previousControls.map(async (entry) => {
        const tenantId = typeof entry.tenantId === 'string' ? entry.tenantId : '';
        if (!tenantId)
            return null;
        const targetCollection = entry.targetCollection === 'tenants' ? 'tenants' : 'gyms';
        return {
            ref: db.doc(`${targetCollection}/${tenantId}`),
            control: entry.control && typeof entry.control === 'object'
                ? entry.control
                : { status: 'active' },
        };
    }));
    const batch = db.batch();
    for (const device of deviceRows.docs)
        batch.delete(device.ref);
    for (const gym of gyms) {
        if (gym)
            batch.update(gym.ref, { adminControl: gym.control });
    }
    batch.update(alertRef, {
        status: 'resolved',
        resolvedAt: firestore_1.FieldValue.serverTimestamp(),
        resolvedBy: caller.uid,
    });
    await batch.commit();
    return { reset: true, removedDevices: deviceRows.size };
});
exports.createStaffAccount = (0, https_1.onCall)(async (request) => {
    const ownerUid = request.auth?.uid;
    if (!ownerUid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in as the gym owner.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const name = requireString(request.data?.name, 'staff name');
    const email = requireString(request.data?.email, 'staff email').toLowerCase();
    const password = requireString(request.data?.password, 'staff password');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8) {
        throw new https_1.HttpsError('invalid-argument', 'Enter a valid email and a password of at least 8 characters.');
    }
    const tenantRef = db.doc(`gyms/${tenantId}`);
    const ownerRef = tenantRef.collection('gym_owners').doc(ownerUid);
    const [tenant, ownerMembership, staffRows] = await Promise.all([
        tenantRef.get(),
        ownerRef.get(),
        ownerRef.collection('staffs').where('role', '==', 'STAFF').where('active', '==', true).get(),
    ]);
    if (!tenant.exists || ownerMembership.data()?.role !== 'OWNER' || ownerMembership.data()?.active !== true) {
        throw new https_1.HttpsError('permission-denied', 'Only this gym owner can invite staff.');
    }
    const packageName = tenant.data()?.subscription?.package;
    const limit = packageLimits[packageName ?? 'Growth']?.staff ?? packageLimits.Growth.staff;
    if (staffRows.size >= limit) {
        throw new https_1.HttpsError('resource-exhausted', `The current package allows up to ${limit} staff accounts.`);
    }
    let staffUser;
    try {
        staffUser = await auth.createUser({ email, password, displayName: name, disabled: false });
        const batch = db.batch();
        batch.set(ownerRef.collection('staffs').doc(staffUser.uid), {
            role: 'STAFF', active: true, name, email, joinedAt: firestore_1.FieldValue.serverTimestamp(),
        });
        batch.set(db.doc(`users/${staffUser.uid}/gyms/${tenantId}`), {
            tenantId, name: tenant.data()?.name ?? 'Gym', userName: name,
            role: 'STAFF', joinedAt: firestore_1.FieldValue.serverTimestamp(),
        });
        await batch.commit();
    }
    catch (error) {
        if (staffUser)
            await auth.deleteUser(staffUser.uid).catch(() => undefined);
        if (error instanceof https_1.HttpsError)
            throw error;
        console.error('Staff account provisioning failed', error);
        throw new https_1.HttpsError('already-exists', 'Could not create this staff account. Check whether the email is already in use.');
    }
    return { uid: staffUser.uid, email };
});
exports.setStaffAccountActive = (0, https_1.onCall)(async (request) => {
    const ownerUid = request.auth?.uid;
    if (!ownerUid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in as the gym owner.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const staffUid = requireString(request.data?.staffUid, 'staff account');
    const active = request.data?.active;
    if (typeof active !== 'boolean')
        throw new https_1.HttpsError('invalid-argument', 'Choose whether the staff account is enabled.');
    const tenantRef = db.doc(`gyms/${tenantId}`);
    const ownerRef = tenantRef.collection('gym_owners').doc(ownerUid);
    const [ownerMembership, staffMembership] = await Promise.all([
        ownerRef.get(),
        ownerRef.collection('staffs').doc(staffUid).get(),
    ]);
    if (ownerMembership.data()?.role !== 'OWNER' || ownerMembership.data()?.active !== true ||
        staffMembership.data()?.role !== 'STAFF') {
        throw new https_1.HttpsError('permission-denied', 'Only this gym owner can update this staff account.');
    }
    await staffMembership.ref.update({ active, updatedAt: firestore_1.FieldValue.serverTimestamp() });
    if (!active) {
        const subscriptions = await db.collection(`gyms/${tenantId}/web_push_subscriptions`)
            .where('uid', '==', staffUid).get();
        for (let start = 0; start < subscriptions.docs.length; start += 450) {
            const batch = db.batch();
            for (const subscription of subscriptions.docs.slice(start, start + 450)) {
                batch.delete(subscription.ref);
            }
            await batch.commit();
        }
    }
    return { active };
});
exports.compactGymCloudData = (0, https_1.onCall)(async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in as the gym owner.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const gym = db.doc(`gyms/${tenantId}`);
    const ownerWorkspace = gym.collection('gym_owners').doc(uid);
    const [gymSnapshot, ownerMembership] = await Promise.all([
        gym.get(),
        ownerWorkspace.get(),
    ]);
    if (!gymSnapshot.exists || gymSnapshot.data()?.ownerUid !== uid ||
        ownerMembership.data()?.role !== 'OWNER' || ownerMembership.data()?.active !== true) {
        throw new https_1.HttpsError('permission-denied', 'Only this gym owner can compact its cloud records.');
    }
    const marker = ownerWorkspace.collection('_meta').doc('data_minimized_v1');
    if ((await marker.get()).data()?.completed === true)
        return { removed: 0 };
    let removed = 0;
    const removeDocs = async (refs) => {
        for (let start = 0; start < refs.length; start += 450) {
            const batch = db.batch();
            for (const ref of refs.slice(start, start + 450))
                batch.delete(ref);
            await batch.commit();
            removed += Math.min(450, refs.length - start);
        }
    };
    for (const collectionName of ['users', 'staff_accounts', 'notification_log']) {
        const rows = await ownerWorkspace.collection(collectionName).get();
        await removeDocs(rows.docs.map((row) => row.ref));
    }
    const globalStaff = new Map();
    for (const field of ['tenantId', 'tenant_id']) {
        const rows = await db.collection('staff_accounts').where(field, '==', tenantId).get();
        for (const row of rows.docs)
            globalStaff.set(row.ref.path, row.ref);
    }
    const legacyStaff = await Promise.all([...globalStaff.values()].map((ref) => ref.get()));
    for (let start = 0; start < legacyStaff.length; start += 200) {
        const batch = db.batch();
        for (const row of legacyStaff.slice(start, start + 200)) {
            if (!row.exists)
                continue;
            batch.set(ownerWorkspace.collection('staffs').doc(row.id), row.data() ?? {}, { merge: true });
            batch.delete(row.ref);
        }
        await batch.commit();
        removed += legacyStaff.slice(start, start + 200).filter((row) => row.exists).length;
    }
    const members = await ownerWorkspace.collection('members').get();
    const legacyPhotoMembers = members.docs.filter((member) => member.data().photo_path != null || member.data().photo_url != null);
    for (let start = 0; start < legacyPhotoMembers.length; start += 450) {
        const batch = db.batch();
        for (const member of legacyPhotoMembers.slice(start, start + 450)) {
            batch.update(member.ref, {
                photo_path: firestore_1.FieldValue.delete(),
                photo_url: firestore_1.FieldValue.delete(),
            });
        }
        await batch.commit();
    }
    const gymProfiles = await ownerWorkspace.collection('gym_profile').get();
    const legacyLogos = gymProfiles.docs.filter((profile) => profile.data().logo_path != null);
    for (let start = 0; start < legacyLogos.length; start += 450) {
        const batch = db.batch();
        for (const profile of legacyLogos.slice(start, start + 450)) {
            batch.update(profile.ref, { logo_path: firestore_1.FieldValue.delete() });
        }
        await batch.commit();
    }
    const submissions = await db.collection('subscription_payment_submissions')
        .where('tenantId', '==', tenantId).get();
    const oldProofs = submissions.docs.filter((submission) => typeof submission.data().proofPath === 'string');
    for (const submission of oldProofs) {
        const proofPath = submission.data().proofPath;
        if (typeof proofPath === 'string' && proofPath.startsWith(`subscription_proofs/${tenantId}/`)) {
            try {
                await storage.bucket().file(proofPath).delete({ ignoreNotFound: true });
            }
            catch (error) {
                console.warn('Could not remove an old subscription screenshot', error);
            }
        }
    }
    for (let start = 0; start < oldProofs.length; start += 450) {
        const batch = db.batch();
        for (const submission of oldProofs.slice(start, start + 450)) {
            batch.update(submission.ref, {
                proofPath: firestore_1.FieldValue.delete(),
                proofMimeType: firestore_1.FieldValue.delete(),
            });
        }
        await batch.commit();
    }
    await marker.set({ version: 1, completed: true, completedAt: firestore_1.FieldValue.serverTimestamp() });
    return { removed };
});
const checkinOrigins = [
    'https://gympulse-cloud-2026-11.web.app',
    'https://gympulse-cloud-2026-11.firebaseapp.com',
    'https://gympulse-app-292015937239.web.app',
];
const checkinRequests = new Map();
exports.memberWebAttendance = (0, https_1.onRequest)({ cors: checkinOrigins }, async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Referrer-Policy', 'no-referrer');
        if (req.method !== 'GET' && req.method !== 'POST') {
            res.set('Allow', 'GET, POST, OPTIONS');
            res.status(405).json({ ok: false, error: 'Method not allowed.' });
            return;
        }
        const gymId = String(req.method === 'GET' ? req.query.gym ?? '' : req.body?.gymId ?? '').trim();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(gymId)) {
            res.status(400).json({ ok: false, error: 'Missing gym ID.' });
            return;
        }
        if (req.method === 'POST') {
            const forwardedFor = req.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
            const ipKey = forwardedFor || req.ip || 'unknown';
            const nowMs = Date.now();
            const previous = checkinRequests.get(ipKey);
            const bucket = !previous || nowMs - previous.startedAt >= 60_000
                ? { startedAt: nowMs, count: 0 }
                : previous;
            bucket.count += 1;
            checkinRequests.set(ipKey, bucket);
            if (bucket.count > 20) {
                res.set('Retry-After', '60');
                res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute and try again.' });
                return;
            }
            if (checkinRequests.size > 10_000) {
                for (const [key, value] of checkinRequests) {
                    if (nowMs - value.startedAt >= 60_000)
                        checkinRequests.delete(key);
                }
            }
        }
        const gymSnap = await db.doc(`gyms/${gymId}`).get();
        if (!gymSnap.exists) {
            res.status(404).json({ ok: false, error: 'Gym workspace not found.' });
            return;
        }
        const gymData = gymSnap.data() ?? {};
        const ownerUid = String(gymData.ownerUid ?? '').trim();
        const accessStatus = String(gymData.adminControl?.status ?? 'active').toLowerCase();
        let gymName = String(gymData.name ?? 'GymPulse').trim();
        if (ownerUid) {
            try {
                const profileSnap = await db
                    .doc(`gyms/${gymId}/gym_owners/${ownerUid}/gym_profile/1`)
                    .get();
                const profileName = String(profileSnap.data()?.name ?? '').trim();
                if (profileName && profileName.toLowerCase() !== 'gympulse gym') {
                    gymName = profileName;
                }
            }
            catch (_) { }
        }
        if (req.method === 'GET') {
            res.json({ ok: true, gymName, accessStatus });
            return;
        }
        if (accessStatus === 'paused' || accessStatus === 'stopped') {
            res.status(403).json({
                ok: false,
                error: `This gym's access is currently ${accessStatus}.`,
            });
            return;
        }
        if (!ownerUid) {
            res.status(400).json({ ok: false, error: 'Gym owner is not configured.' });
            return;
        }
        const identifier = String(req.body?.identifier ?? '').trim();
        const action = String(req.body?.action ?? '').trim().toLowerCase();
        const timezoneOffsetMinutes = req.body?.timezoneOffsetMinutes;
        if (!/^[A-Za-z0-9 +()._-]{1,64}$/.test(identifier)) {
            res.status(400).json({ ok: false, error: 'Enter a valid Member ID or phone number.' });
            return;
        }
        if (action !== 'checkin' && action !== 'checkout') {
            res.status(400).json({ ok: false, error: 'Invalid action.' });
            return;
        }
        if (typeof timezoneOffsetMinutes !== 'number' || !Number.isInteger(timezoneOffsetMinutes) ||
            timezoneOffsetMinutes < -840 || timezoneOffsetMinutes > 840) {
            res.status(400).json({ ok: false, error: 'Invalid device timezone.' });
            return;
        }
        const ownerWorkspace = db.doc(`gyms/${gymId}/gym_owners/${ownerUid}`);
        const membersSnap = await ownerWorkspace.collection('members').get();
        const cleanLower = identifier.toLowerCase();
        const digitsOnly = identifier.replace(/\D/g, '');
        let matchedMember = null;
        for (const mDoc of membersSnap.docs) {
            const m = mDoc.data();
            if (String(m.status ?? '').toUpperCase() === 'INACTIVE')
                continue;
            const code = String(m.member_code ?? '').trim().toLowerCase();
            const phone = String(m.phone ?? '').trim();
            const phoneDigits = phone.replace(/\D/g, '');
            const qrPayload = String(m.qr_payload ?? '').trim().toLowerCase();
            if ((code && code === cleanLower) ||
                (qrPayload && qrPayload === cleanLower) ||
                (digitsOnly.length >= 6 && phoneDigits === digitsOnly) ||
                phone === identifier) {
                matchedMember = { ...m, id: Number(m.id ?? mDoc.id) };
                break;
            }
        }
        if (!matchedMember) {
            res.status(404).json({
                ok: false,
                error: 'Member not found. Check your Member ID or phone number.',
            });
            return;
        }
        if (String(matchedMember.status ?? '').toUpperCase() === 'FROZEN') {
            res.status(403).json({
                ok: false,
                error: 'Membership is currently frozen. Contact the gym desk.',
            });
            return;
        }
        // Use server time, shifted by the kiosk's validated timezone offset, so
        // members and the gym's local attendance day remain aligned.
        const now = new Date(Date.now() - timezoneOffsetMinutes * 60_000);
        const day = now.toISOString().slice(0, 10);
        const stampIso = now.toISOString().slice(0, 19);
        const memberId = Number(matchedMember.id);
        const memberName = String(matchedMember.name ?? 'Member');
        const memberCode = String(matchedMember.member_code ?? '');
        const attendanceCol = ownerWorkspace.collection('attendance');
        const existingSnap = await attendanceCol
            .where('member_id', '==', memberId)
            .get();
        const dayDocs = existingSnap.docs
            .filter((d) => String(d.data().check_in ?? '').startsWith(day))
            .sort((a, b) => String(b.data().check_in ?? '').localeCompare(String(a.data().check_in ?? '')));
        if (action === 'checkin') {
            const activeOpen = dayDocs.find((d) => String(d.data().status ?? '') !== 'ABSENT' &&
                String(d.data().check_out ?? '') === '');
            if (activeOpen) {
                res.json({
                    ok: true,
                    alreadyCheckedIn: true,
                    memberName,
                    memberCode,
                    action: 'checkin',
                    checkIn: activeOpen.data().check_in,
                    checkOut: '',
                    status: 'PRESENT',
                    message: `${memberName} is already checked in on ${day}.`,
                });
                return;
            }
            const absentDoc = dayDocs.find((d) => String(d.data().status ?? '') === 'ABSENT');
            if (absentDoc) {
                await absentDoc.ref.set({
                    check_in: stampIso,
                    check_out: '',
                    source: 'qr',
                    handled_by: 'Gym Wall QR',
                    handled_by_role: 'MEMBER',
                    status: 'PRESENT',
                }, { merge: true });
            }
            else {
                const newId = Math.floor(Math.random() * 2 ** 50) + 1;
                await attendanceCol.doc(String(newId)).set({
                    id: newId,
                    member_id: memberId,
                    check_in: stampIso,
                    check_out: '',
                    source: 'qr',
                    handled_by: 'Gym Wall QR',
                    handled_by_role: 'MEMBER',
                    status: 'PRESENT',
                });
            }
            res.json({
                ok: true,
                memberName,
                memberCode,
                action: 'checkin',
                checkIn: stampIso,
                checkOut: '',
                status: 'PRESENT',
                message: `Checked in successfully!`,
            });
            return;
        }
        // action === 'checkout'
        const openDoc = dayDocs.find((d) => String(d.data().status ?? '') !== 'ABSENT' &&
            String(d.data().check_out ?? '') === '');
        if (!openDoc) {
            res.status(400).json({
                ok: false,
                error: `No active check-in found for ${memberName} on ${day}. Please check in first.`,
            });
            return;
        }
        await openDoc.ref.set({
            check_out: stampIso,
            status: 'CHECKED_OUT',
        }, { merge: true });
        res.json({
            ok: true,
            memberName,
            memberCode,
            action: 'checkout',
            checkIn: openDoc.data().check_in,
            checkOut: stampIso,
            status: 'CHECKED_OUT',
            message: `Checked out successfully!`,
        });
    }
    catch (err) {
        console.error('memberWebAttendance error:', err);
        res.status(500).json({ ok: false, error: 'Server error. Please try again.' });
    }
});
async function webReminderTenantAccess(tenantId, uid, email) {
    const gym = db.doc(`gyms/${tenantId}`);
    const gymSnapshot = await gym.get();
    if (!gymSnapshot.exists)
        throw new https_1.HttpsError('not-found', 'Gym not found.');
    const ownerUid = gymSnapshot.data()?.ownerUid;
    if (!ownerUid)
        throw new https_1.HttpsError('failed-precondition', 'Gym owner is missing.');
    const ownerRef = gym.collection('gym_owners').doc(ownerUid);
    const owner = await ownerRef.get();
    if (owner.data()?.active !== true) {
        throw new https_1.HttpsError('permission-denied', 'This gym is not active.');
    }
    if (uid === ownerUid && owner.data()?.role === 'OWNER') {
        return { gym, ownerRef, ownerUid };
    }
    const staff = await ownerRef.collection('staffs').doc(uid).get();
    if (staff.data()?.role !== 'STAFF' || staff.data()?.active !== true ||
        !email || staff.data()?.email !== email.toLowerCase()) {
        throw new https_1.HttpsError('permission-denied', 'Only an active gym owner or staff member can manage reminders.');
    }
    return { gym, ownerRef, ownerUid };
}
const r2Secrets = [r2AccountId, r2AccessKeyId, r2SecretAccessKey];
const gymAssetTypes = {
    logo: true,
    'upi-qr': true,
    'member-photo': true,
};
const gymAssetMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
function getGymAssetKey(tenantId, type, contentType, memberId) {
    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.slice('image/'.length);
    const version = (0, node_crypto_1.randomUUID)();
    if (type === 'member-photo') {
        return `gyms/${tenantId}/members/${memberId}/photo-${version}.${extension}`;
    }
    return `gyms/${tenantId}/assets/${type}-${version}.${extension}`;
}
function validateGymAssetKey(value) {
    if (typeof value !== 'string' || value.length > 220) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid image reference.');
    }
    const gymAsset = /^gyms\/([A-Za-z0-9_-]{1,128})\/assets\/(logo|upi-qr)(?:-[0-9a-f-]{36})?\.(jpg|png|webp)$/.exec(value);
    if (gymAsset)
        return { tenantId: gymAsset[1], type: gymAsset[2], key: value };
    // Older clients stored image keys under tenants/ with a timestamp suffix.
    // Accept only the image shapes those clients created, then authorize the gym below.
    const legacyAsset = /^tenants\/([A-Za-z0-9_-]{1,128})\/(logo|upi-qr)(?:-[0-9]{10,20})?\.(jpg|jpeg|png|webp)$/.exec(value);
    if (legacyAsset)
        return { tenantId: legacyAsset[1], type: legacyAsset[2], key: value };
    const legacyMember = /^tenants\/([A-Za-z0-9_-]{1,128})\/members\/([1-9][0-9]{0,15})(?:-[0-9]{10,20})?\.(jpg|jpeg|png|webp)$/.exec(value);
    if (legacyMember)
        return { tenantId: legacyMember[1], type: 'member-photo', key: value };
    const memberAsset = /^gyms\/([A-Za-z0-9_-]{1,128})\/members\/([1-9][0-9]{0,15})\/photo(?:-[0-9a-f-]{36})?\.(jpg|png|webp)$/.exec(value);
    if (!memberAsset)
        throw new https_1.HttpsError('invalid-argument', 'Invalid image reference.');
    return { tenantId: memberAsset[1], type: 'member-photo', key: value };
}
exports.createGymAssetUploadUrl = (0, https_1.onCall)({ secrets: r2Secrets }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to upload a gym image.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const type = request.data?.type;
    if (!Object.hasOwn(gymAssetTypes, type)) {
        throw new https_1.HttpsError('invalid-argument', 'Choose a supported gym image.');
    }
    const contentType = request.data?.contentType;
    if (typeof contentType !== 'string' || !gymAssetMimeTypes.has(contentType)) {
        throw new https_1.HttpsError('invalid-argument', 'Use a JPEG, PNG, or WebP image.');
    }
    const sizeBytes = request.data?.sizeBytes;
    if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 3 * 1024 * 1024) {
        throw new https_1.HttpsError('invalid-argument', 'Images must be smaller than 3 MB.');
    }
    let memberId;
    if (type === 'member-photo') {
        const requestedMemberId = request.data?.memberId;
        if (typeof requestedMemberId !== 'number' || !Number.isSafeInteger(requestedMemberId) || requestedMemberId <= 0) {
            throw new https_1.HttpsError('invalid-argument', 'Invalid member ID.');
        }
        memberId = requestedMemberId;
    }
    const email = typeof request.auth?.token.email === 'string' ? request.auth.token.email : undefined;
    const { gym } = await webReminderTenantAccess(tenantId, uid, email);
    if (gym.id !== tenantId || (type !== 'member-photo' && (await gym.get()).data()?.ownerUid !== uid)) {
        throw new https_1.HttpsError('permission-denied', 'Only this gym owner can change its images.');
    }
    const key = getGymAssetKey(tenantId, type, contentType, memberId);
    const url = await (0, s3_request_presigner_1.getSignedUrl)(r2Client(), new client_s3_1.PutObjectCommand({ Bucket: r2Bucket, Key: key, ContentType: contentType }), { expiresIn: 10 * 60 });
    return { key, url, contentType };
});
exports.createGymAssetDownloadUrl = (0, https_1.onCall)({ secrets: r2Secrets }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to view gym images.');
    const { tenantId, key } = validateGymAssetKey(request.data?.key);
    const email = typeof request.auth?.token.email === 'string' ? request.auth.token.email : undefined;
    await webReminderTenantAccess(tenantId, uid, email);
    const url = await (0, s3_request_presigner_1.getSignedUrl)(r2Client(), new client_s3_1.GetObjectCommand({ Bucket: r2Bucket, Key: key }), { expiresIn: 10 * 60 });
    return { url };
});
exports.deleteGymAsset = (0, https_1.onCall)({ secrets: r2Secrets }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to remove a gym image.');
    const { tenantId, key, type } = validateGymAssetKey(request.data?.key);
    const email = typeof request.auth?.token.email === 'string' ? request.auth.token.email : undefined;
    const { gym } = await webReminderTenantAccess(tenantId, uid, email);
    const isOwner = (await gym.get()).data()?.ownerUid === uid;
    if (!isOwner && type !== 'member-photo') {
        throw new https_1.HttpsError('permission-denied', 'Only this gym owner can remove its images.');
    }
    await r2Client().send(new client_s3_1.DeleteObjectCommand({ Bucket: r2Bucket, Key: key }));
    return { deleted: true };
});
exports.registerWebReminderToken = (0, https_1.onCall)(async (request) => {
    const authContext = request.auth;
    const uid = authContext?.uid;
    if (!uid || !authContext)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to enable reminders.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const token = requireString(request.data?.token, 'notification token');
    if (token.length > 8192)
        throw new https_1.HttpsError('invalid-argument', 'Invalid notification token.');
    const timezoneOffsetMinutes = request.data?.timezoneOffsetMinutes;
    if (typeof timezoneOffsetMinutes !== 'number' ||
        !Number.isInteger(timezoneOffsetMinutes) ||
        timezoneOffsetMinutes < -840 || timezoneOffsetMinutes > 840) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid device timezone.');
    }
    const { gym } = await webReminderTenantAccess(tenantId, uid, typeof authContext.token.email === 'string' ? authContext.token.email : undefined);
    const id = (0, node_crypto_1.createHash)('sha256').update(`${uid}:${token}`).digest('hex');
    await gym.collection('web_push_subscriptions').doc(id).set({
        uid,
        token,
        timezoneOffsetMinutes,
        enabled: true,
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    }, { merge: true });
    return { registered: true };
});
exports.unregisterWebReminderToken = (0, https_1.onCall)(async (request) => {
    const authContext = request.auth;
    const uid = authContext?.uid;
    if (!uid || !authContext)
        throw new https_1.HttpsError('unauthenticated', 'Sign in to manage reminders.');
    const tenantId = requireString(request.data?.tenantId, 'gym');
    const token = requireString(request.data?.token, 'notification token');
    const { gym } = await webReminderTenantAccess(tenantId, uid, typeof authContext.token.email === 'string' ? authContext.token.email : undefined);
    const id = (0, node_crypto_1.createHash)('sha256').update(`${uid}:${token}`).digest('hex');
    await gym.collection('web_push_subscriptions').doc(id).delete();
    return { unregistered: true };
});
function scheduledTimeUtc(date, offsetDays, time, timezoneOffsetMinutes) {
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!dateMatch || !timeMatch)
        return null;
    const [, year, month, day] = dateMatch;
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    if (hour > 23 || minute > 59)
        return null;
    return Date.UTC(Number(year), Number(month) - 1, Number(day) + offsetDays, hour, minute)
        - timezoneOffsetMinutes * 60_000;
}
async function claimWebReminder(id, details) {
    const marker = db.collection('_web_reminder_deliveries').doc(id);
    return db.runTransaction(async (transaction) => {
        const existing = await transaction.get(marker);
        if (existing.exists)
            return false;
        transaction.create(marker, { ...details, createdAt: firestore_1.FieldValue.serverTimestamp() });
        return true;
    });
}
async function sendWebReminder(subscription, deliveryId, title, body) {
    const data = subscription.data();
    const marker = db.collection('_web_reminder_deliveries').doc(deliveryId);
    if (!(await claimWebReminder(deliveryId, {
        tenantId: subscription.ref.parent.parent?.id ?? '',
        uid: data.uid,
        type: title === 'GymPulse daily dues' ? 'daily-summary' : 'membership-due',
    })))
        return;
    try {
        await (0, messaging_1.getMessaging)().send({
            token: String(data.token),
            notification: { title, body },
            webpush: {
                notification: { icon: '/icons/Icon-192.png', badge: '/icons/Icon-192.png' },
                fcmOptions: { link: 'https://gympulse-three.vercel.app/' },
            },
        });
        await marker.set({ deliveredAt: firestore_1.FieldValue.serverTimestamp(), status: 'sent' }, { merge: true });
    }
    catch (error) {
        const code = error.code ?? '';
        if (code.includes('registration-token-not-registered') ||
            code.includes('invalid-registration-token')) {
            await subscription.ref.delete();
        }
        await marker.set({ status: 'failed', errorCode: code }, { merge: true });
        console.warn('Could not deliver GymPulse web reminder', { deliveryId, code });
    }
}
exports.dispatchWebReminders = (0, scheduler_1.onSchedule)({ schedule: 'every 1 minutes', timeZone: 'UTC', maxInstances: 1 }, async (event) => {
    const scheduledAt = event.scheduleTime ? new Date(event.scheduleTime) : new Date();
    const windowEnd = Math.floor(scheduledAt.getTime() / 60_000) * 60_000;
    const windowStart = windowEnd - 2 * 60_000;
    const gyms = await db.collection('gyms').get();
    for (const gym of gyms.docs) {
        const gymData = gym.data();
        const ownerUid = gymData.ownerUid;
        if (!ownerUid)
            continue;
        const ownerRef = gym.ref.collection('gym_owners').doc(ownerUid);
        const owner = await ownerRef.get();
        if (owner.data()?.active !== true || owner.data()?.role !== 'OWNER')
            continue;
        const [subscriptionsSnapshot, rulesSnapshot, membersSnapshot] = await Promise.all([
            gym.ref.collection('web_push_subscriptions').where('enabled', '==', true).get(),
            ownerRef.collection('reminder_rules').get(),
            ownerRef.collection('members').get(),
        ]);
        if (subscriptionsSnapshot.empty || rulesSnapshot.empty)
            continue;
        const rules = rulesSnapshot.docs
            .map((rule) => ({ id: rule.id, ...rule.data() }))
            .filter((rule) => rule.enabled === 1 || rule.enabled === true);
        const members = membersSnapshot.docs
            .map((member) => ({ id: member.id, ...member.data() }))
            .filter((member) => member.status !== 'INACTIVE' && member.status !== 'FROZEN');
        for (const subscription of subscriptionsSnapshot.docs) {
            const offset = Number(subscription.data().timezoneOffsetMinutes ?? 0);
            if (!Number.isInteger(offset) || offset < -840 || offset > 840)
                continue;
            const localNow = new Date(windowEnd + offset * 60_000);
            const localDate = localNow.toISOString().slice(0, 10);
            const inSevenDays = new Date(localNow.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
            const todayDue = members.filter((member) => member.status === 'ACTIVE' && String(member.due_date ?? '') === localDate);
            const soon = members.filter((member) => member.status === 'ACTIVE' && String(member.due_date ?? '') > localDate &&
                String(member.due_date ?? '') <= inSevenDays).length;
            const overdue = members.filter((member) => member.status === 'ACTIVE' && String(member.due_date ?? '') < localDate).length;
            for (const rule of rules) {
                const offsetDays = Number(rule.offset_days);
                const time = String(rule.time_of_day ?? '');
                if (!Number.isInteger(offsetDays))
                    continue;
                for (const member of members) {
                    const fireAt = scheduledTimeUtc(String(member.due_date ?? ''), -offsetDays, time, offset);
                    if (fireAt == null || fireAt < windowStart || fireAt > windowEnd)
                        continue;
                    const memberName = String(member.name ?? 'Member');
                    const label = offsetDays === 0
                        ? 'due today'
                        : offsetDays > 0
                            ? `due in ${offsetDays} days`
                            : 'overdue';
                    const deliveryId = (0, node_crypto_1.createHash)('sha256')
                        .update(`${gym.id}:${subscription.id}:${member.id ?? ''}:${rule.id}:${String(member.due_date)}`)
                        .digest('hex');
                    await sendWebReminder(subscription, deliveryId, 'Membership fee reminder', `${memberName} is ${label}.`);
                }
            }
            const summaryAt = scheduledTimeUtc(localDate, 0, '09:00', offset);
            if (summaryAt != null && summaryAt >= windowStart && summaryAt <= windowEnd) {
                const deliveryId = (0, node_crypto_1.createHash)('sha256')
                    .update(`${gym.id}:${subscription.id}:daily-summary:${localDate}`)
                    .digest('hex');
                await sendWebReminder(subscription, deliveryId, 'GymPulse daily dues', `${todayDue.length} due today. ${soon} due soon; ${overdue} overdue.`);
            }
        }
    }
});
function normalizeWhatsappPhone(raw) {
    const digits = String(raw ?? '').replace(/\D+/g, '');
    if (digits.length === 10)
        return `91${digits}`;
    if (digits.length >= 11 && digits.length <= 15)
        return digits;
    return null;
}
function formatReadableDate(isoDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
    if (!match)
        return isoDate;
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthIdx = Number(match[2]) - 1;
    return `${Number(match[3])} ${months[monthIdx] ?? match[2]} ${match[1]}`;
}
async function loadGupshupRuntimeConfig() {
    const snap = await db.collection('platform_settings').doc('whatsapp_gupshup').get();
    const data = snap.data() ?? {};
    return {
        enabled: data.enabled !== false,
        appId: String(data.appId ?? defaultGupshupConfig.appId).trim() || defaultGupshupConfig.appId,
        appName: String(data.appName ?? defaultGupshupConfig.appName).trim() || defaultGupshupConfig.appName,
        sourcePhone: String(data.sourcePhone ?? defaultGupshupConfig.sourcePhone).trim() || defaultGupshupConfig.sourcePhone,
        templateId: String(data.templateId ?? '').trim(),
        defaultMonthlyLimit: Number(data.defaultMonthlyLimit ?? defaultGupshupConfig.defaultMonthlyLimit) || 400,
    };
}
async function sendGymWhatsappReminder(params) {
    const { gymRef, gymId, gymName, member, rule, offsetDays, config, apiKey } = params;
    const phone = normalizeWhatsappPhone(member.phone);
    if (!phone)
        return 'skipped';
    const dueDate = String(member.due_date ?? '');
    const deliveryId = (0, node_crypto_1.createHash)('sha256')
        .update(`${gymId}:${member.id}:${rule.id}:${dueDate}`)
        .digest('hex');
    const markerRef = db.collection('_whatsapp_reminder_deliveries').doc(deliveryId);
    const platformCfgRef = db.collection('platform_settings').doc('whatsapp_gupshup');
    const claimResult = await db.runTransaction(async (tx) => {
        const [markerSnap, gymSnap] = await Promise.all([tx.get(markerRef), tx.get(gymRef)]);
        if (markerSnap.exists)
            return 'already_sent';
        const gymData = gymSnap.data() ?? {};
        const waControl = gymData.whatsappControl ?? {};
        if (waControl.enabled === false)
            return 'disabled';
        const limit = Number(waControl.limit ?? config.defaultMonthlyLimit) || config.defaultMonthlyLimit;
        const sentCount = Number(waControl.sentCount ?? 0) || 0;
        if (sentCount >= limit)
            return 'quota_exceeded';
        tx.create(markerRef, {
            gymId,
            memberId: member.id,
            ruleId: rule.id,
            dueDate,
            phone,
            status: 'sending',
            createdAt: firestore_1.FieldValue.serverTimestamp(),
        });
        tx.set(gymRef, {
            whatsappControl: {
                enabled: waControl.enabled !== false,
                limit,
                sentCount: sentCount + 1,
                lastSentAt: firestore_1.FieldValue.serverTimestamp(),
            },
        }, { merge: true });
        tx.set(platformCfgRef, {
            appId: config.appId,
            appName: config.appName,
            sourcePhone: config.sourcePhone,
            defaultMonthlyLimit: config.defaultMonthlyLimit,
            totalSentCount: firestore_1.FieldValue.increment(1),
            lastSentAt: firestore_1.FieldValue.serverTimestamp(),
        }, { merge: true });
        return 'claimed';
    });
    if (claimResult === 'already_sent' || claimResult === 'disabled')
        return 'skipped';
    if (claimResult === 'quota_exceeded')
        return 'quota_exceeded';
    const statusText = offsetDays === 0
        ? 'due today'
        : offsetDays > 0
            ? `due in ${offsetDays} day${offsetDays === 1 ? '' : 's'}`
            : `overdue by ${-offsetDays} day${-offsetDays === 1 ? '' : 's'}`;
    const feeValue = Number(member.plan_fee ?? 0) || 0;
    const bodyParams = new URLSearchParams({
        channel: 'whatsapp',
        source: config.sourcePhone,
        destination: phone,
        'src.name': config.appName,
        template: JSON.stringify({
            id: config.templateId,
            params: [
                String(member.name ?? 'Member'),
                gymName,
                statusText,
                formatReadableDate(dueDate),
                String(Math.round(feeValue)),
            ],
        }),
    });
    try {
        const response = await fetch('https://api.gupshup.io/wa/api/v1/template/msg', {
            method: 'POST',
            headers: {
                apikey: apiKey,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: bodyParams.toString(),
        });
        const responseText = await response.text();
        if (!response.ok) {
            await Promise.all([
                markerRef.delete(),
                gymRef.set({ whatsappControl: { sentCount: firestore_1.FieldValue.increment(-1) } }, { merge: true }),
                platformCfgRef.set({ totalSentCount: firestore_1.FieldValue.increment(-1) }, { merge: true }),
            ]);
            console.warn('Gupshup WhatsApp send failed', { gymId, phone, status: response.status, responseText });
            return 'failed';
        }
        await markerRef.set({
            status: 'sent',
            providerResponse: responseText.slice(0, 300),
            sentAt: firestore_1.FieldValue.serverTimestamp(),
        }, { merge: true });
        return 'sent';
    }
    catch (error) {
        await Promise.all([
            markerRef.delete(),
            gymRef.set({ whatsappControl: { sentCount: firestore_1.FieldValue.increment(-1) } }, { merge: true }),
            platformCfgRef.set({ totalSentCount: firestore_1.FieldValue.increment(-1) }, { merge: true }),
        ]);
        console.warn('Gupshup WhatsApp request error', { gymId, phone, error });
        return 'failed';
    }
}
exports.dispatchWhatsappReminders = (0, scheduler_1.onSchedule)({ schedule: 'every 1 minutes', timeZone: 'UTC', maxInstances: 1, secrets: [gupshupApiKey] }, async (event) => {
    const apiKey = gupshupApiKey.value().trim();
    if (!apiKey)
        return;
    const config = await loadGupshupRuntimeConfig();
    if (!config.enabled || !config.templateId)
        return;
    const scheduledAt = event.scheduleTime ? new Date(event.scheduleTime) : new Date();
    const windowEnd = Math.floor(scheduledAt.getTime() / 60_000) * 60_000;
    const windowStart = windowEnd - 2 * 60_000;
    const gyms = await db.collection('gyms').get();
    for (const gym of gyms.docs) {
        const gymData = gym.data();
        const ownerUid = gymData.ownerUid;
        if (!ownerUid)
            continue;
        if (gymData.adminControl?.status === 'paused')
            continue;
        if (gymData.whatsappControl?.enabled === false)
            continue;
        const ownerRef = gym.ref.collection('gym_owners').doc(ownerUid);
        const ownerSnap = await ownerRef.get();
        if (ownerSnap.data()?.active !== true || ownerSnap.data()?.role !== 'OWNER')
            continue;
        const [waEnabledDoc, tzDoc, rulesSnapshot, membersSnapshot] = await Promise.all([
            ownerRef.collection('settings').doc('gym.whatsapp_reminders_enabled.v1').get(),
            ownerRef.collection('settings').doc('gym.timezone_offset_minutes.v1').get(),
            ownerRef.collection('reminder_rules').get(),
            ownerRef.collection('members').get(),
        ]);
        if (waEnabledDoc.data()?.value !== '1')
            continue;
        if (rulesSnapshot.empty || membersSnapshot.empty)
            continue;
        const offset = Number(tzDoc.data()?.value ?? 330);
        const tzMinutes = Number.isInteger(offset) && offset >= -840 && offset <= 840 ? offset : 330;
        const rules = rulesSnapshot.docs
            .map((r) => ({ id: r.id, ...r.data() }))
            .filter((r) => r.enabled === 1 || r.enabled === true)
            .slice(0, 2);
        if (rules.length === 0)
            continue;
        const members = membersSnapshot.docs
            .map((m) => ({ id: m.id, ...m.data() }))
            .filter((m) => m.status !== 'INACTIVE' && m.status !== 'FROZEN');
        const gymName = String(gymData.name ?? 'GymPulse Gym');
        for (const rule of rules) {
            const offsetDays = Number(rule.offset_days);
            const time = String(rule.time_of_day ?? '09:00');
            if (!Number.isInteger(offsetDays))
                continue;
            for (const member of members) {
                const fireAt = scheduledTimeUtc(String(member.due_date ?? ''), -offsetDays, time, tzMinutes);
                if (fireAt == null || fireAt < windowStart || fireAt > windowEnd)
                    continue;
                const result = await sendGymWhatsappReminder({
                    gymRef: gym.ref,
                    gymId: gym.id,
                    gymName,
                    member,
                    rule,
                    offsetDays,
                    config,
                    apiKey,
                });
                if (result === 'quota_exceeded')
                    break;
            }
        }
    }
});
exports.sendWhatsappRemindersNow = (0, https_1.onCall)({ secrets: [gupshupApiKey] }, async (request) => {
    const uid = request.auth?.uid;
    if (!uid)
        throw new https_1.HttpsError('unauthenticated', 'Sign in first.');
    const tenantId = requireString(request.data?.tenantId, 'tenantId');
    const gymRef = db.collection('gyms').doc(tenantId);
    const gymSnap = await gymRef.get();
    if (!gymSnap.exists)
        throw new https_1.HttpsError('not-found', 'Gym not found.');
    const gymData = gymSnap.data() ?? {};
    const ownerUid = String(gymData.ownerUid ?? '');
    if (uid !== ownerUid) {
        const staffSnap = await gymRef.collection('gym_owners').doc(ownerUid).collection('staffs').doc(uid).get();
        if (!staffSnap.exists || staffSnap.data()?.active !== true) {
            throw new https_1.HttpsError('permission-denied', 'Not authorized for this gym.');
        }
    }
    const apiKey = gupshupApiKey.value().trim();
    if (!apiKey) {
        return { sent: 0, skipped: 0, message: 'Gupshup API key is not configured on the server.' };
    }
    const config = await loadGupshupRuntimeConfig();
    if (!config.enabled) {
        return { sent: 0, skipped: 0, message: 'WhatsApp API is paused by platform admin.' };
    }
    if (!config.templateId) {
        return {
            sent: 0,
            skipped: 0,
            message: 'Meta template ID is still pending approval. Add it in Admin Web once approved.',
        };
    }
    const ownerRef = gymRef.collection('gym_owners').doc(ownerUid);
    const [tzDoc, rulesSnapshot, membersSnapshot] = await Promise.all([
        ownerRef.collection('settings').doc('gym.timezone_offset_minutes.v1').get(),
        ownerRef.collection('reminder_rules').get(),
        ownerRef.collection('members').get(),
    ]);
    const offset = Number(tzDoc.data()?.value ?? 330);
    const tzMinutes = Number.isInteger(offset) && offset >= -840 && offset <= 840 ? offset : 330;
    const localDate = new Date(Date.now() + tzMinutes * 60_000).toISOString().slice(0, 10);
    const rules = rulesSnapshot.docs
        .map((r) => ({ id: r.id, ...r.data() }))
        .filter((r) => r.enabled === 1 || r.enabled === true)
        .slice(0, 2);
    const members = membersSnapshot.docs
        .map((m) => ({ id: m.id, ...m.data() }))
        .filter((m) => m.status !== 'INACTIVE' && m.status !== 'FROZEN');
    const gymName = String(gymData.name ?? 'GymPulse Gym');
    let sent = 0;
    let skipped = 0;
    let quotaExceeded = false;
    for (const rule of rules) {
        const offsetDays = Number(rule.offset_days);
        if (!Number.isInteger(offsetDays))
            continue;
        const targetDueDate = new Date(Date.parse(`${localDate}T00:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);
        for (const member of members) {
            if (String(member.due_date ?? '') !== targetDueDate)
                continue;
            const result = await sendGymWhatsappReminder({
                gymRef,
                gymId: tenantId,
                gymName,
                member,
                rule,
                offsetDays,
                config,
                apiKey,
            });
            if (result === 'sent')
                sent += 1;
            else if (result === 'quota_exceeded') {
                quotaExceeded = true;
                break;
            }
            else
                skipped += 1;
        }
        if (quotaExceeded)
            break;
    }
    return {
        sent,
        skipped,
        message: quotaExceeded
            ? `Sent ${sent} WhatsApp reminders. Gym message limit reached.`
            : `Sent ${sent} WhatsApp reminder(s), ${skipped} skipped.`,
    };
});
