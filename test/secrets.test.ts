//! Custodia de API keys: prefijos enc:/plain:, vaivén con safeStorage falso y prioridades.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Database } from '../src/core/db.ts';
import { ENC_PREFIX, PLAIN_PREFIX, keySettingName, searchKeySettingName } from '../src/core/settings.ts';
import { KeyVault, decodeStoredKey, encodeKeyForStorage } from '../src/main/secrets.ts';
import { fakeCrypto, tempDir } from './helpers.ts';

describe('decodeStoredKey', () => {
  const crypto = fakeCrypto();

  it('valores vacíos no cuentan como clave guardada', () => {
    for (const raw of [null, undefined, '', '   ', PLAIN_PREFIX, PLAIN_PREFIX + '   ']) {
      assert.deepEqual(decodeStoredKey(raw, crypto), { key: '', stored: false, encrypted: false, undecryptable: false });
    }
  });

  it('lee texto sin prefijo (CLI / versión Rust) y plain: como claves en claro', () => {
    assert.deepEqual(decodeStoredKey('sk-cli-123', crypto), { key: 'sk-cli-123', stored: true, encrypted: false, undecryptable: false });
    assert.deepEqual(decodeStoredKey('  sk-cli-123  ', null), { key: 'sk-cli-123', stored: true, encrypted: false, undecryptable: false });
    assert.deepEqual(decodeStoredKey(PLAIN_PREFIX + ' sk-plain ', null), { key: 'sk-plain', stored: true, encrypted: false, undecryptable: false });
  });

  it('descifra enc:<base64> con safeStorage disponible', () => {
    const stored = encodeKeyForStorage('sk-secreta-9876', crypto);
    assert.ok(stored.startsWith(ENC_PREFIX));
    assert.ok(!stored.includes('sk-secreta'), 'el valor guardado no debe contener la clave en claro');
    assert.deepEqual(decodeStoredKey(stored, crypto), { key: 'sk-secreta-9876', stored: true, encrypted: true, undecryptable: false });
  });

  it('marca como indescifrable una clave cifrada si no hay almacén seguro, si el descifrado falla o si queda vacía', () => {
    const stored = encodeKeyForStorage('sk-secreta', crypto);
    const locked = { key: '', stored: true, encrypted: true, undecryptable: true };
    assert.deepEqual(decodeStoredKey(stored, null), locked);
    assert.deepEqual(decodeStoredKey(stored, fakeCrypto({ available: false })), locked);
    assert.deepEqual(decodeStoredKey(stored, fakeCrypto({ failDecrypt: true })), locked);
    assert.deepEqual(decodeStoredKey(ENC_PREFIX + 'esto-no-es-base64-valido', crypto), locked);
    // Cifra un valor vacío: se considera bloqueada, no una clave válida.
    assert.deepEqual(decodeStoredKey(ENC_PREFIX + Buffer.from('enc:   ').toString('base64'), crypto), locked);
  });
});

describe('encodeKeyForStorage', () => {
  it('cifra con safeStorage cuando está disponible y recorta espacios', () => {
    const stored = encodeKeyForStorage('  sk-abc  ', fakeCrypto());
    assert.equal(stored, ENC_PREFIX + Buffer.from('enc:sk-abc').toString('base64'));
  });

  it('usa plain: si no hay almacén seguro o si el cifrado lanza un error', () => {
    assert.equal(encodeKeyForStorage(' sk-abc ', null), PLAIN_PREFIX + 'sk-abc');
    assert.equal(encodeKeyForStorage('sk-abc', fakeCrypto({ available: false })), PLAIN_PREFIX + 'sk-abc');
    assert.equal(encodeKeyForStorage('sk-abc', fakeCrypto({ failEncrypt: true })), PLAIN_PREFIX + 'sk-abc');
  });
});

describe('KeyVault', () => {
  function setup(crypto = fakeCrypto()) {
    const tmp = tempDir();
    const db = new Database(tmp.file('vault.db'));
    return { tmp, db, vault: new KeyVault(db, crypto) };
  }

  it('escribe cifrado, lee, enmascara y borra', () => {
    const { tmp, db, vault } = setup();
    try {
      assert.equal(vault.encryptionAvailable, true);
      assert.equal(vault.read('k').stored, false);
      assert.equal(vault.mask('k'), '');

      const encrypted = vault.write('k', '  sk-1234567890abcdef  ');
      assert.equal(encrypted, true);
      const raw = db.getSetting('k') ?? '';
      assert.ok(raw.startsWith(ENC_PREFIX));
      assert.ok(!raw.includes('1234567890'));

      assert.deepEqual(vault.read('k'), { key: 'sk-1234567890abcdef', stored: true, encrypted: true, undecryptable: false });
      assert.equal(vault.mask('k'), '••••cdef');

      vault.delete('k');
      assert.equal(db.getSetting('k'), null);
      assert.equal(vault.read('k').stored, false);
    } finally {
      db.close();
      tmp.cleanup();
    }
  });

  it('escribir una clave vacía equivale a borrar', () => {
    const { tmp, db, vault } = setup();
    try {
      vault.write('k', 'sk-abc');
      assert.equal(vault.write('k', '   '), false);
      assert.equal(db.getSetting('k'), null);
      assert.equal(vault.read('k').stored, false);
    } finally {
      db.close();
      tmp.cleanup();
    }
  });

  it('sin cifrado disponible guarda con plain: y lo informa', () => {
    const { tmp, db, vault } = setup(fakeCrypto({ available: false }));
    try {
      assert.equal(vault.encryptionAvailable, false);
      assert.equal(vault.write('k', 'sk-abcdefgh'), false);
      assert.equal(db.getSetting('k'), PLAIN_PREFIX + 'sk-abcdefgh');
      assert.equal(vault.read('k').key, 'sk-abcdefgh');
      assert.equal(vault.read('k').encrypted, false);
      assert.equal(vault.mask('k'), '••••efgh');
    } finally {
      db.close();
      tmp.cleanup();
    }
  });

  it('una clave cifrada por otro equipo/usuario se conserva pero no se puede leer ni revelar', () => {
    const tmp = tempDir();
    try {
      const db = new Database(tmp.file('vault.db'));
      const writer = new KeyVault(db, fakeCrypto());
      writer.write('k', 'sk-secreta');
      const reader = new KeyVault(db, fakeCrypto({ failDecrypt: true }));
      assert.deepEqual(reader.read('k'), { key: '', stored: true, encrypted: true, undecryptable: true });
      assert.equal(reader.mask('k'), '••••');
      // La interfaz debe poder ofrecer borrarla.
      reader.delete('k');
      assert.equal(reader.read('k').stored, false);
      db.close();
    } finally {
      tmp.cleanup();
    }
  });

  it('sobrevive a un safeStorage que lanza al consultar disponibilidad', () => {
    const { tmp, db } = setup();
    try {
      const roto: KeyVault = new KeyVault(db, {
        isEncryptionAvailable: () => {
          throw new Error('llavero no disponible');
        },
        encryptString: () => {
          throw new Error('no');
        },
        decryptString: () => {
          throw new Error('no');
        },
      });
      assert.equal(roto.encryptionAvailable, false);
      assert.equal(roto.write('k', 'sk-plain-1234'), false);
      assert.equal(db.getSetting('k'), PLAIN_PREFIX + 'sk-plain-1234');
    } finally {
      db.close();
      tmp.cleanup();
    }
  });
});

describe('nombres de ajustes para claves', () => {
  it('usa llm_api_key_<proveedor> y llm_search_key_<herramienta>', () => {
    assert.equal(keySettingName('openai'), 'llm_api_key_openai');
    assert.equal(keySettingName('freellmapi'), 'llm_api_key_freellmapi');
    assert.equal(searchKeySettingName('tavily'), 'llm_search_key_tavily');
  });
});
