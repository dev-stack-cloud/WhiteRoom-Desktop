import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, screen, session, shell } from 'electron';
import electronUpdater from 'electron-updater';
import { allowPermission, isExternal, isSite, isTrustedSender, siteOrigin } from './policy.js';
import { createUpdates } from './updates.js';

const { site } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const SITE = siteOrigin(site);
const HOME = SITE + '/';
const BACKGROUND = '#07080b';
// Шапку рисует сайт (html[data-shell], --bar), система добавляет поверх неё только кнопки окна.
const BAR_HEIGHT = 44;
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 4 * 3_600_000;
const RETRY_MS = 5_000;
// Из памяти, а не файлом: защита file:// в сборке не даёт открыть страницу из архива приложения.
const OFFLINE = 'data:text/html;charset=utf-8;base64,' + readFileSync(new URL('offline.html', import.meta.url), 'base64');

app.enableSandbox();
app.setAppUserModelId('app.whiteroom.desktop');
// Тему выбирают в настройках сайта, пункт «Системная» должен видеть настоящую тему Windows.
nativeTheme.themeSource = 'system';

let window = null;
let frame = BACKGROUND;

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
    if (!window || window.isDestroyed()) return;
    window.setProgressBar(state.phase === 'downloading' ? state.percent / 100 : -1);
    if (isSite(window.webContents.getURL(), SITE)) window.webContents.send('desktop:changed', state);
  },
});

for (const [channel, run] of Object.entries({
  'desktop:state': () => updates.get(),
  'desktop:check': () => updates.check(),
  'desktop:download': () => updates.download(),
  'desktop:install': () => updates.install(),
  'desktop:menu': () => { Menu.getApplicationMenu().popup({ window, x: 8, y: BAR_HEIGHT }); },
}))
  ipcMain.handle(channel, (event) => {
    if (!isTrustedSender(event.senderFrame, SITE)) throw new Error('Команда отклонена');
    return run();
  });

/** Запасной путь через меню: работает, даже если сайт не открылся. */
async function updateFromMenu() {
  const ask = async (message, detail, ...buttons) =>
    (await dialog.showMessageBox(window, { type: 'info', title: 'WhiteRoom', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true })).response === 0;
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
function readBounds() {
  const { x, y, width, height, maximized } = savedState();
  if (![x, y, width, height].every(Number.isInteger)) return null;
  const { workArea } = screen.getDisplayMatching({ x, y, width, height });
  // Второй монитор могли отключить: окно за краем экрана не открываем.
  const visible = x < workArea.x + workArea.width - 80 && x + width > workArea.x + 80 && y >= workArea.y - 20 && y < workArea.y + workArea.height - 40;
  return visible ? { x, y, width, height, maximized } : null;
}
function saveState() {
  try {
    writeFileSync(stateFile(), JSON.stringify({ ...window.getNormalBounds(), maximized: window.isMaximized(), frame }));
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

function createWindow() {
  frame = savedState().frame ?? BACKGROUND;
  const bounds = readBounds();
  window = new BrowserWindow({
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
  if (bounds?.maximized) window.maximize();
  window.once('ready-to-show', () => window.show());
  window.on('close', saveState);
  window.on('closed', () => {
    clearInterval(retry);
    window = null;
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
  webContents.on('did-change-theme-color', (_event, color) => {
    if (!isColor(color)) return;
    frame = color;
    window.setBackgroundColor(frame);
    window.setTitleBarOverlay(overlay());
  });
  webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason !== 'clean-exit') loadSite();
  });
  webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    if (!isEditable && !selectionText.trim()) return;
    Menu.buildFromTemplate([
      ...(isEditable ? [{ role: 'cut', label: 'Вырезать', enabled: editFlags.canCut }] : []),
      { role: 'copy', label: 'Копировать', enabled: editFlags.canCopy },
      ...(isEditable ? [{ role: 'paste', label: 'Вставить', enabled: editFlags.canPaste }] : []),
    ]).popup({ window });
  });
  loadSite();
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
    openOutside(url);
    return { action: 'deny' };
  });
});

function buildMenu() {
  const history = (step) => () => {
    const navigation = window?.webContents.navigationHistory;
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
        { label: 'Обновить страницу', accelerator: 'CmdOrCtrl+R', click: () => (isSite(window?.webContents.getURL(), SITE) ? window.webContents.reload() : loadSite()) },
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
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, details) => answer(allowPermission(permission, details.requestingUrl, SITE)));
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => allowPermission(permission, origin, SITE));
    buildMenu();
    createWindow();
    setTimeout(() => void updates.check(), FIRST_CHECK_MS);
    setInterval(() => void updates.check(), CHECK_EVERY_MS);
  });
}
