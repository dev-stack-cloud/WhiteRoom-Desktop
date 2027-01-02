/** Проверочная сборка: отдельная программа «WhiteRoom Test», свой сайт и свой сервер обновлений. Настоящую установку не трогает. */
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';

const config = load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'));
const version = process.env.TEST_VERSION;
if (!version) throw new Error('Нужна переменная TEST_VERSION');

export default {
  ...config,
  appId: 'app.whiteroom.desktop.test',
  productName: 'WhiteRoom Test',
  directories: { ...config.directories, output: `release/test/${version}` },
  nsis: { ...config.nsis, artifactName: 'WhiteRoom-Test-${version}.${ext}' },
  publish: { provider: 'generic', url: 'http://127.0.0.1:4398' },
  extraMetadata: { name: 'whiteroom-desktop-test', productName: 'WhiteRoom Test', version, site: 'http://localhost:4399', appId: 'app.whiteroom.desktop.test', minuteMs: Number(process.env.TEST_MINUTE ?? 60_000) },
};
