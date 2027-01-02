/**
 * Единственный мост между сайтом и приложением. Наружу выходят пять команд без параметров и подписка.
 * api 2: сайт может открыть дерево вторым окном через window.open('#/map').
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('whiteroomDesktop', {
  api: 2,
  getState: () => ipcRenderer.invoke('desktop:state'),
  check: () => ipcRenderer.invoke('desktop:check'),
  download: () => ipcRenderer.invoke('desktop:download'),
  install: () => ipcRenderer.invoke('desktop:install'),
  menu: () => ipcRenderer.invoke('desktop:menu'),
  onState: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on('desktop:changed', handler);
    return () => ipcRenderer.removeListener('desktop:changed', handler);
  },
});
