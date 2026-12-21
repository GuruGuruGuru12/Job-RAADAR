//! Interfaz de línea de comandos y modo headless (`--scan-once`).

import { Database } from './db.ts';
import { runScan, type ScanConfig } from './orchestrator.ts';
import { normalizeRuntime, runtimeLabel, type LlmRuntime } from './ai/llm.ts';
import { getPreset, isProviderId, isSearchToolId, PROVIDER_PRESETS, SEARCH_TOOL_PRESETS, getSearchToolPreset } from './providers/presets.ts';
import { portalInfo } from './scrapers/index.ts';
import { PORTALS } from './scrapers/index.ts';
import {
  ENC_PREFIX,
  LEGACY_API_KEY,
  PLAIN_PREFIX,
  keySettingName,
  loadAiSettings,
  providerSettingsOrDefaults,
  saveAiSettings,
  searchKeySettingName,
} from './settings.ts';
import type { Contract, ProviderId, ScanEvent, Schedule, SearchFilters, VerifiedModality } from './types.ts';
import { MODALITY_BADGE, ScanSummary, VERIFIED_MODALITIES, defaultFilters, normalizeFilters } from './types.ts';
import { errorMessage, fold } from './util.ts';
import { APP_NAME, APP_VERSION } from './version.ts';

export const HELP = `cl-job-radar — radar de ofertas de empleo en Chile con verificación de remoto real y agentes de IA

USO:
    cl-job-radar [OPCIONES]
    (la interfaz gráfica se abre con la app de escritorio: npm start)

OPCIONES:
    --mock-ai             No llama a ningún proveedor de IA: evaluación y CV simulados en local.
    --mock-scrape         Usa avisos de ejemplo locales en vez de consultar los portales.
    --scan-once           Ejecuta un barrido headless, imprime el resumen y termina.
    --eval-only           Con --scan-once: solo reevalúa ofertas pendientes (sin scrapear).
    --list-portals        Lista los portales disponibles y termina.
    --db <ruta>           Base SQLite (por defecto: jobs.db).
    --provider <id>       Proveedor de IA: ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}.
                          (por defecto: $LLM_PROVIDER o el proveedor activo guardado; si no, freellmapi)
    --api-key <clave>     API key del proveedor (se guarda en la base y se reutiliza).
    --base-url <url>      URL base del proveedor (por defecto: $LLM_BASE_URL o la del proveedor;
                          FreeLLMAPI: http://localhost:3001/v1).
    --model <modelo>      Modelo a solicitar (por defecto: $LLM_MODEL o el del proveedor).
    --agent               Activa el agente de búsqueda web con IA (además de los portales).
    --search-tool <id>    Herramienta de búsqueda para el agente: ${SEARCH_TOOL_PRESETS.map((p) => p.id).join(', ')}.
    --search-key <clave>  API key de la herramienta de búsqueda (se guarda en la base).
    --portals <a,b,..>    (Con --scan-once) portales a consultar; por defecto todos.
    --keywords <a,b,..>   (Con --scan-once) palabras clave; por defecto "programador".
    --max <n>             (Con --scan-once) tope de avisos por portal y keyword (por defecto 12).
    --jornada <a,b,..>    (Con --scan-once) completa, parcial, turnos, freelance, practica.
    --horas-min <n>       (Con --scan-once) mínimo de horas semanales.
    --horas-max <n>       (Con --scan-once) máximo de horas semanales.
    --contrato <a,b,..>   (Con --scan-once) indefinido, plazo-fijo, honorarios.
    --cargo-en-titulo     (Con --scan-once) la palabra clave debe estar en el título.
    --excluir-sin-dato    (Con --scan-once) descarta avisos sin jornada/horas/contrato informados.
    --version             Muestra la versión y termina.
    -h, --help            Muestra esta ayuda.

VARIABLES DE ENTORNO:
    LLM_PROVIDER          Proveedor por defecto (mismo id que --provider).
    LLM_BASE_URL          URL base del proveedor compatible con OpenAI (FreeLLMAPI por defecto).
    LLM_API_KEY           API key del proveedor (se envía como Bearer o en la cabecera del proveedor).
    LLM_MODEL             Modelo (FreeLLMAPI: "auto").
    TAVILY_API_KEY, EXA_API_KEY, BRAVE_SEARCH_API_KEY
                          API key de la herramienta de búsqueda del agente.

EJEMPLOS:
    Prueba sin red:     node dist/cli/index.js --mock-ai --mock-scrape --scan-once --keywords programador
    FreeLLMAPI local:   node dist/cli/index.js --scan-once --keywords "programador,backend" --max 10
    OpenAI + agente:    node dist/cli/index.js --scan-once --provider openai --model <modelo> --agent
`;

export interface Cli {
  mockAi: boolean;
  mockScrape: boolean;
  scanOnce: boolean;
  evalOnly: boolean;
  listPortals: boolean;
  help: boolean;
  version: boolean;
  agent: boolean;
  db: string;
  provider?: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  searchTool?: string;
  searchKey?: string;
  portals?: string[];
  keywords?: string[];
  max?: number;
  schedules?: Schedule[];
  contracts?: Contract[];
  minHours?: number;
  maxHours?: number;
  titleMatch?: boolean;
  excludeUnknownTerms?: boolean;
}

const SCHEDULE_ARGS: Record<string, Schedule> = {
  completa: 'full_time',
  parcial: 'part_time',
  turnos: 'shifts',
  freelance: 'freelance',
  practica: 'internship',
};
const CONTRACT_ARGS: Record<string, Contract> = {
  indefinido: 'permanent',
  'plazo-fijo': 'fixed_term',
  honorarios: 'fees',
};

function enumList<T>(flag: string, raw: string, map: Record<string, T>): T[] {
  return raw.split(/[,;]/).map((x) => x.trim()).filter(Boolean).map((v) => {
    const k = fold(v).trim().replace(/\s+/g, '-');
    const hit = map[k];
    if (hit === undefined) throw new Error(`${flag}: valor desconocido «${v}» (usa: ${Object.keys(map).join(', ')})`);
    return hit;
  });
}

function hoursArg(flag: string, raw: string): number {
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0 || n > 80) throw new Error(`${flag} debe ser un número entre 1 y 80 (recibido: ${raw})`);
  return n;
}

export function parseArgs(args: string[]): Cli {
  const cli: Cli = {
    mockAi: false,
    mockScrape: false,
    scanOnce: false,
    evalOnly: false,
    listPortals: false,
    help: false,
    version: false,
    agent: false,
    db: 'jobs.db',
  };
  if (args.length === 0) return cli;

  const needValue = (flag: string, inline: string | undefined, next: () => string | undefined): string => {
    if (inline !== undefined) return inline;
    const v = next();
    if (v === undefined) throw new Error(`falta el valor para ${flag}`);
    return v;
  };
  const splitList = (raw: string): string[] =>
    raw
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let flag = arg;
    let inline: string | undefined;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flag = arg.slice(0, eq);
        inline = arg.slice(eq + 1);
      }
    }
    const next = () => (i + 1 < args.length ? args[++i] : undefined);
    switch (flag) {
      case '-h':
      case '--help':
        cli.help = true;
        break;
      case '--version':
        cli.version = true;
        break;
      case '--mock-ai':
        cli.mockAi = true;
        break;
      case '--mock-scrape':
        cli.mockScrape = true;
        break;
      case '--scan-once':
        cli.scanOnce = true;
        break;
      case '--eval-only':
        cli.evalOnly = true;
        break;
      case '--list-portals':
        cli.listPortals = true;
        break;
      case '--agent':
        cli.agent = true;
        break;
      case '--db':
        cli.db = needValue(flag, inline, next);
        break;
      case '--provider':
        cli.provider = needValue(flag, inline, next);
        break;
      case '--api-key':
        cli.apiKey = needValue(flag, inline, next);
        break;
      case '--base-url':
        cli.baseUrl = needValue(flag, inline, next);
        break;
      case '--model':
        cli.model = needValue(flag, inline, next);
        break;
      case '--search-tool':
        cli.searchTool = needValue(flag, inline, next);
        break;
      case '--search-key':
        cli.searchKey = needValue(flag, inline, next);
        break;
      case '--portals': {
        const list = splitList(needValue(flag, inline, next));
        if (list.length === 0) throw new Error('--portals no puede estar vacío');
        cli.portals = list;
        break;
      }
      case '--keywords': {
        const list = splitList(needValue(flag, inline, next));
        if (list.length === 0) throw new Error('--keywords no puede estar vacío');
        cli.keywords = list;
        break;
      }
      case '--max': {
        const raw = needValue(flag, inline, next).trim();
        const n = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) {
          throw new Error(`--max debe ser un entero positivo (recibido: ${raw})`);
        }
        if (n <= 0) throw new Error('--max debe ser mayor que 0');
        cli.max = n;
        break;
      }
      case '--jornada':
        cli.schedules = enumList(flag, needValue(flag, inline, next), SCHEDULE_ARGS);
        break;
      case '--contrato':
        cli.contracts = enumList(flag, needValue(flag, inline, next), CONTRACT_ARGS);
        break;
      case '--horas-min':
        cli.minHours = hoursArg(flag, needValue(flag, inline, next));
        break;
      case '--horas-max':
        cli.maxHours = hoursArg(flag, needValue(flag, inline, next));
        break;
      case '--cargo-en-titulo':
        cli.titleMatch = true;
        break;
      case '--excluir-sin-dato':
        cli.excludeUnknownTerms = true;
        break;
      default:
        throw new Error(`opción desconocida: ${arg}\n\nUsa --help para ver las opciones disponibles.`);
    }
  }
  return cli;
}

/** Filtros iniciales derivados de la CLI (para `--scan-once`). */
export function scanFiltersFromCli(cli: Cli): SearchFilters {
  const f = defaultFilters();
  f.portals = cli.portals ? [...cli.portals] : [];
  f.keywords = cli.keywords ? [...cli.keywords] : [...f.keywords];
  if (cli.max !== undefined) f.max_per_portal = Math.max(1, cli.max);
  f.use_agent = cli.agent;
  if (cli.schedules) f.schedules = cli.schedules;
  if (cli.contracts) f.contracts = cli.contracts;
  if (cli.minHours !== undefined) f.min_hours = cli.minHours;
  if (cli.maxHours !== undefined) f.max_hours = cli.maxHours;
  f.title_match = cli.titleMatch ?? false;
  f.exclude_unknown_terms = cli.excludeUnknownTerms ?? false;
  return normalizeFilters(f);
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : undefined;
}

/** Lee la API key guardada para un proveedor; ignora las cifradas por la app de escritorio. */
export function readSavedKey(db: Database, id: ProviderId): { key: string; encrypted: boolean } {
  const candidates = [db.getSetting(keySettingName(id))];
  if (id === 'freellmapi') candidates.push(db.getSetting(LEGACY_API_KEY));
  for (const raw of candidates) {
    if (!raw) continue;
    if (raw.startsWith(ENC_PREFIX)) return { key: '', encrypted: true };
    if (raw.startsWith(PLAIN_PREFIX)) {
      const k = raw.slice(PLAIN_PREFIX.length).trim();
      if (k) return { key: k, encrypted: false };
      continue;
    }
    if (raw.trim()) return { key: raw.trim(), encrypted: false };
  }
  return { key: '', encrypted: false };
}

export function readSavedSearchKey(db: Database, id: string): string {
  const raw = db.getSetting(searchKeySettingName(id));
  if (!raw || raw.startsWith(ENC_PREFIX)) return '';
  return (raw.startsWith(PLAIN_PREFIX) ? raw.slice(PLAIN_PREFIX.length) : raw).trim();
}

export interface CliRuntimeResult {
  runtime: LlmRuntime;
  providerId: ProviderId;
  notes: string[];
}

/**
 * Construye el runtime de IA para la CLI con prioridad:
 * flags > variables de entorno > ajustes guardados en la base > valores por defecto.
 * Las claves pasadas por flag se guardan en la base para próximos usos.
 */
export function buildRuntime(cli: Cli, db: Database): CliRuntimeResult {
  const notes: string[] = [];
  const settings = loadAiSettings(db);

  const providerRaw = cli.provider ?? env('LLM_PROVIDER') ?? settings.activeProvider;
  if (!isProviderId(providerRaw)) {
    throw new Error(
      `proveedor desconocido: ${providerRaw}. Proveedores disponibles: ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}`,
    );
  }
  const providerId: ProviderId = providerRaw;
  const preset = getPreset(providerId);
  const saved = providerSettingsOrDefaults(settings, providerId);

  const baseUrl = (cli.baseUrl ?? env('LLM_BASE_URL') ?? saved.baseUrl).trim() || preset.defaultBaseUrl;
  const model = (cli.model ?? env('LLM_MODEL') ?? saved.model).trim() || preset.defaultModel;

  let apiKey = (cli.apiKey ?? env('LLM_API_KEY') ?? '').trim();
  if (!apiKey) {
    const stored = readSavedKey(db, providerId);
    apiKey = stored.key;
    if (stored.encrypted) {
      notes.push(
        `La API key guardada para ${preset.label} está cifrada por la app de escritorio y la CLI no puede leerla: usa --api-key o LLM_API_KEY.`,
      );
    }
  }

  // Persistencia de lo indicado explícitamente (--api-key "se guarda y persiste").
  if (cli.apiKey !== undefined && cli.apiKey.trim()) {
    db.setSetting(keySettingName(providerId), cli.apiKey.trim());
    if (providerId === 'freellmapi') db.setSetting(LEGACY_API_KEY, cli.apiKey.trim());
  }
  if (cli.provider || cli.baseUrl || cli.model) {
    const prev = settings.providers[providerId];
    settings.providers[providerId] = {
      baseUrl: cli.baseUrl?.trim() || prev?.baseUrl || saved.baseUrl,
      model: cli.model?.trim() || prev?.model || (preset.defaultModel ? saved.model : ''),
    };
    if (cli.provider) settings.activeProvider = providerId;
    saveAiSettings(db, settings);
  }

  // Herramienta de búsqueda del agente.
  let toolId = settings.searchTool.id;
  if (cli.searchTool !== undefined) {
    if (!isSearchToolId(cli.searchTool)) {
      throw new Error(
        `herramienta de búsqueda desconocida: ${cli.searchTool}. Opciones: ${SEARCH_TOOL_PRESETS.map((p) => p.id).join(', ')}`,
      );
    }
    toolId = cli.searchTool;
    settings.searchTool.id = toolId;
    saveAiSettings(db, settings);
  }
  const toolPreset = getSearchToolPreset(toolId);
  const envToolKey: Record<string, string | undefined> = {
    tavily: env('TAVILY_API_KEY'),
    exa: env('EXA_API_KEY'),
    brave: env('BRAVE_SEARCH_API_KEY') ?? env('BRAVE_API_KEY'),
    none: undefined,
  };
  let toolKey = (cli.searchKey ?? envToolKey[toolId] ?? '').trim();
  if (cli.searchKey !== undefined && cli.searchKey.trim()) {
    db.setSetting(searchKeySettingName(toolId), cli.searchKey.trim());
  }
  if (!toolKey && toolId !== 'none') {
    const stored = db.getSetting(searchKeySettingName(toolId));
    if (stored?.startsWith(ENC_PREFIX)) {
      notes.push(`La API key guardada de ${toolPreset.label} está cifrada por la app de escritorio y la CLI no puede leerla.`);
    } else if (stored) {
      toolKey = (stored.startsWith(PLAIN_PREFIX) ? stored.slice(PLAIN_PREFIX.length) : stored).trim();
    }
  }

  // En modo simulado el runtime no necesita ni debe exponer claves.
  const runtime: LlmRuntime = normalizeRuntime({
    mock: cli.mockAi,
    provider: { id: providerId, kind: preset.kind, baseUrl, model, apiKey: cli.mockAi ? '' : apiKey },
    searchTool: { id: toolId, baseUrl: settings.searchTool.baseUrl || toolPreset.defaultBaseUrl, apiKey: cli.mockAi ? '' : toolKey },
  });
  return { runtime, providerId, notes };
}

export function printPortals(): void {
  console.log(`Portales disponibles (${PORTALS.length}):\n`);
  console.log(`${'ID'.padEnd(12)} ${'GRUPO'.padEnd(6)} ${'NOMBRE'.padEnd(14)} ACCESO`);
  console.log('-'.repeat(64));
  for (const p of PORTALS) {
    console.log(`${p.id.padEnd(12)} ${String(p.group).padEnd(6)} ${p.display_name.padEnd(14)} ${p.needs_browser ? 'navegador (Playwright)' : 'HTTP (API pública)'}`);
  }
  console.log('\nGrupo 1: búsqueda general · Grupo 2: técnico / público / internacional');
  console.log('Laborum, Bumeran e Indeed usan worker/pw_worker.py (Python + Playwright; CLJR_PYTHON, CLJR_WORKER_SCRIPT).');
  console.log('Condiciones de uso:');
  for (const p of PORTALS) if (p.terms) console.log(`  · ${p.display_name}: ${p.terms}`);
}

function printDbState(db: Database, dbPath: string): void {
  let jobs;
  try {
    jobs = db.allJobs();
  } catch (e) {
    console.log(`\nNo se pudo releer la base ${dbPath}: ${errorMessage(e)}`);
    return;
  }
  const pending = jobs.filter((j) => j.eval_status !== 'evaluated').length;
  const counts = jobs.reduce<Record<string, number>>((acc, j) => {
    const k = j.verified_modality ?? 'none';
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});
  const parts = VERIFIED_MODALITIES.map((m: VerifiedModality) => `${MODALITY_BADGE[m]} ${counts[m] ?? 0}`);
  console.log(`\nBase de datos: ${dbPath} · ${jobs.length} ofertas en total`);
  console.log(`Modalidades: ${parts.join(' · ')}`);
  const none = counts.none ?? 0;
  if (none > 0 || pending > 0) console.log(`Sin clasificar: ${none} · pendientes de evaluación: ${pending}`);
}

export async function runScanOnce(cli: Cli): Promise<number> {
  const filters = scanFiltersFromCli(cli);
  for (const id of filters.portals) {
    if (!portalInfo(id)) {
      console.error(`error: portal desconocido: ${id}. Usa --list-portals para ver los ids válidos.`);
      return 2;
    }
  }
  if (!cli.evalOnly && (filters.keywords.length === 0 || (cli.keywords && cli.keywords.length === 0))) {
    console.error('error: debes indicar al menos una palabra clave (--keywords)');
    return 2;
  }

  let db: Database;
  try {
    db = new Database(cli.db);
  } catch (e) {
    console.error(`error: no se pudo abrir la base ${cli.db}: ${errorMessage(e)}`);
    return 1;
  }

  let runtime: LlmRuntime;
  try {
    for (const n of db.notices) console.log(`[bd] ${n}`);
    const built = buildRuntime(cli, db);
    runtime = built.runtime;
    for (const n of built.notes) console.log(`[aviso] ${n}`);
  } catch (e) {
    console.error(`error: ${errorMessage(e)}`);
    db.close();
    return 2;
  }

  const dbSummary = db;
  try {
    const cfg: ScanConfig = {
      dbPath: cli.db,
      filters,
      llm: runtime,
      mockScrape: cli.mockScrape,
      evalOnly: cli.evalOnly,
    };
    console.log(
      `${APP_NAME} · barrido headless · base: ${cli.db} · IA: ${runtimeLabel(runtime)}` +
        (runtime.mock ? '' : ` (${runtime.provider.baseUrl})`),
    );
    console.log(`Portales: ${(filters.portals.length ? filters.portals : PORTALS.map((p) => p.id)).join(', ')} · palabras clave: ${filters.keywords.join(', ')}`);
    if (filters.use_agent) {
      console.log(
        `Agente de búsqueda web: activado (${runtime.searchTool.id === 'none' ? 'sin herramienta externa' : 'herramienta ' + runtime.searchTool.id}, máx. ${filters.agent_max} leads)`,
      );
    }
    if (cli.mockScrape && !cli.evalOnly) console.log('Modo --mock-scrape activo: se usarán avisos de ejemplo locales.');
    console.log('');

    let summary: ScanSummary | null = null;
    let fatal: string | null = null;
    const emit = (ev: ScanEvent) => {
      if (ev.type === 'log') console.log(ev.line);
      else if (ev.type === 'finished') summary = ev.summary;
    };
    try {
      summary = await runScan(cfg, emit);
    } catch (e) {
      fatal = errorMessage(e);
    }
    if (fatal) {
      console.error(`\nERROR: ${fatal}`);
      return 1;
    }
    const s = summary as ScanSummary | null;
    if (!s) {
      console.error('\nERROR: el barrido terminó sin resumen.');
      return 1;
    }

    console.log('\n=== Resumen ===');
    console.log(s.headline());
    if (!s.eval_only) {
      console.log(
        `Avisos obtenidos: ${s.scraped} · nuevos: ${s.inserted} · fusionados con existentes: ${s.merged} · descartados por filtros: ${s.filtered}` +
          (s.agent_leads > 0 ? ` · del agente: ${s.agent_leads}` : ''),
      );
    }
    console.log(`Evaluación IA: ${s.evaluated} evaluadas · ${s.eval_failed} con error (quedan pendientes)`);
    if (s.errors.length > 0) {
      console.log(`\nErrores / avisos (${s.errors.length}):`);
      for (const e of s.errors.slice(0, 20)) console.log(`  - ${e}`);
      if (s.errors.length > 20) console.log(`  … y ${s.errors.length - 20} más`);
    }
    printDbState(dbSummary, cli.db);
    return 0;
  } finally {
    dbSummary.close();
  }
}

/** Punto de entrada de la CLI: devuelve el código de salida. */
export async function main(argv: string[]): Promise<number> {
  let cli: Cli;
  try {
    cli = parseArgs(argv);
  } catch (e) {
    console.error(`error: ${errorMessage(e)}`);
    return 2;
  }
  if (cli.help) {
    console.log(HELP);
    return 0;
  }
  if (cli.version) {
    console.log(`${APP_NAME} ${APP_VERSION}`);
    return 0;
  }
  if (cli.listPortals) {
    printPortals();
    return 0;
  }
  if (!cli.scanOnce) {
    console.error(
      'Esta compilación no abre la interfaz gráfica desde la línea de comandos.\n' +
        'Usa la app de escritorio (npm start) o ejecuta un barrido sin interfaz con --scan-once. Consulta --help.',
    );
    return 2;
  }
  return runScanOnce(cli);
}
