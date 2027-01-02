import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, screen, session, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { BACKGROUND_FLAG, createBackground } from './background.js';
import { allowPermission, isExternal, isSite, isTrustedSender, readReport, readSettings, siteOrigin, treeWindowKey } from './policy.js';
import { createUpdates } from './updates.js';

const { site, appId, minuteMs = 60_000 } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SITE = siteOrigin(site);
const HOME = SITE + '/';
const BACKGROUND = '#07080b';
// Шапку рисует сайт (html[data-shell], --bar), система добавляет поверх неё только кнопки окна.
const BAR_HEIGHT = 44;
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 3_600_000;
const RETRY_MS = 5_000;
const PROBE_MS = 25_000;
// Из памяти, а не файлом: защита file:// в сборке не даёт открыть страницу из архива приложения.
const OFFLINE = 'data:text/html;charset=utf-8;base64,' + readFileSync(new URL('offline.html', import.meta.url), 'base64');

app.enableSandbox();
app.setAppUserModelId(appId);
// Тему выбирают в настройках сайта, пункт «Системная» должен видеть настоящую тему Windows.
nativeTheme.themeSource = 'system';

/** Главное окно. Окна с деревом открывает сайт, они закрываются вместе с главным. */
let window = null;
/** Окно с деревом и адрес, с которым его открыли: пока страница грузится, своего адреса у окна ещё нет. */
const trees = new Map();
let frame = BACKGROUND;
let quitting = false;

const siteWindows = () => [window, ...trees.keys()].filter((item) => item && !item.isDestroyed() && isSite(item.webContents.getURL(), SITE));
/** Меню и сообщения относятся к окну, с которым человек работает. */
const activeWindow = () => BrowserWindow.getFocusedWindow() ?? window;

/** Цвет шапки приходит из <meta name="theme-color">. Кнопки окна на нём должны остаться заметными. */
function overlay() {
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(frame.slice(at, at + 2), 16));
  const light = 0.299 * red + 0.587 * green + 0.114 * blue > 140;
  return { color: '#00000000', symbolColor: light ? '#3f4b5e' : '#a3b0c2', height: BAR_HEIGHT - 1 };
}

/* ---------- Обновления приложения ---------- */

const updates = createUpdates({
  updater: electronUpdater.autoUpdater,
  version: app.getVersion(),
  enabled: app.isPackaged,
  log: (error) => console.error(error),
  onChange(state) {
    if (window && !window.isDestroyed()) window.setProgressBar(state.phase === 'downloading' ? state.percent / 100 : -1);
    for (const item of siteWindows()) item.webContents.send('desktop:changed', state);
    background.drawTray();
  },
});

/* ---------- Работа в фоне ---------- */

/** Кто ждёт свежий отчёт от сайта, открытого без окна. */
let waiting = null;

const background = createBackground({
  appId, minuteMs,
  icon: join(app.getAppPath(), 'build', 'icon.ico'),
  openWindow,
  isFocused: () => BrowserWindow.getFocusedWindow() !== null,
  probe,
  updateFromMenu: () => void updateFromMenu(),
  updateState: () => updates.get(),
  onChange(state) {
    for (const item of siteWindows()) item.webContents.send('desktop:background-changed', state);
  },
});

/** Прогресс могли изменить на телефоне. Открытое окно знает об этом само, без окна сайт загружается невидимо и сразу закрывается. */
async function probe() {
  if (window) return null;
  const hidden = new BrowserWindow(options(null));
  try {
    return await new Promise((resolve) => {
      waiting = { contents: hidden.webContents, resolve };
      setTimeout(resolve, PROBE_MS, null);
      hidden.loadURL(HOME).catch(() => resolve(null));
    });
  } finally {
    waiting = null;
    hidden.destroy();
  }
}

function takeReport(sender, value) {
  const report = readReport(value);
  // Невидимая страница сначала показывает старые данные: ждём, пока она обменяется с облаком.
  if (waiting?.contents === sender) { if (report.fresh) waiting.resolve(report); }
  else background.report(report);
}

for (const [channel, run] of Object.entries({
  'desktop:state': () => updates.get(),
  'desktop:check': () => updates.check(),
  'desktop:download': () => updates.download(),
  'desktop:install': () => updates.install(),
  'desktop:background': () => background.get(),
  'desktop:background-set': (_sender, patch) => background.set(readSettings(patch)),
  'desktop:report': takeReport,
  'desktop:menu': (sender) => { Menu.getApplicationMenu().popup({ window: BrowserWindow.fromWebContents(sender), x: 8, y: BAR_HEIGHT }); },
}))
  ipcMain.handle(channel, (event, value) => {
    if (!isTrustedSender(event.senderFrame, SITE)) throw new Error('Команда отклонена');
    return run(event.sender, value);
  });

/** Запасной путь через меню: работает, даже если сайт не открылся. */
async function updateFromMenu() {
  const ask = async (message, detail, ...buttons) => {
    const box = { type: 'info', title: 'WhiteRoom', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true };
    // Из меню у часов окна может не быть.
    const owner = activeWindow();
    return (await (owner ? dialog.showMessageBox(owner, box) : dialog.showMessageBox(box))).response === 0;
  };
  let state = await updates.check();
  if (state.phase === 'available' && (await ask(`Вышла версия ${state.next}`, `Сейчас установлена ${state.version}.`, 'Скачать', 'Позже')))
    state = await updates.download();
  if (state.phase === 'ready') {
    if (await ask(`Версия ${state.next} скачана и проверена`, 'Приложение закроется и откроется снова. Прогресс сохранится.', 'Установить и перезапустить', 'Позже')) updates.install();
  } else if (state.phase === 'current') await ask('Установлена последняя версия', `WhiteRoom ${state.version}`, 'Закрыть');
  else if (state.phase === 'error') await ask('Обновление не удалось', state.error, 'Закрыть');
  else if (state.phase === 'disabled') await ask('Обновления работают только в установленном приложении', '', 'Закрыть');
}

/* ---------- Окно ---------- */

const isColor = (value) => /^#[0-9a-f]{6}$/i.test(value);
const stateFile = () => join(app.getPath('userData'), 'window.json');

function savedState() {
  try {
    const state = JSON.parse(readFileSync(stateFile(), 'utf8')) ?? {};
    return { ...state, frame: isColor(state.frame) ? state.frame : undefined };
  } catch {
    return {};
  }
}
function readBounds({ x, y, width, height, maximized } = {}) {
  if (![x, y, width, height].every(Number.isInteger)) return null;
  const { workArea } = screen.getDisplayMatching({ x, y, width, height });
  // Второй монитор могли отключить: окно за краем экрана не открываем.
  const visible = x < workArea.x + workArea.width - 80 && x + width > workArea.x + 80 && y >= workArea.y - 20 && y < workArea.y + workArea.height - 40;
  return visible ? { x, y, width, height, maximized } : null;
}
function saveState(item, grown) {
  const { x, y, width, height } = item.getNormalBounds();
  const place = { x, y, width: width - grown.width, height: height - grown.height, maximized: item.isMaximized() };
  const old = savedState();
  try {
    writeFileSync(stateFile(), JSON.stringify(item === window ? { ...place, tree: old.tree, frame } : { ...old, tree: place, frame }));
  } catch (error) {
    console.error(error);
  }
}

const loadSite = () => void window?.loadURL(HOME).catch(() => { /* Страницу «Нет связи» откроет did-fail-load. */ });

let retry;
function showOffline() {
  window.loadURL(OFFLINE).catch((error) => console.error(error));
  clearInterval(retry);
  retry = setInterval(async () => {
    const answer = await net.fetch(HOME, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(RETRY_MS) }).catch(() => null);
    if (!answer?.ok || !window) return;
    clearInterval(retry);
    loadSite();
  }, RETRY_MS);
}

const options = (bounds) => ({
  width: 1280, height: 840, ...bounds,
  minWidth: 380, minHeight: 560,
  title: 'WhiteRoom', backgroundColor: frame, show: false,
  titleBarStyle: 'hidden', titleBarOverlay: overlay(),
  webPreferences: {
    preload: join(import.meta.dirname, 'preload.cjs'),
    contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
    webviewTag: false, devTools: !app.isPackaged, spellcheck: false,
  },
});

/** Общее для главного окна и окон с деревом: показ, цвет рамки, место на экране, меню правой кнопки. */
function prepare(item, bounds) {
  // При масштабе Windows 125% окно выходит на пару пикселей больше заказанного. Без поправки оно росло бы с каждым запуском.
  const actual = item.getNormalBounds();
  const grown = bounds ? { width: actual.width - bounds.width, height: actual.height - bounds.height } : { width: 0, height: 0 };
  if (bounds?.maximized) item.maximize();
  item.once('ready-to-show', () => item.show());
  const save = () => saveState(item, grown);
  item.on('close', save);
  // Вместе с главным окном Electron уничтожает дерево без события close.
  if (item !== window && window) {
    const main = window;
    main.on('close', save);
    item.on('closed', () => main.off('close', save));
  }
  const { webContents } = item;
  webContents.on('did-change-theme-color', (_event, color) => {
    if (!isColor(color)) return;
    frame = color;
    item.setBackgroundColor(frame);
    item.setTitleBarOverlay(overlay());
  });
  webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    if (!isEditable && !selectionText.trim()) return;
    Menu.buildFromTemplate([
      ...(isEditable ? [{ role: 'cut', label: 'Вырезать', enabled: editFlags.canCut }] : []),
      { role: 'copy', label: 'Копировать', enabled: editFlags.canCopy },
      ...(isEditable ? [{ role: 'paste', label: 'Вставить', enabled: editFlags.canPaste }] : []),
    ]).popup({ window: item });
  });
}

function createWindow() {
  const saved = savedState();
  frame = saved.frame ?? BACKGROUND;
  const bounds = readBounds(saved);
  window = new BrowserWindow(options(bounds));
  prepare(window, bounds);
  window.on('close', (event) => {
    if (quitting || !background.stays()) return;
    if (background.studying()) {
      event.preventDefault();
      window.hide();
    }
    background.closed();
  });
  // Windows завершает работу: окно с идущим блоком не должно её задерживать.
  window.on('session-end', () => {
    quitting = true;
    background.save();
  });
  window.on('closed', () => {
    clearInterval(retry);
    window = null;
    background.detach();
  });
  const { webContents } = window;
  webContents.on('did-fail-load', (_event, code, _text, url, isMainFrame) => {
    // -3: загрузку прервал следующий переход.
    if (isMainFrame && code !== -3 && isSite(url, SITE)) showOffline();
  });
  webContents.on('did-navigate', (_event, url, status) => {
    if (isSite(url, SITE) && status >= 400) showOffline();
    else if (isSite(url, SITE)) clearInterval(retry);
  });
  webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason !== 'clean-exit') loadSite();
  });
  loadSite();
}

function openWindow() {
  if (!window) return createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/** Место второго окна: где его оставили, а впервые чуть в стороне от главного. */
function treeBounds() {
  const saved = readBounds(savedState().tree);
  if (saved || !window) return saved;
  const { x, y, width, height } = window.getNormalBounds();
  return readBounds({ x: x + 48, y: y + 48, width, height });
}

/** Дерево с теми же ветками второй раз не открываем, а показываем уже открытое. */
function openTree(url) {
  const key = treeWindowKey(url, SITE);
  const [open] = [...trees].find(([item, first]) => treeWindowKey(item.webContents.getURL() || first, SITE) === key) ?? [];
  if (!open) return { action: 'allow', overrideBrowserWindowOptions: options(treeBounds()) };
  if (open.isMinimized()) open.restore();
  open.focus();
  return { action: 'deny' };
}

/** Окно показывает только сайт. Остальные ссылки открывает обычный браузер. */
app.on('web-contents-created', (_event, contents) => {
  const openOutside = (url) => {
    if (isExternal(url, SITE)) void shell.openExternal(url);
  };
  const guard = (details) => {
    if (isSite(details.url, SITE)) return;
    details.preventDefault();
    // На странице «Нет связи» ссылки заменяют команды: моста там нет.
    if (contents.getURL().startsWith('data:')) void (details.url === 'https://update.invalid/' ? updateFromMenu() : loadSite());
    else openOutside(details.url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', (details) => {
    if (details.isMainFrame && !isSite(details.url, SITE)) details.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (treeWindowKey(url, SITE) && isSite(contents.getURL(), SITE)) return openTree(url);
    openOutside(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (item, details) => {
    const bounds = treeBounds();
    trees.set(item, details.url);
    item.on('closed', () => trees.delete(item));
    prepare(item, bounds);
  });
});

function buildMenu() {
  const history = (step) => () => {
    const navigation = activeWindow()?.webContents.navigationHistory;
    if (step < 0 ? navigation?.canGoBack() : navigation?.canGoForward()) navigation[step < 0 ? 'goBack' : 'goForward']();
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'WhiteRoom',
      submenu: [
        { label: `Версия ${app.getVersion()}`, enabled: false },
        { label: 'Проверить обновления…', click: () => void updateFromMenu() },
        { type: 'separator' },
        { role: 'quit', label: 'Выход' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Назад', accelerator: 'Alt+Left', click: history(-1) },
        { label: 'Вперёд', accelerator: 'Alt+Right', click: history(1) },
        { label: 'Обновить страницу', accelerator: 'CmdOrCtrl+R', click: () => { const item = activeWindow(); if (isSite(item?.webContents.getURL(), SITE)) item.webContents.reload(); else loadSite(); } },
        { type: 'separator' },
        { role: 'zoomIn', label: 'Крупнее', accelerator: 'CmdOrCtrl+=' },
        { role: 'zoomOut', label: 'Мельче' },
        { role: 'resetZoom', label: 'Обычный размер' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Во весь экран' },
      ],
    },
  ]));
}

/* ---------- Запуск ---------- */

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    if (!argv.includes(BACKGROUND_FLAG)) openWindow();
  });
  app.on('before-quit', () => {
    quitting = true;
    background.save();
  });
  app.on('window-all-closed', () => {
    if (quitting || !background.stays()) app.quit();
  });
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, details) => answer(allowPermission(permission, details.requestingUrl, SITE)));
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => allowPermission(permission, origin, SITE));
    buildMenu();
    void background.start().catch((error) => console.error(error));
    if (!process.argv.includes(BACKGROUND_FLAG)) createWindow();
    setTimeout(() => void updates.check(), FIRST_CHECK_MS);
    setInterval(() => void updates.check(), CHECK_EVERY_MS);
  });
}
