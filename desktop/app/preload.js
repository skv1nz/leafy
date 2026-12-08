const { contextBridge, ipcRenderer } = require('electron')

const portFlag = process.argv.find((value) => value.startsWith('--leafy-media-port='))
const mediaPort = portFlag ? Number(portFlag.split('=')[1]) : 0

const appVersion = (() => {
  try { return String(ipcRenderer.sendSync('leafy:version') || '') } catch { return '' }
})()

contextBridge.exposeInMainWorld('leafy', {
  desktop: true,
  version: appVersion,
  platform: process.platform,
  mediaPort,
  http: (request) => ipcRenderer.invoke('leafy:http', request),
  yt: (command, payload) => ipcRenderer.invoke('leafy:yt', command, payload),
  soundcloudClientId: (force) => ipcRenderer.invoke('leafy:sc-client-id', Boolean(force)),
  discord: (payload) => ipcRenderer.invoke('leafy:discord', payload),
  updateCheck: (force) => ipcRenderer.invoke('leafy:update-check', Boolean(force)),
  updateDownload: () => ipcRenderer.invoke('leafy:update-download'),
  updateInstall: (restart = true) => ipcRenderer.invoke('leafy:update-install', Boolean(restart)),
  onUpdateProgress: (handler) => {
    const listener = (_event, progress) => handler(progress)
    ipcRenderer.on('leafy:update-progress', listener)
    return () => ipcRenderer.removeListener('leafy:update-progress', listener)
  },
  openExternal: (url) => ipcRenderer.invoke('leafy:open-external', url),
  fullscreen: (on) => ipcRenderer.invoke('leafy:fullscreen', Boolean(on)),
  saveFile: (payload) => ipcRenderer.invoke('leafy:save-file', payload),
  onMediaKey: (handler) => {
    const listener = (_event, command) => handler(command)
    ipcRenderer.on('leafy:media-key', listener)
    return () => ipcRenderer.removeListener('leafy:media-key', listener)
  },
  trayState: (state) => ipcRenderer.send('leafy:tray-state', state),
  trayProgress: (progress) => ipcRenderer.send('leafy:tray-progress', progress),
  onTrayCommand: (handler) => {
    const listener = (_event, command) => handler(command)
    ipcRenderer.on('leafy:tray-command', listener)
    return () => ipcRenderer.removeListener('leafy:tray-command', listener)
  },
})
