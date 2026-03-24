const { ipcRenderer, shell } = require('electron');
const remote = require('@electron/remote');

// ── Parse query params (for impersonate windows) ────────────────────────
const urlParams = new URLSearchParams(window.location.search);
const impersonateUser = urlParams.get('impersonate');
const parentUser = urlParams.get('parent');

// ── State ───────────────────────────────────────────────────────────────
let currentUser = null;
let currentSite = null;
let allPages = [];
let elementorMap = {};  // pageId -> boolean from OA plugin
let progressInterval = null;
let globalProgressScreenInterval = null;
let progressInterpolationInterval = null;
let progressInterpolationState = null;
let currentScreenshotDataUrl = null;

// ── Window controls ─────────────────────────────────────────────────────
const win = remote.getCurrentWindow();
document.getElementById('btn-minimize')?.addEventListener('click', () => win.minimize());
document.getElementById('btn-maximize')?.addEventListener('click', () => {
  win.isMaximized() ? win.unmaximize() : win.maximize();
});
document.getElementById('btn-close')?.addEventListener('click', () => win.close());

// ── Screen management ───────────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const el = document.getElementById(`screen-${id}`);
  if (el) el.classList.add('active');

  if (id !== 'dashboard' && progressInterval) {
    clearInterval(progressInterval);
    progressInterval = null;
  }

  // Start/stop global progress screen polling
  if (id === 'global-progress') {
    startGlobalProgressScreenPolling();
  } else {
    if (globalProgressScreenInterval) { clearInterval(globalProgressScreenInterval); globalProgressScreenInterval = null; }
    stopProgressInterpolation();
  }
}

// ── Toast ───────────────────────────────────────────────────────────────
function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type} show`;
  setTimeout(() => toast.classList.remove('show'), 3000);
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str || '';
  return div.innerHTML;
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString('nl-NL', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
}

// ═════════════════════════════════════════════════════════════════════════
//  IMPERSONATE MODE
// ═════════════════════════════════════════════════════════════════════════
if (impersonateUser) {
  document.body.classList.add('impersonating');
  document.getElementById('impersonate-banner').style.display = 'flex';
  document.getElementById('impersonate-name').textContent = impersonateUser;
  document.getElementById('titlebar-title').textContent = `OA DASHBOARD — Bekijkt: ${impersonateUser}`;
  currentUser = { username: impersonateUser, role: 'user', displayName: impersonateUser };
  initSitesScreen();
  showScreen('sites');

  // Fetch actual display name and update UI
  ipcRenderer.invoke('users:getAll').then(allUsers => {
    const found = allUsers.find(u => u.username === impersonateUser);
    if (found && found.displayName) {
      currentUser.displayName = found.displayName;
      document.getElementById('impersonate-name').textContent = found.displayName;
      document.getElementById('titlebar-title').textContent = `OA DASHBOARD — Bekijkt: ${found.displayName}`;
      const welcomeEl = document.getElementById('sites-welcome');
      if (welcomeEl) welcomeEl.textContent = `Welkom, ${found.displayName}`;
    }
  }).catch(() => {});
}

// ═════════════════════════════════════════════════════════════════════════
//  LOGIN
// ═════════════════════════════════════════════════════════════════════════
async function initLogin() {
  const remembered = await ipcRenderer.invoke('auth:getRemembered');
  if (remembered) {
    document.getElementById('login-username').value = remembered;
    document.getElementById('login-remember').checked = true;
  }
}

document.getElementById('btn-login')?.addEventListener('click', doLogin);
document.getElementById('login-password')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doLogin();
});
document.getElementById('login-username')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('login-password').focus();
});

async function doLogin() {
  const username = document.getElementById('login-username').value.trim();
  const password = document.getElementById('login-password').value;
  const remember = document.getElementById('login-remember').checked;
  const errorEl = document.getElementById('login-error');

  if (!username || !password) { errorEl.textContent = 'Vul alle velden in'; return; }
  errorEl.textContent = '';
  const result = await ipcRenderer.invoke('auth:login', username, password);
  if (!result.success) { errorEl.textContent = result.error; return; }

  await ipcRenderer.invoke('auth:setRemembered', remember ? username : null);
  currentUser = result.user;

  if (currentUser.mustChangePassword) {
    showScreen('change-password');
  } else {
    initSitesScreen();
    showScreen('sites');
  }
}

// ═════════════════════════════════════════════════════════════════════════
//  FORCE PASSWORD CHANGE
// ═════════════════════════════════════════════════════════════════════════
document.getElementById('btn-force-pw')?.addEventListener('click', async () => {
  const newPw = document.getElementById('force-pw-new').value;
  const confirmPw = document.getElementById('force-pw-confirm').value;
  const errorEl = document.getElementById('force-pw-error');

  if (!newPw || newPw.length < 4) { errorEl.textContent = 'Wachtwoord moet minimaal 4 tekens zijn'; return; }
  if (newPw !== confirmPw) { errorEl.textContent = 'Wachtwoorden komen niet overeen'; return; }
  if (newPw === 'admin') { errorEl.textContent = 'Kies een ander wachtwoord dan "admin"'; return; }

  const result = await ipcRenderer.invoke('users:changePassword', currentUser.username, newPw);
  if (!result.success) { errorEl.textContent = result.error; return; }

  currentUser.mustChangePassword = false;
  showToast('Wachtwoord gewijzigd');
  initSitesScreen();
  showScreen('sites');
});

// ═════════════════════════════════════════════════════════════════════════
//  SITES SCREEN
// ═════════════════════════════════════════════════════════════════════════
function initSitesScreen() {
  const usersBtn = document.getElementById('btn-users-open');
  if (usersBtn) {
    usersBtn.style.display = (currentUser.role === 'admin' || currentUser.role === 'staff') ? 'flex' : 'none';
  }
  if (impersonateUser) {
    document.getElementById('btn-settings-open').style.display = 'none';
    if (usersBtn) usersBtn.style.display = 'none';
    document.getElementById('btn-logout').style.display = 'none';
  }

  // Show display name greeting (not login username)
  const welcomeEl = document.getElementById('sites-welcome');
  if (welcomeEl && currentUser) {
    const name = currentUser.displayName && currentUser.displayName !== currentUser.username
      ? currentUser.displayName
      : currentUser.username;
    welcomeEl.textContent = `Welkom, ${name}`;
  }

  loadSites();
}

async function loadSites() {
  const sites = await ipcRenderer.invoke('sites:get', currentUser.username);
  renderSites(sites);
}

function renderSites(sites) {
  const grid = document.getElementById('sites-grid');
  grid.innerHTML = '';

  sites.forEach(site => {
    const card = document.createElement('div');
    card.className = 'site-card';
    card.innerHTML = `
      <button class="site-card-remove" data-id="${site.id}" title="Verwijderen">&#10005;</button>
      <div class="site-card-header">
        <span class="site-card-name">${escapeHtml(site.name)}</span>
        <div class="site-card-status checking"></div>
      </div>
      <div class="site-card-url">${escapeHtml(site.url)}</div>
    `;
    card.addEventListener('click', (e) => {
      if (e.target.closest('.site-card-remove')) return;
      currentSite = site;
      openDashboard(site);
    });
    card.querySelector('.site-card-remove').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`"${site.name}" verwijderen?`)) return;
      await ipcRenderer.invoke('sites:remove', currentUser.username, site.id);
      loadSites();
      showToast('Site verwijderd');
    });
    grid.appendChild(card);
    checkSiteStatus(site.url, card.querySelector('.site-card-status'));
  });

  const addCard = document.createElement('div');
  addCard.className = 'site-card site-card-add';
  addCard.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>Site toevoegen`;
  addCard.addEventListener('click', () => {
    document.getElementById('modal-add-site').classList.add('show');
    document.getElementById('add-site-name').value = '';
    document.getElementById('add-site-url').value = '';
    document.getElementById('add-site-key').value = '';
    document.getElementById('add-site-error').textContent = '';
    document.getElementById('add-site-name').focus();
  });
  grid.appendChild(addCard);
}

async function checkSiteStatus(url, dot) {
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${url}/wp-json/wp/v2/types`, { signal: controller.signal });
    dot.className = 'site-card-status ' + (res.ok ? 'online' : 'offline');
  } catch { dot.className = 'site-card-status offline'; }
}


// ── Global Progress Screen ──────────────────────────────────────────────
document.getElementById('btn-progress-open')?.addEventListener('click', () => {
  document.getElementById('global-progress-content').innerHTML =
    '<div class="loading"><div class="spinner"></div>Laden...</div>';
  showScreen('global-progress');
});

document.getElementById('btn-global-progress-back')?.addEventListener('click', () => {
  if (progressInterpolationInterval) { clearInterval(progressInterpolationInterval); progressInterpolationInterval = null; }
  showScreen('sites');
});

function startGlobalProgressScreenPolling() {
  refreshGlobalProgressPage();
  if (globalProgressScreenInterval) clearInterval(globalProgressScreenInterval);
  globalProgressScreenInterval = setInterval(refreshGlobalProgressPage, 3000);
}

async function refreshGlobalProgressPage() {
  if (!currentUser) return;
  // Self-heal: if the progress screen is visible but the poll loop dropped, restart it
  const screenVisible = document.getElementById('screen-global-progress')?.classList.contains('active');
  if (screenVisible && !globalProgressScreenInterval) {
    globalProgressScreenInterval = setInterval(refreshGlobalProgressPage, 3000);
  }
  const sites = await ipcRenderer.invoke('sites:get', currentUser.username);

  if (sites.length === 0) {
    renderGlobalProgressPageIdle('Geen sites geconfigureerd');
    return;
  }

  const results = await Promise.all(sites.map(async site => {
    try {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 5000);
      const res = await fetch(`${site.url}/wp-json/oa/v1/progress`, {
        headers: { 'X-OA-Key': site.apiKey },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      return { site, data: await res.json() };
    } catch {
      return { site, data: null };
    }
  }));

  const active = results.find(r => r.data && r.data.active === true);
  const justFinished = !active && results.find(r => r.data && r.data.percentage === 100);
  if (active) {
    renderGlobalProgressPageActive(active.site, active.data);
  } else if (justFinished) {
    stopProgressInterpolation();
    updateProgressRingDisplay(100, 0);
    setTimeout(() => renderGlobalProgressPageIdle(), 2000);
  } else {
    renderGlobalProgressPageIdle();
  }
}

function stopProgressInterpolation() {
  if (progressInterpolationInterval) {
    clearInterval(progressInterpolationInterval);
    progressInterpolationInterval = null;
  }
  progressInterpolationState = null;
}

function formatRemaining(seconds) {
  if (seconds <= 0) return '';
  if (seconds < 60) return `~${Math.ceil(seconds)}s resterend`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return s > 0 ? `~${m}m ${s}s resterend` : `~${m}m resterend`;
}

function updateProgressRingDisplay(pct, remaining) {
  const circumference = 2 * Math.PI * 95;
  const offset = circumference - (pct / 100) * circumference;
  const ringFill = document.getElementById('gp-ring-fill');
  const ringValue = document.getElementById('gp-ring-value');
  const timeEl = document.getElementById('gp-time-remaining');
  if (ringFill) ringFill.setAttribute('stroke-dashoffset', offset);
  if (ringValue) ringValue.textContent = pct + '%';
  if (timeEl) {
    const label = formatRemaining(remaining);
    timeEl.textContent = label;
    timeEl.style.display = label ? '' : 'none';
  }
}

function startProgressInterpolation() {
  // Only clear the interval — do NOT null progressInterpolationState here.
  // stopProgressInterpolation() nulls the state; calling it here would
  // wipe the state that renderGlobalProgressPageActive just set.
  if (progressInterpolationInterval) {
    clearInterval(progressInterpolationInterval);
    progressInterpolationInterval = null;
  }
  progressInterpolationInterval = setInterval(() => {
    const s = progressInterpolationState;
    if (!s) return;
    const elapsed = (Date.now() - s.receivedAt) / 1000;
    const interpolated = s.estimatedSeconds > 0
      ? s.receivedPercentage + (elapsed / s.estimatedSeconds) * (95 - s.receivedPercentage)
      : s.receivedPercentage;
    const pct = Math.min(95, Math.round(interpolated));
    const remaining = Math.max(0, s.estimatedSeconds - elapsed);
    updateProgressRingDisplay(pct, remaining);
  }, 1000);
}

function renderGlobalProgressPageIdle(msg) {
  stopProgressInterpolation();
  const el = document.getElementById('global-progress-content');
  if (!el) return;
  el.innerHTML = `
    <div class="progress-idle-full">
      <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
        <circle cx="12" cy="12" r="10"></circle>
        <line x1="12" y1="8" x2="12" y2="12"></line>
        <line x1="12" y1="16" x2="12.01" y2="16"></line>
      </svg>
      <h3>${escapeHtml(msg || 'Claude is niet bezig')}</h3>
      <p>Er wordt momenteel op geen enkele site gewerkt</p>
    </div>`;
}

function renderGlobalProgressPageActive(site, data) {
  const el = document.getElementById('global-progress-content');
  if (!el) return;

  const receivedPercentage = typeof data.percentage === 'number' ? data.percentage : (data.progress || 0);
  const currentTask = data.current_task || data.currentTask || '';
  const steps = data.steps || [];
  const estimatedSeconds = data.estimated_seconds || (data.estimated_minutes ? data.estimated_minutes * 60 : 0);

  // Reset interpolation state with values from this API response
  progressInterpolationState = {
    receivedAt: Date.now(),
    receivedPercentage,
    estimatedSeconds,
  };

  const circumference = 2 * Math.PI * 95;
  const offset = circumference - (receivedPercentage / 100) * circumference;
  const initialTimeLabel = formatRemaining(estimatedSeconds);

  // Only re-render DOM structure when site changes or first render
  const existingSiteLabel = document.getElementById('gp-site-label');
  if (!existingSiteLabel || existingSiteLabel.textContent !== site.name) {
    el.innerHTML = `
      <div class="gp-screen-active">
        <div class="gp-screen-site-label" id="gp-site-label">${escapeHtml(site.name)}</div>
        <div class="progress-hero">
          <div class="progress-ring-large active">
            <svg width="220" height="220" viewBox="0 0 220 220">
              <circle class="progress-ring-bg" cx="110" cy="110" r="95"></circle>
              <circle id="gp-ring-fill" class="progress-ring-fill" cx="110" cy="110" r="95"
                stroke-dasharray="597" stroke-dashoffset="${offset}"></circle>
            </svg>
            <div class="progress-ring-text">
              <div class="value" id="gp-ring-value">${receivedPercentage}%</div>
              <div class="label" style="color:var(--primary-light)">Bezig...</div>
            </div>
          </div>
          <div class="progress-time-remaining" id="gp-time-remaining" style="${initialTimeLabel ? '' : 'display:none'}">${initialTimeLabel}</div>
          ${currentTask ? `<div class="progress-current-task" id="gp-current-task">${escapeHtml(currentTask)}</div>` : '<div class="progress-current-task" id="gp-current-task"></div>'}
        </div>
        ${steps.length > 0 ? `
          <div class="progress-steps-card">
            <h3>Stappen</h3>
            <div class="progress-steps-list">
              ${steps.map(step => {
                const status = step.status || (step.completed ? 'completed' : 'pending');
                const isDone = status === 'completed' || status === 'done';
                const isCurrent = status === 'current' || status === 'in_progress';
                return `<div class="step-item ${isCurrent ? 'current' : isDone ? 'completed' : 'pending'}">
                  <div class="step-icon ${isDone ? 'done' : isCurrent ? 'current' : 'pending'}">${isDone ? '&#10003;' : '&#9679;'}</div>
                  <span class="step-label">${escapeHtml(step.label || step.name || step.title || '')}</span>
                </div>`;
              }).join('')}
            </div>
          </div>` : ''}
      </div>`;
    startProgressInterpolation();
  } else {
    // DOM already exists — just update task text and reset interpolation counter
    const taskEl = document.getElementById('gp-current-task');
    if (taskEl && currentTask) taskEl.textContent = currentTask;
    updateProgressRingDisplay(receivedPercentage, estimatedSeconds);
    // Restart interpolation from new baseline
    startProgressInterpolation();
  }
}

// ── Add Site Modal ──────────────────────────────────────────────────────
document.getElementById('modal-add-site-close')?.addEventListener('click', () => document.getElementById('modal-add-site').classList.remove('show'));
document.getElementById('modal-add-site-cancel')?.addEventListener('click', () => document.getElementById('modal-add-site').classList.remove('show'));

document.getElementById('btn-add-site-save')?.addEventListener('click', async () => {
  const name = document.getElementById('add-site-name').value.trim();
  let url = document.getElementById('add-site-url').value.trim().replace(/\/+$/, '');
  const apiKey = document.getElementById('add-site-key').value.trim();
  const errorEl = document.getElementById('add-site-error');

  if (!name || !url || !apiKey) { errorEl.textContent = 'Vul alle velden in'; return; }
  if (!url.startsWith('http')) url = 'https://' + url;

  const result = await ipcRenderer.invoke('sites:add', currentUser.username, { name, url, apiKey });
  if (!result.success) { errorEl.textContent = result.error; return; }

  document.getElementById('modal-add-site').classList.remove('show');
  loadSites();
  showToast('Site toegevoegd');
});

// ── Logout ──────────────────────────────────────────────────────────────
document.getElementById('btn-logout')?.addEventListener('click', () => {
  currentUser = null;
  currentSite = null;
  document.getElementById('login-password').value = '';
  document.getElementById('login-error').textContent = '';
  showScreen('login');
});

// ═════════════════════════════════════════════════════════════════════════
//  SETTINGS SCREEN (fix: read-only username)
// ═════════════════════════════════════════════════════════════════════════
document.getElementById('btn-settings-open')?.addEventListener('click', () => {
  document.getElementById('settings-username').value = currentUser.username;
  document.getElementById('settings-display-name').value = currentUser.displayName || currentUser.username;
  document.getElementById('settings-current-pw').value = '';
  document.getElementById('settings-new-pw').value = '';
  document.getElementById('settings-confirm-pw').value = '';
  document.getElementById('settings-pw-error').textContent = '';
  showScreen('settings');
});

document.getElementById('btn-settings-back')?.addEventListener('click', () => showScreen('sites'));

document.getElementById('btn-save-profile')?.addEventListener('click', async () => {
  const newUsername = document.getElementById('settings-username').value.trim();
  if (!newUsername) { showToast('Gebruikersnaam mag niet leeg zijn', 'error'); return; }
  if (newUsername === currentUser.username) { showToast('Geen wijzigingen', 'error'); return; }
  const result = await ipcRenderer.invoke('users:updateUsername', currentUser.username, newUsername);
  if (!result.success) { showToast(result.error, 'error'); return; }
  currentUser.username = newUsername;
  showToast('Gebruikersnaam opgeslagen');
});

document.getElementById('btn-save-password')?.addEventListener('click', async () => {
  const current = document.getElementById('settings-current-pw').value;
  const newPw = document.getElementById('settings-new-pw').value;
  const confirmPw = document.getElementById('settings-confirm-pw').value;
  const errorEl = document.getElementById('settings-pw-error');

  if (!current || !newPw) { errorEl.textContent = 'Vul alle velden in'; return; }
  if (newPw.length < 4) { errorEl.textContent = 'Minimaal 4 tekens'; return; }
  if (newPw !== confirmPw) { errorEl.textContent = 'Wachtwoorden komen niet overeen'; return; }

  const auth = await ipcRenderer.invoke('auth:login', currentUser.username, current);
  if (!auth.success) { errorEl.textContent = 'Huidig wachtwoord is onjuist'; return; }

  const result = await ipcRenderer.invoke('users:changePassword', currentUser.username, newPw);
  if (result.success) {
    errorEl.textContent = '';
    document.getElementById('settings-current-pw').value = '';
    document.getElementById('settings-new-pw').value = '';
    document.getElementById('settings-confirm-pw').value = '';
    showToast('Wachtwoord gewijzigd');
  }
});

// ═════════════════════════════════════════════════════════════════════════
//  USERS SCREEN
// ═════════════════════════════════════════════════════════════════════════
document.getElementById('btn-users-open')?.addEventListener('click', () => { showScreen('users'); loadUsers(); });
document.getElementById('btn-users-back')?.addEventListener('click', () => showScreen('sites'));

async function loadUsers() {
  const allUsers = await ipcRenderer.invoke('users:getAll');
  let visible;
  if (currentUser.role === 'admin') {
    visible = allUsers.filter(u => u.role !== 'admin' || u.username === currentUser.username);
  } else if (currentUser.role === 'staff') {
    visible = allUsers.filter(u => u.role === 'user');
  } else {
    visible = [];
  }
  renderUsersTable(visible);
}

function renderUsersTable(users) {
  const container = document.getElementById('users-table');
  if (users.length === 0) { container.innerHTML = '<div class="empty-state">Geen gebruikers gevonden</div>'; return; }

  container.innerHTML = `
    <table><thead><tr><th>Gebruiker</th><th>Weergavenaam</th><th>Rol</th><th>Sites</th><th>Acties</th></tr></thead>
    <tbody>${users.map(u => {
      const isSelf = u.username === currentUser.username;
      return `<tr>
        <td>${escapeHtml(u.username)}${isSelf ? '<span class="badge badge-you">(jij)</span>' : ''}</td>
        <td>${escapeHtml(u.displayName)}</td>
        <td><span class="badge badge-${u.role}">${u.role}</span></td>
        <td>${u.sitesCount}</td>
        <td><div style="display:flex;gap:6px">
          ${!isSelf ? `<button class="btn-impersonate" data-username="${escapeHtml(u.username)}">Bekijken</button>` : ''}
          ${!isSelf ? `<button class="btn-danger-small" data-delete="${escapeHtml(u.username)}">Verwijderen</button>` : ''}
          ${isSelf ? '<span style="color:var(--text-muted);font-size:12px">Eigen account</span>' : ''}
        </div></td></tr>`;
    }).join('')}</tbody></table>`;

  container.querySelectorAll('.btn-impersonate').forEach(btn => {
    btn.addEventListener('click', () => ipcRenderer.invoke('impersonate:open', btn.dataset.username, currentUser.username));
  });
  container.querySelectorAll('.btn-danger-small').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Gebruiker "${btn.dataset.delete}" verwijderen?`)) return;
      const result = await ipcRenderer.invoke('users:delete', btn.dataset.delete);
      if (result.success) { showToast('Gebruiker verwijderd'); loadUsers(); }
      else showToast(result.error, 'error');
    });
  });
}

// ── Create User Modal ───────────────────────────────────────────────────
document.getElementById('btn-create-user')?.addEventListener('click', () => {
  document.getElementById('modal-create-user').classList.add('show');
  document.getElementById('create-user-username').value = '';
  document.getElementById('create-user-display').value = '';
  document.getElementById('create-user-password').value = '';
  document.getElementById('create-user-error').textContent = '';
  const roleSelect = document.getElementById('create-user-role');
  roleSelect.innerHTML = '<option value="user">User</option>';
  if (currentUser.role === 'admin') roleSelect.innerHTML += '<option value="staff">Staff</option>';
  document.getElementById('create-user-username').focus();
});

document.getElementById('modal-create-user-close')?.addEventListener('click', () => document.getElementById('modal-create-user').classList.remove('show'));
document.getElementById('modal-create-user-cancel')?.addEventListener('click', () => document.getElementById('modal-create-user').classList.remove('show'));

document.getElementById('btn-create-user-save')?.addEventListener('click', async () => {
  const username = document.getElementById('create-user-username').value.trim().toLowerCase();
  const displayName = document.getElementById('create-user-display').value.trim();
  const password = document.getElementById('create-user-password').value;
  const role = document.getElementById('create-user-role').value;
  const errorEl = document.getElementById('create-user-error');

  if (!username || !password) { errorEl.textContent = 'Vul gebruikersnaam en wachtwoord in'; return; }
  if (username.length < 3) { errorEl.textContent = 'Gebruikersnaam moet minimaal 3 tekens zijn'; return; }
  if (password.length < 4) { errorEl.textContent = 'Wachtwoord moet minimaal 4 tekens zijn'; return; }

  const result = await ipcRenderer.invoke('users:create', { username, password, displayName: displayName || username, role });
  if (!result.success) { errorEl.textContent = result.error; return; }

  document.getElementById('modal-create-user').classList.remove('show');
  showToast('Gebruiker aangemaakt');
  loadUsers();
});

// ═════════════════════════════════════════════════════════════════════════
//  DASHBOARD
// ═════════════════════════════════════════════════════════════════════════
function openDashboard(site) {
  currentSite = site;
  allPages = [];
  elementorMap = {};

  document.getElementById('dashboard-site-name').textContent = site.name;
  document.querySelectorAll('#screen-dashboard .nav-item[data-section]').forEach(n => n.classList.remove('active'));
  document.querySelector('#screen-dashboard .nav-item[data-section="overview"]')?.classList.add('active');
  document.querySelectorAll('#screen-dashboard .section').forEach(s => s.classList.remove('active'));
  document.getElementById('section-overview')?.classList.add('active');

  showScreen('dashboard');
  loadDashboardData();
}

document.querySelectorAll('#screen-dashboard .nav-item[data-section]').forEach(item => {
  item.addEventListener('click', () => {
    document.querySelectorAll('#screen-dashboard .nav-item[data-section]').forEach(n => n.classList.remove('active'));
    item.classList.add('active');
    document.querySelectorAll('#screen-dashboard .section').forEach(s => s.classList.remove('active'));
    document.getElementById(`section-${item.dataset.section}`)?.classList.add('active');
    if (item.dataset.section === 'progress') startProgressPolling();
    else if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
  });
});

document.getElementById('nav-back-sites')?.addEventListener('click', () => {
  currentSite = null;
  if (progressInterval) { clearInterval(progressInterval); progressInterval = null; }
  showScreen('sites');
  loadSites();
});

// ── API helpers ─────────────────────────────────────────────────────────
async function apiFetch(endpoint, options = {}) {
  const url = `${currentSite.url}/wp-json${endpoint}`;
  const res = await fetch(url, {
    headers: { 'X-OA-Key': currentSite.apiKey, ...options.headers },
    ...options,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchAllPages() {
  let pages = [], page = 1, totalPages = 1;
  while (page <= totalPages) {
    const url = `${currentSite.url}/wp-json/wp/v2/pages?per_page=100&page=${page}&_fields=id,title,status,slug,date,modified,link,meta,content`;
    const res = await fetch(url, { headers: { 'X-OA-Key': currentSite.apiKey } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (page === 1) totalPages = parseInt(res.headers.get('X-WP-TotalPages') || '1', 10);
    pages = pages.concat(await res.json());
    page++;
  }
  return pages;
}

// ── Elementor detection (try OA plugin API, then meta, then content) ────
async function fetchElementorData() {
  elementorMap = {};
  try {
    const data = await apiFetch('/oa/v1/pages');
    if (Array.isArray(data)) {
      data.forEach(p => {
        const id = p.id || p.page_id;
        if (
          p.elementor || p.is_elementor || p.uses_elementor ||
          p.builder === 'elementor' ||
          p._elementor_edit_mode === 'builder' ||
          p.elementor_edit_mode === 'builder'
        ) {
          elementorMap[id] = true;
        }
      });
      return;
    }
    if (typeof data === 'object' && !Array.isArray(data)) {
      Object.entries(data).forEach(([id, info]) => {
        if (
          info.elementor || info.is_elementor || info.uses_elementor ||
          info.builder === 'elementor' ||
          info._elementor_edit_mode === 'builder' ||
          info.elementor_edit_mode === 'builder'
        ) {
          elementorMap[id] = true;
        }
      });
      return;
    }
  } catch {
    // OA plugin endpoint not available, fall back
  }

  // Fallback: check page meta and rendered content from allPages
  allPages.forEach(p => {
    if (p.meta && !Array.isArray(p.meta)) {
      if (p.meta._elementor_edit_mode === 'builder') { elementorMap[p.id] = true; return; }
      if (p.meta.elementor_edit_mode === 'builder') { elementorMap[p.id] = true; return; }
      if (p.meta._elementor_data && p.meta._elementor_data !== '' && p.meta._elementor_data !== '[]') {
        elementorMap[p.id] = true; return;
      }
    }
    // Content-based detection: Elementor injects data-elementor-type in rendered HTML
    const rendered = p.content && p.content.rendered;
    if (rendered && (
      rendered.includes('data-elementor-type') ||
      rendered.includes('elementor-section') ||
      rendered.includes('e-con-inner')
    )) {
      elementorMap[p.id] = true;
    }
  });
}

function isElementorPage(page) {
  if (elementorMap[page.id]) return true;
  if (page.meta && !Array.isArray(page.meta)) {
    if (page.meta._elementor_edit_mode === 'builder') return true;
    if (page.meta.elementor_edit_mode === 'builder') return true;
    if (page.meta._elementor_data && page.meta._elementor_data !== '' && page.meta._elementor_data !== '[]') return true;
  }
  const rendered = page.content && page.content.rendered;
  if (rendered && (
    rendered.includes('data-elementor-type') ||
    rendered.includes('elementor-section') ||
    rendered.includes('e-con-inner')
  )) return true;
  return false;
}

function setStatus(online) {
  const dot = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  if (online) { dot.classList.remove('offline'); text.textContent = 'Verbonden'; }
  else { dot.classList.add('offline'); text.textContent = 'Niet verbonden'; }
}

// ── Load dashboard data ─────────────────────────────────────────────────
async function loadDashboardData() {
  document.getElementById('overview-recent').innerHTML = '<div class="loading"><div class="spinner"></div>Laden...</div>';
  document.getElementById('pages-table-body').innerHTML = '<div class="loading"><div class="spinner"></div>Laden...</div>';

  try {
    allPages = await fetchAllPages();
    await fetchElementorData();
    setStatus(true);
    renderOverview();
    renderPages();
  } catch (err) {
    console.error('Load error:', err);
    setStatus(false);
    showToast('Fout bij laden: ' + err.message, 'error');
    document.getElementById('overview-recent').innerHTML = '<div class="empty-state">Kon niet verbinden</div>';
    document.getElementById('pages-table-body').innerHTML = '<div class="empty-state">Kon niet verbinden</div>';
  }
}

// ── Render Overview ─────────────────────────────────────────────────────
function renderOverview() {
  document.getElementById('stat-total').textContent = allPages.length;
  document.getElementById('stat-published').textContent = allPages.filter(p => p.status === 'publish').length;
  document.getElementById('stat-elementor').textContent = allPages.filter(isElementorPage).length;

  const recent = [...allPages].sort((a, b) => new Date(b.modified) - new Date(a.modified)).slice(0, 5);
  const container = document.getElementById('overview-recent');
  if (recent.length === 0) { container.innerHTML = '<div class="empty-state">Geen pagina\'s gevonden</div>'; return; }

  container.innerHTML = `<table><thead><tr><th>Titel</th><th>Status</th><th>Laatst gewijzigd</th></tr></thead><tbody>
    ${recent.map(p => `<tr><td>${escapeHtml(p.title.rendered)}</td>
      <td><span class="badge badge-${p.status === 'publish' ? 'publish' : p.status === 'draft' ? 'draft' : 'private'}">${p.status}</span></td>
      <td style="color:var(--text-muted)">${formatDate(p.modified)}</td></tr>`).join('')}
  </tbody></table>`;
}

// ── Render Pages (with thumbnails) ──────────────────────────────────────
function renderPages(filter = '') {
  const filtered = allPages.filter(p => p.title.rendered.toLowerCase().includes(filter.toLowerCase()));
  const container = document.getElementById('pages-table-body');
  if (filtered.length === 0) { container.innerHTML = '<div class="empty-state">Geen pagina\'s gevonden</div>'; return; }

  container.innerHTML = `
    <table class="pages-table"><thead><tr><th>Pagina</th><th>Status</th><th>Elementor</th><th>Laatst gewijzigd</th></tr></thead>
    <tbody>${filtered.map(p => `
      <tr data-page-id="${p.id}">
        <td>
          <div class="page-title-with-thumb">
            <div class="page-row-thumb" id="thumb-${p.id}"><div class="page-row-thumb-placeholder"><div class="spinner" style="width:14px;height:14px;border-width:1.5px"></div></div></div>
            <div class="page-title-cell">
              <span class="page-name">${escapeHtml(p.title.rendered)}</span>
              <span class="page-slug">/${p.slug}</span>
            </div>
          </div>
        </td>
        <td><span class="badge badge-${p.status === 'publish' ? 'publish' : p.status === 'draft' ? 'draft' : 'private'}">${p.status === 'publish' ? 'Publish' : p.status === 'draft' ? 'Draft' : p.status}</span></td>
        <td>${isElementorPage(p) ? '<span class="elementor-check">&#10003;</span>' : '<span class="elementor-dash">&#8212;</span>'}</td>
        <td style="color:var(--text-muted)">${formatDate(p.modified)}</td>
      </tr>`).join('')}</tbody></table>`;

  // Row click handlers
  container.querySelectorAll('tr[data-page-id]').forEach(row => {
    row.addEventListener('click', () => {
      const page = allPages.find(p => p.id === parseInt(row.dataset.pageId));
      if (page) openPageDetailModal(page);
    });
  });

  // Load thumbnails async
  filtered.forEach(p => {
    const pageUrl = p.link || `${currentSite.url}/?page_id=${p.id}`;
    loadThumbnail(p.id, pageUrl);
  });
}

async function loadThumbnail(pageId, pageUrl) {
  const el = document.getElementById(`thumb-${pageId}`);
  if (!el) return;

  const cached = await ipcRenderer.invoke('screenshot:getCache', pageUrl);
  if (cached.success) {
    el.innerHTML = `<img src="${cached.dataUrl}" alt="">`;
  } else {
    // Try to get thumbnail in background (don't await - fire and forget)
    ipcRenderer.invoke('screenshot:thumbnail', pageUrl).then(result => {
      const thumbEl = document.getElementById(`thumb-${pageId}`);
      if (thumbEl && result.success) {
        thumbEl.innerHTML = `<img src="${result.dataUrl}" alt="">`;
      } else if (thumbEl) {
        thumbEl.innerHTML = '<div class="page-row-thumb-placeholder" style="font-size:14px;color:#333">&#9633;</div>';
      }
    });
  }
}

// ── Page Detail Modal ───────────────────────────────────────────────────
let currentPageDetailUrl = null;

async function loadPageScreenshot(pageUrl, forceRefresh = false) {
  const screenshotEl = document.getElementById('page-detail-screenshot');
  if (!screenshotEl) return;
  screenshotEl.innerHTML = '<div class="loading"><div class="spinner"></div>Screenshot laden...</div>';
  currentScreenshotDataUrl = null;

  if (!forceRefresh) {
    const cached = await ipcRenderer.invoke('screenshot:getCache', pageUrl);
    if (cached.success) {
      screenshotEl.innerHTML = `<img src="${cached.dataUrl}" alt="Screenshot">`;
      currentScreenshotDataUrl = cached.dataUrl;
    }
  }

  const result = await ipcRenderer.invoke('screenshot:capture', pageUrl, forceRefresh);
  if (result.success) {
    screenshotEl.innerHTML = `<img src="${result.dataUrl}" alt="Screenshot">`;
    currentScreenshotDataUrl = result.dataUrl;
  } else if (!currentScreenshotDataUrl) {
    screenshotEl.innerHTML = `<div class="empty-state" style="padding:20px">Screenshot niet beschikbaar${result.error ? ': ' + escapeHtml(result.error) : ''}</div>`;
  }
}

async function openPageDetailModal(page) {
  const modal = document.getElementById('modal-page-detail');
  const titleEl = document.getElementById('page-detail-title');
  const infoEl = document.getElementById('page-detail-info');

  titleEl.textContent = page.title.rendered;
  currentPageDetailUrl = page.link || `${currentSite.url}/?page_id=${page.id}`;

  infoEl.innerHTML = `
    <div class="page-detail-row"><span class="page-detail-label">ID</span><span class="page-detail-value">#${page.id}</span></div>
    <div class="page-detail-row"><span class="page-detail-label">Status</span><span class="page-detail-value"><span class="badge badge-${page.status === 'publish' ? 'publish' : page.status === 'draft' ? 'draft' : 'private'}">${page.status}</span></span></div>
    <div class="page-detail-row"><span class="page-detail-label">Slug</span><span class="page-detail-value">/${page.slug}</span></div>
    <div class="page-detail-row"><span class="page-detail-label">Elementor</span><span class="page-detail-value">${isElementorPage(page) ? '<span class="elementor-check">&#10003; Ja</span>' : 'Nee'}</span></div>
    <div class="page-detail-row"><span class="page-detail-label">Laatst gewijzigd</span><span class="page-detail-value">${formatDate(page.modified)}</span></div>
    <button class="btn-visit" id="btn-visit-page"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>Bezoek pagina</button>`;

  document.getElementById('btn-visit-page')?.addEventListener('click', () => shell.openExternal(currentPageDetailUrl));
  modal.classList.add('show');
  loadPageScreenshot(currentPageDetailUrl, false);
}

document.getElementById('modal-page-detail-close')?.addEventListener('click', () => {
  document.getElementById('modal-page-detail').classList.remove('show');
});

document.getElementById('modal-page-detail')?.addEventListener('click', (e) => {
  if (e.target === document.getElementById('modal-page-detail'))
    document.getElementById('modal-page-detail').classList.remove('show');
});

// Vernieuwen (force refresh) button
document.getElementById('btn-screenshot-refresh')?.addEventListener('click', () => {
  if (currentPageDetailUrl) loadPageScreenshot(currentPageDetailUrl, true);
});

// Fullscreen screenshot button
document.getElementById('btn-screenshot-fullscreen')?.addEventListener('click', () => {
  if (currentScreenshotDataUrl) {
    const title = document.getElementById('page-detail-title')?.textContent || 'Screenshot';
    ipcRenderer.invoke('screenshot:fullscreen', currentScreenshotDataUrl, title);
  } else {
    showToast('Screenshot nog niet beschikbaar', 'error');
  }
});

// ═════════════════════════════════════════════════════════════════════════
//  PROGRESS (read-only, auto-refresh)
// ═════════════════════════════════════════════════════════════════════════
function startProgressPolling() {
  fetchAndRenderProgress();
  if (progressInterval) clearInterval(progressInterval);
  progressInterval = setInterval(fetchAndRenderProgress, 3000);
}

async function fetchAndRenderProgress() {
  if (!currentSite) return;
  try {
    const data = await apiFetch('/oa/v1/progress');
    renderProgressView(data);
  } catch { renderProgressIdle(); }
}

function renderProgressView(data) {
  const ringWrapper = document.getElementById('progress-ring-wrapper');
  const percentEl = document.getElementById('progress-percent');
  const statusLabel = document.getElementById('progress-status-label');
  const currentTaskEl = document.getElementById('progress-current-task');
  const stepsList = document.getElementById('progress-steps-list');

  const isActive = data.active === true;
  const percentage = typeof data.percentage === 'number' ? data.percentage : (data.progress || 0);
  const currentTask = data.current_task || data.currentTask || '';
  const steps = data.steps || [];

  const circumference = 2 * Math.PI * 95;
  const offset = circumference - (percentage / 100) * circumference;
  document.getElementById('progress-circle').style.strokeDashoffset = offset;
  percentEl.textContent = percentage + '%';

  if (isActive) {
    ringWrapper.classList.add('active');
    statusLabel.textContent = 'Bezig...';
    statusLabel.style.color = 'var(--primary-light)';
    currentTaskEl.innerHTML = currentTask ? escapeHtml(currentTask) : '';
  } else {
    ringWrapper.classList.remove('active');
    statusLabel.textContent = percentage > 0 ? 'Gepauzeerd' : 'Inactief';
    statusLabel.style.color = 'var(--text-muted)';

    if (percentage === 0 && steps.length === 0) {
      currentTaskEl.innerHTML = `<div class="progress-idle-msg"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg><span>Claude is momenteel niet bezig</span></div>`;
      stepsList.innerHTML = '<div class="empty-state" style="padding:20px">Geen stappen beschikbaar</div>';
      return;
    }
    currentTaskEl.textContent = currentTask || '';
  }

  if (steps.length > 0) {
    stepsList.innerHTML = steps.map(step => {
      const status = step.status || (step.completed ? 'completed' : 'pending');
      const isDone = status === 'completed' || status === 'done';
      const isCurrent = status === 'current' || status === 'in_progress';
      return `<div class="step-item ${isCurrent ? 'current' : isDone ? 'completed' : 'pending'}">
        <div class="step-icon ${isDone ? 'done' : isCurrent ? 'current' : 'pending'}">${isDone ? '&#10003;' : '&#9679;'}</div>
        <span class="step-label">${escapeHtml(step.label || step.name || step.title || '')}</span></div>`;
    }).join('');
  } else {
    stepsList.innerHTML = '<div class="empty-state" style="padding:20px">Geen stappen beschikbaar</div>';
  }
}

function renderProgressIdle() {
  document.getElementById('progress-ring-wrapper').classList.remove('active');
  document.getElementById('progress-circle').style.strokeDashoffset = 597;
  document.getElementById('progress-percent').textContent = '0%';
  document.getElementById('progress-status-label').textContent = 'Inactief';
  document.getElementById('progress-status-label').style.color = 'var(--text-muted)';
  document.getElementById('progress-current-task').innerHTML = `<div class="progress-idle-msg"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg><span>Claude is momenteel niet bezig</span></div>`;
  document.getElementById('progress-steps-list').innerHTML = '<div class="empty-state" style="padding:20px">Geen stappen beschikbaar</div>';
}

// ── Search & Refresh ────────────────────────────────────────────────────
document.getElementById('search-input')?.addEventListener('input', (e) => renderPages(e.target.value));
document.getElementById('btn-refresh-overview')?.addEventListener('click', loadDashboardData);
document.getElementById('btn-refresh-pages')?.addEventListener('click', loadDashboardData);

// ═════════════════════════════════════════════════════════════════════════
//  INIT
// ═════════════════════════════════════════════════════════════════════════
if (!impersonateUser) {
  initLogin();
  showScreen('login');
}
