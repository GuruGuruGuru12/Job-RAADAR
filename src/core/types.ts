//! Tipos compartidos por el núcleo, Electron y el renderer.

export type VerifiedModality = 'real_remote' | 'fake_remote' | 'hybrid' | 'onsite' | 'unclear';
export type ModalityFilter = 'all' | 'remote_only' | 'hybrid' | 'onsite';
export type EvalStatus = 'pending' | 'evaluated' | 'failed';

export const VERIFIED_MODALITIES: VerifiedModality[] = [
  'real_remote',
  'fake_remote',
  'hybrid',
  'onsite',
  'unclear',
];

export const MODALITY_BADGE: Record<VerifiedModality, string> = {
  real_remote: 'remoto real',
  fake_remote: 'falso remoto',
  hybrid: 'híbrido',
  onsite: 'presencial',
  unclear: 'sin clasificar',
};

export const MODALITY_LABEL: Record<ModalityFilter, string> = {
  all: 'Todas',
  remote_only: 'Solo remoto real',
  hybrid: 'Solo híbrido',
  onsite: 'Solo presencial',
};

export const MODALITY_HELP: Record<ModalityFilter, string> = {
  all: 'Muestra todas las ofertas; la modalidad verificada se indica con una insignia en cada fila. El filtro se aplica a la lista de la pestaña 2.',
  remote_only:
    'Solo ofertas verificadas como remoto real (100% remoto / teletrabajo) con evidencia textual literal. Se ocultan falsos remotos, híbridos y presenciales.',
  hybrid: 'Solo ofertas con esquema mixto verificado (algunos días remoto y otros presenciales).',
  onsite: 'Solo ofertas presenciales verificadas.',
};

export type Schedule = 'full_time' | 'part_time' | 'shifts' | 'freelance' | 'internship' | 'unknown';
export type Contract = 'permanent' | 'fixed_term' | 'fees' | 'unknown';

export const SCHEDULES: Schedule[] = ['full_time', 'part_time', 'shifts', 'freelance', 'internship', 'unknown'];
export const CONTRACTS: Contract[] = ['permanent', 'fixed_term', 'fees', 'unknown'];

export const SCHEDULE_LABEL: Record<Schedule, string> = {
  full_time: 'jornada completa',
  part_time: 'part time',
  shifts: 'por turnos',
  freelance: 'freelance / honorarios',
  internship: 'práctica',
  unknown: 'jornada sin dato',
};

export const CONTRACT_LABEL: Record<Contract, string> = {
  permanent: 'indefinido',
  fixed_term: 'plazo fijo',
  fees: 'honorarios',
  unknown: 'contrato sin dato',
};

export interface SearchFilters {
  keywords: string[];
  portals: string[];
  include_terms: string[];
  exclude_terms: string[];
  blacklist_companies: string[];
  min_salary: number | null;
  location: string | null;
  max_per_portal: number;
  modality: ModalityFilter;
  /** Exige que el título contenga todas las palabras de alguna palabra clave. */
  title_match: boolean;
  /** Jornadas aceptadas; vacío = todas. */
  schedules: Schedule[];
  /** Tipos de contrato aceptados; vacío = todos. */
  contracts: Contract[];
  min_hours: number | null;
  max_hours: number | null;
  /** Si hay filtro de jornada/horas/contrato, descarta los avisos que no traen ese dato. */
  exclude_unknown_terms: boolean;
  /** Activa el agente de búsqueda web con IA (además de los portales). */
  use_agent: boolean;
  /** Máximo de leads que el agente de búsqueda web puede aportar por barrido. */
  agent_max: number;
}

export function defaultFilters(): SearchFilters {
  return {
    keywords: ['programador'],
    portals: [],
    include_terms: [],
    exclude_terms: [],
    blacklist_companies: [],
    min_salary: null,
    location: null,
    max_per_portal: 12,
    modality: 'all',
    title_match: false,
    schedules: [],
    contracts: [],
    min_hours: null,
    max_hours: null,
    exclude_unknown_terms: false,
    use_agent: false,
    agent_max: 8,
  };
}

/** Normaliza un objeto (posiblemente venido de JSON viejo o de la UI) a SearchFilters válido. */
export function normalizeFilters(input: Partial<SearchFilters> | null | undefined): SearchFilters {
  const d = defaultFilters();
  const f = { ...d, ...(input ?? {}) } as SearchFilters;
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
  f.keywords = list(f.keywords);
  if (f.keywords.length === 0) f.keywords = [...d.keywords];
  f.portals = list(f.portals);
  f.include_terms = list(f.include_terms);
  f.exclude_terms = list(f.exclude_terms);
  f.blacklist_companies = list(f.blacklist_companies);
  f.max_per_portal = Math.min(50, Math.max(1, Math.round(Number(f.max_per_portal) || d.max_per_portal)));
  f.agent_max = Math.min(25, Math.max(1, Math.round(Number(f.agent_max) || d.agent_max)));
  f.min_salary =
    typeof f.min_salary === 'number' && Number.isFinite(f.min_salary) && f.min_salary > 0
      ? Math.round(f.min_salary)
      : null;
  const loc = typeof f.location === 'string' ? f.location.trim() : '';
  f.location = loc ? loc : null;
  if (!['all', 'remote_only', 'hybrid', 'onsite'].includes(f.modality)) f.modality = 'all';
  f.use_agent = Boolean(f.use_agent);
  f.title_match = Boolean(f.title_match);
  f.exclude_unknown_terms = Boolean(f.exclude_unknown_terms);
  f.schedules = SCHEDULES.filter((x) => x !== 'unknown' && list(f.schedules).includes(x));
  f.contracts = CONTRACTS.filter((x) => x !== 'unknown' && list(f.contracts).includes(x));
  const hours = (v: unknown): number | null => {
    const n = Number(v);
    return v === null || v === undefined || v === '' || !Number.isFinite(n) || n <= 0 ? null : Math.min(80, Math.round(n));
  };
  f.min_hours = hours(f.min_hours);
  f.max_hours = hours(f.max_hours);
  if (f.min_hours !== null && f.max_hours !== null && f.min_hours > f.max_hours) [f.min_hours, f.max_hours] = [f.max_hours, f.min_hours];
  return f;
}

export interface Job {
  id: number;
  portal: string;
  external_id: string;
  url: string;
  title: string;
  company: string;
  location: string | null;
  modality_raw: string | null;
  verified_modality: VerifiedModality | null;
  modality_evidence: string | null;
  modality_confidence: number | null;
  salary_text: string | null;
  salary_min: number | null;
  schedule: Schedule;
  /** true: la jornada se dedujo del título/descripción, no de un campo del portal. */
  schedule_inferred: boolean;
  weekly_hours: number | null;
  contract: Contract;
  description: string;
  tags: string[];
  published_at: string | null;
  scraped_at: string;
  hash: string;

  eval_status: EvalStatus;
  eval_score: number | null;
  eval_summary: string | null;
  eval_matched: string[];
  eval_missing: string[];
  eval_red_flags: string[];
  eval_provider: string | null;
  eval_model: string | null;
  eval_at: string | null;
}

/** Oferta cruda tal como la entrega un portal o el agente de búsqueda. */
export interface RawJob {
  portal: string;
  external_id: string;
  url: string;
  title: string;
  company: string;
  location?: string | null;
  modality_raw?: string | null;
  salary_text?: string | null;
  /** Jornada tal como la informa el portal («Jornada Completa», «Full-time», «42 horas semanales»). */
  schedule_raw?: string | null;
  /** Tipo de contrato tal como lo informa el portal («Plazo fijo», «Contrata», «Honorarios»). */
  contract_raw?: string | null;
  /** HTML o texto plano; se limpia antes de guardar. */
  description?: string | null;
  tags?: string[];
  published_at?: string | null;
}

export class ScanSummary {
  eval_only = false;
  scraped = 0;
  filtered = 0;
  inserted = 0;
  merged = 0;
  agent_leads = 0;
  evaluated = 0;
  eval_failed = 0;
  errors: string[] = [];
  started_at = '';
  finished_at = '';

  static from(init: Partial<ScanSummary>): ScanSummary {
    return Object.assign(new ScanSummary(), init);
  }

  headline(): string {
    const parts: string[] = [];
    if (this.eval_only) {
      parts.push('Reevaluación');
      parts.push(`${this.evaluated} evaluadas`);
      if (this.eval_failed > 0) parts.push(`${this.eval_failed} con error`);
      return parts.join(' · ');
    }
    // `inserted` ya incluye los leads nuevos del agente; `agent_leads` solo desglosa cuántos fueron suyos.
    parts.push(`${this.inserted} nuevas${this.agent_leads > 0 ? ` (${this.agent_leads} del agente)` : ''}`);
    if (this.merged > 0) parts.push(`${this.merged} ya conocidas`);
    if (this.filtered > 0) parts.push(`${this.filtered} descartadas por filtros`);
    parts.push(`${this.evaluated} evaluadas`);
    if (this.eval_failed > 0) parts.push(`${this.eval_failed} con error`);
    return `Barrido: ${parts.join(' · ')}`;
  }
}

export type ScanEvent =
  | { type: 'log'; line: string }
  | { type: 'stage'; stage: string }
  | { type: 'progress'; done: number; total: number }
  | { type: 'jobs-changed' }
  | { type: 'finished'; summary: ScanSummary };

export const SCAN_EVENT_TYPES = ['log', 'stage', 'progress', 'jobs-changed', 'finished'] as const;

// ---------- Evaluación IA ----------

export interface JobEvaluation {
  score: number;
  modality: VerifiedModality;
  modality_evidence: string;
  modality_confidence: number;
  summary: string;
  matched: string[];
  missing: string[];
  red_flags: string[];
}

// ---------- CV ----------

export interface CvExperience {
  role: string;
  company: string;
  period: string;
  bullets: string[];
  /** Ciudad del puesto (plantilla Harvard: a la derecha de la organización). */
  location?: string;
}

export interface CvProfileData {
  full_name: string;
  headline: string;
  email: string;
  phone: string;
  location: string;
  links: string[];
  summary: string;
  skills: string[];
  experience: CvExperience[];
  education: { title: string; institution: string; period: string; location?: string }[];
  /** «Liderazgo y actividades»: voluntariado, cargos estudiantiles, proyectos. */
  activities?: CvExperience[];
  languages?: string[];
  raw_text?: string;
}

export interface CvProfile {
  id: number;
  name: string;
  data: CvProfileData;
  created_at: string;
  updated_at: string;
}

/** Diseño del .docx exportado: `harvard2025` (plantilla oficial, por defecto), `harvard` (simple) o `moderna` (con color). */
export type CvTemplate = 'harvard2025' | 'harvard' | 'moderna';
export const CV_TEMPLATES: readonly CvTemplate[] = ['harvard2025', 'harvard', 'moderna'];
/** Valor recibido por IPC → plantilla válida (por defecto la oficial de Harvard). */
export function toCvTemplate(v: unknown): CvTemplate {
  return CV_TEMPLATES.includes(v as CvTemplate) ? (v as CvTemplate) : 'harvard2025';
}

/** Propuesta de adaptación del CV a una oferta concreta. */
export interface CvProposalData {
  summary: string;
  experience: CvExperience[];
  skills_order: string[];
  keywords_added: string[];
  gaps: string[];
  notes: string;
}

export interface TailoredCv {
  id: number;
  job_id: number | null;
  profile_id: number | null;
  title: string;
  company: string;
  data: CvProposalData;
  file_path: string | null;
  created_at: string;
}

export function emptyCvProfileData(): CvProfileData {
  return {
    full_name: '',
    headline: '',
    email: '',
    phone: '',
    location: '',
    links: [],
    summary: '',
    skills: [],
    experience: [],
    education: [],
  };
}

export function normalizeCvProposal(input: unknown, base: CvProfileData): CvProposalData {
  const o = (input ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const exp = Array.isArray(o.experience)
    ? (o.experience as Record<string, unknown>[]).map((e, i) => {
        const bullets = arr(e.bullets);
        return {
          role: str(e.role) || base.experience[i]?.role || '',
          company: str(e.company) || base.experience[i]?.company || '',
          period: str(e.period) || base.experience[i]?.period || '',
          // Sin viñetas en la propuesta se conservan las del CV base para ese puesto.
          bullets: bullets.length > 0 ? bullets : [...(base.experience[i]?.bullets ?? [])],
        };
      })
    : base.experience.map((e) => ({ ...e, bullets: [...e.bullets] }));
  // Normalización local (sin importar util.ts, que usa node:crypto y también carga el renderer).
  const skillKey = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  const baseSkillSpelling = new Map(base.skills.map((s) => [skillKey(s), s] as const));
  return {
    summary: str(o.summary) || base.summary,
    experience: exp.filter((e) => e.bullets.length > 0 || e.role),
    // Conserva el orden del modelo pero adopta la grafía del CV base («rust» → «Rust»).
    skills_order: arr(o.skills_order).map((s) => baseSkillSpelling.get(skillKey(s)) ?? s),
    keywords_added: arr(o.keywords_added),
    gaps: arr(o.gaps),
    notes: str(o.notes),
  };
}

// ---------- Proveedores IA ----------

export type ProviderId =
  | 'freellmapi'
  | 'openai'
  | 'openrouter'
  | 'anthropic'
  | 'gemini'
  | 'xai'
  | 'perplexity'
  | 'ollama'
  | 'compatible';

export type ProviderKind =
  | 'openai-compatible'
  | 'openai'
  | 'openrouter'
  | 'anthropic'
  | 'gemini'
  | 'xai'
  | 'perplexity';

export interface ProviderPreset {
  id: ProviderId;
  kind: ProviderKind;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  needsKey: boolean;
  /** Tiene búsqueda web nativa (herramienta del lado del proveedor). */
  nativeWebSearch: boolean;
  hint: string;
}

export interface ProviderConfig {
  id: ProviderId;
  kind: ProviderKind;
  baseUrl: string;
  model: string;
  apiKey: string;
}

/** Lo que ve el renderer de un proveedor: la clave nunca sale completa del proceso main. */
export interface ProviderView {
  id: ProviderId;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyMask: string;
  active: boolean;
  needsKey: boolean;
  nativeWebSearch: boolean;
  hint: string;
}

export type SearchToolId = 'none' | 'tavily' | 'exa' | 'brave';

export interface SearchToolPreset {
  id: SearchToolId;
  label: string;
  defaultBaseUrl: string;
  needsKey: boolean;
  hint: string;
}

export interface SearchToolConfig {
  id: SearchToolId;
  baseUrl: string;
  apiKey: string;
}

export interface AiStateView {
  /** El sistema ofrece un almacén seguro (safeStorage) para cifrar las claves. */
  encryptionAvailable: boolean;
  activeProvider: ProviderId;
  providers: ProviderView[];
  searchTool: { id: SearchToolId; baseUrl: string; hasKey: boolean; keyMask: string };
  searchTools: SearchToolPreset[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  model: string;
  usage?: { input?: number; output?: number };
}

export interface WebSearchRequest {
  query: string;
  maxResults?: number;
  allowedDomains?: string[];
  signal?: AbortSignal;
}

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
  published_at?: string | null;
  source: string;
}

export interface AgentLead {
  title: string;
  company: string;
  url: string;
  location?: string | null;
  modality_hint?: string | null;
  salary_text?: string | null;
  published_at?: string | null;
  snippet?: string | null;
}

export interface AgentSearchRequest {
  keywords: string[];
  include_terms: string[];
  exclude_terms: string[];
  location: string | null;
  modality: ModalityFilter;
  maxLeads: number;
  signal?: AbortSignal;
}
