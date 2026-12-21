//! Contrato de los portales de empleo.

import type { RawJob } from '../types.ts';
import type { FetchLike } from '../providers/http.ts';

export interface ScrapeRequest {
  keywords: string[];
  /** Tope de avisos por portal y palabra clave. */
  maxPerKeyword: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  log?: (line: string) => void;
}

export interface ScrapeOutcome {
  jobs: RawJob[];
  /** Errores no fatales (el portal puede devolver avisos parciales). */
  errors: string[];
}

export interface Portal {
  id: string;
  group: 1 | 2;
  display_name: string;
  /** En la versión Rust indicaba Playwright; aquí todos los portales incluidos usan HTTP. */
  needs_browser: boolean;
  homepage: string;
  /** Condiciones de uso relevantes (atribución, límites). */
  terms?: string;
  scrape(req: ScrapeRequest): Promise<ScrapeOutcome>;
}
