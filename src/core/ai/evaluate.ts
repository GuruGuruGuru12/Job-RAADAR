//! Evaluación de una oferta con un proveedor de IA real (un chat JSON + verificación de evidencia).

import type { Job, JobEvaluation, SearchFilters } from '../types.ts';
import type { LlmClient } from '../providers/types.ts';
import { evaluationPrompt, groundEvidence, parseEvaluation } from './prompts.ts';

export interface EvalOutcome {
  evaluation: JobEvaluation;
  model: string;
}

export async function evaluateJob(
  client: LlmClient,
  job: Pick<Job, 'title' | 'company' | 'location' | 'modality_raw' | 'salary_text' | 'tags' | 'description' | 'portal'>,
  filters: SearchFilters,
  signal?: AbortSignal,
): Promise<EvalOutcome> {
  const { system, user } = evaluationPrompt(job as Job, filters);
  const res = await client.chat(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { json: true, temperature: 0, maxTokens: 900, signal },
  );
  const parsed = parseEvaluation(res.text);
  return { evaluation: groundEvidence(parsed, job), model: res.model || client.model };
}
