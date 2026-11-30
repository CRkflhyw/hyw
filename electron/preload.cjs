/**
 * 渲染进程 ↔ Electron 主进程之间的小桥。
 *
 * 页面就是个普通网页（没有 Node 权限，contextIsolation 开着），想调窗口大小只能走 IPC。
 * 这里**只**暴露窗口相关的方法 —— 桥越小越不容易出安全问题。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hywDesktop', {
  /** 当前的画面尺寸（内容区，不含标题栏）和全屏状态 */
  windowSize: () => ipcRenderer.invoke('hyw:window-size'),
  setWindowSize: (width, height) => ipcRenderer.invoke('hyw:set-window-size', { width, height }),
  setFullScreen: (on) => ipcRenderer.invoke('hyw:set-full-screen', Boolean(on)),
  /** 窗口尺寸或全屏状态变了就回调一次，设置页里的选中态跟着走 */
  onWindowChange: (callback) => {
    ipcRenderer.on('hyw:window-changed', (_event, size) => callback(size));
  },
});
