/**
 * MyTrading — desktop shell.
 *
 * The terminal itself is the single-file build (`MyTrading.html`), which is
 * designed to run from a bare file:// URL with no server, so the shell has very
 * little to do: give the page a proper origin, a window, a menu, and the system
 * browser for outside links.
 *
 * A custom `mytrading://` scheme rather than file:// on purpose. Chromium
 * treats file:// pages as opaque origins, which makes localStorage unreliable
 * and leaves `history.replaceState` (the app writes the symbol and timeframe
 * into the hash) throwing in some versions. A privileged standard scheme is a
 * normal origin, so the watchlist, settings, language and last quote cache all
 * persist exactly as they do on the web build.
 */
const { app, BrowserWindow, Menu, protocol, shell, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const SCHEME = 'mytrading';
const APP_ROOT = path.join(__dirname, '..');
const ICON = path.join(__dirname, 'resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
/* The desktop widget: the same page in a small, always-on-top window. Launched
   with --widget (the installer adds a dedicated shortcut; File > Open widget
   does the same from a running window). */
const WIDGET_FLAG = '--widget';

/** The single-file build is what ships; index.html is kept for web deploys. */
const ENTRY = path.join(APP_ROOT, 'MyTrading.html');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/* Standard + secure so it is a real origin with storage; corsEnabled so the
   page's own fetches to the exchanges are not blocked by the scheme itself. */
protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
const widgetStateFile = () => path.join(app.getPath('userData'), 'widget-state.json');

let mainWindow = null;
let widgetWindow = null;

function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {
    /* first run */
  }
  return { width: 1600, height: 1000 };
}

function saveWindowState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {
    /* read-only profile */
  }
}

function readWidgetState() {
  try {
    const s = JSON.parse(fs.readFileSync(widgetStateFile(), 'utf8'));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {
    /* first run */
  }
  return { width: 420, height: 640 };
}

function saveWidgetState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(widgetStateFile(), JSON.stringify(b));
  } catch {
    /* read-only profile */
  }
}

function serveApp() {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    // One entry point: the bundle holds the CSS, modules, images and languages.
    // Only it and the (optional) multi-file assets are served — a loose file
    // like desktop/main.cjs has no business being fetchable by the page.
    const allowed = rel === '/index.html' || rel.startsWith('/assets/');
    const target = rel === '/index.html' ? ENTRY : path.join(APP_ROOT, rel);
    // Belt and braces against an encoded traversal: refuse anything that
    // resolves outside the app directory.
    if (!allowed || !target.startsWith(APP_ROOT + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    let body;
    try {
      // fs is asar-aware, so the same call works from the source tree and from
      // the packaged app.asar.
      body = await fs.promises.readFile(target);
    } catch {
      return new Response('Not found', { status: 404 });
    }
    return new Response(body, {
      headers: { 'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream' },
    });
  });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open desktop widget', click: () => createWidgetWindow() },
        { type: 'separator' },
        { role: 'reload', accelerator: 'CmdOrCtrl+R' },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open mytrading.nikkoid.com',
          click: () => shell.openExternal('https://mytrading.nikkoid.com'),
        },
        {
          label: 'Open data folder',
          click: () => shell.openPath(app.getPath('userData')),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function webPreferences() {
  return {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    backgroundThrottling: false, // the feed keeps its socket while minimised
  };
}

/* The links a page may follow: only the app's own scheme stays in the window;
   anything external opens in the system browser. */
function wireWindow(win) {
  win.webContents.on('dom-ready', () => {
    win.webContents.insertCSS('nikkoid-apps{display:none!important}').catch(() => {});
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SCHEME}://`)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
}

/* The desktop widget: a small, always-on-top window showing the same page in
   its narrow-screen layout. Same origin as the main window, so the watchlist,
   settings, language and drawings are shared. The bounds are remembered apart
   from the main window's. */
function createWidgetWindow() {
  if (widgetWindow && !widgetWindow.isDestroyed()) {
    if (widgetWindow.isMinimized()) widgetWindow.restore();
    widgetWindow.show();
    widgetWindow.focus();
    return widgetWindow;
  }
  const saved = readWidgetState();
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 320,
    minHeight: 300,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'MyTrading Widget',
    icon: ICON,
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  widgetWindow = win;
  win.once('ready-to-show', () => win.show());
  wireWindow(win);
  for (const ev of ['resize', 'move']) {
    win.on(ev, () => {
      clearTimeout(win._saveTimer);
      win._saveTimer = setTimeout(() => saveWidgetState(win), 400);
    });
  }
  win.on('close', () => saveWidgetState(win));
  win.on('closed', () => { if (widgetWindow === win) widgetWindow = null; });
  win.loadURL(`${SCHEME}://app/index.html`);
  return win;
}

function createWindow() {
  const saved = readWindowState();
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0e14',
    title: 'MyTrading',
    icon: ICON,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: webPreferences(),
  });
  mainWindow = win;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });

  if (saved.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  /* ------------------------------------------------------------------ */
  /* Renderer recovery                                                   */
  /* ------------------------------------------------------------------ */

  /* A trading terminal is left open for days, and a renderer that dies —
     typically an out-of-memory kill after a very long session — used to leave a
     grey window with no way back but a manual reload. Reload it instead: the
     symbol, timeframe, watchlist, settings and language all come back from
     storage, so the user sees a blink rather than a dead app.

     The retry is bounded so a genuinely broken build cannot reload-loop: three
     attempts, and the counter resets after a minute of healthy running. The
     reason is written to the data folder so a repeat offender can be diagnosed
     (Help → Open data folder). */
  let recoveries = 0;
  let healthyTimer = null;
  let hangTimer = null;

  const noteHealthy = () => {
    clearTimeout(healthyTimer);
    healthyTimer = setTimeout(() => {
      recoveries = 0;
    }, 60000);
  };

  const recordCrash = (details) => {
    try {
      fs.writeFileSync(
        path.join(app.getPath('userData'), 'last-crash.json'),
        JSON.stringify({ ...details, at: new Date().toISOString() }, null, 2),
      );
    } catch {
      /* read-only profile */
    }
  };

  win.webContents.on('did-finish-load', noteHealthy);
  win.webContents.on('render-process-gone', (_event, details) => {
    clearTimeout(hangTimer);
    if (details.reason === 'clean-exit') return;
    if (recoveries >= 3) return;
    recoveries++;
    recordCrash({ phase: 'gone', reason: details.reason, exitCode: details.exitCode });
    // A short, growing pause: long enough for the OS to reclaim the dead
    // renderer's memory, short enough to read as a blink.
    setTimeout(() => {
      if (!win.isDestroyed()) win.reload();
    }, 500 * recoveries);
  });

  // Hung, not dead (a runaway computation, or a wedged GPU process). Ten
  // seconds to come back; if it does not, take the crash path above, which
  // reloads.
  win.webContents.on('unresponsive', () => {
    clearTimeout(hangTimer);
    hangTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      recordCrash({ phase: 'unresponsive' });
      try {
        win.webContents.forcefullyCrashRenderer();
      } catch {
        /* already gone — the gone handler will reload */
      }
    }, 10000);
  });
  win.webContents.on('responsive', () => clearTimeout(hangTimer));

  // The app bar's app-switcher is a website-only element served by nikkoid.com.
  // It is blocked below and hidden here so the desktop window is the terminal
  // and nothing else.
  wireWindow(win);

  for (const ev of ['resize', 'move']) {
    win.on(ev, () => {
      clearTimeout(win._saveTimer);
      win._saveTimer = setTimeout(() => saveWindowState(win), 400);
    });
  }
  win.on('close', () => saveWindowState(win));

  win.loadURL(`${SCHEME}://app/index.html`);
  return win;
}

// One window: a second launch focuses the first rather than opening a rival
// copy with its own socket subscription.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const args = Array.isArray(commandLine) ? commandLine : [];
    if (args.includes(WIDGET_FLAG)) {
      createWidgetWindow();
      return;
    }
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    } else {
      createWindow();
    }
  });

  // Windows groups taskbar buttons and toast notifications by this id; it has
  // to be set before the app is ready.
  if (process.platform === 'win32') app.setAppUserModelId('com.nikkoid.mytrading');

  app.whenReady().then(() => {
    serveApp();

    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'clipboard-read' || permission === 'clipboard-sanitized-write');
    });
    // No remote scripts or fonts: the terminal is self-contained, and the app
    // switcher belongs to the website.
    ses.webRequest.onBeforeRequest({ urls: ['https://nikkoid.com/*', 'https://www.nikkoid.com/*'] }, (_d, cb) => cb({ cancel: true }));

    if (process.argv.includes(WIDGET_FLAG)) createWidgetWindow();
    else createWindow();
    buildMenu();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        buildMenu();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
