//! Contrato entre el proceso main y el renderer (preload + window.api).
//! Solo tipos y nombres de canales: no importa módulos de Node.

import type {
  AiStateView,
  CvProfile,
  CvProfileData,
  CvTemplate,
  Job,
  ProviderId,
  ScanEvent,
  SearchFilters,
  SearchToolId,
  TailoredCv,
} from '../core/types.ts';

export const IPC = {
  filtersLoad: 'filters:load',
  filtersSave: 'filters:save',
  portalsList: 'portals:list',
  aiState: 'ai:state',
  aiSetActive: 'ai:set-active',
  aiSaveProvider: 'ai:save-provider',
  aiSetKey: 'ai:set-key',
  aiDeleteKey: 'ai:delete-key',
  aiSaveSearchTool: 'ai:save-search-tool',
  aiTestProvider: 'ai:test-provider',
  aiTestSearchTool: 'ai:test-search-tool',
  scanStart: 'scan:start',
  scanCancel: 'scan:cancel',
  scanStatus: 'scan:status',
  scanEvent: 'scan:event',
  jobsList: 'jobs:list',
  jobsGet: 'jobs:get',
  jobsDelete: 'jobs:delete',
  jobsOpen: 'jobs:open',
  cvListProfiles: 'cv:list-profiles',
  cvImportProfile: 'cv:import-profile',
  cvSaveProfile: 'cv:save-profile',
  cvDeleteProfile: 'cv:delete-profile',
  cvListTailored: 'cv:list-tailored',
  cvTailor: 'cv:tailor',
  cvExportTailored: 'cv:export-tailored',
  cvDeleteTailored: 'cv:delete-tailored',
} as const;

export interface PortalView {
  id: string;
  group: 1 | 2;
  display_name: string;
  homepage: string;
  terms: string;
}

export interface JobsPayload {
  jobs: Job[];
  /** Conteo por modalidad verificada; la clave 'none' agrupa las no clasificadas. */
  counts: Record<string, number>;
  pending: number;
}

export interface ScanStartOptions {
  evalOnly: boolean;
  mockAi: boolean;
  mockScrape: boolean;
}

export interface ScanStartResult {
  started: boolean;
  error?: string;
}

export interface ScanStatus {
  running: boolean;
  pending: number;
  startedAt: string | null;
  dbPath: string;
}

export interface TestResult {
  ok: boolean;
  detail: string;
  models?: string[];
  latencyMs?: number;
}

export interface SaveProviderInput {
  id: ProviderId;
  baseUrl: string;
  model: string;
}

export type KeyScope = 'provider' | 'search';

export interface KeyRef {
  scope: KeyScope;
  id: string;
}

export interface SetKeyInput extends KeyRef {
  apiKey: string;
}

export interface SaveSearchToolInput {
  id: SearchToolId;
  baseUrl: string;
}

export interface TestProviderInput {
  id: ProviderId;
  baseUrl: string;
  model: string;
  /** Clave escrita en el formulario; vacío + useStoredKey usa la guardada. */
  apiKey: string;
  useStoredKey: boolean;
}

export interface TestSearchInput {
  id: SearchToolId;
  baseUrl: string;
  apiKey: string;
  useStoredKey: boolean;
}

export interface ImportProfileResult {
  profile?: CvProfile;
  canceled?: boolean;
  error?: string;
}

export interface SaveProfileInput {
  id?: number | null;
  name: string;
  data: CvProfileData;
}

export interface TailorInput {
  profileId: number;
  jobId: number;
  mockAi: boolean;
}

export interface TailorResult {
  ok: boolean;
  tailored?: TailoredCv;
  model?: string;
  error?: string;
}

export type ExportFormat = 'docx' | 'txt';

export interface ExportInput {
  tailoredId: number;
  format: ExportFormat;
  /** Solo .docx; por defecto `harvard`. */
  template?: CvTemplate;
}

export interface ExportResult {
  saved: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

/** API expuesta por el preload como `window.api`. */
export interface AppApi {
  loadFilters(): Promise<SearchFilters>;
  saveFilters(filters: SearchFilters): Promise<SearchFilters>;
  listPortals(): Promise<PortalView[]>;

  aiState(): Promise<AiStateView>;
  setActiveProvider(id: ProviderId): Promise<AiStateView>;
  saveProvider(input: SaveProviderInput): Promise<AiStateView>;
  setKey(input: SetKeyInput): Promise<AiStateView>;
  deleteKey(ref: KeyRef): Promise<AiStateView>;
  saveSearchTool(input: SaveSearchToolInput): Promise<AiStateView>;
  testProvider(input: TestProviderInput): Promise<TestResult>;
  testSearchTool(input: TestSearchInput): Promise<TestResult>;

  startScan(opts: ScanStartOptions): Promise<ScanStartResult>;
  cancelScan(): Promise<void>;
  scanStatus(): Promise<ScanStatus>;
  /** Suscribe a los eventos del barrido; devuelve la función para desuscribirse. */
  onScanEvent(cb: (ev: ScanEvent) => void): () => void;

  listJobs(): Promise<JobsPayload>;
  getJob(id: number): Promise<Job | null>;
  deleteJob(id: number): Promise<JobsPayload>;
  openExternal(url: string): Promise<void>;

  listCvProfiles(): Promise<CvProfile[]>;
  importCvProfile(): Promise<ImportProfileResult>;
  saveCvProfile(input: SaveProfileInput): Promise<CvProfile>;
  deleteCvProfile(id: number): Promise<void>;
  listTailoredCvs(): Promise<TailoredCv[]>;
  tailorCv(input: TailorInput): Promise<TailorResult>;
  exportTailoredCv(input: ExportInput): Promise<ExportResult>;
  deleteTailoredCv(id: number): Promise<void>;
}

/** Canales válidos para `invoke` (lista cerrada; el preload rechaza cualquier otro). */
export const INVOKE_CHANNELS: string[] = [
  IPC.filtersLoad,
  IPC.filtersSave,
  IPC.portalsList,
  IPC.aiState,
  IPC.aiSetActive,
  IPC.aiSaveProvider,
  IPC.aiSetKey,
  IPC.aiDeleteKey,
  IPC.aiSaveSearchTool,
  IPC.aiTestProvider,
  IPC.aiTestSearchTool,
  IPC.scanStart,
  IPC.scanCancel,
  IPC.scanStatus,
  IPC.jobsList,
  IPC.jobsGet,
  IPC.jobsDelete,
  IPC.jobsOpen,
  IPC.cvListProfiles,
  IPC.cvImportProfile,
  IPC.cvSaveProfile,
  IPC.cvDeleteProfile,
  IPC.cvListTailored,
  IPC.cvTailor,
  IPC.cvExportTailored,
  IPC.cvDeleteTailored,
];
