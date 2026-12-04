const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('trayApi', {
  onState: (handler) => {
    const listener = (_event, state) => handler(state)
    ipcRenderer.on('leefy:tray-state', listener)
    return () => ipcRenderer.removeListener('leefy:tray-state', listener)
  },
  onProgress: (handler) => {
    const listener = (_event, progress) => handler(progress)
    ipcRenderer.on('leefy:tray-progress', listener)
    return () => ipcRenderer.removeListener('leefy:tray-progress', listener)
  },
  ready: () => ipcRenderer.send('leefy:tray-ready'),
  command: (command) => ipcRenderer.send('leefy:tray-command', command),
})