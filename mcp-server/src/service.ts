// Pantry service: every operation the MCP tools (and later the Telegram bot) need.
// All quantities are in the product's base unit (g, ml or unit).

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  addDays, dietNeed, formatQuantity, itemsForDay, localDate, planShopping,
  type DietItem, type Product,
} from './planning';
import { resolveProduct } from './resolve';

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  MCP_TOKEN: string;
}

export type ListStatus = 'pending' | 'bought' | 'postponed' | 'other_store' | 'cancelled';

export class PantryError extends Error {}

export function createService(env: Env) {
  return new PantryService(createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  }));
}

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new PantryError(res.error.message);
  return res.data as T;
}

export class PantryService {
  constructor(private db: SupabaseClient) {}

  // Catalog --------------------------------------------------------------

  async products(): Promise<Product[]> {
    return must(await this.db.from('products').select('*').order('name'));
  }

  /** Resolve free text to one product, or throw a helpful error. */
  async product(query: string, catalog?: Product[]): Promise<Product> {
    const r = resolveProduct(query, catalog ?? (await this.products()));
    if (r.kind === 'found') return r.product;
    if (r.kind === 'ambiguous') {
      throw new PantryError(`"${query}" puede ser: ${r.candidates.map((p) => p.name).join(', ')}. Indicá cuál.`);
    }
    throw new PantryError(`No encontré "${query}" en el catálogo. Crealo con upsert_product.`);
  }

  async upsertProduct(input: {
    name: string; aisle?: string; unit?: Product['unit']; aliases?: string[];
    pack_size?: number | null; min_quantity?: number;
  }): Promise<Product> {
    const existing = must(await this.db.from('products').select('*').eq('name', input.name).maybeSingle()) as Product | null;
    if (existing) {
      const patch = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      return must(await this.db.from('products').update(patch).eq('id', existing.id).select().single());
    }
    if (!input.unit) throw new PantryError('Para crear un producto nuevo hace falta la unidad (g, ml o unit).');
    return must(await this.db.from('products').insert(input).select().single());
  }

  // Stock ----------------------------------------------------------------

  async stockMap(): Promise<Map<number, number>> {
    const rows: { product_id: number; quantity: number }[] = must(
      await this.db.from('current_stock').select('product_id, quantity'),
    );
    return new Map(rows.map((r) => [r.product_id, Number(r.quantity)]));
  }

  async stock(query?: string) {
    const catalog = await this.products();
    const stock = await this.stockMap();
    const list = query ? [await this.product(query, catalog)] : catalog;
    return list.map((p) => ({
      product: p.name, aisle: p.aisle, quantity: stock.get(p.id) ?? 0, unit: p.unit,
      shown: formatQuantity(Math.max(0, stock.get(p.id) ?? 0), p.unit), below_minimum: (stock.get(p.id) ?? 0) < p.min_quantity,
    }));
  }

  async addMovement(productId: number, kind: 'purchase' | 'consumption' | 'adjustment' | 'waste', quantity: number, note?: string) {
    return must(await this.db.from('stock_movements')
      .insert({ product_id: productId, kind, quantity, note }).select('id').single()) as { id: number };
  }

  /** Set the stock to an absolute value (after counting or a fridge photo). */
  async setStock(query: string, quantity: number, note?: string) {
    const p = await this.product(query);
    const current = (await this.stockMap()).get(p.id) ?? 0;
    const delta = quantity - current;
    if (delta !== 0) await this.addMovement(p.id, 'adjustment', delta, note ?? 'ajuste manual');
    return { product: p.name, before: current, after: quantity, unit: p.unit };
  }

  async consume(query: string, quantity: number, kind: 'consumption' | 'waste' = 'consumption', note?: string) {
    const p = await this.product(query);
    await this.addMovement(p.id, kind, -Math.abs(quantity), note);
    return { product: p.name, consumed: Math.abs(quantity), unit: p.unit, kind };
  }

  // Diet -----------------------------------------------------------------

  async diet(): Promise<(DietItem & { product: string })[]> {
    const rows = must(await this.db.from('diet_items').select('*, products(name)').eq('active', true).order('weekday').order('meal'));
    return (rows as any[]).map(({ products, ...i }) => ({ ...i, product: products?.name }));
  }

  async setDietItem(input: { id?: number; weekday: number | null; meal: string; product: string; quantity: number }) {
    const p = await this.product(input.product);
    const row = { weekday: input.weekday, meal: input.meal, product_id: p.id, quantity: input.quantity, active: true };
    const q = input.id
      ? this.db.from('diet_items').update(row).eq('id', input.id)
      : this.db.from('diet_items').insert(row);
    return must(await q.select().single());
  }

  async removeDietItem(id: number) {
    must(await this.db.from('diet_items').update({ active: false }).eq('id', id).select('id'));
    return { removed: id };
  }

  /** Deduct what the diet says was eaten on `day`. Idempotent: safe to run twice. */
  async applyDietConsumption(day = localDate(new Date())) {
    const diet: DietItem[] = must(await this.db.from('diet_items').select('*').eq('active', true));
    const done: { diet_item_id: number }[] = must(await this.db.from('diet_consumption_log').select('diet_item_id').eq('day', day));
    const doneIds = new Set(done.map((d) => d.diet_item_id));
    let applied = 0;
    for (const item of itemsForDay(diet, day)) {
      if (doneIds.has(item.id)) continue;
      const m = await this.addMovement(item.product_id, 'consumption', -item.quantity, `dieta ${day} ${item.meal}`);
      const log = await this.db.from('diet_consumption_log').insert({ day, diet_item_id: item.id, movement_id: m.id });
      if (log.error) { // another run got there first: undo our movement
        await this.db.from('stock_movements').delete().eq('id', m.id);
        continue;
      }
      applied++;
    }
    return { day, applied };
  }

  // Shopping list --------------------------------------------------------

  async openList(): Promise<{ id: number; created_at: string; horizon_days: number } | null> {
    return must(await this.db.from('shopping_lists').select('*').eq('status', 'open').maybeSingle());
  }

  /** Build a fresh list from diet + safety stock - stock. Carries over postponed / other-store items. */
  async generateList(days = 7) {
    const catalog = await this.products();
    const stock = await this.stockMap();
    const diet: DietItem[] = must(await this.db.from('diet_items').select('*').eq('active', true));
    const plan = planShopping(catalog, stock, dietNeed(diet, localDate(new Date()), days));

    const previous = await this.openList();
    const carried = new Map<number, any>();
    if (previous) {
      const old: any[] = must(await this.db.from('shopping_list_items').select('*').eq('list_id', previous.id)
        .in('status', ['postponed', 'other_store']));
      for (const o of old) carried.set(o.product_id, o);
      must(await this.db.from('shopping_lists').update({ status: 'closed', closed_at: new Date().toISOString() })
        .eq('id', previous.id).select('id'));
    }

    const list = must(await this.db.from('shopping_lists').insert({ horizon_days: days }).select().single()) as { id: number };
    const rows = plan.map((i) => {
      const c = carried.get(i.product_id);
      const remind = c?.remind_at && c.remind_at > localDate(new Date());
      return {
        list_id: list.id, product_id: i.product_id, quantity: i.quantity,
        status: c?.status === 'other_store' || remind ? c.status : 'pending',
        reason: c?.reason ?? null, store: c?.store ?? null, seen_price: c?.seen_price ?? null, remind_at: c?.remind_at ?? null,
      };
    });
    if (rows.length) must(await this.db.from('shopping_list_items').insert(rows).select('id'));
    return this.currentList();
  }

  /** The open list, grouped by aisle, ready to send as a message. */
  async currentList() {
    const list = await this.openList();
    if (!list) return { list: null, message: 'No hay lista abierta. Usá generate_shopping_list.' };
    const items: any[] = must(await this.db.from('shopping_list_items')
      .select('*, products(name, aisle, unit, pack_size)').eq('list_id', list.id));
    const view = items.map((i) => ({
      product: i.products.name, aisle: i.products.aisle, status: i.status as ListStatus,
      quantity: Number(i.quantity), shown: formatQuantity(Number(i.quantity), i.products.unit, i.products.pack_size),
      reason: i.reason, store: i.store, seen_price: i.seen_price, remind_at: i.remind_at,
    })).sort((a, b) => a.aisle.localeCompare(b.aisle, 'es') || a.product.localeCompare(b.product, 'es'));
    return { list: { id: list.id, created_at: list.created_at }, items: view, message: renderList(view) };
  }

  /** Apply statuses from what the user said ("muy cara la leche, compro después"). */
  async updateListItems(updates: {
    product: string; status: ListStatus; reason?: string; seen_price?: number; store?: string; remind_at?: string;
  }[]) {
    const list = await this.openList();
    if (!list) throw new PantryError('No hay lista abierta.');
    const catalog = await this.products();
    const results = [];
    for (const u of updates) {
      const p = await this.product(u.product, catalog);
      const item = must(await this.db.from('shopping_list_items').select('*')
        .eq('list_id', list.id).eq('product_id', p.id).maybeSingle()) as any;
      if (!item) { results.push({ product: p.name, error: 'no está en la lista' }); continue; }
      results.push(await this.setItemStatus(item, p, u));
    }
    return results;
  }

  /** "Compré todo lo demás": every pending item becomes bought. */
  async markPendingBought() {
    const list = await this.openList();
    if (!list) throw new PantryError('No hay lista abierta.');
    const catalog = await this.products();
    const pending: any[] = must(await this.db.from('shopping_list_items').select('*').eq('list_id', list.id).eq('status', 'pending'));
    const results = [];
    for (const item of pending) {
      results.push(await this.setItemStatus(item, catalog.find((p) => p.id === item.product_id)!, { status: 'bought' }));
    }
    return results;
  }

  private async setItemStatus(item: any, p: Product, u: {
    status: ListStatus; reason?: string; seen_price?: number; store?: string; remind_at?: string;
  }) {
    let movementId: number | null = item.stock_movement_id;
    // Entering "bought" adds stock once; leaving it removes that movement.
    if (u.status === 'bought' && !movementId) {
      movementId = (await this.addMovement(p.id, 'purchase', Number(item.quantity), `lista #${item.list_id}`)).id;
    } else if (u.status !== 'bought' && movementId) {
      await this.db.from('stock_movements').delete().eq('id', movementId);
      movementId = null;
    }
    const remindAt = u.remind_at ?? (u.status === 'postponed' ? addDays(localDate(new Date()), 1) : null);
    must(await this.db.from('shopping_list_items').update({
      status: u.status, reason: u.reason ?? null, store: u.store ?? null, seen_price: u.seen_price ?? null,
      remind_at: remindAt, stock_movement_id: movementId, updated_at: new Date().toISOString(),
    }).eq('id', item.id).select('id'));
    if (u.seen_price !== undefined) {
      await this.db.from('price_observations').insert({ product_id: p.id, store: u.store ?? null, price: u.seen_price, source: 'seen' });
    }
    return { product: p.name, status: u.status, remind_at: remindAt };
  }

  // Purchases ------------------------------------------------------------

  /**
   * Record a receipt. Items already marked "bought" on the list in the last 2 days
   * are reconciled (their stock movement is corrected) instead of counted twice.
   */
  async recordPurchase(input: {
    store?: string; total?: number; purchased_at?: string;
    items: { product?: string; raw_label?: string; quantity: number; packages?: boolean; unit_price?: number; line_total?: number }[];
  }) {
    const catalog = await this.products();
    const purchase = must(await this.db.from('purchases').insert({
      store: input.store ?? null, total: input.total ?? null, purchased_at: input.purchased_at ?? new Date().toISOString(),
    }).select().single()) as { id: number };

    const since = new Date(Date.now() - 2 * 86400_000).toISOString();
    const results = [];
    for (const it of input.items) {
      const label = it.product ?? it.raw_label ?? '';
      const r = resolveProduct(label, catalog);
      const p = r.kind === 'found' ? r.product : null;
      const qty = p && it.packages && p.pack_size ? it.quantity * p.pack_size : it.quantity;
      await this.db.from('purchase_items').insert({
        purchase_id: purchase.id, product_id: p?.id ?? null, raw_label: it.raw_label ?? it.product ?? null,
        quantity: qty, unit_price: it.unit_price ?? null, line_total: it.line_total ?? null,
      });
      if (!p) { results.push({ label, matched: false, candidates: r.kind === 'ambiguous' ? r.candidates.map((c) => c.name) : [] }); continue; }

      const listed = must(await this.db.from('shopping_list_items').select('id, stock_movement_id')
        .eq('product_id', p.id).eq('status', 'bought').not('stock_movement_id', 'is', null)
        .gte('updated_at', since).order('updated_at', { ascending: false }).limit(1).maybeSingle()) as any;
      if (listed) {
        must(await this.db.from('stock_movements').update({ quantity: qty, note: `ticket #${purchase.id}` })
          .eq('id', listed.stock_movement_id).select('id'));
      } else {
        await this.addMovement(p.id, 'purchase', qty, `ticket #${purchase.id}`);
      }
      const perUnit = it.line_total !== undefined ? it.line_total / qty : it.unit_price !== undefined && p.pack_size && it.packages ? it.unit_price / p.pack_size : it.unit_price;
      if (perUnit !== undefined) {
        await this.db.from('price_observations').insert({ product_id: p.id, store: input.store ?? null, price: perUnit, source: 'receipt' });
      }
      results.push({ label, matched: true, product: p.name, quantity: qty, reconciled_with_list: Boolean(listed) });
    }
    return { purchase_id: purchase.id, items: results };
  }

  async priceHistory(query: string, limit = 20) {
    const p = await this.product(query);
    const rows = must(await this.db.from('price_observations').select('price, store, source, observed_at')
      .eq('product_id', p.id).order('observed_at', { ascending: false }).limit(limit));
    return { product: p.name, unit: p.unit, price_per_base_unit: rows };
  }
}

const STATUS_LABEL: Record<ListStatus, string> = {
  pending: '', bought: '✅ ', postponed: '⏸ ', other_store: '🏪 ', cancelled: '✖ ',
};

export function renderList(items: { product: string; aisle: string; status: ListStatus; shown: string; reason?: string | null; store?: string | null }[]): string {
  if (!items.length) return 'No falta nada 🎉';
  const pending = items.filter((i) => i.status === 'pending').length;
  const lines = [`🛒 Lista (${pending} pendientes)`];
  let aisle = '';
  for (const i of items) {
    if (i.aisle !== aisle) { aisle = i.aisle; lines.push('', `*${aisle}*`); }
    const extra = i.status === 'other_store' && i.store ? ` (en ${i.store})` : i.reason ? ` (${i.reason})` : '';
    lines.push(`${STATUS_LABEL[i.status]}${i.product}: ${i.shown}${extra}`);
  }
  return lines.join('\n');
}
