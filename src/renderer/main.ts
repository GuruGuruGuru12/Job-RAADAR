//! Arranque del renderer: carga el estado inicial, monta las tres pestañas y coordina el barrido.

import type { ModalityFilter, ScanEvent, SearchFilters } from '../core/types.ts';
import { defaultFilters } from '../core/types.ts';
import { APP_VERSION } from '../core/version.ts';
import type {
  AppContext,
  AppState,
  CvTabController,
  JobsModalityChip,
  JobsTabController,
  SearchTabController,
  TabId,
} from './context.ts';
import { mountCvTab } from './tabCv.ts';
import { mountJobsTab } from './tabJobs.ts';
import { mountSearchTab } from './tabSearch.ts';
import { errorText, esc, fmtTime, qs, qsa, readPref, toast } from './ui.ts';

function initialState(): AppState {
  return {
    tab: 'search',
    filters: defaultFilters(),
    filtersDirty: false,
    portals: [],
    ai: null,
    // Preferencias locales del barrido (no viven en la base).
    mockAi: readPref('cljr.mockAi') === '1',
    mockScrape: readPref('cljr.mockScrape') === '1',
    jobs: [],
    counts: {},
    pending: 0,
    jobsUi: { query: '', chip: 'all', sort: 'score', selectedId: null },
    scan: { running: false, stage: '', done: 0, total: 0, log: [], summary: null },
    cv: { profiles: [], tailored: [], profileId: null, jobId: null, tailoredId: null, tailoring: false, lastModel: null },
  };
}

function showFatal(message: string): void {
  const view = document.getElementById('view');
  if (!view) return;
  view.innerHTML = `<div class="fatal">
    <h1>No se pudo iniciar la interfaz</h1>
    <p>${esc(message)}</p>
    <p class="hint">Cierra la aplicación y vuelve a abrirla. Si el problema sigue, revisa la consola o elimina el archivo de base de datos local (se pedirá confirmación antes de borrar nada desde la app).</p>
  </div>`;
}

async function boot(): Promise<void> {
  const api = window.api;
  if (!api) {
    showFatal('El preload no está disponible: la ventana se abrió sin el puente seguro (window.api).');
    return;
  }

  const versionEl = document.getElementById('brand-version');
  if (versionEl) versionEl.textContent = `v${APP_VERSION}`;

  const state = initialState();

  const tabs: { search: SearchTabController; jobs: JobsTabController; cv: CvTabController } = {
    search: null as unknown as SearchTabController,
    jobs: null as unknown as JobsTabController,
    cv: null as unknown as CvTabController,
  };

  function updateTabBadges(): void {
    const cj = document.getElementById('count-jobs');
    if (cj) cj.textContent = String(state.jobs.length);
    const cc = document.getElementById('count-cv');
    if (cc) cc.textContent = state.cv.tailored.length > 0 ? String(state.cv.tailored.length) : '';
  }

  function updateTopStatus(): void {
    const text = document.getElementById('top-status-text');
    const led = document.getElementById('top-led');
    if (!text || !led) return;
    led.classList.remove('led--live', 'led--ok', 'led--warn');
    if (state.scan.running) {
      text.textContent = 'Barriendo…';
      led.classList.add('led--live');
    } else if (state.pending > 0) {
      text.textContent = `${state.pending} pendiente${state.pending === 1 ? '' : 's'}`;
      led.classList.add('led--warn');
    } else {
      text.textContent = 'Al día';
      led.classList.add('led--ok');
    }
  }

  function setTab(tab: TabId): void {
    state.tab = tab;
    for (const sec of qsa<HTMLElement>(document, '.tab')) sec.hidden = sec.dataset.tab !== tab;
    for (const btn of qsa<HTMLButtonElement>(document, '.tab-btn')) {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
      btn.tabIndex = on ? 0 : -1;
    }
    if (tab === 'search') tabs.search.show();
    else if (tab === 'jobs') tabs.jobs.show();
    else tabs.cv.show();
  }

  function addLog(line: string): void {
    state.scan.log.push({ text: line, ts: fmtTime(new Date().toISOString()) });
    if (state.scan.log.length > 2000) state.scan.log.splice(0, state.scan.log.length - 2000);
    tabs.search.appendLog(line);
  }

  async function reloadJobs(): Promise<void> {
    try {
      const payload = await api.listJobs();
      state.jobs = payload.jobs;
      state.counts = payload.counts;
      state.pending = payload.pending;
      if (state.jobsUi.selectedId !== null && !state.jobs.some((j) => j.id === state.jobsUi.selectedId)) {
        state.jobsUi.selectedId = null;
      }
      if (state.cv.jobId !== null && !state.jobs.some((j) => j.id === state.cv.jobId)) {
        state.cv.jobId = null;
      }
      updateTabBadges();
      updateTopStatus();
      tabs.jobs.render();
      tabs.cv.render();
      tabs.search.renderScanState();
    } catch (e) {
      toast(errorText(e), 'err');
    }
  }

  function syncJobsChip(modality: ModalityFilter): void {
    const map: Record<ModalityFilter, JobsModalityChip> = {
      all: 'all',
      remote_only: 'real_remote',
      hybrid: 'hybrid',
      onsite: 'onsite',
    };
    state.jobsUi.chip = map[modality] ?? 'all';
    tabs.jobs.render();
  }

  const ctx: AppContext = {
    api,
    state,
    get search() {
      return tabs.search;
    },
    get jobs() {
      return tabs.jobs;
    },
    get cv() {
      return tabs.cv;
    },
    setTab,
    updateTabBadges,
    updateTopStatus,
    reloadJobs,
    toast,
    syncJobsChip,
    async saveFilters(filters: SearchFilters): Promise<SearchFilters | null> {
      try {
        const saved = await api.saveFilters(filters);
        state.filters = saved;
        state.filtersDirty = false;
        syncJobsChip(saved.modality);
        return saved;
      } catch (e) {
        toast(errorText(e), 'err');
        return null;
      }
    },
    tailorForJob(jobId: number): void {
      // Si hay perfiles y ninguno elegido, se preselecciona el más reciente.
      if (state.cv.profileId === null && state.cv.profiles.length > 0) {
        state.cv.profileId = state.cv.profiles[0].id;
      }
      const existing = state.cv.tailored.find((t) => t.job_id === jobId && t.profile_id === state.cv.profileId);
      state.cv.tailoredId = existing ? existing.id : null;
      if (!existing) state.cv.lastModel = null;
      setTab('cv');
      tabs.cv.focusJob(jobId);
    },
    async startScan(evalOnly: boolean): Promise<void> {
      if (state.scan.running) return;
      // 1) Claves escritas y aún sin guardar: se sincronizan antes de cualquier barrido.
      const secretsOk = await tabs.search.flushSecrets();
      if (!secretsOk) return;
      tabs.search.renderAi();
      // 2) Filtros del formulario: se validan y guardan antes de lanzar.
      const filters = await tabs.search.commitFilters();
      if (!filters) return;

      state.scan.running = true;
      state.scan.stage = evalOnly ? 'Preparando la reevaluación…' : 'Preparando el barrido…';
      state.scan.done = 0;
      state.scan.total = 0;
      state.scan.log = [];
      state.scan.summary = null;
      tabs.search.clearLogView();
      tabs.search.renderScanState();
      updateTopStatus();

      try {
        const res = await api.startScan({ evalOnly, mockAi: state.mockAi, mockScrape: state.mockScrape });
        if (!res.started) {
          state.scan.running = false;
          state.scan.stage = '';
          addLog(`[error] ${res.error ?? 'No se pudo iniciar el barrido.'}`);
          tabs.search.renderScanState();
          updateTopStatus();
          toast(res.error ?? 'No se pudo iniciar el barrido.', 'err');
        }
      } catch (e) {
        state.scan.running = false;
        state.scan.stage = '';
        addLog(`[error] ${errorText(e)}`);
        tabs.search.renderScanState();
        updateTopStatus();
        toast(errorText(e), 'err');
      }
    },
    async cancelScan(): Promise<void> {
      if (!state.scan.running) return;
      state.scan.stage = 'Cancelando…';
      tabs.search.renderScanState();
      try {
        await api.cancelScan();
      } catch (e) {
        toast(errorText(e), 'err');
      }
    },
  };

  // ---------- Carga inicial ----------
  const [filters, portals, ai, jobsPayload, scanStatus] = await Promise.all([
    api.loadFilters(),
    api.listPortals(),
    api.aiState(),
    api.listJobs(),
    api.scanStatus(),
  ]);
  state.filters = filters;
  state.portals = portals;
  state.ai = ai;
  state.jobs = jobsPayload.jobs;
  state.counts = jobsPayload.counts;
  state.pending = jobsPayload.pending;
  state.scan.running = scanStatus.running;
  if (scanStatus.running) state.scan.stage = 'Barrido en curso…';

  const topStatus = document.getElementById('top-status');
  if (topStatus) topStatus.title = `Base de datos local: ${scanStatus.dbPath}`;

  // ---------- Montaje de pestañas ----------
  tabs.search = mountSearchTab(qs<HTMLElement>(document, '#tab-search'), ctx);
  tabs.jobs = mountJobsTab(qs<HTMLElement>(document, '#tab-jobs'), ctx);
  tabs.cv = mountCvTab(qs<HTMLElement>(document, '#tab-cv'), ctx);

  // ---------- Navegación ----------
  const tabButtons = qsa<HTMLButtonElement>(document, '.tab-btn');
  tabButtons.forEach((btn, i) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab as TabId));
    btn.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      ev.preventDefault();
      const next = tabButtons[(i + (ev.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length];
      next.focus();
      setTab(next.dataset.tab as TabId);
    });
  });
  window.addEventListener('keydown', (ev) => {
    if (!ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
    if (ev.key === '1') setTab('search');
    else if (ev.key === '2') setTab('jobs');
    else if (ev.key === '3') setTab('cv');
  });

  // ---------- Eventos del barrido ----------
  api.onScanEvent((ev: ScanEvent) => {
    switch (ev.type) {
      case 'log':
        addLog(ev.line);
        break;
      case 'stage':
        state.scan.stage = ev.stage;
        tabs.search.renderScanState();
        break;
      case 'progress':
        state.scan.done = ev.done;
        state.scan.total = ev.total;
        tabs.search.renderScanState();
        break;
      case 'jobs-changed':
        void reloadJobs();
        break;
      case 'finished': {
        state.scan.running = false;
        state.scan.stage = '';
        state.scan.summary = ev.summary;
        tabs.search.renderScanState();
        updateTopStatus();
        void reloadJobs();
        const s = ev.summary;
        const kind = s.inserted > 0 && s.errors.length === 0 ? 'ok' : s.errors.length > 0 && s.inserted === 0 && s.evaluated === 0 ? 'err' : 'info';
        toast(s.headline(), kind);
        break;
      }
      default:
        break;
    }
  });

  updateTabBadges();
  updateTopStatus();
  syncJobsChip(state.filters.modality);
  setTab('search');
}

boot().catch((e) => {
  console.error(e);
  showFatal(errorText(e));
});
