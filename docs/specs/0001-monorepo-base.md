# Spec 0001 — Monorepo base (pnpm workspaces + ledger guarantees)

Status: ready for implementation · Owner: Lucas · Implementer: coding agent (Antigravity)

## 0. Read this first

The repository is **not empty**. `main` already contains v0.1:

- `supabase/migrations/0001_init.sql` — full schema (products with base unit, `stock_movements` ledger + `current_stock` view, `diet_items`, `diet_consumption_log`, `shopping_lists` / `shopping_list_items` with the 5 statuses, `purchases`, `purchase_items`, `price_observations`, RLS on with no policies).
- `mcp-server/` — a single npm package: Cloudflare Worker with the MCP server (`src/index.ts`, `src/tools.ts`), a Supabase-backed `PantryService` (`src/service.ts`), pure logic (`src/planning.ts`, `src/resolve.ts`) and vitest tests (`test/planning.test.ts`).

This task **restructures** that code into a pnpm monorepo and **adds one migration** that moves the stock guarantees (idempotent diet cron, receipt reconciliation without double counting) from best-effort TypeScript into the database. It is not a rewrite. Behaviour of the 14 MCP tools must stay the same unless this spec says otherwise.

Before starting, read `README.md`, `docs/roadmap.md`, `supabase/migrations/0001_init.sql` and every file in `mcp-server/`.

## 1. Design rules (non-negotiable)

1. **Stock is a ledger.** No table or column ever stores a "current quantity". Stock = `sum(stock_movements.quantity)` per product (the `current_stock` view).
2. **Base units only.** Every quantity in the database and in function signatures is in the product's base unit: `g`, `ml` or `unit`.
3. **Consumption comes from the diet**, deducted by a nightly cron that is idempotent: running it any number of times for the same day produces the same ledger.
4. **List item statuses** are exactly `pending`, `bought`, `postponed`, `other_store`, `cancelled` (existing enum `list_item_status`). Do not add or rename.
5. **Receipts reconcile, never duplicate.** An item already marked `bought` on the list has a stock movement; a receipt line for it corrects that movement instead of adding a second one.
6. **The Supabase `service_role` key never reaches a browser or the repo.** Only Worker secrets / local `.dev.vars` (git-ignored). Example files contain placeholders only.
7. Code, identifiers, comments, commit messages and README in **English**. User-facing strings (MCP tool error messages, future bot texts) stay in **Rioplatense Spanish**, as they are today.
8. Everything must run on free tiers (Supabase, Cloudflare Workers, GitHub Actions on a public/private repo free minutes).
9. Scripts must work on **Windows and Linux** (the owner develops on Windows): no `rm -rf`, no bash-only syntax in `package.json` scripts.

## 2. Target layout

```
/
├─ package.json              # private root, scripts only, "packageManager": "pnpm@<latest 10.x>"
├─ pnpm-workspace.yaml       # packages: ["packages/*"]
├─ tsconfig.base.json        # shared compiler options (from mcp-server/tsconfig.json)
├─ .gitignore                # updated, see §6
├─ .github/workflows/ci.yml  # install + typecheck + test
├─ supabase/
│  └─ migrations/
│     ├─ 0001_init.sql       # UNCHANGED (already applied in production)
│     └─ 0002_ledger_guarantees.sql   # NEW, see §4
├─ packages/
│  ├─ core/   @pantry-agent/core   # pure domain logic, zero I/O, zero runtime deps
│  ├─ db/     @pantry-agent/db     # Supabase client + PantryService + SQL tests
│  ├─ mcp/    @pantry-agent/mcp    # Cloudflare Worker: MCP server + nightly cron
│  └─ bot/    @pantry-agent/bot    # Cloudflare Worker stub for v0.2 (health only)
└─ docs/
   ├─ roadmap.md
   └─ specs/0001-monorepo-base.md  # this file
```

`mcp-server/` is removed at the end (use `git mv` so history follows the files). The PWA is **out of scope**; it will be `packages/pwa` later.

### Package contents

| Package | Gets | Depends on |
|---|---|---|
| `core` | `planning.ts`, `resolve.ts` (moved as is), `renderList` + `STATUS_LABEL` + `ListStatus` (moved out of `service.ts` into `src/render.ts`), shared domain types (`Product`, `DietItem`, `PlannedItem`, `ListStatus`, `StockMovementKind`, `Unit`), `PantryError`. `src/index.ts` re-exports all public symbols. | nothing at runtime |
| `db` | `createService(env)`, `PantryService` (from `service.ts`), `Env` type with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, a `test/` folder with SQL tests (§5). | `core`, `@supabase/supabase-js` |
| `mcp` | `src/index.ts` (fetch + scheduled), `src/tools.ts`, `wrangler.toml`, `.dev.vars.example`. Its `Env` extends db's `Env` with `MCP_TOKEN`. | `core`, `db`, `@modelcontextprotocol/sdk`, `zod` |
| `bot` | `src/index.ts`: a Worker whose `fetch` returns `ok` on `GET /health` and 404 otherwise. `wrangler.toml` (name `pantry-agent-bot`, no cron, no routes), `.dev.vars.example` listing future secrets as placeholders: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_OWNER_CHAT_ID`, `GEMINI_API_KEY`. One smoke test for `/health`. No Telegram or Gemini logic. | `core`, `db` |

### Package conventions

- Every package: `"private": true`, `"type": "module"`, scripts `test` (`vitest run`) and `typecheck` (`tsc --noEmit`).
- Internal packages are consumed **as TypeScript source**, no build step: `"exports": { ".": "./src/index.ts" }` and dependencies declared as `"@pantry-agent/core": "workspace:*"`. Wrangler bundles them.
- Keep the dependency versions currently in `mcp-server/package.json` (TypeScript, vitest, wrangler, workers-types, MCP SDK, supabase-js, zod). Shared dev tools (`typescript`, `vitest`) go in the root `devDependencies`; runtime deps go in the package that imports them.
- `tsconfig.base.json` holds the current compiler options (`strict`, `ES2022`, `moduleResolution: Bundler`, `noEmit`, `isolatedModules`, `skipLibCheck`). `core` sets `"types": []` so it cannot use Worker or Node globals; `mcp` and `bot` add `@cloudflare/workers-types`; `db` tests may add Node types.
- Root `package.json` scripts: `test` → `pnpm -r test`, `typecheck` → `pnpm -r typecheck`, `dev:mcp` → `pnpm --filter @pantry-agent/mcp dev`, `deploy:mcp` → `pnpm --filter @pantry-agent/mcp deploy`.
- The Worker name in `packages/mcp/wrangler.toml` stays `pantry-agent-mcp` and the cron stays `0 2 * * *` so the deployed URL and schedule do not change.

## 3. Code moves (behaviour-preserving)

1. Move `planning.ts`, `resolve.ts` and their tests to `core`. Split `test/planning.test.ts` into `planning.test.ts` and `resolve.test.ts` if convenient. All existing assertions must still pass unchanged.
2. Move `renderList`, `STATUS_LABEL`, `ListStatus` from `service.ts` to `core/src/render.ts`. Add tests: empty list → `'No falta nada 🎉'`; grouping by aisle; status prefixes; `other_store` shows `(en <store>)`; reason shown otherwise; pending count in the header.
3. Move `PantryError` to `core` (tools.ts relies on `instanceof PantryError`; there must be exactly one class).
4. Move `service.ts` to `db`. Only the two methods in §4.5 change.
5. Move `index.ts`, `tools.ts`, `wrangler.toml`, `.dev.vars.example` to `mcp`. Update imports only, plus the optional `dedupe_key` input in §4.5.

## 4. Migration `0002_ledger_guarantees.sql`

Must apply cleanly **on top of 0001 on a database that already has v0.1 data** (it will be pasted in the Supabase SQL editor). Wrap it in `begin; … commit;`. Do not edit `0001_init.sql`.

### 4.1 Ledger sanity

- Check constraint on `stock_movements`, named `stock_movements_sign_by_kind`:
  `purchase` → `quantity > 0`; `consumption` and `waste` → `quantity < 0`; `adjustment` → `quantity <> 0`.
  Put a commented pre-flight query at the top of the file that lists violating rows, so the owner can check before applying.
- `alter view current_stock set (security_invoker = true);` — without it the view runs with its owner's rights and bypasses RLS for the `anon` / `authenticated` roles through the REST API.
- Unique partial index: `shopping_list_items (stock_movement_id) where stock_movement_id is not null` — one movement belongs to at most one list item.

### 4.2 Idempotent diet consumption

- `diet_consumption_log`: add `quantity numeric` (snapshot of what was deducted, positive, base unit). Backfill existing rows with `-stock_movements.quantity` through `movement_id`. Add a unique partial index on `movement_id where movement_id is not null`.
- New function `apply_diet_consumption(p_day date) returns integer` (`language plpgsql`, `security invoker`, `set search_path = public`):
  - For each active `diet_items` row whose `weekday` is null or equals `extract(dow from p_day)` (0 = Sunday, same convention as `core/weekdayOf`):
    1. `insert into diet_consumption_log (day, diet_item_id, quantity) … on conflict (day, diet_item_id) do nothing returning …`
    2. Only if a row was inserted: insert the `consumption` movement (`-quantity`, note `dieta <p_day> <meal>`, `occurred_at` = `p_day` at 23:00 `America/Argentina/Buenos_Aires`) and set `movement_id` on the log row.
  - Returns the number of items applied in this call. A second call for the same day returns 0 and adds no rows.
  - Everything runs in the function's single transaction, so a crash cannot leave a movement without its log row or vice versa.

### 4.3 Receipt reconciliation

- `purchase_items`: add `stock_movement_id bigint references stock_movements (id) on delete set null`, with a unique partial index `where stock_movement_id is not null` — one movement is explained by at most one receipt line.
- `purchases`: add `dedupe_key text` with a unique index (nullable). Callers pass something stable (the Telegram photo's `file_unique_id`, or a hash of store + date + total) so a re-delivered receipt is not stored twice.
- New function `reconcile_purchase_item(p_purchase_item_id bigint, p_since timestamptz) returns jsonb` (`plpgsql`, `security invoker`, `search_path = public`):
  - Raise an exception if the purchase item does not exist, already has `stock_movement_id`, has `product_id` null, or has `quantity` null or ≤ 0.
  - Look for the most recent `shopping_list_items` row with the same `product_id`, `status = 'bought'`, `stock_movement_id` not null, `updated_at >= p_since`, **and whose movement is not yet linked to any `purchase_items` row**. Lock it (`for update skip locked`).
  - If found: update that movement's `quantity` to the receipt quantity and `note` to `ticket #<purchase_id>`; link it on the purchase item. Return `{"reconciled": true, "movement_id": …}`.
  - If not found: insert a new `purchase` movement with the receipt quantity, link it. Return `{"reconciled": false, "movement_id": …}`.
- Calling it twice for the same purchase item raises (the item is already linked), so stock can never be added twice for one receipt line.

### 4.4 Permissions

For both functions: `revoke execute on function … from public, anon, authenticated;` and `grant execute on function … to service_role;`. Postgres grants execute to `public` by default and Supabase exposes functions over REST, so this revoke is mandatory.

### 4.5 Service changes in `db`

- `applyDietConsumption(day)` → `this.db.rpc('apply_diet_consumption', { p_day: day })`; return `{ day, applied }` as today. Remove the insert-then-delete workaround.
- `recordPurchase(input)`:
  - Accept optional `dedupe_key`. If a purchase with that key exists, return `{ purchase_id, duplicate: true, items: [] }` and write nothing.
  - For each matched line: insert the `purchase_items` row, then call `rpc('reconcile_purchase_item', { p_purchase_item_id, p_since })` with the same 2-day window as today. Use its `reconciled` flag for `reconciled_with_list` in the result. Unmatched lines are stored without a movement, exactly as today.
  - Price observations unchanged.
- `mcp/src/tools.ts`: add optional `dedupe_key: z.string().optional()` to `record_purchase`'s input, described as "Stable id of the receipt (e.g. photo id) to avoid storing it twice".

## 5. Tests

All tests use **vitest** and run with `pnpm test` from the root with no network, no Docker and no Supabase account.

- `core`: existing tests + `render.test.ts` (§3.2). Coverage of `core/src` ≥ 90 % lines is nice to have, not required.
- `db`: SQL tests with **PGlite** (`@electric-sql/pglite`, dev dependency of `db` only). A helper creates a fresh in-memory database per test file, creates the roles Supabase provides (`anon`, `authenticated`, `service_role`, `nologin`), then executes every file in `supabase/migrations/` in name order, **unmodified**. Required cases:
  1. Migrations apply in order on an empty database.
  2. Sign constraint: a `purchase` with negative quantity and a `consumption` with positive quantity are rejected.
  3. `current_stock` sums movements and has `security_invoker=true` in `pg_class.reloptions`.
  4. `apply_diet_consumption`: with one daily item and one item for another weekday, the first call returns 1 and creates one movement + one log row with `quantity`; the second call returns 0 and the ledger is unchanged; an inactive item is never applied.
  5. `reconcile_purchase_item` with a bought list item: updates the existing movement (no new movement), links it, `current_stock` equals the receipt quantity.
  6. Same product bought on the list, two receipt lines: the first reconciles, the second creates a new movement (the list movement is not reused).
  7. Without a list item, or with one older than `p_since`: a new `purchase` movement is created.
  8. Calling `reconcile_purchase_item` twice for the same purchase item raises and stock does not change.
  9. Inserting two `purchases` with the same `dedupe_key` fails.
  10. `anon` cannot execute either function (`set role anon` → permission error).
- `bot`: `/health` returns 200 `ok`, any other path 404.
- `mcp`: keep it compiling; a test for the token check is welcome but optional.

## 6. Repo hygiene

- `.gitignore`: keep current entries; add `.dev.vars*` with `!.dev.vars.example`, `.env*` with `!.env.example`, `coverage/`, `supabase/.temp/`, `.pnpm-store/`.
- Delete `mcp-server/package-lock.json`; commit `pnpm-lock.yaml`.
- `.github/workflows/ci.yml`: on push and pull_request; Node LTS; pnpm via `pnpm/action-setup`; `pnpm install --frozen-lockfile`; `pnpm typecheck`; `pnpm test`. No secrets used.
- README: update "Repository layout" to the new paths (`packages/core`, `packages/db`, `packages/mcp`, `packages/bot`, `packages/pwa` 🔜); Setup step 1 says to run `0001` and then `0002`; Setup step 2 uses `pnpm install` at the root and `pnpm --filter @pantry-agent/mcp exec wrangler …`; local dev and test commands become `pnpm dev:mcp`, `pnpm test`, `pnpm typecheck`. Keep the rest of the text.
- `docs/roadmap.md`: change `bot/` → `packages/bot/`, `app/` → `packages/pwa/`, and `mcp-server/src/service.ts` → `packages/db/src/service.ts`. Do not mark milestones as done.

## 7. Out of scope

Telegram logic, Gemini calls, PWA, OAuth, multi-household, moving the cron to the bot Worker, changing how un-marking a `bought` item removes its movement, catching up days the cron missed, Supabase type generation. Do not deploy anything.

## 8. Acceptance criteria

The work is done when **all** of these hold on a fresh clone:

1. `pnpm install` then `pnpm typecheck` and `pnpm test` pass at the root, on Linux (CI) and on Windows.
2. The layout matches §2; `mcp-server/` no longer exists; `git log --follow packages/core/src/planning.ts` shows the v0.1 history.
3. `packages/core` has no runtime dependencies and does not import from `db`, `mcp`, `bot`, Supabase, Node or Workers APIs.
4. All 14 MCP tools are still registered with the same names and input schemas (plus the optional `dedupe_key`).
5. `pnpm --filter @pantry-agent/mcp exec wrangler deploy --dry-run` and the same for `bot` succeed (bundling works with workspace packages).
6. `0001_init.sql` is byte-for-byte unchanged; `0002_ledger_guarantees.sql` exists and every test in §5 passes against it.
7. Searching the repo for `service_role` finds it only in: SQL grants, `Env` type names, `.dev.vars.example` placeholders, README and comments. No real key, token or URL of a real project is committed.
8. CI is green on the pull request.
9. One PR from branch `feat/monorepo-base` into `main`, titled `Monorepo base: pnpm workspaces and ledger guarantees`, with a short description listing the moved files, the new migration and how to apply `0002` in Supabase.
