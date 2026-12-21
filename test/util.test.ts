//! Palabras clave tolerantes y utilidades de texto, URL y concurrencia.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { firstMatchingKeyword, foldedMatches, keywordStem, matchesAnyKeyword, textMatchesKeyword } from '../src/core/keywords.ts';
import {
  asStringArray,
  canonicalUrl,
  decodeEntities,
  extractJson,
  fold,
  mapPool,
  sentenceContaining,
  sha1,
  stripHtml,
  toIsoDate,
  truncate,
} from '../src/core/util.ts';

describe('keywords', () => {
  it('empareja género, plural y derivados por prefijo', () => {
    assert.equal(textMatchesKeyword('Desarrollador Backend en Programación', 'programador'), true);
    assert.equal(textMatchesKeyword('Buscamos programadora full stack', 'programador'), true);
    assert.equal(textMatchesKeyword('Ingeniera Desarrolladora de Software', 'desarrollador'), true);
    assert.equal(textMatchesKeyword('Diseñador gráfico', 'programador'), false);
  });

  it('ignora mayúsculas y tildes', () => {
    assert.equal(textMatchesKeyword('ANÁLISIS DE DATOS', 'analisis'), true);
    assert.equal(textMatchesKeyword('Programación en RUST', 'rust'), true);
    assert.equal(textMatchesKeyword('Desarrollador en Python', 'RUST'), false);
  });

  it('keywordStem acorta palabras largas y conserva las cortas', () => {
    assert.equal(keywordStem('rust'), 'rust');
    // Prefijo de hasta 8 letras: cubre derivados y género («programador», «programación», «programadora»).
    assert.equal(keywordStem('programador'), 'programa');
    assert.equal(keywordStem('desarrollador'), 'desarrol');
    assert.equal(keywordStem('  Programación '), 'programa');
  });

  it('respeta límites de palabra al inicio del prefijo', () => {
    // «rust» no debe encontrarse dentro de otra palabra (p. ej. «trust»).
    assert.equal(textMatchesKeyword('trust the process', 'rust'), false);
    assert.equal(foldedMatches('rust backend', 'rust'), true);
    assert.equal(foldedMatches('texto', '   '), false);
  });

  it('matchesAnyKeyword y firstMatchingKeyword', () => {
    assert.equal(matchesAnyKeyword('full stack con rust', ['python', 'rust']), true);
    assert.equal(matchesAnyKeyword('full stack con go', ['python', 'rust']), false);
    assert.equal(firstMatchingKeyword('full stack con rust', ['python', 'rust']), 'rust');
    assert.equal(firstMatchingKeyword('full stack con go', ['python', 'rust']), null);
  });
});

describe('texto', () => {
  it('fold pasa a minúsculas y quita diacríticos', () => {
    assert.equal(fold('Árbol ÑANDÚ'), 'arbol nandu');
  });

  it('stripHtml quita etiquetas, scripts y comentarios de lista, y decodifica entidades', () => {
    const html =
      '<p>Hola <b>mundo</b></p><script>alert(1)</script><ul><li>Uno</li><li>Dos</li></ul>' +
      '<p>Línea &amp; &#225; &lt;tag&gt; &nbsp;fin</p>';
    const text = stripHtml(html);
    assert.ok(text.includes('Hola mundo'));
    assert.ok(!text.includes('alert'));
    assert.ok(text.includes('• Uno'));
    assert.ok(text.includes('• Dos'));
    assert.ok(text.includes('Línea & á <tag>'));
    assert.equal(stripHtml(null), '');
    assert.equal(stripHtml(''), '');
  });

  it('decodeEntities reconoce entidades con nombre, decimales y hexadecimales', () => {
    assert.equal(decodeEntities('&amp; &#65; &#x41; &nbsp; &mdash;'), '& A A   —');
    assert.equal(decodeEntities('&desconocida;'), '&desconocida;');
    assert.equal(decodeEntities('&#999999999;'), '');
  });

  it('truncate corta y agrega puntos suspensivos', () => {
    assert.equal(truncate('hola mundo', 20), 'hola mundo');
    assert.equal(truncate('hola mundo', 5), 'hola…');
    assert.equal(truncate('hola mundo', 1), '…');
  });

  it('sentenceContaining devuelve la oración que contiene la aguja', () => {
    const text = 'Somos una empresa. Modalidad 100% remoto, teletrabajo desde Chile. Beneficios varios.';
    const s = sentenceContaining(text, '100% remoto');
    assert.equal(s, 'Modalidad 100% remoto, teletrabajo desde Chile.');
    assert.equal(sentenceContaining(text, 'inexistente'), '');
  });

  it('asStringArray normaliza arreglos y cadenas', () => {
    assert.deepEqual(asStringArray([' a ', 'b', '', null]), ['a', 'b']);
    assert.deepEqual(asStringArray(' texto '), ['texto']);
    assert.deepEqual(asStringArray(42), []);
    assert.deepEqual(asStringArray(undefined), []);
  });

  it('sha1 es estable', () => {
    assert.equal(sha1('abc'), sha1('abc'));
    assert.equal(sha1('abc').length, 40);
  });
});

describe('fechas y URLs', () => {
  it('toIsoDate acepta ISO, fechas legibles y epoch en segundos o milisegundos', () => {
    assert.equal(toIsoDate('2026-01-15T12:00:00Z'), '2026-01-15T12:00:00.000Z');
    assert.equal(toIsoDate(1_700_000_000), new Date(1_700_000_000_000).toISOString());
    assert.equal(toIsoDate(1_700_000_000_000), new Date(1_700_000_000_000).toISOString());
    assert.equal(toIsoDate('1700000000'), new Date(1_700_000_000_000).toISOString());
    assert.equal(toIsoDate(''), null);
    assert.equal(toIsoDate(null), null);
    assert.equal(toIsoDate('no es fecha'), null);
    assert.equal(toIsoDate(Number.NaN), null);
  });

  it('canonicalUrl quita fragmento, parámetros de seguimiento, barra final y normaliza el host', () => {
    assert.equal(
      canonicalUrl('https://Example.CL/empleos/1/?utm_source=x&gclid=1&ref=abc&id=7#top'),
      'https://example.cl/empleos/1?id=7',
    );
    assert.equal(canonicalUrl('http://example.cl/'), 'http://example.cl');
    assert.equal(canonicalUrl('ftp://example.cl/archivo'), null);
    assert.equal(canonicalUrl('javascript:alert(1)'), null);
    assert.equal(canonicalUrl('no-es-url'), null);
    assert.equal(canonicalUrl(''), null);
    assert.equal(canonicalUrl(undefined), null);
  });
});

describe('extractJson', () => {
  it('parsea JSON limpio, con cercas markdown y rodeado de texto', () => {
    assert.deepEqual(extractJson('{"a": 1}'), { a: 1 });
    assert.deepEqual(extractJson('```json\n{"a": 2}\n```'), { a: 2 });
    assert.deepEqual(extractJson('Aquí tienes el resultado:\n{"a": 3, "b": [1, 2]}\nEspero que sirva.'), { a: 3, b: [1, 2] });
    assert.deepEqual(extractJson('Lista:\n[1, 2, 3]'), [1, 2, 3]);
    assert.deepEqual(extractJson('\uFEFF{"ok": true}'), { ok: true });
  });

  it('lanza un error legible si no hay JSON válido', () => {
    assert.throws(() => extractJson('no hay nada aquí'), /no contiene JSON válido/);
  });
});

describe('mapPool', () => {
  it('preserva el orden y respeta el límite de concurrencia', async () => {
    let active = 0;
    let maxActive = 0;
    const out = await mapPool([30, 10, 20, 5, 1], 2, async (ms, i) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, ms));
      active--;
      return `${i}:${ms}`;
    });
    assert.deepEqual(out, ['0:30', '1:10', '2:20', '3:5', '4:1']);
    assert.ok(maxActive <= 2, `concurrencia máxima observada: ${maxActive}`);
  });

  it('con lista vacía devuelve lista vacía', async () => {
    assert.deepEqual(await mapPool([], 3, async () => 1), []);
  });

  it('propaga el primer error del worker', async () => {
    await assert.rejects(
      mapPool([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('fallo en 2');
        return n;
      }),
      /fallo en 2/,
    );
  });
});
