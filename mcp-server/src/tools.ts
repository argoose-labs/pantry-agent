import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PantryError, type PantryService } from './service';

const unit = z.enum(['g', 'ml', 'unit']);
const status = z.enum(['pending', 'bought', 'postponed', 'other_store', 'cancelled']);

function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] };
}

/** Wrap a handler so domain errors come back to the model as readable tool errors. */
function run<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return ok(await fn(args));
    } catch (e) {
      const msg = e instanceof PantryError ? e.message : `Error interno: ${(e as Error).message}`;
      return { ...ok(msg), isError: true };
    }
  };
}

export function registerTools(server: McpServer, svc: PantryService) {
  const readOnly = { readOnlyHint: true } as const;

  server.registerTool('get_shopping_list', {
    title: 'Ver lista del súper',
    description: 'Returns the open shopping list grouped by aisle, plus a ready-to-send text message. Quantities are already rounded to whole packages.',
    inputSchema: {},
    annotations: readOnly,
  }, run(() => svc.currentList()));

  server.registerTool('generate_shopping_list', {
    title: 'Generar lista del súper',
    description: 'Builds a new shopping list: diet need for the next N days + safety stock - current stock. Closes the previous open list and carries over items postponed with a future reminder or marked for another store.',
    inputSchema: { days: z.number().int().min(1).max(31).default(7).describe('Planning horizon in days') },
  }, run(({ days }: { days: number }) => svc.generateList(days)));

  server.registerTool('update_shopping_items', {
    title: 'Actualizar productos de la lista',
    description: 'Apply what the user reports while shopping. Map Spanish phrases to statuses: "compré X" -> bought; "muy caro X, compro después" -> postponed with reason and seen_price if given; "no encontré X, compro en otro lado" -> other_store (store if named); "esta semana no X" -> cancelled. Marking bought adds stock; un-marking removes it.',
    inputSchema: {
      updates: z.array(z.object({
        product: z.string().describe('Product name as the user said it'),
        status,
        reason: z.string().optional(),
        seen_price: z.number().nonnegative().optional().describe('Price seen in store, per base unit (g, ml or unit)'),
        store: z.string().optional(),
        remind_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD; postponed items default to tomorrow'),
      })).min(1),
    },
  }, run(({ updates }: { updates: any[] }) => svc.updateListItems(updates)));

  server.registerTool('mark_pending_as_bought', {
    title: 'Marcar el resto como comprado',
    description: 'For "compré todo lo demás": every item still pending on the open list becomes bought and is added to stock.',
    inputSchema: {},
  }, run(() => svc.markPendingBought()));

  server.registerTool('record_purchase', {
    title: 'Registrar ticket de compra',
    description: 'Record a receipt (usually read from a photo). Adds stock and prices. Items already marked bought on the list in the last 2 days are reconciled, not double-counted. Unmatched labels are stored and returned so you can ask the user or create the product.',
    inputSchema: {
      store: z.string().optional(),
      total: z.number().nonnegative().optional(),
      purchased_at: z.string().optional().describe('ISO timestamp; defaults to now'),
      items: z.array(z.object({
        product: z.string().optional().describe('Catalog name if known'),
        raw_label: z.string().optional().describe('Text as printed on the receipt'),
        quantity: z.number().positive().describe('In base unit, or in packages if packages=true'),
        packages: z.boolean().optional(),
        unit_price: z.number().nonnegative().optional().describe('Price per package if packages=true, else per base unit'),
        line_total: z.number().nonnegative().optional(),
      })).min(1),
    },
  }, run((args: any) => svc.recordPurchase(args)));

  server.registerTool('get_stock', {
    title: 'Ver stock',
    description: 'Current stock (sum of the movement ledger) for one product or all of them.',
    inputSchema: { product: z.string().optional() },
    annotations: readOnly,
  }, run(({ product }: { product?: string }) => svc.stock(product)));

  server.registerTool('set_stock', {
    title: 'Corregir stock',
    description: 'Set the absolute stock of a product after counting it or reading a fridge/pantry photo. Stored as an adjustment movement.',
    inputSchema: { product: z.string(), quantity: z.number().nonnegative(), note: z.string().optional() },
  }, run(({ product, quantity, note }: any) => svc.setStock(product, quantity, note)));

  server.registerTool('record_consumption', {
    title: 'Registrar consumo',
    description: 'Register something eaten outside the diet, or thrown away (waste=true).',
    inputSchema: { product: z.string(), quantity: z.number().positive(), waste: z.boolean().default(false), note: z.string().optional() },
  }, run(({ product, quantity, waste, note }: any) => svc.consume(product, quantity, waste ? 'waste' : 'consumption', note)));

  server.registerTool('list_products', {
    title: 'Ver catálogo',
    description: 'All catalog products with unit, aisle, package size, safety stock and aliases.',
    inputSchema: {},
    annotations: readOnly,
  }, run(() => svc.products()));

  server.registerTool('upsert_product', {
    title: 'Crear o editar producto',
    description: 'Create a product (unit required) or update an existing one by exact name. Add aliases for receipt labels and brands.',
    inputSchema: {
      name: z.string().min(1),
      unit: unit.optional(),
      aisle: z.string().optional().describe('Supermarket section: Almacén, Lácteos, Verdulería, Carnes, Limpieza...'),
      aliases: z.array(z.string()).optional(),
      pack_size: z.number().positive().nullable().optional(),
      min_quantity: z.number().nonnegative().optional().describe('Safety stock in base unit'),
    },
  }, run((args: any) => svc.upsertProduct(args)));

  server.registerTool('get_diet', {
    title: 'Ver dieta',
    description: 'Active diet items. weekday: 0 = domingo ... 6 = sábado, null = every day.',
    inputSchema: {},
    annotations: readOnly,
  }, run(() => svc.diet()));

  server.registerTool('set_diet_item', {
    title: 'Agregar o cambiar ítem de la dieta',
    description: 'Add a diet item, or replace one by id. Quantity in the product base unit per occurrence.',
    inputSchema: {
      id: z.number().int().optional(),
      weekday: z.number().int().min(0).max(6).nullable(),
      meal: z.string(),
      product: z.string(),
      quantity: z.number().positive(),
    },
  }, run((args: any) => svc.setDietItem(args)));

  server.registerTool('remove_diet_item', {
    title: 'Quitar ítem de la dieta',
    description: 'Deactivate a diet item by id.',
    inputSchema: { id: z.number().int() },
  }, run(({ id }: { id: number }) => svc.removeDietItem(id)));

  server.registerTool('price_history', {
    title: 'Historial de precios',
    description: 'Recent prices per base unit for a product, from receipts and prices seen in store.',
    inputSchema: { product: z.string(), limit: z.number().int().min(1).max(100).default(20) },
    annotations: readOnly,
  }, run(({ product, limit }: any) => svc.priceHistory(product, limit)));
}
