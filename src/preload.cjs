/**
 * Единственный мост между сайтом и приложением.
 * api 2: сайт может открыть дерево вторым окном через window.open('#/map').
 * api 3: фоновая работа. Параметры есть только у setBackground и report, их проверяет src/policy.js.
 */
const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel) => (listener) => {
  const handler = (_event, value) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('whiteroomDesktop', {
  api: 3,
  getState: () => ipcRenderer.invoke('desktop:state'),
  check: () => ipcRenderer.invoke('desktop:check'),
  download: () => ipcRenderer.invoke('desktop:download'),
  install: () => ipcRenderer.invoke('desktop:install'),
  menu: () => ipcRenderer.invoke('desktop:menu'),
  onState: subscribe('desktop:changed'),
  getBackground: () => ipcRenderer.invoke('desktop:background'),
  setBackground: (patch) => ipcRenderer.invoke('desktop:background-set', patch),
  onBackground: subscribe('desktop:background-changed'),
  report: (day) => ipcRenderer.invoke('desktop:report', day),
});
