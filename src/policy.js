/** Правила доверия. Чистые функции без Electron, поэтому проверяются обычными тестами. */

const parse = (value) => {
  try { return new URL(value); } catch { return null; }
};

/** Адрес сайта задаётся при сборке. Без https годится только свой компьютер, для проверок. */
export function siteOrigin(value) {
  const url = parse(value);
  const local = url?.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!url || (url.protocol !== 'https:' && !local)) throw new Error('Неверный адрес сайта: ' + value);
  return url.origin;
}

export const isSite = (value, origin) => parse(value)?.origin === origin;

/** Ключ второго окна: какие ветки дерева в нём открыты. Остальные страницы сайта второго окна не получают. */
export const treeWindowKey = (value, origin) => (isSite(value, origin) && /^#\/map(\/[A-Z]+)?(?=$|\?)/.exec(new URL(value).hash)?.[0]) || null;

/** В браузер пользователя уходят только обычные веб-ссылки: file:, ms-settings: и подобное могут запускать программы. */
export const isExternal = (value, origin) => parse(value)?.protocol === 'https:' || isSite(value, origin);

/** Команды принимаются только от главной страницы сайта, не от вложенных рамок и чужих адресов. */
export const isTrustedSender = (frame, origin) => Boolean(frame && frame.parent === null && isSite(frame.url, origin));

/* Сайт удалённый, поэтому из его данных берутся только ожидаемые поля ожидаемого вида. */

const LIMIT = 120;
const isHour = (value) => Number.isInteger(value) && value >= 0 && value <= 24;

/** Отчёт о дне: сделан ли блок, идёт ли таймер, что дальше. */
export function readReport(value) {
  const { day, done, focus, next, fresh } = value ?? {};
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof done !== 'boolean' || typeof fresh !== 'boolean') throw new Error('Неверный отчёт');
  if (![null, 'running', 'paused', 'ended'].includes(focus) || (next !== null && typeof next !== 'string')) throw new Error('Неверный отчёт');
  return { day, done, focus, next: next && next.replace(/\s+/g, ' ').slice(0, LIMIT), fresh };
}

/** Настройки фоновой работы. Неизвестные поля отбрасываются. */
export function readSettings(value) {
  const patch = {};
  for (const key of ['autostart', 'reminders', 'introduced']) if (typeof value?.[key] === 'boolean') patch[key] = value[key];
  if (isHour(value?.from) && isHour(value?.to) && value.from < value.to) Object.assign(patch, { from: value.from, to: value.to });
  return patch;
}

const PERMISSIONS = new Set(['screen-wake-lock', 'fullscreen', 'persistent-storage']);
export const allowPermission = (permission, url, origin) => PERMISSIONS.has(permission) && isSite(url, origin);
