/**
 * Что происходит на компьютере: идёт ли игра, есть ли человек. Имя программы нужно только для сравнения
 * со списком игр, оно не сохраняется и никуда не передаётся. Окна, клавиши и экран не читаются.
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { powerMonitor } from 'electron';
import { isGame, parseKnownGames } from './watch.js';

const QUERY_LIMITED_INFORMATION = 0x1000;
/** SHQueryUserNotificationState: полный экран, игра Direct3D, показ презентации. */
const BUSY = 2, DIRECT3D = 3, PRESENTATION = 4;
const PATH_CHARS = 1024;

async function loadWindows() {
  const { default: koffi } = await import('koffi');
  const user32 = koffi.load('user32.dll'), kernel32 = koffi.load('kernel32.dll'), shell32 = koffi.load('shell32.dll');
  const foreground = user32.func('void* __stdcall GetForegroundWindow()');
  const processOf = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void* window, _Out_ uint32_t* id)');
  const open = kernel32.func('void* __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t id)');
  const pathOf = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void* process, uint32_t flags, _Out_ uint16_t* path, _Inout_ uint32_t* size)');
  const close = kernel32.func('bool __stdcall CloseHandle(void* handle)');
  const query = shell32.func('int32_t __stdcall SHQueryUserNotificationState(_Out_ int32_t* state)');
  return {
    screenState() {
      const state = [0];
      return query(state) === 0 ? state[0] : 0;
    },
    activeProgram() {
      const window = foreground();
      if (!window) return null;
      const id = [0];
      processOf(window, id);
      const handle = id[0] ? open(QUERY_LIMITED_INFORMATION, false, id[0]) : null;
      if (!handle) return null;
      try {
        const buffer = new Uint16Array(PATH_CHARS), size = [PATH_CHARS];
        return pathOf(handle, 0, buffer, size) ? String.fromCharCode(...buffer.subarray(0, size[0])) : null;
      } finally {
        close(handle);
      }
    },
  };
}

export function createSense(log = console.error) {
  let windows = null;
  let known = new Set();
  // Без этой библиотеки напоминания работают, но игру не узнают. Тогда их прячет сама Windows, режим «Не беспокоить».
  const ready = process.platform === 'win32' ? loadWindows().then((api) => { windows = api; }).catch(log) : Promise.resolve();
  return {
    ready,
    /** Список игр, который ведёт игровая панель Windows. */
    refreshGames: () => new Promise((resolve) => {
      const reg = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
      execFile(reg, ['query', 'HKCU\\System\\GameConfigStore\\Children', '/s', '/v', 'MatchedExeFullPath'], { windowsHide: true, timeout: 10_000 }, (error, output) => {
        // Игр ещё не было, ветки реестра нет: это не ошибка.
        if (!error) known = parseKnownGames(output);
        resolve();
      });
    }),
    look() {
      const seen = { idle: powerMonitor.getSystemIdleTime(), locked: powerMonitor.getSystemIdleState(60) === 'locked', playing: false, busy: false };
      try {
        const screen = windows?.screenState() ?? 0;
        seen.playing = screen === DIRECT3D || isGame(windows?.activeProgram(), known);
        seen.busy = screen === BUSY || screen === PRESENTATION;
      } catch (error) {
        log(error);
      }
      return seen;
    },
  };
}
