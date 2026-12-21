//! Contrato común de los clientes de proveedores de IA.

import type {
  AgentLead,
  AgentSearchRequest,
  ChatMessage,
  ChatOptions,
  ChatResult,
  WebResult,
  WebSearchRequest,
} from '../types.ts';
import type { FetchLike } from './http.ts';

export interface VerifyResult {
  ok: boolean;
  detail: string;
  latencyMs?: number;
  models?: string[];
}

export interface ClientDeps {
  fetchImpl?: FetchLike;
}

export interface LlmClient {
  readonly id: string;
  readonly label: string;
  /** Modelo efectivo (p. ej. "auto" si está vacío en un gateway). */
  readonly model: string;
  chat(messages: ChatMessage[], opts?: ChatOptions): Promise<ChatResult>;
  verify(): Promise<VerifyResult>;
  listModels?(): Promise<string[]>;
  /** Búsqueda web genérica que devuelve resultados crudos. */
  webSearch?(req: WebSearchRequest): Promise<WebResult[]>;
  /** Búsqueda web nativa: el proveedor busca en la web y devuelve leads ya extraídos. */
  searchLeads?(req: AgentSearchRequest): Promise<AgentLead[]>;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
