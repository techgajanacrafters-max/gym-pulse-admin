import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import { getAuth, onAuthStateChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-auth.js';
import { getFunctions, httpsCallable } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-functions.js';
import { collection, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBDuoAKV7CGImiE_TbRaUlpgHKpj7a8c9Q',
  authDomain: 'gympulse-cloud-2026-11.firebaseapp.com',
  projectId: 'gympulse-cloud-2026-11',
  storageBucket: 'gympulse-cloud-2026-11.firebasestorage.app',
  messagingSenderId: '292015937239',
  appId: '1:292015937239:web:c77dd44e2b9e0598788292',
};
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const functions = getFunctions(app, 'us-central1');
const $ = (selector) => document.querySelector(selector);
const configuredAdminEmail = 'techgajana@gmail.com';
const reviewTimeoutMs = 20000;
const transactionIdPattern = /^[A-Za-z0-9._/-]{6,128}$/;
const rows = new Map();
let gymRows = [];
let packageRows = [];
let selectedId = null;
let stopFeed = null;
let stopGyms = null;
let stopPackages = null;
let stopDeviceAlerts = null;
let deviceAlerts = [];
let currentView = 'overview';

const pageDetails = {
  overview: { eyebrow: 'PLATFORM OVERVIEW', title: 'Good to see you', description: 'Here’s what needs your attention across GymPulse.' },
  payments: { eyebrow: 'PAYMENT OPERATIONS', title: 'Payment submissions', description: 'Review UPI references and activate verified subscriptions.' },
  gyms: { eyebrow: 'GYM NETWORK', title: 'Gym workspaces', description: 'Manage account access, imports, and workspace details.' },
  packages: { eyebrow: 'PRODUCT & BILLING', title: 'Plans and payment details', description: 'Keep the GymPulse catalog and subscription payment account up to date.' },
};

function isPlaceholderGymName(value = '') {
  const normalized = String(value || '').trim().toLowerCase();
  return !normalized || normalized === 'gympulse gym' || normalized === 'gym' || normalized === 'my gym';
}

function showError(target, message) {
  const el = $(target);
  el.textContent = message;
  el.style.background = '';
  el.style.color = '';
  el.dataset.kind = 'error';
  el.classList.remove('hidden');
}
function showSuccess(target, message) {
  const el = $(target);
  el.textContent = message;
  el.style.background = '#e3f7ef';
  el.style.color = '#116b4e';
  el.dataset.kind = 'success';
  el.classList.remove('hidden');
}
function clearError(target) {
  const el = $(target);
  el.classList.add('hidden');
  el.style.background = '';
  el.style.color = '';
  delete el.dataset.kind;
}
function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function dateLabel(value) {
  const date = value?.toDate ? value.toDate() : value instanceof Date ? value : null;
  return date ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date) : '—';
}
function showView(view) {
  if (!pageDetails[view]) return;
  currentView = view;
  for (const name of Object.keys(pageDetails)) {
    $(`#${name}-view`)?.classList.toggle('hidden', name !== view);
    const nav = document.querySelector(`.nav-link[data-view="${name}"]`);
    nav?.classList.toggle('active', name === view);
    if (name === view) nav?.setAttribute('aria-current', 'page');
    else nav?.removeAttribute('aria-current');
  }
  $('#page-eyebrow').textContent = pageDetails[view].eyebrow;
  $('#page-title').textContent = view === 'overview'
    ? `${greeting()}, ${auth.currentUser?.displayName?.split(' ')[0] || 'Admin'}`
    : pageDetails[view].title;
  $('#page-description').textContent = pageDetails[view].description;
}
function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}
function updateConnectionState() {
  const online = navigator.onLine;
  const state = $('#connection-state');
  state.classList.toggle('offline', !online);
  state.querySelector('span').textContent = online ? 'Online' : 'Offline';
  if (!online) showError('#global-error', 'You’re offline. Live updates and admin actions will resume when your connection returns.');
  else if ($('#global-error').textContent.startsWith('You’re offline.')) clearError('#global-error');
}
function updateLastUpdated(date = new Date()) {
  $('#last-updated').textContent = `Updated ${new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)}`;
}
function sortedSubmissions() {
  return [...rows.entries()].sort((a, b) => (b[1].createdAt?.toMillis?.() || 0) - (a[1].createdAt?.toMillis?.() || 0));
}
function visibleSubmissions() {
  const filter = $('#status-filter').value;
  return sortedSubmissions().filter(([, row]) =>
    (filter === 'all' || row.status === filter) &&
    matchesAdminSearch([row.gymName, row.ownerName, row.ownerEmail, row.transactionId, row.package, row.cycle], row.createdAt));
}
function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
function exportVisibleSubmissions() {
  const visible = visibleSubmissions();
  if (!visible.length) {
    showError('#global-error', 'There are no payment submissions to export with these filters.');
    return;
  }
  const columns = [
    ['Gym', (row) => row.gymName], ['Owner', (row) => row.ownerName],
    ['Owner email', (row) => row.ownerEmail], ['Phone', (row) => row.gymPhone],
    ['Transaction ID', (row) => row.transactionId], ['Amount', (row) => Number(row.amountMinor || 0) / 100],
    ['Currency', (row) => row.currency || 'INR'], ['Cycle', (row) => row.cycle],
    ['Status', (row) => row.status], ['Created', (row) => row.createdAt?.toDate?.()?.toISOString?.() || ''],
  ];
  const csv = [columns.map(([heading]) => csvCell(heading)).join(','), ...visible.map(([, row]) => columns.map(([, pick]) => csvCell(pick(row))).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `gympulse-payments-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showSuccess('#global-error', `Exported ${visible.length} filtered payment ${visible.length === 1 ? 'record' : 'records'}.`);
}
function renderOverview() {
  const pending = sortedSubmissions().filter(([, row]) => row.status === 'pending');
  $('#overview-pending-list').innerHTML = pending.length ? pending.slice(0, 5).map(([id, row]) => `
    <button class="overview-pending-row" type="button" data-id="${escapeHtml(id)}" aria-label="Review payment for ${escapeHtml(row.gymName || 'Gym')}">
      <span class="overview-pending-main"><span class="overview-pending-gym">${escapeHtml(row.gymName || 'Gym')}</span><span class="overview-pending-owner">${escapeHtml(row.ownerName || row.ownerEmail || 'Gym owner')} · ${escapeHtml(row.cycle || '—')}</span></span>
      <span class="overview-pending-amount">${escapeHtml(amountLabel(row))}</span><span class="overview-pending-date">${escapeHtml(dateLabel(row.createdAt))}</span>
    </button>`).join('') : '<div class="empty-state"><span class="empty-state-icon">✓</span><strong>All caught up</strong><span>New payment reviews will appear here.</span></div>';
  $('#overview-pending-count').textContent = pending.length;
  for (const button of document.querySelectorAll('.overview-pending-row')) {
    button.addEventListener('click', () => { showView('payments'); selectSubmission(button.dataset.id); });
  }
}
function localDateKey(value) {
  const date = value?.toDate ? value.toDate() : value instanceof Date ? value : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
function matchesAdminSearch(fields, createdAt) {
  const term = ($('#admin-search')?.value || '').trim().toLocaleLowerCase();
  const date = currentView === 'payments' ? ($('#admin-date')?.value || '') : '';
  const matchesName = !term || fields.some((value) =>
    String(value || '').toLocaleLowerCase().includes(term));
  return matchesName && (!date || localDateKey(createdAt) === date);
}
function amountLabel(row) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: row.currency || 'INR', maximumFractionDigits: 0 }).format((row.amountMinor || 0) / 100);
}
function withTimeout(promise, milliseconds, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
function parseCsv(text) {
  const input = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(field); field = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && input[index + 1] === '\n') index += 1;
      row.push(field);
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = []; field = '';
    } else field += char;
  }
  if (field.length || row.length) {
    row.push(field);
    if (row.some((cell) => cell.trim())) rows.push(row);
  }
  if (quoted) throw new Error('The CSV has an unclosed quoted field.');
  return rows;
}
function normalizedHeader(value) { return String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_'); }
function newMemberId() {
  const bytes = new Uint32Array(2);
  crypto.getRandomValues(bytes);
  const value = ((BigInt(bytes[0]) << 32n) | BigInt(bytes[1])) & ((1n << 52n) - 1n);
  return Number(value || 1n);
}
function newMemberCode() {
  const bytes = new Uint32Array(2);
  crypto.getRandomValues(bytes);
  return `GP-${Date.now().toString(36).toUpperCase()}-${bytes[0].toString(36).toUpperCase()}${bytes[1].toString(36).toUpperCase()}`;
}
function readDate(value, field) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`${field} must use YYYY-MM-DD format.`);
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== text) throw new Error(`${field} is not a valid date.`);
  return text;
}
async function importGymMembers(gymId, gymName, button) {
  const row = button.closest('.gym-row');
  const status = row?.querySelector('.gym-import-status');
  const setStatus = (message, kind = 'info') => {
    if (!status) return;
    status.textContent = message;
    status.dataset.kind = kind;
  };
  const ownerUid = button.dataset.ownerUid;
  if (!ownerUid) { setStatus('This gym has no owner record yet.', 'error'); return; }
  const picker = document.createElement('input');
  picker.type = 'file'; picker.accept = '.csv,text/csv'; picker.hidden = true;
  document.body.append(picker);
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.remove();
    if (!file) return;
    button.disabled = true;
    button.textContent = 'Reading…';
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Choose a CSV under 10 MB.');
      const records = parseCsv(await file.text());
      if (records.length < 2) throw new Error('The CSV has no member rows.');
      if (records.length > 5001) throw new Error('Import is limited to 5,000 members per file.');
      const headers = records[0].map(normalizedHeader);
      const indexes = new Map(headers.map((header, index) => [header, index]));
      const indexFor = (...names) => names.map((name) => indexes.get(name)).find((value) => value !== undefined);
      const nameIndex = indexFor('name', 'member_name', 'full_name');
      const phoneIndex = indexFor('phone', 'mobile', 'phone_number');
      const emailIndex = indexFor('email', 'email_address');
      const codeIndex = indexFor('member_code', 'member_id', 'code', 'id');
      const planIdIndex = indexFor('plan_id');
      const planNameIndex = indexFor('plan_name', 'plan', 'membership_plan');
      const joinIndex = indexFor('join_date', 'joined_at');
      const dueIndex = indexFor('due_date', 'membership_due_date');
      const addressIndex = indexFor('address', 'home_address', 'location');
      const discountIndex = indexFor('discount', 'discount_minor', 'discount_amount', 'discount_rs');
      if ([nameIndex, phoneIndex, joinIndex, dueIndex].some((value) => value === undefined) || (planIdIndex === undefined && planNameIndex === undefined)) {
        throw new Error('Required CSV columns: name, phone, join_date, due_date, and either plan_name or plan_id. Optional: id/member_code, address, discount.');
      }
      const gymRef = doc(db, 'gyms', gymId);
      const ownerRef = doc(db, 'gyms', gymId, 'gym_owners', ownerUid);
      const [gymSnapshot, ownerSnapshot, plansSnapshot, membersSnapshot] = await Promise.all([
        getDoc(gymRef),
        getDoc(ownerRef),
        getDocs(collection(db, 'gyms', gymId, 'gym_owners', ownerUid, 'plans')),
        getDocs(collection(db, 'gyms', gymId, 'gym_owners', ownerUid, 'members')),
      ]);
      // The admin list is live, so re-check the selected gym and ownership before writing.
      if (!gymSnapshot.exists() || gymSnapshot.data().ownerUid !== ownerUid || !ownerSnapshot.exists()) throw new Error('The selected gym owner record could not be verified. Refresh the gym list and retry.');
      if (plansSnapshot.empty) throw new Error('This gym has no membership plans. Create a plan in the app before importing members.');
      const plansById = new Map();
      const plansByName = new Map();
      plansSnapshot.forEach((plan) => {
        const data = plan.data();
        const id = Number(data.id ?? plan.id);
        if (Number.isSafeInteger(id)) plansById.set(String(id), id);
        if (data.name) plansByName.set(String(data.name).trim().toLowerCase(), id);
      });
      const existingCodes = new Set();
      const existingPeople = new Set();
      membersSnapshot.forEach((member) => {
        const data = member.data();
        if (data.member_code) existingCodes.add(String(data.member_code).trim().toLowerCase());
        if (data.name && data.phone) existingPeople.add(`${String(data.name).trim().toLowerCase()}|${String(data.phone).replace(/\D/g, '')}`);
      });
      const seenCodes = new Set();
      const seenPeople = new Set();
      const prepared = [];
      let skipped = 0;
      for (const cells of records.slice(1)) {
        if (cells.length !== headers.length) { skipped += 1; continue; }
        const value = (index) => index === undefined ? '' : String(cells[index] ?? '').trim();
        const name = value(nameIndex);
        const phone = value(phoneIndex);
        const digits = phone.replace(/\D/g, '');
        if (name.length < 2 || name.length > 100 || digits.length < 7 || digits.length > 15) { skipped += 1; continue; }
        let joinDate;
        let dueDate;
        try {
          joinDate = readDate(value(joinIndex), 'join_date');
          dueDate = readDate(value(dueIndex), 'due_date');
        } catch (_) { skipped += 1; continue; }
        const planName = value(planNameIndex).toLowerCase();
        const planId = planNameIndex !== undefined && planName
          ? plansByName.get(planName)
          : plansById.get(value(planIdIndex));
        if (!planId) { skipped += 1; continue; }
        const personKey = `${name.toLowerCase()}|${digits}`;
        let memberCode = value(codeIndex);
        if (!memberCode || existingCodes.has(memberCode.toLowerCase()) || seenCodes.has(memberCode.toLowerCase())) memberCode = newMemberCode();
        if (existingPeople.has(personKey) || seenPeople.has(personKey)) { skipped += 1; continue; }
        seenPeople.add(personKey);
        seenCodes.add(memberCode.toLowerCase());
        const rawDiscount = value(discountIndex);
        const discountVal = rawDiscount ? (parseFloat(rawDiscount) || 0) : 0;
        const discountMinor = Math.round(discountVal * 100);

        prepared.push({
          id: newMemberId(), member_code: memberCode, name, phone,
          email: value(emailIndex), gender: value(indexes.get('gender')),
          dob: value(indexes.get('dob')), address: value(addressIndex),
          discount_minor: discountMinor,
          emergency_name: value(indexes.get('emergency_name')),
          emergency_phone: value(indexes.get('emergency_phone')),
          health_notes: value(indexes.get('health_notes')),
          join_date: joinDate, due_date: dueDate, paid_through: value(indexes.get('paid_through')),
          plan_id: planId, status: 'ACTIVE', freeze_until: '',
          qr_payload: newMemberCode(), created_at: new Date().toISOString(),
        });
      }
      if (!prepared.length) throw new Error('No valid, new members were found. Check the plan names/IDs, dates, and duplicate rows.');
      if (!window.confirm(`Import ${prepared.length} member${prepared.length === 1 ? '' : 's'} into ${gymName}?${skipped ? `\n${skipped} row${skipped === 1 ? '' : 's'} will be skipped.` : ''}`)) {
        setStatus('Import cancelled.'); return;
      }
      setStatus(`Importing 0 of ${prepared.length}…`);
      let imported = 0;
      for (let start = 0; start < prepared.length; start += 400) {
        const batch = writeBatch(db);
        for (const member of prepared.slice(start, start + 400)) {
          batch.set(doc(db, 'gyms', gymId, 'gym_owners', ownerUid, 'members', String(member.id)), member);
        }
        await batch.commit();
        imported += Math.min(400, prepared.length - start);
        setStatus(`Importing ${imported} of ${prepared.length}…`);
      }
      setStatus(`Imported ${imported}; skipped ${skipped}.`, 'success');
      showSuccess('#global-error', `${imported} member${imported === 1 ? '' : 's'} imported into ${gymName}. Open the app with a gym admin or staff account to sync them.`);
    } catch (error) {
      setStatus(error.message || 'Member import failed.', 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Import members';
    }
  }, { once: true });
  picker.click();
}
async function updateGymAccess(button) {
  const gymId = button.dataset.gymId;
  const gymName = button.dataset.gymName || 'this gym';
  const action = button.dataset.action;
  const nextStatus = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'active';
  const status = button.closest('.gym-row')?.querySelector('.gym-import-status');
  const setStatus = (message, kind = 'info') => {
    if (status) { status.textContent = message; status.dataset.kind = kind; }
  };
  if (action === 'pause' && !window.confirm(`Pause access for ${gymName}? Its records will be kept, and you can resume it later.`)) return;
  if (action === 'stop' && !window.confirm(`Stop access for ${gymName}? Its records will be kept, and you can reactivate it later.`)) return;
  const admin = auth.currentUser;
  if (!admin) { setStatus('Sign in again to manage gym access.', 'error'); return; }
  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = 'Saving…';
  try {
    const gymRef = doc(db, 'gyms', gymId);
    await runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(gymRef);
      if (!snapshot.exists()) throw new Error('This gym record no longer exists. Refresh the list.');
      if (button.dataset.ownerUid && snapshot.data().ownerUid !== button.dataset.ownerUid) {
        throw new Error('Gym ownership changed. Refresh the list and try again.');
      }
      transaction.update(gymRef, {
        'adminControl.status': nextStatus,
        'adminControl.message': nextStatus === 'active' ? '' : `Access ${nextStatus} by platform admin. Contact GymPulse support if you need help.`,
        'adminControl.updatedBy': admin.uid,
        'adminControl.updatedAt': serverTimestamp(),
      });
    });
    const saved = await getDoc(gymRef);
    if (saved.data()?.adminControl?.status !== nextStatus) {
      throw new Error('The access change could not be confirmed. Refresh the list and try again.');
    }
    showSuccess('#global-error', nextStatus === 'active'
      ? `${gymName} is active again. Its admin and staff can sign in.`
      : `${gymName} access is ${nextStatus}. Its records are preserved.`);
  } catch (error) {
    setStatus(error.message || 'Could not update gym access.', 'error');
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}
async function deleteGymWorkspace(button) {
  const gymId = button.dataset.gymId;
  const gymName = button.dataset.gymName || 'this gym';
  const ownerUid = button.dataset.ownerUid || '';
  const status = button.closest('.gym-row')?.querySelector('.gym-import-status');
  const setStatus = (message, kind = 'info') => {
    if (status) { status.textContent = message; status.dataset.kind = kind; }
  };

  const confirmFirst = window.confirm(`Permanently delete "${gymName}"?\n\nThis will remove the gym workspace, all member profiles, plans, attendance, and subscription records.\n\nThis cannot be undone.`);
  if (!confirmFirst) return;

  const admin = auth.currentUser;
  if (!admin) { setStatus('Sign in again to manage gym records.', 'error'); return; }

  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = 'Deleting…';
  setStatus('Deleting gym workspace…', 'info');

  try {
    if (ownerUid) {
      const subcollections = [
        'members', 'plans', 'payments', 'attendance', 'membership_history',
        'reminder_rules', 'staffs', 'subscriptions', 'gym_profile',
        'payment_reports', 'reports', 'settings', '_meta'
      ];
      for (const colName of subcollections) {
        try {
          const colRef = collection(db, 'gyms', gymId, 'gym_owners', ownerUid, colName);
          const snap = await getDocs(colRef);
          if (!snap.empty) {
            for (let i = 0; i < snap.docs.length; i += 400) {
              const batch = writeBatch(db);
              snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
              await batch.commit();
            }
          }
        } catch (_) {}
      }

      try {
        await deleteDoc(doc(db, 'gyms', gymId, 'gym_owners', ownerUid));
      } catch (_) {}

      try {
        await deleteDoc(doc(db, 'users', ownerUid, 'gyms', gymId));
      } catch (_) {}
    }

    try {
      const ownersSnap = await getDocs(collection(db, 'gyms', gymId, 'gym_owners'));
      for (const oDoc of ownersSnap.docs) {
        await deleteDoc(oDoc.ref);
      }
    } catch (_) {}

    try {
      const publicCheckinsSnap = await getDocs(collection(db, 'gyms', gymId, 'public_checkins'));
      if (!publicCheckinsSnap.empty) {
        for (let i = 0; i < publicCheckinsSnap.docs.length; i += 400) {
          const batch = writeBatch(db);
          publicCheckinsSnap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }
    } catch (_) {}

    await deleteDoc(doc(db, 'gyms', gymId));

    try {
      await deleteDoc(doc(db, 'tenants', gymId));
    } catch (_) {}

    showSuccess('#global-error', `"${gymName}" workspace was permanently deleted.`);
  } catch (error) {
    setStatus(error.message || 'Could not delete gym workspace.', 'error');
    button.disabled = false;
    button.textContent = originalLabel;
  }
}
async function editGymName(button) {
  const gymId = button.dataset.gymId;
  const currentName = button.dataset.gymName || '';
  const ownerName = button.dataset.ownerName || 'owner';
  const ownerUid = button.dataset.ownerUid || '';

  const newName = window.prompt(`Enter gym name for ${ownerName}:`, currentName);
  if (!newName || !newName.trim() || newName.trim() === currentName.trim()) return;

  const trimmed = newName.trim();
  const status = button.closest('.gym-row')?.querySelector('.gym-import-status');
  const setStatus = (message, kind = 'info') => {
    if (status) { status.textContent = message; status.dataset.kind = kind; }
  };

  setStatus('Updating gym name…', 'info');
  try {
    await updateDoc(doc(db, 'gyms', gymId), { name: trimmed });

    if (ownerUid) {
      try {
        await updateDoc(doc(db, 'gyms', gymId, 'gym_owners', ownerUid, 'gym_profile', '1'), { name: trimmed });
      } catch (_) {}
      try {
        await updateDoc(doc(db, 'users', ownerUid, 'gyms', gymId), { name: trimmed });
      } catch (_) {}
    }

    const existing = gymRows.find((g) => g.id === gymId);
    if (existing) {
      existing.name = trimmed;
      renderGyms();
    }

    showSuccess('#global-error', `Gym name updated to "${trimmed}".`);
  } catch (error) {
    setStatus(error.message || 'Could not update gym name.', 'error');
  }
}
function renderDeviceAlerts() {
  const target = $('#device-alert-list');
  const openAlerts = deviceAlerts.filter((alert) => alert.status === 'open');
  $('#device-alert-count').textContent = `${openAlerts.length} open`;
  if (!openAlerts.length) {
    target.innerHTML = '<div class="empty-state"><span class="empty-state-icon">✓</span><strong>No device limit alerts</strong><span>New alerts will appear here when a fourth device is blocked.</span></div>';
    return;
  }
  target.innerHTML = openAlerts.map((alert) => {
    const gymNames = (alert.gyms || []).map((gym) => gym.name).filter(Boolean).join(', ') || 'Gym workspace';
    const attempts = Number(alert.attemptCount || 1);
    return '<article class="device-alert-card">' +
      '<div class="device-alert-copy"><div class="device-alert-title"><strong>' + escapeHtml(gymNames) + '</strong><span class="alert-open">Access paused</span></div>' +
      '<div class="device-alert-meta">' + escapeHtml(alert.email || alert.uid || 'Unknown account') + ' · ' + escapeHtml(alert.attemptedPlatform || 'unknown device') + ' · ' + escapeHtml(dateLabel(alert.lastAttemptAt || alert.createdAt)) + '</div>' +
      '<p>' + escapeHtml(alert.reason || 'A fourth device attempted to sign in.') + '</p>' +
      '<small>' + Number(alert.registeredDeviceCount || 3) + ' registered devices · Limit ' + Number(alert.deviceLimit || 3) + ' · ' + attempts + ' blocked attempt' + (attempts === 1 ? '' : 's') + '</small></div>' +
      '<button class="button button-primary reset-device-limit" type="button" data-alert-id="' + escapeHtml(alert.id) + '">Reset devices &amp; resume</button>' +
      '</article>';
  }).join('');
  for (const button of target.querySelectorAll('.reset-device-limit')) {
    button.addEventListener('click', () => resetDeviceLimit(button));
  }
}

async function resetDeviceLimit(button) {
  const alert = deviceAlerts.find((item) => item.id === button.dataset.alertId);
  if (!alert) return;
  if (!window.confirm(`Reset all registered devices for ${alert.email || 'this account'} and restore its prior gym access status?`)) return;
  button.disabled = true;
  try {
    await httpsCallable(functions, 'resetLoginDeviceLimit')({ alertId: alert.id });
    showSuccess('#global-error', `Reset registered devices for ${alert.email || 'the account'}.`);
  } catch (error) {
    showError('#global-error', `Could not reset device access: ${error.message}`);
    button.disabled = false;
  }
}

function watchDeviceAlerts() {
  stopDeviceAlerts?.();
  stopDeviceAlerts = onSnapshot(
    query(collection(db, 'platform_alerts'), orderBy('createdAt', 'desc'), limit(50)),
    (snapshot) => {
      deviceAlerts = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
      renderDeviceAlerts();
    },
    (error) => showError('#global-error', `Could not load device alerts: ${error.message}`),
  );
}

function renderList() {
  const all = sortedSubmissions();
  $('#pending-count').textContent = all.filter(([, row]) => row.status === 'pending').length;
  $('#approved-count').textContent = all.filter(([, row]) => row.status === 'approved').length;
  $('#rejected-count').textContent = all.filter(([, row]) => row.status === 'rejected').length;
  const pendingCount = all.filter(([, row]) => row.status === 'pending').length;
  $('#nav-pending-count').textContent = pendingCount > 99 ? '99+' : pendingCount;
  const visible = visibleSubmissions();
  $('#submission-result-count').textContent = `${visible.length} shown · ${rows.size} loaded`;
  $('#submission-list').innerHTML = visible.length ? visible.map(([id, row]) => `
    <button class="submission ${selectedId === id ? 'selected' : ''}" data-id="${escapeHtml(id)}">
      <div class="submission-top"><span class="gym">${escapeHtml(row.gymName || 'Gym')}</span><span class="pill ${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></div>
      <div class="submission-meta"><span>${escapeHtml(row.cycle || '—')} · ${escapeHtml(amountLabel(row))}</span><span>${escapeHtml(dateLabel(row.createdAt))}</span></div>
      <div class="submission-meta"><span>UTR ${escapeHtml(row.transactionId || '—')}</span></div>
    </button>`).join('') : '<div class="empty">No submissions match this filter.</div>';
  for (const button of document.querySelectorAll('.submission')) button.addEventListener('click', () => selectSubmission(button.dataset.id));
  renderOverview();
}
function selectSubmission(id) {
  selectedId = id;
  renderList();
  clearError('#global-error');
  const panel = $('#detail-panel');
  const row = rows.get(id);
  if (!row) return;
  panel.innerHTML = `<div class="details-head"><div><div class="eyebrow">${escapeHtml(row.package || 'Growth')} · ${escapeHtml(row.cycle || '')}</div><h2>${escapeHtml(row.gymName || 'Gym')}</h2><p class="muted">Submitted ${escapeHtml(dateLabel(row.createdAt))}</p></div><div class="amount">${escapeHtml(amountLabel(row))}</div></div>
    <div class="detail-grid">
      <div class="field"><span>Workspace</span><strong>${escapeHtml(row.tenantId || '—')}</strong></div><div class="field"><span>Gym owner</span><strong>${escapeHtml(row.ownerName || '—')}</strong></div><div class="field"><span>Email / UID</span><strong>${escapeHtml(row.ownerEmail || row.ownerUid || '—')}</strong></div>
      <div class="field"><span>Phone</span><strong>${escapeHtml(row.gymPhone || '—')}</strong></div><div class="field"><span>UPI transaction ID</span><strong>${escapeHtml(row.transactionId || '—')} <button id="copy-reference" class="copy-reference" type="button" data-value="${escapeHtml(row.transactionId || '')}">Copy</button></strong></div>
      <div class="field"><span>Payment method</span><strong>${escapeHtml(row.paymentMethod || 'UPI')}</strong></div><div class="field"><span>Status</span><strong>${escapeHtml(row.status || 'pending')}</strong></div>
    </div>
    ${row.status === 'pending' ? `<p class="verification-note">Check this reference in the receiving UPI or bank account before approving.</p><label class="verify-check"><input id="payment-verified" type="checkbox"><span>I verified the transaction ID and amount in the payment account.</span></label><label class="form"><span>Reviewer note (required when rejecting)</span><textarea id="review-note" class="review-note" maxlength="500" placeholder="Optional approval note or reason for rejection"></textarea></label><div class="review-actions"><button id="reject" class="button reject">Reject</button><button id="approve" class="button approve">Approve subscription</button></div>` : `<div class="reviewed-note">Reviewed ${escapeHtml(dateLabel(row.reviewedAt))}${row.reviewNote ? ` · ${escapeHtml(row.reviewNote)}` : ''}</div>`}`;
  if (row.status === 'pending') {
    $('#approve').addEventListener('click', () => reviewPayment(id, 'approved'));
    $('#reject').addEventListener('click', () => reviewPayment(id, 'rejected'));
  }
  $('#copy-reference')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#copy-reference').dataset.value || '');
      $('#copy-reference').textContent = 'Copied';
      window.setTimeout(() => { const copy = $('#copy-reference'); if (copy) copy.textContent = 'Copy'; }, 1600);
    } catch (_) {
      showError('#global-error', 'Could not copy the reference. Select it and copy manually.');
    }
  });
}
function addCalendarMonths(from, count) {
  const result = new Date(from);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + count);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}
async function reviewPayment(id, decision) {
  const note = ($('#review-note')?.value || '').trim();
  const submission = rows.get(id);
  if (decision === 'rejected' && !note) {
    showError('#global-error', 'Add a short reason before rejecting this payment.');
    return;
  }
  if (decision === 'approved' && !transactionIdPattern.test(String(submission?.transactionId || '').trim())) {
    showError('#global-error', 'This transaction ID has an invalid format and cannot be approved.');
    return;
  }
  if (decision === 'approved' && !$('#payment-verified')?.checked) {
    showError('#global-error', 'Verify the transaction in the UPI or bank account before approving.');
    return;
  }
  const buttons = [...document.querySelectorAll('#approve, #reject')];
  buttons.forEach((button) => { button.disabled = true; button.textContent = 'Saving…'; });
  clearError('#global-error');
  let completed = false;
  try {
    const reviewer = auth.currentUser;
    if (!reviewer) throw new Error('Sign in again to review this submission.');
    const submissionRef = doc(db, 'subscription_payment_submissions', id);
    await withTimeout(runTransaction(db, async (tx) => {
      const submissionSnap = await tx.get(submissionRef);
      if (!submissionSnap.exists()) throw new Error('Submission no longer exists. Refresh and try again.');
      const submission = submissionSnap.data();
      if (submission.status !== 'pending') throw new Error('This submission has already been reviewed.');
      const reviewed = {
        status: decision,
        reviewedAt: serverTimestamp(),
        reviewedBy: reviewer.uid,
        reviewNote: note.slice(0, 500),
      };
      if (decision === 'approved') reviewed.approvedAt = serverTimestamp();
      if (decision === 'rejected') {
        tx.update(submissionRef, reviewed);
        return;
      }
      const gymRef = doc(db, 'gyms', submission.tenantId);
      const ownerRef = doc(db, 'gyms', submission.tenantId, 'gym_owners', submission.ownerUid);
      const paidRef = doc(db, 'gyms', submission.tenantId, 'gym_owners', submission.ownerUid, 'subscriptions', 'current');
      const [gymSnap, ownerSnap, paidSnap] = await Promise.all([tx.get(gymRef), tx.get(ownerRef), tx.get(paidRef)]);
      if (!gymSnap.exists() || !ownerSnap.exists() || gymSnap.data().ownerUid !== submission.ownerUid) throw new Error('Gym or owner workspace is missing; payment was not approved.');
      const pkgName = submission.package || 'Growth';
      const matchedPkg = packageRows.find((p) => (p.name || '').toLowerCase() === pkgName.toLowerCase()) || packageRows[0];
      const expectedAmount = matchedPkg
        ? Number(submission.cycle === 'monthly' ? matchedPkg.monthly : matchedPkg.annual) * 100
        : (submission.cycle === 'monthly' ? 49900 : submission.cycle === 'yearly' ? 499000 : null);
      if (!expectedAmount || submission.amountMinor !== expectedAmount) throw new Error('Package amount or cycle does not match the configured plan.');
      const now = new Date();
      const previousEnd = paidSnap.data()?.packageEndsAt?.toDate?.();
      const start = previousEnd && previousEnd > now ? previousEnd : now;
      const end = addCalendarMonths(start, submission.cycle === 'yearly' ? 12 : 1);
      const entitlement = { package: pkgName, status: 'active', cycle: submission.cycle, packageStartedAt: Timestamp.fromDate(start), packageEndsAt: Timestamp.fromDate(end), lastPaymentSubmissionId: id, updatedAt: serverTimestamp() };
      tx.update(submissionRef, reviewed);
      tx.set(paidRef, entitlement, { merge: true });
      tx.set(gymRef, { schemaVersion: 2, subscription: { status: 'active', package: pkgName, cycle: submission.cycle, packageStartedAt: Timestamp.fromDate(start), packageEndsAt: Timestamp.fromDate(end) } }, { merge: true });
    }), reviewTimeoutMs, 'Review is taking longer than expected. Refresh and check the submission status before retrying.');
    completed = true;
    if (decision === 'approved') {
      showSuccess('#global-error', 'Payment approved and Growth access activated.');
    } else {
      showError('#global-error', 'Payment rejected.');
    }
    buttons.forEach((button) => { button.textContent = 'Saved'; });
  } catch (error) {
    showError('#global-error', error.message || 'Could not update this submission.');
  } finally {
    if (!completed) {
      const approve = $('#approve');
      const reject = $('#reject');
      if (approve) { approve.disabled = false; approve.textContent = 'Approve subscription'; }
      if (reject) { reject.disabled = false; reject.textContent = 'Reject'; }
    }
  }
}
function watchSubmissions() {
  stopFeed?.();
  stopFeed = onSnapshot(query(collection(db, 'subscription_payment_submissions'), orderBy('createdAt', 'desc'), limit(100)), (snapshot) => {
    rows.clear();
    snapshot.forEach((item) => rows.set(item.id, item.data()));
    updateLastUpdated();
    renderList();
    if (selectedId && rows.has(selectedId)) selectSubmission(selectedId);
    else if (selectedId) { selectedId = null; $('#detail-panel').innerHTML = '<div class="detail-empty"><h2>Submission updated</h2><p class="muted">Select another item to continue.</p></div>'; }
  }, (error) => showError('#global-error', `Could not load submissions: ${error.message}`));
}
function renderGyms() {
  const target = $('#gym-list');
  const gyms = gymRows.filter((gym) => matchesAdminSearch([
    gym.name, gym.ownerName, gym.ownerEmail, gym.ownerEmailAddress,
  ], gym.createdAt));
  $('#gym-count').textContent = gymRows.length;
  $('#gym-result-count').textContent = `${gyms.length} of ${gymRows.length} workspaces`;
  if (!gyms.length) {
    target.innerHTML = gymRows.length
      ? '<div class="empty">No gyms match this search.</div>'
      : '<div class="empty">No gym workspaces found.</div>';
    return;
  }
  target.innerHTML = gyms.map((gym) => {
      const subscription = gym.subscription || {};
      const accessStatus = String(gym.adminControl?.status || 'active').toLowerCase();
      const status = ['paused', 'stopped'].includes(accessStatus)
        ? accessStatus
        : String(subscription.status || 'trial').toLowerCase();
      const plan = subscription.package || 'Growth';
      const cycle = subscription.cycle ? ` · ${subscription.cycle}` : '';
      const endsAt = subscription.packageEndsAt || gym.trialEndsAt;
      const pauseLabel = accessStatus === 'paused' ? 'Resume' : 'Pause';
      const pauseAction = accessStatus === 'paused' ? 'resume' : 'pause';
      const stopLabel = accessStatus === 'stopped' ? 'Reactivate' : 'Stop';
      const stopAction = accessStatus === 'stopped' ? 'reactivate' : 'stop';
      const displayName = (gym.name || '').trim() || 'Gym';
      const isDefaultPlaceholder = isPlaceholderGymName(displayName);
      const ownerName = (gym.ownerName || gym.userName || '').trim();
      const username = (gym.username || gym.ownerUsername || ownerName).trim();
      const ownerEmail = (gym.ownerEmail || gym.email || gym.ownerEmailAddress || '').trim();
      const ownerPhone = (gym.ownerPhone || gym.phone || '').trim();

      const infoParts = [];
      if (ownerName) infoParts.push(`Owner: ${ownerName}`);
      if (username) infoParts.push(`Username: ${username}`);
      if (ownerEmail) infoParts.push(`Email: ${ownerEmail}`);
      if (ownerPhone) infoParts.push(`Phone: ${ownerPhone}`);
      const infoText = infoParts.join(' · ') || 'No owner details linked';

      return `<article class="gym-row">
        <div class="gym-row-main">
          <div class="gym-name-wrapper">
            <strong title="${isDefaultPlaceholder ? 'Default placeholder name. Click ✎ to rename.' : ''}">${escapeHtml(displayName)}</strong>
            <button class="button-edit-name edit-gym-name" type="button" title="Edit gym name" data-gym-id="${escapeHtml(gym.id)}" data-gym-name="${escapeHtml(displayName)}" data-owner-name="${escapeHtml(ownerName)}" data-owner-uid="${escapeHtml(gym.ownerUid || '')}">✎</button>
          </div>
          <span>${escapeHtml(infoText)}</span>
        </div>
        <div class="gym-row-plan"><strong>${escapeHtml(plan)}${escapeHtml(cycle)}</strong><span>${endsAt ? `Until ${escapeHtml(dateLabel(endsAt))}` : 'No expiry date'}</span></div>
        <div class="gym-row-actions">
          <div class="gym-row-tools"><span class="pill ${escapeHtml(status)}">${escapeHtml(status)}</span>
            <button class="button button-quiet edit-gym-details" type="button" data-gym-id="${escapeHtml(gym.id)}">Edit</button>
            <button class="button button-quiet import-members" type="button" data-gym-id="${escapeHtml(gym.id)}" data-gym-name="${escapeHtml(displayName)}" data-owner-uid="${escapeHtml(gym.ownerUid || '')}" ${gym.ownerUid ? '' : 'disabled title="Owner account is not linked"'}>Import members</button>
          </div>
          <div class="gym-control-buttons">
            ${accessStatus !== 'stopped' ? `<button class="button button-quiet gym-control" type="button" data-action="${pauseAction}" data-gym-id="${escapeHtml(gym.id)}" data-gym-name="${escapeHtml(displayName)}" data-owner-uid="${escapeHtml(gym.ownerUid || '')}">${pauseLabel}</button>` : ''}
            <button class="button button-danger gym-control" type="button" data-action="${stopAction}" data-gym-id="${escapeHtml(gym.id)}" data-gym-name="${escapeHtml(displayName)}" data-owner-uid="${escapeHtml(gym.ownerUid || '')}">${stopLabel}</button>
            <button class="button button-danger delete-gym" type="button" data-gym-id="${escapeHtml(gym.id)}" data-gym-name="${escapeHtml(displayName)}" data-owner-uid="${escapeHtml(gym.ownerUid || '')}">Delete</button>
          </div>
          <span class="gym-import-status" role="status" aria-live="polite"></span>
        </div>
      </article>`;
  }).join('');
  for (const button of target.querySelectorAll('.import-members')) {
    button.addEventListener('click', () => importGymMembers(button.dataset.gymId, button.dataset.gymName, button));
  }
  for (const button of target.querySelectorAll('.gym-control')) {
    button.addEventListener('click', () => updateGymAccess(button));
  }
  for (const button of target.querySelectorAll('.delete-gym')) {
    button.addEventListener('click', () => deleteGymWorkspace(button));
  }
  for (const button of target.querySelectorAll('.edit-gym-name')) {
    button.addEventListener('click', () => editGymName(button));
  }
  for (const button of target.querySelectorAll('.edit-gym-details')) {
    button.addEventListener('click', () => editGymDetails(button.dataset.gymId));
  }
}

async function editGymDetails(gymId) {
  const gym = gymRows.find((g) => g.id === gymId);
  if (!gym) return;
  const currentName = (gym.name || '').trim();
  const currentOwner = (gym.ownerName || '').trim();
  const currentUsername = (gym.username || gym.ownerUsername || currentOwner).trim();
  const currentEmail = (gym.ownerEmail || gym.email || '').trim();
  const currentPlan = (gym.subscription?.package || 'Growth').trim();
  const currentCycle = (gym.subscription?.cycle || 'yearly').trim();

  const newName = window.prompt('Gym name:', currentName);
  if (newName === null) return;
  const newOwner = window.prompt('Owner name:', currentOwner);
  if (newOwner === null) return;
  const newUsername = window.prompt('Username:', currentUsername);
  if (newUsername === null) return;
  const newEmail = window.prompt('Email address:', currentEmail);
  if (newEmail === null) return;
  const newPlan = window.prompt('Package name (e.g. Growth):', currentPlan);
  if (newPlan === null) return;
  const newCycle = window.prompt('Billing cycle (monthly / yearly):', currentCycle);
  if (newCycle === null) return;

  const trimmedName = newName.trim() || currentName;
  const trimmedOwner = newOwner.trim() || currentOwner;
  const trimmedUsername = newUsername.trim() || currentUsername;
  const trimmedEmail = newEmail.trim() || currentEmail;
  const trimmedPlan = newPlan.trim() || currentPlan;
  const trimmedCycle = newCycle.trim().toLowerCase() === 'monthly' ? 'monthly' : 'yearly';

  try {
    await updateDoc(doc(db, 'gyms', gymId), {
      name: trimmedName,
      ownerName: trimmedOwner,
      username: trimmedUsername,
      ownerUsername: trimmedUsername,
      ownerEmail: trimmedEmail,
      email: trimmedEmail,
      'subscription.package': trimmedPlan,
      'subscription.cycle': trimmedCycle,
    });

    if (trimmedUsername && trimmedEmail) {
      const cleanUsername = trimmedUsername.toLowerCase().replace(/\s+/g, '');
      setDoc(doc(db, 'usernames', cleanUsername), {
        email: trimmedEmail,
        username: cleanUsername,
        updatedAt: serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }

    if (gym.ownerUid) {
      updateDoc(doc(db, 'gyms', gymId, 'gym_owners', gym.ownerUid, 'gym_profile', '1'), {
        name: trimmedName,
      }).catch(() => {});
      updateDoc(doc(db, 'users', gym.ownerUid, 'gyms', gymId), {
        name: trimmedName,
        username: trimmedUsername,
        ownerEmail: trimmedEmail,
      }).catch(() => {});
    }

    const existing = gymRows.find((g) => g.id === gymId);
    if (existing) {
      existing.name = trimmedName;
      existing.ownerName = trimmedOwner;
      existing.username = trimmedUsername;
      existing.ownerUsername = trimmedUsername;
      existing.ownerEmail = trimmedEmail;
      existing.email = trimmedEmail;
      existing.subscription = {
        ...(existing.subscription || {}),
        package: trimmedPlan,
        cycle: trimmedCycle,
      };
      renderGyms();
    }

    if (gym.ownerUid) {
      setDoc(doc(db, 'gyms', gymId, 'gym_owners', gym.ownerUid, 'subscriptions', 'current'), {
        package: trimmedPlan,
        cycle: trimmedCycle,
        updatedAt: serverTimestamp(),
      }, { merge: true }).catch(() => {});
    }

    showSuccess('#global-error', `Updated "${trimmedName}" workspace details.`);
  } catch (error) {
    showError('#global-error', `Could not update gym: ${error.message}`);
  }
}

function watchGyms() {
  stopGyms?.();
  stopGyms = onSnapshot(query(collection(db, 'gyms'), limit(100)), async (snapshot) => {
    gymRows = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
      .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    renderGyms();

    // Auto-resolve real gym name if it is still a placeholder
    for (const gym of gymRows) {
      if (isPlaceholderGymName(gym.name)) {
        let resolvedName = '';
        if (gym.ownerUid) {
          try {
            const profileDoc = await getDoc(doc(db, 'gyms', gym.id, 'gym_owners', gym.ownerUid, 'gym_profile', '1'));
            if (profileDoc.exists()) {
              const candidate = (profileDoc.data()?.name || '').trim();
              if (!isPlaceholderGymName(candidate)) resolvedName = candidate;
            }
          } catch (_) {}
          if (!resolvedName) {
            try {
              const userGymDoc = await getDoc(doc(db, 'users', gym.ownerUid, 'gyms', gym.id));
              if (userGymDoc.exists()) {
                const candidate = (userGymDoc.data()?.name || '').trim();
                if (!isPlaceholderGymName(candidate)) resolvedName = candidate;
              }
            } catch (_) {}
          }
        }
        if (!resolvedName) {
          for (const [, sub] of rows.entries()) {
            if (sub.tenantId === gym.id && !isPlaceholderGymName(sub.gymName)) {
              resolvedName = sub.gymName.trim();
              break;
            }
          }
        }
        if (resolvedName) {
          gym.name = resolvedName;
          renderGyms();
          updateDoc(doc(db, 'gyms', gym.id), { name: resolvedName }).catch(() => {});
        }
      }

      // Auto-resolve missing email & username
      if (!gym.ownerEmail || !gym.username) {
        let updated = false;
        if (gym.ownerUid) {
          try {
            const userDoc = await getDoc(doc(db, 'users', gym.ownerUid));
            if (userDoc.exists()) {
              const uData = userDoc.data() || {};
              if (!gym.ownerEmail && uData.email) {
                gym.ownerEmail = uData.email;
                updated = true;
              }
              if (!gym.username && uData.displayName) {
                gym.username = uData.displayName;
                updated = true;
              }
            }
          } catch (_) {}
        }
        if (!gym.ownerEmail) {
          for (const [, sub] of rows.entries()) {
            if (sub.tenantId === gym.id) {
              if (!gym.ownerEmail && sub.ownerEmail) {
                gym.ownerEmail = sub.ownerEmail;
                updated = true;
              }
              if (!gym.ownerName && sub.ownerName) {
                gym.ownerName = sub.ownerName;
                updated = true;
              }
              break;
            }
          }
        }
        if (updated) renderGyms();
      }
    }
  }, (error) => showError('#global-error', `Could not load gym subscriptions: ${error.message}`));
}

const defaultPackagesSeed = [
  {
    id: 'growth',
    name: 'Growth',
    monthly: 499,
    annual: 4990,
    capacity: 'Up to 500 members · 5 staff',
    description: 'One complete plan for membership, payments, attendance and reporting.',
    features: [
      'Member profiles, plans and renewals',
      'Payments, fees due and professional receipts',
      'Attendance reports and QR check-in',
      'Staff activity history and payment reminders',
      'Cloud backup, sync and data export',
      'Member, revenue and attendance reports',
      'Up to 500 members and 5 staff accounts',
    ],
    featured: true,
    active: true,
  },
];

function resetPackageForm() {
  $('#pkg-id').value = '';
  $('#pkg-name').value = '';
  $('#pkg-capacity').value = '';
  $('#pkg-monthly').value = '';
  $('#pkg-annual').value = '';
  $('#pkg-description').value = '';
  $('#pkg-features').value = '';
  $('#pkg-featured').checked = false;
  $('#pkg-active').checked = true;
  $('#pkg-form-title').textContent = 'Create package';
  $('#pkg-submit-btn').textContent = 'Save package';
  $('#pkg-status').textContent = '';
}

function loadPackageIntoForm(pkg) {
  $('#pkg-id').value = pkg.id;
  $('#pkg-name').value = pkg.name || '';
  $('#pkg-capacity').value = pkg.capacity || '';
  $('#pkg-monthly').value = pkg.monthly ?? '';
  $('#pkg-annual').value = pkg.annual ?? '';
  $('#pkg-description').value = pkg.description || '';
  $('#pkg-features').value = Array.isArray(pkg.features) ? pkg.features.join('\n') : '';
  $('#pkg-featured').checked = Boolean(pkg.featured);
  $('#pkg-active').checked = pkg.active !== false;
  $('#pkg-form-title').textContent = `Edit ${pkg.name || 'package'}`;
  $('#pkg-submit-btn').textContent = 'Update package';
  $('#pkg-status').textContent = '';
}

function renderPackages() {
  const target = $('#package-list');
  $('#package-count').textContent = `${packageRows.length} ${packageRows.length === 1 ? 'plan' : 'plans'}`;
  if (!packageRows.length) {
    target.innerHTML = '<div class="empty">No packages configured yet.</div>';
    return;
  }
  target.innerHTML = packageRows.map((pkg) => {
    const features = Array.isArray(pkg.features) ? pkg.features : [];
    return `<article class="package-card">
      <div class="package-card-head">
        <div>
          <strong>${escapeHtml(pkg.name || 'Package')}</strong>
          <div class="muted">${escapeHtml(pkg.capacity || '')}</div>
        </div>
        <span class="pill ${pkg.active === false ? 'paused' : 'active'}">${pkg.active === false ? 'hidden' : 'active'}</span>
      </div>
      <div class="package-card-prices">₹${escapeHtml(pkg.monthly ?? 0)}/mo · ₹${escapeHtml(pkg.annual ?? 0)}/yr${pkg.featured ? ' · Featured' : ''}</div>
      ${pkg.description ? `<div class="muted">${escapeHtml(pkg.description)}</div>` : ''}
      ${features.length ? `<ul class="package-card-features">${features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>` : ''}
      <div class="package-card-actions">
        <button class="button button-quiet edit-pkg" type="button" data-pkg-id="${escapeHtml(pkg.id)}">Edit</button>
        <button class="button button-danger delete-pkg" type="button" data-pkg-id="${escapeHtml(pkg.id)}" data-pkg-name="${escapeHtml(pkg.name || '')}">Delete</button>
      </div>
    </article>`;
  }).join('');

  for (const btn of target.querySelectorAll('.edit-pkg')) {
    btn.addEventListener('click', () => {
      const pkg = packageRows.find((p) => p.id === btn.dataset.pkgId);
      if (pkg) loadPackageIntoForm(pkg);
    });
  }
  for (const btn of target.querySelectorAll('.delete-pkg')) {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.pkgId;
      const name = btn.dataset.pkgName || 'this package';
      if (!window.confirm(`Delete package "${name}"?`)) return;
      try {
        await deleteDoc(doc(db, 'platform_packages', id));
        if ($('#pkg-id').value === id) resetPackageForm();
      } catch (err) {
        $('#pkg-status').textContent = err.message || 'Could not delete package.';
        $('#pkg-status').dataset.kind = 'error';
      }
    });
  }
}

function watchPackages() {
  stopPackages?.();
  stopPackages = onSnapshot(collection(db, 'platform_packages'), async (snapshot) => {
    if (snapshot.empty) {
      for (const seed of defaultPackagesSeed) {
        const { id, ...data } = seed;
        await setDoc(doc(db, 'platform_packages', id), {
          ...data,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      return;
    }
    packageRows = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
      .sort((a, b) => (Number(a.monthly || 0)) - (Number(b.monthly || 0)));
    renderPackages();
  }, (error) => {
    $('#package-list').innerHTML = `<div class="empty">Could not load packages: ${escapeHtml(error.message)}</div>`;
  });
}
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault(); clearError('#login-error'); clearError('#login-info');
  const submit = $('#login-form button[type="submit"]');
  const submitLabel = submit.querySelector('span');
  submit.disabled = true;
  if (submitLabel) submitLabel.textContent = 'Signing in…';
  try {
    const email = $('#email').value.trim().toLowerCase();
    await signInWithEmailAndPassword(auth, email, $('#password').value);
  }
  catch (_) { showError('#login-error', 'Sign-in failed. Check your details and try again.'); }
  finally {
    submit.disabled = false;
    if (submitLabel) submitLabel.textContent = 'Sign in securely';
  }
});
$('#resend-verification').addEventListener('click', async () => {
  clearError('#login-error');
  const user = auth.currentUser;
  if (!user || user.emailVerified) {
    showError('#login-error', 'Sign in with the administrator account first.');
    return;
  }
  try {
    await sendEmailVerification(user);
    await signOut(auth);
    showError('#login-error', 'Verification email sent. Open its link, then sign in again.');
  } catch (error) {
    showError('#login-error', 'Could not send the verification email. Try again later.');
  }
});
$('#forgot-password').addEventListener('click', async () => {
  clearError('#login-error');
  clearError('#login-info');
  const email = $('#email').value.trim().toLowerCase();
  if (!email || !$('#email').checkValidity()) {
    showError('#login-error', 'Enter your administrator email address first.');
    $('#email').focus();
    return;
  }
  const button = $('#forgot-password');
  button.disabled = true;
  try {
    await sendPasswordResetEmail(auth, email);
  } catch (_) {
    // Keep the same response for eligible and unknown accounts.
  } finally {
    showSuccess('#login-info', 'If this address is eligible, password reset instructions will arrive by email.');
    button.disabled = false;
  }
});
$('#toggle-password').addEventListener('click', () => {
  const password = $('#password');
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  $('#toggle-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  $('#toggle-password').setAttribute('aria-pressed', String(visible));
});
$('#signout').addEventListener('click', () => signOut(auth));
$('#refresh').addEventListener('click', () => { watchSubmissions(); watchGyms(); watchPackages(); watchDeviceAlerts(); });
$('#refresh-gyms').addEventListener('click', watchGyms);
$('#new-package-btn').addEventListener('click', resetPackageForm);
$('#pkg-reset').addEventListener('click', resetPackageForm);
$('#package-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const statusEl = $('#pkg-status');
  const existingId = $('#pkg-id').value.trim();
  const name = $('#pkg-name').value.trim();
  const capacity = $('#pkg-capacity').value.trim();
  const monthly = Number($('#pkg-monthly').value);
  const annual = Number($('#pkg-annual').value);
  const description = $('#pkg-description').value.trim();
  const features = $('#pkg-features').value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const featured = $('#pkg-featured').checked;
  const active = $('#pkg-active').checked;

  if (!name || !capacity || !Number.isFinite(monthly) || !Number.isFinite(annual) || monthly < 0 || annual < 0 || monthly > 10_000_000 || annual > 100_000_000 || description.length > 500 || features.length > 20) {
    statusEl.textContent = 'Check the name, capacity, prices, and feature list. Prices must be valid non-negative amounts.';
    statusEl.dataset.kind = 'error';
    return;
  }

  const pkgId = existingId || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `pkg_${Date.now()}`;
  statusEl.textContent = 'Saving…';
  statusEl.dataset.kind = 'info';
  $('#pkg-submit-btn').disabled = true;
  try {
    await setDoc(doc(db, 'platform_packages', pkgId), {
      name,
      capacity,
      monthly,
      annual,
      description,
      features,
      featured,
      active,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    const successMessage = existingId ? 'Package updated.' : 'Package created.';
    if (!existingId) resetPackageForm();
    statusEl.textContent = successMessage;
    statusEl.dataset.kind = 'success';
  } catch (err) {
    statusEl.textContent = err.message || 'Could not save package.';
    statusEl.dataset.kind = 'error';
  } finally {
    $('#pkg-submit-btn').disabled = false;
  }
});
$('#status-filter').addEventListener('change', renderList);
$('#admin-search').addEventListener('input', () => {
  $('#clear-admin-search').classList.toggle('hidden', !$('#admin-search').value);
  renderList();
  renderGyms();
});
$('#admin-date').addEventListener('change', renderList);
$('#clear-admin-search').addEventListener('click', () => {
  $('#admin-search').value = '';
  $('#admin-date').value = '';
  $('#status-filter').value = 'all';
  $('#clear-admin-search').classList.add('hidden');
  renderList();
  renderGyms();
});
$('#clear-payment-filters').addEventListener('click', () => {
  $('#admin-date').value = '';
  $('#status-filter').value = 'all';
  renderList();
});
$('#export-submissions').addEventListener('click', exportVisibleSubmissions);
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => showView(button.dataset.view));
}
for (const button of document.querySelectorAll('[data-open-view]')) {
  button.addEventListener('click', () => {
    showView(button.dataset.openView);
    if (button.dataset.status) $('#status-filter').value = button.dataset.status;
    renderList();
  });
}
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('#admin-search').focus();
  }
  if (event.key === 'Escape' && document.activeElement === $('#admin-search')) {
    $('#admin-search').value = '';
    $('#clear-admin-search').classList.add('hidden');
    renderList();
    renderGyms();
  }
});
window.addEventListener('online', updateConnectionState);
window.addEventListener('offline', updateConnectionState);
$('#copyright-year').textContent = new Date().getFullYear();
$('#footer-year').textContent = new Date().getFullYear();
updateConnectionState();
function watchPaymentQr() {
  getDoc(doc(db, 'platform_settings', 'payment_qr')).then((snap) => {
    const data = snap.exists() ? snap.data() : {};
    $('#qr-upi-id').value = data.upiId || 'dineshg1729-1@okhdfcbank';
    $('#qr-payee-name').value = data.payeeName || 'Dinesh Dhina';
  }).catch(() => {});
}

$('#payment-qr-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const statusEl = $('#qr-status');
  const upiId = $('#qr-upi-id').value.trim();
  const payeeName = $('#qr-payee-name').value.trim();
  if (!/^[A-Za-z0-9._-]{2,100}@[A-Za-z0-9.-]{2,64}$/.test(upiId) || !payeeName || payeeName.length > 120) {
    statusEl.textContent = 'Enter a valid UPI ID and a payee name under 120 characters.';
    statusEl.dataset.kind = 'error';
    return;
  }
  statusEl.textContent = 'Saving…';
  statusEl.dataset.kind = 'info';
  const submit = $('#payment-qr-form button[type="submit"]');
  submit.disabled = true;
  try {
    await setDoc(doc(db, 'platform_settings', 'payment_qr'), {
      upiId,
      payeeName,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    statusEl.textContent = 'Payment QR updated.';
    statusEl.dataset.kind = 'success';
  } catch (err) {
    statusEl.textContent = err.message || 'Could not save Payment QR.';
    statusEl.dataset.kind = 'error';
  } finally {
    submit.disabled = false;
  }
});

onAuthStateChanged(auth, async (user) => {
  stopFeed?.(); stopFeed = null;
  stopGyms?.(); stopGyms = null;
  stopPackages?.(); stopPackages = null;
  stopDeviceAlerts?.(); stopDeviceAlerts = null;
  $('#login-view').classList.toggle('hidden', Boolean(user?.emailVerified));
  $('#dashboard-view').classList.add('hidden');
  $('#resend-verification').classList.toggle('hidden', !user || user.emailVerified);
  if (!user) return;
  $('#admin-email').textContent = user.email || user.uid;
  try {
    if (!user.emailVerified) {
      showError('#login-error', 'Verify the administrator email before using this console.');
      return;
    }
    if (user.email?.toLowerCase() !== configuredAdminEmail) {
      await signOut(auth);
      showError('#login-error', 'Only the configured GymPulse administrator can use this site.');
      return;
    }
    clearError('#login-error');
    $('#dashboard-view').classList.remove('hidden');
    showView('overview');
    const initial = (user.displayName || user.email || 'A').trim().charAt(0).toUpperCase();
    $('.admin-avatar').textContent = initial;
    watchSubmissions();
    watchGyms();
    watchPackages();
    watchPaymentQr();
    watchDeviceAlerts();
  } catch (error) {
    showError('#login-error', 'Could not verify administrator access. Sign in again or contact support.');
    await signOut(auth);
  }
});

