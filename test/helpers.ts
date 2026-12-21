//! Utilidades compartidas por las pruebas (no es un archivo de pruebas en sí).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FetchLike } from '../src/core/providers/http.ts';
import type { SafeCrypto } from '../src/main/secrets.ts';

/** Directorio temporal propio de una prueba; `cleanup()` lo borra al terminar. */
export function tempDir(prefix = 'cljr-test-'): { dir: string; file: (name: string) => string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    file: (name: string) => join(dir, name),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export interface FetchCall {
  url: string;
  init: RequestInit | undefined;
  /** Cuerpo JSON ya parseado (si lo había). */
  body: unknown;
}

export interface FakeFetch {
  fetchImpl: FetchLike;
  calls: FetchCall[];
}

/** `fetch` falso que registra cada llamada y responde con el manejador dado. */
export function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): FakeFetch {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    let body: unknown = undefined;
    if (typeof init?.body === 'string' && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, init, body });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

export function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

export function textResponse(text: string, status = 200): Response {
  return new Response(text, { status, headers: { 'Content-Type': 'text/plain' } });
}

/** Doble en memoria de `safeStorage` de Electron: prefija "enc:" para poder detectar el descifrado. */
export function fakeCrypto(opts: { available?: boolean; failEncrypt?: boolean; failDecrypt?: boolean } = {}): SafeCrypto {
  return {
    isEncryptionAvailable: () => opts.available !== false,
    encryptString: (plain: string) => {
      if (opts.failEncrypt) throw new Error('sin llavero');
      return Buffer.from('enc:' + plain, 'utf8');
    },
    decryptString: (buf: Buffer) => {
      if (opts.failDecrypt) throw new Error('no se pudo descifrar');
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('formato inválido');
      return s.slice(4);
    },
  };
}

/** Espera a que se cumpla una condición (sondeo corto) sin depender de tiempos fijos largos. */
export async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor: tiempo de espera agotado');
    await new Promise((r) => setTimeout(r, 5));
  }
}
