/**
 * Когда напоминать о занятии. Чистый код без Electron: раз в минуту получает наблюдение и отвечает, пора ли.
 * Время считается в минутах. Названия программ сюда не попадают, только «идёт игра» и «человек за компьютером».
 */
const AWAY_S = 300;
const PRESENT_S = 60;
const WORK_MIN = 20;
/** Короче бывает случайный запуск. */
const GAME_MIN = 15;
/** Игру могли свернуть на минуту, поэтому конец засчитывается не сразу. */
const GAME_OVER_MIN = 3;
const GAME_FORGET_MIN = 30;
const GAP_MIN = 90;
const GAP_AFTER_GAME_MIN = 30;
const PER_DAY = 3;

const freshDay = (day, lastShown = 0) => ({ day, pc: 0, game: 0, shown: 0, lastShown, streak: 0, session: 0, lastGame: 0 });

/** Сохранённый день после перезапуска: серия и текущая игра начинаются заново. */
export const restoreDay = (saved, day) =>
  saved?.day === day && [saved.pc, saved.game, saved.shown, saved.lastShown].every(Number.isFinite)
    ? { ...freshDay(day, saved.lastShown), pc: saved.pc, game: saved.game, shown: saved.shown }
    : freshDay(day);

/**
 * seen: { now, day, hour, idle (секунды), locked, playing, busy (полный экран или показ), focused (открыт WhiteRoom) }
 * report: { day, done, focus, next } с сайта или null, если в аккаунт не вошли.
 */
export function step(previous, seen, settings, report) {
  const state = previous.day === seen.day ? { ...previous } : freshDay(seen.day, previous.lastShown);
  const playing = seen.playing && !seen.locked;
  const away = seen.locked || (!playing && seen.idle >= AWAY_S);

  if (playing) {
    state.game++;
    state.session++;
    state.lastGame = seen.now;
    state.streak = 0;
  } else {
    if (!away) state.pc++;
    state.streak = away || seen.busy || seen.focused ? 0 : state.streak + 1;
    const since = seen.now - state.lastGame;
    if (since >= GAME_FORGET_MIN || (since >= GAME_OVER_MIN && state.session < GAME_MIN)) state.session = 0;
  }

  const gameOver = state.session >= GAME_MIN && seen.now - state.lastGame >= GAME_OVER_MIN;
  const reason = gameOver ? 'game' : state.streak >= WORK_MIN ? 'pc' : null;
  const present = !playing && !away && seen.idle < PRESENT_S && !seen.busy && !seen.focused;
  const wanted = settings.reminders && settings.quietDay !== seen.day && seen.hour >= settings.from && seen.hour < settings.to;
  const studying = !report || report.focus !== null || (report.done && report.day === seen.day);
  const rested = state.shown < PER_DAY && seen.now - state.lastShown >= (reason === 'game' ? GAP_AFTER_GAME_MIN : GAP_MIN);
  return { state, remind: reason && present && wanted && !studying && rested ? reason : null };
}

/** counted: false, когда напоминание отменила проверка. Пауза до следующей попытки всё равно нужна. */
export const reminded = (state, now, counted = true) => ({ ...state, shown: state.shown + Number(counted), lastShown: now, streak: 0, session: 0 });

export const message = (reason, next) => ({
  title: reason === 'game' ? 'Игра закончилась' : 'Время для одного блока',
  body: `${reason === 'game' ? 'Самое время для одного блока' : '15 минут, и на сегодня хватит'}${next ? `. Следующий шаг: ${next}` : ''}.`,
});

const minutes = (value) => (value < 60 ? `${value} мин` : `${Math.floor(value / 60)} ч${value % 60 ? ` ${value % 60} мин` : ''}`);
export const describeDay = ({ pc, game }) => `Сегодня: ${minutes(pc + game)} за компьютером${game ? `, из них игра ${minutes(game)}` : ''}`;

/* ---------- Что считать игрой ---------- */

const FOLDERS = /\\(steamapps\\common|epic games|riot games|xboxgames|gog games|gog galaxy\\games|ea games|ubisoft game launcher\\games|\.minecraft|roblox\\versions)\\/i;
/** Редакторы и установщики лежат рядом с играми, и Windows иногда принимает их за игры. */
const TOOLS = /studio|editor|launcher|blender|unity|godot|wallpaper|setup|install|crash/i;

/** known: пути, которые игровая панель Windows уже распознала как игры. */
export function isGame(path, known = new Set()) {
  if (!path || TOOLS.test(path.slice(path.lastIndexOf('\\') + 1))) return false;
  return FOLDERS.test(path) || known.has(path.toLowerCase());
}
export const parseKnownGames = (output) =>
  new Set([...output.matchAll(/MatchedExeFullPath\s+REG_SZ\s+(.+?)\s*$/gm)].map((match) => match[1].toLowerCase()));
