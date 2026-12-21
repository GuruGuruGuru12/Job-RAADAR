//! Portales con navegador real (Laborum, Bumeran, Indeed): se delegan a
//! `worker/pw_worker.py` (Playwright) como subproceso, una llamada por palabra clave.
//! El worker imprime una línea JSON en stdout `{portal, jobs[], error}`; logs en stderr.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { RawJob } from '../types.ts';
import { cleanWs, companyOrDefault, runKeywords, spanishDateToIso } from './parse.ts';
import type { Portal, ScrapeRequest } from './types.ts';

export const WORKER_TIMEOUT_MS = 120_000;

type Json = Record<string, unknown>;

export function workerScriptPath(): string {
  const env = process.env.CLJR_WORKER_SCRIPT;
  if (env) return env;
  // __dirname existe en el bundle CJS de esbuild (dist/...), no al correr el .ts como ESM.
  const here = typeof __dirname === 'string' ? __dirname : process.cwd();
  const candidates = [
    path.join(process.cwd(), 'worker', 'pw_worker.py'),
    path.resolve(here, '..', 'worker', 'pw_worker.py'),
    path.resolve(here, '..', '..', 'worker', 'pw_worker.py'),
    path.resolve(here, '..', '..', '..', 'worker', 'pw_worker.py'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

/** Intérpretes a probar en orden. En Windows `python` del PATH suele ser otro
 *  (Inkscape, tienda de Microsoft), así que se prefiere el lanzador oficial `py -3`. */
export function pythonCandidates(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): [string, string[]][] {
  if (env.CLJR_PYTHON) return [[env.CLJR_PYTHON, []]];
  return platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []]];
}

/** Toma la última línea JSON de stdout del worker y la convierte a RawJob. */
export function parseWorkerOutput(portal: string, stdout: string): { jobs: RawJob[]; error: string | null } {
  const line = stdout.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));
  if (!line) throw new Error('el worker no devolvió JSON');
  const data = JSON.parse(line) as Json;
  const jobs: RawJob[] = [];
  for (const raw of Array.isArray(data.jobs) ? (data.jobs as Json[]) : []) {
    const id = cleanWs(raw.external_id);
    const url = cleanWs(raw.url);
    const title = cleanWs(raw.title);
    if (!id || !url || !title) continue;
    jobs.push({
      portal,
      external_id: id,
      url,
      title,
      company: companyOrDefault(raw.company),
      location: cleanWs(raw.location) || null,
      modality_raw: cleanWs(raw.portal_modality) || null,
      schedule_raw: cleanWs(raw.portal_schedule) || null,
      salary_text: cleanWs(raw.salary_raw) || null,
      description: typeof raw.description === 'string' ? raw.description.trim() : '',
      published_at: spanishDateToIso(raw.published_at),
    });
  }
  return { jobs, error: cleanWs(data.error) || null };
}

/** Ejecuta el worker; lo mata si supera `timeoutMs` o si se aborta el barrido. */
export function runWorker(
  portal: string,
  query: string,
  max: number,
  opts: { signal?: AbortSignal; timeoutMs?: number; log?: (l: string) => void } = {},
): Promise<string> {
  const script = workerScriptPath();
  if (!existsSync(script)) return Promise.reject(new Error(`no se encontró el worker en ${script}`));
  const args = [script, '--portal', portal, '--query', query, '--max', String(max)];
  const tryAt = (i: number): Promise<string> =>
    spawnWorker(portal, pythonCandidates()[i], args, opts).catch((e: Error & { notFound?: boolean }) => {
      if (e.notFound && i + 1 < pythonCandidates().length) return tryAt(i + 1);
      throw e;
    });
  return tryAt(0);
}

function spawnWorker(
  portal: string,
  [cmd, pre]: [string, string[]],
  args: string[],
  opts: { signal?: AbortSignal; timeoutMs?: number; log?: (l: string) => void },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...pre, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const kill = (why: string) => {
      child.kill();
      finish(() => reject(new Error(why)));
    };
    const timeoutMs = opts.timeoutMs ?? WORKER_TIMEOUT_MS;
    const timer = setTimeout(() => kill(`el worker superó ${Math.round(timeoutMs / 1000)} s y se detuvo`), timeoutMs);
    const onAbort = () => kill('barrido cancelado');
    if (opts.signal?.aborted) return onAbort();
    opts.signal?.addEventListener('abort', onAbort);
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      err += d;
      for (const l of d.split(/\r?\n/)) if (l.trim()) opts.log?.(`[${portal}/worker] ${l.trim()}`);
    });
    child.on('error', (e: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          Object.assign(new Error(`no se pudo iniciar Python (${cmd}): ${e.message}; define CLJR_PYTHON`), {
            notFound: e.code === 'ENOENT',
          }),
        ),
      ),
    );
    child.on('close', (code) =>
      finish(() => {
        if (out.trim()) resolve(out);
        else reject(new Error(`el worker terminó con código ${code}: ${err.trim().split(/\r?\n/).pop() ?? ''}`));
      }),
    );
  });
}

function workerPortal(id: string, display_name: string, homepage: string): Portal {
  return {
    id,
    group: 1,
    display_name,
    needs_browser: true,
    homepage,
    terms: 'Requiere Python + Playwright (worker/pw_worker.py); el portal puede bloquear navegadores automatizados.',
    scrape(req: ScrapeRequest) {
      return runKeywords({
        portal: id,
        req,
        async list(kw) {
          const res = parseWorkerOutput(id, await runWorker(id, kw, req.maxPerKeyword, req));
          if (res.jobs.length === 0 && res.error) throw new Error(res.error);
          if (res.error) req.log?.(`[${id}] aviso del worker: ${res.error}`);
          return res.jobs;
        },
      });
    },
  };
}

export const laborumPortal = workerPortal('laborum', 'Laborum', 'https://www.laborum.cl');
export const bumeranPortal = workerPortal('bumeran', 'Bumeran (API Laborum)', 'https://www.laborum.cl');
export const indeedPortal = workerPortal('indeed', 'Indeed Chile', 'https://cl.indeed.com');
