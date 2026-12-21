//! Pestaña 2 · Ofertas: lista filtrable con insignias de modalidad verificada y detalle del análisis.

import type { Job, VerifiedModality } from '../core/types.ts';
import { CONTRACT_LABEL, MODALITY_BADGE, SCHEDULE_LABEL } from '../core/types.ts';
import type { AppContext, JobsModalityChip, JobsSort, JobsTabController } from './context.ts';
import { debounce, errorText, esc, fmtClp, fmtDate, fmtDateTime, qs, qsa } from './ui.ts';

function fold(s: string): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Insignia de jornada/horas/contrato; vacía si el aviso no trae ninguno de esos datos. */
function termsBadge(j: Job): string {
  const parts = [
    j.schedule !== 'unknown' ? SCHEDULE_LABEL[j.schedule] : '',
    j.weekly_hours !== null ? `${j.weekly_hours} h/sem` : '',
    j.contract !== 'unknown' ? CONTRACT_LABEL[j.contract] : '',
  ].filter(Boolean);
  if (parts.length === 0) return '';
  const title = j.schedule_inferred ? 'Jornada deducida del texto del aviso' : 'Jornada informada por el portal';
  return `<span class="badge badge--pending" title="${title}">${esc((j.schedule_inferred ? '≈ ' : '') + parts.join(' · '))}</span>`;
}

function badgeClass(m: VerifiedModality | null): string {
  return m ? `badge badge--${m}` : 'badge badge--pending';
}

function badgeLabel(j: Pick<Job, 'verified_modality' | 'eval_status'>): string {
  if (j.verified_modality) return MODALITY_BADGE[j.verified_modality];
  return j.eval_status === 'evaluated' ? 'sin clasificar' : 'sin evaluar';
}

const CHIPS: { id: JobsModalityChip; label: string }[] = [
  { id: 'all', label: 'Todas' },
  { id: 'real_remote', label: 'Remoto real' },
  { id: 'fake_remote', label: 'Falso remoto' },
  { id: 'hybrid', label: 'Híbrido' },
  { id: 'onsite', label: 'Presencial' },
  { id: 'unclear', label: 'Sin clasificar' },
  { id: 'pending', label: 'Pendientes' },
];

function template(): string {
  return `
<div class="jobs-chips" id="jobs-chips" role="group" aria-label="Filtrar ofertas por modalidad verificada"></div>
<div class="jobs-layout">
  <section class="panel jobs-list-panel" aria-label="Lista de ofertas">
    <div class="jobs-toolbar">
      <input id="jobs-q" type="search" placeholder="Buscar por cargo, empresa, etiqueta…" autocomplete="off" spellcheck="false" aria-label="Buscar ofertas" />
      <select id="jobs-sort" aria-label="Ordenar ofertas">
        <option value="score">Mejor puntuación</option>
        <option value="recent">Añadidas recientemente</option>
        <option value="published">Publicación más reciente</option>
        <option value="title">Título (A–Z)</option>
      </select>
    </div>
    <div class="jobs-count" id="jobs-count"></div>
    <div class="jobs-list" id="jobs-list" role="listbox" aria-label="Ofertas" tabindex="0"></div>
  </section>
  <article class="panel job-detail" id="job-detail" aria-live="polite"></article>
</div>`;
}

function scoreClass(score: number | null): string {
  if (score === null) return 'score score--none';
  if (score >= 75) return 'score score--high';
  if (score >= 50) return 'score score--mid';
  return 'score score--low';
}

function chipCount(chip: JobsModalityChip, ctx: AppContext): number {
  const { state } = ctx;
  if (chip === 'all') return state.jobs.length;
  if (chip === 'pending') return state.pending;
  return state.counts[chip] ?? 0;
}

export function mountJobsTab(root: HTMLElement, ctx: AppContext): JobsTabController {
  const state = ctx.state;
  const api = ctx.api;
  root.innerHTML = template();

  const el = {
    chips: qs<HTMLElement>(root, '#jobs-chips'),
    q: qs<HTMLInputElement>(root, '#jobs-q'),
    sort: qs<HTMLSelectElement>(root, '#jobs-sort'),
    count: qs<HTMLElement>(root, '#jobs-count'),
    list: qs<HTMLElement>(root, '#jobs-list'),
    detail: qs<HTMLElement>(root, '#job-detail'),
  };

  let detailExpanded = false;
  let expandedForJob = -1;

  function filteredJobs(): Job[] {
    const { query, chip, sort } = state.jobsUi;
    const q = fold(query.trim());
    const list = state.jobs.filter((j) => {
      if (chip === 'pending') {
        if (j.eval_status === 'evaluated') return false;
      } else if (chip !== 'all') {
        if (j.verified_modality !== chip) return false;
      }
      if (!q) return true;
      const hay = fold([j.title, j.company, j.location ?? '', j.portal, j.tags.join(' ')].join(' '));
      return hay.includes(q);
    });
    const byScore = (a: Job, b: Job): number => {
      const sa = a.eval_score ?? -1;
      const sb = b.eval_score ?? -1;
      return sb - sa || b.id - a.id;
    };
    switch (sort) {
      case 'recent':
        list.sort((a, b) => b.id - a.id);
        break;
      case 'published':
        list.sort((a, b) => (b.published_at ?? '').localeCompare(a.published_at ?? '') || b.id - a.id);
        break;
      case 'title':
        list.sort((a, b) => a.title.localeCompare(b.title, 'es'));
        break;
      case 'score':
      default:
        list.sort(byScore);
        break;
    }
    return list;
  }

  function renderChips(): void {
    el.chips.innerHTML = CHIPS.map((c) => {
      const active = state.jobsUi.chip === c.id;
      const n = chipCount(c.id, ctx);
      return `<button type="button" class="chip chip--${c.id}${active ? ' is-active' : ''}" data-chip="${c.id}" aria-pressed="${active}">
        <span class="chip-label">${esc(c.label)}</span><span class="chip-n">${n}</span>
      </button>`;
    }).join('');
  }

  function renderList(): void {
    const jobs = filteredJobs();
    const total = state.jobs.length;
    const { chip, query } = state.jobsUi;
    if (total === 0) {
      el.count.textContent = 'Sin ofertas';
      el.list.innerHTML = `<div class="empty">
        <p class="empty-title">Todavía no hay ofertas</p>
        <p>Ve a <strong>Búsqueda</strong>, elige tus palabras clave y pulsa <strong>Iniciar barrido</strong>. Las ofertas nuevas aparecerán aquí con su modalidad verificada.</p>
      </div>`;
      return;
    }
    if (jobs.length === 0) {
      el.count.textContent = `0 de ${total} ofertas`;
      el.list.innerHTML = `<div class="empty">
        <p class="empty-title">Ninguna oferta coincide</p>
        <p>Prueba con otro texto de búsqueda o cambia el filtro de modalidad.</p>
        <button type="button" class="btn btn-sm" data-act="reset-filters">Quitar filtros de la lista</button>
      </div>`;
      return;
    }
    const label = chip === 'all' ? '' : chip === 'pending' ? ' · filtradas por pendientes' : ` · filtradas por «${MODALITY_BADGE[chip]}»`;
    el.count.textContent = `${jobs.length} de ${total} oferta${total === 1 ? '' : 's'}${label}${query.trim() ? ` · búsqueda «${query.trim()}»` : ''}`;
    el.list.innerHTML = jobs
      .map((j) => {
        const selected = j.id === state.jobsUi.selectedId;
        const pending = j.eval_status !== 'evaluated';
        const score = j.eval_status === 'evaluated' ? j.eval_score : null;
        return `<button type="button" class="job-card${selected ? ' is-selected' : ''}" data-id="${j.id}" role="option" aria-selected="${selected}" id="job-opt-${j.id}">
          <span class="job-card-top">
            <span class="${badgeClass(j.verified_modality)}">${esc(badgeLabel(j))}</span>
            <span class="${scoreClass(score)}">${score !== null ? `${Math.round(score)}` : pending ? (j.eval_status === 'failed' ? 'error' : 'pendiente') : '—'}</span>
          </span>
          <span class="job-title">${esc(j.title)}</span>
          <span class="job-company">${esc(j.company)}${j.location ? ` · ${esc(j.location)}` : ''}</span>
          <span class="job-card-bottom">
            <span class="job-portal">${esc(j.portal)}</span>
            ${termsBadge(j)}
            ${j.salary_text || j.salary_min ? `<span class="job-salary">${esc(j.salary_text ?? fmtClp(j.salary_min))}</span>` : ''}
            <span class="job-date">${esc(j.published_at ? fmtDate(j.published_at) : fmtDate(j.scraped_at))}</span>
          </span>
        </button>`;
      })
      .join('');
  }

  function listSection(title: string, items: string[], kind: 'match' | 'miss' | 'flag'): string {
    if (items.length === 0) return '';
    const mark = kind === 'match' ? '+' : kind === 'miss' ? '−' : '!';
    return `<section class="analysis-block analysis-block--${kind}">
      <h4>${esc(title)}</h4>
      <ul class="mark-list">${items.map((t) => `<li><span class="mark" aria-hidden="true">${mark}</span><span>${esc(t)}</span></li>`).join('')}</ul>
    </section>`;
  }

  function renderDetail(): void {
    const id = state.jobsUi.selectedId;
    const job = id === null ? undefined : state.jobs.find((j) => j.id === id);
    if (!job) {
      const hasJobs = state.jobs.length > 0;
      el.detail.innerHTML = `<div class="empty empty--detail">
        <p class="empty-title">${hasJobs ? 'Elige una oferta' : 'Sin oferta seleccionada'}</p>
        <p>${hasJobs ? 'Selecciona una oferta de la lista para ver su puntuación, la modalidad verificada con evidencia literal y el resto del análisis.' : 'Cuando el primer barrido termine, aquí verás el análisis de cada oferta.'}</p>
      </div>`;
      return;
    }
    if (expandedForJob !== job.id) {
      detailExpanded = false;
      expandedForJob = job.id;
    }

    const evaluated = job.eval_status === 'evaluated';
    const modalityBlock = job.verified_modality
      ? `<div class="modality-block">
          <div class="modality-line">
            <span class="${badgeClass(job.verified_modality)} badge--lg">${esc(MODALITY_BADGE[job.verified_modality])}</span>
            ${job.modality_confidence !== null ? `<span class="confidence">confianza ${Math.round((job.modality_confidence ?? 0) * 100)}%</span>` : ''}
          </div>
          ${
            job.modality_evidence
              ? `<blockquote class="evidence"><span class="evidence-label">Evidencia textual del aviso</span>${esc(job.modality_evidence)}</blockquote>`
              : `<p class="hint hint-warn">${job.verified_modality === 'unclear' ? 'El aviso no explicita la modalidad.' : 'Sin evidencia literal en el aviso: la clasificación es débil y conviene revisar el aviso original.'}</p>`
          }
        </div>`
      : '';

    let statusBlock = '';
    if (evaluated) {
      const score = job.eval_score ?? 0;
      const simulated = job.eval_provider === 'mock';
      const buckets = job.eval_red_flags.length > 0;
      statusBlock = `
        <div class="score-block${buckets ? ' has-flags' : ''}">
          <div class="score-big">
            <span class="score-num ${scoreClass(score).replace('score ', '')}">${Math.round(score)}</span>
            <span class="score-max">/ 100</span>
          </div>
          <div class="score-side">
            <div class="meter" role="img" aria-label="Puntuación ${Math.round(score)} de 100"><div class="meter-fill ${scoreClass(score).replace('score ', '')}" style="width:${Math.max(0, Math.min(100, score))}%"></div></div>
            <p class="score-note">${simulated ? 'Evaluación simulada (mock-ai): reglas locales, sin proveedor de IA.' : `Evaluada con ${esc(job.eval_provider ?? 'IA')}${job.eval_model ? ` · ${esc(job.eval_model)}` : ''}`}${job.eval_at ? ` · ${esc(fmtDateTime(job.eval_at))}` : ''}</p>
          </div>
        </div>
        ${modalityBlock}
        ${job.eval_summary ? `<p class="detail-summary">${esc(job.eval_summary)}</p>` : ''}
        <div class="analysis-grid">
          ${listSection('Coincidencias', job.eval_matched, 'match')}
          ${listSection('Faltantes', job.eval_missing, 'miss')}
          ${listSection('Señales de alerta', job.eval_red_flags, 'flag')}
        </div>`;
    } else if (job.eval_status === 'failed') {
      statusBlock = `<div class="notice notice--warn">La última evaluación de esta oferta falló y quedó pendiente. Revisa el registro del barrido y pulsa «Reevaluar pendientes» en la pestaña Búsqueda.</div>`;
    } else {
      statusBlock = `<div class="notice">Esta oferta aún no tiene evaluación. Lanza un barrido o pulsa «Reevaluar pendientes» en la pestaña Búsqueda: se verificará su modalidad y se calculará la puntuación.</div>`;
    }

    const salary = job.salary_text ?? (job.salary_min ? `${fmtClp(job.salary_min)} (detectado)` : '');
    const meta: [string, string][] = [
      ['Portal', job.portal],
      ['Ubicación', job.location ?? '—'],
      ['Modalidad informada', job.modality_raw ?? '—'],
      ['Sueldo', salary || '—'],
      ['Publicado', job.published_at ? fmtDate(job.published_at) : '—'],
      ['Añadido', fmtDateTime(job.scraped_at)],
    ];
    const desc = job.description.trim();
    const longDesc = desc.length > 1600;
    const shownDesc = longDesc && !detailExpanded ? desc.slice(0, 1600).trimEnd() + '…' : desc;

    el.detail.innerHTML = `
      <header class="detail-head">
        <div class="detail-top">
          <span class="job-portal">${esc(job.portal)}</span>
          ${job.url ? `<button type="button" class="btn btn-sm" data-act="open">Abrir aviso ↗</button>` : ''}
        </div>
        <h2>${esc(job.title)}</h2>
        <p class="detail-company">${esc(job.company)}</p>
        <div class="detail-actions">
          <button type="button" class="btn btn-primary btn-sm" data-act="tailor">Adaptar CV a esta oferta</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="delete">Eliminar oferta</button>
        </div>
      </header>
      <div class="detail-body">
        ${statusBlock}
        <dl class="meta-grid">
          ${meta.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
        </dl>
        ${job.tags.length > 0 ? `<div class="tag-row">${job.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
        <section class="desc-block">
          <h3>Descripción del aviso</h3>
          ${desc ? `<p class="desc-text">${esc(shownDesc)}</p>${longDesc ? `<button type="button" class="btn btn-ghost btn-sm" data-act="toggle-desc">${detailExpanded ? 'Ver menos' : `Ver descripción completa (${desc.length.toLocaleString('es-CL')} caracteres)`}</button>` : ''}` : '<p class="hint">El portal no entregó descripción para esta oferta.</p>'}
        </section>
      </div>`;
  }

  function render(): void {
    el.q.value = state.jobsUi.query;
    el.sort.value = state.jobsUi.sort;
    renderChips();
    renderList();
    renderDetail();
  }

  function selectJob(id: number | null, scroll = true): void {
    state.jobsUi.selectedId = id;
    for (const card of qsa<HTMLElement>(el.list, '.job-card')) {
      const isSel = Number(card.dataset.id) === id;
      card.classList.toggle('is-selected', isSel);
      card.setAttribute('aria-selected', String(isSel));
    }
    renderDetail();
    if (scroll && id !== null) {
      el.list.querySelector(`[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    el.detail.scrollTop = 0;
  }

  // ---------- Eventos ----------
  el.chips.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-chip]');
    if (!btn) return;
    state.jobsUi.chip = (btn.dataset.chip ?? 'all') as JobsModalityChip;
    renderChips();
    renderList();
  });

  el.q.addEventListener(
    'input',
    debounce(() => {
      state.jobsUi.query = el.q.value;
      renderList();
    }, 140),
  );

  el.sort.addEventListener('change', () => {
    state.jobsUi.sort = el.sort.value as JobsSort;
    renderList();
  });

  el.list.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest('[data-act="reset-filters"]')) {
      state.jobsUi.chip = 'all';
      state.jobsUi.query = '';
      el.q.value = '';
      renderChips();
      renderList();
      return;
    }
    const card = target.closest<HTMLElement>('.job-card');
    if (card?.dataset.id) selectJob(Number(card.dataset.id), false);
  });

  el.list.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Home' && ev.key !== 'End') return;
    const jobs = filteredJobs();
    if (jobs.length === 0) return;
    ev.preventDefault();
    const idx = jobs.findIndex((j) => j.id === state.jobsUi.selectedId);
    let next = idx;
    if (ev.key === 'ArrowDown') next = idx < 0 ? 0 : Math.min(jobs.length - 1, idx + 1);
    else if (ev.key === 'ArrowUp') next = idx < 0 ? 0 : Math.max(0, idx - 1);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = jobs.length - 1;
    selectJob(jobs[next].id);
  });

  el.detail.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!btn) return;
    const id = state.jobsUi.selectedId;
    const job = id === null ? undefined : state.jobs.find((j) => j.id === id);
    if (!job) return;
    const act = btn.dataset.act;
    if (act === 'open') {
      if (job.url) void api.openExternal(job.url).catch((e) => ctx.toast(errorText(e), 'err'));
    } else if (act === 'tailor') {
      ctx.tailorForJob(job.id);
    } else if (act === 'toggle-desc') {
      detailExpanded = !detailExpanded;
      renderDetail();
    } else if (act === 'delete') {
      const ok = window.confirm(
        `¿Eliminar la oferta «${job.title}» de ${job.company}?\n\nSe borrará de la base local junto con su evaluación. Esta acción no se puede deshacer.`,
      );
      if (!ok) return;
      void (async () => {
        try {
          const payload = await api.deleteJob(job.id);
          state.jobs = payload.jobs;
          state.counts = payload.counts;
          state.pending = payload.pending;
          if (state.jobsUi.selectedId === job.id) {
            state.jobsUi.selectedId = filteredJobs()[0]?.id ?? null;
          }
          ctx.updateTabBadges();
          render();
          ctx.toast('Oferta eliminada', 'ok');
        } catch (e) {
          ctx.toast(errorText(e), 'err');
        }
      })();
    }
  });

  return {
    show() {
      render();
    },
    render,
  };
}
