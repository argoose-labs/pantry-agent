# pantry-agent

An AI-operated pantry: it knows what you have at home, what your diet needs, and sends you the exact shopping list. You talk to it in plain Spanish ("muy cara la leche, compro después", "no encontré fideos") and it keeps stock, lists and prices up to date.

Built by [Argoose](https://argoose.com) as an open, self-hostable reference for agentic automations over a real data model. Runs entirely on free tiers.

## How it works

```
 Telegram bot ─┐                       ┌─ Gemini API (reads receipts & fridge photos)
 Mobile PWA ───┼──► Supabase Postgres ◄┤
 Claude (MCP) ─┘   inventory · diet ·  └─ Nightly cron: deduct today's diet from stock
                   lists · purchases
                          │
                          ▼
           Shopping list = diet need + safety stock − stock
```

- **Stock is a ledger.** Nothing stores "how much milk is left": it is the sum of `stock_movements` (purchases, diet consumption, manual adjustments, waste). Every number can be traced back.
- **Consumption comes from the diet.** A nightly job deducts what the diet says was eaten. It is idempotent, so a retried run never double-counts.
- **Lists understand shopping reality.** Each item can be `pending`, `bought`, `postponed` (with reason, price seen and a reminder), `other_store` or `cancelled`. Postponed and other-store items carry over to the next list.
- **Receipts reconcile, they don't double-count.** Marking an item bought adds stock right away; a receipt photo later corrects that movement with the real quantity and price.
- **Prices accumulate.** Every receipt and every "too expensive" note becomes a price observation, so the pantry also builds a personal price history.

## Repository layout

| Path | What it is | Status |
|---|---|---|
| `supabase/migrations/` | Postgres schema (tables, ledger view, RLS) | ✅ v0.1 |
| `mcp-server/` | Remote MCP server on Cloudflare Workers, 14 tools | ✅ v0.1 |
| `bot/` | Telegram bot: lists out, natural-language replies and photos in | 🔜 |
| `app/` | Optional PWA to view and tick the list offline | 🔜 |

See [`docs/roadmap.md`](docs/roadmap.md) for the next pieces and their specs.

## MCP tools

| Tool | Does |
|---|---|
| `generate_shopping_list` / `get_shopping_list` | Build or read the list, grouped by aisle, with a ready-to-send message |
| `update_shopping_items` | Apply what the user reports while shopping (bought, postponed, other store, cancelled) |
| `mark_pending_as_bought` | "Compré todo lo demás" |
| `record_purchase` | Store a receipt: stock, prices, spend; reconciles with the list |
| `get_stock` / `set_stock` / `record_consumption` | Read stock, correct it after a count or photo, log extra consumption or waste |
| `list_products` / `upsert_product` | Catalog with aisles, package sizes, safety stock and aliases for receipt labels |
| `get_diet` / `set_diet_item` / `remove_diet_item` | The diet that drives consumption and the list |
| `price_history` | Prices per base unit over time |

## Setup (free tiers)

1. **Database.** Create a free [Supabase](https://supabase.com) project and run `supabase/migrations/0001_init.sql` in the SQL editor. Copy the project URL and the `service_role` key (Settings → API).
2. **MCP server.**
   ```bash
   cd mcp-server
   npm install
   npx wrangler login
   npx wrangler secret put SUPABASE_URL
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put MCP_TOKEN          # openssl rand -hex 32
   npm run deploy
   ```
3. **Connect Claude.** Add a custom connector with the URL `https://pantry-agent-mcp.<your-subdomain>.workers.dev/mcp/<MCP_TOKEN>`.
4. **Load your data.** In a new chat: "Creá estos productos…", "Esta es mi dieta…", then "Generá la lista del súper".

Local development: copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`. Tests: `npm test`. Types: `npm run typecheck`.

## Security notes

- Row Level Security is enabled with no policies: only the service role can touch data, and that key lives only in Worker secrets.
- The MCP endpoint is protected by a long random token (path or `Authorization: Bearer`). Treat the connector URL like a password. OAuth is on the roadmap.

## License

MIT
