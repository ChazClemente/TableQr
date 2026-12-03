import type { MenuItem } from '../data/menu';
import type { Module8ConfigRule } from '../core/models/module8.model';

/**
 * Instant client-side substitute for an unavailable dish: same category, currently available,
 * not excluded by a rule. Preferred rule first, then best sellers, then the closest price.
 * Used as a fallback when no ranked suggestion row exists in the database yet.
 */
export function pickSubstitute(
  unavailable: MenuItem,
  items: MenuItem[],
  rules: Module8ConfigRule[] = [],
): MenuItem | null {
  const uid = Number(unavailable.id);
  const forDish = rules.filter(r => r.unavailableMenuItemId === uid);
  const excluded = new Set(forDish.filter(r => r.ruleType === 'excluded').map(r => String(r.targetMenuItemId)));
  const preferred = new Set(forDish.filter(r => r.ruleType === 'preferred').map(r => String(r.targetMenuItemId)));

  const candidates = items.filter(
    i => i.available && i.id !== unavailable.id && i.category === unavailable.category && !excluded.has(i.id),
  );
  if (!candidates.length) return null;

  return candidates.sort(
    (a, b) =>
      Number(preferred.has(b.id)) - Number(preferred.has(a.id)) ||
      Number(!!b.popular) - Number(!!a.popular) ||
      Math.abs(a.price - unavailable.price) - Math.abs(b.price - unavailable.price),
  )[0];
}
