import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeDay, isGame, message, parseKnownGames, reminded, restoreDay, step } from '../src/watch.js';

const DAY = '2027-01-02';
const settings = { reminders: true, from: 10, to: 21, quietDay: null };
const report = { day: DAY, done: false, focus: null, next: 'Рациональные числа' };
const START = 30_000_000;

/** Прогоняет минуты подряд и возвращает, на какой минуте и почему пришло напоминание. */
function run(minutes, { from = restoreDay(null, DAY), options = settings, site = report } = {}) {
  let state = from;
  const reminders = [];
  minutes.forEach((seen, i) => {
    const now = START + i;
    const result = step(state, { now, day: DAY, hour: 15, idle: 0, locked: false, playing: false, busy: false, focused: false, ...seen }, options, site);
    state = result.state;
    if (result.remind) {
      reminders.push([i + 1, result.remind]);
      state = reminded(state, now);
    }
  });
  return { state, reminders };
}
const many = (count, seen = {}) => Array.from({ length: count }, () => seen);

test('напоминает после 20 минут за компьютером и не чаще, чем раз в полтора часа', () => {
  const { reminders } = run(many(300));
  assert.deepEqual(reminders, [[20, 'pc'], [110, 'pc'], [200, 'pc']]);
});

test('во время игры молчит, а после неё предлагает блок', () => {
  const { state, reminders } = run([...many(10), ...many(60, { playing: true }), ...many(5)]);
  assert.deepEqual(reminders, [[73, 'game']]);
  assert.equal(state.game, 60);
  assert.equal(state.pc, 15);
});

test('свёрнутая на пару минут игра не считается законченной', () => {
  const { reminders } = run([...many(30, { playing: true }), ...many(2), ...many(30, { playing: true })]);
  assert.deepEqual(reminders, []);
});

test('короткий запуск игры не даёт напоминания про игру', () => {
  const { reminders } = run([...many(5, { playing: true }), ...many(15)]);
  assert.deepEqual(reminders, []);
});

test('молчит, когда человека нет, экран занят или открыт WhiteRoom', () => {
  for (const seen of [{ idle: 600 }, { locked: true }, { busy: true }, { focused: true }]) assert.deepEqual(run(many(60, seen)).reminders, [], JSON.stringify(seen));
  assert.equal(run(many(60, { idle: 600 })).state.pc, 0);
});

test('молчит ночью, по выключателю, в тихий день и когда блок сделан или идёт', () => {
  assert.deepEqual(run(many(60, { hour: 23 })).reminders, []);
  assert.deepEqual(run(many(60, { hour: 21 })).reminders, []);
  assert.deepEqual(run(many(60), { options: { ...settings, reminders: false } }).reminders, []);
  assert.deepEqual(run(many(60), { options: { ...settings, quietDay: DAY } }).reminders, []);
  assert.deepEqual(run(many(60), { site: { ...report, done: true } }).reminders, []);
  assert.deepEqual(run(many(60), { site: { ...report, focus: 'running' } }).reminders, []);
  assert.deepEqual(run(many(60), { site: null }).reminders, []);
  assert.equal(run(many(60), { site: { ...report, day: '2027-01-01', done: true } }).reminders.length, 1);
});

test('новый день обнуляет счёт, перезапуск его сохраняет', () => {
  const { state } = run([...many(30), ...many(20, { playing: true })]);
  const saved = JSON.parse(JSON.stringify(state));
  assert.deepEqual([restoreDay(saved, DAY).pc, restoreDay(saved, DAY).game, restoreDay(saved, DAY).shown], [30, 20, 1]);
  assert.equal(restoreDay(saved, '2027-01-03').pc, 0);
  assert.equal(restoreDay({ day: DAY, pc: 'x' }, DAY).pc, 0);
  assert.equal(step(state, { now: START + 999, day: '2027-01-03', hour: 12, idle: 0 }, settings, report).state.pc, 1);
});

test('игры узнаются по папке и по списку Windows, редакторы играми не считаются', () => {
  const known = parseKnownGames('HKEY_CURRENT_USER\\System\\GameConfigStore\\Children\\1\r\n    MatchedExeFullPath    REG_SZ    D:\\Games\\My Game\\Game.exe\r\n\r\nEnd of search: 1 match(es) found.\r\n');
  assert.deepEqual([...known], ['d:\\games\\my game\\game.exe']);
  assert.ok(isGame('D:\\Games\\My Game\\game.exe', known));
  assert.ok(isGame('G:\\SteamLibrary\\steamapps\\common\\dota 2 beta\\game\\bin\\win64\\dota2.exe'));
  assert.ok(isGame('C:\\Users\\a\\AppData\\Local\\Roblox\\Versions\\version-1\\RobloxPlayerBeta.exe'));
  assert.ok(!isGame('C:\\Users\\a\\AppData\\Local\\Roblox\\Versions\\version-1\\RobloxStudioBeta.exe', new Set(['c:\\users\\a\\appdata\\local\\roblox\\versions\\version-1\\robloxstudiobeta.exe'])));
  assert.ok(!isGame('C:\\Program Files\\Epic Games\\UE_4.27\\Engine\\Binaries\\Win64\\UE4Editor.exe'));
  assert.ok(!isGame('C:\\Windows\\explorer.exe', known) && !isGame(null, known));
});

test('тексты', () => {
  assert.equal(message('game', 'Рациональные числа').body, 'Самое время для одного блока. Следующий шаг: Рациональные числа.');
  assert.equal(message('pc', null).body, '15 минут, и на сегодня хватит.');
  assert.equal(describeDay({ pc: 70, game: 120 }), 'Сегодня: 3 ч 10 мин за компьютером, из них игра 2 ч');
  assert.equal(describeDay({ pc: 5, game: 0 }), 'Сегодня: 5 мин за компьютером');
});
