//! Emparejamiento de palabras clave tolerante a género, plural y derivados
//! («programador» encuentra «programadora», «programadores», «programación»).

import { fold } from './util.ts';

const cache = new Map<string, RegExp>();

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Raíz aproximada de una palabra clave: primeras letras hasta antes de la terminación. */
export function keywordStem(keyword: string): string {
  const k = fold(keyword.trim());
  if (k.length <= 4) return k;
  const cut = Math.max(5, Math.min(k.length - 1, 8));
  return k.slice(0, cut);
}

export function keywordRegex(keyword: string): RegExp {
  const k = fold(keyword.trim());
  const hit = cache.get(k);
  if (hit) return hit;
  const stem = keywordStem(k);
  // Prefijo de palabra: «programa» coincide con programador/programación/programming.
  const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(stem)}`, 'i');
  cache.set(k, re);
  return re;
}

/** Texto ya en minúsculas y sin diacríticos (usar `fold` una sola vez por documento). */
export function foldedMatches(foldedText: string, keyword: string): boolean {
  if (!keyword.trim()) return false;
  return keywordRegex(keyword).test(foldedText);
}

export function textMatchesKeyword(text: string, keyword: string): boolean {
  return foldedMatches(fold(text), keyword);
}

export function matchesAnyKeyword(foldedText: string, keywords: string[]): boolean {
  return keywords.some((k) => foldedMatches(foldedText, k));
}

export function firstMatchingKeyword(foldedText: string, keywords: string[]): string | null {
  return keywords.find((k) => foldedMatches(foldedText, k)) ?? null;
}
