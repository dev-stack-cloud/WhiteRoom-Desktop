/**
 * Проверка установки и обновления на настоящей Windows: npm run test:update
 * Ставит «WhiteRoom Test» 1.0.0, обновляет до 1.0.1 кнопкой на сайте, проверяет данные и удаляет всё за собой.
 * Перед запуском собери обе версии и подними сайт на http://localhost:4399, порядок описан в README.md.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const OLD = '1.0.0', NEW = '1.0.1', NAME = 'WhiteRoom Test', PORT = 9333;
const INSTALL = join(process.env.LOCALAPPDATA, 'Programs', 'whiteroom-desktop-test');
const EXE = join(INSTALL, NAME + '.exe');
const DATA = join(process.env.APPDATA, NAME);
const CACHE = join(process.env.LOCALAPPDATA, 'whiteroom-desktop-test-updater');
const folder = (version) => join(ROOT, 'release', 'test', version);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what, check, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    const value = await Promise.resolve().then(check).catch(() => null);
    if (value) return value;
  }
  throw new Error('Не дождались: ' + what);
}
let failed = 0;
const ok = (what, pass, extra = '') => {
  if (!pass) failed++;
  console.log(`${pass ? 'OK  ' : 'СБОЙ'} ${what}${extra ? ': ' + extra : ''}`);
};
const powershell = (script) => execFileSync('powershell', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], { encoding: 'utf8' }).trim();
const fileVersion = () => powershell(`(Get-Item '${EXE}').VersionInfo.ProductVersion`).replace(/(\d+\.\d+\.\d+).*/, '$1');
const processes = () => Number(powershell(`@(Get-Process | Where-Object Path -eq '${EXE}').Count`));
const stop = () => powershell(`Get-Process | Where-Object Path -eq '${EXE}' | Stop-Process -Force`);

/* Сервер обновлений. В режиме corrupt меняет один байт установщика, размер остаётся прежним. */
let corrupt = false;
const requests = [];
const feed = createServer((request, response) => {
  const file = join(folder(NEW), basename(decodeURIComponent(request.url.split('?')[0])));
  requests.push(`${basename(file)}${request.headers.range ? ' (частями)' : ''}`);
  if (!existsSync(file) || (corrupt && file.endsWith('.blockmap'))) return void response.writeHead(404).end();
  if (corrupt && file.endsWith('.exe')) {
    const bytes = readFileSync(file);
    bytes[bytes.length >> 1] ^= 0xff;
    return void response.writeHead(200, { 'Content-Length': bytes.length }).end(bytes);
  }
  const { size } = statSync(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  if (!range) return void createReadStream(file).pipe(response.writeHead(200, { 'Content-Length': size }));
  const start = Number(range[1]), end = range[2] ? Number(range[2]) : size - 1;
  createReadStream(file, { start, end }).pipe(response.writeHead(206, { 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}` }));
}).listen(4398, '127.0.0.1');

/* Управление окном через протокол отладки. */
async function connect() {
  const page = await until('окно приложения', async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((target) => target.type === 'page' && target.url.startsWith('http')));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => { const message = JSON.parse(data); pending.get(message.id)?.(message); };
  const send = (method, params = {}) => new Promise((resolve) => { pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => {
    const { result } = await send('Runtime.evaluate', { expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'ошибка страницы');
    return result.result.value;
  };
  return { js, send, close: () => socket.close() };
}
const launch = async () => {
  spawn(EXE, [`--remote-debugging-port=${PORT}`], { detached: true, stdio: 'ignore' }).unref();
  return connect();
};
const panel = `const panel=document.querySelector('[aria-labelledby=desktop-title]');const text=panel?.innerText??'';const button=panel?.querySelector('button');`;
const openProfile = async (app) => {
  await app.js(`location.hash='#/settings'`);
  await until('панель приложения', () => app.js(panel + `return text`));
};

function cleanup() {
  if (existsSync(EXE)) stop();
  const uninstaller = join(INSTALL, `Uninstall ${NAME}.exe`);
  if (existsSync(uninstaller)) execFileSync(uninstaller, ['/S', `_?=${INSTALL}`]);
  for (const path of [INSTALL, DATA, CACHE]) rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

try {
  cleanup();
  console.log(`\nУстановка ${OLD}`);
  execFileSync(join(folder(OLD), `WhiteRoom-Test-${OLD}.exe`), ['/S']);
  ok('программа установлена', existsSync(EXE), fileVersion());
  const links = powershell(`@([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) | ForEach-Object { Test-Path (Join-Path $_ '${NAME}.lnk') }`).split(/\s+/);
  ok('ярлыки на рабочем столе и в меню Пуск', links.every((value) => value === 'True'));
  ok('запись в списке программ Windows', powershell(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' | Where-Object DisplayName -like '${NAME}*').DisplayVersion`) === OLD);

  console.log('\nПервый запуск');
  let app = await launch();
  await until('экран входа', () => app.js(`return document.querySelector('h1')?.innerText==='Вход'`));
  const inside = await app.js(`return {require:typeof require,process:typeof process,bridge:Object.keys(window.whiteroomDesktop).sort().join(),reset:!!document.querySelector('a[href="/?reset=1"]')}`);
  ok('Node недоступен сайту', inside.require === 'undefined' && inside.process === 'undefined');
  ok('мост отдаёт только свои команды', inside.bridge === 'api,check,download,getState,install,menu,onState', inside.bridge);
  ok('смена пароля ведёт в браузер', inside.reset);
  ok('запрещённые разрешения отклоняются', (await app.js(`return (await navigator.permissions.query({name:'geolocation'})).state`)) === 'denied');
  const frame = await app.js(`const f=document.createElement('iframe');f.src='about:blank';document.body.append(f);const r=typeof f.contentWindow.whiteroomDesktop;f.remove();return r`);
  ok('вложенная рамка не получает мост', frame === 'undefined');
  await app.js(`location.href='file:///C:/Windows/win.ini'`).catch(() => {});
  await app.js(`window.open('file:///C:/Windows/System32/calc.exe')`).catch(() => {});
  await wait(500);
  ok('переход на файл компьютера заблокирован', (await app.js('return location.origin')) === 'http://localhost:4399');

  // Вход: сохранённая сессия того же вида, что создаёт Supabase. Сеть к Supabase в проверке закрыта.
  const user = '11111111-2222-4333-8444-555555555555';
  await app.js(`const code=await (await fetch(document.querySelector('script[type=module]').src)).text();const ref=code.match(/https:\\/\\/([a-z0-9]{20})\\.supabase\\.co/)[1];
    localStorage.setItem('sb-'+ref+'-auth-token',JSON.stringify({access_token:'a.b.c',refresh_token:'test',token_type:'bearer',expires_in:86400,expires_at:Math.floor(Date.now()/1000)+86400,user:{id:'${user}',email:'test@example.com',aud:'authenticated',app_metadata:{},user_metadata:{},created_at:'2027-01-01T00:00:00Z'}}));location.reload()`);
  await until('вход выполнен', () => app.js(`return !document.querySelector('.login')&&!!document.querySelector('main h1')`));
  await openProfile(app);
  await app.js(`document.querySelectorAll('input.switch').forEach((item)=>item.click())`);
  const sound = await app.js(`await new Promise(r=>setTimeout(r,500));return [...document.querySelectorAll('input.switch')].map((item)=>item.checked).join()`);
  ok('версия видна в настройках', (await app.js(panel + 'return text')).includes(OLD));

  const targets = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).filter((target) => target.type === 'page');
  const openTree = () => app.js(`window.open('/#/map/M')`);
  await openTree();
  const tree = await until('второе окно', async () => (await targets()).find((target) => target.url.endsWith('/#/map/M')));
  await openTree();
  await wait(700);
  ok('дерево открывается вторым окном, и только одним', (await targets()).length === 2);
  await fetch(`http://127.0.0.1:${PORT}/json/close/${tree.id}`);
  await until('второе окно закрыто', async () => (await targets()).length === 1);
  ok('главное окно остаётся после закрытия дерева', await app.js('return true'));

  console.log('\nПодменённый файл обновления');
  corrupt = true;
  await app.js(panel + `button.click()`);
  await until('новая версия найдена', () => app.js(panel + `return text.includes('Вышла версия ${NEW}')&&button.innerText==='Обновить'`));
  await app.js(panel + `button.click()`);
  await until('отказ', () => app.js(panel + `return text.includes('целостности и удалён')`), 60_000);
  ok('файл с другой контрольной суммой отвергнут', fileVersion() === OLD);

  console.log(`\nОбновление до ${NEW}`);
  corrupt = false;
  requests.length = 0;
  await app.js(panel + `button.click()`);
  await until('новая версия найдена', () => app.js(panel + `return button.innerText==='Обновить'`));
  await app.js(`window.seen=new Set();whiteroomDesktop.onState(s=>s.phase==='downloading'&&seen.add(s.percent));` + panel + `button.click()`);
  await until('файл скачан и проверен', () => app.js(panel + `return button.innerText==='Установить и перезапустить'`), 60_000);
  ok('прогресс загрузки показан', (await app.js('return seen.size')) > 0, `${await app.js('return seen.size')} значений, запросы: ${[...new Set(requests)].join(', ')}`);
  if (process.env.SHOT) await import('node:fs').then(async (fs) => fs.writeFileSync(process.env.SHOT, Buffer.from((await app.send('Page.captureScreenshot')).result.data, 'base64')));
  void app.js(panel + `button.click()`).catch(() => {});
  await until('установка новой версии', () => existsSync(EXE) && fileVersion() === NEW, 90_000);
  await until('перезапуск', () => processes() > 0, 60_000);
  ok('новая версия установлена и запустилась сама', true, fileVersion());

  console.log('\nДанные после обновления');
  await wait(3000);
  app.close();
  powershell(`Get-Process | Where-Object { $_.Path -eq '${EXE}' -and $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }`);
  await until('закрытие окна', () => processes() === 0);
  app = await launch();
  await until('главный экран без повторного входа', () => app.js(`return !document.querySelector('.login')&&!!document.querySelector('main h1')`));
  ok('вход сохранился', true);
  await openProfile(app);
  const after = await app.js(panel + `return {text,sound:[...document.querySelectorAll('input.switch')].map((item)=>item.checked).join(),account:document.body.innerText.includes('test@example.com')}`);
  ok('настройки и аккаунт сохранились', after.sound === sound && after.account);
  ok('показана новая версия', after.text.includes(NEW));
  ok('размер окна запоминается', existsSync(join(DATA, 'window.json')));
  app.close();
} catch (error) {
  failed++;
  console.log('СБОЙ', error.message);
} finally {
  feed.closeAllConnections();
  feed.close();
  if (!process.env.KEEP) cleanup();
  ok('проверочная программа удалена', Boolean(process.env.KEEP) || !existsSync(INSTALL));
  console.log(failed ? `\nИтог: сбоев ${failed}` : '\nИтог: все проверки пройдены');
  process.exit(failed ? 1 : 0);
}
