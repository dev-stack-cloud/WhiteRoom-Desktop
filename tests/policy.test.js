import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowPermission, isExternal, isSite, isTrustedSender, siteOrigin, treeWindowKey } from '../src/policy.js';

const SITE = 'https://whiteroom01.vercel.app';

test('адрес сайта: https или свой компьютер', () => {
  assert.equal(siteOrigin(SITE + '/'), SITE);
  assert.equal(siteOrigin('http://localhost:4399'), 'http://localhost:4399');
  for (const bad of ['http://example.com', 'file:///c:/x.html', 'javascript:alert(1)', '', undefined]) assert.throws(() => siteOrigin(bad));
});

test('похожие адреса не считаются сайтом', () => {
  assert.ok(isSite(SITE + '/#/tree', SITE));
  for (const url of ['https://whiteroom01.vercel.app.evil.example/', 'https://whiteroom01.vercel.app@evil.example/', 'http://whiteroom01.vercel.app/', 'https://x.whiteroom01.vercel.app/', 'file:///whiteroom01.vercel.app', 'about:blank'])
    assert.equal(isSite(url, SITE), false, url);
});

test('второе окно только для дерева на сайте', () => {
  assert.equal(treeWindowKey(SITE + '/#/map', SITE), '#/map');
  assert.equal(treeWindowKey(SITE + '/#/map/MF?node=M10', SITE), '#/map/MF');
  for (const url of [SITE + '/', SITE + '/#/tree', SITE + '/#/mapx', SITE + '/#/map/../x', SITE + '/map', 'https://evil.example/#/map', 'about:blank#/map', 'мусор'])
    assert.equal(treeWindowKey(url, SITE), null, url);
});

test('в браузер уходят только веб-ссылки', () => {
  assert.ok(isExternal('https://ru.khanacademy.org/math', SITE));
  for (const url of ['file:///C:/Windows/System32/calc.exe', 'ms-settings:privacy', 'javascript:alert(1)', 'http://example.com/', 'whiteroom://x', 'мусор'])
    assert.equal(isExternal(url, SITE), false, url);
});

test('команды только от главной страницы сайта', () => {
  assert.ok(isTrustedSender({ url: SITE + '/', parent: null }, SITE));
  assert.equal(isTrustedSender({ url: SITE + '/', parent: {} }, SITE), false);
  assert.equal(isTrustedSender({ url: 'https://evil.example/', parent: null }, SITE), false);
  assert.equal(isTrustedSender({ url: 'file:///offline.html', parent: null }, SITE), false);
  assert.equal(isTrustedSender(null, SITE), false);
});

test('разрешения выдаются по списку', () => {
  assert.ok(allowPermission('screen-wake-lock', SITE + '/', SITE));
  for (const name of ['media', 'geolocation', 'notifications', 'openExternal', 'hid']) assert.equal(allowPermission(name, SITE + '/', SITE), false, name);
  assert.equal(allowPermission('fullscreen', 'https://evil.example/', SITE), false);
});
