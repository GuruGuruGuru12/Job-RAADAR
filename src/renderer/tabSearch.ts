//! Pestaña 1 · Búsqueda: filtros, portales, configuración de IA y barrido en vivo.

import type {
  ModalityFilter,
  ProviderId,
  ProviderView,
  ScanSummary,
  SearchFilters,
  SearchToolId,
} from '../core/types.ts';
import { CONTRACT_LABEL, CONTRACTS, MODALITY_HELP, MODALITY_LABEL, SCHEDULE_LABEL, SCHEDULES } from '../core/types.ts';
import type { Contract, Schedule } from '../core/types.ts';
import type { AppContext, SearchTabController } from './context.ts';
import { errorText, esc, fmtTime, qs, qsa, splitTerms, writePref } from './ui.ts';

const MODALITIES: ModalityFilter[] = ['all', 'remote_only', 'hybrid', 'onsite'];

function template(portalsHtml: string): string {
  const modalityOptions = MODALITIES.map(
    (m) => `<option value="${m}">${esc(MODALITY_LABEL[m])}</option>`,
  ).join('');

  return `
<div class="search-grid">
  <section class="panel" aria-labelledby="filters-title">
    <div class="panel-head">
      <h2 id="filters-title">Qué buscar</h2>
      <span class="save-state" id="filters-state"></span>
    </div>

    <div class="field">
      <label for="f-keywords">Palabras clave</label>
      <textarea id="f-keywords" rows="2" spellcheck="false" placeholder="programador, desarrollador backend"></textarea>
      <p class="hint">Una por línea o separadas por coma. Se consultan en cada portal y orientan al agente.</p>
    </div>

    <div class="field-row">
      <div class="field">
        <label for="f-include">Incluir términos <span class="opt">opcional</span></label>
        <textarea id="f-include" rows="2" spellcheck="false" placeholder="python, react"></textarea>
        <p class="hint">El aviso debe contener al menos uno.</p>
      </div>
      <div class="field">
        <label for="f-exclude">Excluir términos <span class="opt">opcional</span></label>
        <textarea id="f-exclude" rows="2" spellcheck="false" placeholder="senior, ventas"></textarea>
        <p class="hint">Si aparece alguno, la oferta se descarta.</p>
      </div>
    </div>

    <div class="field-row">
      <div class="field">
        <label for="f-blacklist">Empresas a excluir <span class="opt">opcional</span></label>
        <textarea id="f-blacklist" rows="2" spellcheck="false" placeholder="Nombre de la empresa"></textarea>
        <p class="hint">Descarta avisos cuya empresa contenga estos términos.</p>
      </div>
      <div class="field-stack">
        <div class="field">
          <label for="f-location">Ubicación <span class="opt">opcional</span></label>
          <input id="f-location" type="text" spellcheck="false" placeholder="Santiago, Chile" autocomplete="off" />
        </div>
        <div class="field-pair">
          <div class="field">
            <label for="f-salary">Sueldo mínimo (CLP/mes)</label>
            <input id="f-salary" type="text" inputmode="numeric" placeholder="1200000" autocomplete="off" />
          </div>
          <div class="field">
            <label for="f-max">Avisos por portal y palabra</label>
            <input id="f-max" type="number" min="1" max="50" step="1" value="12" />
          </div>
        </div>
      </div>
    </div>

    <div class="field-row">
      <div class="field">
        <label for="f-modality">Modalidad deseada</label>
        <select id="f-modality">${modalityOptions}</select>
      </div>
      <div class="field">
        <label for="f-agent-max">Leads del agente por barrido</label>
        <input id="f-agent-max" type="number" min="1" max="25" step="1" value="8" />
      </div>
    </div>
    <p class="hint" id="f-modality-help"></p>

    <div class="field">
      <span class="label">Jornada</span>
      <div class="btn-row" id="f-schedules">${SCHEDULES.filter((x) => x !== 'unknown')
        .map((x) => `<label class="check"><input type="checkbox" value="${x}" /> ${esc(SCHEDULE_LABEL[x])}</label>`)
        .join('')}</div>
    </div>
    <div class="field-row">
      <div class="field-pair">
        <div class="field">
          <label for="f-hours-min">Horas semanales mín.</label>
          <input id="f-hours-min" type="number" min="1" max="80" step="1" placeholder="—" />
        </div>
        <div class="field">
          <label for="f-hours-max">Horas semanales máx.</label>
          <input id="f-hours-max" type="number" min="1" max="80" step="1" placeholder="—" />
        </div>
      </div>
      <div class="field">
        <span class="label">Contrato</span>
        <div class="btn-row" id="f-contracts">${CONTRACTS.filter((x) => x !== 'unknown')
          .map((x) => `<label class="check"><input type="checkbox" value="${x}" /> ${esc(CONTRACT_LABEL[x])}</label>`)
          .join('')}</div>
      </div>
    </div>
    <label class="check"><input type="checkbox" id="f-title-match" /> <span>El cargo debe aparecer en el título</span></label>
    <label class="check"><input type="checkbox" id="f-exclude-unknown" /> <span>Excluir avisos sin dato de jornada, horas o contrato</span></label>
    <p class="hint">Sin marcar, los avisos que no informan jornada u horas se conservan.</p>

    <div class="subsection">
      <div class="subsection-head">
        <h3>Portales</h3>
        <div class="btn-row">
          <button type="button" class="btn btn-ghost btn-sm" id="portals-all">Activar todos</button>
          <button type="button" class="btn btn-ghost btn-sm" id="portals-none">Desactivar todos</button>
        </div>
      </div>
      <div id="portal-list" class="portal-list">${portalsHtml}</div>
      <p class="hint">Se consultan por HTTP con su API pública. Si un portal responde 403 o 429, se detiene solo y el barrido sigue con los demás.</p>
    </div>

    <label class="check agent-row">
      <input type="checkbox" id="f-agent" />
      <span><strong>Agente de búsqueda web</strong><span class="hint-inline">Busca avisos fuera de los portales con el proveedor de IA y la herramienta de búsqueda que elijas a la derecha. Los resultados pasan por los mismos filtros y la misma evaluación.</span></span>
    </label>

    <div class="panel-foot">
      <button type="button" class="btn" id="f-save">Guardar filtros</button>
      <span class="hint">Los filtros también se guardan al iniciar un barrido.</span>
    </div>
  </section>

  <section class="panel" aria-labelledby="ai-title">
    <div class="panel-head">
      <h2 id="ai-title">Configuración IA</h2>
      <span class="pill pill-soft" id="ai-active-pill"></span>
    </div>

    <label class="check check-boxed">
      <input type="checkbox" id="ai-mock" />
      <span><strong>Modo simulación (mock-ai)</strong><span class="hint-inline">No llama a ningún proveedor: las ofertas y el CV se evalúan en local con reglas simples. Útil para probar la app sin conexión.</span></span>
    </label>

    <div class="field">
      <label for="ai-provider">Proveedor</label>
      <select id="ai-provider"></select>
      <p class="hint" id="ai-hint"></p>
    </div>

    <div class="field-row">
      <div class="field">
        <label for="ai-base-url">URL base</label>
        <input id="ai-base-url" type="text" spellcheck="false" autocomplete="off" />
      </div>
      <div class="field">
        <label for="ai-model">Modelo</label>
        <input id="ai-model" type="text" list="ai-model-list" spellcheck="false" autocomplete="off" />
        <datalist id="ai-model-list"></datalist>
      </div>
    </div>
    <p class="hint">Deja el modelo vacío y pulsa «Probar conexión» para listar los disponibles; después elígelo en el campo o escríbelo.</p>

    <div class="field">
      <div class="label-line">
        <label for="ai-key">API key</label>
        <span class="key-status" id="ai-key-status"></span>
      </div>
      <div class="key-row">
        <input id="ai-key" type="password" spellcheck="false" autocomplete="off" />
        <button type="button" class="btn btn-ghost btn-sm" id="ai-key-clear">Borrar clave</button>
      </div>
      <p class="hint">La clave completa nunca vuelve a la interfaz: solo se muestra enmascarada. Si no escribes una nueva, se usa la guardada.</p>
    </div>

    <div class="btn-row">
      <button type="button" class="btn" id="ai-save">Guardar</button>
      <button type="button" class="btn btn-accent" id="ai-test">Probar conexión</button>
    </div>
    <div class="result" id="ai-result" hidden></div>

    <div class="subsection">
      <div class="subsection-head">
        <h3>Búsqueda web del agente</h3>
        <span class="key-status" id="tool-key-status"></span>
      </div>
      <div class="field">
        <label for="tool-id">Herramienta</label>
        <select id="tool-id"></select>
        <p class="hint" id="tool-hint"></p>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="tool-base-url">URL base</label>
          <input id="tool-base-url" type="text" spellcheck="false" autocomplete="off" />
        </div>
        <div class="field">
          <label for="tool-key">API key</label>
          <div class="key-row">
            <input id="tool-key" type="password" spellcheck="false" autocomplete="off" />
            <button type="button" class="btn btn-ghost btn-sm" id="tool-key-clear">Borrar</button>
          </div>
        </div>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="tool-save">Guardar</button>
        <button type="button" class="btn" id="tool-test">Probar búsqueda</button>
      </div>
      <div class="result" id="tool-result" hidden></div>
      <p class="hint">Con un proveedor de búsqueda nativa (OpenAI, Anthropic, Gemini, xAI, Perplexity u OpenRouter) el agente puede buscar sin herramienta externa. Tavily, Exa y Brave sirven para cualquier proveedor.</p>
    </div>

    <p class="hint" id="ai-storage-note"></p>
  </section>
</div>

<section class="panel panel-scan" aria-labelledby="scan-title">
  <div class="panel-head scan-head">
    <div class="scan-title">
      <h2 id="scan-title">Barrido</h2>
      <span class="stage" id="scan-stage">Sin barrido en curso</span>
    </div>
    <div class="btn-row scan-actions">
      <label class="check check-sm" title="Evalúa con reglas locales, sin llamar a ningún proveedor."><input type="checkbox" id="scan-mock-ai" /><span>IA simulada</span></label>
      <label class="check check-sm" title="Usa 8 avisos de ejemplo locales en lugar de consultar los portales."><input type="checkbox" id="scan-mock-scrape" /><span>Avisos de ejemplo</span></label>
      <button type="button" class="btn btn-ghost" id="scan-eval">Reevaluar pendientes</button>
      <button type="button" class="btn btn-danger" id="scan-cancel" hidden>Cancelar</button>
      <button type="button" class="btn btn-primary" id="scan-start">Iniciar barrido</button>
    </div>
  </div>
  <div class="progress" aria-hidden="true"><div class="progress-fill" id="scan-bar"></div></div>
  <div class="progress-meta"><span id="scan-count">0 / 0</span><span id="scan-db"></span></div>
  <div class="summary-banner" id="scan-summary" hidden></div>
  <div class="log-head"><span>Registro en vivo</span><button type="button" class="btn btn-ghost btn-sm" id="log-clear">Limpiar</button></div>
  <div class="log" id="scan-log" role="log" tabindex="0"></div>
</section>`;
}

function logClass(line: string): string {
  if (/^\[error\]/i.test(line)) return 'log-line log-line--err';
  if (/^\[ia\]\s*error/i.test(line) || /^\[ia\]\s*(se detiene|no hay)/i.test(line)) return 'log-line log-line--warn';
  if (/^\[aviso\]|^\[agente\]\s*aviso|sin evidencia literal/i.test(line)) return 'log-line log-line--warn';
  if (/^\[descarte\]/.test(line)) return 'log-line log-line--dim';
  if (/^\[agente\]/.test(line)) return 'log-line log-line--agent';
  if (/^\[barrido\]|^\[bd\]/.test(line)) return 'log-line log-line--strong';
  if (/^\[ia\]/.test(line)) return 'log-line log-line--ia';
  return 'log-line';
}

export function mountSearchTab(root: HTMLElement, ctx: AppContext): SearchTabController {
  const state = ctx.state;
  const api = ctx.api;

  // ---------- Referencias ----------
  root.innerHTML = template('<p class="hint">Cargando portales…</p>');

  const el = {
    keywords: qs<HTMLTextAreaElement>(root, '#f-keywords'),
    include: qs<HTMLTextAreaElement>(root, '#f-include'),
    exclude: qs<HTMLTextAreaElement>(root, '#f-exclude'),
    blacklist: qs<HTMLTextAreaElement>(root, '#f-blacklist'),
    location: qs<HTMLInputElement>(root, '#f-location'),
    salary: qs<HTMLInputElement>(root, '#f-salary'),
    max: qs<HTMLInputElement>(root, '#f-max'),
    agentMax: qs<HTMLInputElement>(root, '#f-agent-max'),
    modality: qs<HTMLSelectElement>(root, '#f-modality'),
    modalityHelp: qs<HTMLElement>(root, '#f-modality-help'),
    schedules: qs<HTMLElement>(root, '#f-schedules'),
    contracts: qs<HTMLElement>(root, '#f-contracts'),
    hoursMin: qs<HTMLInputElement>(root, '#f-hours-min'),
    hoursMax: qs<HTMLInputElement>(root, '#f-hours-max'),
    titleMatch: qs<HTMLInputElement>(root, '#f-title-match'),
    excludeUnknown: qs<HTMLInputElement>(root, '#f-exclude-unknown'),
    agent: qs<HTMLInputElement>(root, '#f-agent'),
    saveFilters: qs<HTMLButtonElement>(root, '#f-save'),
    filtersState: qs<HTMLElement>(root, '#filters-state'),
    portalList: qs<HTMLElement>(root, '#portal-list'),
    portalsAll: qs<HTMLButtonElement>(root, '#portals-all'),
    portalsNone: qs<HTMLButtonElement>(root, '#portals-none'),

    mock: qs<HTMLInputElement>(root, '#ai-mock'),
    provider: qs<HTMLSelectElement>(root, '#ai-provider'),
    hint: qs<HTMLElement>(root, '#ai-hint'),
    baseUrl: qs<HTMLInputElement>(root, '#ai-base-url'),
    model: qs<HTMLInputElement>(root, '#ai-model'),
    modelList: qs<HTMLDataListElement>(root, '#ai-model-list'),
    key: qs<HTMLInputElement>(root, '#ai-key'),
    keyStatus: qs<HTMLElement>(root, '#ai-key-status'),
    keyClear: qs<HTMLButtonElement>(root, '#ai-key-clear'),
    activePill: qs<HTMLElement>(root, '#ai-active-pill'),
    aiSave: qs<HTMLButtonElement>(root, '#ai-save'),
    aiTest: qs<HTMLButtonElement>(root, '#ai-test'),
    aiResult: qs<HTMLElement>(root, '#ai-result'),
    storageNote: qs<HTMLElement>(root, '#ai-storage-note'),

    toolId: qs<HTMLSelectElement>(root, '#tool-id'),
    toolHint: qs<HTMLElement>(root, '#tool-hint'),
    toolBaseUrl: qs<HTMLInputElement>(root, '#tool-base-url'),
    toolKey: qs<HTMLInputElement>(root, '#tool-key'),
    toolKeyStatus: qs<HTMLElement>(root, '#tool-key-status'),
    toolKeyClear: qs<HTMLButtonElement>(root, '#tool-key-clear'),
    toolSave: qs<HTMLButtonElement>(root, '#tool-save'),
    toolTest: qs<HTMLButtonElement>(root, '#tool-test'),
    toolResult: qs<HTMLElement>(root, '#tool-result'),

    scanStage: qs<HTMLElement>(root, '#scan-stage'),
    scanMockAi: qs<HTMLInputElement>(root, '#scan-mock-ai'),
    scanMockScrape: qs<HTMLInputElement>(root, '#scan-mock-scrape'),
    scanStart: qs<HTMLButtonElement>(root, '#scan-start'),
    scanEval: qs<HTMLButtonElement>(root, '#scan-eval'),
    scanCancel: qs<HTMLButtonElement>(root, '#scan-cancel'),
    scanBar: qs<HTMLElement>(root, '#scan-bar'),
    scanCount: qs<HTMLElement>(root, '#scan-count'),
    scanDb: qs<HTMLElement>(root, '#scan-db'),
    scanSummary: qs<HTMLElement>(root, '#scan-summary'),
    log: qs<HTMLElement>(root, '#scan-log'),
    logClear: qs<HTMLButtonElement>(root, '#log-clear'),
  };

  // ---------- Filtros ----------
  function updateModalityHelp(): void {
    el.modalityHelp.textContent = MODALITY_HELP[el.modality.value as ModalityFilter] ?? '';
  }

  function setFiltersState(): void {
    if (state.filtersDirty) {
      el.filtersState.textContent = 'Cambios sin guardar';
      el.filtersState.className = 'save-state save-state--dirty';
    } else {
      el.filtersState.textContent = 'Filtros guardados';
      el.filtersState.className = 'save-state';
    }
  }

  function checkedPortalIds(): string[] {
    return qsa<HTMLInputElement>(el.portalList, 'input[type="checkbox"]')
      .filter((c) => c.checked)
      .map((c) => c.value);
  }

  function setFilters(f: SearchFilters): void {
    state.filters = f;
    state.filtersDirty = false;
    el.keywords.value = f.keywords.join(', ');
    el.include.value = f.include_terms.join(', ');
    el.exclude.value = f.exclude_terms.join(', ');
    el.blacklist.value = f.blacklist_companies.join(', ');
    el.location.value = f.location ?? '';
    el.salary.value = f.min_salary ? String(f.min_salary) : '';
    el.max.value = String(f.max_per_portal);
    el.agentMax.value = String(f.agent_max);
    el.modality.value = f.modality;
    el.agent.checked = f.use_agent;
    for (const c of qsa<HTMLInputElement>(el.schedules, 'input')) c.checked = f.schedules.includes(c.value as Schedule);
    for (const c of qsa<HTMLInputElement>(el.contracts, 'input')) c.checked = f.contracts.includes(c.value as Contract);
    el.hoursMin.value = f.min_hours === null ? '' : String(f.min_hours);
    el.hoursMax.value = f.max_hours === null ? '' : String(f.max_hours);
    el.titleMatch.checked = f.title_match;
    el.excludeUnknown.checked = f.exclude_unknown_terms;
    updateModalityHelp();
    renderPortals();
    setFiltersState();
  }

  function renderPortals(): void {
    if (state.portals.length === 0) {
      el.portalList.innerHTML = '<p class="hint">No hay portales disponibles.</p>';
      return;
    }
    const selected = state.filters.portals.length > 0 ? new Set(state.filters.portals) : null;
    el.portalList.innerHTML = state.portals
      .map((p) => {
        const checked = selected === null || selected.has(p.id);
        return `<label class="portal">
          <input type="checkbox" value="${esc(p.id)}"${checked ? ' checked' : ''} />
          <span class="portal-body">
            <span class="portal-name">${esc(p.display_name)}</span>
            <span class="portal-id">${esc(p.id)}</span>
            ${p.terms ? `<span class="portal-terms">${esc(p.terms)}</span>` : ''}
          </span>
        </label>`;
      })
      .join('');
    el.modality.value = state.filters.modality;
    updateModalityHelp();
  }

  function collectFilters(showErrors: boolean): SearchFilters | null {
    const fail = (msg: string, focus?: HTMLElement): null => {
      if (showErrors) {
        ctx.toast(msg, 'err');
        focus?.focus();
      }
      return null;
    };
    const keywords = splitTerms(el.keywords.value);
    if (keywords.length === 0) return fail('Indica al menos una palabra clave.', el.keywords);

    const rawSalary = el.salary.value.trim();
    let minSalary: number | null = null;
    if (rawSalary) {
      if (/[^0-9.,$\s]/.test(rawSalary)) {
        return fail('Sueldo mínimo inválido: usa solo números, por ejemplo 1200000.', el.salary);
      }
      const digits = rawSalary.replace(/\D/g, '');
      const n = digits ? Number(digits) : NaN;
      if (!Number.isSafeInteger(n) || n <= 0) {
        return fail('Sueldo mínimo inválido: escribe una cifra en pesos, por ejemplo 1200000.', el.salary);
      }
      minSalary = n;
    }

    const selected = checkedPortalIds();
    if (state.portals.length > 0 && selected.length === 0) {
      return fail('Elige al menos un portal o pulsa «Activar todos».');
    }
    const portals = selected.length === state.portals.length ? [] : selected;

    const maxPerPortal = Math.min(50, Math.max(1, Math.round(Number(el.max.value) || 12)));
    const agentMax = Math.min(25, Math.max(1, Math.round(Number(el.agentMax.value) || 8)));
    const location = el.location.value.trim();

    return {
      keywords,
      portals,
      include_terms: splitTerms(el.include.value),
      exclude_terms: splitTerms(el.exclude.value),
      blacklist_companies: splitTerms(el.blacklist.value),
      min_salary: minSalary,
      location: location || null,
      max_per_portal: maxPerPortal,
      modality: el.modality.value as ModalityFilter,
      use_agent: el.agent.checked,
      agent_max: agentMax,
      title_match: el.titleMatch.checked,
      schedules: qsa<HTMLInputElement>(el.schedules, 'input:checked').map((c) => c.value as Schedule),
      contracts: qsa<HTMLInputElement>(el.contracts, 'input:checked').map((c) => c.value as Contract),
      min_hours: Number(el.hoursMin.value) > 0 ? Math.round(Number(el.hoursMin.value)) : null,
      max_hours: Number(el.hoursMax.value) > 0 ? Math.round(Number(el.hoursMax.value)) : null,
      exclude_unknown_terms: el.excludeUnknown.checked,
    };
  }

  const onFormChange = (): void => {
    if (!state.filtersDirty) {
      state.filtersDirty = true;
      setFiltersState();
    }
  };
  for (const input of [el.keywords, el.include, el.exclude, el.blacklist, el.location, el.salary, el.max, el.agentMax, el.agent, el.modality, el.schedules, el.contracts, el.hoursMin, el.hoursMax, el.titleMatch, el.excludeUnknown]) {
    input.addEventListener('input', onFormChange);
    input.addEventListener('change', onFormChange);
  }
  el.modality.addEventListener('change', updateModalityHelp);
  el.portalList.addEventListener('change', onFormChange);

  el.portalsAll.addEventListener('click', () => {
    for (const c of qsa<HTMLInputElement>(el.portalList, 'input[type="checkbox"]')) c.checked = true;
    onFormChange();
  });
  el.portalsNone.addEventListener('click', () => {
    for (const c of qsa<HTMLInputElement>(el.portalList, 'input[type="checkbox"]')) c.checked = false;
    onFormChange();
  });

  async function commitFilters(): Promise<SearchFilters | null> {
    const f = collectFilters(true);
    if (!f) return null;
    try {
      const saved = await ctx.saveFilters(f);
      if (!saved) return null;
      setFilters(saved);
      return saved;
    } catch (e) {
      ctx.toast(errorText(e), 'err');
      return null;
    }
  }

  el.saveFilters.addEventListener('click', () => {
    void commitFilters().then((f) => {
      if (f) ctx.toast('Filtros guardados', 'ok');
    });
  });

  // ---------- Configuración IA ----------
  function activeProvider(): ProviderView | null {
    const ai = state.ai;
    if (!ai) return null;
    return ai.providers.find((p) => p.active) ?? ai.providers[0] ?? null;
  }

  function setMockAi(value: boolean): void {
    state.mockAi = value;
    writePref('cljr.mockAi', value ? '1' : '0');
    el.mock.checked = value;
    el.scanMockAi.checked = value;
    renderAi();
  }

  function showResult(box: HTMLElement, kind: 'ok' | 'err' | 'pending' | null, text: string): void {
    if (kind === null) {
      box.hidden = true;
      box.textContent = '';
      return;
    }
    box.hidden = false;
    box.className = `result result--${kind}`;
    box.textContent = text;
  }

  function renderProviderFields(resetInputs: boolean): void {
    const p = activeProvider();
    if (!p) return;
    el.provider.value = p.id;
    if (resetInputs) {
      el.baseUrl.value = p.baseUrl;
      el.model.value = p.model;
      el.key.value = '';
      el.modelList.innerHTML = '';
      el.model.placeholder = p.kind === 'openrouter' ? 'proveedor/modelo' : 'auto, gpt-5, claude…';
    }
    el.hint.textContent = p.hint;
    el.baseUrl.placeholder = p.kind === 'anthropic' ? 'https://api.anthropic.com' : 'https://…';
    el.key.placeholder = p.hasKey
      ? `Guardada (${p.keyMask}). Escribe una nueva para reemplazarla.`
      : p.needsKey
        ? 'Pega aquí la API key'
        : 'Sin clave (no es obligatoria en este proveedor)';
    el.keyStatus.textContent = p.hasKey ? `guardada ${p.keyMask}` : 'sin clave';
    el.keyStatus.className = `key-status${p.hasKey ? ' key-status--on' : ''}`;
    el.keyClear.disabled = !p.hasKey;
    el.activePill.textContent = p.label;
  }

  function renderToolFields(resetInputs: boolean): void {
    const ai = state.ai;
    if (!ai) return;
    const st = ai.searchTool;
    el.toolId.value = st.id;
    if (resetInputs) {
      el.toolBaseUrl.value = st.baseUrl;
      el.toolKey.value = '';
    }
    const preset = ai.searchTools.find((t) => t.id === st.id);
    el.toolHint.textContent = preset?.hint ?? '';
    const needsKey = Boolean(preset?.needsKey);
    el.toolBaseUrl.disabled = st.id === 'none';
    el.toolKey.disabled = st.id === 'none';
    el.toolSave.disabled = false;
    el.toolTest.disabled = st.id === 'none';
    el.toolKeyClear.disabled = !st.hasKey || st.id === 'none';
    el.toolKey.placeholder = st.id === 'none'
      ? '—'
      : st.hasKey
        ? `Guardada (${st.keyMask}). Escribe una nueva para reemplazarla.`
        : needsKey
          ? 'Pega aquí la API key'
          : 'Sin clave';
    el.toolKeyStatus.textContent = st.id === 'none' ? '' : st.hasKey ? `clave guardada ${st.keyMask}` : 'sin clave';
    el.toolKeyStatus.className = `key-status${st.hasKey ? ' key-status--on' : ''}`;
  }

  function renderAi(): void {
    const ai = state.ai;
    if (!ai) return;
    el.mock.checked = state.mockAi;
    el.provider.innerHTML = ai.providers
      .map((p) => `<option value="${esc(p.id)}"${p.active ? ' selected' : ''}>${esc(p.label)}</option>`)
      .join('');
    el.toolId.innerHTML = ai.searchTools
      .map((t) => `<option value="${esc(t.id)}"${t.id === ai.searchTool.id ? ' selected' : ''}>${esc(t.label)}</option>`)
      .join('');
    renderProviderFields(true);
    renderToolFields(true);
    el.storageNote.textContent = ai.encryptionAvailable
      ? 'Las claves se guardan cifradas con el almacén seguro del sistema operativo y solo el proceso principal puede leerlas.'
      : 'Este sistema no ofrece un almacén seguro (llavero del SO): las claves se guardan sin cifrar en la base local. Evita equipos compartidos.';
    el.storageNote.classList.toggle('hint-warn', !ai.encryptionAvailable);
  }

  /** Guarda lo escrito para el proveedor activo (URL, modelo y clave si la hay). */
  async function flushProviderEdits(): Promise<boolean> {
    const ai = state.ai;
    const p = activeProvider();
    if (!ai || !p) return false;
    try {
      const key = el.key.value.trim();
      if (key) {
        state.ai = await api.setKey({ scope: 'provider', id: p.id, apiKey: key });
        el.key.value = '';
      }
      state.ai = await api.saveProvider({
        id: p.id,
        baseUrl: el.baseUrl.value.trim(),
        model: el.model.value.trim(),
      });
      renderProviderFields(false);
      renderToolFields(false);
      return true;
    } catch (e) {
      ctx.toast(errorText(e), 'err');
      return false;
    }
  }

  /** Guarda la configuración de la herramienta de búsqueda y su clave si se escribió una. */
  async function flushToolEdits(): Promise<boolean> {
    const ai = state.ai;
    if (!ai) return false;
    const id = el.toolId.value as SearchToolId;
    try {
      state.ai = await api.saveSearchTool({ id, baseUrl: el.toolBaseUrl.value.trim() });
      const key = el.toolKey.value.trim();
      if (key && id !== 'none') {
        state.ai = await api.setKey({ scope: 'search', id, apiKey: key });
        el.toolKey.value = '';
      }
      renderToolFields(false);
      return true;
    } catch (e) {
      ctx.toast(errorText(e), 'err');
      return false;
    }
  }

  async function flushSecrets(): Promise<boolean> {
    const ai = state.ai;
    if (!ai) return false;
    try {
      const key = el.key.value.trim();
      if (key) {
        state.ai = await api.setKey({ scope: 'provider', id: ai.activeProvider, apiKey: key });
        el.key.value = '';
      }
      const toolId = el.toolId.value as SearchToolId;
      const toolKey = el.toolKey.value.trim();
      if (toolKey && toolId !== 'none') {
        state.ai = await api.setKey({ scope: 'search', id: toolId, apiKey: toolKey });
        el.toolKey.value = '';
      }
      renderProviderFields(false);
      renderToolFields(false);
      return true;
    } catch (e) {
      ctx.toast(errorText(e), 'err');
      return false;
    }
  }

  async function withBusy<T>(button: HTMLButtonElement, label: string, fn: () => Promise<T>): Promise<T | null> {
    const prev = button.textContent ?? '';
    button.disabled = true;
    button.textContent = label;
    try {
      return await fn();
    } finally {
      button.disabled = false;
      button.textContent = prev;
    }
  }

  el.mock.addEventListener('change', () => setMockAi(el.mock.checked));
  el.scanMockAi.addEventListener('change', () => setMockAi(el.scanMockAi.checked));

  el.provider.addEventListener('change', () => {
    void (async () => {
      const prev = activeProvider();
      const nextId = el.provider.value as ProviderId;
      if (!prev || prev.id === nextId) return;
      el.provider.disabled = true;
      try {
        // Lo escrito para el proveedor anterior no se pierde al cambiar de proveedor.
        const ok = await flushProviderEdits();
        if (!ok) {
          el.provider.value = prev.id;
          return;
        }
        state.ai = await api.setActiveProvider(nextId);
        showResult(el.aiResult, null, '');
        renderAi();
      } catch (e) {
        ctx.toast(errorText(e), 'err');
        renderAi();
      } finally {
        el.provider.disabled = false;
      }
    })();
  });

  el.aiSave.addEventListener('click', () => {
    void withBusy(el.aiSave, 'Guardando…', async () => {
      const ok = await flushProviderEdits();
      if (ok) ctx.toast('Configuración de IA guardada', 'ok');
    });
  });

  el.aiTest.addEventListener('click', () => {
    void withBusy(el.aiTest, 'Probando…', async () => {
      showResult(el.aiResult, 'pending', 'Comprobando conexión…');
      const ok = await flushProviderEdits();
      if (!ok) {
        showResult(el.aiResult, null, '');
        return;
      }
      const p = activeProvider();
      if (!p) return;
      try {
        const res = await api.testProvider({
          id: p.id,
          baseUrl: p.baseUrl,
          model: p.model,
          apiKey: '',
          useStoredKey: true,
        });
        let detail = res.detail;
        if (res.latencyMs !== undefined) detail += ` · ${res.latencyMs} ms`;
        if (res.ok && res.models && res.models.length > 0) {
          el.modelList.innerHTML = res.models.map((m) => `<option value="${esc(m)}"></option>`).join('');
          detail += `\nEscribe o elige un modelo en el campo Modelo (${res.models.length} disponibles).`;
        }
        showResult(el.aiResult, res.ok ? 'ok' : 'err', detail);
      } catch (e) {
        showResult(el.aiResult, 'err', errorText(e));
      }
    });
  });

  el.keyClear.addEventListener('click', () => {
    void (async () => {
      const p = activeProvider();
      if (!p) return;
      try {
        state.ai = await api.deleteKey({ scope: 'provider', id: p.id });
        renderProviderFields(false);
        showResult(el.aiResult, null, '');
        ctx.toast(`Clave de ${p.label} borrada`, 'ok');
      } catch (e) {
        ctx.toast(errorText(e), 'err');
      }
    })();
  });

  el.toolId.addEventListener('change', () => {
    void (async () => {
      const ok = await flushToolEdits();
      if (!ok) renderToolFields(true);
      else {
        showResult(el.toolResult, null, '');
        const preset = state.ai?.searchTools.find((t) => t.id === el.toolId.value);
        if (state.ai && preset) {
          // La URL base vacía significa «la del catálogo»: se muestra la efectiva.
          if (!el.toolBaseUrl.value.trim() || el.toolBaseUrl.value.trim() === preset.defaultBaseUrl) {
            el.toolBaseUrl.value = state.ai.searchTool.baseUrl;
          }
        }
        renderToolFields(true);
      }
    })();
  });

  el.toolSave.addEventListener('click', () => {
    void withBusy(el.toolSave, 'Guardando…', async () => {
      const ok = await flushToolEdits();
      if (ok) ctx.toast('Herramienta de búsqueda guardada', 'ok');
    });
  });

  el.toolTest.addEventListener('click', () => {
    void withBusy(el.toolTest, 'Probando…', async () => {
      showResult(el.toolResult, 'pending', 'Lanzando una búsqueda de prueba…');
      const ok = await flushToolEdits();
      if (!ok) {
        showResult(el.toolResult, null, '');
        return;
      }
      const ai = state.ai;
      if (!ai) return;
      try {
        const res = await api.testSearchTool({
          id: ai.searchTool.id,
          baseUrl: ai.searchTool.baseUrl,
          apiKey: '',
          useStoredKey: true,
        });
        showResult(el.toolResult, res.ok ? 'ok' : 'err', res.detail);
      } catch (e) {
        showResult(el.toolResult, 'err', errorText(e));
      }
    });
  });

  el.toolKeyClear.addEventListener('click', () => {
    void (async () => {
      const id = el.toolId.value as SearchToolId;
      if (id === 'none') return;
      try {
        state.ai = await api.deleteKey({ scope: 'search', id });
        renderToolFields(false);
        showResult(el.toolResult, null, '');
        ctx.toast('Clave de la herramienta borrada', 'ok');
      } catch (e) {
        ctx.toast(errorText(e), 'err');
      }
    })();
  });

  // ---------- Barrido ----------
  function renderScanState(): void {
    const s = state.scan;
    el.scanStart.disabled = s.running;
    el.scanStart.textContent = s.running ? 'Barriendo…' : 'Iniciar barrido';
    el.scanEval.disabled = s.running;
    el.scanEval.textContent = `Reevaluar pendientes (${state.pending})`;
    el.scanCancel.hidden = !s.running;
    el.scanMockScrape.checked = state.mockScrape;
    el.scanMockAi.checked = state.mockAi;
    el.scanStage.textContent = s.running ? s.stage || 'Preparando…' : s.summary ? 'Último barrido terminado' : 'Sin barrido en curso';
    el.scanStage.classList.toggle('stage--live', s.running);
    const pct = s.total > 0 ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
    el.scanBar.style.width = `${pct}%`;
    el.scanBar.parentElement?.classList.toggle('progress--active', s.running);
    el.scanCount.textContent = s.total > 0 ? `${s.done} / ${s.total}` : s.running ? 'Preparando…' : '';
    if (s.summary) renderSummary(s.summary);
    else el.scanSummary.hidden = true;
  }

  function renderSummary(sum: ScanSummary): void {
    const parts: string[] = [];
    if (!sum.eval_only) {
      parts.push(`${sum.scraped} avisos obtenidos`);
      parts.push(`${sum.inserted} nuevos`);
      if (sum.merged > 0) parts.push(`${sum.merged} ya conocidos`);
      if (sum.filtered > 0) parts.push(`${sum.filtered} descartados por filtros`);
      if (sum.agent_leads > 0) parts.push(`${sum.agent_leads} del agente`);
    }
    parts.push(`${sum.evaluated} evaluadas`);
    if (sum.eval_failed > 0) parts.push(`${sum.eval_failed} con error`);
    const errs = sum.errors.length;
    el.scanSummary.hidden = false;
    el.scanSummary.className = `summary-banner${errs > 0 && sum.evaluated === 0 && sum.inserted === 0 ? ' summary-banner--err' : ''}`;
    el.scanSummary.innerHTML = `
      <div class="summary-main">
        <strong>${esc(sum.headline())}</strong>
        <span class="summary-meta">${esc(parts.join(' · '))}${sum.finished_at ? ` · ${esc(fmtTime(sum.finished_at))}` : ''}</span>
      </div>
      ${errs > 0 ? `<details class="summary-errors"><summary>${errs} aviso${errs === 1 ? '' : 's'} / error${errs === 1 ? '' : 'es'}</summary><ul>${sum.errors
        .slice(0, 30)
        .map((e) => `<li>${esc(e)}</li>`)
        .join('')}${errs > 30 ? `<li>… y ${errs - 30} más</li>` : ''}</ul></details>` : ''}`;
  }

  function appendLog(line: string): void {
    const div = document.createElement('div');
    div.className = logClass(line);
    const ts = state.scan.log[state.scan.log.length - 1]?.ts ?? fmtTime(new Date().toISOString());
    div.innerHTML = `<span class="log-ts">${esc(ts)}</span><span class="log-text">${esc(line)}</span>`;
    const nearBottom = el.log.scrollHeight - el.log.scrollTop - el.log.clientHeight < 48;
    el.log.appendChild(div);
    // Se conservan como máximo 800 líneas visibles, igual que en la versión Rust.
    while (el.log.childElementCount > 800) el.log.firstElementChild?.remove();
    if (nearBottom) el.log.scrollTop = el.log.scrollHeight;
  }

  function clearLogView(): void {
    el.log.innerHTML = '';
  }

  el.logClear.addEventListener('click', () => {
    state.scan.log = [];
    clearLogView();
  });

  el.scanStart.addEventListener('click', () => {
    void ctx.startScan(false);
  });
  el.scanEval.addEventListener('click', () => {
    void ctx.startScan(true);
  });
  el.scanCancel.addEventListener('click', () => {
    void ctx.cancelScan();
  });
  el.scanMockScrape.addEventListener('change', () => {
    state.mockScrape = el.scanMockScrape.checked;
    writePref('cljr.mockScrape', state.mockScrape ? '1' : '0');
  });

  // ---------- Inicialización ----------
  setFilters(state.filters);
  renderAi();
  renderScanState();

  return {
    show() {
      renderScanState();
    },
    flushSecrets,
    commitFilters,
    renderScanState,
    appendLog,
    clearLogView,
    renderAi,
    renderPortals,
    setFilters,
  };
}
