//! Pestaña 3 · CV: perfiles importados, adaptación a una oferta concreta (con diferencias visibles)
//! y exportación a .docx o .txt.

import type { CvExperience, CvProfile, CvProfileData, CvProposalData, CvTemplate, Job } from '../core/types.ts';
import { MODALITY_BADGE, toCvTemplate } from '../core/types.ts';
import type { AppContext, CvTabController } from './context.ts';
import { errorText, esc, fmtDate, fmtDateTime, qs, truncate } from './ui.ts';

function fold(s: string): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function template(): string {
  return `
<div class="cv-layout">
  <aside class="cv-side">
    <section class="panel">
      <div class="panel-head">
        <h2>Perfiles de CV</h2>
        <button type="button" class="btn btn-sm btn-primary" id="cv-import">Importar CV…</button>
      </div>
      <p class="hint">Formatos .docx, .txt o .md. El archivo original no se modifica: el perfil se guarda en la base local.</p>
      <div id="cv-profiles" class="cv-item-list"></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h2>Versiones adaptadas</h2></div>
      <div id="cv-tailored-list" class="cv-item-list"></div>
    </section>
  </aside>

  <section class="panel cv-main">
    <div class="panel-head">
      <h2>Adaptar CV a una oferta</h2>
      <span class="pill pill-soft" id="cv-model-pill" hidden></span>
    </div>
    <div class="cv-controls">
      <div class="field">
        <label for="cv-profile">Perfil base</label>
        <select id="cv-profile"></select>
      </div>
      <div class="field">
        <label for="cv-job">Oferta</label>
        <select id="cv-job"></select>
      </div>
      <button type="button" class="btn btn-primary" id="cv-tailor">Adaptar CV</button>
    </div>
    <p class="hint">La IA reescribe el resumen y las viñetas, reordena tus habilidades y señala lo que falta. Cargo, empresa, período y habilidades se conservan del CV base: la propuesta no inventa datos.</p>
    <div class="result" id="cv-result" hidden></div>
    <div id="cv-output" class="cv-output"></div>
  </section>
</div>`;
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

function cvFacts(d: CvProfileData): string {
  const parts: string[] = [];
  parts.push(`${d.experience.length} experiencia${d.experience.length === 1 ? '' : 's'}`);
  parts.push(`${d.skills.length} habilidad${d.skills.length === 1 ? '' : 'es'}`);
  if (d.education.length > 0) parts.push(`${d.education.length} formación`);
  return parts.join(' · ');
}

function contactLine(d: CvProfileData): string {
  return [d.email, d.phone, d.location, ...d.links].filter((s) => s && s.trim()).join(' · ');
}

/** Orden efectivo de habilidades tras la propuesta: primero las pedidas, luego el resto del CV. */
function orderedSkills(base: string[], proposal: CvProposalData): { skill: string; prioritized: boolean }[] {
  const byFold = new Map(base.map((s) => [fold(s), s] as const));
  const prioritized = new Set<string>();
  for (const s of proposal.skills_order) {
    const original = byFold.get(fold(s));
    if (original) prioritized.add(original);
  }
  const ordered = [...base.filter((s) => prioritized.has(s)), ...base.filter((s) => !prioritized.has(s))];
  return ordered.map((skill) => ({ skill, prioritized: prioritized.has(skill) }));
}

function renderBasePreview(p: CvProfile): string {
  const d = p.data;
  const contact = contactLine(d);
  return `<article class="cv-sheet">
    <header class="sheet-head">
      <p class="sheet-kicker">Vista del CV base</p>
      <h3>${esc(d.full_name || 'Nombre no detectado')}</h3>
      ${d.headline ? `<p class="sheet-headline">${esc(d.headline)}</p>` : ''}
      ${contact ? `<p class="sheet-contact">${esc(contact)}</p>` : ''}
    </header>
    ${d.summary ? `<section class="sheet-section"><h4>Resumen profesional</h4><p>${esc(d.summary)}</p></section>` : ''}
    ${
      d.experience.length > 0
        ? `<section class="sheet-section"><h4>Experiencia</h4>${d.experience
            .map(
              (e) => `<div class="sheet-job">
                <p class="sheet-job-title">${esc([e.role, e.company].filter(Boolean).join(' — ') || 'Puesto')}${e.period ? ` <span class="sheet-period">${esc(e.period)}</span>` : ''}</p>
                <ul>${e.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
              </div>`,
            )
            .join('')}</section>`
        : ''
    }
    ${d.skills.length > 0 ? `<section class="sheet-section"><h4>Habilidades</h4><div class="tag-row">${d.skills.map((s) => `<span class="tag">${esc(s)}</span>`).join('')}</div></section>` : ''}
    ${
      d.education.length > 0
        ? `<section class="sheet-section"><h4>Formación</h4><ul>${d.education
            .map((ed) => `<li>${esc([ed.title, ed.institution].filter(Boolean).join(' — ') || 'Formación')}${ed.period ? ` <span class="sheet-period">${esc(ed.period)}</span>` : ''}</li>`)
            .join('')}</ul></section>`
        : ''
    }
    <p class="hint">Si algún dato no se detectó bien, edita el CV en tu editor, guárdalo como .docx o .txt y vuelve a importarlo.</p>
  </article>`;
}

function renderExperienceDiff(base: CvExperience[], proposal: CvProposalData): string {
  return base
    .map((e, i) => {
      const pe = proposal.experience[i];
      const next = pe && pe.bullets.length > 0 ? pe.bullets : e.bullets;
      const removed = e.bullets.filter((b) => !next.includes(b));
      const addedSet = new Set(next.filter((b) => !e.bullets.includes(b)));
      const changed = removed.length > 0 || addedSet.size > 0;
      const title = [e.role, e.company].filter(Boolean).join(' — ') || `Experiencia ${i + 1}`;
      return `<div class="exp-block">
        <p class="exp-head"><strong>${esc(title)}</strong>${e.period ? `<span class="sheet-period">${esc(e.period)}</span>` : ''}${changed ? '<span class="diff-tag">ajustado</span>' : '<span class="diff-tag diff-tag--same">sin cambios</span>'}</p>
        <ul class="diff-list">
          ${next.map((b) => `<li class="${addedSet.has(b) ? 'diff-add' : ''}"><span class="mark" aria-hidden="true">${addedSet.has(b) ? '+' : '·'}</span><span>${esc(b)}</span></li>`).join('')}
          ${removed.map((b) => `<li class="diff-del"><span class="mark" aria-hidden="true">−</span><span>${esc(b)}</span></li>`).join('')}
        </ul>
      </div>`;
    })
    .join('');
}

function renderTailoredOutput(profile: CvProfile, tailoredTitle: string, tailoredCompany: string, p: CvProposalData, createdAt: string, filePath: string | null): string {
  const base = profile.data;
  const summaryChanged = p.summary.trim() !== base.summary.trim();
  const skills = orderedSkills(base.skills, p);

  return `<article class="cv-sheet cv-sheet--tailored">
    <header class="sheet-head">
      <p class="sheet-kicker">Versión adaptada · ${esc(fmtDateTime(createdAt))}</p>
      <h3>${esc(tailoredTitle)}</h3>
      ${tailoredCompany ? `<p class="sheet-headline">${esc(tailoredCompany)}</p>` : ''}
      ${filePath ? `<p class="sheet-contact sheet-file" title="${esc(filePath)}">Último archivo exportado: ${esc(filePath)}</p>` : ''}
    </header>

    <section class="sheet-section">
      <h4>Resumen profesional ${summaryChanged ? '<span class="diff-tag">reescrito</span>' : '<span class="diff-tag diff-tag--same">sin cambios</span>'}</h4>
      ${
        summaryChanged
          ? `<div class="diff-pair">
              <div class="diff-box diff-box--old"><span class="diff-box-label">Antes</span><p>${esc(base.summary || '(vacío)')}</p></div>
              <div class="diff-box diff-box--new"><span class="diff-box-label">Después</span><p>${esc(p.summary)}</p></div>
            </div>`
          : `<p>${esc(p.summary)}</p>`
      }
    </section>

    <section class="sheet-section">
      <h4>Experiencia</h4>
      ${renderExperienceDiff(base.experience, p) || '<p class="hint">El CV base no tiene experiencia detectada.</p>'}
    </section>

    ${
      skills.length > 0
        ? `<section class="sheet-section">
            <h4>Habilidades <span class="diff-tag diff-tag--same">reordenadas, nunca añadidas</span></h4>
            <div class="tag-row">${skills.map((s) => `<span class="tag${s.prioritized ? ' tag--priority' : ''}">${esc(s.skill)}${s.prioritized ? ' <span class="tag-mark" aria-hidden="true">↑</span>' : ''}</span>`).join('')}</div>
            <p class="hint">Las marcadas con ↑ son las que la propuesta prioriza para esta oferta.</p>
          </section>`
        : ''
    }

    ${
      p.keywords_added.length > 0
        ? `<section class="sheet-section">
            <h4>Palabras clave que sugiere la oferta y no están en tu CV</h4>
            <p class="hint">No se añadieron al CV: agrégalas solo si realmente las dominas.</p>
            <div class="tag-row">${p.keywords_added.map((k) => `<span class="tag tag--ghost">${esc(k)}</span>`).join('')}</div>
          </section>`
        : ''
    }

    ${
      p.gaps.length > 0
        ? `<section class="sheet-section">
            <h4>Lo que pide la oferta y no aparece en tu CV</h4>
            <ul class="mark-list">${p.gaps.map((g) => `<li><span class="mark mark--miss" aria-hidden="true">−</span><span>${esc(g)}</span></li>`).join('')}</ul>
          </section>`
        : ''
    }

    ${p.notes ? `<section class="sheet-section"><h4>Notas de la adaptación</h4><p class="sheet-notes">${esc(p.notes)}</p></section>` : ''}
  </article>`;
}

export function mountCvTab(root: HTMLElement, ctx: AppContext): CvTabController {
  const state = ctx.state;
  const api = ctx.api;
  root.innerHTML = template();

  const el = {
    importBtn: qs<HTMLButtonElement>(root, '#cv-import'),
    profiles: qs<HTMLElement>(root, '#cv-profiles'),
    tailoredList: qs<HTMLElement>(root, '#cv-tailored-list'),
    profileSel: qs<HTMLSelectElement>(root, '#cv-profile'),
    jobSel: qs<HTMLSelectElement>(root, '#cv-job'),
    tailorBtn: qs<HTMLButtonElement>(root, '#cv-tailor'),
    modelPill: qs<HTMLElement>(root, '#cv-model-pill'),
    result: qs<HTMLElement>(root, '#cv-result'),
    output: qs<HTMLElement>(root, '#cv-output'),
  };

  function sortedJobs(): Job[] {
    return [...state.jobs].sort((a, b) => (b.eval_score ?? -1) - (a.eval_score ?? -1) || b.id - a.id);
  }

  function renderProfiles(): void {
    const list = state.cv.profiles;
    if (list.length === 0) {
      el.profiles.innerHTML = `<div class="empty empty--small"><p>Aún no hay perfiles. Importa tu CV en .docx, .txt o .md para empezar.</p></div>`;
      return;
    }
    el.profiles.innerHTML = list
      .map((p) => {
        const active = p.id === state.cv.profileId;
        return `<button type="button" class="cv-item${active ? ' is-active' : ''}" data-profile-id="${p.id}" aria-pressed="${active}">
          <span class="cv-item-name">${esc(p.name)}</span>
          <span class="cv-item-meta">${esc(cvFacts(p.data))}</span>
          <span class="cv-item-meta">${esc(p.data.full_name || 'Sin nombre detectado')} · ${esc(fmtDate(p.updated_at))}</span>
        </button>`;
      })
      .join('');
  }

  function renderTailoredList(): void {
    const list = state.cv.tailored;
    if (list.length === 0) {
      el.tailoredList.innerHTML = `<div class="empty empty--small"><p>Aún no hay versiones adaptadas. Elige un perfil y una oferta y pulsa «Adaptar CV».</p></div>`;
      return;
    }
    el.tailoredList.innerHTML = list
      .map((t) => {
        const active = t.id === state.cv.tailoredId;
        return `<button type="button" class="cv-item${active ? ' is-active' : ''}" data-tailored-id="${t.id}" aria-pressed="${active}">
          <span class="cv-item-name">${esc(truncate(t.title, 60))}</span>
          <span class="cv-item-meta">${esc(t.company || 'Empresa no informada')} · ${esc(fmtDate(t.created_at))}</span>
          ${t.file_path ? `<span class="cv-item-meta cv-item-file">Exportada</span>` : ''}
        </button>`;
      })
      .join('');
  }

  function renderSelectors(): void {
    const profiles = state.cv.profiles;
    if (state.cv.profileId !== null && !profiles.some((p) => p.id === state.cv.profileId)) state.cv.profileId = null;
    el.profileSel.innerHTML = [
      `<option value="">${profiles.length ? 'Elige un perfil…' : 'Sin perfiles importados'}</option>`,
      ...profiles.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`),
    ].join('');
    el.profileSel.value = state.cv.profileId !== null ? String(state.cv.profileId) : '';

    const jobs = sortedJobs();
    if (state.cv.jobId !== null && !jobs.some((j) => j.id === state.cv.jobId)) state.cv.jobId = null;
    const jobOptions = jobs.map((j) => {
      const m = j.verified_modality ? MODALITY_BADGE[j.verified_modality] : j.eval_status === 'evaluated' ? 'sin clasificar' : 'sin evaluar';
      const score = j.eval_status === 'evaluated' && j.eval_score !== null ? ` · ${Math.round(j.eval_score)}/100` : '';
      return `<option value="${j.id}">${esc(truncate(j.title, 66))} — ${esc(j.company)} (${esc(m)}${score})</option>`;
    });
    el.jobSel.innerHTML = [
      `<option value="">${jobs.length ? 'Elige una oferta…' : 'No hay ofertas todavía'}</option>`,
      ...jobOptions,
    ].join('');
    el.jobSel.value = state.cv.jobId !== null ? String(state.cv.jobId) : '';

    renderTailorControls();
  }

  function renderTailorControls(): void {
    const ready = state.cv.profileId !== null && state.cv.jobId !== null;
    el.tailorBtn.disabled = !ready || state.cv.tailoring;
    el.profileSel.disabled = state.cv.tailoring;
    el.jobSel.disabled = state.cv.tailoring || state.jobs.length === 0;
    el.tailorBtn.textContent = state.cv.tailoring ? 'Adaptando…' : 'Adaptar CV';

    if (state.cv.lastModel) {
      el.modelPill.hidden = false;
      el.modelPill.textContent = state.cv.lastModel === 'mock' ? 'propuesta simulada (mock)' : `modelo: ${state.cv.lastModel}`;
    } else {
      el.modelPill.hidden = true;
    }
  }

  // Plantilla del .docx elegida en esta sesión (Harvard por defecto).
  let docxTemplate: CvTemplate = 'harvard2025';

  function renderOutput(): void {
    const tailored = state.cv.tailored.find((t) => t.id === state.cv.tailoredId) ?? null;
    if (!tailored) {
      const profile = state.cv.profiles.find((p) => p.id === state.cv.profileId) ?? null;
      el.output.innerHTML = profile
        ? renderBasePreview(profile)
        : `<div class="empty empty--detail">
            <p class="empty-title">Sin versión seleccionada</p>
            <p>Importa tu CV, elige una oferta y pulsa <strong>Adaptar CV</strong>. Aquí verás el antes y el después de cada cambio, y podrás exportar el resultado a Word o texto.</p>
          </div>`;
      return;
    }
    const profile = state.cv.profiles.find((p) => p.id === tailored.profile_id) ?? null;
    const actions = `<div class="cv-actions">
      <label class="cv-template">Plantilla
        <select data-role="template">
          <option value="harvard2025"${docxTemplate === 'harvard2025' ? ' selected' : ''}>Harvard oficial 2025 (por defecto)</option>
          <option value="harvard"${docxTemplate === 'harvard' ? ' selected' : ''}>Harvard simple</option>
          <option value="moderna"${docxTemplate === 'moderna' ? ' selected' : ''}>Moderna (con color)</option>
        </select>
      </label>
      <button type="button" class="btn btn-primary btn-sm" data-act="export-docx" data-id="${tailored.id}"${profile ? '' : ' disabled'}>Exportar .docx</button>
      <button type="button" class="btn btn-sm" data-act="export-txt" data-id="${tailored.id}"${profile ? '' : ' disabled'}>Exportar .txt</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="delete-tailored" data-id="${tailored.id}">Eliminar versión</button>
    </div>`;
    if (!profile) {
      el.output.innerHTML = `${actions}<div class="notice notice--warn">El CV base de esta versión fue eliminado. Importa el CV de nuevo y vuelve a adaptarlo para poder exportarla.</div>`;
      return;
    }
    el.output.innerHTML = `${actions}${renderTailoredOutput(profile, tailored.title, tailored.company, tailored.data, tailored.created_at, tailored.file_path)}`;
  }

  function render(): void {
    renderProfiles();
    renderTailoredList();
    renderSelectors();
    renderOutput();
  }

  async function reloadAll(): Promise<void> {
    const [profiles, tailored] = await Promise.all([api.listCvProfiles(), api.listTailoredCvs()]);
    state.cv.profiles = profiles;
    state.cv.tailored = tailored;
    ctx.updateTabBadges();
    render();
  }

  // ---------- Eventos ----------
  el.importBtn.addEventListener('click', () => {
    void (async () => {
      el.importBtn.disabled = true;
      try {
        const res = await api.importCvProfile();
        if (res.canceled) return;
        if (res.error || !res.profile) {
          showResult(el.result, 'err', res.error ?? 'No se pudo importar el CV.');
          return;
        }
        state.cv.profiles = await api.listCvProfiles();
        state.cv.profileId = res.profile.id;
        ctx.updateTabBadges();
        showResult(el.result, 'ok', `Perfil «${res.profile.name}» importado. Revisa abajo cómo se detectaron los datos antes de adaptarlo.`);
        render();
      } catch (e) {
        showResult(el.result, 'err', errorText(e));
      } finally {
        el.importBtn.disabled = false;
      }
    })();
  });

  el.profiles.addEventListener('click', (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>('[data-profile-id]');
    if (!item?.dataset.profileId) return;
    state.cv.profileId = Number(item.dataset.profileId);
    renderProfiles();
    renderSelectors();
    renderOutput();
  });

  el.tailoredList.addEventListener('click', (ev) => {
    const item = (ev.target as HTMLElement).closest<HTMLElement>('[data-tailored-id]');
    if (!item?.dataset.tailoredId) return;
    state.cv.tailoredId = Number(item.dataset.tailoredId);
    showResult(el.result, null, '');
    renderTailoredList();
    renderOutput();
  });

  el.profileSel.addEventListener('change', () => {
    state.cv.profileId = el.profileSel.value ? Number(el.profileSel.value) : null;
    renderProfiles();
    renderTailorControls();
    renderOutput();
  });

  el.jobSel.addEventListener('change', () => {
    state.cv.jobId = el.jobSel.value ? Number(el.jobSel.value) : null;
    renderTailorControls();
  });

  el.tailorBtn.addEventListener('click', () => {
    void (async () => {
      if (state.cv.profileId === null || state.cv.jobId === null || state.cv.tailoring) return;
      state.cv.tailoring = true;
      renderTailorControls();
      // Una clave escrita en la pestaña Búsqueda y aún sin guardar se sincroniza antes de llamar a la IA.
      const secretsOk = await ctx.search.flushSecrets();
      if (!secretsOk) {
        state.cv.tailoring = false;
        renderTailorControls();
        return;
      }
      showResult(
        el.result,
        'pending',
        state.mockAi ? 'Generando una propuesta simulada…' : 'Adaptando el CV con IA… puede tardar unos segundos.',
      );
      try {
        const res = await api.tailorCv({ profileId: state.cv.profileId, jobId: state.cv.jobId, mockAi: state.mockAi });
        if (!res.ok || !res.tailored) {
          showResult(el.result, 'err', res.error ?? 'No se pudo adaptar el CV.');
          return;
        }
        state.cv.tailored = await api.listTailoredCvs();
        state.cv.tailoredId = res.tailored.id;
        state.cv.lastModel = res.model ?? null;
        showResult(
          el.result,
          'ok',
          state.mockAi
            ? 'Propuesta simulada guardada: el CV no cambió (modo mock-ai). Desactívalo para una adaptación real.'
            : `Propuesta guardada (${res.model ?? 'modelo activo'}). Revisa los cambios antes de exportar.`,
        );
        renderTailoredList();
        renderTailorControls();
        renderOutput();
      } catch (e) {
        showResult(el.result, 'err', errorText(e));
      } finally {
        state.cv.tailoring = false;
        renderTailorControls();
      }
    })();
  });

  el.output.addEventListener('change', (ev) => {
    const sel = ev.target as HTMLSelectElement;
    if (sel.dataset.role === 'template') docxTemplate = toCvTemplate(sel.value);
  });

  el.output.addEventListener('click', (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!btn?.dataset.id) return;
    const id = Number(btn.dataset.id);
    const act = btn.dataset.act;
    if (act === 'export-docx' || act === 'export-txt') {
      const format = act === 'export-docx' ? 'docx' : 'txt';
      void (async () => {
        try {
          const res = await api.exportTailoredCv({ tailoredId: id, format, template: docxTemplate });
          if (res.canceled) return;
          if (!res.saved) {
            showResult(el.result, 'err', res.error ?? 'No se pudo exportar el CV.');
            return;
          }
          state.cv.tailored = await api.listTailoredCvs();
          showResult(el.result, 'ok', `CV exportado a ${res.path ?? 'la ruta elegida'}.`);
          renderTailoredList();
          renderOutput();
        } catch (e) {
          showResult(el.result, 'err', errorText(e));
        }
      })();
    } else if (act === 'delete-tailored') {
      const t = state.cv.tailored.find((x) => x.id === id);
      if (!t) return;
      const ok = window.confirm(
        `¿Eliminar la versión adaptada para «${t.title}»?\n\nSe borra de la base local; los archivos ya exportados a disco no se tocan.`,
      );
      if (!ok) return;
      void (async () => {
        try {
          await api.deleteTailoredCv(id);
          state.cv.tailored = await api.listTailoredCvs();
          if (state.cv.tailoredId === id) {
            state.cv.tailoredId = state.cv.tailored[0]?.id ?? null;
            state.cv.lastModel = null;
          }
          showResult(el.result, null, '');
          renderTailoredList();
          renderTailorControls();
          renderOutput();
        } catch (e) {
          showResult(el.result, 'err', errorText(e));
        }
      })();
    }
  });

  void reloadAll().catch((e) => showResult(el.result, 'err', errorText(e)));

  return {
    show() {
      render();
    },
    render,
    focusJob(jobId: number) {
      state.cv.jobId = jobId;
      showResult(el.result, null, '');
      render();
      el.jobSel.scrollIntoView({ block: 'nearest' });
    },
  };
}
