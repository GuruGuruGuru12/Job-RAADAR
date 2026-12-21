//! IA simulada local (--mock-ai): evaluación determinista sin llamadas de red.

import { jobMatchesModality } from '../filters.ts';
import type { CvProfileData, CvProposalData, Job, JobEvaluation, SearchFilters, VerifiedModality } from '../types.ts';
import { clamp, fold, sentenceContaining } from '../util.ts';

const REAL_REMOTE = [/100\s*%\s*remot\w*/i, /full[\s-]?remote/i, /fully remote/i, /teletrabajo/i, /remoto total/i, /trabajo remot\w*/i, /remotamente/i];
const HYBRID = [/h[ií]brid\w*/i, /\d+\s*d[ií]as? (?:de )?(?:teletrabajo|remot\w*|presencial\w*)/i];
const ONSITE = [/presencial\w*/i, /en oficina/i, /en sitio/i, /on[\s-]?site/i];
const PLAIN_REMOTE = [/remot\w*/i, /home ?office/i, /desde casa/i];
const OFFICE_DUTY = [/asistir[^.\n]{0,60}oficina/i, /(?:d[ií]as?|veces)[^.\n]{0,30}presencial\w*/i, /requiere[^.\n]{0,40}presencial/i];

/** Reglas heurísticas de modalidad (mismas categorías que la evaluación real). */
export function mockModality(job: Pick<Job, 'title' | 'description' | 'modality_raw'>): {
  modality: VerifiedModality;
  evidence: string;
  confidence: number;
} {
  const text = [job.modality_raw ?? '', job.title, job.description].filter(Boolean).join('\n');
  const find = (patterns: RegExp[]): { matched: string; sentence: string } | null => {
    for (const re of patterns) {
      const m = re.exec(text);
      if (m && m[0]) return { matched: m[0], sentence: sentenceContaining(text, m[0]) || m[0] };
    }
    return null;
  };
  const hybrid = find(HYBRID);
  const real = find(REAL_REMOTE);
  const onsite = find(ONSITE);
  const plain = find(PLAIN_REMOTE);
  const duty = find(OFFICE_DUTY);

  const strongRemote = Boolean(real && /100\s*%\s*remot\w*|teletrabajo|full[\s-]?remote|remoto total/i.test(real.matched));
  if (hybrid) return { modality: 'hybrid', evidence: hybrid.sentence, confidence: 0.85 };
  // Se anuncia remoto (aunque sea sin énfasis) pero se exige asistir a la oficina: falso remoto.
  if ((real || plain) && duty && !strongRemote) {
    return { modality: 'fake_remote', evidence: duty.sentence, confidence: 0.6 };
  }
  if ((real || plain) && onsite && !strongRemote) {
    return { modality: 'fake_remote', evidence: onsite.sentence, confidence: 0.55 };
  }
  if (real) return { modality: 'real_remote', evidence: real.sentence, confidence: 0.85 };
  if (onsite && plain) return { modality: 'fake_remote', evidence: onsite.sentence, confidence: 0.6 };
  if (onsite) return { modality: 'onsite', evidence: onsite.sentence, confidence: 0.8 };
  if (plain) return { modality: 'real_remote', evidence: plain.sentence, confidence: 0.45 };
  return { modality: 'unclear', evidence: '', confidence: 0.2 };
}

/** Evaluación simulada: puntaje por coincidencias de términos + modalidad heurística. */
export function mockEvaluate(job: Job, filters: SearchFilters): JobEvaluation {
  const hay = fold([job.title, job.company, job.description, job.tags.join(' ')].join('\n'));
  const matched: string[] = [];
  const missing: string[] = [];
  const redFlags: string[] = [];

  let score = 35;
  for (const kw of filters.keywords) {
    const stem = fold(kw).slice(0, Math.max(4, Math.min(kw.length - 1, 7)));
    if (stem && hay.includes(stem)) {
      matched.push(kw);
      score += 15;
    } else {
      missing.push(kw);
      score -= 5;
    }
  }
  for (const term of filters.include_terms) {
    if (hay.includes(fold(term))) {
      matched.push(term);
      score += 8;
    } else {
      missing.push(term);
    }
  }
  for (const term of filters.exclude_terms) {
    if (hay.includes(fold(term))) {
      redFlags.push(`menciona «${term}», que está en tus términos de exclusión`);
      score -= 25;
    }
  }
  for (const company of filters.blacklist_companies) {
    if (fold(job.company).includes(fold(company))) {
      redFlags.push(`empresa en blacklist: ${company}`);
      score -= 40;
    }
  }
  if (filters.min_salary) {
    if (job.salary_min === null) {
      missing.push('sueldo no informado');
    } else if (job.salary_min < filters.min_salary) {
      redFlags.push('sueldo informado bajo el mínimo');
      score -= 15;
    } else {
      matched.push('sueldo sobre el mínimo');
      score += 8;
    }
  }
  if (filters.location && job.location) {
    const loc = fold(job.location);
    const want = fold(filters.location);
    if (loc.includes(want) || /remot|anywhere|cualquier lugar/.test(loc)) {
      matched.push('ubicación compatible');
      score += 5;
    } else if (!/remot|anywhere/.test(want)) {
      missing.push('ubicación distinta');
    }
  }

  const mod = mockModality(job);
  if (mod.modality === 'fake_remote') redFlags.push('se anuncia remoto pero pide presencialidad');
  if (mod.modality === 'unclear') redFlags.push('modalidad no explícita en el aviso');
  const preview = { verified_modality: mod.modality } as Pick<Job, 'verified_modality'>;
  if (!jobMatchesModality(preview, filters.modality)) score -= 10;
  if (mod.modality === 'real_remote') score += 6;

  const summary =
    `Evaluación simulada: ${mod.modality === 'unclear' ? 'modalidad sin clasificar' : 'modalidad ' + mod.modality.replace('_', ' ')}` +
    `${matched.length ? `; coinciden ${matched.slice(0, 4).join(', ')}` : ''}` +
    `${missing.length ? `; faltan ${missing.slice(0, 4).join(', ')}` : ''}.`;
  return {
    score: Math.round(clamp(score, 0, 100)),
    modality: mod.modality,
    modality_evidence: mod.evidence,
    modality_confidence: mod.confidence,
    summary,
    matched: matched.slice(0, 12),
    missing: missing.slice(0, 12),
    red_flags: redFlags.slice(0, 8),
  };
}

/** Propuesta simulada de CV: no cambia nada y lo indica en las notas. */
export function mockTailor(base: CvProfileData, job: Pick<Job, 'title' | 'company'>): CvProposalData {
  return {
    summary: base.summary,
    experience: base.experience.map((e) => ({ ...e, bullets: [...e.bullets] })),
    skills_order: [...base.skills],
    keywords_added: [],
    gaps: [],
    notes: `Modo simulado: no se adaptó el CV a «${job.title}» en ${job.company}. Desactiva --mock-ai para generar una propuesta real.`,
  };
}
