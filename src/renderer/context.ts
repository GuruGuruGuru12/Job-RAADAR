//! Estado compartido entre las tres pestañas y contrato de cada controlador de pestaña.

import type { AppApi, PortalView } from '../shared/api.ts';
import type {
  AiStateView,
  CvProfile,
  Job,
  ModalityFilter,
  ScanSummary,
  SearchFilters,
  TailoredCv,
  VerifiedModality,
} from '../core/types.ts';

export type TabId = 'search' | 'jobs' | 'cv';

/** Filtro de la lista de ofertas (pestaña 2): modalidades verificadas o pendientes. */
export type JobsModalityChip = 'all' | VerifiedModality | 'pending';

export type JobsSort = 'score' | 'recent' | 'published' | 'title';

export interface ScanLogLine {
  text: string;
  ts: string;
}

export interface AppState {
  tab: TabId;
  filters: SearchFilters;
  filtersDirty: boolean;
  portals: PortalView[];
  ai: AiStateView | null;
  /** Opciones locales del barrido (se recuerdan en localStorage). */
  mockAi: boolean;
  mockScrape: boolean;
  jobs: Job[];
  counts: Record<string, number>;
  pending: number;
  jobsUi: {
    query: string;
    chip: JobsModalityChip;
    sort: JobsSort;
    selectedId: number | null;
  };
  scan: {
    running: boolean;
    stage: string;
    done: number;
    total: number;
    log: ScanLogLine[];
    summary: ScanSummary | null;
  };
  cv: {
    profiles: CvProfile[];
    tailored: TailoredCv[];
    profileId: number | null;
    jobId: number | null;
    tailoredId: number | null;
    tailoring: boolean;
    /** Resultado recién generado, para resaltarlo. */
    lastModel: string | null;
  };
}

export interface TabController {
  /** Se llama cada vez que la pestaña pasa a ser visible. */
  show(): void;
}

export interface SearchTabController extends TabController {
  /** Guarda en la base la clave escrita en los campos (si la hay). Devuelve false si falló. */
  flushSecrets(): Promise<boolean>;
  /** Valida y guarda los filtros del formulario. Devuelve los filtros o null si hay error. */
  commitFilters(): Promise<SearchFilters | null>;
  /** Refleja el estado del barrido en botones, progreso y registro. */
  renderScanState(): void;
  appendLog(line: string): void;
  clearLogView(): void;
  renderAi(): void;
  renderPortals(): void;
  setFilters(f: SearchFilters): void;
}

export interface JobsTabController extends TabController {
  render(): void;
}

export interface CvTabController extends TabController {
  render(): void;
  /** Muestra la oferta indicada como destino de la adaptación. */
  focusJob(jobId: number): void;
}

export interface AppContext {
  api: AppApi;
  state: AppState;
  search: SearchTabController;
  jobs: JobsTabController;
  cv: CvTabController;
  setTab(tab: TabId): void;
  updateTabBadges(): void;
  updateTopStatus(): void;
  reloadJobs(): Promise<void>;
  startScan(evalOnly: boolean): Promise<void>;
  cancelScan(): Promise<void>;
  saveFilters(filters: SearchFilters): Promise<SearchFilters | null>;
  /** Sincroniza el chip de modalidad de la pestaña Ofertas con la modalidad deseada. */
  syncJobsChip(modality: ModalityFilter): void;
  /** Lleva una oferta a la pestaña CV como destino de adaptación. */
  tailorForJob(jobId: number): void;
  toast(message: string, kind?: 'ok' | 'err' | 'info'): void;
}
