import { describe, expect, it } from 'vitest';
import { dietNeed, formatQuantity, itemsForDay, localDate, planShopping, weekdayOf, type DietItem, type Product } from '../src/planning';
import { resolveProduct } from '../src/resolve';

const p = (id: number, name: string, extra: Partial<Product> = {}): Product => ({
  id, name, aliases: [], aisle: 'Almacén', unit: 'g', pack_size: null, min_quantity: 0, ...extra,
});

const products = [
  p(1, 'leche', { unit: 'ml', pack_size: 1000, aisle: 'Lácteos', aliases: ['leche la serenisima'] }),
  p(2, 'pechuga de pollo', { aisle: 'Carnes' }),
  p(3, 'huevos', { unit: 'unit', pack_size: 12, min_quantity: 6, aisle: 'Lácteos' }),
  p(4, 'arroz', { pack_size: 1000 }),
  p(5, 'leche de almendras', { unit: 'ml', pack_size: 1000, aisle: 'Lácteos' }),
];

const diet: DietItem[] = [
  { id: 1, weekday: null, meal: 'desayuno', product_id: 1, quantity: 250, active: true },
  { id: 2, weekday: 1, meal: 'almuerzo', product_id: 2, quantity: 200, active: true }, // lunes
  { id: 3, weekday: 3, meal: 'almuerzo', product_id: 2, quantity: 200, active: true }, // miércoles
  { id: 4, weekday: null, meal: 'cena', product_id: 4, quantity: 80, active: false },
];

describe('dates', () => {
  it('uses Buenos Aires local date', () => {
    // 02:00 UTC on Dec 8 is still Dec 7 in Argentina (UTC-3).
    expect(localDate(new Date('2026-12-08T02:00:00Z'))).toBe('2026-12-07');
  });
  it('computes weekdays', () => {
    expect(weekdayOf('2026-12-07')).toBe(1); // Monday
  });
});

describe('diet', () => {
  it('selects daily and weekday items, skipping inactive', () => {
    expect(itemsForDay(diet, '2026-12-07').map((i) => i.id)).toEqual([1, 2]);
    expect(itemsForDay(diet, '2026-12-08').map((i) => i.id)).toEqual([1]);
  });
  it('sums weekly need', () => {
    const need = dietNeed(diet, '2026-12-07', 7);
    expect(need.get(1)).toBe(1750);
    expect(need.get(2)).toBe(400);
    expect(need.has(4)).toBe(false);
  });
});

describe('planShopping', () => {
  it('subtracts stock, adds safety stock and rounds to packs', () => {
    const need = dietNeed(diet, '2026-12-07', 7);
    const stock = new Map([[1, 500], [2, 100], [3, 2]]);
    const plan = planShopping(products, stock, need);
    const byName = Object.fromEntries(plan.map((i) => [i.name, i]));
    expect(byName['leche'].quantity).toBe(2000); // need 1750 - 500 = 1250 -> 2 cartons
    expect(byName['leche'].packages).toBe(2);
    expect(byName['pechuga de pollo'].quantity).toBe(300);
    expect(byName['huevos'].quantity).toBe(12); // min 6 - stock 2 = 4 -> 1 dozen
    expect(byName['arroz']).toBeUndefined();
  });
  it('skips what is already covered and ignores negative stock', () => {
    const plan = planShopping(products, new Map([[1, 5000], [3, -3]]), new Map([[1, 1750]]));
    expect(plan.map((i) => i.name)).toEqual(['huevos']);
    expect(plan[0].stock).toBe(0);
  });
});

describe('formatQuantity', () => {
  it('formats packs, kilos and units', () => {
    expect(formatQuantity(4000, 'ml', 1000)).toBe('4 x 1 l');
    expect(formatQuantity(1500, 'g')).toBe('1,5 kg');
    expect(formatQuantity(3, 'unit')).toBe('3 u');
  });
});

describe('resolveProduct', () => {
  it('matches exact names and aliases, ignoring accents and case', () => {
    expect(resolveProduct('Huevos', products)).toMatchObject({ kind: 'found', product: { id: 3 } });
    expect(resolveProduct('Leche La Serenísima', products)).toMatchObject({ kind: 'found', product: { id: 1 } });
  });
  it('matches receipt labels that contain a product name', () => {
    expect(resolveProduct('ARROZ GALLO ORO 1KG', products)).toMatchObject({ kind: 'found', product: { id: 4 } });
    expect(resolveProduct('leche de almendras silk', products)).toMatchObject({ kind: 'found', product: { id: 5 } });
  });
  it('reports ambiguity and misses', () => {
    expect(resolveProduct('pollo', products)).toMatchObject({ kind: 'found', product: { id: 2 } });
    expect(resolveProduct('yerba', products)).toEqual({ kind: 'not_found' });
  });
});
