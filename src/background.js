/** Жизнь без окна: автозапуск, значок у часов, наблюдение раз в минуту и напоминания. Правила напоминаний в watch.js. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, Menu, Notification, Tray } from 'electron';
import { createSense } from './sense.js';
import { describeDay, message, reminded, restoreDay, step } from './watch.js';

/** С этим ключом программу запускает Windows при входе: только значок, без окна. */
export const BACKGROUND_FLAG = '--background';
const DEFAULTS = { reminders: true, from: 10, to: 21, quietDay: null, introduced: false, autostartSet: false, trayShown: false };
const SAVE_EVERY = 5;
const REFRESH_GAMES_EVERY = 60;

const pad = (value) => String(value).padStart(2, '0');
const toDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/**
 * minuteMs: длина «минуты», короче бывает только в проверочной сборке.
 * probe: открыть сайт без окна и узнать свежий прогресс, его могли изменить на телефоне.
 */
export function createBackground({ appId, minuteMs, icon, openWindow, isFocused, probe, updateFromMenu, updateState, onChange }) {
  const file = () => join(app.getPath('userData'), 'background.json');
  const sense = createSense();
  let saved = { ...DEFAULTS };
  let day = restoreDay(null, toDay(new Date()));
  let report = null;
  let playing = false;
  let asking = false;
  let ticks = 0;
  let tray = null;
  /** Без ссылки сборщик мусора убирает уведомление вместе с обработчиком нажатия. */
  let shown = null;

  const login = { args: [BACKGROUND_FLAG], name: appId };
  const autostart = () => app.isPackaged && app.getLoginItemSettings(login).executableWillLaunchAtLogin;
  const setAutostart = (enabled) => { if (app.isPackaged) app.setLoginItemSettings({ ...login, openAtLogin: enabled, enabled }); };

  function save() {
    try {
      writeFileSync(file(), JSON.stringify({ ...saved, today: day, report: report && { ...report, focus: null } }));
    } catch (error) {
      console.error(error);
    }
  }
  function load() {
    try {
      const { today, report: last, ...settings } = JSON.parse(readFileSync(file(), 'utf8'));
      saved = { ...DEFAULTS, ...settings };
      day = restoreDay(today, toDay(new Date()));
      report = last ?? null;
    } catch { /* Первый запуск или повреждённый файл: остаются значения по умолчанию. */ }
  }

  const get = () => ({
    autostart: autostart(), reminders: saved.reminders, from: saved.from, to: saved.to, introduced: saved.introduced,
    playing, today: { pc: day.pc, game: day.game },
  });
  function changed() {
    save();
    drawTray();
    onChange(get());
  }
  function set({ autostart: launch, ...patch }) {
    if (launch !== undefined) setAutostart(launch);
    saved = { ...saved, ...patch };
    changed();
    return get();
  }

  function notify(title, body, buttons = []) {
    if (!Notification.isSupported()) return;
    shown?.close();
    shown = new Notification({ title, body, actions: buttons.map(({ text }) => ({ type: 'button', text })) });
    shown.on('click', openWindow);
    shown.on('action', ({ actionIndex }) => buttons[actionIndex]?.run());
    shown.show();
  }

  function drawTray() {
    if (!tray) return;
    const quiet = saved.quietDay === toDay(new Date());
    const { phase, next } = updateState();
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть WhiteRoom', click: openWindow },
      { label: describeDay(day), enabled: false },
      { type: 'separator' },
      { label: 'Напоминать о занятиях', type: 'checkbox', checked: saved.reminders, click: () => set({ reminders: !saved.reminders }) },
      { label: 'Сегодня не напоминать', type: 'checkbox', checked: quiet, enabled: saved.reminders, click: () => set({ quietDay: quiet ? null : toDay(new Date()) }) },
      { label: 'Запускать вместе с Windows', type: 'checkbox', checked: autostart(), enabled: app.isPackaged, click: () => set({ autostart: !autostart() }) },
      { type: 'separator' },
      { label: ['available', 'ready'].includes(phase) ? `Обновить до ${next}…` : 'Проверить обновления…', click: updateFromMenu },
      { label: 'Выход', click: () => app.quit() },
    ]));
  }

  async function remind(reason) {
    asking = true;
    try {
      const fresh = await probe();
      if (fresh) report = fresh;
      const needed = !(report.done && report.day === day.day) && report.focus === null;
      day = reminded(day, Date.now() / minuteMs, needed);
      if (needed) {
        const { title, body } = message(reason, report.next);
        notify(title, body, [
          { text: 'Открыть', run: openWindow },
          { text: 'Сегодня не напоминать', run: () => set({ quietDay: toDay(new Date()) }) },
        ]);
      }
      save();
    } finally {
      asking = false;
    }
  }

  function tick() {
    const date = new Date();
    if (ticks++ % REFRESH_GAMES_EVERY === 0) void sense.refreshGames();
    const seen = { ...sense.look(), now: date / minuteMs, day: toDay(date), hour: date.getHours(), focused: isFocused() };
    const result = step(day, seen, saved, report);
    day = result.state;
    playing = seen.playing;
    if (ticks % SAVE_EVERY === 0) save();
    drawTray();
    onChange(get());
    if (result.remind && !asking) void remind(result.remind).catch((error) => console.error(error));
  }

  return {
    get, set, drawTray, save,
    async start() {
      load();
      // Один раз: если потом выключат в настройках или в диспетчере задач, сама программа автозапуск не вернёт.
      if (app.isPackaged && !saved.autostartSet) {
        setAutostart(true);
        saved.autostartSet = true;
        save();
      }
      tray = new Tray(icon);
      tray.setToolTip('WhiteRoom');
      tray.on('click', openWindow);
      drawTray();
      await sense.ready;
      tick();
      setInterval(tick, minuteMs);
    },
    /** Остаться у часов, когда окно закрыли. Если выключить и автозапуск, и напоминания, это обычная программа. */
    stays: () => saved.reminders || autostart(),
    /** Идёт блок: таймер и сигнал живут в окне, поэтому его прячем, а не закрываем. */
    studying: () => report?.focus === 'running',
    report(next) {
      const finished = report?.focus === 'running' && next.focus === 'ended';
      report = next;
      save();
      if (finished && !isFocused()) notify('Блок закончен', 'Запиши, что получилось, пока помнишь.');
    },
    /** Окна больше нет, вместе с ним остановлен и незакрытый блок. */
    detach() {
      if (report) report = { ...report, focus: null };
    },
    closed() {
      if (saved.trayShown) return;
      notify('WhiteRoom остался у часов', 'Открыть или выключить его можно через значок возле часов.');
      saved.trayShown = true;
      save();
    },
  };
}
