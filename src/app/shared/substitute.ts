import type { MenuItem } from '../data/menu';
import type { Module8ConfigRule } from '../core/models/module8.model';

/**
 * Automatic substitutes for an unavailable dish, best first. Walang kailangang gawin ang admin.
 *
 * Same category lang, available pa, at hindi excluded. Pagkakasunod-sunod:
 *   1) "preferred" rule ng admin (opsyonal na override)
 *   2) pinakamaraming naorder (sales) sa category na iyon
 *   3) "popular" flag
 *   4) pinakamalapit na presyo
 * Kapag ubos na ang rank 1, ang rank 2 na ang lalabas, at iba pa.
 */
export function rankSubstitutes(
  unavailable: MenuItem,
  items: MenuItem[],
  rules: Module8ConfigRule[] = [],
  sales: Record<string, number> = {},
  maxServings: Record<string, number | null> = {},
): MenuItem[] {
  const uid = Number(unavailable.id);
  const forDish = rules.filter(r => r.unavailableMenuItemId === uid);
  const excluded = new Set(forDish.filter(r => r.ruleType === 'excluded').map(r => String(r.targetMenuItemId)));
  const preferred = new Set(forDish.filter(r => r.ruleType === 'preferred').map(r => String(r.targetMenuItemId)));

  return items
    .filter(i =>
      i.available
      && maxServings[i.id] !== 0 // available sa label pero wala nang sapat na sangkap
      && i.id !== unavailable.id
      && i.category === unavailable.category
      && !excluded.has(i.id))
    .sort((a, b) =>
      Number(preferred.has(b.id)) - Number(preferred.has(a.id)) ||
      (sales[b.id] ?? 0) - (sales[a.id] ?? 0) ||
      Number(!!b.popular) - Number(!!a.popular) ||
      Math.abs(a.price - unavailable.price) - Math.abs(b.price - unavailable.price));
}

/** Rank 1 na available ngayon (null kung wala). */
export function pickSubstitute(
  unavailable: MenuItem,
  items: MenuItem[],
  rules: Module8ConfigRule[] = [],
  sales: Record<string, number> = {},
  maxServings: Record<string, number | null> = {},
): MenuItem | null {
  return rankSubstitutes(unavailable, items, rules, sales, maxServings)[0] ?? null;
}
