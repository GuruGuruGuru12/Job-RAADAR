//! Registro de canales IPC: traduce cada llamada del renderer a un método de `AppService`.

import { ipcMain, shell, type BrowserWindow } from 'electron';
import { IPC } from '../shared/api.ts';
import type {
  ExportInput,
  KeyRef,
  SaveProfileInput,
  SaveProviderInput,
  SaveSearchToolInput,
  ScanStartOptions,
  SetKeyInput,
  TailorInput,
  TestProviderInput,
  TestSearchInput,
} from '../shared/api.ts';
import type { ProviderId, ScanEvent, SearchFilters } from '../core/types.ts';
import { toCvTemplate } from '../core/types.ts';
import type { AppService } from './service.ts';

function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function registerIpc(service: AppService, getWindow: () => BrowserWindow | null): void {
  /** Envía un evento del barrido a la ventana si sigue viva. */
  const emitScanEvent = (ev: ScanEvent): void => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(IPC.scanEvent, ev);
    } catch {
      // La ventana se está cerrando: el evento simplemente se descarta.
    }
  };

  ipcMain.handle(IPC.filtersLoad, () => service.loadFilters());
  ipcMain.handle(IPC.filtersSave, (_ev, filters: SearchFilters) => service.saveFilters(filters));
  ipcMain.handle(IPC.portalsList, () => service.listPortals());

  ipcMain.handle(IPC.aiState, () => service.aiState());
  ipcMain.handle(IPC.aiSetActive, (_ev, id: ProviderId) => service.setActiveProvider(id));
  ipcMain.handle(IPC.aiSaveProvider, (_ev, input: SaveProviderInput) =>
    service.saveProvider({ id: input.id, baseUrl: String(input.baseUrl ?? ''), model: String(input.model ?? '') }),
  );
  ipcMain.handle(IPC.aiSetKey, (_ev, input: SetKeyInput) =>
    service.setKey({ scope: input.scope, id: String(input.id ?? ''), apiKey: String(input.apiKey ?? '') }),
  );
  ipcMain.handle(IPC.aiDeleteKey, (_ev, ref: KeyRef) =>
    service.deleteKey({ scope: ref.scope, id: String(ref.id ?? '') }),
  );
  ipcMain.handle(IPC.aiSaveSearchTool, (_ev, input: SaveSearchToolInput) =>
    service.saveSearchTool({ id: input.id, baseUrl: String(input.baseUrl ?? '') }),
  );
  ipcMain.handle(IPC.aiTestProvider, (_ev, input: TestProviderInput) =>
    service.testProvider({
      id: input.id,
      baseUrl: String(input.baseUrl ?? ''),
      model: String(input.model ?? ''),
      apiKey: String(input.apiKey ?? ''),
      useStoredKey: Boolean(input.useStoredKey),
    }),
  );
  ipcMain.handle(IPC.aiTestSearchTool, (_ev, input: TestSearchInput) =>
    service.testSearchTool({
      id: input.id,
      baseUrl: String(input.baseUrl ?? ''),
      apiKey: String(input.apiKey ?? ''),
      useStoredKey: Boolean(input.useStoredKey),
    }),
  );

  ipcMain.handle(IPC.scanStart, (_ev, opts: ScanStartOptions) =>
    service.startScan(
      { evalOnly: Boolean(opts?.evalOnly), mockAi: Boolean(opts?.mockAi), mockScrape: Boolean(opts?.mockScrape) },
      emitScanEvent,
    ),
  );
  ipcMain.handle(IPC.scanCancel, () => {
    service.cancelScan();
  });
  ipcMain.handle(IPC.scanStatus, () => service.scanStatus());

  ipcMain.handle(IPC.jobsList, () => service.jobsPayload());
  ipcMain.handle(IPC.jobsGet, (_ev, id: number) => service.getJob(Number(id)));
  ipcMain.handle(IPC.jobsDelete, (_ev, id: number) => service.deleteJob(Number(id)));
  ipcMain.handle(IPC.jobsOpen, async (_ev, url: string) => {
    // Solo se abren enlaces http/https en el navegador del sistema; nunca file:, javascript:, etc.
    if (!isHttpUrl(url)) return;
    await shell.openExternal(url);
  });

  ipcMain.handle(IPC.cvListProfiles, () => service.listCvProfiles());
  ipcMain.handle(IPC.cvImportProfile, () => service.importCvProfile());
  ipcMain.handle(IPC.cvSaveProfile, (_ev, input: SaveProfileInput) =>
    service.saveCvProfile({ id: input?.id ?? null, name: String(input?.name ?? ''), data: input?.data }),
  );
  ipcMain.handle(IPC.cvDeleteProfile, (_ev, id: number) => service.deleteCvProfile(Number(id)));
  ipcMain.handle(IPC.cvListTailored, () => service.listTailoredCvs());
  ipcMain.handle(IPC.cvTailor, (_ev, input: TailorInput) =>
    service.tailorCv({ profileId: Number(input?.profileId), jobId: Number(input?.jobId), mockAi: Boolean(input?.mockAi) }),
  );
  ipcMain.handle(IPC.cvExportTailored, (_ev, input: ExportInput) =>
    service.exportTailoredCv({
      tailoredId: Number(input?.tailoredId),
      format: input?.format === 'txt' ? 'txt' : 'docx',
      template: toCvTemplate(input?.template),
    }),
  );
  ipcMain.handle(IPC.cvDeleteTailored, (_ev, id: number) => service.deleteTailoredCv(Number(id)));
}
