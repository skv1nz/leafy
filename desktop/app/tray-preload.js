const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('trayApi', {
  onState: (handler) => {
    const listener = (_event, state) => handler(state)
    ipcRenderer.on('leafy:tray-state', listener)
    return () => ipcRenderer.removeListener('leafy:tray-state', listener)
  },
  onProgress: (handler) => {
    const listener = (_event, progress) => handler(progress)
    ipcRenderer.on('leafy:tray-progress', listener)
    return () => ipcRenderer.removeListener('leafy:tray-progress', listener)
  },
  ready: () => ipcRenderer.send('leafy:tray-ready'),
  command: (command) => ipcRenderer.send('leafy:tray-command', command),
})