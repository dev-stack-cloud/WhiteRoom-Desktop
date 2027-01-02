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

const PERMISSIONS = new Set(['screen-wake-lock', 'fullscreen', 'persistent-storage']);
export const allowPermission = (permission, url, origin) => PERMISSIONS.has(permission) && isSite(url, origin);
