//! AppService: la lógica que usa la interfaz Electron (filtros, claves, IA, barrido y CV).

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { Database } from '../src/core/db.ts';
import {
  FILTERS_KEY,
  LEGACY_API_KEY,
  keySettingName,
  loadAiSettings,
  searchKeySettingName,
} from '../src/core/settings.ts';
import type { CvProfileData, CvProposalData, RawJob, ScanEvent, ScanSummary, SearchFilters } from '../src/core/types.ts';
import { defaultFilters } from '../src/core/types.ts';
import { AppService, coerceCvData, safeFileName, type ServiceDeps } from '../src/main/service.ts';
import { KeyVault, type SafeCrypto } from '../src/main/secrets.ts';
import { fakeCrypto, fakeFetch, jsonResponse, tempDir, waitFor } from './helpers.ts';

interface Ctx {
  tmp: ReturnType<typeof tempDir>;
  db: Database;
  vault: KeyVault;
  service: AppService;
  close: () => void;
}

/** Crea un AppService real sobre una base temporal (safeStorage simulado, salvo que se indique). */
function makeService(over: Partial<ServiceDeps> & { crypto?: SafeCrypto | null } = {}): Ctx {
  const { crypto, ...deps } = over;
  const tmp = tempDir();
  const dbPath = tmp.file('jobs.db');
  const db = new Database(dbPath);
  const vault = new KeyVault(db, crypto === undefined ? fakeCrypto() : crypto);
  const service = new AppService({ dbPath, db, vault, ...deps });
  return {
    tmp,
    db,
    vault,
    service,
    close: () => {
      db.close();
      tmp.cleanup();
    },
  };
}

const CV_TEXT = `Ana Pérez Soto
Desarrolladora Backend
Santiago, Chile
ana.perez@example.cl | +56 9 6123 4567 | https://github.com/anaperez

Resumen profesional
Desarrolladora backend con 5 años de experiencia en Rust y PostgreSQL.

Experiencia laboral
Desarrolladora Backend — Andes Fintech S.A. | mar 2022 - actualidad
- Diseñé APIs de pagos en Rust.
- Reduje la latencia en un 40%.

Habilidades
Rust, PostgreSQL, Docker; Python | Git

Educación
Ingeniería Civil en Computación — Universidad de Chile (2014 - 2019)`;

const CV_DATA: CvProfileData = {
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

function rawJob(over: Partial<RawJob> = {}): RawJob {
  return {
    portal: 'getonboard',
    external_id: 'ext-1',
    url: 'https://www.getonbrd.com/empleos/ext-1',
    title: 'Programador Rust Senior',
    company: 'Andes Fintech',
    location: 'Santiago, Chile',
    description: 'Buscamos programador Rust. Modalidad 100% remota.',
    tags: ['rust'],
    ...over,
  };
}

function lastEvent(events: ScanEvent[]): ScanEvent | undefined {
  return events[events.length - 1];
}

function finishedOf(events: ScanEvent[]): Extract<ScanEvent, { type: 'finished' }> | undefined {
  return events.find((e): e is Extract<ScanEvent, { type: 'finished' }> => e.type === 'finished');
}

// ---------- Funciones puras ----------

describe('coerceCvData', () => {
  it('recorta textos, limpia listas y descarta campos desconocidos', () => {
    const d = coerceCvData({
      full_name: '  Ana Pérez ',
      headline: ' Dev ',
      email: 123,
      phone: ' +56 9 ',
      location: null,
      links: [' https://github.com/ana ', '', 42],
      summary: 'Resumen',
      skills: ['Rust', '  ', 'SQL'],
      experience: [{ role: ' Dev ', company: 'ACME', period: ' 2022 ', bullets: ['b1', '', ' b2 '] }],
      education: [{ title: ' Ing ', institution: ' U ', period: ' 2019 ' }],
      raw_text: '   ',
      extra: 'ignorado',
    });
    assert.deepEqual(d, {
      full_name: 'Ana Pérez',
      headline: 'Dev',
      email: '',
      phone: '+56 9',
      location: '',
      links: ['https://github.com/ana', '42'],
      summary: 'Resumen',
      skills: ['Rust', 'SQL'],
      experience: [{ role: 'Dev', company: 'ACME', period: '2022', bullets: ['b1', 'b2'] }],
      education: [{ title: 'Ing', institution: 'U', period: '2019' }],
    });
    assert.equal('raw_text' in d, false);
    assert.equal('extra' in d, false);
  });

  it('con null, undefined o basura devuelve una estructura vacía', () => {
    const vacia: CvProfileData = {
      full_name: '',
      headline: '',
      email: '',
      phone: '',
      location: '',
      links: [],
      summary: '',
      skills: [],
      experience: [],
      education: [],
    };
    assert.deepEqual(coerceCvData(null), vacia);
    assert.deepEqual(coerceCvData(undefined), vacia);
    assert.deepEqual(coerceCvData({ experience: 'no es lista', education: 7, links: 'x' }), vacia);
  });

  it('conserva raw_text solo si trae contenido e ignora entradas nulas o no-objeto', () => {
    const conTexto = coerceCvData({ raw_text: '  Texto original  ' });
    assert.equal(conTexto.raw_text, '  Texto original  ');

    const sucio = coerceCvData({
      full_name: 'Ana',
      experience: [null, 'basura'],
      education: [null, { title: 'Ing' }],
    });
    assert.equal(sucio.full_name, 'Ana');
    assert.equal(sucio.experience.length, 2);
    assert.ok(sucio.experience.every((e) => e.role === '' && e.bullets.length === 0));
    assert.deepEqual(sucio.education, [
      { title: '', institution: '', period: '' },
      { title: 'Ing', institution: '', period: '' },
    ]);
  });
});

describe('safeFileName', () => {
  it('quita caracteres prohibidos, colapsa espacios y recorta', () => {
    assert.equal(safeFileName('CV Ana: "backend" / 2026'), 'CV Ana backend 2026');
    assert.equal(safeFileName('a\\b/c:d*e?f"g<h>i|j'), 'a b c d e f g h i j');
    assert.equal(safeFileName('  ...  '), 'cv');
    assert.equal(safeFileName(''), 'cv');
    assert.equal(safeFileName('   ', 'cv-adaptado'), 'cv-adaptado');
    assert.equal(safeFileName('Ana\u0001\u001fPérez'), 'Ana Pérez');
    assert.equal(safeFileName('...notas...'), 'notas');
  });

  it('limita el largo a 80 caracteres', () => {
    assert.equal(safeFileName('x'.repeat(120)).length, 80);
    assert.equal(safeFileName('x'.repeat(120)), 'x'.repeat(80));
  });
});

// ---------- Filtros y portales ----------

describe('AppService · filtros', () => {
  it('sin nada guardado devuelve los filtros por defecto', () => {
    const ctx = makeService();
    try {
      assert.deepEqual(ctx.service.loadFilters(), defaultFilters());
    } finally {
      ctx.close();
    }
  });

  it('saveFilters normaliza, persiste y loadFilters devuelve lo mismo', () => {
    const ctx = makeService();
    try {
      const entrada = {
        ...defaultFilters(),
        keywords: ['  rust ', '', 'go'],
        portals: ['getonboard', ' remoteok '],
        include_terms: ['senior'],
        exclude_terms: ['java'],
        blacklist_companies: ['  Banco X '],
        min_salary: 1_500_000.4,
        location: '  Santiago ',
        max_per_portal: 999,
        modality: 'remote_only',
        use_agent: 1,
        agent_max: 100,
      } as unknown as SearchFilters;
      const f = ctx.service.saveFilters(entrada);
      assert.deepEqual(f, {
        keywords: ['rust', 'go'],
        portals: ['getonboard', 'remoteok'],
        include_terms: ['senior'],
        exclude_terms: ['java'],
        blacklist_companies: ['Banco X'],
        min_salary: 1_500_000,
        location: 'Santiago',
        max_per_portal: 50,
        modality: 'remote_only',
        title_match: false,
        schedules: [],
        contracts: [],
        min_hours: null,
        max_hours: null,
        exclude_unknown_terms: false,
        use_agent: true,
        agent_max: 25,
      });
      assert.deepEqual(ctx.service.loadFilters(), f);
      assert.deepEqual(JSON.parse(ctx.db.getSetting(FILTERS_KEY) ?? 'null'), f);
    } finally {
      ctx.close();
    }
  });

  it('keywords vacías vuelven al valor por defecto y los valores fuera de rango se corrigen', () => {
    const ctx = makeService();
    try {
      const f = ctx.service.saveFilters({
        ...defaultFilters(),
        keywords: ['  ', ''],
        max_per_portal: 0,
        agent_max: 0,
        min_salary: -10,
        location: '   ',
        modality: 'inventada' as SearchFilters['modality'],
      });
      assert.deepEqual(f.keywords, ['programador']);
      assert.equal(f.max_per_portal, 12);
      assert.equal(f.agent_max, 8);
      assert.equal(f.min_salary, null);
      assert.equal(f.location, null);
      assert.equal(f.modality, 'all');
      assert.equal(f.use_agent, false);

      assert.equal(ctx.service.saveFilters({ ...defaultFilters(), max_per_portal: 1 }).max_per_portal, 1);
      assert.equal(ctx.service.saveFilters({ ...defaultFilters(), agent_max: 1 }).agent_max, 1);
    } finally {
      ctx.close();
    }
  });

  it('un JSON corrupto o parcial en la base se tolera al cargar', () => {
    const ctx = makeService();
    try {
      ctx.db.setSetting(FILTERS_KEY, '{no es json');
      assert.deepEqual(ctx.service.loadFilters(), defaultFilters());

      ctx.db.setSetting(FILTERS_KEY, JSON.stringify({ keywords: ['rust'], max_per_portal: 5 }));
      const f = ctx.service.loadFilters();
      assert.deepEqual(f.keywords, ['rust']);
      assert.equal(f.max_per_portal, 5);
      assert.deepEqual(f.portals, []);
      assert.equal(f.modality, 'all');
    } finally {
      ctx.close();
    }
  });

  it('listPortals expone los portales chilenos e internacionales con sus condiciones de uso', () => {
    const ctx = makeService();
    try {
      const portals = ctx.service.listPortals();
      assert.equal(portals.length, 14);
      assert.deepEqual(portals.filter((p) => p.group === 1).map((p) => p.id), ['computrabajo', 'chiletrabajos', 'trabajando', 'laborum', 'bumeran', 'indeed']);
      for (const p of portals) {
        assert.ok(p.display_name.trim().length > 0, p.id);
        assert.match(p.homepage, /^https:\/\//, p.id);
        assert.ok(p.terms.trim().length > 0, `${p.id} debe declarar condiciones de uso`);
      }
    } finally {
      ctx.close();
    }
  });
});

// ---------- Estado de IA y claves ----------

describe('AppService · estado de IA y claves', () => {
  it('estado inicial: FreeLLMAPI activo, nueve proveedores, sin claves y sin herramienta de búsqueda', () => {
    const ctx = makeService();
    try {
      const s = ctx.service.aiState();
      assert.equal(s.encryptionAvailable, true);
      assert.equal(s.activeProvider, 'freellmapi');
      assert.equal(s.providers.length, 9);
      assert.deepEqual(
        s.providers.map((p) => p.id).sort(),
        ['anthropic', 'compatible', 'freellmapi', 'gemini', 'ollama', 'openai', 'openrouter', 'perplexity', 'xai'],
      );

      const free = s.providers.find((p) => p.id === 'freellmapi')!;
      assert.equal(free.active, true);
      assert.equal(free.label, 'FreeLLMAPI (local)');
      assert.equal(free.baseUrl, 'http://localhost:3001/v1');
      assert.equal(free.model, 'auto');
      assert.equal(free.hasKey, false);
      assert.equal(free.keyMask, '');
      assert.equal(free.needsKey, false);

      const openai = s.providers.find((p) => p.id === 'openai')!;
      assert.equal(openai.active, false);
      assert.equal(openai.baseUrl, 'https://api.openai.com/v1');
      assert.equal(openai.needsKey, true);
      assert.equal(openai.nativeWebSearch, true);
      assert.equal(openai.hasKey, false);

      assert.deepEqual(s.searchTool, { id: 'none', baseUrl: '', hasKey: false, keyMask: '' });
      assert.deepEqual(s.searchTools.map((t) => t.id), ['none', 'tavily', 'exa', 'brave']);
      // Una sola activa.
      assert.equal(s.providers.filter((p) => p.active).length, 1);
    } finally {
      ctx.close();
    }
  });

  it('setKey cifra con safeStorage, enmascara y nunca devuelve la clave en claro', () => {
    const ctx = makeService();
    try {
      const s1 = ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: '  sk-proj-abcdefgh1234  ' });
      const openai = s1.providers.find((p) => p.id === 'openai')!;
      assert.equal(openai.hasKey, true);
      assert.equal(openai.keyMask, '••••1234');

      const raw = ctx.db.getSetting(keySettingName('openai'));
      assert.ok(raw?.startsWith('enc:'));
      assert.ok(!raw?.includes('sk-proj'));
      // Descifrado con el doble de safeStorage, es la clave sin espacios.
      assert.equal(Buffer.from((raw ?? '').slice(4), 'base64').toString('utf8'), 'enc:sk-proj-abcdefgh1234');
      assert.equal(ctx.vault.read(keySettingName('openai')).key, 'sk-proj-abcdefgh1234');

      // Una clave corta se oculta por completo.
      const s2 = ctx.service.setKey({ scope: 'provider', id: 'compatible', apiKey: 'short' });
      const comp = s2.providers.find((p) => p.id === 'compatible')!;
      assert.equal(comp.hasKey, true);
      assert.equal(comp.keyMask, '••••');

      // El estado completo enviado a la interfaz no contiene ninguna clave.
      const json = JSON.stringify(ctx.service.aiState());
      assert.ok(!json.includes('sk-proj-abcdefgh1234'));
      assert.ok(!json.includes('short'));
    } finally {
      ctx.close();
    }
  });

  it('FreeLLMAPI replica su clave en la clave heredada llm_api_key y deleteKey borra ambas', () => {
    const ctx = makeService();
    try {
      ctx.service.setKey({ scope: 'provider', id: 'freellmapi', apiKey: 'free-key-0000' });
      ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-otra-clave-9999' });
      assert.equal(ctx.db.getSetting(LEGACY_API_KEY), ctx.db.getSetting(keySettingName('freellmapi')));
      assert.equal(ctx.vault.read(LEGACY_API_KEY).key, 'free-key-0000');

      const s = ctx.service.deleteKey({ scope: 'provider', id: 'freellmapi' });
      assert.equal(ctx.db.getSetting(keySettingName('freellmapi')), null);
      assert.equal(ctx.db.getSetting(LEGACY_API_KEY), null);
      const free = s.providers.find((p) => p.id === 'freellmapi')!;
      assert.equal(free.hasKey, false);
      assert.equal(free.keyMask, '');
      // La clave de OpenAI sigue intacta.
      assert.equal(s.providers.find((p) => p.id === 'openai')!.hasKey, true);
      assert.equal(ctx.vault.read(keySettingName('openai')).key, 'sk-otra-clave-9999');

      // Borrar una clave inexistente no falla.
      const s2 = ctx.service.deleteKey({ scope: 'provider', id: 'openai' });
      assert.equal(ctx.vault.read(keySettingName('openai')).stored, false);
      assert.equal(s2.providers.find((p) => p.id === 'openai')!.hasKey, false);
    } finally {
      ctx.close();
    }
  });

  it('sin cifrado del sistema guarda con plain:, lo indica en el estado y la clave sigue siendo legible', () => {
    const ctx = makeService({ crypto: fakeCrypto({ available: false }) });
    try {
      const s = ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-plain-key-1234' });
      assert.equal(s.encryptionAvailable, false);
      assert.equal(ctx.db.getSetting(keySettingName('openai')), 'plain:sk-plain-key-1234');
      const openai = s.providers.find((p) => p.id === 'openai')!;
      assert.equal(openai.hasKey, true);
      assert.equal(openai.keyMask, '••••1234');
      const info = ctx.vault.read(keySettingName('openai'));
      assert.equal(info.key, 'sk-plain-key-1234');
      assert.equal(info.encrypted, false);
    } finally {
      ctx.close();
    }
  });

  it('si safeStorage falla al cifrar, se guarda en claro con plain: en vez de perder la clave', () => {
    const ctx = makeService({ crypto: fakeCrypto({ failEncrypt: true }) });
    try {
      const s = ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-fallback-5555' });
      assert.equal(ctx.db.getSetting(keySettingName('openai')), 'plain:sk-fallback-5555');
      assert.equal(s.providers.find((p) => p.id === 'openai')!.hasKey, true);
      assert.equal(ctx.vault.read(keySettingName('openai')).key, 'sk-fallback-5555');
    } finally {
      ctx.close();
    }
  });

  it('una clave cifrada que este equipo no puede descifrar se muestra como guardada pero oculta', () => {
    const ctx = makeService({ crypto: null });
    try {
      ctx.db.setSetting(keySettingName('openai'), 'enc:' + Buffer.from('enc:sk-secreta').toString('base64'));
      ctx.service.setActiveProvider('openai');
      const openai = ctx.service.aiState().providers.find((p) => p.id === 'openai')!;
      assert.equal(openai.hasKey, true);
      assert.equal(openai.keyMask, '••••');
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, '');
      // Al reemplazarla por una nueva (legible), vuelve a estar disponible.
      ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-nueva-7777' });
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, 'sk-nueva-7777');
    } finally {
      ctx.close();
    }
  });

  it('FreeLLMAPI usa la clave heredada llm_api_key mientras no tenga una propia', () => {
    const ctx = makeService();
    try {
      ctx.db.setSetting(LEGACY_API_KEY, 'plain:legacy-key-9876');
      const free = ctx.service.aiState().providers.find((p) => p.id === 'freellmapi')!;
      assert.equal(free.hasKey, true);
      assert.equal(free.keyMask, '••••9876');
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, 'legacy-key-9876');

      // La clave propia (aunque esté cifrada e ilegible) tiene prioridad sobre la heredada.
      ctx.db.setSetting(keySettingName('freellmapi'), 'enc:' + Buffer.from('ilegible').toString('base64'));
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, '');
    } finally {
      ctx.close();
    }
  });

  it('setKey rechaza claves vacías, proveedores, herramientas y ámbitos desconocidos', () => {
    const ctx = makeService();
    try {
      assert.throws(() => ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: '   ' }), /La API key está vacía\./);
      assert.throws(() => ctx.service.setKey({ scope: 'search', id: 'tavily', apiKey: '' }), /La API key está vacía\./);
      assert.throws(
        () => ctx.service.setKey({ scope: 'provider', id: 'inventado' as never, apiKey: 'sk-1' }),
        /Proveedor desconocido: inventado/,
      );
      assert.throws(
        () => ctx.service.setKey({ scope: 'search', id: 'none', apiKey: 'sk-1' }),
        /Herramienta de búsqueda desconocida: none/,
      );
      assert.throws(
        () => ctx.service.setKey({ scope: 'search', id: 'google' as never, apiKey: 'sk-1' }),
        /Herramienta de búsqueda desconocida: google/,
      );
      assert.throws(
        () => ctx.service.setKey({ scope: 'otro' as never, id: 'openai', apiKey: 'sk-1' }),
        /Ámbito de clave desconocido: otro/,
      );
      assert.throws(() => ctx.service.deleteKey({ scope: 'provider', id: 'nope' as never }), /Proveedor desconocido: nope/);
      assert.throws(() => ctx.service.deleteKey({ scope: 'search', id: 'nope' as never }), /Herramienta de búsqueda desconocida: nope/);
      assert.throws(() => ctx.service.deleteKey({ scope: 'x' as never, id: 'openai' }), /Ámbito de clave desconocido: x/);
      // Nada de lo rechazado quedó guardado.
      assert.equal(ctx.db.getSetting(keySettingName('openai')), null);
      assert.equal(ctx.db.getSetting(searchKeySettingName('tavily')), null);
    } finally {
      ctx.close();
    }
  });

  it('setActiveProvider y saveProvider persisten los ajustes y validan el proveedor', () => {
    const ctx = makeService();
    try {
      const s1 = ctx.service.saveProvider({ id: 'openai', baseUrl: ' https://proxy.example/v1 ', model: ' gpt-x ' });
      const openai = s1.providers.find((p) => p.id === 'openai')!;
      assert.equal(openai.baseUrl, 'https://proxy.example/v1');
      assert.equal(openai.model, 'gpt-x');
      assert.equal(openai.active, false);

      const s2 = ctx.service.setActiveProvider('openai');
      assert.equal(s2.activeProvider, 'openai');
      assert.equal(s2.providers.find((p) => p.id === 'openai')!.active, true);
      assert.equal(s2.providers.find((p) => p.id === 'freellmapi')!.active, false);
      assert.equal(loadAiSettings(ctx.db).activeProvider, 'openai');
      assert.equal(loadAiSettings(ctx.db).providers.openai?.model, 'gpt-x');

      // Vaciar URL y modelo vuelve a los valores por defecto del proveedor, sin tocar el resto.
      const s3 = ctx.service.saveProvider({ id: 'openai', baseUrl: '  ', model: '' });
      const openai3 = s3.providers.find((p) => p.id === 'openai')!;
      assert.equal(openai3.baseUrl, 'https://api.openai.com/v1');
      assert.equal(openai3.model, '');
      assert.equal(s3.providers.find((p) => p.id === 'freellmapi')!.baseUrl, 'http://localhost:3001/v1');
      assert.equal(s3.activeProvider, 'openai');

      assert.throws(() => ctx.service.setActiveProvider('nope' as never), /Proveedor desconocido: nope/);
      assert.throws(() => ctx.service.saveProvider({ id: 'nope' as never, baseUrl: '', model: '' }), /Proveedor desconocido: nope/);
    } finally {
      ctx.close();
    }
  });

  it('saveSearchTool guarda la herramienta y sus claves (ámbito search)', () => {
    const ctx = makeService();
    try {
      const s1 = ctx.service.saveSearchTool({ id: 'tavily', baseUrl: '  ' });
      assert.deepEqual(s1.searchTool, { id: 'tavily', baseUrl: 'https://api.tavily.com', hasKey: false, keyMask: '' });
      assert.equal(loadAiSettings(ctx.db).searchTool.id, 'tavily');

      const s2 = ctx.service.setKey({ scope: 'search', id: 'tavily', apiKey: 'tv-abc-12345678' });
      assert.deepEqual(s2.searchTool, { id: 'tavily', baseUrl: 'https://api.tavily.com', hasKey: true, keyMask: '••••5678' });
      // La clave de búsqueda no aparece entre las de proveedores ni en claro.
      assert.ok(s2.providers.every((p) => !p.hasKey));
      assert.ok(!JSON.stringify(s2).includes('tv-abc-12345678'));
      assert.ok(ctx.db.getSetting(searchKeySettingName('tavily'))?.startsWith('enc:'));

      // URL base personalizada (con barra final incluida tal cual se guardó).
      const s3 = ctx.service.saveSearchTool({ id: 'exa', baseUrl: ' https://proxy.example/exa/ ' });
      assert.deepEqual(s3.searchTool, { id: 'exa', baseUrl: 'https://proxy.example/exa/', hasKey: false, keyMask: '' });
      // Cambiar de herramienta no borra la clave de la anterior.
      ctx.service.saveSearchTool({ id: 'tavily', baseUrl: '' });
      assert.equal(ctx.service.aiState().searchTool.hasKey, true);

      const s4 = ctx.service.deleteKey({ scope: 'search', id: 'tavily' });
      assert.equal(s4.searchTool.hasKey, false);
      assert.equal(s4.searchTool.keyMask, '');
      assert.equal(ctx.db.getSetting(searchKeySettingName('tavily')), null);

      assert.throws(() => ctx.service.saveSearchTool({ id: 'google' as never, baseUrl: '' }), /Herramienta de búsqueda desconocida: google/);
    } finally {
      ctx.close();
    }
  });
});

// ---------- resolveRuntime ----------

describe('AppService · resolveRuntime', () => {
  it('sin ajustes guardados usa FreeLLMAPI local con modelo auto y sin claves', () => {
    const ctx = makeService();
    try {
      assert.deepEqual(ctx.service.resolveRuntime({ mockAi: false }), {
        mock: false,
        provider: { id: 'freellmapi', kind: 'openai-compatible', baseUrl: 'http://localhost:3001/v1', model: 'auto', apiKey: '' },
        searchTool: { id: 'none', baseUrl: '', apiKey: '' },
      });
    } finally {
      ctx.close();
    }
  });

  it('refleja lo guardado: proveedor activo, URL, modelo y clave descifrada', () => {
    const ctx = makeService();
    try {
      ctx.service.saveProvider({ id: 'openai', baseUrl: 'https://proxy.example/v1', model: 'gpt-x' });
      ctx.service.setActiveProvider('openai');
      // Aún sin clave: el runtime la refleja vacía.
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, '');

      ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-recien-escrita-1234' });
      const rt = ctx.service.resolveRuntime({ mockAi: false });
      assert.deepEqual(rt.provider, {
        id: 'openai',
        kind: 'openai',
        baseUrl: 'https://proxy.example/v1',
        model: 'gpt-x',
        apiKey: 'sk-recien-escrita-1234',
      });

      // La clave se lee en cada llamada: borrarla se refleja de inmediato.
      ctx.service.deleteKey({ scope: 'provider', id: 'openai' });
      assert.equal(ctx.service.resolveRuntime({ mockAi: false }).provider.apiKey, '');
    } finally {
      ctx.close();
    }
  });

  it('incluye la herramienta de búsqueda con su clave y URL efectiva', () => {
    const ctx = makeService();
    try {
      ctx.service.saveSearchTool({ id: 'exa', baseUrl: '' });
      ctx.service.setKey({ scope: 'search', id: 'exa', apiKey: 'exa-key-0001' });
      const rt = ctx.service.resolveRuntime({ mockAi: false });
      assert.deepEqual(rt.searchTool, { id: 'exa', baseUrl: 'https://api.exa.ai', apiKey: 'exa-key-0001' });
    } finally {
      ctx.close();
    }
  });

  it('con mockAi no expone ninguna clave ni de proveedor ni de búsqueda', () => {
    const ctx = makeService();
    try {
      ctx.service.setActiveProvider('openai');
      ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-secreta-0000' });
      ctx.service.saveSearchTool({ id: 'brave', baseUrl: '' });
      ctx.service.setKey({ scope: 'search', id: 'brave', apiKey: 'brave-secreta-0000' });

      const rt = ctx.service.resolveRuntime({ mockAi: true });
      assert.equal(rt.mock, true);
      assert.equal(rt.provider.id, 'openai');
      assert.equal(rt.provider.apiKey, '');
      assert.equal(rt.searchTool.id, 'brave');
      assert.equal(rt.searchTool.apiKey, '');
      assert.equal(rt.searchTool.baseUrl, 'https://api.search.brave.com');
    } finally {
      ctx.close();
    }
  });
});

// ---------- Probar conexiones ----------

describe('AppService · testProvider', () => {
  it('rechaza proveedores desconocidos y OpenAI sin clave sin tocar la red', async () => {
    const fake = fakeFetch(() => {
      throw new Error('no debería llamarse a la red');
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      assert.deepEqual(await ctx.service.testProvider({ id: 'nope' as never, baseUrl: '', model: '', apiKey: '', useStoredKey: false }), {
        ok: false,
        detail: 'Proveedor desconocido.',
      });
      assert.deepEqual(
        await ctx.service.testProvider({ id: 'openai', baseUrl: '', model: '', apiKey: '', useStoredKey: false }),
        { ok: false, detail: 'OpenAI necesita una API key.' },
      );
      // URL base inválida.
      const mala = await ctx.service.testProvider({
        id: 'compatible',
        baseUrl: 'ftp://no-es-http',
        model: '',
        apiKey: '',
        useStoredKey: false,
      });
      assert.equal(mala.ok, false);
      assert.match(mala.detail, /La URL base de Otro compatible con OpenAI no es válida/);
      assert.equal(fake.calls.length, 0);
    } finally {
      ctx.close();
    }
  });

  it('consulta /models con la clave del formulario y devuelve los modelos disponibles', async () => {
    const fake = fakeFetch((url) => {
      if (url === 'https://fake.local/v1/models') {
        return jsonResponse({ data: [{ id: 'modelo-a' }, { id: 'modelo-b' }] });
      }
      return jsonResponse({ error: 'no encontrado' }, 404);
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      // Modelo vacío: se permite para listar modelos disponibles.
      const res = await ctx.service.testProvider({
        id: 'compatible',
        baseUrl: 'https://fake.local/v1',
        model: '',
        apiKey: 'sk-form-1234',
        useStoredKey: false,
      });
      assert.equal(res.ok, true);
      assert.deepEqual(res.models, ['modelo-a', 'modelo-b']);
      assert.equal(res.detail, 'Conexión correcta · 2 modelos disponibles');
      assert.equal(typeof res.latencyMs, 'number');

      assert.equal(fake.calls.length, 1);
      const call = fake.calls[0];
      assert.equal(call.url, 'https://fake.local/v1/models');
      assert.equal(new Headers(call.init?.headers as HeadersInit).get('authorization'), 'Bearer sk-form-1234');
    } finally {
      ctx.close();
    }
  });

  it('useStoredKey utiliza la clave guardada (descifrada) y avisa si el modelo pedido no está en la lista', async () => {
    const fake = fakeFetch(() => jsonResponse({ data: [{ id: 'modelo-a' }, { id: 'modelo-b' }] }));
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.setKey({ scope: 'provider', id: 'compatible', apiKey: 'sk-guardada-9876' });
      const res = await ctx.service.testProvider({
        id: 'compatible',
        baseUrl: 'https://fake.local/v1',
        model: 'gpt-inexistente',
        apiKey: '',
        useStoredKey: true,
      });
      assert.equal(res.ok, true);
      assert.equal(res.detail, 'Conexión correcta, pero «gpt-inexistente» no aparece entre los 2 modelos del servidor');
      assert.equal(fake.calls.length, 1);
      assert.equal(new Headers(fake.calls[0].init?.headers as HeadersInit).get('authorization'), 'Bearer sk-guardada-9876');
    } finally {
      ctx.close();
    }
  });

  it('usa la URL y el modelo por defecto del proveedor cuando el formulario los deja vacíos', async () => {
    const fake = fakeFetch(() => jsonResponse({ data: [{ id: 'auto' }, { id: 'otro' }] }));
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      const res = await ctx.service.testProvider({
        id: 'freellmapi',
        baseUrl: '  ',
        model: '',
        apiKey: '',
        useStoredKey: false,
      });
      assert.equal(res.ok, true);
      assert.equal(res.detail, 'Conexión correcta · 2 modelos disponibles');
      assert.equal(fake.calls[0].url, 'http://localhost:3001/v1/models');
    } finally {
      ctx.close();
    }
  });

  it('un fallo HTTP o de red se devuelve como resultado ok:false con detalle legible', async () => {
    const fake = fakeFetch(() => jsonResponse({ error: { message: 'API key inválida' } }, 401));
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      const res = await ctx.service.testProvider({
        id: 'compatible',
        baseUrl: 'https://fake.local/v1',
        model: '',
        apiKey: 'sk-mala-0000',
        useStoredKey: false,
      });
      assert.equal(res.ok, false);
      assert.match(res.detail, /401/);
      assert.match(res.detail, /API key inválida/);
    } finally {
      ctx.close();
    }

    const roto = makeService({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    try {
      const res = await roto.service.testProvider({
        id: 'compatible',
        baseUrl: 'https://fake.local/v1',
        model: '',
        apiKey: '',
        useStoredKey: false,
      });
      assert.equal(res.ok, false);
      assert.match(res.detail, /fetch failed/);
    } finally {
      roto.close();
    }
  });
});

describe('AppService · testSearchTool', () => {
  it('sin herramienta elegida o sin clave devuelve ok:false sin llamar a la red', async () => {
    const fake = fakeFetch(() => {
      throw new Error('no debería llamarse a la red');
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      const ninguna = await ctx.service.testSearchTool({ id: 'none', baseUrl: '', apiKey: '', useStoredKey: false });
      assert.equal(ninguna.ok, false);
      assert.match(ninguna.detail, /Elige una herramienta de búsqueda/);

      const sinClave = await ctx.service.testSearchTool({ id: 'tavily', baseUrl: '', apiKey: '  ', useStoredKey: false });
      assert.deepEqual(sinClave, { ok: false, detail: 'Tavily necesita una API key.' });
      assert.equal(fake.calls.length, 0);
    } finally {
      ctx.close();
    }
  });

  it('Tavily: consulta el endpoint /search con la clave del formulario y reporta los resultados', async () => {
    const fake = fakeFetch((url) => {
      if (url === 'https://api.tavily.com/search') {
        return jsonResponse({
          results: [
            { title: 'Dev Rust remoto', url: 'https://jobs.example/1', content: '100% remoto' },
            { title: 'Backend Go', url: 'https://jobs.example/2', content: 'Híbrido' },
          ],
        });
      }
      return jsonResponse({ detail: 'no encontrado' }, 404);
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      const res = await ctx.service.testSearchTool({
        id: 'tavily',
        baseUrl: '',
        apiKey: 'tv-form-1234',
        useStoredKey: false,
      });
      assert.equal(res.ok, true);
      assert.match(res.detail, /^Conexión correcta: 2 resultados en \d+ ms$/);
      assert.equal(typeof res.latencyMs, 'number');

      assert.equal(fake.calls.length, 1);
      const call = fake.calls[0];
      assert.equal(call.url, 'https://api.tavily.com/search');
      assert.equal(new Headers(call.init?.headers as HeadersInit).get('authorization'), 'Bearer tv-form-1234');
      assert.equal(call.init?.method, 'POST');
      const body = call.body as { query: string; max_results: number };
      assert.equal(body.query, 'ofertas de empleo remoto programador Chile');
      assert.equal(body.max_results, 2);
    } finally {
      ctx.close();
    }
  });

  it('useStoredKey usa la clave guardada de la herramienta', async () => {
    const fake = fakeFetch(() => jsonResponse({ web: { results: [{ title: 'Oferta', url: 'https://jobs.example/x', description: 'Remoto' }] } }));
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.setKey({ scope: 'search', id: 'brave', apiKey: 'brave-guardada-4321' });
      const res = await ctx.service.testSearchTool({ id: 'brave', baseUrl: '', apiKey: '', useStoredKey: true });
      assert.equal(res.ok, true);
      assert.match(res.detail, /^Conexión correcta: 1 resultado en \d+ ms$/);
      assert.equal(fake.calls.length, 1);
      const url = new URL(fake.calls[0].url);
      assert.equal(url.origin + url.pathname, 'https://api.search.brave.com/res/v1/web/search');
      assert.equal(url.searchParams.get('q'), 'ofertas de empleo remoto programador Chile');
      assert.equal(url.searchParams.get('count'), '2');
      assert.equal(new Headers(fake.calls[0].init?.headers as HeadersInit).get('x-subscription-token'), 'brave-guardada-4321');
    } finally {
      ctx.close();
    }
  });

  it('un error de la herramienta (HTTP 401) se devuelve como ok:false con el mensaje del proveedor', async () => {
    const fake = fakeFetch((url) => {
      if (url === 'https://api.exa.ai/search') return jsonResponse({ error: 'Invalid API key' }, 401);
      return jsonResponse({}, 500);
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      const res = await ctx.service.testSearchTool({ id: 'exa', baseUrl: '', apiKey: 'exa-mala-0000', useStoredKey: false });
      assert.equal(res.ok, false);
      assert.match(res.detail, /401/);
      assert.match(res.detail, /Invalid API key/);
    } finally {
      ctx.close();
    }
  });
});

// ---------- Barrido ----------

function startScanOpts(over: Partial<{ evalOnly: boolean; mockAi: boolean; mockScrape: boolean }> = {}) {
  return { evalOnly: false, mockAi: true, mockScrape: true, ...over };
}

describe('AppService · barrido', () => {
  it('startScan (mock) emite eventos, guarda y evalúa las ofertas, y deja el estado en reposo al terminar', async () => {
    const ctx = makeService();
    try {
      const events: ScanEvent[] = [];
      const res = await ctx.service.startScan(startScanOpts(), (ev) => events.push(ev));
      assert.deepEqual(res, { started: true });

      await waitFor(() => finishedOf(events) !== undefined);
      const fin = finishedOf(events)!;
      const summary: ScanSummary = fin.summary;
      assert.equal(summary.inserted, 3);
      assert.equal(summary.evaluated, 3);
      assert.equal(summary.eval_failed, 0);
      assert.deepEqual(summary.errors, []);
      assert.equal(summary.headline(), 'Barrido: 3 nuevas · 3 evaluadas');
      assert.equal(lastEvent(events), fin, 'finished es el último evento');

      // Eventos esperados durante el barrido.
      assert.deepEqual(events[0], { type: 'progress', done: 0, total: 1 });
      assert.ok(events.some((e) => e.type === 'stage' && /Cargando avisos de ejemplo/.test(e.stage)));
      assert.ok(events.some((e) => e.type === 'stage' && /Evaluando 3 ofertas con mock local/.test(e.stage)));
      assert.equal(events.filter((e) => e.type === 'jobs-changed').length, 2);

      // Estado en reposo y datos disponibles para la pestaña de ofertas.
      const st = ctx.service.scanStatus();
      assert.equal(st.running, false);
      assert.equal(st.startedAt !== null, true);
      assert.equal(st.dbPath, ctx.tmp.file('jobs.db'));
      const payload = ctx.service.jobsPayload();
      assert.equal(payload.jobs.length, 3);
      assert.equal(payload.pending, 0);
      assert.equal(payload.counts.fake_remote, 1);
      assert.equal(payload.counts.hybrid, 2);

      // Un segundo barrido idéntico fusiona todo y no reevalúa.
      const events2: ScanEvent[] = [];
      await ctx.service.startScan(startScanOpts(), (ev) => events2.push(ev));
      await waitFor(() => finishedOf(events2) !== undefined);
      const s2 = finishedOf(events2)!.summary;
      assert.equal(s2.inserted, 0);
      assert.equal(s2.merged, 3);
      assert.equal(s2.evaluated, 0);
      assert.equal(s2.headline(), 'Barrido: 0 nuevas · 3 ya conocidas · 0 evaluadas');
      assert.equal(ctx.service.jobsPayload().jobs.length, 3);
    } finally {
      ctx.close();
    }
  });

  it('usa los filtros guardados en la base (no los por defecto)', async () => {
    const ctx = makeService();
    try {
      ctx.service.saveFilters({ ...defaultFilters(), keywords: ['programador'], exclude_terms: ['java'] });
      const events: ScanEvent[] = [];
      await ctx.service.startScan(startScanOpts(), (ev) => events.push(ev));
      await waitFor(() => finishedOf(events) !== undefined);
      const summary = finishedOf(events)!.summary;
      assert.equal(summary.scraped, 3);
      assert.equal(summary.filtered, 1);
      assert.equal(summary.inserted, 2);
      assert.ok(
        events.some((e) => e.type === 'log' && e.line === '[descarte] mock: Programador Java Senior — término excluido «java»'),
      );
    } finally {
      ctx.close();
    }
  });

  it('un barrido evalOnly no scrapea y actualiza solo las pendientes', async () => {
    const ctx = makeService();
    try {
      ctx.service.saveFilters(defaultFilters());
      ctx.db.insertJob(rawJob({ external_id: 'pendiente-1', title: 'Programador Rust', description: 'Trabajo 100% remoto.' }));

      const events: ScanEvent[] = [];
      await ctx.service.startScan(startScanOpts({ evalOnly: true, mockScrape: true }), (ev) => events.push(ev));
      await waitFor(() => finishedOf(events) !== undefined);
      const summary = finishedOf(events)!.summary;
      assert.equal(summary.eval_only, true);
      assert.equal(summary.scraped, 0);
      assert.equal(summary.inserted, 0);
      assert.equal(summary.evaluated, 1);
      assert.equal(summary.headline(), 'Reevaluación · 1 evaluadas');
      assert.equal(ctx.service.jobsPayload().jobs.length, 1);
      assert.equal(ctx.service.jobsPayload().pending, 0);
    } finally {
      ctx.close();
    }
  });

  it('con la IA sin configurar no arranca y devuelve el motivo', async () => {
    const ctx = makeService();
    try {
      ctx.service.setActiveProvider('openai');
      ctx.service.saveProvider({ id: 'openai', baseUrl: '', model: 'gpt-x' });

      const events: ScanEvent[] = [];
      const res = await ctx.service.startScan(startScanOpts({ mockAi: false, mockScrape: true }), (ev) => events.push(ev));
      assert.deepEqual(res, { started: false, error: 'IA: OpenAI necesita una API key.' });
      assert.deepEqual(events, []);
      assert.equal(ctx.service.scanStatus().running, false);
      assert.equal(ctx.service.jobsPayload().jobs.length, 0);

      // Sin modelo tampoco (mismo proveedor con clave pero sin modelo).
      ctx.service.setKey({ scope: 'provider', id: 'openai', apiKey: 'sk-test-1234' });
      ctx.service.saveProvider({ id: 'openai', baseUrl: '', model: '' });
      const res2 = await ctx.service.startScan(startScanOpts({ mockAi: false, mockScrape: true }), () => {});
      assert.equal(res2.started, false);
      assert.match(res2.error ?? '', /^IA: Indica un modelo de OpenAI/);
    } finally {
      ctx.close();
    }
  });

  it('mientras hay un barrido en curso rechaza otro con «Ya hay un barrido en curso.»', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fake = fakeFetch(async () => {
      await gate;
      return jsonResponse({ error: 'forbidden' }, 403);
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.saveFilters({ ...defaultFilters(), keywords: ['programador'], portals: ['getonboard'] });
      const events: ScanEvent[] = [];
      const first = await ctx.service.startScan(startScanOpts({ mockScrape: false }), (ev) => events.push(ev));
      assert.deepEqual(first, { started: true });

      // El barrido queda esperando la respuesta del portal.
      assert.equal(ctx.service.scanStatus().running, true);
      assert.equal(ctx.service.scanStatus().startedAt !== null, true);
      await waitFor(() => fake.calls.length > 0);

      const second = await ctx.service.startScan(startScanOpts({ mockScrape: false }), () => {});
      assert.deepEqual(second, { started: false, error: 'Ya hay un barrido en curso.' });
      assert.equal(fake.calls.length, 1, 'el segundo startScan no debe lanzar otro barrido');

      release();
      await waitFor(() => finishedOf(events) !== undefined);
      const summary = finishedOf(events)!.summary;
      assert.equal(summary.scraped, 0);
      assert.equal(summary.inserted, 0);
      assert.equal(summary.errors.length, 1);
      assert.match(summary.errors[0], /^getonboard «programador»: HTTP 403/);
      assert.equal(ctx.service.scanStatus().running, false);

      // Al terminar, se puede volver a lanzar.
      const third = await ctx.service.startScan(startScanOpts(), () => {});
      assert.deepEqual(third, { started: true });
      await waitFor(() => ctx.service.scanStatus().running === false);
    } finally {
      ctx.close();
    }
  });

  it('un error fatal dentro del barrido (portal desconocido guardado en la base) se emite como log y resumen', async () => {
    const ctx = makeService();
    try {
      ctx.db.setSetting(FILTERS_KEY, JSON.stringify({ ...defaultFilters(), portals: ['getonboard', 'inexistente'] }));
      const events: ScanEvent[] = [];
      const res = await ctx.service.startScan(startScanOpts(), (ev) => events.push(ev));
      assert.deepEqual(res, { started: true });
      await waitFor(() => finishedOf(events) !== undefined);

      const fin = finishedOf(events)!;
      assert.equal(lastEvent(events), fin);
      assert.ok(events.some((e) => e.type === 'log' && /^\[error\] portal desconocido: inexistente\. Usa --list-portals/.test(e.line)));
      assert.equal(fin.summary.errors.length, 1);
      assert.match(fin.summary.errors[0], /portal desconocido: inexistente/);
      assert.equal(fin.summary.inserted, 0);
      assert.equal(fin.summary.evaluated, 0);
      assert.ok(fin.summary.started_at && fin.summary.finished_at);
      assert.equal(ctx.service.scanStatus().running, false);
      assert.equal(ctx.service.jobsPayload().jobs.length, 0);
    } finally {
      ctx.close();
    }
  });

  it('si el receptor de eventos lanza una excepción, el barrido continúa y cierra igual', async () => {
    const ctx = makeService();
    const originalError = console.error;
    const errores: string[] = [];
    console.error = (...a: unknown[]) => {
      errores.push(a.map(String).join(' '));
    };
    try {
      const events: ScanEvent[] = [];
      let fallar = true;
      await ctx.service.startScan(startScanOpts(), (ev) => {
        if (fallar) {
          fallar = false;
          throw new Error('receptor roto');
        }
        events.push(ev);
      });
      await waitFor(() => finishedOf(events) !== undefined);
      assert.equal(finishedOf(events)!.summary.inserted, 3);
      assert.ok(errores.some((l) => l.includes('receptor roto')));
      assert.equal(ctx.service.scanStatus().running, false);
    } finally {
      console.error = originalError;
      ctx.close();
    }
  });

  it('con IA real configurada evalúa el aviso y persiste proveedor y modelo', async () => {
    const fake = fakeFetch((url, init) => {
      if (url === 'https://fake.local/v1/chat/completions') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        return jsonResponse({
          model: body.model,
          choices: [
            {
              message: {
                content: JSON.stringify({
                  score: 88,
                  modality: 'real_remote',
                  modality_evidence: 'Trabajo 100% remoto',
                  modality_confidence: 0.92,
                  summary: 'Buen encaje.',
                  matched: ['rust'],
                  missing: [],
                  red_flags: [],
                }),
              },
            },
          ],
        });
      }
      return jsonResponse({ error: 'no encontrado' }, 404);
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.setActiveProvider('compatible');
      ctx.service.saveProvider({ id: 'compatible', baseUrl: 'https://fake.local/v1', model: 'fake-model' });
      ctx.db.insertJob(rawJob({ external_id: 'real-1' }));
      ctx.service.saveFilters(defaultFilters());

      const events: ScanEvent[] = [];
      await ctx.service.startScan(startScanOpts({ mockAi: false, evalOnly: true }), (ev) => events.push(ev));
      await waitFor(() => finishedOf(events) !== undefined);
      const summary = finishedOf(events)!.summary;
      assert.deepEqual(summary.errors, []);
      assert.equal(summary.evaluated, 1);

      const [job] = ctx.service.jobsPayload().jobs;
      assert.equal(job.eval_status, 'evaluated');
      assert.equal(job.eval_provider, 'compatible');
      assert.equal(job.eval_model, 'fake-model');
      assert.equal(job.eval_score, 88);
      assert.equal(job.verified_modality, 'real_remote');
      // La cita del modelo no es literal en el aviso; se usa la oración del aviso que respalda la modalidad.
      assert.equal(job.modality_evidence, 'Modalidad 100% remota.');

      // La clave escrita en la interfaz se usa de inmediato en el siguiente barrido.
      ctx.service.setKey({ scope: 'provider', id: 'compatible', apiKey: 'sk-compatible-0001' });
      // Oferta distinta (URL y título propios) para que no se deduplique con real-1.
      ctx.db.insertJob(rawJob({ external_id: 'real-2', title: 'Programador Python Senior', url: 'https://www.getonbrd.com/empleos/real-2' }));
      fake.calls.length = 0;
      const events2: ScanEvent[] = [];
      await ctx.service.startScan(startScanOpts({ mockAi: false, evalOnly: true }), (ev) => events2.push(ev));
      await waitFor(() => finishedOf(events2) !== undefined);
      assert.equal(finishedOf(events2)!.summary.evaluated, 1);
      assert.equal(fake.calls.length, 1);
      assert.equal(new Headers(fake.calls[0].init?.headers as HeadersInit).get('authorization'), 'Bearer sk-compatible-0001');
    } finally {
      ctx.close();
    }
  });
});

// ---------- Ofertas ----------

describe('AppService · ofertas', () => {
  it('jobsPayload, getJob y deleteJob operan sobre la base', () => {
    const ctx = makeService();
    try {
      const a = ctx.db.insertJob(rawJob({ external_id: 'a', title: 'Programador A' }));
      const b = ctx.db.insertJob(rawJob({ external_id: 'b', title: 'Programador B', url: 'https://www.getonbrd.com/empleos/b' }));
      const p0 = ctx.service.jobsPayload();
      assert.equal(p0.jobs.length, 2);
      assert.equal(p0.pending, 2);
      assert.equal(p0.counts.none, 2);
      assert.equal(p0.counts.real_remote, 0);

      assert.equal(ctx.service.getJob(a.id)?.title, 'Programador A');
      assert.equal(ctx.service.getJob(999_999), null);
      assert.equal(ctx.service.getJob(Number.NaN), null);

      const p1 = ctx.service.deleteJob(a.id);
      assert.equal(p1.jobs.length, 1);
      assert.equal(p1.jobs[0].id, b.id);
      assert.equal(ctx.service.getJob(a.id), null);
      // Borrar un id inexistente no falla.
      assert.equal(ctx.service.deleteJob(123_456).jobs.length, 1);
      assert.equal(ctx.db.allJobs().length, 1);
    } finally {
      ctx.close();
    }
  });
});

// ---------- CV ----------

function insertJob(ctx: Ctx, over: Partial<RawJob> = {}) {
  const res = ctx.db.insertJob(rawJob(over));
  return ctx.db.getJob(res.id)!;
}

describe('AppService · perfiles de CV', () => {
  it('importCvProfile sin diálogo disponible devuelve error', async () => {
    const ctx = makeService();
    try {
      assert.deepEqual(await ctx.service.importCvProfile(), { error: 'El diálogo de archivos no está disponible.' });
    } finally {
      ctx.close();
    }
  });

  it('importCvProfile: cancelar no guarda nada; un error del diálogo se informa', async () => {
    const cancelado = makeService({ pickOpenFile: async () => null });
    try {
      assert.deepEqual(await cancelado.service.importCvProfile(), { canceled: true });
      assert.deepEqual(cancelado.service.listCvProfiles(), []);
    } finally {
      cancelado.close();
    }

    const falla = makeService({
      pickOpenFile: async () => {
        throw new Error('diálogo caído');
      },
    });
    try {
      assert.deepEqual(await falla.service.importCvProfile(), { error: 'diálogo caído' });
    } finally {
      falla.close();
    }
  });

  it('importa un .txt, lo estructura y lo guarda con el nombre del archivo', async () => {
    const tmp = tempDir();
    const ruta = tmp.file('CV Ana Pérez.txt');
    await writeFile(ruta, CV_TEXT, 'utf8');
    const ctx = makeService({ pickOpenFile: async () => ruta });
    try {
      const res = await ctx.service.importCvProfile();
      assert.ok(res.profile, `error inesperado: ${res.error}`);
      const p = res.profile!;
      assert.equal(p.name, 'CV Ana Pérez');
      assert.equal(p.data.full_name, 'Ana Pérez Soto');
      assert.equal(p.data.email, 'ana.perez@example.cl');
      assert.equal(p.data.phone, '+56 9 6123 4567');
      assert.deepEqual(p.data.links, ['https://github.com/anaperez']);
      assert.deepEqual(p.data.skills, ['Rust', 'PostgreSQL', 'Docker', 'Python', 'Git']);
      assert.equal(p.data.experience.length, 1);
      assert.equal(p.data.experience[0].company, 'Andes Fintech S.A.');
      assert.equal(p.data.education.length, 1);
      assert.equal(p.data.raw_text, CV_TEXT);
      assert.ok(p.id > 0);

      // Queda listado y recuperable.
      const lista = ctx.service.listCvProfiles();
      assert.equal(lista.length, 1);
      assert.equal(lista[0].id, p.id);
      assert.deepEqual(ctx.db.getCvProfile(p.id)?.data, p.data);
    } finally {
      ctx.close();
      tmp.cleanup();
    }
  });

  it('un formato no soportado (o un archivo inexistente) devuelve error y no guarda perfil', async () => {
    const tmp = tempDir();
    try {
      const pdf = tmp.file('cv.pdf');
      await writeFile(pdf, '%PDF-1.4', 'utf8');
      const ctxPdf = makeService({ pickOpenFile: async () => pdf });
      try {
        const res = await ctxPdf.service.importCvProfile();
        assert.equal(res.profile, undefined);
        assert.equal(res.error, 'Formato no soportado: «.pdf». Usa .docx, .txt o .md.');
        assert.deepEqual(ctxPdf.service.listCvProfiles(), []);
      } finally {
        ctxPdf.close();
      }

      const ctxDoc = makeService({ pickOpenFile: async () => tmp.file('cv.doc') });
      try {
        const res = await ctxDoc.service.importCvProfile();
        assert.match(res.error ?? '', /El formato \.doc antiguo no se puede leer/);
      } finally {
        ctxDoc.close();
      }

      const ctxFalta = makeService({ pickOpenFile: async () => tmp.file('no-existe.txt') });
      try {
        const res = await ctxFalta.service.importCvProfile();
        assert.ok(res.error, 'debe devolver error');
        assert.equal(res.profile, undefined);
        assert.deepEqual(ctxFalta.service.listCvProfiles(), []);
      } finally {
        ctxFalta.close();
      }
    } finally {
      tmp.cleanup();
    }
  });

  it('saveCvProfile crea, actualiza y normaliza los datos; sin nombre usa «CV sin nombre»', () => {
    const ctx = makeService();
    try {
      const creado = ctx.service.saveCvProfile({
        name: '  Base  ',
        data: { ...CV_DATA, full_name: '  Ana Pérez  ', skills: [' Rust ', '', 'SQL'] },
      });
      assert.ok(creado.id > 0);
      assert.equal(creado.name, 'Base');
      assert.equal(creado.data.full_name, 'Ana Pérez');
      assert.deepEqual(creado.data.skills, ['Rust', 'SQL']);

      const actualizado = ctx.service.saveCvProfile({
        id: creado.id,
        name: '   ',
        data: { ...creado.data, headline: 'Backend Senior' },
      });
      assert.equal(actualizado.id, creado.id);
      assert.equal(actualizado.name, 'CV sin nombre');
      assert.equal(actualizado.data.headline, 'Backend Senior');
      assert.equal(ctx.service.listCvProfiles().length, 1);

      const segundo = ctx.service.saveCvProfile({ name: 'Otro', data: { ...CV_DATA, full_name: 'Luis' } });
      assert.notEqual(segundo.id, creado.id);
      assert.equal(ctx.service.listCvProfiles().length, 2);

      ctx.service.deleteCvProfile(creado.id);
      assert.deepEqual(ctx.service.listCvProfiles().map((p) => p.id), [segundo.id]);
      // Borrar un perfil inexistente no falla.
      ctx.service.deleteCvProfile(999_999);
      assert.equal(ctx.service.listCvProfiles().length, 1);
    } finally {
      ctx.close();
    }
  });
});

describe('AppService · adaptar CV', () => {
  it('tailorCv valida que existan el perfil y la oferta', async () => {
    const ctx = makeService();
    try {
      assert.deepEqual(await ctx.service.tailorCv({ profileId: 1, jobId: 1, mockAi: true }), {
        ok: false,
        error: 'Elige un perfil de CV (importa uno si aún no tienes).',
      });
      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      assert.deepEqual(await ctx.service.tailorCv({ profileId: perfil.id, jobId: 99, mockAi: true }), {
        ok: false,
        error: 'La oferta seleccionada ya no existe.',
      });
      assert.deepEqual(ctx.service.listTailoredCvs(), []);
    } finally {
      ctx.close();
    }
  });

  it('con mockAi genera una propuesta simulada, la guarda y la reemplaza si se repite', async () => {
    const ctx = makeService();
    try {
      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      const job = insertJob(ctx, { title: 'Programador Full-Stack JavaScript', company: 'Retail Norte' });

      const res = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: true });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.model, 'mock');
      const t = res.tailored!;
      assert.ok(t.id > 0);
      assert.equal(t.job_id, job.id);
      assert.equal(t.profile_id, perfil.id);
      assert.equal(t.title, 'Programador Full-Stack JavaScript');
      assert.equal(t.company, 'Retail Norte');
      assert.equal(t.file_path, null);
      // La propuesta simulada conserva el CV base y lo indica en las notas.
      assert.equal(t.data.summary, CV_DATA.summary);
      assert.deepEqual(t.data.skills_order, CV_DATA.skills);
      assert.deepEqual(t.data.experience, CV_DATA.experience);
      assert.match(t.data.notes, /Modo simulado: no se adaptó el CV a «Programador Full-Stack JavaScript» en Retail Norte/);

      // Repetir actualiza la misma versión, no crea otra.
      const res2 = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: true });
      assert.equal(res2.ok, true);
      assert.equal(res2.tailored!.id, t.id);
      assert.equal(ctx.service.listTailoredCvs().length, 1);
      // El CV base no se modificó.
      assert.deepEqual(ctx.db.getCvProfile(perfil.id)?.data, CV_DATA);
    } finally {
      ctx.close();
    }
  });

  it('con IA real sin configurar devuelve el error del proveedor y no guarda nada', async () => {
    const ctx = makeService();
    try {
      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      const job = insertJob(ctx);
      ctx.service.setActiveProvider('openai');
      ctx.service.saveProvider({ id: 'openai', baseUrl: '', model: 'gpt-x' });

      const res = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: false });
      assert.deepEqual(res, { ok: false, error: 'IA: OpenAI necesita una API key.' });
      assert.deepEqual(ctx.service.listTailoredCvs(), []);
    } finally {
      ctx.close();
    }
  });

  it('con IA real usa la clave recién guardada, envía el CV y la oferta, y guarda la propuesta normalizada', async () => {
    const fake = fakeFetch((url, init) => {
      if (url !== 'https://fake.local/v1/chat/completions') return jsonResponse({ error: 'no encontrado' }, 404);
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        model: string;
        messages: { role: string; content: string }[];
        response_format?: { type: string };
      };
      assert.equal(body.model, 'fake-model');
      assert.equal(body.response_format?.type, 'json_object');
      const system = body.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
      assert.match(system, /currículum|CV|hoja de vida/i);
      // El prompt incluye el CV base y la oferta.
      assert.ok(user.includes('Ana Pérez'));
      assert.ok(user.includes('Programador Rust Senior'));
      assert.ok(user.includes('Andes Fintech'));
      const propuesta: Partial<CvProposalData> = {
        summary: 'Desarrolladora backend con foco en Rust y pagos.',
        experience: [
          { role: 'Cargo inventado', company: 'Otra', period: '1999', bullets: ['b1 enfocado en Rust', 'b2 con métricas'] },
          { role: 'Sr', company: 'Beta', period: '2020 - 2022', bullets: [] },
        ],
        skills_order: ['Rust', 'Kubernetes', 'SQL', 'Git', 'rust'],
        keywords_added: ['Kubernetes', '', 'Rust'],
        gaps: ['Kubernetes en producción'],
        notes: 'Destaca la experiencia en pagos.',
      };
      return jsonResponse({
        model: 'fake-model-2026',
        choices: [{ message: { content: '```json\n' + JSON.stringify(propuesta) + '\n```' } }],
      });
    });
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.setActiveProvider('compatible');
      ctx.service.saveProvider({ id: 'compatible', baseUrl: 'https://fake.local/v1', model: 'fake-model' });
      // La clave se escribe en la interfaz después de guardar la configuración.
      ctx.service.setKey({ scope: 'provider', id: 'compatible', apiKey: 'sk-compatible-adaptar' });

      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      const job = insertJob(ctx, { title: 'Programador Rust Senior', company: 'Andes Fintech' });

      const res = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: false });
      assert.equal(res.ok, true, res.error);
      assert.equal(res.model, 'fake-model-2026');
      const t = res.tailored!;
      assert.equal(t.title, 'Programador Rust Senior');
      assert.equal(t.company, 'Andes Fintech');

      // Propuesta normalizada tal como la devolvió el modelo (se aplica al exportar, no al guardar).
      assert.equal(t.data.summary, 'Desarrolladora backend con foco en Rust y pagos.');
      assert.deepEqual(t.data.skills_order, ['Rust', 'Kubernetes', 'SQL', 'Git', 'Rust']);
      assert.deepEqual(t.data.keywords_added, ['Kubernetes', 'Rust']);
      assert.deepEqual(t.data.gaps, ['Kubernetes en producción']);
      assert.equal(t.data.notes, 'Destaca la experiencia en pagos.');
      assert.equal(t.data.experience.length, 2);
      assert.equal(t.data.experience[0].role, 'Cargo inventado');
      assert.deepEqual(t.data.experience[0].bullets, ['b1 enfocado en Rust', 'b2 con métricas']);
      // La segunda experiencia sin viñetas conserva las del CV base.
      assert.deepEqual(t.data.experience[1].bullets, ['c1']);

      // Se envió la clave descifrada y una única petición.
      assert.equal(fake.calls.length, 1);
      assert.equal(new Headers(fake.calls[0].init?.headers as HeadersInit).get('authorization'), 'Bearer sk-compatible-adaptar');
      // El CV base sigue intacto.
      assert.deepEqual(ctx.db.getCvProfile(perfil.id)?.data, CV_DATA);
    } finally {
      ctx.close();
    }
  });

  it('con IA real, un error del proveedor se devuelve como ok:false', async () => {
    const fake = fakeFetch(() => jsonResponse({ error: { message: 'cuota agotada' } }, 429));
    const ctx = makeService({ fetchImpl: fake.fetchImpl });
    try {
      ctx.service.setActiveProvider('compatible');
      ctx.service.saveProvider({ id: 'compatible', baseUrl: 'https://fake.local/v1', model: 'fake-model' });
      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      const job = insertJob(ctx);
      const res = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: false });
      assert.equal(res.ok, false);
      assert.match(res.error ?? '', /429/);
      assert.match(res.error ?? '', /cuota agotada/);
      assert.deepEqual(ctx.service.listTailoredCvs(), []);
    } finally {
      ctx.close();
    }
  });
});

describe('AppService · exportar CV adaptado', () => {
  async function prepare(ctx: Ctx, profileName = 'Ana Pérez') {
    const perfil = ctx.service.saveCvProfile({ name: profileName, data: CV_DATA });
    const job = insertJob(ctx, { title: 'Programador Rust', company: 'Andes/Fintech' });
    const res = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: true });
    assert.equal(res.ok, true, res.error);
    return { perfil, job, tailored: res.tailored! };
  }

  it('valida que existan la versión, el CV base y el diálogo de guardado', async () => {
    const ctx = makeService();
    try {
      assert.deepEqual(await ctx.service.exportTailoredCv({ tailoredId: 123, format: 'txt' }), {
        saved: false,
        error: 'La versión adaptada ya no existe.',
      });

      const { perfil, tailored } = await prepare(ctx);
      // Sin diálogo de guardado disponible.
      assert.deepEqual(await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'txt' }), {
        saved: false,
        error: 'El diálogo de guardado no está disponible.',
      });

      // Si se borra el CV base, la versión adaptada queda huérfana.
      ctx.service.deleteCvProfile(perfil.id);
      assert.deepEqual(await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'docx' }), {
        saved: false,
        error: 'El CV base de esta versión fue eliminado. Importa el CV de nuevo y vuelve a adaptarlo.',
      });
    } finally {
      ctx.close();
    }
  });

  it('cancelar el diálogo devuelve canceled:true sin escribir ni tocar la versión', async () => {
    const ctx = makeService({ pickSaveFile: async () => null });
    try {
      const { tailored } = await prepare(ctx);
      assert.deepEqual(await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'docx' }), {
        saved: false,
        canceled: true,
      });
      assert.equal(ctx.db.getTailoredCv(tailored.id)?.file_path, null);
    } finally {
      ctx.close();
    }
  });

  it('exporta .txt con un nombre de archivo seguro y registra la ruta en la versión', async () => {
    const tmp = tempDir();
    const pedidos: { defaultName: string; extension: string }[] = [];
    let destino = tmp.file('salida.txt');
    const ctx = makeService({
      pickSaveFile: async (defaultName, extension) => {
        pedidos.push({ defaultName, extension });
        return destino;
      },
    });
    try {
      const { tailored } = await prepare(ctx);
      const res = await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'txt' });
      assert.deepEqual(res, { saved: true, path: destino });

      // El nombre propuesto es seguro: los «/» de la empresa no se convierten en carpetas.
      assert.deepEqual(pedidos, [{ defaultName: 'Ana Pérez - Programador Rust (Andes Fintech).txt', extension: 'txt' }]);

      const text = await readFile(destino, 'utf8');
      assert.ok(text.startsWith('# Ana Pérez\n'));
      assert.ok(text.includes('## Experiencia'));
      assert.ok(text.includes('## Habilidades'));
      assert.ok(text.includes('Desarrolladora Backend'));
      assert.equal(ctx.db.getTailoredCv(tailored.id)?.file_path, destino);

      // La versión adaptada usa el resumen/viñetas de la propuesta al exportar.
      assert.ok(text.includes('### Dev — ACME (2022 - 2024)\n- b1\n- b2\n'));

      // Cambiar de formato reutiliza el registro y actualiza la ruta.
      destino = tmp.file('salida.docx');
      const res2 = await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'docx' });
      assert.deepEqual(res2, { saved: true, path: destino });
      assert.equal(pedidos[1].defaultName, 'Ana Pérez - Programador Rust (Andes Fintech).docx');
      assert.equal(pedidos[1].extension, 'docx');
      assert.equal(ctx.db.getTailoredCv(tailored.id)?.file_path, destino);
    } finally {
      ctx.close();
      tmp.cleanup();
    }
  });

  it('exporta .docx válido y aplica la propuesta al CV base (conserva cargo, empresa y período)', async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        model: 'fake-model',
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: 'Resumen adaptado a la oferta.',
                experience: [
                  { role: 'CTO', company: 'Inventada', period: '1999', bullets: ['Logro reescrito 1', 'Logro reescrito 2'] },
                  { role: 'Sr', company: 'Beta', period: '2020 - 2022', bullets: [] },
                  { role: 'Extra', company: 'Extra', period: '', bullets: ['no debe aparecer'] },
                ],
                skills_order: ['Kubernetes', 'Git', 'Rust', 'SQL'],
                keywords_added: ['Kubernetes'],
                gaps: [],
                notes: 'nota interna que no va al archivo',
              }),
            },
          },
        ],
      }),
    );
    const tmp = tempDir();
    const destino = tmp.file('adaptado.docx');
    const ctx = makeService({ fetchImpl: fake.fetchImpl, pickSaveFile: async () => destino });
    try {
      ctx.service.setActiveProvider('compatible');
      ctx.service.saveProvider({ id: 'compatible', baseUrl: 'https://fake.local/v1', model: 'fake-model' });
      ctx.service.setKey({ scope: 'provider', id: 'compatible', apiKey: 'sk-compatible-export' });
      const perfil = ctx.service.saveCvProfile({ name: 'Ana Pérez', data: CV_DATA });
      const job = insertJob(ctx, { title: 'Programador Rust', company: 'Andes Fintech' });
      const t = await ctx.service.tailorCv({ profileId: perfil.id, jobId: job.id, mockAi: false });
      assert.equal(t.ok, true, t.error);

      const res = await ctx.service.exportTailoredCv({ tailoredId: t.tailored!.id, format: 'docx' });
      assert.deepEqual(res, { saved: true, path: destino });

      const buf = await readFile(destino);
      assert.equal(buf[0], 0x50);
      assert.equal(buf[1], 0x4b);

      // Se relee el .docx para comprobar el contenido aplicado.
      const { importCvFile } = await import('../src/core/cv/docx.ts');
      const releido = await importCvFile(destino);
      const texto = releido.raw_text ?? '';
      assert.ok(texto.includes('Resumen adaptado a la oferta.'), texto);
      assert.ok(texto.includes('Logro reescrito 1'));
      assert.ok(texto.includes('Logro reescrito 2'));
      assert.match(texto, /ACME[\s\S]*Dev/, 'se conserva el cargo y la empresa del CV base (Harvard: empresa y luego cargo)');
      assert.ok(!texto.includes('CTO'), 'no se reemplaza el cargo por el que inventó el modelo');
      assert.ok(!texto.includes('Inventada'));
      assert.ok(!texto.includes('no debe aparecer'), 'no se agregan puestos que no están en el CV base');
      assert.ok(!texto.includes('nota interna'), 'las notas de la IA no van al CV');
      // Habilidades: solo las del CV base, reordenadas; Kubernetes no se agrega.
      assert.match(texto, /Habilidades: Git, Rust, SQL/);
      assert.ok(!texto.includes('Kubernetes'));

      // El CV base guardado no cambió.
      assert.deepEqual(ctx.db.getCvProfile(perfil.id)?.data, CV_DATA);
    } finally {
      ctx.close();
      tmp.cleanup();
    }
  });

  it('un error al escribir el archivo se devuelve como saved:false y no registra ruta', async () => {
    const tmp = tempDir();
    const ctx = makeService({
      // Carpeta que no existe: la escritura falla.
      pickSaveFile: async () => tmp.file('carpeta-que-no-existe/adaptado.txt'),
    });
    try {
      const { tailored } = await prepare(ctx);
      const res = await ctx.service.exportTailoredCv({ tailoredId: tailored.id, format: 'txt' });
      assert.equal(res.saved, false);
      assert.ok(res.error && res.error.length > 0);
      assert.equal(ctx.db.getTailoredCv(tailored.id)?.file_path, null);
    } finally {
      ctx.close();
      tmp.cleanup();
    }
  });

  it('exportTailoredCv sin perfil asociado (profile_id null) lo indica', async () => {
    const ctx = makeService({ pickSaveFile: async () => null });
    try {
      const id = ctx.db.saveTailoredCv({
        job_id: null,
        profile_id: null,
        title: 'Programador Rust',
        company: 'Andes',
        data: { summary: 'x', experience: [], skills_order: [], keywords_added: [], gaps: [], notes: '' },
      });
      assert.deepEqual(await ctx.service.exportTailoredCv({ tailoredId: id, format: 'docx' }), {
        saved: false,
        error: 'La versión no tiene un CV base asociado.',
      });
    } finally {
      ctx.close();
    }
  });
});

describe('AppService · limpieza de versiones adaptadas y openExported', () => {
  it('deleteTailoredCv borra solo la versión indicada', async () => {
    const ctx = makeService();
    try {
      const perfil = ctx.service.saveCvProfile({ name: 'Base', data: CV_DATA });
      const jobA = insertJob(ctx, { external_id: 'a', title: 'Programador A' });
      const jobB = insertJob(ctx, { external_id: 'b', title: 'Programador B', url: 'https://www.getonbrd.com/empleos/b' });
      const a = await ctx.service.tailorCv({ profileId: perfil.id, jobId: jobA.id, mockAi: true });
      const b = await ctx.service.tailorCv({ profileId: perfil.id, jobId: jobB.id, mockAi: true });
      assert.equal(ctx.service.listTailoredCvs().length, 2);

      ctx.service.deleteTailoredCv(a.tailored!.id);
      assert.deepEqual(ctx.service.listTailoredCvs().map((t) => t.id), [b.tailored!.id]);
      // Borrar un id inexistente no falla.
      ctx.service.deleteTailoredCv(999_999);
      assert.equal(ctx.service.listTailoredCvs().length, 1);
    } finally {
      ctx.close();
    }
  });

  it('openExported delega en openPath si está disponible y no falla si no', async () => {
    const abiertos: string[] = [];
    const con = makeService({ openPath: async (p) => void abiertos.push(p) });
    try {
      await con.service.openExported('/tmp/cv.docx');
      assert.deepEqual(abiertos, ['/tmp/cv.docx']);
    } finally {
      con.close();
    }
    const sin = makeService();
    try {
      await sin.service.openExported('/tmp/cv.docx');
    } finally {
      sin.close();
    }
  });
});
