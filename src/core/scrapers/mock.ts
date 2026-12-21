//! Avisos de ejemplo locales para `--mock-scrape` y pruebas (no consulta la red).

import { matchesAnyKeyword } from '../keywords.ts';
import type { RawJob } from '../types.ts';
import { fold } from '../util.ts';
import type { ScrapeRequest } from './types.ts';

interface MockSpec {
  id: string;
  title: string;
  company: string;
  location: string;
  modality: string;
  salary: string;
  tags: string[];
  daysAgo: number;
  description: string;
}

const SPECS: MockSpec[] = [
  {
    id: 'mock-1',
    title: 'Desarrollador Backend Rust (100% remoto)',
    company: 'Andes Fintech',
    location: 'Remoto · Chile',
    modality: 'Remoto',
    salary: '$2.800.000 – $3.500.000',
    tags: ['rust', 'backend', 'postgresql', 'apis'],
    daysAgo: 0,
    description:
      'Buscamos desarrollador backend con experiencia en Rust y PostgreSQL para construir APIs de pagos. Modalidad 100% remoto, teletrabajo desde cualquier lugar de Chile. Ofrecemos seguro de salud complementario y presupuesto anual de capacitación.',
  },
  {
    id: 'mock-2',
    title: 'Programador Full-Stack JavaScript',
    company: 'Retail Norte',
    location: 'Providencia, Santiago',
    modality: 'Híbrido',
    salary: '$1.900.000 – $2.300.000',
    tags: ['javascript', 'node', 'react', 'fullstack'],
    daysAgo: 1,
    description:
      'Programador full-stack para el equipo de e-commerce. Esquema híbrido: 3 días de teletrabajo y 2 días presenciales en oficina en Providencia. Stack Node.js, React y SQL Server.',
  },
  {
    id: 'mock-3',
    title: 'Analista Programador Python',
    company: 'Salud Digital SpA',
    location: 'Santiago',
    modality: 'Remoto',
    salary: '$2.100.000',
    tags: ['python', 'django', 'sql'],
    daysAgo: 2,
    description:
      'Analista programador Python para integrar sistemas clínicos. El aviso indica modalidad remota, pero se requiere disponibilidad para asistir dos veces por semana a la oficina en Santiago por reuniones de equipo.',
  },
  {
    id: 'mock-4',
    title: 'Desarrollador Frontend React',
    company: 'Consultora Sur',
    location: 'Concepción',
    modality: 'Presencial',
    salary: '$1.500.000',
    tags: ['react', 'typescript', 'frontend'],
    daysAgo: 2,
    description:
      'Desarrollador frontend React y TypeScript para proyectos bancarios. Trabajo presencial en oficina en Concepción, jornada completa de lunes a viernes.',
  },
  {
    id: 'mock-5',
    title: 'Ingeniero de Software (teletrabajo)',
    company: 'Global Payments LatAm',
    location: 'Remoto · LatAm',
    modality: 'Remoto',
    salary: 'USD 4.000 – 5.000 mensuales',
    tags: ['go', 'kubernetes', 'microservicios'],
    daysAgo: 3,
    description:
      'Ingeniero de software para el equipo de plataforma. Full remote: trabajamos 100% remoto, con encuentros opcionales una vez al año. Inglés intermedio requerido. Stack Go, Kubernetes y Kafka.',
  },
  {
    id: 'mock-6',
    title: 'Programador Java Senior',
    company: 'Banco Andino',
    location: 'Las Condes, Santiago',
    modality: 'Híbrido',
    salary: '$3.200.000 – $3.800.000',
    tags: ['java', 'spring', 'oracle'],
    daysAgo: 4,
    description:
      'Programador Java senior con Spring Boot para la plataforma de créditos. Modalidad híbrida con 2 días remotos y 3 días presenciales en Las Condes. Experiencia mínima de 5 años.',
  },
  {
    id: 'mock-7',
    title: 'Desarrollador iOS (remoto)',
    company: 'Viajes Austral',
    location: 'Remoto · Chile',
    modality: 'Remoto',
    salary: '$2.400.000',
    tags: ['swift', 'ios', 'mobile'],
    daysAgo: 5,
    description:
      'Desarrollador iOS con Swift para la app de reservas. 100% remoto, con una reunión trimestral presencial en Santiago (gastos pagados). Jornada flexible y viernes libre de reuniones.',
  },
  {
    id: 'mock-8',
    title: 'Soporte técnico con automatización en Python',
    company: 'Call Center Tech',
    location: 'Santiago Centro',
    modality: 'Presencial',
    salary: '$650.000',
    tags: ['soporte', 'python', 'automatización'],
    daysAgo: 6,
    description:
      'Soporte técnico de primer nivel y automatización de reportes con Python. Trabajo presencial en Santiago Centro, turnos rotativos. Sueldo líquido $650.000 más bonos por desempeño.',
  },
];

/** Genera los avisos de ejemplo; `nowMs` permite fijar la fecha en pruebas. */
export function sampleJobs(nowMs: number = Date.now()): RawJob[] {
  return SPECS.map((s) => ({
    portal: 'mock',
    external_id: s.id,
    url: `https://example.invalid/empleos/${s.id}`,
    title: s.title,
    company: s.company,
    location: s.location,
    modality_raw: s.modality,
    salary_text: s.salary,
    description: s.description,
    tags: s.tags,
    published_at: new Date(nowMs - s.daysAgo * 86_400_000).toISOString(),
  }));
}

/** Sustituto local del barrido de portales: mismos avisos, filtrados por palabra clave. */
export async function scrapeMock(req: ScrapeRequest): Promise<{ jobs: RawJob[]; errors: string[] }> {
  const all = sampleJobs();
  const jobs: RawJob[] = [];
  const perKeyword = new Map<string, number>();
  for (const job of all) {
    const hay = fold([job.title, job.description ?? '', (job.tags ?? []).join(' ')].join('\n'));
    if (!matchesAnyKeyword(hay, req.keywords)) continue;
    let counted = false;
    for (const kw of req.keywords) {
      if (!matchesAnyKeyword(hay, [kw])) continue;
      const n = perKeyword.get(kw) ?? 0;
      if (n >= req.maxPerKeyword) continue;
      perKeyword.set(kw, n + 1);
      counted = true;
    }
    if (counted) jobs.push({ ...job });
  }
  req.log?.(`[mock-scrape] ${jobs.length} avisos de ejemplo`);
  return { jobs, errors: [] };
}
