//! Importación (.docx, .txt, .md) y exportación (.docx) de CV.

import { readFile, writeFile } from 'node:fs/promises';
import { extname } from 'node:path';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Tab,
  TabStopType,
  TextRun,
} from 'docx';
import mammoth from 'mammoth';
import type { CvExperience, CvProfileData, CvProposalData, CvTemplate } from '../types.ts';
import { emptyCvProfileData } from '../types.ts';
import { parseCvText } from './text.ts';
import { applyProposal } from './merge.ts';
import { exportHarvardTemplateBuffer } from './harvardTemplate.ts';

/** Lee un CV en .docx (vía mammoth), .txt o .md y lo estructura. */
export async function importCvFile(filePath: string): Promise<CvProfileData> {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.docx') {
    const buffer = await readFile(filePath);
    const res = await mammoth.extractRawText({ buffer });
    return parseCvText(res.value ?? '');
  }
  if (ext === '.txt' || ext === '.md' || ext === '.markdown') {
    return parseCvText(await readFile(filePath, 'utf8'));
  }
  if (ext === '.doc') {
    throw new Error('El formato .doc antiguo no se puede leer. Ábrelo en Word/Writer y guárdalo como .docx.');
  }
  throw new Error(`Formato no soportado: «${ext || 'sin extensión'}». Usa .docx, .txt o .md.`);
}

function contactLine(d: CvProfileData): string {
  return [d.email, d.phone, d.location, ...d.links].filter((s) => s && s.trim()).join('  ·  ');
}


// Carta con márgenes de 0,7" (en twips: 1" = 1440).
const LETTER = { width: 12240, height: 15840 };
const H_MARGIN = 1008;
const RIGHT_TAB = LETTER.width - 2 * H_MARGIN;
const HV = { font: 'Times New Roman', size: 21 }; // 10,5 pt

/** Línea «izquierda ........ derecha» (organización/ciudad o cargo/fechas). */
function splitLine(left: string, right: string, leftStyle: { bold?: boolean; italics?: boolean }, before = 0): Paragraph {
  return new Paragraph({
    tabStops: [{ type: TabStopType.RIGHT, position: RIGHT_TAB }],
    spacing: { before, after: 0 },
    keepNext: true,
    children: [
      new TextRun({ text: left, ...leftStyle }),
      ...(right ? [new TextRun({ children: [new Tab(), right], italics: leftStyle.italics })] : []),
    ],
  });
}

function harvardHeading(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 200, after: 80 },
    keepNext: true,
    border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '000000', space: 1 } },
    children: [new TextRun({ text: text.toUpperCase(), bold: true })],
  });
}

function harvardBullets(bullets: string[]): Paragraph[] {
  return bullets.map(
    (b) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 0 }, children: [new TextRun(b)] }),
  );
}

/** Plantilla Harvard (Office of Career Services): nombre centrado, secciones con línea, fechas a la derecha. */
export function buildHarvardDocument(d: CvProfileData): Document {
  const children: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      children: [new TextRun({ text: (d.full_name || 'Nombre Apellido').toUpperCase(), bold: true, size: 28 })],
    }),
  ];
  const contact = [d.location, d.email, d.phone, ...d.links].filter((s) => s && s.trim()).join(' • ');
  if (contact) children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun(contact)] }));

  if (d.summary.trim()) {
    children.push(harvardHeading('Perfil'));
    children.push(new Paragraph({ alignment: AlignmentType.JUSTIFIED, children: [new TextRun(d.summary.trim())] }));
  }
  if (d.education.length > 0) {
    children.push(harvardHeading('Educación'));
    d.education.forEach((ed, i) => {
      children.push(splitLine(ed.institution || ed.title, ed.location ?? '', { bold: true }, i ? 120 : 0));
      if (ed.institution && ed.title) children.push(splitLine(ed.title, ed.period, { italics: true }));
      else if (ed.period) children.push(splitLine('', ed.period, { italics: true }));
    });
  }
  const entries = (title: string, list: CvExperience[] | undefined) => {
    if (!list?.length) return;
    children.push(harvardHeading(title));
    list.forEach((e, i) => {
      children.push(splitLine(e.company || e.role || 'Organización', e.location ?? '', { bold: true }, i ? 120 : 0));
      if (e.company && e.role) children.push(splitLine(e.role, e.period, { italics: true }));
      else if (e.period) children.push(splitLine('', e.period, { italics: true }));
      children.push(...harvardBullets(e.bullets));
    });
  };
  entries('Experiencia', d.experience);
  entries('Liderazgo y actividades', d.activities);

  const extra: [string, string[] | undefined][] = [
    ['Habilidades', d.skills],
    ['Idiomas', d.languages],
  ];
  if (extra.some(([, v]) => v?.length)) {
    children.push(harvardHeading(d.languages?.length ? 'Habilidades e idiomas' : 'Habilidades'));
    for (const [label, v] of extra) {
      if (!v?.length) continue;
      children.push(
        new Paragraph({ children: [new TextRun({ text: `${label}: `, bold: true }), new TextRun(v.join(', '))] }),
      );
    }
  }

  return new Document({
    creator: 'cl-job-radar',
    title: `CV ${d.full_name}`.trim(),
    styles: { default: { document: { run: HV, paragraph: { spacing: { line: 240 } } } } },
    sections: [
      {
        properties: {
          page: {
            size: LETTER,
            margin: { top: H_MARGIN, bottom: H_MARGIN, left: H_MARGIN, right: H_MARGIN },
          },
        },
        children,
      },
    ],
  });
}

/**
 * Construye el documento Word del CV. Si se pasa la propuesta, se usa la versión adaptada.
 * La plantilla por defecto es Harvard.
 */
export function buildCvDocument(
  base: CvProfileData,
  proposal?: CvProposalData | null,
  template: Exclude<CvTemplate, 'harvard2025'> = 'harvard',
): Document {
  const d = proposal ? applyProposal(base, proposal) : base;
  if (template === 'harvard') return buildHarvardDocument(d);
  const children: Paragraph[] = [];

  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 60 },
      children: [new TextRun({ text: d.full_name || 'Nombre Apellido', bold: true, size: 40, color: '102A36' })],
    }),
  );
  if (d.headline) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 60 },
        children: [new TextRun({ text: d.headline, size: 24, color: '2E4A57' })],
      }),
    );
  }
  const contact = contactLine(d);
  if (contact) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '0F7C86', space: 6 } },
        spacing: { after: 200 },
        children: [new TextRun({ text: contact, size: 19, color: '4A5A63' })],
      }),
    );
  }

  const heading = (text: string) =>
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 220, after: 90 },
      children: [new TextRun({ text, bold: true, size: 25, color: '0B5E68' })],
    });

  if (d.summary.trim()) {
    children.push(heading('Resumen profesional'));
    children.push(new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: d.summary.trim(), size: 21 })] }));
  }

  if (d.experience.length > 0) {
    children.push(heading('Experiencia'));
    for (const e of d.experience) {
      const title = [e.role, e.company].filter(Boolean).join(' — ');
      children.push(
        new Paragraph({
          spacing: { before: 120, after: 20 },
          children: [
            new TextRun({ text: title || 'Puesto', bold: true, size: 22 }),
            ...(e.period ? [new TextRun({ text: `   ${e.period}`, size: 19, color: '5B6B73' })] : []),
          ],
        }),
      );
      for (const b of e.bullets) {
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            spacing: { after: 30 },
            children: [new TextRun({ text: b, size: 21 })],
          }),
        );
      }
    }
  }

  if (d.skills.length > 0) {
    children.push(heading('Habilidades'));
    children.push(new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: d.skills.join('  ·  '), size: 21 })] }));
  }

  if (d.education.length > 0) {
    children.push(heading('Educación'));
    for (const ed of d.education) {
      const text = [ed.title, ed.institution].filter(Boolean).join(' — ');
      children.push(
        new Paragraph({
          spacing: { after: 40 },
          children: [
            new TextRun({ text: text || 'Título', size: 21 }),
            ...(ed.period ? [new TextRun({ text: `   ${ed.period}`, size: 19, color: '5B6B73' })] : []),
          ],
        }),
      );
    }
  }

  if (children.length === 0) {
    children.push(new Paragraph({ children: [new TextRun({ text: 'CV vacío', size: 21 })] }));
  }

  return new Document({
    creator: 'cl-job-radar',
    title: `CV ${d.full_name}`.trim(),
    styles: {
      default: {
        document: { run: { font: 'Calibri', size: 21, color: '1C2A31' }, paragraph: { spacing: { line: 276 } } },
      },
    },
    sections: [{ properties: { page: { margin: { top: 720, bottom: 720, left: 900, right: 900 } } }, children }],
  });
}

/** Exporta el CV a .docx y devuelve la ruta escrita. */
export async function exportCvDocx(
  base: CvProfileData,
  outPath: string,
  proposal?: CvProposalData | null,
  template: CvTemplate = 'harvard2025',
): Promise<string> {
  const buffer =
    template === 'harvard2025'
      ? exportHarvardTemplateBuffer(proposal ? applyProposal(base, proposal) : base)
      : await Packer.toBuffer(buildCvDocument(base, proposal, template));
  await writeFile(outPath, buffer);
  return outPath;
}

/** Exporta el CV a texto plano (Markdown sencillo). */
export async function exportCvText(
  base: CvProfileData,
  outPath: string,
  proposal?: CvProposalData | null,
): Promise<string> {
  const d = proposal ? applyProposal(base, proposal) : base;
  const lines: string[] = [`# ${d.full_name}`, d.headline, contactLine(d), ''];
  if (d.summary.trim()) lines.push('## Resumen profesional', d.summary.trim(), '');
  if (d.experience.length > 0) {
    lines.push('## Experiencia');
    for (const e of d.experience) {
      lines.push(`### ${[e.role, e.company].filter(Boolean).join(' — ')}${e.period ? ` (${e.period})` : ''}`);
      for (const b of e.bullets) lines.push(`- ${b}`);
      lines.push('');
    }
  }
  if (d.activities?.length) {
    lines.push('## Liderazgo y actividades');
    for (const e of d.activities) {
      lines.push(`### ${[e.role, e.company].filter(Boolean).join(' — ')}${e.period ? ` (${e.period})` : ''}`);
      for (const b of e.bullets) lines.push(`- ${b}`);
      lines.push('');
    }
  }
  if (d.skills.length > 0) lines.push('## Habilidades', d.skills.join(' · '), '');
  if (d.languages?.length) lines.push('## Idiomas', d.languages.join(' · '), '');
  if (d.education.length > 0) {
    lines.push('## Educación');
    for (const ed of d.education) lines.push(`- ${[ed.title, ed.institution].filter(Boolean).join(' — ')}${ed.period ? ` (${ed.period})` : ''}`);
    lines.push('');
  }
  await writeFile(outPath, lines.join('\n'), 'utf8');
  return outPath;
}

export { emptyCvProfileData };
