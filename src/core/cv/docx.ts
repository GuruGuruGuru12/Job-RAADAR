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
  TextRun,
} from 'docx';
import mammoth from 'mammoth';
import type { CvProfileData, CvProposalData } from '../types.ts';
import { emptyCvProfileData } from '../types.ts';
import { parseCvText } from './text.ts';
import { applyProposal } from './merge.ts';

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

/** Construye el documento Word del CV. Si se pasa la propuesta, se usa la versión adaptada. */
export function buildCvDocument(base: CvProfileData, proposal?: CvProposalData | null): Document {
  const d = proposal ? applyProposal(base, proposal) : base;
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
): Promise<string> {
  const doc = buildCvDocument(base, proposal);
  const buffer = await Packer.toBuffer(doc);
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
  if (d.skills.length > 0) lines.push('## Habilidades', d.skills.join(' · '), '');
  if (d.education.length > 0) {
    lines.push('## Educación');
    for (const ed of d.education) lines.push(`- ${[ed.title, ed.institution].filter(Boolean).join(' — ')}${ed.period ? ` (${ed.period})` : ''}`);
    lines.push('');
  }
  await writeFile(outPath, lines.join('\n'), 'utf8');
  return outPath;
}

export { emptyCvProfileData };
