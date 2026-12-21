//! Rellena la plantilla oficial de Harvard (assets/cv/2025-template_bullet.docx)
//! conservando sus estilos, viñetas, márgenes y la línea bajo el nombre.
//! Se toman como modelo los párrafos de ejemplo de la plantilla y se repiten por entrada.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { CvExperience, CvProfileData } from '../types.ts';

export const HARVARD_TEMPLATE_FILE = '2025-template_bullet.docx';

/** Ruta de la plantilla en desarrollo (assets/cv) o empaquetada (resources/cv). */
export function harvardTemplatePath(): string {
  const here = typeof __dirname === 'string' ? __dirname : process.cwd();
  const res = (process as { resourcesPath?: string }).resourcesPath;
  const candidates = [
    ...(res ? [path.join(res, 'cv', HARVARD_TEMPLATE_FILE)] : []),
    path.join(process.cwd(), 'assets', 'cv', HARVARD_TEMPLATE_FILE),
    path.resolve(here, '..', '..', 'assets', 'cv', HARVARD_TEMPLATE_FILE),
    path.resolve(here, '..', '..', '..', 'assets', 'cv', HARVARD_TEMPLATE_FILE),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[candidates.length - 3];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textOf = (p: string) => (p.match(/<w:t(?: [^>]*)?>[^<]*/g) ?? []).map((t) => t.replace(/^<w:t[^>]*>/, '')).join('');

const RPR = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>';
const run = (text: string, bold = false) =>
  text ? `<w:r><w:rPr>${RPR}${bold ? '<w:b/><w:bCs/>' : ''}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>` : '';
const TAB = `<w:r><w:rPr>${RPR}</w:rPr><w:tab/></w:r>`;

export function fillHarvardTemplate(d: CvProfileData, template: Uint8Array): Uint8Array {
  const files = unzipSync(template);
  const xml = strFromU8(files['word/document.xml']);
  const bodyStart = xml.indexOf('<w:body>') + '<w:body>'.length;
  const bodyEnd = xml.lastIndexOf('</w:body>');
  const paras = xml.slice(bodyStart, bodyEnd).match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
  const find = (needle: string | RegExp) => {
    const i = paras.findIndex((p) => (typeof needle === 'string' ? textOf(p).includes(needle) : needle.test(p)));
    if (i < 0) throw new Error(`la plantilla Harvard no tiene el párrafo de ejemplo «${String(needle)}»`);
    return i;
  };
  // La primera sección tiene los márgenes de la cabecera (0,5" arriba); se usa para todo el CV.
  const sectPr = xml.match(/<w:sectPr[ >][\s\S]*?<\/w:sectPr>/)?.[0] ?? '';
  const textWidth = (() => {
    const w = Number(/<w:pgSz w:w="(\d+)"/.exec(sectPr)?.[1] ?? 12240);
    const l = Number(/w:left="(\d+)"/.exec(sectPr)?.[1] ?? 605);
    const r = Number(/w:right="(\d+)"/.exec(sectPr)?.[1] ?? 605);
    return w - l - r - 10;
  })();
  /** pPr del párrafo modelo, sin saltos de sección y con tabulación derecha al margen. */
  const pPr = (p: string, rightTab = false) => {
    let pr = (p.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? '<w:pPr></w:pPr>').replace(/<w:sectPr[ >][\s\S]*?<\/w:sectPr>/, '');
    pr = pr.replace(/<w:tabs>[\s\S]*?<\/w:tabs>/, '');
    if (rightTab) pr = pr.replace('<w:pPr>', `<w:pPr><w:tabs><w:tab w:val="right" w:pos="${textWidth}"/></w:tabs>`);
    return pr.replace(/<w:jc w:val="center"\/>/, '');
  };
  const iName = find('Firstname');
  const iContact = find('youremail');
  const heading = paras[find('Education')].match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? '';
  const orgPr = pPr(paras[find('Harvard University')], true);
  const subPr = pPr(paras[find('Position Title')], true).replace(/w:left="\d+"/, 'w:left="119"');
  const bulletPr = pPr(paras[find(/<w:numPr>/)]).replace(/ w:right="\d+"/, '');
  const bodyPr = pPr(paras[find('Technical:')]);
  const spacer = paras[find(/<w:sz w:val="23"\/>[\s\S]*<\/w:pPr><\/w:p>$/)];

  const out: string[] = [];
  // Cabecera: se conservan los párrafos de la plantilla (incluida la línea bajo el nombre).
  for (let i = 0; i < iContact; i++) {
    if (i !== iName) out.push(paras[i].replace(/<w:sectPr[ >][\s\S]*?<\/w:sectPr>/, ''));
    else out.push(`<w:p>${paras[i].match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? ''}${run(d.full_name || 'Nombre Apellido', true)}</w:p>`);
  }
  const contact = [d.location, d.email, d.phone, ...(d.links ?? [])].filter(Boolean).join(' • ');
  out.push(`<w:p>${paras[iContact].match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? ''}${run(contact)}</w:p>`);

  const section = (title: string) => out.push(spacer, `<w:p>${heading}${run(title)}</w:p>`);
  const line = (pr: string, left: string, right: string, boldLeft = true) =>
    out.push(`<w:p>${pr}${run(left, boldLeft)}${right ? TAB + run(right) : ''}</w:p>`);
  const entries = (title: string, list: CvExperience[]) => {
    if (list.length === 0) return;
    section(title);
    list.forEach((e, i) => {
      if (i > 0) out.push(spacer);
      line(orgPr, e.company, e.location ?? '');
      line(subPr, e.role, e.period);
      for (const b of e.bullets) out.push(`<w:p>${bulletPr}${run(b)}</w:p>`);
    });
  };

  if (d.summary.trim()) {
    section('Perfil');
    out.push(`<w:p>${bodyPr.replace('<w:pPr>', '<w:pPr><w:jc w:val="both"/>')}${run(d.summary.trim())}</w:p>`);
  }
  if (d.education.length) {
    section('Educación');
    d.education.forEach((ed, i) => {
      if (i > 0) out.push(spacer);
      line(orgPr, ed.institution, ed.location ?? '');
      line(subPr, ed.title, ed.period, false);
    });
  }
  entries('Experiencia', d.experience);
  entries('Liderazgo y actividades', d.activities ?? []);
  const langs = d.languages ?? [];
  if (d.skills.length || langs.length) {
    section(langs.length ? 'Habilidades e idiomas' : 'Habilidades');
    if (d.skills.length) out.push(`<w:p>${bodyPr}${run('Técnicas: ', true)}${run(d.skills.join(', '))}</w:p>`);
    if (langs.length) out.push(`<w:p>${bodyPr}${run('Idiomas: ', true)}${run(langs.join(', '))}</w:p>`);
  }

  files['word/document.xml'] = strToU8(xml.slice(0, bodyStart) + out.join('') + sectPr + xml.slice(bodyEnd));
  return zipSync(files);
}

export function exportHarvardTemplateBuffer(d: CvProfileData, templatePath = harvardTemplatePath()): Uint8Array {
  if (!existsSync(templatePath)) throw new Error(`no se encontró la plantilla Harvard oficial en ${templatePath}`);
  return fillHarvardTemplate(d, readFileSync(templatePath));
}
