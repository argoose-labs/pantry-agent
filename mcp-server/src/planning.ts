// Pure planning logic: no I/O, fully unit-tested.

export interface Product {
  id: number;
  name: string;
  aliases: string[];
  aisle: string;
  unit: 'g' | 'ml' | 'unit';
  pack_size: number | null;
  min_quantity: number;
}

export interface DietItem {
  id: number;
  weekday: number | null; // 0 = Sunday ... 6 = Saturday, null = every day
  meal: string;
  product_id: number;
  quantity: number;
  active: boolean;
}

export interface PlannedItem {
  product_id: number;
  name: string;
  aisle: string;
  unit: Product['unit'];
  quantity: number; // what to buy, in base unit (rounded up to whole packs)
  packages: number | null;
  need: number;
  stock: number;
}

export const TIME_ZONE = 'America/Argentina/Buenos_Aires';

/** Calendar date (YYYY-MM-DD) of an instant in the given time zone. */
export function localDate(at: Date, timeZone = TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Weekday (0 = Sunday) of a YYYY-MM-DD date. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Diet items that apply on a given day. */
export function itemsForDay(diet: DietItem[], day: string): DietItem[] {
  const wd = weekdayOf(day);
  return diet.filter((i) => i.active && (i.weekday === null || i.weekday === wd));
}

/** Total quantity per product the diet needs over `days` days starting at `startDay`. */
export function dietNeed(diet: DietItem[], startDay: string, days: number): Map<number, number> {
  const need = new Map<number, number>();
  for (let n = 0; n < days; n++) {
    for (const item of itemsForDay(diet, addDays(startDay, n))) {
      need.set(item.product_id, (need.get(item.product_id) ?? 0) + item.quantity);
    }
  }
  return need;
}

/**
 * What to buy: diet need + safety stock - current stock, rounded up to whole packs.
 * Products with a min_quantity are considered even if the diet does not use them.
 */
export function planShopping(
  products: Product[],
  stock: Map<number, number>,
  need: Map<number, number>,
): PlannedItem[] {
  const out: PlannedItem[] = [];
  for (const p of products) {
    const n = need.get(p.id) ?? 0;
    if (n === 0 && p.min_quantity === 0) continue;
    const s = Math.max(0, stock.get(p.id) ?? 0);
    const missing = n + p.min_quantity - s;
    if (missing <= 0) continue;
    const packages = p.pack_size ? Math.ceil(missing / p.pack_size - 1e-9) : null;
    const quantity = packages !== null && p.pack_size ? packages * p.pack_size : Math.ceil(missing);
    out.push({ product_id: p.id, name: p.name, aisle: p.aisle, unit: p.unit, quantity, packages, need: n, stock: s });
  }
  return out.sort((a, b) => a.aisle.localeCompare(b.aisle, 'es') || a.name.localeCompare(b.name, 'es'));
}

/** Human-friendly quantity: "4 x 1000 ml", "1,5 kg", "3 u". */
export function formatQuantity(quantity: number, unit: Product['unit'], packSize?: number | null): string {
  const fmt = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  if (packSize && quantity % packSize === 0 && quantity / packSize > 1) {
    return `${quantity / packSize} x ${formatQuantity(packSize, unit)}`;
  }
  if (unit === 'unit') return `${fmt(quantity)} u`;
  if (quantity >= 1000) return `${fmt(quantity / 1000)} ${unit === 'g' ? 'kg' : 'l'}`;
  return `${fmt(quantity)} ${unit}`;
}
