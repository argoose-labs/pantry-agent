// Matches free text ("leche", "Leche La Serenísima 1L") to a catalog product.

import type { Product } from './planning';

export type Resolution =
  | { kind: 'found'; product: Product }
  | { kind: 'ambiguous'; candidates: Product[] }
  | { kind: 'not_found' };

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function resolveProduct(query: string, products: Product[]): Resolution {
  const q = normalize(query);
  if (!q) return { kind: 'not_found' };
  const names = (p: Product) => [p.name, ...p.aliases].map(normalize);

  // 1. Exact name or alias.
  const exact = products.filter((p) => names(p).includes(q));
  if (exact.length === 1) return { kind: 'found', product: exact[0] };
  if (exact.length > 1) return { kind: 'ambiguous', candidates: exact };

  // 2. The query contains a name/alias as a whole word ("leche la serenisima 1l" -> "leche"),
  //    or a name/alias contains the query ("serenisima" -> alias "leche la serenisima").
  const hasWord = (haystack: string, needle: string) => ` ${haystack} `.includes(` ${needle} `);
  const partial = products.filter((p) => names(p).some((n) => hasWord(q, n) || hasWord(n, q)));
  if (partial.length === 1) return { kind: 'found', product: partial[0] };
  if (partial.length > 1) {
    // Prefer the longest (most specific) matching name.
    const score = (p: Product) => Math.max(...names(p).filter((n) => hasWord(q, n) || hasWord(n, q)).map((n) => n.length));
    const ranked = [...partial].sort((a, b) => score(b) - score(a));
    if (score(ranked[0]) > score(ranked[1])) return { kind: 'found', product: ranked[0] };
    return { kind: 'ambiguous', candidates: ranked };
  }
  return { kind: 'not_found' };
}
