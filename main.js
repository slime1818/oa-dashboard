const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const crypto = require('crypto');
const Store = require('electron-store');
const puppeteer = require('puppeteer');

// ── Encrypted Store ─────────────────────────────────────────────────────
const store = new Store({
  encryptionKey: 'oa-dashboard-v1-enc-key',
  name: 'oa-data',
});

// ── Seed default admin if no users exist ────────────────────────────────
function seedDefaultAdmin() {
  const users = store.get('users', {});
  if (Object.keys(users).length === 0) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync('admin', salt, 10000, 64, 'sha512').toString('hex');
    users['admin'] = {
      username: 'admin',
      displayName: 'Administrator',
      role: 'admin',
      passwordHash: hash,
      passwordSalt: salt,
      mustChangePassword: true,
      sites: [],
      createdAt: Date.now(),
    };
    store.set('users', users);
  }
}

function hashPassword(password, salt) {
  if (!salt) salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return { hash, salt };
}

function verifyPassword(password, hash, salt) {
  const attempt = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return attempt === hash;
}

// ── Windows ─────────────────────────────────────────────────────────────
let mainWindow;
const impersonateWindows = new Map();

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  require('@electron/remote/main').initialize();
  require('@electron/remote/main').enable(mainWindow.webContents);
  mainWindow.loadFile('index.html');
}

function createImpersonateWindow(targetUsername, parentUsername) {
  const win = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 800,
    minHeight: 500,
    frame: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  require('@electron/remote/main').enable(win.webContents);
  win.loadFile('index.html', {
    query: { impersonate: targetUsername, parent: parentUsername },
  });

  impersonateWindows.set(targetUsername, win);
  win.on('closed', () => impersonateWindows.delete(targetUsername));
}

// ── IPC Handlers: Auth ──────────────────────────────────────────────────
ipcMain.handle('auth:login', (_, username, password) => {
  const users = store.get('users', {});
  const user = users[username];
  if (!user) return { success: false, error: 'Gebruiker niet gevonden' };
  if (!verifyPassword(password, user.passwordHash, user.passwordSalt))
    return { success: false, error: 'Ongeldig wachtwoord' };
  return {
    success: true,
    user: {
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      mustChangePassword: user.mustChangePassword || false,
    },
  };
});

ipcMain.handle('auth:getRemembered', () => store.get('rememberedUser', null));
ipcMain.handle('auth:setRemembered', (_, username) => {
  if (username) store.set('rememberedUser', username);
  else store.delete('rememberedUser');
});

// ── IPC Handlers: Users ─────────────────────────────────────────────────
ipcMain.handle('users:getAll', () => {
  const users = store.get('users', {});
  return Object.values(users).map(u => ({
    username: u.username, displayName: u.displayName, role: u.role,
    createdAt: u.createdAt, sitesCount: (u.sites || []).length,
  }));
});

ipcMain.handle('users:create', (_, { username, password, displayName, role }) => {
  const users = store.get('users', {});
  if (users[username]) return { success: false, error: 'Gebruikersnaam bestaat al' };
  const { hash, salt } = hashPassword(password);
  users[username] = {
    username, displayName: displayName || username, role: role || 'user',
    passwordHash: hash, passwordSalt: salt, mustChangePassword: false,
    sites: [], createdAt: Date.now(),
  };
  store.set('users', users);
  return { success: true };
});

ipcMain.handle('users:delete', (_, username) => {
  const users = store.get('users', {});
  if (!users[username]) return { success: false, error: 'Gebruiker niet gevonden' };
  if (users[username].role === 'admin') return { success: false, error: 'Kan admin niet verwijderen' };
  delete users[username];
  store.set('users', users);
  return { success: true };
});

ipcMain.handle('users:changePassword', (_, username, newPassword) => {
  const users = store.get('users', {});
  if (!users[username]) return { success: false, error: 'Gebruiker niet gevonden' };
  const { hash, salt } = hashPassword(newPassword);
  users[username].passwordHash = hash;
  users[username].passwordSalt = salt;
  users[username].mustChangePassword = false;
  store.set('users', users);
  return { success: true };
});

ipcMain.handle('users:updateProfile', (_, username, displayName) => {
  const users = store.get('users', {});
  if (!users[username]) return { success: false, error: 'Gebruiker niet gevonden' };
  users[username].displayName = displayName;
  store.set('users', users);
  return { success: true };
});

ipcMain.handle('users:updateUsername', (_, oldUsername, newUsername) => {
  if (oldUsername === newUsername) return { success: true };
  const users = store.get('users', {});
  if (!users[oldUsername]) return { success: false, error: 'Gebruiker niet gevonden' };
  if (users[newUsername]) return { success: false, error: 'Gebruikersnaam bestaat al' };
  users[newUsername] = { ...users[oldUsername], username: newUsername };
  delete users[oldUsername];
  store.set('users', users);
  const remembered = store.get('rememberedUser');
  if (remembered === oldUsername) store.set('rememberedUser', newUsername);
  return { success: true };
});

// ── IPC Handlers: Sites ─────────────────────────────────────────────────
ipcMain.handle('sites:get', (_, username) => {
  const users = store.get('users', {});
  if (!users[username]) return [];
  return users[username].sites || [];
});

ipcMain.handle('sites:add', (_, username, site) => {
  const users = store.get('users', {});
  if (!users[username]) return { success: false, error: 'Gebruiker niet gevonden' };
  if (!users[username].sites) users[username].sites = [];
  site.id = crypto.randomBytes(8).toString('hex');
  site.addedAt = Date.now();
  users[username].sites.push(site);
  store.set('users', users);
  return { success: true, site };
});

ipcMain.handle('sites:remove', (_, username, siteId) => {
  const users = store.get('users', {});
  if (!users[username]) return { success: false, error: 'Gebruiker niet gevonden' };
  users[username].sites = (users[username].sites || []).filter(s => s.id !== siteId);
  store.set('users', users);
  return { success: true };
});

// ── IPC Handlers: Impersonate ───────────────────────────────────────────
ipcMain.handle('impersonate:open', (_, targetUsername, parentUsername) => {
  if (impersonateWindows.has(targetUsername)) {
    impersonateWindows.get(targetUsername).focus();
    return;
  }
  createImpersonateWindow(targetUsername, parentUsername);
});

// ── Puppeteer screenshot system ─────────────────────────────────────────
let puppeteerBrowser = null;

function getChromiumPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'chrome', 'chrome.exe');
  }
  return puppeteer.executablePath();
}

async function initPuppeteer() {
  try {
    puppeteerBrowser = await puppeteer.launch({
      executablePath: getChromiumPath(),
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
  } catch (err) {
    console.error('Puppeteer launch failed:', err.message);
  }
}

function getCacheKey(url) {
  return `screenshots.${Buffer.from(url).toString('base64').replace(/[^a-zA-Z0-9]/g, '_').substring(0, 200)}`;
}

async function captureScreenshot(pageUrl) {
  if (!puppeteerBrowser) throw new Error('Browser not initialized');
  const page = await puppeteerBrowser.newPage();
  try {
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(pageUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise(resolve => setTimeout(resolve, 3000));
    const buffer = await page.screenshot({ fullPage: true, type: 'png' });
    return 'data:image/png;base64,' + buffer.toString('base64');
  } finally {
    await page.close();
  }
}

ipcMain.handle('screenshot:capture', async (_, pageUrl, forceRefresh = false) => {
  const cacheKey = getCacheKey(pageUrl);
  if (!forceRefresh) {
    const cached = store.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < 3600000)) {
      return { success: true, dataUrl: cached.dataUrl };
    }
  }
  try {
    const dataUrl = await captureScreenshot(pageUrl);
    store.set(cacheKey, { dataUrl, timestamp: Date.now() });
    return { success: true, dataUrl };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('screenshot:getCache', (_, pageUrl) => {
  const cacheKey = getCacheKey(pageUrl);
  const cached = store.get(cacheKey);
  if (cached) return { success: true, dataUrl: cached.dataUrl };
  return { success: false };
});

ipcMain.handle('screenshot:thumbnail', async (_, pageUrl) => {
  const fullKey = getCacheKey(pageUrl);
  const fullCached = store.get(fullKey);
  if (fullCached && (Date.now() - fullCached.timestamp < 3600000)) {
    return { success: true, dataUrl: fullCached.dataUrl };
  }
  try {
    const dataUrl = await captureScreenshot(pageUrl);
    store.set(fullKey, { dataUrl, timestamp: Date.now() });
    return { success: true, dataUrl };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('screenshot:clearCache', () => {
  const data = store.store;
  Object.keys(data).forEach(key => {
    if (key.startsWith('screenshots.')) store.delete(key);
  });
  return { success: true };
});

// ── Fullscreen screenshot viewer ────────────────────────────────────────
ipcMain.handle('screenshot:fullscreen', (_, dataUrl, title) => {
  const fsWin = new BrowserWindow({
    width: 1400,
    height: 900,
    title: title || 'Screenshot',
    backgroundColor: '#0a0a0a',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  fsWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`
    <!DOCTYPE html>
    <html><head><title>${title || 'Screenshot'}</title>
    <style>
      * { margin:0; padding:0; box-sizing:border-box; }
      body { background:#0a0a0a; overflow-y:auto; overflow-x:hidden; }
      img { width:100%; height:auto; display:block; }
    </style></head><body>
    <img src="${dataUrl}" alt="Screenshot">
    <script>document.addEventListener('keydown', e => { if(e.key==='Escape') window.close(); });</script>
    </body></html>
  `)}`);
});

// ── App lifecycle ───────────────────────────────────────────────────────
app.whenReady().then(async () => {
  seedDefaultAdmin();
  await initPuppeteer();
  createMainWindow();
});

app.on('window-all-closed', async () => {
  if (puppeteerBrowser) {
    await puppeteerBrowser.close().catch(() => {});
    puppeteerBrowser = null;
  }
  app.quit();
});
