//! Custodia de API keys en la tabla `settings`: cifradas con safeStorage de Electron cuando
//! el sistema lo permite; si no, con el prefijo `plain:` (y la interfaz lo advierte).
//!
//! Este módulo no importa `electron` para poder probarse en Node con un doble de safeStorage.

import type { Database } from '../core/db.ts';
import { ENC_PREFIX, PLAIN_PREFIX } from '../core/settings.ts';
import { maskApiKey } from '../core/providers/index.ts';

/** Lo que se necesita de `safeStorage` de Electron. */
export interface SafeCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface KeyInfo {
  key: string;
  stored: boolean;
  encrypted: boolean;
  /** Había una clave cifrada que este equipo/sesión no pudo descifrar. */
  undecryptable: boolean;
}

/**
 * Interpreta un valor de `settings`:
 * - `enc:<base64>` → se descifra con safeStorage; la CLI no puede leerlo (lo avisa).
 * - `plain:<texto>` o texto sin prefijo (CLI / versión Rust) → clave en claro.
 */
/** Consulta `isEncryptionAvailable` sin dejar que un llavero defectuoso lance. */
function encryptionAvailable(crypto: SafeCrypto | null): boolean {
  try {
    return Boolean(crypto && crypto.isEncryptionAvailable());
  } catch {
    return false;
  }
}

export function decodeStoredKey(raw: string | null | undefined, crypto: SafeCrypto | null): KeyInfo {
  if (!raw) return { key: '', stored: false, encrypted: false, undecryptable: false };
  if (raw.startsWith(ENC_PREFIX)) {
    const locked: KeyInfo = { key: '', stored: true, encrypted: true, undecryptable: true };
    if (!crypto || !encryptionAvailable(crypto)) return locked;
    try {
      const plain = crypto.decryptString(Buffer.from(raw.slice(ENC_PREFIX.length), 'base64')).trim();
      return plain ? { key: plain, stored: true, encrypted: true, undecryptable: false } : locked;
    } catch {
      return locked;
    }
  }
  const plain = raw.startsWith(PLAIN_PREFIX) ? raw.slice(PLAIN_PREFIX.length) : raw;
  const key = plain.trim();
  return { key, stored: key.length > 0, encrypted: false, undecryptable: false };
}

/** Serializa una clave para `settings`: cifrada si hay almacén seguro; si no, `plain:`. */
export function encodeKeyForStorage(plain: string, crypto: SafeCrypto | null): string {
  const key = plain.trim();
  if (crypto && encryptionAvailable(crypto)) {
    try {
      return ENC_PREFIX + crypto.encryptString(key).toString('base64');
    } catch {
      // Si el cifrado falla (p. ej. sin llavero), se guarda con el prefijo en claro.
    }
  }
  return PLAIN_PREFIX + key;
}

/** Acceso a las claves guardadas en `settings`, siempre a través de este módulo. */
export class KeyVault {
  private db: Database;
  private crypto: SafeCrypto | null;

  constructor(db: Database, crypto: SafeCrypto | null) {
    this.db = db;
    this.crypto = crypto;
  }

  get encryptionAvailable(): boolean {
    try {
      return Boolean(this.crypto && this.crypto.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  read(name: string): KeyInfo {
    return decodeStoredKey(this.db.getSetting(name), this.crypto);
  }

  /** Guarda la clave; devuelve true si quedó cifrada. Una clave vacía borra el valor. */
  write(name: string, plain: string): boolean {
    const key = plain.trim();
    if (!key) {
      this.delete(name);
      return false;
    }
    const encoded = encodeKeyForStorage(key, this.crypto);
    this.db.setSetting(name, encoded);
    return encoded.startsWith(ENC_PREFIX);
  }

  delete(name: string): void {
    this.db.deleteSetting(name);
  }

  /** Máscara para la interfaz: nunca revela más de 4 caracteres finales. */
  mask(name: string): string {
    const info = this.read(name);
    if (!info.stored) return '';
    return info.undecryptable ? '••••' : maskApiKey(info.key);
  }
}
