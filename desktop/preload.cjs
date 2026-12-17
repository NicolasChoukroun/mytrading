/**
 * The only thing the page is told about its host.
 *
 * The renderer stays a plain web page — no Node, no filesystem, no IPC surface
 * — because the app is the same bundle that runs on nikkoid.com. This bridge
 * exists so the page can tell whether it is inside the desktop shell (title,
 * a future "Open data folder" shortcut) without sniffing the user agent.
 */
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('mytradingDesktop', Object.freeze({
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
}));
