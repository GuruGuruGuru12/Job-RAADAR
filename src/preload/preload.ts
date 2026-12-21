//! Preload aislado: expone `window.api` con una lista cerrada de canales IPC.
//! El renderer nunca ve ipcRenderer, fs ni claves de API completas.

import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { INVOKE_CHANNELS, IPC, type AppApi } from '../shared/api.ts';
import type { ScanEvent } from '../core/types.ts';

const allowed = new Set(INVOKE_CHANNELS);

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  if (!allowed.has(channel)) {
    return Promise.reject(new Error(`Canal IPC no permitido: ${channel}`));
  }
  return ipcRenderer.invoke(channel, ...args) as Promise<T>;
}

const api: AppApi = {
  loadFilters: () => invoke(IPC.filtersLoad),
  saveFilters: (filters) => invoke(IPC.filtersSave, filters),
  listPortals: () => invoke(IPC.portalsList),

  aiState: () => invoke(IPC.aiState),
  setActiveProvider: (id) => invoke(IPC.aiSetActive, id),
  saveProvider: (input) => invoke(IPC.aiSaveProvider, input),
  setKey: (input) => invoke(IPC.aiSetKey, input),
  deleteKey: (ref) => invoke(IPC.aiDeleteKey, ref),
  saveSearchTool: (input) => invoke(IPC.aiSaveSearchTool, input),
  testProvider: (input) => invoke(IPC.aiTestProvider, input),
  testSearchTool: (input) => invoke(IPC.aiTestSearchTool, input),

  startScan: (opts) => invoke(IPC.scanStart, opts),
  cancelScan: () => invoke(IPC.scanCancel),
  scanStatus: () => invoke(IPC.scanStatus),
  onScanEvent(cb) {
    const listener = (_event: IpcRendererEvent, ev: ScanEvent) => cb(ev);
    ipcRenderer.on(IPC.scanEvent, listener);
    return () => {
      ipcRenderer.removeListener(IPC.scanEvent, listener);
    };
  },

  listJobs: () => invoke(IPC.jobsList),
  getJob: (id) => invoke(IPC.jobsGet, id),
  deleteJob: (id) => invoke(IPC.jobsDelete, id),
  openExternal: (url) => invoke(IPC.jobsOpen, url),

  listCvProfiles: () => invoke(IPC.cvListProfiles),
  importCvProfile: () => invoke(IPC.cvImportProfile),
  saveCvProfile: (input) => invoke(IPC.cvSaveProfile, input),
  deleteCvProfile: (id) => invoke(IPC.cvDeleteProfile, id),
  listTailoredCvs: () => invoke(IPC.cvListTailored),
  tailorCv: (input) => invoke(IPC.cvTailor, input),
  exportTailoredCv: (input) => invoke(IPC.cvExportTailored, input),
  deleteTailoredCv: (id) => invoke(IPC.cvDeleteTailored, id),
};

contextBridge.exposeInMainWorld('api', api);
