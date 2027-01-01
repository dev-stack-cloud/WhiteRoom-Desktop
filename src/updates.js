/**
 * Обновления приложения. Сайт обновляется сам через Vercel, здесь только оболочка.
 * Целостность проверяет electron-updater: SHA-512 скачанного файла сверяется со значением из latest.yml,
 * файл с другой суммой удаляется и не запускается.
 */
const BUSY = new Set(['checking', 'downloading', 'ready', 'installing']);

export function describeError(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
  if (/CHECKSUM|sha512/i.test(text)) return 'Файл обновления не прошёл проверку целостности и удалён. Попробуй ещё раз.';
  if (/ENOSPC/.test(text)) return 'Не хватает места на диске.';
  if (/ERR_INTERNET|ERR_NETWORK|ERR_NAME|ERR_CONNECTION|ERR_TIMED|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/.test(text)) return 'Нет связи с сервером обновлений.';
  return 'Не удалось обновить приложение. Попробуй позже.';
}

/** Релизов ещё нет: это не ошибка. */
const noReleases = (error) => ['ERR_UPDATER_NO_PUBLISHED_VERSIONS', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND'].includes(error?.code);

export function createUpdates({ updater, version, enabled, log = () => {}, onChange = () => {} }) {
  let state = { phase: enabled ? 'idle' : 'disabled', version, next: null, percent: 0, error: null, checkedAt: null };
  const set = (patch) => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const fail = (error) => {
    log(error);
    if (noReleases(error)) set({ phase: 'current', error: null, checkedAt: Date.now() });
    else set({ phase: 'error', error: describeError(error) });
  };

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.on('update-available', (info) => set({ phase: 'available', next: info.version, checkedAt: Date.now() }));
  updater.on('update-not-available', () => set({ phase: 'current', next: null, checkedAt: Date.now() }));
  updater.on('download-progress', ({ percent }) => {
    if (state.phase === 'downloading') set({ percent: Math.min(100, Math.round(percent)) });
  });
  updater.on('update-downloaded', (info) => set({ phase: 'ready', next: info.version, percent: 100 }));
  updater.on('error', fail);

  return {
    get: () => state,
    async check() {
      if (!enabled || BUSY.has(state.phase)) return state;
      set({ phase: 'checking', error: null });
      await updater.checkForUpdates().catch(fail);
      return state;
    },
    async download() {
      if (!enabled || BUSY.has(state.phase)) return state;
      // После ошибки адрес файла мог устареть, поэтому сведения о версии берутся заново.
      if (state.phase !== 'available') await this.check();
      if (state.phase !== 'available') return state;
      set({ phase: 'downloading', percent: 0, error: null });
      await updater.downloadUpdate().catch(fail);
      return state;
    },
    install() {
      if (state.phase !== 'ready') return state;
      set({ phase: 'installing' });
      // Тихая установка поверх текущей и запуск новой версии.
      setImmediate(() => updater.quitAndInstall(true, true));
      return state;
    },
  };
}
