//! Jornada, horas semanales y tipo de contrato de un aviso. Primero se usa el dato
//! del portal (schedule_raw / contract_raw); si falta, se infiere del título y la
//! descripción y se marca `schedule_inferred`.

import type { Contract, RawJob, Schedule } from './types.ts';
import { fold } from './util.ts';

export interface WorkTerms {
  schedule: Schedule;
  schedule_inferred: boolean;
  weekly_hours: number | null;
  contract: Contract;
}

// Orden = prioridad: una práctica part time es práctica; un turno de jornada completa es turno.
const SCHEDULE_RULES: [Schedule, RegExp][] = [
  ['internship', /^practica\b|\b(practica profesional|practicante|alumno en practica|pasantia|internship|intern)\b/], // «trainee» en Chile suele ser un puesto junior, no práctica
  ['part_time', /\b(part[- ]?time|media jornada|medio tiempo|tiempo parcial|jornada parcial)\b/],
  ['freelance', /\b(freelance|freelancer|a honorarios|por honorarios|boleta de honorarios)\b/],
  ['shifts', /\b(turnos?|shifts?)\b|\b(sistema|jornada)\s+(de\s+)?\d{1,2}x\d{1,2}\b/],
  ['full_time', /\b(full[- ]?time|jornada completa|tiempo completo)\b/],
];

// En la descripción, «práctica profesional» suele ser un requisito («experiencia: práctica
// profesional o proyecto»): ahí solo cuentan frases que describen el puesto.
const BODY_SCHEDULE_RULES: [Schedule, RegExp][] = SCHEDULE_RULES.map(([s, re]) => [
  s,
  s === 'internship' ? /\b(practicantes?|alumnos? en practica|pasantia|internship)\b/ : re,
]);

const CONTRACT_RULES: [Contract, RegExp][] = [
  ['fees', /\bhonorarios\b/],
  ['fixed_term', /\bplazo fijo\b|\bcontrata\b|\bcontrato temporal\b|\bpor obra\b|\breemplazo\b/],
  ['permanent', /\bindefinid[oa]\b/],
];

// «Planta» solo cuenta como contrato cuando viene del campo del portal (Empleos Públicos).
const RAW_CONTRACT_RULES: [Contract, RegExp][] = [...CONTRACT_RULES, ['permanent', /\bplanta\b/]];

const HOURS_RES = [
  /(?<![\d.,])(\d{1,2}(?:[.,]5)?)\s*(?:horas|hrs?|h)\.?\s*(?:semanales|a la semana|por semana|\/\s*semana|weekly|per week|a week)/,
  /jornada\s+(?:laboral\s+)?de\s+(\d{1,2}(?:[.,]5)?)\s*(?:horas|hrs?)\b/,
  /(?<![\d.,])(\d{1,2})\s*hours?\s*(?:per|a|\/)\s*week/,
];

function firstRule<T>(rules: [T, RegExp][], folded: string): T | null {
  if (!folded) return null;
  for (const [value, re] of rules) if (re.test(folded)) return value;
  return null;
}

export function weeklyHoursIn(folded: string): number | null {
  for (const re of HOURS_RES) {
    const m = re.exec(folded);
    if (!m) continue;
    const n = Number(m[1].replace(',', '.'));
    if (n >= 4 && n <= 60) return n;
  }
  return null;
}

/** «Part Time 20hrs», «Vendedor 30 horas»: en el título las horas suelen ir sin «semanales». */
function titleHours(foldedTitle: string): number | null {
  const m = /(?<![\d.,])(\d{1,2})\s*(?:horas|hrs?)\b/.exec(foldedTitle);
  const n = m ? Number(m[1]) : NaN;
  return n >= 4 && n <= 60 ? n : null;
}

function scheduleFromHours(h: number): Schedule | null {
  if (h >= 40) return 'full_time';
  if (h <= 32) return 'part_time';
  return null;
}

export function detectWorkTerms(
  job: Pick<RawJob, 'title' | 'description' | 'tags' | 'schedule_raw' | 'contract_raw'>,
): WorkTerms {
  const raw = fold(job.schedule_raw ?? '');
  const title = fold(job.title ?? '');
  const body = fold([job.description ?? '', ...(job.tags ?? [])].join('\n'));
  const text = `${title}\n${body}`;

  const rawHours = weeklyHoursIn(raw);
  const weekly_hours = rawHours ?? weeklyHoursIn(title) ?? titleHours(title) ?? weeklyHoursIn(body);
  const titleSchedule = firstRule(SCHEDULE_RULES, title);

  // Una práctica sigue siendo práctica aunque el portal diga «Jornada Completa».
  let schedule =
    titleSchedule === 'internship'
      ? null
      : (firstRule(SCHEDULE_RULES, raw) ?? (rawHours ? scheduleFromHours(rawHours) : null));
  let schedule_inferred = false;
  if (!schedule) {
    schedule =
      titleSchedule ??
      (weekly_hours ? scheduleFromHours(weekly_hours) : null) ??
      firstRule(BODY_SCHEDULE_RULES, body) ??
      (/\blunes a viernes\b/.test(text) ? 'full_time' : null);
    schedule_inferred = schedule !== null;
  }

  const contract =
    firstRule(RAW_CONTRACT_RULES, fold(job.contract_raw ?? '')) ?? firstRule(CONTRACT_RULES, text) ?? 'unknown';

  return { schedule: schedule ?? 'unknown', schedule_inferred, weekly_hours, contract };
}
