import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-app.js';
import {
  collection,
  doc,
  getDoc,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from 'https://www.gstatic.com/firebasejs/13.2.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyBDuoAKV7CGImiE_TbRaUlpgHKpj7a8c9Q',
  authDomain: 'gympulse-cloud-2026-11.firebaseapp.com',
  projectId: 'gympulse-cloud-2026-11',
  storageBucket: 'gympulse-cloud-2026-11.firebasestorage.app',
  messagingSenderId: '292015937239',
  appId: '1:292015937239:web:c77dd44e2b9e0598788292',
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

const params = new URLSearchParams(window.location.search);
const gymId = (params.get('gym') || '').trim();

const gymNameEl = document.getElementById('gym-name');
const liveDateEl = document.getElementById('live-date');
const liveClockEl = document.getElementById('live-clock');
const identifierInput = document.getElementById('member-identifier');
const clearBtn = document.getElementById('clear-identifier');
const btnCheckIn = document.getElementById('btn-checkin');
const btnCheckOut = document.getElementById('btn-checkout');
const feedbackBox = document.getElementById('feedback-box');
const errorModal = document.getElementById('error-modal');
const errorModalTitle = document.getElementById('error-modal-title');
const errorModalDetail = document.getElementById('error-modal-detail');
const errorModalOk = document.getElementById('error-modal-ok');

function playErrorBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [440, 280].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + i * 0.16);
      gain.gain.setValueAtTime(0.2, now + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.14);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.15);
    });
  } catch (_) {}
}

errorModalOk?.addEventListener('click', () => errorModal?.classList.add('hidden'));

function updateClock() {
  const now = new Date();
  liveDateEl.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(now);
  liveClockEl.textContent = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(now);
}

function updateClearButton() {
  clearBtn.classList.toggle('hidden', !identifierInput.value.trim());
}

function showFeedback(kind, title, detail) {
  feedbackBox.className = `feedback ${kind}`;
  feedbackBox.innerHTML = '';
  const strong = document.createElement('strong');
  strong.textContent = title;
  const span = document.createElement('span');
  span.textContent = detail;
  feedbackBox.append(strong, span);
  feedbackBox.classList.remove('hidden');
  if (kind === 'error') {
    playErrorBeep();
    if (errorModal && errorModalTitle && errorModalDetail) {
      errorModalTitle.textContent = title;
      errorModalDetail.textContent = detail;
      errorModal.classList.remove('hidden');
    }
  }
}

function setBusy(busy) {
  btnCheckIn.disabled = busy;
  btnCheckOut.disabled = busy;
}

async function loadGymInfo() {
  setBusy(true);
  if (!gymId) {
    gymNameEl.textContent = 'Invalid Gym QR';
    showFeedback('error', 'Missing Gym ID', 'Scan the official GymPulse QR poster at your gym.');
    setBusy(true);
    return;
  }
  try {
    const gymSnapshot = await getDoc(doc(db, 'gyms', gymId));
    if (!gymSnapshot.exists()) throw new Error('Gym workspace not found.');
    const data = gymSnapshot.data();
    const name = String(data.name || '').trim();
    gymNameEl.textContent = (!name || name.toLowerCase() === 'gympulse gym') ? 'GymPulse' : name;
    const accessStatus = String(data.adminControl?.status || 'active').toLowerCase();
    if (accessStatus === 'paused' || accessStatus === 'stopped') {
      showFeedback('error', `Gym access ${accessStatus}`, 'Please contact the gym desk for assistance.');
      setBusy(true);
    } else {
      setBusy(false);
    }
  } catch (err) {
    gymNameEl.textContent = 'GymPulse';
    showFeedback('error', 'Connection issue', friendlyError(err));
    setBusy(true);
  }
}

function friendlyError(error) {
  const code = String(error?.code || '').toLowerCase();
  if (code.includes('unavailable') || code.includes('network')) {
    return 'Could not reach Firebase. Check your internet connection and scan again.';
  }
  if (code.includes('permission-denied')) {
    return 'Firebase blocked this check-in request. Please contact the gym desk.';
  }
  return error?.message || 'Please try again or contact the gym desk.';
}

function localDateAndTime() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
  };
}

function waitForCheckinResult(requestRef, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let unsubscribe = () => {};
    let settled = false;
    const finish = (result, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      unsubscribe();
      if (error) reject(error);
      else resolve(result);
    };
    const timeout = setTimeout(() => finish(null), timeoutMs);
    unsubscribe = onSnapshot(requestRef, (snapshot) => {
      if (!snapshot.exists()) {
        finish(null, new Error('The check-in request could not be found.'));
        return;
      }
      const result = snapshot.data();
      if (result.processed === true) finish(result);
    }, (error) => finish(null, error));
  });
}

async function submitAttendance(action) {
  const identifier = identifierInput.value.trim();
  const actionLabel = action === 'checkin' ? 'Check-In' : 'Check-Out';

  if (!identifier) {
    showFeedback('error', 'Member ID required', 'Enter your Member ID or registered phone number.');
    identifierInput.focus();
    return;
  }
  if (identifier.length > 64 || !/^[A-Za-z0-9 +()._-]+$/.test(identifier)) {
    showFeedback('error', 'Check the Member ID', 'Use letters, numbers, spaces, or the usual phone number symbols.');
    return;
  }

  setBusy(true);
  feedbackBox.classList.add('hidden');
  try {
    const { date, time } = localDateAndTime();
    const requestRef = doc(collection(db, 'gyms', gymId, 'public_checkins'));
    await setDoc(requestRef, {
      gymId,
      identifier,
      action,
      date,
      time,
      processed: false,
      createdAt: serverTimestamp(),
    });
    showFeedback('warning', 'Request sent', 'Waiting for the gym app to confirm your attendance. Keep this page open.');
    const result = await waitForCheckinResult(requestRef);
    if (!result) {
      showFeedback('warning', 'Still waiting', 'The gym app may be offline. Keep this page open or ask the gym desk to check attendance.');
      return;
    }
    if (result.resultStatus !== 'OK') {
      throw new Error(result.resultMessage || 'The gym could not confirm this attendance request.');
    }
    showFeedback('success', `${result.memberName || 'Member'}${result.memberCode ? ` · ${result.memberCode}` : ''}`,
      result.resultMessage || `${actionLabel} recorded.`);
  } catch (err) {
    showFeedback('error', 'Unable to mark attendance', friendlyError(err));
  } finally {
    setBusy(false);
  }
}

updateClearButton();
updateClock();
setInterval(updateClock, 1000);

identifierInput.addEventListener('input', updateClearButton);
clearBtn.addEventListener('click', () => {
  identifierInput.value = '';
  updateClearButton();
  identifierInput.focus();
});
btnCheckIn.addEventListener('click', () => submitAttendance('checkin'));
btnCheckOut.addEventListener('click', () => submitAttendance('checkout'));

loadGymInfo();
