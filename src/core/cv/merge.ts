//! Aplicación de una propuesta de adaptación sobre el CV base (sin inventar datos).

import type { CvExperience, CvProfileData, CvProposalData } from '../types.ts';
import { fold } from '../util.ts';

/**
 * Combina el CV base con la propuesta del modelo:
 * - El resumen y las viñetas salen de la propuesta.
 * - Cargo, empresa y período SIEMPRE se conservan del CV base (la IA no los reescribe).
 * - Las habilidades se reordenan; nunca se agregan habilidades que no estuvieran en el CV.
 */
export function applyProposal(base: CvProfileData, p: CvProposalData): CvProfileData {
  const experience: CvExperience[] = base.experience.map((e, i) => {
    const pe = p.experience[i];
    // Si la propuesta trae menos viñetas que el CV base, se conservan las restantes del original.
    const bullets = pe && pe.bullets.length > 0 ? [...pe.bullets, ...e.bullets.slice(pe.bullets.length)] : e.bullets;
    return { role: e.role, company: e.company, period: e.period, bullets: [...bullets] };
  });

  const byFold = new Map(base.skills.map((s) => [fold(s), s] as const));
  const ordered: string[] = [];
  for (const s of p.skills_order) {
    const original = byFold.get(fold(s));
    if (original && !ordered.includes(original)) ordered.push(original);
  }
  const skills = [...ordered, ...base.skills.filter((s) => !ordered.includes(s))];

  return {
    ...base,
    summary: p.summary.trim() || base.summary,
    experience,
    skills,
  };
}

/** Datos finales del CV: los del CV base con el resumen del candidato y el encabezado intactos. */
export function finalCvData(base: CvProfileData, proposal: CvProposalData): CvProfileData {
  return applyProposal(base, proposal);
}
