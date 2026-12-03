const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, safeStorage, shell } = require('electron');
const { readFile, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { encryptCardNumber, decryptCardNumber, matchCardNumbers, encryptCardCvv, decryptCardCvv } = require('./card-vault.cjs');
const { DesktopUpdater } = require('./updater.cjs');
const { OnlineDesktopUpdater } = require('./online-updater.cjs');
const { APP_URL, resolveAppAsset } = require('./protocol.cjs');
const { createUpdateService, checkMacDownload, DOWNLOAD_PAGE } = require('./update-service.cjs');
const { createOutlook, OutlookError } = require('./outlook.cjs');
const { openAycdLoginTask } = require('./outlook-login-task.cjs');
const { OrdersError } = require('./orders.cjs');
const { createTrackingPageReader } = require('./tracking-pages.cjs');
const { createScrapedTrackingReader } = require('./tracking-scraper.cjs');
const { createProductPhotoPreparer } = require('./product-photo-prepare.cjs');
const { createSmsProviderService, SmsProviderError } = require('./sms-providers.cjs');

app.setName('Habibi Cart');
if (process.platform === 'win32') app.setAppUserModelId('com.habibij1gs.desktop');
// Retain the legacy data directory so existing profiles and encryption keys survive the rename.
const customDataDirectory = app.commandLine.getSwitchValue('user-data-dir');
app.setPath('userData', customDataDirectory
  ? path.resolve(customDataDirectory)
  : path.join(app.getPath('appData'), 'Build-A-Habibi'));

protocol.registerSchemesAsPrivileged([{
  scheme: 'habibi',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}]);

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "form-action 'none'"
].join('; ');

let mainWindow;
let activeSignupGuard = () => 0;
let stopActiveSignupTasks = () => {};
let rendererActiveTasks = { active: false, runningCount: 0, queuedCount: 0 };
let forceClosing = false;
let closeDialogOpen = false;

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Habibi Cart',
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    frame: process.platform === 'darwin',
    show: false,
    // Light is the default theme; this shows only until the first paint and while resizing.
    backgroundColor: '#f8fafc',
    icon: process.platform === 'darwin' ? undefined : path.join(__dirname, 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  // Size is local to the app window; helper and sign-in windows keep their own zoom.
  mainWindow.webContents.setZoomMode('isolated');
  const appWindow = mainWindow;
  appWindow.on('resize', () => {
    if (appWindow.isDestroyed()) return;
    const [width, height] = appWindow.getContentSize();
    appWindow.webContents.send('appearance:viewport', { width, height });
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  appWindow.on('close', event => {
    if (forceClosing) return;
    const runningMain = Number(activeSignupGuard?.() || 0);
    const runningTotal = Math.max(runningMain, Number(rendererActiveTasks.runningCount || 0));
    const queuedTotal = Number(rendererActiveTasks.queuedCount || 0);
    const hasActive = runningTotal > 0 || queuedTotal > 0 || Boolean(rendererActiveTasks.active);
    if (!hasActive) return;

    event.preventDefault();
    if (closeDialogOpen) return;
    closeDialogOpen = true;
    const summaryParts = [];
    if (runningTotal > 0) summaryParts.push(`${runningTotal} running`);
    if (queuedTotal > 0) summaryParts.push(`${queuedTotal} queued`);
    const detail = summaryParts.length
      ? `There are still ${summaryParts.join(' and ')} creation tasks active. Closing Habibi Cart now will stop all running and queued tasks.`
      : 'Account creation tasks are still running or queued. Closing Habibi Cart now will stop all active tasks.';
    void dialog.showMessageBox(appWindow, {
      type: 'warning',
      title: 'Tasks are still running',
      message: 'Stop running tasks and close Habibi Cart?',
      detail,
      buttons: ['Keep running', 'Stop tasks & close'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }).then(({ response }) => {
      closeDialogOpen = false;
      if (response === 1) {
        try { stopActiveSignupTasks(); } catch { /* ignore */ }
        rendererActiveTasks = { active: false, runningCount: 0, queuedCount: 0 };
        forceClosing = true;
        if (!appWindow.isDestroyed()) appWindow.close();
      }
    }).catch(() => {
      closeDialogOpen = false;
    });
  });
  mainWindow.on('closed', () => { mainWindow = null; forceClosing = false; closeDialogOpen = false; });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== APP_URL) event.preventDefault();
  });
  mainWindow.loadURL(APP_URL).catch(error => {
    dialog.showErrorBox('Habibi Cart could not open', error.message);
    app.quit();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow && app.isReady()) createWindow();
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }
    ]) : null);
    protocol.handle('habibi', async request => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      try {
        const file = resolveAppAsset(request.url, path.join(app.getAppPath(), 'dist'));
        const contents = await readFile(file);
        return new Response(request.method === 'HEAD' ? null : contents, {
          headers: {
            'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream',
            'Content-Security-Policy': contentSecurityPolicy,
            'X-Content-Type-Options': 'nosniff'
          }
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });

    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
      callback(contents?.getURL() === APP_URL && permission === 'clipboard-sanitized-write');
    });
    session.defaultSession.setPermissionCheckHandler((contents, permission) =>
      contents?.getURL() === APP_URL && permission === 'clipboard-sanitized-write'
    );

    const windowActions = {
      minimize: window => window.minimize(),
      toggleMaximize: window => window.isMaximized() ? window.unmaximize() : window.maximize(),
      close: window => window.close()
    };
    for (const [action, handler] of Object.entries(windowActions)) {
      ipcMain.on(`window:${action}`, event => {
        if (mainWindow && event.sender === mainWindow.webContents &&
            event.senderFrame === mainWindow.webContents.mainFrame &&
            event.senderFrame.url === APP_URL) {
          handler(mainWindow);
        }
      });
    }
    ipcMain.on('window:activeTasksState', (event, input) => {
      if (mainWindow && event.sender === mainWindow.webContents &&
          event.senderFrame === mainWindow.webContents.mainFrame &&
          event.senderFrame.url === APP_URL) {
        rendererActiveTasks = {
          active: Boolean(input?.active),
          runningCount: Math.max(0, Number(input?.runningCount) || 0),
          queuedCount: Math.max(0, Number(input?.queuedCount) || 0)
        };
      }
    });

    const onlineUpdates = app.isPackaged && existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    const updater = createUpdateService({ platform: process.platform, online: onlineUpdates,
      createOnline: () => new OnlineDesktopUpdater({
      updater: require('electron-updater').autoUpdater,
      version: app.getVersion(),
      onProgress: percent => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:progress', percent);
      }
    }), createLocal: () => new DesktopUpdater({
      resourcesPath: process.resourcesPath,
      installRoot: path.join(process.env.LOCALAPPDATA || path.join(app.getPath('appData'), '..', 'Local'), 'Programs', 'Habibi Cart'),
      version: app.getVersion(),
      shortcuts: [
        path.join(app.getPath('desktop'), 'Habibi Cart.lnk'),
        path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Habibi Cart.lnk')
      ],
      restartArgs: customDataDirectory ? [`"--user-data-dir=${app.getPath('userData')}"`] : []
    }), checkManual: process.platform === 'darwin' && app.isPackaged
      ? () => checkMacDownload(app.getVersion())
      : undefined });
    async function installAvailableUpdate() {
      const result = await updater.install();
      if (result.status === 'installing') setTimeout(() => onlineUpdates ? updater.restart() : app.quit(), 800);
      return result;
    }
    const trustedRequest = event => mainWindow && event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame && event.senderFrame.url === APP_URL;
    const appSizeFactors = Object.freeze({ compact: 0.9, default: 1, comfortable: 1.15 });
    ipcMain.handle('appearance:setAppSize', (event, size) => {
      if (!trustedRequest(event)) throw new Error('Invalid appearance request');
      if (typeof size !== 'string' || !Object.hasOwn(appSizeFactors, size)) {
        return { error: 'Choose Compact, Default, or Comfortable.' };
      }
      try {
        mainWindow.webContents.setZoomFactor(appSizeFactors[size]);
        const [width, height] = mainWindow.getContentSize();
        return { value: appSizeFactors[size], viewport: { width, height } };
      } catch {
        return { error: 'Could not change the app size. Try again.' };
      }
    });
    const smsService = createSmsProviderService({
      storePath: path.join(app.getPath('userData'), 'sms-providers.json'),
      safeStorage
    });
    const outlook = createOutlook({
      completeOutlookSetup: true,
      storePath: path.join(app.getPath('userData'), 'outlook-accounts.enc'),
      safeStorage,
      smsService,
      readTrackingPage: createTrackingPageReader({ BrowserWindow }),
      readScrapedTracking: createScrapedTrackingReader({
        runtimePath: app.isPackaged ? path.join(process.resourcesPath, 'tracking-runtime') : path.join(__dirname, 'tracking-runtime'),
        browserDirectory: path.join(app.getPath('userData'), 'tracking-browser')
      }),
      prepareProductPhoto: createProductPhotoPreparer({ BrowserWindow }),
      displayAccountPassword: async ({ email, password, outlook }) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        await dialog.showMessageBox(mainWindow, {
          title: outlook ? 'Saved password' : 'Saved app password',
          message: email,
          detail: password,
          buttons: ['Close']
        });
      },
      saveAccountExport: async text => {
        const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
          title: 'Export email accounts',
          defaultPath: path.join(app.getPath('downloads'), `habibi-email-accounts-${new Date().toISOString().slice(0, 10)}.txt`),
          filters: [{ name: 'Account text file', extensions: ['txt'] }]
        });
        if (canceled || !filePath) return false;
        try { await writeFile(filePath, text, { encoding: 'utf8', mode: 0o600 }); }
        catch { throw new OutlookError('Could not save the account export. Choose another location and try again.'); }
        return true;
      },
      openLoginTask: options => {
        const legacyAycdDir = path.join(app.getPath('desktop'), 'habibi_aycd-main');
        const hasLegacyAycd = existsSync(path.join(legacyAycdDir, 'habibi', 'automation', 'pages.py'));
        return openAycdLoginTask({
          ...options,
          runtimeDir: path.join(app.getPath('userData'), 'signup-runtime'),
          aycdDirectory: hasLegacyAycd ? legacyAycdDir : null
        });
      },
      openExternal: url => shell.openExternal(url),
      onSignupProgress: progress => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('outlook:signupProgress', progress);
        }
      }
    });
    const { resumeBridge, closeBridge, closeLoginTasks, resumeOrders, closeOrders, activeSignupTaskCount, stopAllSignupTasks, ...outlookActions } = outlook;
    activeSignupGuard = activeSignupTaskCount;
    stopActiveSignupTasks = stopAllSignupTasks;
    // Serialized, atomic migration; errors remain visible through the Proxies screen.
    void outlook.listProxies().catch(() => {});
    void resumeBridge().catch(() => {});
    app.once('before-quit', closeBridge);
    app.once('before-quit', closeLoginTasks);
    app.once('before-quit', closeOrders);
    app.once('before-quit', stopAllSignupTasks);
    for (const [action, operation] of Object.entries(outlookActions)) {
      ipcMain.handle(`outlook:${action}`, async (event, id) => {
        if (!trustedRequest(event)) throw new Error('Invalid Outlook request');
        try {
          return { value: await operation(id) };
        } catch (error) {
          return { error: error instanceof OutlookError || error instanceof OrdersError ? error.message : 'Could not complete the email account request. Try again shortly.' };
        }
      });
    }
    for (const [action, operation] of Object.entries({
      list: () => smsService.list(),
      saveProvider: input => smsService.saveProvider(input),
      removeProvider: input => smsService.removeProvider(input),
      setDefault: input => smsService.setDefault(input),
      checkBalance: input => smsService.checkBalance(input)
    })) {
      ipcMain.handle(`sms:${action}`, async (event, input) => {
        if (!trustedRequest(event)) throw new Error('Invalid SMS provider request');
        try {
          return { value: await operation(input) };
        } catch (error) {
          return { error: error instanceof SmsProviderError ? error.message : 'Could not complete the SMS provider request. Try again shortly.' };
        }
      });
    }
    for (const [action, operation] of Object.entries({ encrypt: encryptCardNumber, decrypt: decryptCardNumber, encryptCvv: encryptCardCvv, decryptCvv: decryptCardCvv })) {
      ipcMain.handle(`cards:${action}`, (event, value) => {
        if (!trustedRequest(event)) throw new Error('Invalid card vault request');
        try { return { value: operation(safeStorage, value) }; }
        catch { return { error: action.startsWith('encrypt') ? 'Could not encrypt the card details. Check the number or CVV and try again.' : 'Could not unlock these card details on this computer account. Enter them again to replace them.' }; }
      });
    }
    ipcMain.handle('cards:matchNumbers', (event, input) => {
      if (!trustedRequest(event)) throw new Error('Invalid card vault request');
      try { return { value: matchCardNumbers(safeStorage, input) }; }
      catch { return { error: 'Could not compare saved card numbers.' }; }
    });
    ipcMain.handle('updates:check', async event => {
      if (!trustedRequest(event)) throw new Error('Invalid update request');
      if (!app.isPackaged) return { status: 'error', message: 'Updates are available in the installed desktop app.' };
      return updater.check();
    });
    ipcMain.handle('updates:install', async event => {
      if (!trustedRequest(event)) throw new Error('Invalid update request');
      try {
        return await installAvailableUpdate();
      } catch (error) { return { status: 'error', message: error.message }; }
    });
    ipcMain.handle('updates:openDownloadPage', event => {
      if (!trustedRequest(event)) throw new Error('Invalid update request');
      return shell.openExternal(DOWNLOAD_PAGE);
    });
    createWindow();
    resumeOrders();
    if (app.isPackaged && (onlineUpdates || process.platform === 'darwin')) {
      setTimeout(async () => {
        const window = mainWindow;
        if (!window || window.isDestroyed()) return;
        try {
          const update = await updater.check();
          const installable = update.status === 'available';
          if ((!installable && update.status !== 'manual') || window.isDestroyed()) return;
          const buttons = installable ? ['Update now', 'Download installer', 'Later'] : ['Download installer', 'Later'];
          const { response } = await dialog.showMessageBox(window, {
            type: 'info', title: 'Habibi Cart update available', message: update.message,
            detail: 'Your saved data stays on this computer.',
            buttons, defaultId: 0, cancelId: buttons.length - 1,
          });
          if (response === buttons.length - 1) return;
          if (installable && response === 0) await installAvailableUpdate();
          else await shell.openExternal(DOWNLOAD_PAGE);
        } catch {
          if (!window.isDestroyed()) dialog.showErrorBox('Could not update Habibi Cart', 'Try again or download the installer from habibicart.net.');
        }
      }, 8000).unref();
    }
    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    });
  }).catch(error => {
    dialog.showErrorBox('Habibi Cart could not start', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
