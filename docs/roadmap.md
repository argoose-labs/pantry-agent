# Roadmap

Each milestone is self-contained so it can be built in isolation (e.g. delegated to another model) against the schema in `supabase/migrations/` and the service in `mcp-server/src/service.ts`.

## v0.1 — Data model + MCP server ✅

Schema, ledger-based stock, diet-driven consumption, shopping list with statuses, receipts with reconciliation, price history, 14 MCP tools, nightly cron.

## v0.2 — Telegram bot (`bot/`)

The main interface. A second Cloudflare Worker receiving Telegram webhooks.

- **Out:** `/lista` (or "voy al súper") sends `renderList()` output. Optional inline buttons to tick items.
- **In, text:** send the message plus the current list to Gemini with a JSON schema and get back actions:
  `[{ "product": "leche", "action": "postponed", "reason": "precio", "seen_price": 2500 }]`.
  Execute them with the same `PantryService` methods the MCP tools use. If confidence is low or a product is ambiguous, ask instead of acting.
- **In, photo:** Gemini vision reads the receipt into `record_purchase` items (`raw_label`, `quantity`, `unit_price`, `line_total`, `store`, `total`). Store the photo in Supabase Storage (`receipt_path`). Unmatched labels → ask "¿Qué es 'LCH DESC 1L'?" and save the answer as an alias.
- **In, fridge photo:** Gemini proposes counts → confirm → `set_stock`.
- **Reminders:** daily cron sends postponed items whose `remind_at` is today.
- **Security:** accept updates only from the owner's Telegram chat id; verify Telegram's secret token header.
- Reply after every action with a one-line summary ("Anotado: 6 comprados, leche pospuesta").

## v0.3 — PWA (`app/`)

Optional. Static site on Cloudflare Pages that talks to a small authenticated API on the Worker (never the service key in the browser).

- List grouped by aisle, tap to tick, works offline (service worker + IndexedDB queue, sync on reconnect).
- Stock and price history views.

## v0.4 — Spend and data

- Monthly spend by aisle and store from `purchases` / `purchase_items` (feeds personal finances).
- Price trends per product; "cheapest store seen" hint on the list.
- OAuth for the MCP connector instead of a path token.

## Ideas

- Expiry dates per batch (`stock_movements.expires_at`) and "use first" suggestions.
- Multi-household support (household_id on every table + RLS policies) — needed to offer it as an Argoose product.
