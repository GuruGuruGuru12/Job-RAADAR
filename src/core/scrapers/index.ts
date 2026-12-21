//! Catálogo de portales disponibles.

import { arbeitnowPortal } from './arbeitnow.ts';
import { bnePortal } from './bne.ts';
import { bumeranPortal, indeedPortal, laborumPortal } from './browser.ts';
import { chiletrabajosPortal } from './chiletrabajos.ts';
import { computrabajoPortal } from './computrabajo.ts';
import { empleosPublicosPortal } from './empleospublicos.ts';
import { getOnBoardPortal } from './getonboard.ts';
import { jobicyPortal } from './jobicy.ts';
import { linkedInPortal } from './linkedin.ts';
import { remoteOkPortal } from './remoteok.ts';
import { remotivePortal } from './remotive.ts';
import { trabajandoPortal } from './trabajando.ts';
import type { Portal } from './types.ts';

/**
 * Grupo 1: portales chilenos generales (Laborum/Bumeran/Indeed vía worker Playwright).
 * Grupo 2: estatales, LinkedIn y técnico / remoto internacional.
 */
export const PORTALS: Portal[] = [
  computrabajoPortal,
  chiletrabajosPortal,
  trabajandoPortal,
  laborumPortal,
  bumeranPortal,
  indeedPortal,
  bnePortal,
  empleosPublicosPortal,
  linkedInPortal,
  getOnBoardPortal,
  remoteOkPortal,
  arbeitnowPortal,
  remotivePortal,
  jobicyPortal,
];

export function portalInfo(id: string): Portal | undefined {
  return PORTALS.find((p) => p.id === id);
}

export function portalIds(): string[] {
  return PORTALS.map((p) => p.id);
}

export {
  arbeitnowPortal,
  bnePortal,
  bumeranPortal,
  chiletrabajosPortal,
  computrabajoPortal,
  empleosPublicosPortal,
  getOnBoardPortal,
  indeedPortal,
  jobicyPortal,
  laborumPortal,
  linkedInPortal,
  remoteOkPortal,
  remotivePortal,
  trabajandoPortal,
};
export { scrapeMock, sampleJobs } from './mock.ts';
export type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';
