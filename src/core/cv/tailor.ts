//! Adaptación de un CV a una oferta concreta (IA real o simulada).

import type { CvProfileData, CvProposalData, Job } from '../types.ts';
import type { LlmClient } from '../providers/types.ts';
import { parseProposal, tailoringPrompt } from '../ai/prompts.ts';
import { mockTailor } from '../ai/mock.ts';

export interface TailorOutcome {
  proposal: CvProposalData;
  model: string;
}

export async function tailorCv(
  client: LlmClient,
  base: CvProfileData,
  job: Pick<Job, 'title' | 'company' | 'description'>,
  signal?: AbortSignal,
): Promise<TailorOutcome> {
  const { system, user } = tailoringPrompt(base, job as Job);
  const res = await client.chat(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { json: true, temperature: 0.2, maxTokens: 2500, timeoutMs: 120_000, signal },
  );
  return { proposal: parseProposal(res.text, base), model: res.model || client.model };
}

export function mockTailorOutcome(base: CvProfileData, job: Pick<Job, 'title' | 'company'>): TailorOutcome {
  return { proposal: mockTailor(base, job), model: 'mock' };
}
