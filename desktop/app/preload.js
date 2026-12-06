const { contextBridge, ipcRenderer } = require('electron')

const portFlag = process.argv.find((value) => value.startsWith('--leefy-media-port='))
const mediaPort = portFlag ? Number(portFlag.split('=')[1]) : 0

const appVersion = (() => {
  try { return String(ipcRenderer.sendSync('leefy:version') || '') } catch { return '' }
})()

contextBridge.exposeInMainWorld('leefy', {
  desktop: true,
  version: appVersion,
  platform: process.platform,
  mediaPort,
  http: (request) => ipcRenderer.invoke('leefy:http', request),
  yt: (command, payload) => ipcRenderer.invoke('leefy:yt', command, payload),
  soundcloudClientId: (force) => ipcRenderer.invoke('leefy:sc-client-id', Boolean(force)),
  discord: (payload) => ipcRenderer.invoke('leefy:discord', payload),
  updateCheck: (force) => ipcRenderer.invoke('leefy:update-check', Boolean(force)),
  updateDownload: () => ipcRenderer.invoke('leefy:update-download'),
  updateInstall: (restart = true) => ipcRenderer.invoke('leefy:update-install', Boolean(restart)),
  onUpdateProgress: (handler) => {
    const listener = (_event, progress) => handler(progress)
    ipcRenderer.on('leefy:update-progress', listener)
    return () => ipcRenderer.removeListener('leefy:update-progress', listener)
  },
  openExternal: (url) => ipcRenderer.invoke('leefy:open-external', url),
  fullscreen: (on) => ipcRenderer.invoke('leefy:fullscreen', Boolean(on)),
  saveFile: (payload) => ipcRenderer.invoke('leefy:save-file', payload),
  onMediaKey: (handler) => {
    const listener = (_event, command) => handler(command)
    ipcRenderer.on('leefy:media-key', listener)
    return () => ipcRenderer.removeListener('leefy:media-key', listener)
  },
  trayState: (state) => ipcRenderer.send('leefy:tray-state', state),
  trayProgress: (progress) => ipcRenderer.send('leefy:tray-progress', progress),
  onTrayCommand: (handler) => {
    const listener = (_event, command) => handler(command)
    ipcRenderer.on('leefy:tray-command', listener)
    return () => ipcRenderer.removeListener('leefy:tray-command', listener)
  },
})
