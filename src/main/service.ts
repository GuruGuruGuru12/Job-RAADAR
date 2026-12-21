//! Servicio de aplicación: toda la lógica que usa la interfaz (sin depender de Electron).
//! `ipc.ts` conecta estos métodos con los canales IPC y `main.ts` con la ventana y los diálogos.

import { basename, extname } from 'node:path';
import type { Database } from '../core/db.ts';
import { runScan, type ScanConfig } from '../core/orchestrator.ts';
import { normalizeRuntime, providerProblem, type LlmRuntime } from '../core/ai/llm.ts';
import {
  PROVIDER_PRESETS,
  SEARCH_TOOL_PRESETS,
  createClient,
  createSearchTool,
  getPreset,
  getSearchToolPreset,
  isProviderId,
  isSearchToolId,
  maskApiKey,
  searchToolProblem,
  type FetchLike,
} from '../core/providers/index.ts';
import { PORTALS } from '../core/scrapers/index.ts';
import {
  FILTERS_KEY,
  LEGACY_API_KEY,
  keySettingName,
  loadAiSettings,
  providerSettingsOrDefaults,
  saveAiSettings,
  searchKeySettingName,
} from '../core/settings.ts';
import { exportCvDocx, exportCvText, importCvFile } from '../core/cv/docx.ts';
import { mockTailorOutcome, tailorCv, type TailorOutcome } from '../core/cv/tailor.ts';
import type {
  AiStateView,
  CvExperience,
  CvProfile,
  CvProfileData,
  Job,
  ProviderConfig,
  ProviderId,
  ProviderView,
  ScanEvent,
  ScanSummary,
  SearchFilters,
  SearchToolConfig,
  SearchToolId,
  TailoredCv,
} from '../core/types.ts';
import { ScanSummary as Summary, normalizeFilters } from '../core/types.ts';
import { errorMessage, nowIso } from '../core/util.ts';
import type { KeyInfo, KeyVault } from './secrets.ts';
import type {
  ExportInput,
  ExportResult,
  ImportProfileResult,
  JobsPayload,
  KeyRef,
  PortalView,
  SaveProfileInput,
  SaveProviderInput,
  SaveSearchToolInput,
  ScanStartOptions,
  ScanStartResult,
  ScanStatus,
  SetKeyInput,
  TailorInput,
  TailorResult,
  TestProviderInput,
  TestResult,
  TestSearchInput,
} from '../shared/api.ts';

export interface ServiceDeps {
  dbPath: string;
  db: Database;
  vault: KeyVault;
  /** Inyectable para pruebas. */
  fetchImpl?: FetchLike;
  /** Abre el diálogo de archivo y devuelve la ruta elegida (null si se cancela). */
  pickOpenFile?: () => Promise<string | null>;
  /** Abre el diálogo de guardado y devuelve la ruta elegida (null si se cancela). */
  pickSaveFile?: (defaultName: string, extension: string) => Promise<string | null>;
  /** Abre un archivo con la app del sistema (tras exportar). */
  openPath?: (filePath: string) => Promise<void>;
}

function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** Normaliza los datos de un CV venidos del renderer antes de guardarlos. */
export function coerceCvData(input: unknown): CvProfileData {
  const o = (input ?? {}) as Record<string, unknown>;
  const entries = (v: unknown): CvExperience[] =>
    Array.isArray(v)
      ? (v as Record<string, unknown>[]).map((e) => ({
          role: str(e?.role),
          company: str(e?.company),
          period: str(e?.period),
          bullets: strArray(e?.bullets),
          ...(str(e?.location) ? { location: str(e?.location) } : {}),
        }))
      : [];
  const experience = entries(o.experience);
  const education = Array.isArray(o.education)
    ? (o.education as Record<string, unknown>[]).map((e) => ({
        title: str(e?.title),
        institution: str(e?.institution),
        period: str(e?.period),
        ...(str(e?.location) ? { location: str(e?.location) } : {}),
      }))
    : [];
  const out: CvProfileData = {
    full_name: str(o.full_name),
    headline: str(o.headline),
    email: str(o.email),
    phone: str(o.phone),
    location: str(o.location),
    links: strArray(o.links),
    summary: str(o.summary),
    skills: strArray(o.skills),
    experience,
    education,
  };
  const activities = entries(o.activities);
  if (activities.length > 0) out.activities = activities;
  const languages = strArray(o.languages);
  if (languages.length > 0) out.languages = languages;
  if (typeof o.raw_text === 'string' && o.raw_text.trim()) out.raw_text = o.raw_text;
  return out;
}

/** Nombre de archivo seguro para exportar (sin caracteres prohibidos en Windows/macOS/Linux). */
export function safeFileName(name: string, fallback = 'cv'): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 80)
    .trim();
  return cleaned || fallback;
}

export class AppService {
  readonly db: Database;
  readonly dbPath: string;
  readonly vault: KeyVault;
  private fetchImpl: FetchLike | undefined;
  private pickOpenFile: (() => Promise<string | null>) | undefined;
  private pickSaveFile: ((defaultName: string, extension: string) => Promise<string | null>) | undefined;
  private openPath: ((filePath: string) => Promise<void>) | undefined;
  private abort: AbortController | null = null;
  private startedAt: string | null = null;

  constructor(deps: ServiceDeps) {
    this.db = deps.db;
    this.dbPath = deps.dbPath;
    this.vault = deps.vault;
    this.fetchImpl = deps.fetchImpl;
    this.pickOpenFile = deps.pickOpenFile;
    this.pickSaveFile = deps.pickSaveFile;
    this.openPath = deps.openPath;
  }

  // ---------- Filtros y portales ----------

  loadFilters(): SearchFilters {
    const raw = this.db.getSetting(FILTERS_KEY);
    if (!raw) return normalizeFilters(null);
    try {
      return normalizeFilters(JSON.parse(raw) as Partial<SearchFilters>);
    } catch {
      return normalizeFilters(null);
    }
  }

  saveFilters(input: SearchFilters): SearchFilters {
    const f = normalizeFilters(input);
    this.db.setSetting(FILTERS_KEY, JSON.stringify(f));
    return f;
  }

  listPortals(): PortalView[] {
    return PORTALS.map((p) => ({
      id: p.id,
      group: p.group,
      display_name: p.display_name,
      homepage: p.homepage,
      terms: p.terms ?? '',
    }));
  }

  // ---------- Estado de IA ----------

  private readProviderKey(id: ProviderId): string {
    const own = this.vault.read(keySettingName(id));
    // Una clave propia (aunque esté cifrada e ilegible en esta sesión) tapa a la heredada.
    if (own.stored) return own.key;
    // La versión Rust y la CLI antigua guardaban la clave de FreeLLMAPI en `llm_api_key`.
    if (id === 'freellmapi') return this.vault.read(LEGACY_API_KEY).key;
    return '';
  }

  private providerKeyView(id: ProviderId): { hasKey: boolean; keyMask: string } {
    const own = this.vault.read(keySettingName(id));
    if (own.stored) return { hasKey: true, keyMask: own.key ? maskApiKey(own.key) : '••••' };
    const legacy: KeyInfo | null = id === 'freellmapi' ? this.vault.read(LEGACY_API_KEY) : null;
    if (legacy?.stored) return { hasKey: true, keyMask: legacy.key ? maskApiKey(legacy.key) : '••••' };
    return { hasKey: false, keyMask: '' };
  }

  private searchKeyView(id: SearchToolId): { hasKey: boolean; keyMask: string } {
    if (id === 'none') return { hasKey: false, keyMask: '' };
    const info = this.vault.read(searchKeySettingName(id));
    return { hasKey: info.stored, keyMask: info.key ? maskApiKey(info.key) : info.stored ? '••••' : '' };
  }

  aiState(): AiStateView {
    const settings = loadAiSettings(this.db);
    const providers: ProviderView[] = [];
    for (const preset of PROVIDER_PRESETS) {
      const s = providerSettingsOrDefaults(settings, preset.id);
      const kv = this.providerKeyView(preset.id);
      providers.push({
        id: preset.id,
        kind: preset.kind,
        label: preset.label,
        baseUrl: s.baseUrl,
        model: s.model,
        hasKey: kv.hasKey,
        keyMask: kv.keyMask,
        active: settings.activeProvider === preset.id,
        needsKey: preset.needsKey,
        nativeWebSearch: preset.nativeWebSearch,
        hint: preset.hint,
      });
    }
    const toolId = settings.searchTool.id;
    const toolPreset = getSearchToolPreset(toolId);
    const toolKey = this.searchKeyView(toolId);
    return {
      encryptionAvailable: this.vault.encryptionAvailable,
      activeProvider: settings.activeProvider,
      providers,
      searchTool: {
        id: toolId,
        baseUrl: settings.searchTool.baseUrl.trim() || toolPreset.defaultBaseUrl,
        hasKey: toolKey.hasKey,
        keyMask: toolKey.keyMask,
      },
      searchTools: SEARCH_TOOL_PRESETS,
    };
  }

  setActiveProvider(id: ProviderId): AiStateView {
    if (!isProviderId(id)) throw new Error(`Proveedor desconocido: ${String(id)}`);
    const settings = loadAiSettings(this.db);
    settings.activeProvider = id;
    saveAiSettings(this.db, settings);
    return this.aiState();
  }

  saveProvider(input: SaveProviderInput): AiStateView {
    if (!isProviderId(input.id)) throw new Error(`Proveedor desconocido: ${String(input.id)}`);
    const settings = loadAiSettings(this.db);
    settings.providers[input.id] = {
      baseUrl: str(input.baseUrl),
      model: str(input.model),
    };
    saveAiSettings(this.db, settings);
    return this.aiState();
  }

  setKey(input: SetKeyInput): AiStateView {
    const key = str(input.apiKey);
    if (!key) throw new Error('La API key está vacía.');
    if (input.scope === 'provider') {
      if (!isProviderId(input.id)) throw new Error(`Proveedor desconocido: ${String(input.id)}`);
      this.vault.write(keySettingName(input.id), key);
      if (input.id === 'freellmapi') this.vault.write(LEGACY_API_KEY, key);
    } else if (input.scope === 'search') {
      if (!isSearchToolId(input.id) || input.id === 'none') {
        throw new Error(`Herramienta de búsqueda desconocida: ${String(input.id)}`);
      }
      this.vault.write(searchKeySettingName(input.id), key);
    } else {
      throw new Error(`Ámbito de clave desconocido: ${String(input.scope)}`);
    }
    return this.aiState();
  }

  deleteKey(ref: KeyRef): AiStateView {
    if (ref.scope === 'provider') {
      if (!isProviderId(ref.id)) throw new Error(`Proveedor desconocido: ${String(ref.id)}`);
      this.vault.delete(keySettingName(ref.id));
      if (ref.id === 'freellmapi') this.vault.delete(LEGACY_API_KEY);
    } else if (ref.scope === 'search') {
      if (!isSearchToolId(ref.id)) throw new Error(`Herramienta de búsqueda desconocida: ${String(ref.id)}`);
      this.vault.delete(searchKeySettingName(ref.id));
    } else {
      throw new Error(`Ámbito de clave desconocido: ${String(ref.scope)}`);
    }
    return this.aiState();
  }

  saveSearchTool(input: SaveSearchToolInput): AiStateView {
    if (!isSearchToolId(input.id)) throw new Error(`Herramienta de búsqueda desconocida: ${String(input.id)}`);
    const settings = loadAiSettings(this.db);
    settings.searchTool = { id: input.id, baseUrl: str(input.baseUrl) };
    saveAiSettings(this.db, settings);
    return this.aiState();
  }

  /**
   * Runtime de IA efectivo a partir de lo guardado en la base (ajustes + claves descifradas).
   * Se recalcula en cada barrido y en cada adaptación de CV para que los cambios de la interfaz
   * (incluida una clave recién escrita) queden aplicados antes de ejecutar.
   */
  resolveRuntime(opts: { mockAi: boolean }): LlmRuntime {
    const settings = loadAiSettings(this.db);
    const id = settings.activeProvider;
    const preset = getPreset(id);
    const s = providerSettingsOrDefaults(settings, id);
    const toolId = settings.searchTool.id;
    const toolPreset = getSearchToolPreset(toolId);
    const apiKey = opts.mockAi ? '' : this.readProviderKey(id);
    const toolApiKey = opts.mockAi || toolId === 'none' ? '' : this.vault.read(searchKeySettingName(toolId)).key;
    return normalizeRuntime({
      mock: opts.mockAi,
      provider: { id, kind: preset.kind, baseUrl: s.baseUrl, model: s.model, apiKey },
      searchTool: {
        id: toolId,
        baseUrl: settings.searchTool.baseUrl.trim() || toolPreset.defaultBaseUrl,
        apiKey: toolApiKey,
      },
    });
  }

  async testProvider(input: TestProviderInput): Promise<TestResult> {
    if (!isProviderId(input.id)) return { ok: false, detail: 'Proveedor desconocido.' };
    const preset = getPreset(input.id);
    const apiKey = input.useStoredKey ? this.readProviderKey(input.id) : str(input.apiKey) || this.readProviderKey(input.id);
    const cfg: ProviderConfig = {
      id: input.id,
      kind: preset.kind,
      baseUrl: str(input.baseUrl) || preset.defaultBaseUrl,
      model: str(input.model) || preset.defaultModel,
      apiKey,
    };
    const problem = providerProblem(cfg, { requireModel: false });
    if (problem) return { ok: false, detail: problem };
    try {
      const client = createClient(cfg, { fetchImpl: this.fetchImpl });
      const res = await client.verify();
      return {
        ok: res.ok,
        detail: res.detail,
        models: res.models ? res.models.slice(0, 300) : undefined,
        latencyMs: res.latencyMs,
      };
    } catch (e) {
      return { ok: false, detail: errorMessage(e) };
    }
  }

  async testSearchTool(input: TestSearchInput): Promise<TestResult> {
    if (!isSearchToolId(input.id) || input.id === 'none') {
      return { ok: false, detail: 'Elige una herramienta de búsqueda (Tavily, Exa o Brave) para probar.' };
    }
    const preset = getSearchToolPreset(input.id);
    const apiKey = input.useStoredKey ? this.vault.read(searchKeySettingName(input.id)).key : str(input.apiKey) || this.vault.read(searchKeySettingName(input.id)).key;
    const cfg: SearchToolConfig = {
      id: input.id,
      baseUrl: str(input.baseUrl) || preset.defaultBaseUrl,
      apiKey,
    };
    const problem = searchToolProblem(cfg);
    if (problem) return { ok: false, detail: problem };
    const tool = createSearchTool(cfg, this.fetchImpl);
    if (!tool) return { ok: false, detail: 'La herramienta de búsqueda no está disponible.' };
    const t0 = Date.now();
    try {
      const res = await tool.search({ query: 'ofertas de empleo remoto programador Chile', maxResults: 2 });
      const ms = Date.now() - t0;
      return {
        ok: true,
        detail: `Conexión correcta: ${res.length} resultado${res.length === 1 ? '' : 's'} en ${ms} ms`,
        latencyMs: ms,
      };
    } catch (e) {
      return { ok: false, detail: errorMessage(e) };
    }
  }

  // ---------- Barrido ----------

  jobsPayload(): JobsPayload {
    const jobs = this.db.allJobs();
    return {
      jobs,
      counts: { ...this.db.modalityCounts() },
      pending: jobs.filter((j) => j.eval_status !== 'evaluated').length,
    };
  }

  getJob(id: number): Job | null {
    return Number.isFinite(id) ? this.db.getJob(id) : null;
  }

  deleteJob(id: number): JobsPayload {
    this.db.deleteJob(id);
    return this.jobsPayload();
  }

  scanStatus(): ScanStatus {
    return {
      running: this.abort !== null,
      pending: this.db.allJobs().filter((j) => j.eval_status !== 'evaluated').length,
      startedAt: this.startedAt,
      dbPath: this.dbPath,
    };
  }

  async startScan(opts: ScanStartOptions, emit: (ev: ScanEvent) => void): Promise<ScanStartResult> {
    if (this.abort) return { started: false, error: 'Ya hay un barrido en curso.' };
    const filters = this.loadFilters();
    const runtime = this.resolveRuntime({ mockAi: opts.mockAi });
    if (!runtime.mock) {
      const problem = providerProblem(runtime.provider);
      if (problem) return { started: false, error: `IA: ${problem}` };
    }
    const controller = new AbortController();
    this.abort = controller;
    this.startedAt = nowIso();
    const cfg: ScanConfig = {
      dbPath: this.dbPath,
      filters,
      llm: runtime,
      mockScrape: opts.mockScrape,
      evalOnly: opts.evalOnly,
      fetchImpl: this.fetchImpl,
    };
    const safeEmit = (ev: ScanEvent) => {
      try {
        emit(ev);
      } catch (e) {
        console.error('[scan] no se pudo emitir el evento:', errorMessage(e));
      }
    };
    void (async () => {
      let fatal: string | null = null;
      let summary: ScanSummary | null = null;
      let finishedSeen = false;
      const trackedEmit = (ev: ScanEvent) => {
        if (ev.type === 'finished') finishedSeen = true;
        safeEmit(ev);
      };
      try {
        summary = await runScan(cfg, trackedEmit, controller.signal);
      } catch (e) {
        fatal = errorMessage(e);
      }
      this.abort = null;
      if (fatal) safeEmit({ type: 'log', line: `[error] ${fatal}` });
      // `runScan` ya emitió «finished»; solo se emite aquí si el barrido falló antes de hacerlo.
      if (!finishedSeen) {
        const final: ScanSummary =
          summary ??
          Summary.from({
            eval_only: opts.evalOnly,
            errors: fatal ? [fatal] : [],
            started_at: this.startedAt ?? nowIso(),
            finished_at: nowIso(),
          });
        safeEmit({ type: 'finished', summary: final });
      }
    })();
    return { started: true };
  }

  cancelScan(): void {
    this.abort?.abort();
  }

  // ---------- CV ----------

  listCvProfiles(): CvProfile[] {
    return this.db.listCvProfiles();
  }

  async importCvProfile(): Promise<ImportProfileResult> {
    if (!this.pickOpenFile) return { error: 'El diálogo de archivos no está disponible.' };
    let filePath: string | null;
    try {
      filePath = await this.pickOpenFile();
    } catch (e) {
      return { error: errorMessage(e) };
    }
    if (!filePath) return { canceled: true };
    try {
      const data = await importCvFile(filePath);
      const name = basename(filePath, extname(filePath)).trim() || 'CV importado';
      const id = this.db.saveCvProfile({ name, data });
      const profile = this.db.getCvProfile(id);
      return profile ? { profile } : { error: 'No se pudo guardar el perfil importado.' };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }

  saveCvProfile(input: SaveProfileInput): CvProfile {
    const id = this.db.saveCvProfile({
      id: input.id ?? null,
      name: str(input.name) || 'CV sin nombre',
      data: coerceCvData(input.data),
    });
    const profile = this.db.getCvProfile(id);
    if (!profile) throw new Error('No se pudo guardar el perfil.');
    return profile;
  }

  deleteCvProfile(id: number): void {
    this.db.deleteCvProfile(id);
  }

  listTailoredCvs(): TailoredCv[] {
    return this.db.listTailoredCvs();
  }

  async tailorCv(input: TailorInput): Promise<TailorResult> {
    const profile = this.db.getCvProfile(input.profileId);
    if (!profile) return { ok: false, error: 'Elige un perfil de CV (importa uno si aún no tienes).' };
    const job = this.db.getJob(input.jobId);
    if (!job) return { ok: false, error: 'La oferta seleccionada ya no existe.' };

    let outcome: TailorOutcome;
    if (input.mockAi) {
      outcome = mockTailorOutcome(profile.data, job);
    } else {
      const runtime = this.resolveRuntime({ mockAi: false });
      const problem = providerProblem(runtime.provider);
      if (problem) return { ok: false, error: `IA: ${problem}` };
      const client = createClient(runtime.provider, { fetchImpl: this.fetchImpl });
      try {
        outcome = await tailorCv(client, profile.data, job);
      } catch (e) {
        return { ok: false, error: errorMessage(e) };
      }
    }

    // Una sola versión guardada por combinación oferta + perfil: se actualiza si ya existía.
    const existing = this.db
      .listTailoredCvs()
      .find((t) => t.job_id === job.id && t.profile_id === profile.id);
    const id = this.db.saveTailoredCv({
      id: existing ? existing.id : null,
      job_id: job.id,
      profile_id: profile.id,
      title: job.title,
      company: job.company,
      data: outcome.proposal,
    });
    const tailored = this.db.getTailoredCv(id);
    if (!tailored) return { ok: false, error: 'No se pudo guardar la versión adaptada.' };
    return { ok: true, tailored, model: outcome.model };
  }

  async exportTailoredCv(input: ExportInput): Promise<ExportResult> {
    const tailored = this.db.getTailoredCv(input.tailoredId);
    if (!tailored) return { saved: false, error: 'La versión adaptada ya no existe.' };
    if (tailored.profile_id === null) return { saved: false, error: 'La versión no tiene un CV base asociado.' };
    const profile = this.db.getCvProfile(tailored.profile_id);
    if (!profile) {
      return { saved: false, error: 'El CV base de esta versión fue eliminado. Importa el CV de nuevo y vuelve a adaptarlo.' };
    }
    if (!this.pickSaveFile) return { saved: false, error: 'El diálogo de guardado no está disponible.' };
    const format = input.format === 'txt' ? 'txt' : 'docx';
    const base = `${profile.name} - ${tailored.title}${tailored.company ? ` (${tailored.company})` : ''}`;
    const defaultName = `${safeFileName(base, 'cv-adaptado')}.${format}`;
    let outPath: string | null;
    try {
      outPath = await this.pickSaveFile(defaultName, format);
    } catch (e) {
      return { saved: false, error: errorMessage(e) };
    }
    if (!outPath) return { saved: false, canceled: true };
    try {
      if (format === 'txt') await exportCvText(profile.data, outPath, tailored.data);
      else await exportCvDocx(profile.data, outPath, tailored.data, input.template === 'moderna' ? 'moderna' : 'harvard');
      this.db.setTailoredFilePath(tailored.id, outPath);
      return { saved: true, path: outPath };
    } catch (e) {
      return { saved: false, error: errorMessage(e) };
    }
  }

  deleteTailoredCv(id: number): void {
    this.db.deleteTailoredCv(id);
  }

  /** Abre con la app del sistema un archivo exportado (si hay `openPath`). */
  async openExported(filePath: string): Promise<void> {
    if (this.openPath) await this.openPath(filePath);
  }
}
