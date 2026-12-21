//! CV: extracción de texto, aplicación de propuestas, exportación (.txt/.docx) e importación.

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { buildCvDocument, exportCvDocx, exportCvText, importCvFile } from '../src/core/cv/docx.ts';
import { applyProposal, finalCvData } from '../src/core/cv/merge.ts';
import { detectSection, parseCvText } from '../src/core/cv/text.ts';
import type { CvProfileData, CvProposalData } from '../src/core/types.ts';
import { emptyCvProfileData } from '../src/core/types.ts';
import { unzipSync, strFromU8 } from 'fflate';
import { mockTailorOutcome } from '../src/core/cv/tailor.ts';
import { coerceCvData } from '../src/main/service.ts';
import { tempDir } from './helpers.ts';

const CV_TEXT = `Ana Pérez Soto
Desarrolladora Backend
Santiago, Chile
ana.perez@example.cl | +56 9 6123 4567 | https://github.com/anaperez | linkedin.com/in/anaperez

Resumen profesional
Desarrolladora backend con 5 años de experiencia en Rust y PostgreSQL.

Experiencia laboral
Desarrolladora Backend — Andes Fintech S.A. | mar 2022 - actualidad
- Diseñé APIs de pagos en Rust.
- Reduje la latencia en un 40%.
Ingeniera de Software en Beta SpA (2019 - 2022)
• Construí servicios en Python.

Habilidades
Rust, PostgreSQL, Docker; Python | Git
- Kafka

Educación
Ingeniería Civil en Computación — Universidad de Chile (2014 - 2019)`;

const BASE: CvProfileData = {
  full_name: 'Ana Pérez',
  headline: 'Desarrolladora Backend',
  email: 'ana@example.cl',
  phone: '+56 9 1234 5678',
  location: 'Santiago',
  links: ['https://github.com/anaperez'],
  summary: 'Resumen base',
  skills: ['Rust', 'SQL', 'Git'],
  experience: [
    { role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['b1', 'b2'] },
    { role: 'Sr', company: 'Beta', period: '2020 - 2022', bullets: ['c1'] },
  ],
  education: [{ title: 'Ingeniería Civil en Computación', institution: 'Universidad de Chile', period: '2014 - 2019' }],
};

const PROPOSAL: CvProposalData = {
  summary: 'Nuevo resumen',
  experience: [{ role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['b1 mejorado'] }],
  skills_order: ['Git', 'Rust', 'SQL'],
  keywords_added: [],
  gaps: [],
  notes: 'Prioriza Rust.',
};

describe('detectSection', () => {
  it('reconoce encabezados de sección con y sin tildes, mayúsculas o dos puntos', () => {
    const cases: [string, string | null][] = [
      ['Resumen', 'summary'],
      ['RESUMEN PROFESIONAL:', 'summary'],
      ['Perfil', 'summary'],
      ['Sobre mí', 'summary'],
      ['Objetivo profesional', 'summary'],
      ['## Experiencia', 'experience'],
      ['Experiencia laboral:', 'experience'],
      ['Experiencia Profesional', 'experience'],
      ['Skills:', 'skills'],
      ['HABILIDADES TÉCNICAS', 'skills'],
      ['Competencias', 'skills'],
      ['Stack', 'skills'],
      ['Educación', 'education'],
      ['Formación académica', 'education'],
      ['Datos personales', null],
      ['- Experiencia en ventas', null],
      ['', null],
      // Una línea realmente larga no es un encabezado de sección (aunque empiece con «Experiencia»).
      ['Experiencia en gestión de equipos de desarrollo de software y proyectos ágiles de gran escala', null],
    ];
    for (const [line, expected] of cases) assert.equal(detectSection(line), expected, `línea: «${line}»`);
  });
});

describe('parseCvText', () => {
  it('extrae contacto, resumen, experiencia, habilidades y educación de un CV de texto', () => {
    const cv = parseCvText(CV_TEXT);
    assert.equal(cv.raw_text, CV_TEXT);
    assert.equal(cv.full_name, 'Ana Pérez Soto');
    assert.equal(cv.headline, 'Desarrolladora Backend');
    assert.equal(cv.location, 'Santiago, Chile');
    assert.equal(cv.email, 'ana.perez@example.cl');
    assert.equal(cv.phone, '+56 9 6123 4567');
    assert.deepEqual(cv.links, ['https://github.com/anaperez', 'linkedin.com/in/anaperez']);

    assert.equal(cv.summary, 'Desarrolladora backend con 5 años de experiencia en Rust y PostgreSQL.');

    assert.equal(cv.experience.length, 2);
    assert.deepEqual(cv.experience[0], {
      role: 'Desarrolladora Backend',
      company: 'Andes Fintech S.A.',
      period: 'mar 2022 - actualidad',
      bullets: ['Diseñé APIs de pagos en Rust.', 'Reduje la latencia en un 40%.'],
    });
    assert.deepEqual(cv.experience[1], {
      role: 'Ingeniera de Software',
      company: 'Beta SpA',
      period: '2019 - 2022',
      bullets: ['Construí servicios en Python.'],
    });

    assert.deepEqual(cv.skills, ['Rust', 'PostgreSQL', 'Docker', 'Python', 'Git', 'Kafka']);

    assert.deepEqual(cv.education, [
      { title: 'Ingeniería Civil en Computación', institution: 'Universidad de Chile', period: '2014 - 2019' },
    ]);
  });

  it('devuelve una estructura vacía para un texto vacío y no falla con contenido irregular', () => {
    const vacio = parseCvText('');
    assert.equal(vacio.full_name, '');
    assert.equal(vacio.email, '');
    assert.deepEqual(vacio.skills, []);
    assert.deepEqual(vacio.experience, []);
    assert.deepEqual(vacio.education, []);
    assert.equal(vacio.summary, '');
    // Mismos campos que la estructura vacía canónica.
    assert.deepEqual(Object.keys(vacio).sort(), [...Object.keys(emptyCvProfileData()), 'raw_text'].sort());

    const raro = parseCvText('Solo una línea\n\n\nHabilidades\n\nExperiencia\n- viñeta suelta sin puesto');
    assert.equal(raro.full_name, 'Solo una línea');
    assert.deepEqual(raro.skills, []);
    assert.equal(raro.experience.length, 1);
    assert.deepEqual(raro.experience[0].bullets, ['viñeta suelta sin puesto']);
  });

  it('no confunde una viñeta que empieza con «Resumen» con un encabezado de sección', () => {
    const cv = parseCvText('Dev\n\nExperiencia\nDev — ACME (2020 - 2021)\n- Resumen de logros del equipo\n- Otra cosa');
    assert.equal(cv.experience.length, 1);
    assert.equal(cv.experience[0].company, 'ACME');
    assert.equal(cv.experience[0].period, '2020 - 2021');
    assert.deepEqual(cv.experience[0].bullets, ['Resumen de logros del equipo', 'Otra cosa']);
    assert.equal(cv.summary, '');
  });

  it('separa cargo y empresa con distintos separadores y deduplica habilidades repetidas', () => {
    const cv = parseCvText(
      [
        'Dev',
        'Experiencia',
        'Backend Developer | Globex (ene 2021 - dic 2022)',
        '- APIs',
        'Analista en Initech - 2018 a 2020',
        '- Reportes',
        'Soporte @ Umbrella Corp, 2017 - 2018',
        '- Tickets',
        'Habilidades: Rust, Rust, Go',
      ].join('\n'),
    );
    assert.deepEqual(
      cv.experience.map((e) => [e.role, e.company, e.period]),
      [
        ['Backend Developer', 'Globex', 'ene 2021 - dic 2022'],
        ['Analista', 'Initech', '2018 a 2020'],
        ['Soporte', 'Umbrella Corp', '2017 - 2018'],
      ],
    );
    assert.deepEqual(cv.experience.map((e) => e.bullets), [['APIs'], ['Reportes'], ['Tickets']]);
    // La línea «Habilidades: Rust, Rust, Go» contiene «:» y contenido: no es un encabezado de sección.
    assert.deepEqual(cv.skills, []);
  });

  it('reconoce educación con separador de coma y período entre paréntesis', () => {
    const cv = parseCvText('Dev\n\nEducación\n- Analista Programador, Duoc UC (2016 - 2018)\n- Bachillerato | Liceo 1 (2015)');
    assert.deepEqual(cv.education, [
      { title: 'Analista Programador', institution: 'Duoc UC', period: '2016 - 2018' },
      // El año suelto entre paréntesis se interpreta como período.
      { title: 'Bachillerato', institution: 'Liceo 1', period: '2015' },
    ]);
  });
});

describe('applyProposal', () => {
  it('usa el resumen y las viñetas de la propuesta, pero conserva cargo, empresa y período del CV base', () => {
    const p: CvProposalData = {
      ...PROPOSAL,
      experience: [
        // El modelo intenta reescribir cargo/empresa/período: se ignora.
        { role: 'CTO', company: 'Empresa Inventada', period: '1999 - 2026', bullets: ['b1 mejorado', 'b2 mejorado'] },
        // Sin viñetas: se conservan las del CV base.
        { role: 'Sr', company: 'Beta', period: '2020 - 2022', bullets: [] },
        // Puesto extra que no existe en el CV base: se descarta.
        { role: 'Extra', company: 'Extra', period: '', bullets: ['no debe aparecer'] },
      ],
    };
    const out = applyProposal(BASE, p);
    assert.equal(out.summary, 'Nuevo resumen');
    assert.equal(out.experience.length, 2);
    assert.deepEqual(out.experience, [
      { role: 'Dev', company: 'ACME', period: '2022 - 2024', bullets: ['b1 mejorado', 'b2 mejorado'] },
      { role: 'Sr', company: 'Beta', period: '2020 - 2022', bullets: ['c1'] },
    ]);
    // Resto de campos intactos.
    assert.equal(out.full_name, 'Ana Pérez');
    assert.equal(out.email, 'ana@example.cl');
    assert.deepEqual(out.education, BASE.education);
    assert.deepEqual(out.links, BASE.links);
  });

  it('reordena habilidades existentes sin agregar nuevas ni duplicar, sin distinguir mayúsculas', () => {
    const out = applyProposal(BASE, { ...PROPOSAL, skills_order: ['git', 'Kubernetes', 'RUST', 'Git'] });
    assert.deepEqual(out.skills, ['Git', 'Rust', 'SQL']);
  });

  it('si la propuesta no trae resumen conserva el del CV base', () => {
    assert.equal(applyProposal(BASE, { ...PROPOSAL, summary: '   ' }).summary, 'Resumen base');
  });

  it('no muta el CV base ni comparte arreglos con él', () => {
    const baseSnapshot = JSON.stringify(BASE);
    const out = applyProposal(BASE, PROPOSAL);
    out.experience[0].bullets.push('mutado');
    out.skills.push('mutado');
    assert.equal(JSON.stringify(BASE), baseSnapshot);
    assert.notEqual(out.experience, BASE.experience);
    assert.notEqual(out.experience[1].bullets, BASE.experience[1].bullets);
  });

  it('finalCvData coincide con applyProposal', () => {
    assert.deepEqual(finalCvData(BASE, PROPOSAL), applyProposal(BASE, PROPOSAL));
  });
});

describe('exportación de CV', () => {
  it('exportCvText escribe Markdown sencillo con la versión adaptada si se pasa la propuesta', async () => {
    const tmp = tempDir();
    try {
      const outPath = await exportCvText(BASE, tmp.file('cv.txt'), PROPOSAL);
      const text = await readFile(outPath, 'utf8');
      const lines = text.split('\n');
      assert.equal(lines[0], '# Ana Pérez');
      assert.equal(lines[1], 'Desarrolladora Backend');
      assert.equal(lines[2], 'ana@example.cl  ·  +56 9 1234 5678  ·  Santiago  ·  https://github.com/anaperez');
      assert.ok(text.includes('## Resumen profesional\nNuevo resumen\n'));
      assert.ok(text.includes('## Experiencia'));
      assert.ok(text.includes('### Dev — ACME (2022 - 2024)\n- b1 mejorado\n- b2\n'));
      assert.ok(text.includes('### Sr — Beta (2020 - 2022)\n- c1\n'));
      assert.ok(text.includes('## Habilidades\nGit · Rust · SQL'));
      assert.ok(text.includes('## Educación'));
      assert.ok(text.includes('- Ingeniería Civil en Computación — Universidad de Chile (2014 - 2019)'));
      assert.ok(!text.includes('Prioriza Rust'), 'las notas internas de la IA no van al CV');

      // Sin propuesta usa el CV base tal cual.
      const basePath = await exportCvText(BASE, tmp.file('base.txt'));
      const baseText = await readFile(basePath, 'utf8');
      assert.ok(baseText.includes('## Resumen profesional\nResumen base\n'));
      assert.ok(baseText.includes('### Dev — ACME (2022 - 2024)\n- b1\n- b2\n'));
      assert.ok(baseText.includes('## Habilidades\nRust · SQL · Git'));
    } finally {
      tmp.cleanup();
    }
  });

  it('exportCvText omite secciones vacías', async () => {
    const tmp = tempDir();
    try {
      const minimal: CvProfileData = { ...emptyCvProfileData(), full_name: 'Solo Nombre' };
      const outPath = await exportCvText(minimal, tmp.file('min.txt'));
      const text = await readFile(outPath, 'utf8');
      assert.ok(text.startsWith('# Solo Nombre\n'));
      assert.ok(!text.includes('## '));
    } finally {
      tmp.cleanup();
    }
  });

  it('exportCvDocx genera un .docx que mammoth puede releer con el contenido adaptado', async () => {
    const tmp = tempDir();
    try {
      const outPath = await exportCvDocx(BASE, tmp.file('cv.docx'), PROPOSAL, 'moderna');
      const buf = await readFile(outPath);
      // Firma ZIP de un .docx.
      assert.equal(buf[0], 0x50);
      assert.equal(buf[1], 0x4b);

      const reimported = await importCvFile(outPath);
      assert.equal(reimported.full_name, 'Ana Pérez');
      assert.equal(reimported.email, 'ana@example.cl');
      assert.ok(reimported.summary.includes('Nuevo resumen'));
      assert.ok(reimported.summary.includes('Prioriza Rust') === false);
      assert.match(reimported.raw_text ?? '', /Dev — ACME/);
      assert.match(reimported.raw_text ?? '', /b1 mejorado/);
      assert.match(reimported.raw_text ?? '', /b2/);
      assert.match(reimported.raw_text ?? '', /Git/);
      assert.match(reimported.raw_text ?? '', /Universidad de Chile/);
      // El teléfono y los enlaces sobreviven al viaje de ida y vuelta.
      assert.ok(reimported.phone.replace(/\D/g, '').includes('56912345678'), `teléfono: ${reimported.phone}`);
      assert.ok(reimported.links.some((l) => l.includes('github.com/anaperez')));
    } finally {
      tmp.cleanup();
    }
  });

  it('buildCvDocument no falla con un CV vacío y exportCvDocx sin propuesta usa el CV base', async () => {
    const tmp = tempDir();
    try {
      assert.ok(buildCvDocument(emptyCvProfileData()));
      const outPath = await exportCvDocx(BASE, tmp.file('base.docx'));
      const text = (await importCvFile(outPath)).raw_text ?? '';
      assert.match(text, /Resumen base/);
      assert.match(text, /- b1|- b1|b1/);
      assert.ok(!text.includes('Nuevo resumen'));
    } finally {
      tmp.cleanup();
    }
  });
});

describe('importCvFile', () => {
  it('lee .txt y .md', async () => {
    const tmp = tempDir();
    try {
      const txt = tmp.file('mi-cv.txt');
      await writeFile(txt, 'Juan Soto\nDev\n\nResumen\nPersona enfocada en datos.', 'utf8');
      const a = await importCvFile(txt);
      assert.equal(a.full_name, 'Juan Soto');
      assert.equal(a.headline, 'Dev');
      assert.equal(a.summary, 'Persona enfocada en datos.');

      const md = tmp.file('cv.md');
      await writeFile(md, '# María Paz\n\n## Habilidades\nGo, Kubernetes', 'utf8');
      const b = await importCvFile(md);
      assert.equal(b.full_name, 'María Paz');
      assert.deepEqual(b.skills, ['Go', 'Kubernetes']);
    } finally {
      tmp.cleanup();
    }
  });

  it('explica con claridad los formatos no soportados', async () => {
    const tmp = tempDir();
    try {
      const doc = tmp.file('viejo.doc');
      await writeFile(doc, 'binario', 'utf8');
      await assert.rejects(() => importCvFile(doc), /formato \.doc antiguo.*\.docx/i);

      const pdf = tmp.file('cv.pdf');
      await writeFile(pdf, '%PDF-1.4', 'utf8');
      await assert.rejects(() => importCvFile(pdf), /Formato no soportado: «\.pdf»\. Usa \.docx, \.txt o \.md\./);

      const sinExt = tmp.file('cv');
      await writeFile(sinExt, 'texto', 'utf8');
      await assert.rejects(() => importCvFile(sinExt), /«sin extensión»/);
    } finally {
      tmp.cleanup();
    }
  });

  it('acepta la extensión en mayúsculas y falla si el archivo no existe', async () => {
    const tmp = tempDir();
    try {
      const md = tmp.file('CV.MD');
      await writeFile(md, 'Ana\n\nHabilidades\nRust', 'utf8');
      assert.deepEqual((await importCvFile(md)).skills, ['Rust']);

      await assert.rejects(() => importCvFile(tmp.file('no-existe.txt')), /ENOENT/);
    } finally {
      tmp.cleanup();
    }
  });
});

const HARVARD_CV: CvProfileData = {
  ...BASE,
  experience: [
    { role: 'Desarrolladora Backend', company: 'Andes Fintech', period: 'mar 2022 – actualidad', location: 'Santiago', bullets: ['Diseñé APIs de pagos.', 'Reduje la latencia 40%.'] },
  ],
  activities: [{ role: 'Mentora', company: 'Laboratoria', period: '2021 – 2023', bullets: ['Guié a 12 estudiantes.'] }],
  languages: ['Español (nativo)', 'Inglés (avanzado)'],
  education: [{ title: 'Ingeniería Civil en Computación', institution: 'Universidad de Chile', period: '2014 – 2019', location: 'Santiago' }],
};

function documentXml(buf: Uint8Array): string {
  return strFromU8(unzipSync(buf)['word/document.xml']);
}

describe('plantilla Harvard', () => {
  it('Harvard simple: secciones en orden, nombre en mayúsculas, Times New Roman y carta', async () => {
    const tmp = tempDir();
    try {
      const out = await exportCvDocx(HARVARD_CV, tmp.file('h.docx'), null, 'harvard');
      const text = (await importCvFile(out)).raw_text ?? '';
      const order = ['ANA PÉREZ', 'PERFIL', 'EDUCACIÓN', 'Universidad de Chile', 'Ingeniería Civil', 'EXPERIENCIA', 'Andes Fintech', 'Desarrolladora Backend', 'Diseñé APIs', 'LIDERAZGO Y ACTIVIDADES', 'Laboratoria', 'HABILIDADES E IDIOMAS', 'Habilidades:', 'Idiomas:'];
      let pos = -1;
      for (const t of order) {
        const at = text.indexOf(t, pos + 1);
        assert.ok(at > pos, `«${t}» fuera de orden o ausente`);
        pos = at;
      }
      assert.match(text, /Santiago • ana@example\.cl • \+56 9 1234 5678/);
      const xml = documentXml(await readFile(out));
      const styles = strFromU8(unzipSync(await readFile(out))['word/styles.xml']);
      assert.match(styles, /Times New Roman/);
      assert.match(xml, /w:pgSz w:w="12240" w:h="15840"/);
      assert.match(xml, /w:tab w:val="right"/); // fechas y ciudad alineadas a la derecha
      assert.match(xml, /<w:i\/>/); // cargo en cursiva
    } finally {
      tmp.cleanup();
    }
  });

  it('por defecto rellena la plantilla oficial de Harvard 2025 sin dejar textos de ejemplo', async () => {
    const tmp = tempDir();
    try {
      const out = await exportCvDocx(HARVARD_CV, tmp.file('oficial.docx'));
      const text = (await importCvFile(out)).raw_text ?? '';
      const order = ['Ana Pérez', 'Perfil', 'Educación', 'Universidad de Chile', 'Ingeniería Civil', 'Experiencia', 'Andes Fintech', 'Desarrolladora Backend', 'Diseñé APIs', 'Reduje la latencia', 'Liderazgo y actividades', 'Laboratoria', 'Mentora', 'Guié a 12', 'Habilidades e idiomas', 'Técnicas:', 'Idiomas:'];
      let pos = -1;
      for (const t of order) {
        const at = text.indexOf(t, pos + 1);
        assert.ok(at > pos, `«${t}» fuera de orden o ausente`);
        pos = at;
      }
      assert.match(text, /Santiago • ana@example\.cl • \+56 9 1234 5678/);
      for (const ph of ['Firstname', '[Note', 'Harvard University', 'Organization', 'Position Title', 'Study Abroad', 'High School', 'City, State', 'Month Year', 'youremail', 'Interests', 'Laboratory']) {
        assert.ok(!text.includes(ph), `queda el texto de ejemplo «${ph}»`);
      }
      const zip = unzipSync(await readFile(out));
      const xml = strFromU8(zip['word/document.xml']);
      assert.match(strFromU8(zip['word/styles.xml']), /Calibri/);
      assert.match(strFromU8(zip['word/numbering.xml']), /<w:num w:numId="1"/);
      assert.match(xml, /<v:line/, 'se conserva la línea bajo el nombre');
      assert.match(xml, /w:tab w:val="right"/);
      assert.equal((xml.match(/<w:numPr>/g) ?? []).length, 3, 'una viñeta por logro');
      assert.equal((xml.match(/<w:sectPr[ >]/g) ?? []).length, 1);
    } finally {
      tmp.cleanup();
    }
  });

  it('se puede elegir la plantilla moderna y un CV vacío no falla', async () => {
    assert.ok(buildCvDocument(emptyCvProfileData()));
    const tmp = tempDir();
    try {
      const text = (await importCvFile(await exportCvDocx(BASE, tmp.file('m.docx'), null, 'moderna'))).raw_text ?? '';
      assert.match(text, /Resumen profesional/);
      assert.ok(!text.includes('PERFIL'));
      const vacio = await importCvFile(await exportCvDocx(emptyCvProfileData(), tmp.file('vacio.docx')));
      assert.ok(!(vacio.raw_text ?? '').includes('Firstname'));
    } finally {
      tmp.cleanup();
    }
  });

  it('flujo sin red: CV importado → adaptación mock → .docx Harvard reimportable', async () => {
    const tmp = tempDir();
    try {
      const base = parseCvText(`${CV_TEXT}

Liderazgo y actividades
Mentora — Laboratoria (2021 - 2023)
- Guié a 12 estudiantes.

Idiomas
Español, Inglés`);
      assert.deepEqual(base.languages, ['Español', 'Inglés']);
      assert.equal(base.activities?.[0].company, 'Laboratoria');
      const { proposal } = mockTailorOutcome(base, { title: 'Backend Rust', company: 'X' });
      const back = await importCvFile(await exportCvDocx(base, tmp.file('a.docx'), proposal));
      assert.equal(back.email, base.email);
      assert.equal(back.experience.length > 0, true);
      assert.deepEqual(back.languages, undefined, 'idiomas van en la línea «Idiomas:» de Habilidades');
      assert.match(back.raw_text ?? '', /Laboratoria[\s\S]*Guié a 12 estudiantes/);
      assert.match(back.raw_text ?? '', /Idiomas: Español, Inglés/);
    } finally {
      tmp.cleanup();
    }
  });

  it('coerceCvData conserva actividades, idiomas y ciudades', () => {
    const d = coerceCvData(JSON.parse(JSON.stringify(HARVARD_CV)));
    assert.equal(d.experience[0].location, 'Santiago');
    assert.equal(d.education[0].location, 'Santiago');
    assert.deepEqual(d.languages, HARVARD_CV.languages);
    assert.equal(d.activities?.[0].company, 'Laboratoria');
  });
});
