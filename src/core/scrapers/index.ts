//! Catálogo de portales disponibles.

import { arbeitnowPortal } from './arbeitnow.ts';
import { getOnBoardPortal } from './getonboard.ts';
import { jobicyPortal } from './jobicy.ts';
import { remoteOkPortal } from './remoteok.ts';
import { remotivePortal } from './remotive.ts';
import type { Portal } from './types.ts';

/**
 * Grupo 1 (búsqueda general): sin portales en esta versión; BNE y Computrabajo requieren
 * navegador real o bloquean clientes HTTP. Grupo 2: técnico / remoto internacional.
 */
export const PORTALS: Portal[] = [getOnBoardPortal, remoteOkPortal, arbeitnowPortal, remotivePortal, jobicyPortal];

export function portalInfo(id: string): Portal | undefined {
  return PORTALS.find((p) => p.id === id);
}

export function portalIds(): string[] {
  return PORTALS.map((p) => p.id);
}

export { arbeitnowPortal, getOnBoardPortal, jobicyPortal, remoteOkPortal, remotivePortal };
export { scrapeMock, sampleJobs } from './mock.ts';
export type { Portal, ScrapeOutcome, ScrapeRequest } from './types.ts';
