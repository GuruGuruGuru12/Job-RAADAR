//! Extracción heurística de un CV en texto plano a la estructura CvProfileData.

import type { CvExperience, CvProfileData } from '../types.ts';
import { emptyCvProfileData } from '../types.ts';
import { fold } from '../util.ts';

type SectionKind = 'summary' | 'experience' | 'activities' | 'skills' | 'languages' | 'education' | 'other';

const SECTION_RULES: [SectionKind, RegExp][] = [
  ['summary', /^(resumen|perfil|perfil profesional|sobre m[ií]|acerca de|objetivo( profesional)?|summary|about)\b/],
  ['experience', /^(experiencia|experiencia laboral|experiencia profesional|trayectoria|work experience|experience)\b/],
  ['skills', /^(habilidades|habilidades t[eé]cnicas|competencias|conocimientos|skills|stack|tecnolog[ií]as)\b/],
  ['activities', /^(liderazgo|actividades|voluntariado|leadership|activities|extracurricular)/],
  ['languages', /^(idiomas|languages)\b/],
  ['education', /^(educaci[oó]n|formaci[oó]n|formaci[oó]n acad[eé]mica|estudios|education)\b/],
];

const PERIOD_RE =
  /(?:\(\s*)?((?:(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)[a-zé]*\.?\s*(?:de\s+)?)?(?:19|20)\d{2}\s*(?:[-–—]|a|al|hasta)\s*(?:(?:(?:ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)[a-zé]*\.?\s*(?:de\s+)?)?(?:19|20)\d{2}|actual(?:idad)?|presente|hoy|la actualidad))(?:\s*\))?/i;

const BULLET_RE = /^\s*(?:[•●▪◦·*\-–—]|\d+[.)])\s+/;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE_CANDIDATE_RE = /\+?\d[\d\s().-]{5,}\d/g;
const YEAR_RANGE_RE = /^(?:19|20)\d{2}\s*[-–—]\s*(?:19|20)\d{2}$/;
const URL_RE = /(?:https?:\/\/|www\.)[^\s,;]+|(?:linkedin\.com|github\.com)\/[^\s,;]+/i;

/** Busca un teléfono plausible (8–14 dígitos) y descarta rangos de años como «2014 - 2019». */
function findPhone(text: string): string {
  for (const m of text.matchAll(PHONE_CANDIDATE_RE)) {
    const candidate = m[0].replace(/^[\s.-]+|[\s.-]+$/g, '');
    if (YEAR_RANGE_RE.test(candidate)) continue;
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 14) return candidate;
  }
  return '';
}

export function detectSection(line: string): SectionKind | null {
  const t = fold(line.replace(/^[#*\s]+/, '').replace(/[:.\s]+$/, '').trim());
  if (!t || t.length > 60) return null;
  for (const [kind, re] of SECTION_RULES) if (re.test(t)) return kind;
  return null;
}

function extractPeriod(line: string): { rest: string; period: string } {
  const m = PERIOD_RE.exec(line);
  if (!m) return { rest: line, period: '' };
  const period = m[1].replace(/[()]/g, '').trim();
  const rest = (line.slice(0, m.index) + ' ' + line.slice(m.index + m[0].length)).replace(/\s{2,}/g, ' ').replace(/^[\s|,–—-]+|[\s|,–—-]+$/g, '').trim();
  return { rest, period };
}

/** Separa "Cargo — Empresa" / "Cargo en Empresa" / "Cargo | Empresa". */
function splitRoleCompany(rest: string): { role: string; company: string } {
  const seps = [/\s+[—–|@]\s+/, /\s+-\s+/, /\s+en\s+/i, /,\s+/];
  for (const sep of seps) {
    const m = sep.exec(rest);
    if (m && m.index > 0) {
      return { role: rest.slice(0, m.index).trim(), company: rest.slice(m.index + m[0].length).trim() };
    }
  }
  return { role: rest.trim(), company: '' };
}

function parseExperienceEntry(lines: string[]): CvExperience {
  const first = lines[0] ?? '';
  const { rest, period } = extractPeriod(first.replace(BULLET_RE, '').trim());
  const { role, company } = splitRoleCompany(rest);
  const bullets: string[] = [];
  for (const l of lines.slice(1)) {
    const t = l.replace(BULLET_RE, '').trim();
    if (t) bullets.push(t);
  }
  return { role, company, period, bullets };
}

/**
 * Convierte el texto plano de un CV en CvProfileData. Es una heurística: reconoce contacto,
 * secciones habituales (resumen, experiencia, habilidades, educación) y viñetas.
 */
export function parseCvText(raw: string): CvProfileData {
  const data = emptyCvProfileData();
  data.raw_text = raw;
  const lines = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/\u00a0/g, ' ').replace(/[ \t]+$/g, ''));

  // --- Contacto y encabezado (antes de la primera sección conocida) ---
  let idx = 0;
  for (; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line.trim() && detectSection(line)) break;
  }
  const preamble = lines.slice(0, idx).map((l) => l.trim()).filter(Boolean);
  const rest: string[] = [];
  const links: string[] = [];
  let phone = '';
  let email = '';
  for (const line of preamble) {
    // Quita marcas de Markdown («# Nombre», «**Nombre**») antes de interpretar el encabezado.
    let t = line.replace(/^\s*#{1,6}\s+/, '').replace(/\*\*|__/g, '').trim();
    const em = EMAIL_RE.exec(t);
    if (em && !email) {
      email = em[0];
      t = t.replace(em[0], ' ');
    }
    const ph = phone ? '' : findPhone(t.replace(URL_RE, ' '));
    if (ph) {
      phone = ph;
      t = t.replace(ph, ' ');
    }
    for (const um of t.match(new RegExp(URL_RE, 'gi')) ?? []) links.push(um);
    t = t.replace(new RegExp(URL_RE, 'gi'), ' ').replace(/[|•·]\s*$/g, '').replace(/^[|•·]\s*/g, '').replace(/\s{2,}/g, ' ').replace(/^[|•·,\s]+|[|•·,\s]+$/g, '').trim();
    if (t) rest.push(t);
  }
  data.email = email;
  data.phone = phone;
  data.links = links;
  if (rest.length > 0) {
    data.full_name = rest[0];
    if (rest[1] && rest[1].length <= 90) data.headline = rest[1];
    if (rest[2] && rest[2].length <= 80 && !/[.!?]$/.test(rest[2])) data.location = rest[2];
  }

  // --- Secciones ---
  const sections: { kind: SectionKind; lines: string[] }[] = [];
  let current: { kind: SectionKind; lines: string[] } | null = null;
  for (const line of lines.slice(idx)) {
    const kind = detectSection(line);
    if (kind) {
      // Una línea de sección debe ser corta y sin viñeta.
      if (!BULLET_RE.test(line)) {
        current = { kind, lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line);
  }

  for (const sec of sections) {
    const content = sec.lines.map((l) => l.trim()).filter(Boolean);
    if (content.length === 0) continue;
    switch (sec.kind) {
      case 'summary':
        data.summary = [data.summary, ...content].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
        break;
      case 'skills':
      case 'languages': {
        const items = content
          .flatMap((l) => l.replace(BULLET_RE, '').split(/[,;|·•]/))
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s.length <= 40);
        if (sec.kind === 'skills') data.skills = [...new Set([...data.skills, ...items])];
        else data.languages = [...new Set([...(data.languages ?? []), ...items])];
        break;
      }
      case 'experience':
      case 'activities': {
        const groups: string[][] = [];
        for (const l of content) {
          if (!BULLET_RE.test(l)) groups.push([l]);
          else if (groups.length > 0) groups[groups.length - 1].push(l);
          // Viñeta sin encabezado de puesto: no se toma como cargo.
          else groups.push(['', l]);
        }
        const target = sec.kind === 'experience' ? data.experience : (data.activities ??= []);
        for (const g of groups) target.push(parseExperienceEntry(g));
        break;
      }
      case 'education': {
        for (const l of content) {
          const line = l.replace(BULLET_RE, '').trim();
          let { rest: r, period } = extractPeriod(line);
          // Un año suelto entre paréntesis, «(2015)», también es período.
          if (!period) {
            const ym = /\(\s*((?:19|20)\d{2})\s*\)/.exec(r);
            if (ym) {
              period = ym[1];
              r = (r.slice(0, ym.index) + ' ' + r.slice(ym.index + ym[0].length)).replace(/\s{2,}/g, ' ').trim();
            }
          }
          const parts = r.split(/\s+[—–|]\s+|\s+-\s+|\s*,\s+(?=[^,]{3,})/);
          data.education.push({
            title: (parts[0] ?? line).trim(),
            institution: (parts.slice(1).join(', ') || '').trim(),
            period,
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return data;
}
