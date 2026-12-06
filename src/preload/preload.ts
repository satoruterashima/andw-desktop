/**
 * Sandboxed preload: exposes the minimal typed API on `window.andw`.
 * No Node APIs, no raw ipcRenderer, no generic invoke passthrough.
 */
import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type AndwApi, type RootChangeNotice } from '../shared/ipc';

/** package.json "version", substituted at build time by scripts/build-electron.mjs (esbuild `define`). */
declare const __ANDW_VERSION__: string;

const api: AndwApi = {
  openFolder: () => ipcRenderer.invoke(IPC.openFolder),
  reloadRoot: (rootId) => ipcRenderer.invoke(IPC.reloadRoot, rootId),
  readDocument: (rootId, path) => ipcRenderer.invoke(IPC.readDocument, rootId, path),
  readImage: (rootId, path) => ipcRenderer.invoke(IPC.readImage, rootId, path),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  copySetupInstructions: (rootId, targetId, expected) => ipcRenderer.invoke(IPC.copySetupInstructions, rootId, targetId, expected),
  setupPrepare: (request) => ipcRenderer.invoke(IPC.setupPrepare, request),
  setupCommit: (request) => ipcRenderer.invoke(IPC.setupCommit, request),
  setupCancel: (token) => ipcRenderer.invoke(IPC.setupCancel, token),
  setupAddPrepare: (request) => ipcRenderer.invoke(IPC.setupAddPrepare, request),
  setupAddCommit: (request) => ipcRenderer.invoke(IPC.setupAddCommit, request),
  setupAddCancel: (token) => ipcRenderer.invoke(IPC.setupAddCancel, token),
  copyText: (text) => ipcRenderer.invoke(IPC.copyText, text),
  openExternal: (url) => ipcRenderer.invoke(IPC.openExternal, url),
  reportAppearance: (theme) => ipcRenderer.send(IPC.reportAppearance, theme),
  getMetadata: (rootId) => ipcRenderer.invoke(IPC.getMetadata, rootId),
  setMetadata: (rootId, metadata) => ipcRenderer.invoke(IPC.setMetadata, rootId, metadata),
  checkLinks: (rootId, docPath, paths) => ipcRenderer.invoke(IPC.checkLinks, rootId, docPath, paths),
  exportPdf: (request) => ipcRenderer.invoke(IPC.exportPdf, request),
  getGitHistory: (request) => ipcRenderer.invoke(IPC.gitHistory, request),
  getVersions: (request) => ipcRenderer.invoke(IPC.gitVersions, request),
  snapshotStatus: (rootId) => ipcRenderer.invoke(IPC.snapshotStatus, rootId),
  snapshotConfigure: (request) => ipcRenderer.invoke(IPC.snapshotConfigure, request),
  snapshotCapture: (request) => ipcRenderer.invoke(IPC.snapshotCapture, request),
  snapshotList: (request) => ipcRenderer.invoke(IPC.snapshotList, request),
  snapshotClear: (request) => ipcRenderer.invoke(IPC.snapshotClear, request),
  restorePrepare: (request) => ipcRenderer.invoke(IPC.restorePrepare, request),
  restoreApply: (request) => ipcRenderer.invoke(IPC.restoreApply, request),
  exportHtml: (request) => ipcRenderer.invoke(IPC.exportHtml, request),
  onRootChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, notice: RootChangeNotice) => listener(notice);
    ipcRenderer.on(IPC.rootChanged, handler);
    return () => ipcRenderer.removeListener(IPC.rootChanged, handler);
  },
  info: { version: __ANDW_VERSION__, platform: process.platform },
};

contextBridge.exposeInMainWorld('andw', Object.freeze(api));
