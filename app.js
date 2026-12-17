'use strict';

const DB_NAME = 'my-journal-local';
const DB_VERSION = 1;
const VAULT_KEY = 'main';
const PIN_ITERATIONS = 210000;
const TRACKS = ['D.El.Ed.', 'DU SOL Mathematics', 'SSC CGL', 'DSSSB preparation'];
const MOODS = [
  { name: 'Happy', icon: '😊' },
  { name: 'Productive', icon: '⚡' },
  { name: 'Calm', icon: '🌿' },
  { name: 'Neutral', icon: '😐' },
  { name: 'Stressed', icon: '🌧️' },
  { name: 'Sad', icon: '☁️' },
  { name: 'Unmotivated', icon: '🪴' }
];
const JOURNAL_FIELDS = [
  ['freeWriting', 'Free writing', 'Write freely about anything on your mind.'],
  ['wentWell', 'What went well today?', 'Small wins count too.'],
  ['problems', 'What problems did I face?', 'What felt difficult or distracting?'],
  ['learned', 'What did I learn?', 'A concept, a skill, or something about yourself.'],
  ['grateful', 'What am I grateful for?', 'Record the things you appreciate.'],
  ['improve', 'What should I improve tomorrow?', 'Choose something realistic and specific.'],
  ['priorities', "Tomorrow's priorities", 'List the most important things for tomorrow.']
];
const TRACK_TABS = [
  ['studies', 'Studies'], ['fitness', 'Fitness'], ['development', 'Personal growth'], ['expenses', 'Expenses'], ['moods', 'Mood']
];

let db;
let appState = null;
let activeKey = null;
let currentVault = null;
let currentView = 'home';
let trackTab = 'studies';
let reviewPeriod = 'week';
let calendarCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let journalDate = dateKey(new Date());
let persistTimer = null;
let deferredInstallPrompt = null;
let updateRegistration = null;
let shouldReloadOnControllerChange = false;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const todayKey = () => dateKey(new Date());
function dateKey(date) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function parseDate(key) {
  const [y, m, d] = String(key).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
function formatDate(key, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
  return parseDate(key).toLocaleDateString(undefined, options);
}
function shortDay(key) { return parseDate(key).toLocaleDateString(undefined, { weekday: 'short' }); }
function monthName(date) { return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); }
function number(value, digits = 1) { return Number(value || 0).toLocaleString(undefined, { maximumFractionDigits: digits }); }
function sum(list, getter) { return list.reduce((total, item) => total + Number(getter(item) || 0), 0); }
function within(key, start, end) { return key >= dateKey(start) && key <= dateKey(end); }

function defaultState() {
  return {
    schemaVersion: 1,
    settings: { theme: 'light' },
    journal: {},
    goals: [],
    studies: [],
    fitness: [],
    development: [],
    expenses: []
  };
}
function normalizeState(input) {
  const base = defaultState();
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Backup data is not a valid journal object.');
  const allowed = ['journal', 'goals', 'studies', 'fitness', 'development', 'expenses'];
  for (const key of allowed) {
    if (key === 'journal') base.journal = input.journal && typeof input.journal === 'object' && !Array.isArray(input.journal) ? input.journal : {};
    else base[key] = Array.isArray(input[key]) ? input[key] : [];
  }
  if (input.settings && ['light', 'dark'].includes(input.settings.theme)) base.settings.theme = input.settings.theme;
  return base;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('vault')) database.createObjectStore('vault', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local storage.'));
  });
}
function vaultGet() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('vault', 'readonly');
    const request = transaction.objectStore('vault').get(VAULT_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error || new Error('Could not read local data.'));
  });
}
function vaultPut(record) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('vault', 'readwrite');
    transaction.objectStore('vault').put({ ...record, key: VAULT_KEY });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Could not save local data.'));
    transaction.onabort = () => reject(transaction.error || new Error('Local save was interrupted.'));
  });
}

function bytesToBase64(bytes) {
  let binary = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}
function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
async function deriveEncryptionKey(pin, salt) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: PIN_ITERATIONS, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encryptedRecord(data, key, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return { encrypted: true, salt: bytesToBase64(salt), iv: bytesToBase64(iv), ciphertext: bytesToBase64(cipher), iterations: PIN_ITERATIONS, updatedAt: new Date().toISOString() };
}
async function decryptRecord(record, pin) {
  const salt = base64ToBytes(record.salt);
  const key = await deriveEncryptionKey(pin, salt);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(record.iv) }, key, base64ToBytes(record.ciphertext));
  const parsed = JSON.parse(new TextDecoder().decode(plaintext));
  return { data: normalizeState(parsed), key, salt };
}
async function persistNow() {
  if (!appState || !db) return;
  const snapshot = JSON.parse(JSON.stringify(appState));
  if (currentVault?.encrypted) {
    if (!activeKey || !currentVault.salt) throw new Error('Journal is locked.');
    const record = await encryptedRecord(snapshot, activeKey, base64ToBytes(currentVault.salt));
    await vaultPut(record);
    currentVault = { ...record, key: VAULT_KEY };
  } else {
    await vaultPut({ key: VAULT_KEY, encrypted: false, data: snapshot, updatedAt: new Date().toISOString() });
    currentVault = { key: VAULT_KEY, encrypted: false };
  }
}
function queuePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => persistNow().catch((error) => toast(error.message || 'Could not save changes.')), 220);
}

function setTheme(theme) {
  document.body.classList.toggle('dark', theme === 'dark');
  const toggle = $('#theme-toggle');
  if (toggle) toggle.textContent = theme === 'dark' ? '☀' : '☾';
}
function showApp() {
  $('#loading-screen').hidden = true;
  $('#pin-screen').hidden = true;
  $('#app-shell').hidden = false;
  setTheme(appState.settings.theme);
  updateDateHeader();
  render();
  updateNetworkStatus();
}
function updateDateHeader() {
  const now = new Date();
  $('#topbar-date').textContent = now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function showPinScreen() {
  $('#loading-screen').hidden = true;
  $('#app-shell').hidden = true;
  $('#pin-screen').hidden = false;
  $('#pin-title').textContent = 'Unlock your journal';
  $('#pin-description').textContent = 'Enter your PIN to decrypt your local journal.';
  $('#pin-error').textContent = '';
  $('#pin-input').value = '';
  $('#pin-form button').textContent = 'Unlock journal';
  setTimeout(() => $('#pin-input').focus(), 60);
}
function toast(message) {
  const root = $('#toast-root');
  const node = document.createElement('div');
  node.className = 'toast';
  node.textContent = message;
  root.append(node);
  setTimeout(() => node.remove(), 2800);
}
function openModal(title, body, onSubmit, options = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop" role="presentation"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><h2 id="modal-title">${escapeHtml(title)}</h2><button class="modal-close" type="button" data-action="close-modal" aria-label="Close">×</button></div><div class="modal-body">${body}</div></section></div>`;
  const backdrop = $('.modal-backdrop', root);
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) closeModal(); });
  const form = $('form', root);
  if (form && onSubmit) form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = $('button[type="submit"]', form);
    if (submitButton) submitButton.disabled = true;
    try { await onSubmit(new FormData(form), form); }
    catch (error) { const errorEl = $('[data-modal-error]', form); if (errorEl) errorEl.textContent = error.message || 'Could not complete this action.'; else toast(error.message || 'Could not complete this action.'); }
    finally { if (submitButton && submitButton.isConnected) submitButton.disabled = false; }
  });
  const firstInput = $('input, textarea, select, button', root);
  if (firstInput) setTimeout(() => firstInput.focus(), 40);
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function setView(view) {
  currentView = view;
  $$('.nav-item, .bottom-item').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  render();
  $('#main-content').focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function getJournal(key = journalDate) {
  if (!appState.journal[key]) appState.journal[key] = { date: key, mood: '', freeWriting: '', wentWell: '', problems: '', learned: '', grateful: '', improve: '', priorities: '', updatedAt: null };
  return appState.journal[key];
}
function moodFor(key) { return appState.journal[key]?.mood || ''; }
function moodIcon(name) { return MOODS.find((mood) => mood.name === name)?.icon || ''; }
function moodButtons(selected, compact = false) {
  return `<div class="mood-row">${MOODS.map((mood) => `<button class="mood-pill ${selected === mood.name ? 'selected' : ''}" type="button" data-action="set-mood" data-mood="${mood.name}"><span class="mood-emoji">${mood.icon}</span>${compact ? '' : mood.name}</button>`).join('')}</div>`;
}
function goalsFor(key) { return appState.goals.filter((goal) => goal.date === key); }
function completedStudyTopics(track) { return appState.studies.filter((item) => item.track === track && item.completed).length; }
function totalStudyHours(items = appState.studies) { return sum(items, (item) => item.hours); }
function textPreview(item) {
  const value = item.freeWriting || item.wentWell || item.learned || item.priorities || item.problems || '';
  return value.length > 82 ? `${value.slice(0, 79)}…` : value;
}
function render() {
  if (!appState) return;
  const main = $('#main-content');
  const views = { home: renderHome, journal: renderJournal, track: renderTrack, reviews: renderReviews, settings: renderSettings };
  main.innerHTML = (views[currentView] || renderHome)();
  $$('.nav-item, .bottom-item').forEach((button) => button.classList.toggle('active', button.dataset.view === currentView));
}

function renderHome() {
  const today = todayKey();
  const journal = appState.journal[today] || {};
  const goals = goalsFor(today);
  const doneGoals = goals.filter((goal) => goal.done).length;
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const monthStudies = appState.studies.filter((item) => within(item.date, monthStart, new Date()));
  const monthFitness = appState.fitness.filter((item) => within(item.date, monthStart, new Date()));
  const latestFitness = [...appState.fitness].sort((a,b) => b.date.localeCompare(a.date))[0];
  const steps = latestFitness?.steps ? number(latestFitness.steps, 0) : '—';
  const recent = Object.keys(appState.journal).sort().reverse().filter((key) => textPreview(appState.journal[key]) || appState.journal[key].mood).slice(0, 3);
  const studyByTrack = TRACKS.map((track) => { const all = appState.studies.filter((item) => item.track === track); return { track, count: all.filter((item) => item.completed).length, total: all.length, hours: sum(monthStudies.filter((item) => item.track === track), (item) => item.hours) }; });
  const hours = totalStudyHours(monthStudies);
  return `
    <div class="page-heading"><div><span class="eyebrow">Your personal space</span><h1>${greeting()}.</h1><p>${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div><button class="button secondary" data-view="journal">＋ Journal entry</button></div>
    <div class="grid two">
      <section class="card soft-lavender hero-card"><div class="eyebrow">A little space for yourself</div><h1>Make today count,<br>one small step at a time.</h1><div class="hero-meta">Your journal is stored only on this device.</div><div style="margin-top:auto"><button class="button primary" data-view="journal">Write today's entry</button></div></section>
      <section class="card soft-pink"><div class="section-title" style="margin-top:0"><h2>Today's mood</h2><span class="stat-label">${today === journalDate ? 'Today' : formatDate(today)}</span></div>${moodButtons(journal.mood || '')}<p class="tiny">Choose the mood that best describes today.</p></section>
    </div>
    <div class="section-title"><h2>Today's goals</h2><p>${doneGoals} of ${goals.length} completed</p></div>
    <section class="card"><div class="goal-list">${goals.length ? goals.map((goal) => `<label class="goal-item ${goal.done ? 'done' : ''}"><input type="checkbox" data-goal-id="${escapeHtml(goal.id)}" ${goal.done ? 'checked' : ''}><span>${escapeHtml(goal.text)}</span></label>`).join('') : '<div class="empty-state">No goals added for today yet.</div>'}</div><form class="inline-form" data-form="goal"><input class="input" name="text" placeholder="Add a small goal for today" maxlength="100" required><button class="button secondary" type="submit">Add</button></form></section>
    <div class="section-title"><h2>Your month at a glance</h2><p>${monthName(new Date())}</p></div>
    <div class="grid four compact-two">
      <section class="card soft-blue"><div class="stat-label">Study time this month</div><div class="stat-value">${number(hours)} h</div><div class="stat-label">${monthStudies.length} logged sessions</div></section>
      <section class="card soft-mint"><div class="stat-label">Latest step count</div><div class="stat-value">${steps}</div><div class="stat-label">From your last fitness record</div></section>
      <section class="card soft-cream"><div class="stat-label">Activity records</div><div class="stat-value">${monthFitness.length}</div><div class="stat-label">Fitness logs this month</div></section>
      <section class="card soft-pink"><div class="stat-label">Journal entries</div><div class="stat-value">${Object.keys(appState.journal).filter((key) => key.startsWith(today.slice(0,7))).length}</div><div class="stat-label">Days with a saved entry</div></section>
    </div>
    <div class="grid two">
      <section><div class="section-title"><h2>Study tracker</h2><button class="link-button" data-action="open-track" data-tab="studies">Open tracker →</button></div><div class="card">${studyByTrack.map((item) => `<div style="margin:10px 0"><div style="display:flex;justify-content:space-between;gap:8px;font-size:11px"><strong>${escapeHtml(item.track)}</strong><span class="muted">${number(item.hours)} h this month · ${item.count}/${item.total} completed</span></div><div class="progress-track"><div class="progress-fill" style="width:${item.total ? item.count / item.total * 100 : 0}%"></div></div></div>`).join('')}</div></section>
      <section><div class="section-title"><h2>Recent journal days</h2><button class="link-button" data-view="journal">Open journal →</button></div><div class="card">${recent.length ? recent.map((key) => `<button class="entry-preview" style="width:100%;text-align:left;background:none;border:0;color:inherit" data-action="open-journal-date" data-date="${key}"><strong>${formatDate(key)} ${moodIcon(moodFor(key))}</strong><p>${escapeHtml(textPreview(appState.journal[key]) || 'Mood recorded')}</p></button>`).join('') : '<div class="empty-state">Your saved entries will appear here.</div>'}</div></section>
    </div>`;
}
function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}

function renderJournal() {
  const journal = getJournal(journalDate);
  const moodRow = moodButtons(journal.mood || '');
  return `<div class="page-heading"><div><span class="eyebrow">Daily reflection</span><h1>Daily journal</h1><p>A private page for thoughts, lessons and plans.</p></div><div class="save-indicator" id="save-indicator">${journal.updatedAt ? 'Saved on this device' : 'Draft autosaves as you type'}</div></div>
    <section class="card soft-lavender" style="margin-bottom:14px"><div class="form-grid"><label class="field"><span class="field-label">Entry date</span><input class="input" type="date" id="journal-date" value="${journalDate}" max="${todayKey()}"></label><div class="field"><span class="field-label">Mood</span>${moodRow}</div></div></section>
    <section class="card journal-layout">${JOURNAL_FIELDS.map(([key, label, hint]) => `<div class="journal-field"><label for="journal-${key}">${label}</label><small>${hint}</small><textarea class="textarea" id="journal-${key}" data-journal-field="${key}" placeholder="Start writing…">${escapeHtml(journal[key] || '')}</textarea></div>`).join('')}<div class="save-indicator" id="journal-save-status">Changes save automatically to this device.</div></section>
    <div class="section-title"><h2>Previous entries</h2><p>Most recent first</p></div><section class="card">${renderJournalHistory()}</section>`;
}
function renderJournalHistory() {
  const keys = Object.keys(appState.journal).sort().reverse().filter((key) => key !== journalDate && (textPreview(appState.journal[key]) || appState.journal[key].mood)).slice(0, 8);
  if (!keys.length) return '<div class="empty-state">No previous entries yet.</div>';
  return keys.map((key) => `<button class="entry-preview" style="width:100%;text-align:left;background:none;border:0;color:inherit" data-action="open-journal-date" data-date="${key}"><strong>${formatDate(key)} ${moodIcon(moodFor(key))}</strong><p>${escapeHtml(textPreview(appState.journal[key]) || 'Mood recorded')}</p></button>`).join('');
}

function renderTrack() {
  const tabs = TRACK_TABS.map(([id, label]) => `<button class="tab-button ${trackTab === id ? 'active' : ''}" data-action="track-tab" data-tab="${id}">${label}</button>`).join('');
  const panels = { studies: renderStudies, fitness: renderFitness, development: renderDevelopment, expenses: renderExpenses, moods: renderMoods };
  return `<div class="page-heading"><div><span class="eyebrow">Small steps add up</span><h1>Life tracker</h1><p>Log your studies, health, growth and daily spending.</p></div></div><div class="tab-row">${tabs}</div>${(panels[trackTab] || renderStudies)()}`;
}
function renderStudies() {
  const records = [...appState.studies].sort((a,b) => b.date.localeCompare(a.date));
  const total = totalStudyHours(records);
  const completed = records.filter((item) => item.completed).length;
  const weak = records.filter((item) => item.weak);
  return `<div class="grid three compact-two"><section class="card soft-lavender"><div class="stat-label">Total study time</div><div class="stat-value">${number(total)} h</div></section><section class="card soft-blue"><div class="stat-label">Logged sessions</div><div class="stat-value">${records.length}</div></section><section class="card soft-pink"><div class="stat-label">Completed topics</div><div class="stat-value">${completed}</div></section></div>
    <div class="grid two" style="margin-top:14px"><section class="card"><h3>Log a study session</h3><form data-form="study"><div class="form-grid"><label class="field"><span class="field-label">Date</span><input class="input" name="date" type="date" value="${todayKey()}" max="${todayKey()}" required></label><label class="field"><span class="field-label">Study area</span><select class="select" name="track">${TRACKS.map((track) => `<option>${escapeHtml(track)}</option>`).join('')}</select></label><label class="field wide"><span class="field-label">Topic / subject</span><input class="input" name="topic" maxlength="120" placeholder="e.g. Real Analysis – sequences" required></label><label class="field"><span class="field-label">Hours</span><input class="input" name="hours" type="number" min="0.1" max="24" step="0.1" placeholder="1.5" required></label><label class="field"><span class="field-label">Notes (optional)</span><input class="input" name="notes" maxlength="140" placeholder="What did you cover?"></label><label class="check-row"><input type="checkbox" name="completed"> Topic completed</label><label class="check-row"><input type="checkbox" name="weak"> Mark as weak topic</label></div><div class="form-actions"><button class="button primary" type="submit">Save session</button></div></form></section>
    <section class="card"><h3>Weak topics to revise</h3>${weak.length ? `<div class="record-list">${weak.slice(0,8).map((item) => `<div class="record"><div class="record-main"><strong>${escapeHtml(item.topic)}</strong><p>${escapeHtml(item.track)} · ${formatDate(item.date)}</p></div><button class="text-action" data-action="edit-study" data-id="${escapeHtml(item.id)}">Edit</button></div>`).join('')}</div>` : '<div class="empty-state">No weak topics marked yet. Mark topics while logging a session.</div>'}</section></div>
    <div class="section-title"><h2>Study history</h2><p>${records.length} records</p></div><section class="card">${records.length ? `<div class="record-list">${records.slice(0,30).map((item) => `<div class="record"><div class="record-main"><strong>${escapeHtml(item.topic)}</strong><p>${escapeHtml(item.track)} · ${formatDate(item.date)} · ${number(item.hours)} h${item.completed ? ' · completed' : ''}${item.weak ? ' · weak topic' : ''}</p>${item.notes ? `<p>${escapeHtml(item.notes)}</p>` : ''}</div><div class="record-actions"><button class="text-action" data-action="edit-study" data-id="${escapeHtml(item.id)}">Edit</button><button class="text-action delete" data-action="delete-record" data-kind="studies" data-id="${escapeHtml(item.id)}">Delete</button></div></div>`).join('')}</div>` : '<div class="empty-state">No study sessions logged yet.</div>'}</section>`;
}
function renderFitness() {
  const records = [...appState.fitness].sort((a,b) => b.date.localeCompare(a.date));
  const latest = records[0] || {};
  const averageSleep = records.filter((item) => item.sleep > 0);
  return `<div class="grid four compact-two"><section class="card soft-mint"><div class="stat-label">Latest steps</div><div class="stat-value">${latest.steps ? number(latest.steps,0) : '—'}</div></section><section class="card soft-blue"><div class="stat-label">Latest weight</div><div class="stat-value">${latest.weight ? `${number(latest.weight)} kg` : '—'}</div></section><section class="card soft-lavender"><div class="stat-label">Latest sleep</div><div class="stat-value">${latest.sleep ? `${number(latest.sleep)} h` : '—'}</div></section><section class="card soft-pink"><div class="stat-label">Activity logs</div><div class="stat-value">${records.length}</div></section></div>
    <div class="grid two" style="margin-top:14px"><section class="card"><h3>Log fitness and health</h3><form data-form="fitness"><div class="form-grid"><label class="field"><span class="field-label">Date</span><input class="input" type="date" name="date" value="${todayKey()}" max="${todayKey()}" required></label><label class="field"><span class="field-label">Steps</span><input class="input" type="number" name="steps" min="0" max="100000" placeholder="e.g. 4200"></label><label class="field"><span class="field-label">Activity</span><select class="select" name="activity"><option value="">No activity</option><option>Walking</option><option>Running</option><option>Cycling</option><option>Strength training</option><option>Yoga / Mobility</option><option>Trekking</option><option>Other</option></select></label><label class="field"><span class="field-label">Duration (minutes)</span><input class="input" type="number" name="minutes" min="0" max="1440" placeholder="30"></label><label class="field"><span class="field-label">Distance (km)</span><input class="input" type="number" name="distance" min="0" step="0.1" placeholder="Optional"></label><label class="field"><span class="field-label">Body weight (kg)</span><input class="input" type="number" name="weight" min="1" max="500" step="0.1" placeholder="Optional"></label><label class="field"><span class="field-label">Sleep (hours)</span><input class="input" type="number" name="sleep" min="0" max="24" step="0.1" placeholder="e.g. 7.5"></label><label class="field wide"><span class="field-label">Notes</span><input class="input" name="notes" maxlength="140" placeholder="How did it feel?"></label></div><div class="form-actions"><button class="button primary" type="submit">Save fitness log</button></div></form></section>
    <section class="card"><h3>Fitness snapshot</h3><p class="tiny">Calculated from records in this journal.</p><div class="review-metric"><strong>${number(sum(records, item => item.minutes),0)} min</strong><span>Total logged activity minutes</span></div><div class="review-metric" style="margin-top:9px"><strong>${number(sum(records, item => item.distance))} km</strong><span>Total logged distance</span></div><div class="review-metric" style="margin-top:9px"><strong>${averageSleep.length ? `${number(sum(averageSleep, item => item.sleep) / averageSleep.length)} h` : '—'}</strong><span>Average sleep across sleep logs</span></div></section></div>
    <div class="section-title"><h2>Fitness history</h2><p>${records.length} records</p></div><section class="card">${records.length ? `<div class="record-list">${records.slice(0,30).map((item) => `<div class="record"><div class="record-main"><strong>${escapeHtml(item.activity || 'Daily health log')}</strong><p>${formatDate(item.date)} · ${item.steps ? `${number(item.steps,0)} steps` : 'Steps not recorded'}${item.minutes ? ` · ${number(item.minutes,0)} min` : ''}${item.distance ? ` · ${number(item.distance)} km` : ''}</p><p>${[item.weight ? `${number(item.weight)} kg` : '', item.sleep ? `${number(item.sleep)} h sleep` : '', item.notes || ''].filter(Boolean).map(escapeHtml).join(' · ')}</p></div><button class="text-action delete" data-action="delete-record" data-kind="fitness" data-id="${escapeHtml(item.id)}">Delete</button></div>`).join('')}</div>` : '<div class="empty-state">No health or activity records yet.</div>'}</section>`;
}
function renderDevelopment() {
  const records = [...appState.development].sort((a,b) => b.date.localeCompare(a.date));
  const goals = records.filter((item) => item.type === 'goal');
  const pending = goals.filter((item) => !item.done);
  const counts = ['achievement','lesson','reflection','goal'].map((type) => [type, records.filter((item) => item.type === type).length]);
  return `<div class="grid four compact-two">${counts.map(([type,count]) => `<section class="card ${type === 'achievement' ? 'soft-cream' : type === 'lesson' ? 'soft-blue' : type === 'reflection' ? 'soft-pink' : 'soft-mint'}"><div class="stat-label">${type[0].toUpperCase()+type.slice(1)}s</div><div class="stat-value">${count}</div></section>`).join('')}</div>
    <div class="grid two" style="margin-top:14px"><section class="card"><h3>Add a personal note</h3><form data-form="development"><div class="form-grid"><label class="field"><span class="field-label">Type</span><select class="select" name="type"><option value="achievement">Achievement</option><option value="lesson">Lesson learned</option><option value="reflection">Reflection</option><option value="goal">Goal</option></select></label><label class="field"><span class="field-label">Date</span><input class="input" name="date" type="date" value="${todayKey()}" max="${todayKey()}" required></label><label class="field wide"><span class="field-label">Title</span><input class="input" name="title" maxlength="110" required placeholder="Give this note a title"></label><label class="field wide"><span class="field-label">Details</span><textarea class="textarea" name="details" maxlength="1200" placeholder="Write a few lines…"></textarea></label></div><div class="form-actions"><button class="button primary" type="submit">Save note</button></div></form></section>
    <section class="card"><h3>Goals still in progress</h3>${pending.length ? pending.map((item) => `<label class="goal-item"><input type="checkbox" data-dev-goal="${escapeHtml(item.id)}"><span><strong>${escapeHtml(item.title)}</strong><br><small class="muted">${formatDate(item.date)}</small></span></label>`).join('') : '<div class="empty-state">No pending personal goals.</div>'}</section></div>
    <div class="section-title"><h2>Personal development log</h2><p>${records.length} records</p></div><section class="card">${records.length ? `<div class="record-list">${records.slice(0,40).map((item) => `<div class="record"><div class="record-main"><strong>${escapeHtml(item.title)}</strong><p>${item.type[0].toUpperCase()+item.type.slice(1)} · ${formatDate(item.date)}${item.done ? ' · completed' : ''}</p>${item.details ? `<p>${escapeHtml(item.details)}</p>` : ''}</div><div class="record-actions">${item.type === 'goal' && !item.done ? `<button class="text-action" data-action="complete-dev-goal" data-id="${escapeHtml(item.id)}">Done</button>` : ''}<button class="text-action delete" data-action="delete-record" data-kind="development" data-id="${escapeHtml(item.id)}">Delete</button></div></div>`).join('')}</div>` : '<div class="empty-state">Save achievements, lessons, goals and reflections here.</div>'}</section>`;
}
function renderExpenses() {
  const now = new Date();
  const monthKey = dateKey(new Date(now.getFullYear(), now.getMonth(), 1)).slice(0,7);
  const records = [...appState.expenses].sort((a,b) => b.date.localeCompare(a.date));
  const monthly = records.filter((item) => item.date.startsWith(monthKey));
  const total = sum(monthly, item => item.amount);
  const categories = [...new Set(monthly.map(item => item.category))].sort();
  const categoryTotals = categories.map((category) => ({ category, amount: sum(monthly.filter(item => item.category === category), item => item.amount) })).sort((a,b) => b.amount-a.amount);
  const maxAmount = Math.max(1, ...categoryTotals.map(item => item.amount));
  return `<div class="grid two"><section class="card soft-cream"><div class="stat-label">Total spending · ${monthName(now)}</div><div class="stat-value">₹${number(total,2)}</div><div class="stat-label">${monthly.length} expense entries</div></section><section class="card"><h3>By category</h3>${categoryTotals.length ? categoryTotals.map((item) => `<div style="margin:9px 0"><div style="display:flex;justify-content:space-between;font-size:11px"><strong>${escapeHtml(item.category)}</strong><span>₹${number(item.amount,2)}</span></div><div class="progress-track"><div class="progress-fill" style="width:${item.amount/maxAmount*100}%"></div></div></div>`).join('') : '<div class="empty-state">Category totals will appear after you log expenses.</div>'}</section></div>
    <section class="card" style="margin-top:14px"><h3>Add an expense</h3><form data-form="expense"><div class="form-grid"><label class="field"><span class="field-label">Date</span><input class="input" type="date" name="date" value="${todayKey()}" max="${todayKey()}" required></label><label class="field"><span class="field-label">Amount (₹)</span><input class="input" type="number" name="amount" min="0.01" max="10000000" step="0.01" required placeholder="e.g. 120"></label><label class="field"><span class="field-label">Category</span><select class="select" name="category"><option>Food</option><option>Transport</option><option>Education</option><option>Shopping</option><option>Health</option><option>Bills</option><option>Travel</option><option>Entertainment</option><option>Other</option></select></label><label class="field"><span class="field-label">Note</span><input class="input" name="note" maxlength="100" placeholder="Optional description"></label></div><div class="form-actions"><button class="button primary" type="submit">Add expense</button></div></form></section>
    <div class="section-title"><h2>Expense history</h2><p>${records.length} records</p></div><section class="card">${records.length ? `<div class="record-list">${records.slice(0,50).map((item) => `<div class="record"><div class="record-main"><strong>${escapeHtml(item.category)} · ₹${number(item.amount,2)}</strong><p>${formatDate(item.date)}${item.note ? ` · ${escapeHtml(item.note)}` : ''}</p></div><button class="text-action delete" data-action="delete-record" data-kind="expenses" data-id="${escapeHtml(item.id)}">Delete</button></div>`).join('')}</div>` : '<div class="empty-state">No expenses logged yet.</div>'}</section>`;
}
function renderMoods() {
  const year = calendarCursor.getFullYear();
  const month = calendarCursor.getMonth();
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7;
  const count = Object.entries(appState.journal).filter(([key, item]) => key.startsWith(`${year}-${String(month+1).padStart(2,'0')}`) && item.mood).length;
  const stats = MOODS.map((mood) => ({ ...mood, count: Object.entries(appState.journal).filter(([key, item]) => key.startsWith(`${year}-${String(month+1).padStart(2,'0')}`) && item.mood === mood.name).length })).filter((item) => item.count).sort((a,b) => b.count-a.count);
  let cells = '<div class="calendar-head">Mon</div><div class="calendar-head">Tue</div><div class="calendar-head">Wed</div><div class="calendar-head">Thu</div><div class="calendar-head">Fri</div><div class="calendar-head">Sat</div><div class="calendar-head">Sun</div>';
  for (let i=0;i<offset;i++) cells += '<div class="calendar-day empty"></div>';
  for (let day=1;day<=days;day++) {
    const key = dateKey(new Date(year,month,day));
    const mood = moodFor(key);
    cells += `<button class="calendar-day ${key===todayKey()?'today':''}" data-action="open-journal-date" data-date="${key}" title="${mood ? escapeHtml(mood) : 'No mood logged'}" ${key > todayKey() ? 'disabled' : ''}><span class="day-number">${day}</span><span class="day-mood">${moodIcon(mood) || '·'}</span></button>`;
  }
  return `<section class="card"><div class="section-title" style="margin-top:0"><button class="icon-button" data-action="calendar-prev" aria-label="Previous month">‹</button><h2>${monthName(first)}</h2><button class="icon-button" data-action="calendar-next" aria-label="Next month">›</button></div><div class="month-calendar">${cells}</div><p class="tiny muted">Tap any date to open its journal entry. ${count} mood records this month.</p></section><div class="section-title"><h2>Mood patterns</h2><p>${count} recorded days</p></div><section class="card"><div class="mood-stats">${stats.length ? stats.map((item) => `<span class="mood-stat">${item.icon} ${item.name}: <strong>${item.count}</strong></span>`).join('') : '<span class="muted tiny">No moods recorded for this month.</span>'}</div></section>`;
}

function rangeForPeriod(period) {
  const now = new Date();
  if (period === 'month') return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: new Date(now.getFullYear(), now.getMonth()+1, 0), label: monthName(now) };
  const start = new Date(now);
  const day = (start.getDay()+6)%7;
  start.setDate(start.getDate()-day);
  const end = new Date(start); end.setDate(start.getDate()+6);
  return { start, end, label: `${formatDate(dateKey(start), {day:'numeric',month:'short'})} – ${formatDate(dateKey(end), {day:'numeric',month:'short',year:'numeric'})}` };
}
function renderReviews() {
  const range = rangeForPeriod(reviewPeriod);
  const filtered = (collection) => collection.filter((item) => within(item.date, range.start, range.end));
  const studies = filtered(appState.studies);
  const fitness = filtered(appState.fitness);
  const dev = filtered(appState.development);
  const goals = filtered(appState.goals);
  const journalDays = Object.entries(appState.journal).filter(([key, item]) => within(key, range.start, range.end) && item.mood);
  const moods = MOODS.map((mood) => ({ ...mood, count: journalDays.filter(([,item]) => item.mood === mood.name).length })).filter((item) => item.count).sort((a,b) => b.count-a.count);
  const studyDays = new Set(studies.map(item => item.date)).size;
  const activityDays = new Set(fitness.filter(item => item.activity || item.steps || item.minutes).map(item => item.date)).size;
  const completedGoals = goals.filter(item => item.done).length;
  const pendingDevGoals = appState.development.filter(item => item.type === 'goal' && !item.done && item.date <= dateKey(range.end));
  const weekLabel = reviewPeriod === 'week' ? 'This week' : 'This month';
  return `<div class="page-heading"><div><span class="eyebrow">Progress, not perfection</span><h1>Review your progress</h1><p>Only saved records are included in this review.</p></div></div>
    <div class="tab-row"><button class="tab-button ${reviewPeriod==='week'?'active':''}" data-action="review-period" data-period="week">Weekly</button><button class="tab-button ${reviewPeriod==='month'?'active':''}" data-action="review-period" data-period="month">Monthly</button><span class="muted tiny" style="align-self:center;margin-left:5px">${range.label}</span></div>
    <div class="grid two">
      <section class="card"><h3>Study consistency</h3><div class="review-grid"><div class="review-metric"><strong>${number(totalStudyHours(studies))} h</strong><span>Study time</span></div><div class="review-metric"><strong>${studyDays}</strong><span>Study days</span></div><div class="review-metric"><strong>${studies.length}</strong><span>Sessions</span></div><div class="review-metric"><strong>${studies.filter(item=>item.completed).length}</strong><span>Topics marked complete</span></div></div></section>
      <section class="card"><h3>Fitness consistency</h3><div class="review-grid"><div class="review-metric"><strong>${activityDays}</strong><span>Active / logged days</span></div><div class="review-metric"><strong>${number(sum(fitness,item=>item.minutes),0)} min</strong><span>Activity time</span></div><div class="review-metric"><strong>${number(sum(fitness,item=>item.steps),0)}</strong><span>Steps recorded</span></div><div class="review-metric"><strong>${number(sum(fitness,item=>item.distance))} km</strong><span>Distance recorded</span></div></div></section>
    </div>
    <div class="grid two" style="margin-top:14px">
      <section class="card"><h3>Goals and achievements</h3><div class="review-grid"><div class="review-metric"><strong>${completedGoals}/${goals.length}</strong><span>Daily goals completed</span></div><div class="review-metric"><strong>${dev.filter(item=>item.type==='achievement').length}</strong><span>Achievements saved</span></div><div class="review-metric"><strong>${dev.filter(item=>item.type==='lesson').length}</strong><span>Lessons saved</span></div><div class="review-metric"><strong>${dev.filter(item=>item.type==='reflection').length}</strong><span>Reflections saved</span></div></div><div class="section-title"><h2>Unfinished goals</h2><p>${goals.filter(item=>!item.done).length+pendingDevGoals.length}</p></div>${goals.filter(item=>!item.done).slice(0,6).map(item=>`<div class="check-row">○ ${escapeHtml(item.text)} <span class="muted">(${formatDate(item.date)})</span></div>`).join('')}${pendingDevGoals.slice(0,5).map(item=>`<div class="check-row">○ ${escapeHtml(item.title)}</div>`).join('')}${!goals.some(item=>!item.done)&&!pendingDevGoals.length?'<p class="tiny muted">No unfinished goals in this period.</p>':''}</section>
      <section class="card"><h3>Mood patterns</h3><div class="stat-value">${journalDays.length} <span class="stat-label">days with a mood</span></div>${moods.length ? `<div class="record-list">${moods.map(item=>`<div class="record"><div class="record-main"><strong>${item.icon} ${item.name}</strong><p>${item.count} day${item.count===1?'':'s'} · ${Math.round(item.count/journalDays.length*100)}%</p></div><span class="record-meta">${Math.round(item.count/journalDays.length*100)}%</span></div>`).join('')}</div>` : '<div class="empty-state">No mood data in this period yet.</div>'}<p class="tiny muted">${moods.length ? `Most recorded mood: ${moods[0].name}.` : 'Mood patterns appear after you log a mood in your journal.'}</p></section>
    </div>
    <div class="section-title"><h2>Spending summary</h2><p>${range.label}</p></div><section class="card"><div class="stat-value">₹${number(sum(filtered(appState.expenses), item=>item.amount),2)}</div><p class="tiny">Total expenses recorded during this period. This is a sum of saved expense entries.</p></section>`;
}

function renderSettings() {
  const protectedData = !!currentVault?.encrypted;
  return `<div class="page-heading"><div><span class="eyebrow">Your data, your device</span><h1>Settings and privacy</h1><p>Manage appearance, security and your journal backups.</p></div></div>
    <section class="card"><h3>Appearance</h3><div class="settings-row"><div><strong>Dark theme</strong><p>Switch to a low-light colour palette.</p></div><input class="switch" type="checkbox" id="dark-toggle" ${appState.settings.theme==='dark'?'checked':''} aria-label="Enable dark theme"></div></section>
    <section class="card" style="margin-top:14px"><h3>App lock</h3><div class="settings-row"><div><strong>${protectedData ? 'PIN protection is on' : 'PIN protection is off'}</strong><p>${protectedData ? 'Your saved database is encrypted using your PIN.' : 'Add a PIN to encrypt saved journal data on this device.'}</p></div><span class="mood-stat">${protectedData?'Protected':'Not enabled'}</span></div><div class="form-actions"><button class="button secondary" data-action="${protectedData?'change-pin':'enable-pin'}">${protectedData?'Change PIN':'Set up PIN lock'}</button>${protectedData?'<button class="button ghost" data-action="disable-pin">Remove PIN</button><button class="button ghost" data-action="lock-now">Lock now</button>':''}</div></section>
    <section class="card" style="margin-top:14px"><h3>Backup and restore</h3><p>Export a JSON copy of your journal, study logs, fitness records, goals and expenses. Store the backup somewhere safe.</p><div class="form-actions"><button class="button primary" data-action="export-data">Export JSON backup</button><button class="button secondary" data-action="import-data">Restore from JSON</button></div></section>
    <section class="card" style="margin-top:14px"><h3>Installation and offline use</h3><p>This PWA can be installed from Chrome after it has been served over HTTPS. Its app shell is cached for offline use; your records are stored locally in IndexedDB.</p><div class="form-actions"><button class="button ghost" data-action="show-install-help">Installation steps</button>${deferredInstallPrompt?'<button class="button primary" data-action="install-app">Install app</button>':''}</div><p class="tiny">Connection status: <strong>${navigator.onLine?'Online':'Offline'}</strong> · App version 1.0.0</p></section>
    <section class="card" style="margin-top:14px"><h3>Local data</h3><p>There is no account, analytics, advertising or cloud synchronisation. Data remains in this browser profile on this device. Clearing Chrome site data or uninstalling/resetting the browser profile can remove it, so export backups regularly.</p><div class="form-actions"><button class="button danger" data-action="clear-data">Delete all journal data</button></div></section>
    <p class="tiny muted" style="text-align:center;margin:20px 0">My Journal · Write · Track · Grow</p>`;
}

async function addGoal(text) {
  appState.goals.push({ id: uid(), date: todayKey(), text: text.trim(), done: false, createdAt: new Date().toISOString() });
  await persistNow(); render(); toast('Goal added.');
}
async function updateGoal(id, done) {
  const item = appState.goals.find((goal) => goal.id === id);
  if (item) { item.done = done; await persistNow(); render(); }
}
async function updateMood(mood) {
  const targetDate = currentView === 'journal' ? journalDate : todayKey();
  const item = getJournal(targetDate);
  item.mood = mood;
  item.updatedAt = new Date().toISOString();
  await persistNow();
  render();
  toast(`Mood saved for ${formatDate(targetDate)}.`);
}
async function handleFormSubmit(form) {
  const data = new FormData(form);
  const kind = form.dataset.form;
  if (kind === 'goal') {
    const text = String(data.get('text') || '').trim();
    if (text) await addGoal(text);
  } else if (kind === 'study') {
    const topic = String(data.get('topic') || '').trim();
    appState.studies.push({ id: uid(), date: data.get('date'), track: data.get('track'), topic, hours: Number(data.get('hours')), notes: String(data.get('notes') || '').trim(), completed: data.get('completed') === 'on', weak: data.get('weak') === 'on' });
    await persistNow(); render(); toast('Study session saved.');
  } else if (kind === 'fitness') {
    const item = { id: uid(), date: data.get('date'), steps: Number(data.get('steps') || 0), activity: String(data.get('activity') || ''), minutes: Number(data.get('minutes') || 0), distance: Number(data.get('distance') || 0), weight: Number(data.get('weight') || 0), sleep: Number(data.get('sleep') || 0), notes: String(data.get('notes') || '').trim() };
    appState.fitness.push(item); await persistNow(); render(); toast('Fitness log saved.');
  } else if (kind === 'development') {
    appState.development.push({ id: uid(), type: data.get('type'), date: data.get('date'), title: String(data.get('title') || '').trim(), details: String(data.get('details') || '').trim(), done: false });
    await persistNow(); render(); toast('Personal note saved.');
  } else if (kind === 'expense') {
    appState.expenses.push({ id: uid(), date: data.get('date'), amount: Number(data.get('amount')), category: data.get('category'), note: String(data.get('note') || '').trim() });
    await persistNow(); render(); toast('Expense saved.');
  }
}

function showStudyEditor(id) {
  const item = appState.studies.find(record => record.id === id);
  if (!item) return;
  openModal('Edit study record', `<form data-modal-form="study-edit"><label class="field"><span class="field-label">Topic</span><input class="input" name="topic" value="${escapeHtml(item.topic)}" required></label><label class="field" style="margin-top:10px"><span class="field-label">Study area</span><select class="select" name="track">${TRACKS.map(track=>`<option ${item.track===track?'selected':''}>${escapeHtml(track)}</option>`).join('')}</select></label><label class="field" style="margin-top:10px"><span class="field-label">Hours</span><input class="input" type="number" name="hours" min="0.1" max="24" step="0.1" value="${Number(item.hours)}" required></label><label class="field" style="margin-top:10px"><span class="field-label">Notes</span><input class="input" name="notes" value="${escapeHtml(item.notes||'')}"></label><label class="check-row"><input type="checkbox" name="completed" ${item.completed?'checked':''}> Topic completed</label><label class="check-row"><input type="checkbox" name="weak" ${item.weak?'checked':''}> Weak topic</label><p class="form-error" data-modal-error></p><div class="form-actions"><button class="button primary" type="submit">Save changes</button></div></form>`, async (data) => {
    item.topic = String(data.get('topic')||'').trim(); item.track=data.get('track'); item.hours=Number(data.get('hours')); item.notes=String(data.get('notes')||''); item.completed=data.get('completed')==='on'; item.weak=data.get('weak')==='on';
    await persistNow(); closeModal(); render(); toast('Study record updated.');
  });
}
async function deleteRecord(kind, id) {
  if (!Array.isArray(appState[kind])) return;
  appState[kind] = appState[kind].filter(item => item.id !== id);
  await persistNow(); render(); toast('Record deleted.');
}
function showInstallHelp() {
  openModal('Install on Android', `<ol class="install-list"><li>Host this project on a secure HTTPS address. GitHub Pages is one option; a local development server on <code>localhost</code> is suitable for testing on the same computer, not for installing from your phone unless the phone can reach it securely.</li><li>On your OnePlus Nord 3, open the HTTPS address in Google Chrome.</li><li>Open Chrome's menu and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>. The wording can vary by Chrome version.</li><li>Confirm the install. Check that the My Journal icon appears on your home screen.</li><li>Tap the icon. It should open in standalone app mode without the usual browser address bar.</li><li>Open the app once while online so all files cache, then turn on Airplane mode and reopen it to test offline use.</li><li>Use Settings → Export JSON backup regularly. Use Restore from JSON to import a backup.</li></ol><p class="tiny muted">Service workers and installability require HTTPS or localhost. Opening index.html directly from Downloads is not sufficient.</p>`);
}

async function exportBackup() {
  await persistNow();
  const backup = { app: 'My Journal', schemaVersion: 1, exportedAt: new Date().toISOString(), data: JSON.parse(JSON.stringify(appState)) };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `my-journal-backup-${todayKey()}.json`;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('JSON backup exported.');
}
function validateBackup(parsed) {
  if (!parsed || typeof parsed !== 'object') throw new Error('This file is not a valid backup.');
  const data = parsed.data || parsed;
  if (!data || typeof data !== 'object' || !data.journal || typeof data.journal !== 'object') throw new Error('Backup is missing journal data.');
  return normalizeState(data);
}
function restoreBackupFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => toast('Could not read the selected file.');
  reader.onload = () => {
    try {
      const restored = validateBackup(JSON.parse(String(reader.result)));
      openModal('Restore this backup?', `<p>This will replace the journal currently stored on this device with the backup contents.</p><p class="tiny muted">Restore date: ${new Date().toLocaleString()}</p><p class="form-error" data-modal-error></p><div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="button" data-action="confirm-restore">Replace and restore</button></div>`);
      const button = $('[data-action="confirm-restore"]');
      button.addEventListener('click', async () => {
        try { appState = restored; await persistNow(); closeModal(); render(); toast('Backup restored.'); }
        catch (error) { const errorEl = $('[data-modal-error]'); if(errorEl) errorEl.textContent = error.message; }
      });
    } catch (error) { toast(error.message || 'Invalid backup file.'); }
  };
  reader.readAsText(file);
}

async function enablePin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveEncryptionKey(pin, salt);
  const record = await encryptedRecord(appState, key, salt);
  await vaultPut(record);
  activeKey = key;
  currentVault = { ...record, key: VAULT_KEY };
  toast('PIN lock enabled. Journal data is now encrypted.');
  render();
}
function pinSetupModal() {
  openModal(currentVault?.encrypted ? 'Change your PIN' : 'Set up a PIN', `<form><label class="field"><span class="field-label">New PIN (4–12 digits)</span><input class="input" name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,12}" minlength="4" maxlength="12" required></label><label class="field" style="margin-top:10px"><span class="field-label">Confirm PIN</span><input class="input" name="confirm" type="password" inputmode="numeric" pattern="[0-9]{4,12}" minlength="4" maxlength="12" required></label><p class="form-error" data-modal-error></p><div class="form-actions"><button class="button primary" type="submit">Save PIN</button></div></form>`, async (data) => {
    const pin = String(data.get('pin') || ''); const confirm = String(data.get('confirm') || '');
    if (!/^\d{4,12}$/.test(pin)) throw new Error('Use 4 to 12 digits.');
    if (pin !== confirm) throw new Error('The PINs do not match.');
    if (!crypto.subtle) throw new Error('Secure encryption is unavailable. Open the app over HTTPS.');
    await enablePin(pin); closeModal();
  });
}
async function disablePin() {
  await vaultPut({ key: VAULT_KEY, encrypted: false, data: JSON.parse(JSON.stringify(appState)), updatedAt: new Date().toISOString() });
  activeKey = null; currentVault = { key: VAULT_KEY, encrypted: false };
  toast('PIN protection removed. Data is stored locally without encryption.'); render();
}
async function lockNow() {
  clearTimeout(persistTimer);
  try { await persistNow(); }
  catch (error) { toast(`Could not save before locking: ${error.message || 'storage error'}`); return; }
  appState = null; activeKey = null;
  showPinScreen();
}
async function clearAllData() {
  appState = defaultState();
  if (currentVault?.encrypted) {
    await persistNow();
  } else {
    await vaultPut({ key: VAULT_KEY, encrypted: false, data: appState, updatedAt: new Date().toISOString() });
  }
  toast('All journal data deleted.'); render();
}

function updateNetworkStatus() {
  const online = navigator.onLine;
  const offlineBanner = $('#offline-ready-banner');
  if (offlineBanner) offlineBanner.hidden = online;
  const chip = $('#network-status');
  if (chip) { chip.classList.toggle('offline', !online); chip.querySelector('span').textContent = online ? 'Offline-ready' : 'Offline'; }
  const side = $('#side-status'); if (side) side.textContent = online ? 'Local and private' : 'Offline mode';
}
function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (shouldReloadOnControllerChange) window.location.reload();
  });
  navigator.serviceWorker.register('./service-worker.js').then((registration) => {
    updateRegistration = registration;
    if (registration.waiting && navigator.serviceWorker.controller) $('#update-banner').hidden = false;
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) $('#update-banner').hidden = false;
      });
    });
    window.addEventListener('online', () => registration.update().catch(() => {}));
  }).catch(() => { /* App remains usable online; offline caching is unavailable on unsupported hosting. */ });
}

async function startup() {
  try {
    if (!('indexedDB' in window)) throw new Error('This browser does not support IndexedDB.');
    db = await openDatabase();
    currentVault = await vaultGet();
    if (!currentVault) {
      appState = defaultState();
      await vaultPut({ key: VAULT_KEY, encrypted: false, data: appState, updatedAt: new Date().toISOString() });
      currentVault = { key: VAULT_KEY, encrypted: false };
      showApp();
    } else if (currentVault.encrypted) {
      showPinScreen();
    } else {
      appState = normalizeState(currentVault.data || defaultState());
      showApp();
    }
    setupServiceWorker();
  } catch (error) {
    $('#loading-screen').innerHTML = `<div class="gate-card"><h1>Unable to open My Journal</h1><p>${escapeHtml(error.message || 'Local storage could not be opened.')}</p><p class="tiny">Open the app in a browser that supports IndexedDB and secure PWA storage.</p></div>`;
  }
}

// Global event delegation keeps the application shell small and fully offline.
document.addEventListener('click', async (event) => {
  const viewButton = event.target.closest('[data-view]');
  if (viewButton) { setView(viewButton.dataset.view); return; }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  try {
    if (action === 'close-modal') closeModal();
    else if (action === 'set-mood') await updateMood(button.dataset.mood);
    else if (action === 'open-track') { trackTab=button.dataset.tab || 'studies'; setView('track'); }
    else if (action === 'track-tab') { trackTab=button.dataset.tab; render(); }
    else if (action === 'open-journal-date') { journalDate=button.dataset.date; setView('journal'); }
    else if (action === 'calendar-prev') { calendarCursor=new Date(calendarCursor.getFullYear(),calendarCursor.getMonth()-1,1); render(); }
    else if (action === 'calendar-next') { calendarCursor=new Date(calendarCursor.getFullYear(),calendarCursor.getMonth()+1,1); render(); }
    else if (action === 'review-period') { reviewPeriod=button.dataset.period; render(); }
    else if (action === 'edit-study') showStudyEditor(button.dataset.id);
    else if (action === 'delete-record') {
      const kind=button.dataset.kind, id=button.dataset.id;
      openModal('Delete this record?', '<p>This record will be permanently removed from this device.</p><div class="form-actions"><button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button danger" type="button" data-action="confirm-delete" data-kind="'+escapeHtml(kind)+'" data-id="'+escapeHtml(id)+'">Delete record</button></div>');
    }
    else if (action === 'confirm-delete') { await deleteRecord(button.dataset.kind,button.dataset.id); closeModal(); }
    else if (action === 'complete-dev-goal') { const item=appState.development.find(x=>x.id===button.dataset.id); if(item){item.done=true;await persistNow();render();toast('Goal completed.');} }
    else if (action === 'enable-pin' || action === 'change-pin') pinSetupModal();
    else if (action === 'disable-pin') openModal('Remove PIN protection?', '<p>Your database will be saved locally without encryption. Anyone with access to this browser profile may be able to read it.</p><div class="form-actions"><button class="button ghost" data-action="close-modal" type="button">Cancel</button><button class="button danger" data-action="confirm-disable-pin" type="button">Remove PIN</button></div>');
    else if (action === 'confirm-disable-pin') { await disablePin(); closeModal(); }
    else if (action === 'lock-now') await lockNow();
    else if (action === 'export-data') await exportBackup();
    else if (action === 'import-data') $('#restore-file').click();
    else if (action === 'show-install-help') showInstallHelp();
    else if (action === 'install-app') {
      if (deferredInstallPrompt) { deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice; deferredInstallPrompt=null; render(); }
    }
    else if (action === 'clear-data') openModal('Delete all journal data?', '<p class="danger-note">This permanently deletes all saved journal entries, study logs, fitness records, goals, development notes and expenses on this device.</p><div class="form-actions"><button class="button ghost" data-action="close-modal" type="button">Keep my data</button><button class="button danger" data-action="confirm-clear-data" type="button">Delete everything</button></div>');
    else if (action === 'confirm-clear-data') { await clearAllData(); closeModal(); }
  } catch (error) { toast(error.message || 'Action could not be completed.'); }
});

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  const button = $('button[type="submit"]', form);
  if (button) button.disabled = true;
  try { await handleFormSubmit(form); }
  catch (error) { toast(error.message || 'Could not save this entry.'); }
  finally { if (button && button.isConnected) button.disabled = false; }
});

document.addEventListener('change', async (event) => {
  const target = event.target;
  if (target.id === 'journal-date') {
    journalDate = target.value || todayKey();
    render();
  } else if (target.matches('[data-goal-id]')) {
    try { await updateGoal(target.dataset.goalId, target.checked); } catch(error) { toast(error.message); }
  } else if (target.matches('[data-dev-goal]')) {
    const item = appState.development.find(record => record.id === target.dataset.devGoal);
    if (item) { item.done = target.checked; await persistNow(); render(); }
  } else if (target.id === 'dark-toggle') {
    appState.settings.theme = target.checked ? 'dark' : 'light'; setTheme(appState.settings.theme); await persistNow();
  }
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (target.matches('[data-journal-field]')) {
    const journal = getJournal(journalDate);
    journal[target.dataset.journalField] = target.value;
    journal.updatedAt = new Date().toISOString();
    const status = $('#journal-save-status');
    if (status) status.textContent = 'Saving…';
    clearTimeout(persistTimer);
    persistTimer = setTimeout(async () => {
      try {
        await persistNow();
        const currentStatus = $('#journal-save-status');
        if (currentStatus) currentStatus.textContent = `Saved at ${new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}`;
      } catch (error) { if(status) status.textContent='Save failed. Keep this page open and retry.'; }
    }, 260);
  }
});

$('#pin-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const pin = $('#pin-input').value;
  if (!/^\d{4,12}$/.test(pin)) { $('#pin-error').textContent='Enter your 4–12 digit PIN.'; return; }
  try {
    const unlocked = await decryptRecord(currentVault, pin);
    appState = unlocked.data; activeKey = unlocked.key;
    currentVault.salt = bytesToBase64(unlocked.salt);
    showApp();
  } catch (_) {
    $('#pin-error').textContent = 'Incorrect PIN. Your encrypted data has not been changed.';
    $('#pin-input').value = '';
    $('#pin-input').focus();
  }
});

$('#restore-file').addEventListener('change', (event) => {
  const file = event.target.files && event.target.files[0];
  restoreBackupFile(file);
  event.target.value = '';
});
$('#theme-toggle').addEventListener('click', async () => {
  if (!appState) return;
  appState.settings.theme = appState.settings.theme === 'dark' ? 'light' : 'dark';
  setTheme(appState.settings.theme); await persistNow();
  if (currentView === 'settings') render();
});
$('#apply-update').addEventListener('click', () => {
  if (updateRegistration?.waiting) {
    shouldReloadOnControllerChange = true;
    updateRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
});
window.addEventListener('online', updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault(); deferredInstallPrompt = event;
  if (currentView === 'settings') render();
});
window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; toast('My Journal has been installed.'); });
window.addEventListener('pagehide', () => { if (appState) persistNow().catch(() => {}); });

startup();
