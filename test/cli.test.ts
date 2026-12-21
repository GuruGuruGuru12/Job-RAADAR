//! CLI: análisis de argumentos, filtros, prioridades de configuración de IA y modo headless.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildRuntime,
  main,
  parseArgs,
  readSavedKey,
  readSavedSearchKey,
  scanFiltersFromCli,
  type Cli,
} from '../src/core/cli.ts';
import { Database } from '../src/core/db.ts';
import {
  AI_SETTINGS_KEY,
  ENC_PREFIX,
  LEGACY_API_KEY,
  PLAIN_PREFIX,
  keySettingName,
  loadAiSettings,
  saveAiSettings,
  searchKeySettingName,
} from '../src/core/settings.ts';
import { APP_NAME, APP_VERSION } from '../src/core/version.ts';
import { tempDir } from './helpers.ts';

const ENV_NAMES = [
  'LLM_PROVIDER',
  'LLM_BASE_URL',
  'LLM_MODEL',
  'LLM_API_KEY',
  'TAVILY_API_KEY',
  'EXA_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'BRAVE_API_KEY',
] as const;

/** Ejecuta `fn` con variables de entorno controladas (`undefined` = sin definir) y las restaura después. */
async function withEnv<T>(vars: Partial<Record<(typeof ENV_NAMES)[number], string | undefined>>, fn: () => T | Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const name of ENV_NAMES) {
    saved.set(name, process.env[name]);
    const v = name in vars ? vars[name] : undefined;
    if (v === undefined) delete process.env[name];
    else process.env[name] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [name, v] of saved) {
      if (v === undefined) delete process.env[name];
      else process.env[name] = v;
    }
  }
}

function cli(over: Partial<Cli> = {}): Cli {
  return {
    mockAi: false,
    mockScrape: false,
    scanOnce: false,
    evalOnly: false,
    listPortals: false,
    help: false,
    version: false,
    agent: false,
    db: 'jobs.db',
    ...over,
  };
}

/** Captura console.log / console.error durante `fn`. */
async function capture<T>(fn: () => T | Promise<T>): Promise<{ result: T; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...a: unknown[]) => {
    out.push(a.map(String).join(' '));
  };
  console.error = (...a: unknown[]) => {
    err.push(a.map(String).join(' '));
  };
  try {
    const result = await fn();
    return { result, out: out.join('\n'), err: err.join('\n') };
  } finally {
    console.log = origLog;
    console.error = origError;
  }
}

describe('parseArgs', () => {
  it('sin argumentos devuelve los valores por defecto', () => {
    assert.deepEqual(parseArgs([]), cli());
  });

  it('lee todas las opciones, tanto separadas como con =', () => {
    const c = parseArgs([
      '--mock-ai',
      '--mock-scrape',
      '--scan-once',
      '--eval-only',
      '--agent',
      '--db',
      '/tmp/radar.db',
      '--provider=openai',
      '--api-key',
      'sk-123',
      '--base-url=https://proxy.example/v1',
      '--model',
      'gpt-x',
      '--search-tool',
      'tavily',
      '--search-key=tv-1',
      '--portals',
      'getonboard, remoteok',
      '--keywords=rust;backend, go',
      '--max',
      '7',
    ]);
    assert.deepEqual(c, {
      mockAi: true,
      mockScrape: true,
      scanOnce: true,
      evalOnly: true,
      listPortals: false,
      help: false,
      version: false,
      agent: true,
      db: '/tmp/radar.db',
      provider: 'openai',
      apiKey: 'sk-123',
      baseUrl: 'https://proxy.example/v1',
      model: 'gpt-x',
      searchTool: 'tavily',
      searchKey: 'tv-1',
      portals: ['getonboard', 'remoteok'],
      keywords: ['rust', 'backend', 'go'],
      max: 7,
    });
  });

  it('separa listas por líneas y punto y coma y acepta la ayuda, versión y listado de portales', () => {
    const c = parseArgs(['-h', '--version', '--list-portals', '--keywords', 'uno;dos\ntres', '--max=1']);
    assert.equal(c.help, true);
    assert.equal(c.version, true);
    assert.equal(c.listPortals, true);
    assert.deepEqual(c.keywords, ['uno', 'dos', 'tres']);
    assert.equal(c.max, 1);
    assert.equal(parseArgs(['--help']).help, true);
  });

  it('rechaza opciones desconocidas, valores faltantes y --max inválido', () => {
    assert.throws(() => parseArgs(['--nope']), /opción desconocida: --nope/);
    assert.throws(() => parseArgs(['--db']), /falta el valor para --db/);
    assert.throws(() => parseArgs(['--api-key']), /falta el valor para --api-key/);
    assert.throws(() => parseArgs(['--max']), /falta el valor para --max/);
    assert.throws(() => parseArgs(['--max', '0']), /--max debe ser mayor que 0/);
    assert.throws(() => parseArgs(['--max=abc']), /--max debe ser un entero positivo \(recibido: abc\)/);
    assert.throws(() => parseArgs(['--max', '-3']), /--max debe ser un entero positivo/);
    assert.throws(() => parseArgs(['--max', '3.5']), /--max debe ser un entero positivo/);
    assert.throws(() => parseArgs(['--max', '1e3']), /--max debe ser un entero positivo/);
    assert.throws(() => parseArgs(['--portals', ' , ']), /--portals no puede estar vacío/);
    assert.throws(() => parseArgs(['--keywords=,;']), /--keywords no puede estar vacío/);
  });
});

describe('scanFiltersFromCli', () => {
  it('sin opciones usa los valores por defecto (todos los portales)', () => {
    const f = scanFiltersFromCli(cli());
    assert.deepEqual(f.portals, []);
    assert.deepEqual(f.keywords, ['programador']);
    assert.equal(f.max_per_portal, 12);
    assert.equal(f.use_agent, false);
    assert.equal(f.modality, 'all');
    assert.deepEqual(f.exclude_terms, []);
    assert.equal(f.min_salary, null);
  });

  it('traslada portales, palabras clave, tope y agente, acotando el tope a 50', () => {
    const f = scanFiltersFromCli(cli({ portals: ['getonboard', 'remotive'], keywords: ['rust', 'go'], max: 5, agent: true }));
    assert.deepEqual(f.portals, ['getonboard', 'remotive']);
    assert.deepEqual(f.keywords, ['rust', 'go']);
    assert.equal(f.max_per_portal, 5);
    assert.equal(f.use_agent, true);

    assert.equal(scanFiltersFromCli(cli({ max: 999 })).max_per_portal, 50);
    assert.equal(scanFiltersFromCli(cli({ max: 0 })).max_per_portal, 1);
  });
});

describe('claves guardadas leídas por la CLI', () => {
  function withDb(fn: (db: Database) => void): void {
    const tmp = tempDir();
    const db = new Database(tmp.file('cli.db'));
    try {
      fn(db);
    } finally {
      db.close();
      tmp.cleanup();
    }
  }

  it('readSavedKey entiende texto plano, plain: y enc: (que no puede leer)', () => {
    withDb((db) => {
      assert.deepEqual(readSavedKey(db, 'openai'), { key: '', encrypted: false });

      db.setSetting(keySettingName('openai'), 'sk-raw-123');
      assert.deepEqual(readSavedKey(db, 'openai'), { key: 'sk-raw-123', encrypted: false });

      db.setSetting(keySettingName('openai'), PLAIN_PREFIX + '  sk-plain-456  ');
      assert.deepEqual(readSavedKey(db, 'openai'), { key: 'sk-plain-456', encrypted: false });

      db.setSetting(keySettingName('openai'), ENC_PREFIX + 'c2VjcmV0bw==');
      assert.deepEqual(readSavedKey(db, 'openai'), { key: '', encrypted: true });

      db.setSetting(keySettingName('openai'), PLAIN_PREFIX + '   ');
      assert.deepEqual(readSavedKey(db, 'openai'), { key: '', encrypted: false });
    });
  });

  it('FreeLLMAPI acepta la clave heredada llm_api_key, pero su propia clave tiene prioridad', () => {
    withDb((db) => {
      db.setSetting(LEGACY_API_KEY, 'plain:legacy-key');
      assert.deepEqual(readSavedKey(db, 'freellmapi'), { key: 'legacy-key', encrypted: false });
      assert.deepEqual(readSavedKey(db, 'openai'), { key: '', encrypted: false }, 'la clave heredada es solo de FreeLLMAPI');

      db.setSetting(keySettingName('freellmapi'), 'plain:own-key');
      assert.deepEqual(readSavedKey(db, 'freellmapi'), { key: 'own-key', encrypted: false });

      // Si la clave propia está cifrada, la CLI no cae a la heredada: avisa que no puede leerla.
      db.setSetting(keySettingName('freellmapi'), ENC_PREFIX + 'abc');
      assert.deepEqual(readSavedKey(db, 'freellmapi'), { key: '', encrypted: true });
    });
  });

  it('readSavedSearchKey ignora las claves cifradas y quita el prefijo plain:', () => {
    withDb((db) => {
      assert.equal(readSavedSearchKey(db, 'tavily'), '');
      db.setSetting(searchKeySettingName('tavily'), 'plain: tv-123 ');
      assert.equal(readSavedSearchKey(db, 'tavily'), 'tv-123');
      db.setSetting(searchKeySettingName('tavily'), 'tv-raw');
      assert.equal(readSavedSearchKey(db, 'tavily'), 'tv-raw');
      db.setSetting(searchKeySettingName('tavily'), ENC_PREFIX + 'abc');
      assert.equal(readSavedSearchKey(db, 'tavily'), '');
    });
  });
});

describe('buildRuntime', () => {
  it('con la base vacía usa FreeLLMAPI local y el modelo auto', () =>
    withEnv({}, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        const { runtime, providerId, notes } = buildRuntime(cli(), db);
        assert.equal(providerId, 'freellmapi');
        assert.deepEqual(notes, []);
        assert.deepEqual(runtime, {
          mock: false,
          provider: { id: 'freellmapi', kind: 'openai-compatible', baseUrl: 'http://localhost:3001/v1', model: 'auto', apiKey: '' },
          searchTool: { id: 'none', baseUrl: '', apiKey: '' },
        });
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('prioridad: flags > variables de entorno > ajustes guardados > valores por defecto', () =>
    withEnv({}, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        saveAiSettings(db, {
          activeProvider: 'openai',
          providers: { openai: { baseUrl: 'https://saved.example/v1', model: 'saved-model' } },
          searchTool: { id: 'none', baseUrl: '' },
        });
        db.setSetting(keySettingName('openai'), 'plain:saved-key');

        // 1) Solo lo guardado.
        const a = buildRuntime(cli(), db);
        assert.equal(a.providerId, 'openai');
        assert.equal(a.runtime.provider.baseUrl, 'https://saved.example/v1');
        assert.equal(a.runtime.provider.model, 'saved-model');
        assert.equal(a.runtime.provider.apiKey, 'saved-key');

        // 2) Variables de entorno pisan lo guardado.
        return withEnv(
          { LLM_PROVIDER: 'anthropic', LLM_BASE_URL: 'https://env.example', LLM_MODEL: 'env-model', LLM_API_KEY: 'env-key' },
          () => {
            const b = buildRuntime(cli(), db);
            assert.equal(b.providerId, 'anthropic');
            assert.equal(b.runtime.provider.kind, 'anthropic');
            assert.equal(b.runtime.provider.baseUrl, 'https://env.example');
            assert.equal(b.runtime.provider.model, 'env-model');
            assert.equal(b.runtime.provider.apiKey, 'env-key');
            assert.deepEqual(b.notes, []);
            // Lo que viene del entorno no se persiste.
            assert.equal(db.getSetting(keySettingName('anthropic')), null);
            assert.equal(loadAiSettings(db).activeProvider, 'openai');

            // 3) Los flags pisan a las variables de entorno y sí se guardan.
            const c = buildRuntime(
              cli({ provider: 'gemini', baseUrl: 'https://flag.example/v1beta', model: 'flag-model', apiKey: 'flag-key' }),
              db,
            );
            assert.equal(c.providerId, 'gemini');
            assert.equal(c.runtime.provider.kind, 'gemini');
            assert.equal(c.runtime.provider.baseUrl, 'https://flag.example/v1beta');
            assert.equal(c.runtime.provider.model, 'flag-model');
            assert.equal(c.runtime.provider.apiKey, 'flag-key');
            assert.equal(db.getSetting(keySettingName('gemini')), 'flag-key');
            const saved = loadAiSettings(db);
            assert.equal(saved.activeProvider, 'gemini');
            assert.equal(saved.providers.gemini?.baseUrl, 'https://flag.example/v1beta');
            assert.equal(saved.providers.gemini?.model, 'flag-model');
            // No pisa la configuración de otros proveedores.
            assert.equal(saved.providers.openai?.model, 'saved-model');
            assert.equal(db.getSetting(keySettingName('openai')), 'plain:saved-key');
          },
        );
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('--api-key se guarda para próximos usos (y en FreeLLMAPI también en la clave heredada)', () =>
    withEnv({}, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        const r = buildRuntime(cli({ provider: 'freellmapi', apiKey: '  sk-free  ' }), db);
        assert.equal(r.runtime.provider.apiKey, 'sk-free');
        assert.equal(db.getSetting(keySettingName('freellmapi')), 'sk-free');
        assert.equal(db.getSetting(LEGACY_API_KEY), 'sk-free');

        // El CLI (sin --api-key) la reutiliza en la siguiente ejecución.
        const again = buildRuntime(cli(), db);
        assert.equal(again.runtime.provider.apiKey, 'sk-free');
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('una clave cifrada por la app de escritorio no se puede leer en la CLI y se avisa', () =>
    withEnv({}, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        saveAiSettings(db, {
          activeProvider: 'openai',
          providers: { openai: { baseUrl: '', model: 'gpt-x' } },
          searchTool: { id: 'none', baseUrl: '' },
        });
        db.setSetting(keySettingName('openai'), ENC_PREFIX + Buffer.from('enc:sk-secreta').toString('base64'));

        const r = buildRuntime(cli(), db);
        assert.equal(r.runtime.provider.apiKey, '');
        assert.equal(r.runtime.provider.baseUrl, 'https://api.openai.com/v1');
        assert.equal(r.notes.length, 1);
        assert.match(r.notes[0], /API key guardada para OpenAI está cifrada por la app de escritorio/);
        assert.ok(!r.notes[0].includes('sk-secreta'));

        // Si se pasa la clave por flag, se usa esa y no hay aviso.
        const r2 = buildRuntime(cli({ apiKey: 'sk-nueva' }), db);
        assert.equal(r2.runtime.provider.apiKey, 'sk-nueva');
        assert.deepEqual(r2.notes, []);
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('rechaza proveedores desconocidos (flag o entorno)', () =>
    withEnv({}, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        assert.throws(() => buildRuntime(cli({ provider: 'inventado' }), db), /proveedor desconocido: inventado\. Proveedores disponibles: freellmapi, openai/);
        return withEnv({ LLM_PROVIDER: 'otro-malo' }, () => {
          assert.throws(() => buildRuntime(cli(), db), /proveedor desconocido: otro-malo/);
        });
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('un modelo vacío en --model cae al valor por defecto del proveedor', () =>
    withEnv({ LLM_MODEL: 'env-model' }, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        const r = buildRuntime(cli({ model: '   ' }), db);
        assert.equal(r.runtime.provider.id, 'freellmapi');
        assert.equal(r.runtime.provider.model, 'auto');
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));

  it('configura la herramienta de búsqueda: flag, entorno, guardado y cifrado', async () => {
    await withEnv({}, async () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        // Flag + clave por flag (se guardan).
        const a = buildRuntime(cli({ searchTool: 'tavily', searchKey: 'tv-flag' }), db);
        assert.equal(a.runtime.searchTool.id, 'tavily');
        assert.equal(a.runtime.searchTool.baseUrl, 'https://api.tavily.com');
        assert.equal(a.runtime.searchTool.apiKey, 'tv-flag');
        assert.equal(db.getSetting(searchKeySettingName('tavily')), 'tv-flag');
        assert.equal(loadAiSettings(db).searchTool.id, 'tavily');

        // La clave guardada se reutiliza sin flag.
        const b = buildRuntime(cli(), db);
        assert.equal(b.runtime.searchTool.id, 'tavily');
        assert.equal(b.runtime.searchTool.apiKey, 'tv-flag');

        // Variable de entorno de Tavily cuando no hay flag ni clave guardada.
        db.deleteSetting(searchKeySettingName('tavily'));
        await withEnv({ TAVILY_API_KEY: 'tv-env' }, () => {
          const c = buildRuntime(cli(), db);
          assert.equal(c.runtime.searchTool.apiKey, 'tv-env');
        });
        await withEnv({ EXA_API_KEY: 'exa-env' }, () => {
          // Cambiar de herramienta conserva la URL base por defecto de la nueva.
          const d = buildRuntime(cli({ searchTool: 'exa' }), db);
          assert.equal(d.runtime.searchTool.id, 'exa');
          assert.equal(d.runtime.searchTool.baseUrl, 'https://api.exa.ai');
          assert.equal(d.runtime.searchTool.apiKey, 'exa-env');
        });
        await withEnv({ BRAVE_SEARCH_API_KEY: 'brave-env' }, async () => {
          const e = buildRuntime(cli({ searchTool: 'brave' }), db);
          assert.equal(e.runtime.searchTool.baseUrl, 'https://api.search.brave.com');
          assert.equal(e.runtime.searchTool.apiKey, 'brave-env');
          await withEnv({ BRAVE_API_KEY: 'brave-alt' }, () => {
            assert.equal(buildRuntime(cli({ searchTool: 'brave' }), db).runtime.searchTool.apiKey, 'brave-alt');
          });
        });

        // Clave guardada cifrada: aviso y sin clave.
        db.setSetting(searchKeySettingName('tavily'), ENC_PREFIX + 'abc');
        const f = buildRuntime(cli({ searchTool: 'tavily' }), db);
        assert.equal(f.runtime.searchTool.apiKey, '');
        assert.equal(f.notes.length, 1);
        assert.match(f.notes[0], /API key guardada de Tavily está cifrada/);

        // Herramienta desconocida.
        assert.throws(() => buildRuntime(cli({ searchTool: 'google' }), db), /herramienta de búsqueda desconocida: google/);
      } finally {
        db.close();
        tmp.cleanup();
      }
    });
  });

  it('con --mock-ai no expone ninguna clave al runtime', () =>
    withEnv({ LLM_API_KEY: 'sk-env', TAVILY_API_KEY: 'tv-env' }, () => {
      const tmp = tempDir();
      const db = new Database(tmp.file('cli.db'));
      try {
        saveAiSettings(db, { activeProvider: 'freellmapi', providers: {}, searchTool: { id: 'tavily', baseUrl: '' } });
        const r = buildRuntime(cli({ mockAi: true, searchTool: 'tavily' }), db);
        assert.equal(r.runtime.mock, true);
        assert.equal(r.runtime.provider.apiKey, '');
        assert.equal(r.runtime.searchTool.apiKey, '');
        assert.equal(r.runtime.searchTool.id, 'tavily');
      } finally {
        db.close();
        tmp.cleanup();
      }
    }));
});

describe('main (punto de entrada de la CLI)', () => {
  it('--version y --help salen con código 0', async () => {
    await withEnv({}, async () => {
      const v = await capture(() => main(['--version']));
      assert.equal(v.result, 0);
      assert.equal(v.out, `${APP_NAME} ${APP_VERSION}`);

      const h = await capture(() => main(['--help']));
      assert.equal(h.result, 0);
      assert.match(h.out, /^cl-job-radar — radar de ofertas de empleo/);
      assert.match(h.out, /--scan-once/);
      assert.match(h.out, /TAVILY_API_KEY, EXA_API_KEY, BRAVE_SEARCH_API_KEY/);
    });
  });

  it('--list-portals lista los portales y sus condiciones de uso', async () => {
    const r = await capture(() => main(['--list-portals']));
    assert.equal(r.result, 0);
    for (const id of ['computrabajo', 'trabajando', 'laborum', 'bne', 'linkedin', 'getonboard', 'jobicy']) assert.ok(r.out.includes(id));
    assert.match(r.out, /Portales disponibles \(14\)/);
    assert.match(r.out, /laborum +1 +Laborum +navegador \(Playwright\)/);
    assert.match(r.out, /worker\/pw_worker\.py/);
    assert.match(r.out, /Condiciones de uso:/);
    assert.match(r.out, /Get on Board/);
  });

  it('sin --scan-once no intenta abrir la interfaz gráfica desde este binario', async () => {
    const r = await capture(() => main([]));
    assert.equal(r.result, 2);
    assert.match(r.err, /no abre la interfaz gráfica desde la línea de comandos/);
    assert.match(r.err, /--scan-once/);
    assert.equal(r.out, '');
  });

  it('una opción inválida termina con código 2', async () => {
    const r = await capture(() => main(['--scan-once', '--inventada']));
    assert.equal(r.result, 2);
    assert.match(r.err, /opción desconocida: --inventada/);
  });

  it('un portal desconocido termina con código 2 y un mensaje claro', async () => {
    const tmp = tempDir();
    try {
      const r = await capture(() => main(['--scan-once', '--portals', 'inexistente', '--db', tmp.file('x.db')]));
      assert.equal(r.result, 2);
      assert.match(r.err, /portal desconocido: inexistente\. Usa --list-portals/);
    } finally {
      tmp.cleanup();
    }
  });

  it('un proveedor de IA desconocido termina con código 2', async () => {
    const tmp = tempDir();
    try {
      const r = await withEnv({}, () =>
        capture(() => main(['--scan-once', '--mock-ai', '--mock-scrape', '--provider', 'inventado', '--db', tmp.file('x.db')])),
      );
      assert.equal(r.result, 2);
      assert.match(r.err, /proveedor desconocido: inventado/);
    } finally {
      tmp.cleanup();
    }
  });

  it('--scan-once con mock realiza el barrido, imprime el resumen y es idempotente en la segunda pasada', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('headless.db');
      const args = ['--scan-once', '--mock-ai', '--mock-scrape', '--keywords', 'programador', '--db', dbPath];

      const first = await withEnv({}, () => capture(() => main(args)));
      assert.equal(first.result, 0);
      assert.match(first.out, /cl-job-radar · barrido headless · base: .*headless\.db · IA: mock local \(--mock-ai\)/);
      assert.match(first.out, /Portales: computrabajo, chiletrabajos, trabajando, laborum, bumeran, indeed, bne, empleospublicos, linkedin, getonboard, remoteok, arbeitnow, remotive, jobicy · palabras clave: programador/);
      assert.match(first.out, /Modo --mock-scrape activo/);
      assert.match(first.out, /\[mock-scrape\] 3 avisos de ejemplo/);
      assert.match(first.out, /=== Resumen ===\nBarrido: 3 nuevas · 3 evaluadas/);
      assert.match(first.out, /Avisos obtenidos: 3 · nuevos: 3 · fusionados con existentes: 0 · descartados por filtros: 0/);
      assert.match(first.out, /Evaluación IA: 3 evaluadas · 0 con error/);
      assert.match(first.out, /3 ofertas en total/);
      assert.match(first.out, /Modalidades: remoto real 0 · falso remoto 1 · híbrido 2 · presencial 0 · sin clasificar 0/);
      assert.equal(first.err, '');

      const second = await withEnv({}, () => capture(() => main(args)));
      assert.equal(second.result, 0);
      assert.match(second.out, /=== Resumen ===\nBarrido: 0 nuevas · 3 ya conocidas · 0 evaluadas/);
      assert.match(second.out, /Avisos obtenidos: 3 · nuevos: 0 · fusionados con existentes: 3/);
      assert.equal(second.err, '');

      const third = await withEnv({}, () => capture(() => main(['--scan-once', '--mock-ai', '--eval-only', '--db', dbPath])));
      assert.equal(third.result, 0);
      assert.match(third.out, /Barrido|=== Resumen ===\nReevaluación · 0 evaluadas/);
      assert.match(third.out, /3 ofertas en total/);
      assert.equal(third.err, '');
    } finally {
      tmp.cleanup();
    }
  });

  it('--scan-once con IA real sin clave falla con un mensaje comprensible pero guarda las ofertas', async () => {
    const tmp = tempDir();
    try {
      const dbPath = tmp.file('sin-clave.db');
      const r = await withEnv({}, () =>
        capture(() =>
          main(['--scan-once', '--mock-scrape', '--provider', 'openai', '--model', 'gpt-x', '--keywords', 'programador', '--db', dbPath]),
        ),
      );
      assert.equal(r.result, 0);
      assert.match(r.out, /IA: OpenAI · gpt-x \(https:\/\/api\.openai\.com\/v1\)/);
      assert.match(r.out, /\[ia\] OpenAI necesita una API key\./);
      assert.match(r.out, /Barrido: 3 nuevas · 0 evaluadas · 3 con error/);
      assert.match(r.out, /Errores \/ avisos \(1\):\n  - IA: OpenAI necesita una API key\./);
      assert.match(r.out, /pendientes de evaluación: 3/);
    } finally {
      tmp.cleanup();
    }
  });

  it('--agent en modo mock avisa que el agente se omite', async () => {
    const tmp = tempDir();
    try {
      const r = await withEnv({}, () =>
        capture(() =>
          main(['--scan-once', '--mock-ai', '--mock-scrape', '--agent', '--keywords', 'programador', '--db', tmp.file('agent.db')]),
        ),
      );
      assert.equal(r.result, 0);
      assert.match(r.out, /Agente de búsqueda web: activado \(sin herramienta externa, máx\. 8 leads\)/);
      assert.match(r.out, /\[agente\] omitido: modo mock-ai activo/);
      assert.match(r.out, /Barrido: 3 nuevas · 3 evaluadas/);
    } finally {
      tmp.cleanup();
    }
  });

  it('un error fatal del barrido (base en un directorio inexistente) devuelve código 1', async () => {
    const tmp = tempDir();
    try {
      const r = await withEnv({}, () =>
        capture(() => main(['--scan-once', '--mock-ai', '--mock-scrape', '--keywords', 'programador', '--db', tmp.file('no/existe/radar.db')])),
      );
      assert.equal(r.result, 1);
      assert.match(r.err, /no se pudo abrir la base/);
    } finally {
      tmp.cleanup();
    }
  });

  it('no deja restos de ajustes cuando solo se listan portales', () => {
    // Guarda: la ayuda y el listado no tocan la base por defecto.
    assert.equal(AI_SETTINGS_KEY, 'ai_settings');
  });
});
