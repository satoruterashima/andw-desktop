/**
 * ANDW main process. Security baseline (docs/10_SECURITY_PRIVACY.md):
 * nodeIntegration:false / contextIsolation:true / sandbox:true, strict CSP via
 * custom protocol, no navigation, no new windows, all permissions denied.
 */
import { app, BrowserWindow, Menu, nativeTheme, session } from 'electron';
import path from 'node:path';
import { resolveTheme } from '../shared/settings';
import { APP_ENTRY_URL, APP_ORIGIN, handleAppProtocol, registerAppSchemePrivileges } from './app-protocol';
import { registerIpc, TITLEBAR_COLORS } from './ipc';
import { SettingsStore } from './settings-store';
import { MetadataStore } from './metadata-store';
import { SnapshotService } from './snapshot-service';
import { SnapshotStore } from './snapshot-store';

registerAppSchemePrivileges();

// Isolated profile for automated tests (set by the E2E runner only; contains no secrets).
// Must come BEFORE the single-instance lock: the lock is per userData, so a test instance must not be
// blocked by (or interfere with) an ANDW that is already running on the normal profile.
if (process.env.ANDW_USER_DATA_DIR) {
  app.setPath('userData', path.resolve(process.env.ANDW_USER_DATA_DIR));
}

// Keep a single instance so two windows never race on the same settings file.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

let mainWindow: BrowserWindow | null = null;

async function createWindow(settings: SettingsStore): Promise<void> {
  const theme = resolveTheme(settings.get().appearance, nativeTheme.shouldUseDarkColors);
  const colors = TITLEBAR_COLORS[theme];
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'ANDW',
    backgroundColor: colors.color,
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...colors, height: 40 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  await mainWindow.loadURL(APP_ENTRY_URL);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  // No default menu: its accelerators (Ctrl+R reload, DevTools) would bypass the app's own handling.
  Menu.setApplicationMenu(null);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Defense in depth: nothing in P0 talks to the network.
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));

  handleAppProtocol(path.join(__dirname, '../renderer'));
  const settings = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
  await settings.load();
  registerIpc(settings, new MetadataStore(path.join(app.getPath('userData'), 'metadata')), new SnapshotService(new SnapshotStore(path.join(app.getPath('userData'), 'history'))), path.join(app.getPath('userData'), 'restore-backups'));
  await createWindow(settings);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow(settings);
  });
}).catch((error: unknown) => {
  console.error('[andw] startup failed:', error instanceof Error ? error.message : 'unknown error');
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

