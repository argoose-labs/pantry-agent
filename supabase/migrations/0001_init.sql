-- pantry-agent: initial schema
-- Stock is never stored directly: it is the sum of stock_movements (a ledger).
-- Quantities are always in the product's base unit (g, ml or unit).

create type stock_movement_kind as enum ('purchase', 'consumption', 'adjustment', 'waste');
create type list_item_status as enum ('pending', 'bought', 'postponed', 'other_store', 'cancelled');

-- Catalog ---------------------------------------------------------------

create table products (
  id            bigint generated always as identity primary key,
  name          text not null unique,
  aliases       text[] not null default '{}',      -- "leche la serenisima", "leche descremada"...
  aisle         text not null default 'Otros',     -- used to group the shopping list
  unit          text not null check (unit in ('g', 'ml', 'unit')),
  pack_size     numeric check (pack_size > 0),     -- typical package in base unit (1000 ml carton)
  min_quantity  numeric not null default 0 check (min_quantity >= 0), -- safety stock
  created_at    timestamptz not null default now()
);

-- Stock ledger ----------------------------------------------------------

create table stock_movements (
  id           bigint generated always as identity primary key,
  product_id   bigint not null references products (id) on delete cascade,
  kind         stock_movement_kind not null,
  quantity     numeric not null,                   -- signed: + in, - out
  note         text,
  occurred_at  timestamptz not null default now()
);
create index stock_movements_product_idx on stock_movements (product_id);

create view current_stock as
select
  p.id                              as product_id,
  p.name,
  p.unit,
  p.aisle,
  p.min_quantity,
  coalesce(sum(m.quantity), 0)      as quantity
from products p
left join stock_movements m on m.product_id = p.id
group by p.id;

-- Diet ------------------------------------------------------------------

create table diet_items (
  id          bigint generated always as identity primary key,
  weekday     smallint check (weekday between 0 and 6), -- 0 = domingo ... 6 = sábado; null = todos los días
  meal        text not null,                            -- "desayuno", "almuerzo"...
  product_id  bigint not null references products (id) on delete cascade,
  quantity    numeric not null check (quantity > 0),
  active      boolean not null default true
);

-- One row per diet item already deducted on a given day, so the daily job is idempotent.
create table diet_consumption_log (
  day           date not null,
  diet_item_id  bigint not null references diet_items (id) on delete cascade,
  movement_id   bigint references stock_movements (id) on delete set null,
  primary key (day, diet_item_id)
);

-- Shopping lists --------------------------------------------------------

create table shopping_lists (
  id            bigint generated always as identity primary key,
  status        text not null default 'open' check (status in ('open', 'closed')),
  horizon_days  int not null default 7,
  created_at    timestamptz not null default now(),
  closed_at     timestamptz
);
create unique index one_open_shopping_list on shopping_lists (status) where status = 'open';

create table shopping_list_items (
  id                 bigint generated always as identity primary key,
  list_id            bigint not null references shopping_lists (id) on delete cascade,
  product_id         bigint not null references products (id) on delete cascade,
  quantity           numeric not null check (quantity > 0),
  status             list_item_status not null default 'pending',
  reason             text,             -- "muy caro", "no había"...
  seen_price         numeric,          -- price seen when postponing for price
  store              text,             -- where to buy it instead (other_store)
  remind_at          date,
  stock_movement_id  bigint references stock_movements (id) on delete set null, -- set when marked bought
  updated_at         timestamptz not null default now(),
  unique (list_id, product_id)
);

-- Purchases and prices --------------------------------------------------

create table purchases (
  id            bigint generated always as identity primary key,
  store         text,
  purchased_at  timestamptz not null default now(),
  total         numeric,
  receipt_path  text                   -- Supabase Storage path of the receipt photo
);

create table purchase_items (
  id           bigint generated always as identity primary key,
  purchase_id  bigint not null references purchases (id) on delete cascade,
  product_id   bigint references products (id) on delete set null, -- null when the label was not matched
  raw_label    text,                                              -- text as printed on the receipt
  quantity     numeric,
  unit_price   numeric,
  line_total   numeric
);

create table price_observations (
  id            bigint generated always as identity primary key,
  product_id    bigint not null references products (id) on delete cascade,
  store         text,
  price         numeric not null check (price >= 0),  -- price per base unit
  source        text not null check (source in ('receipt', 'seen', 'manual')),
  observed_at   timestamptz not null default now()
);
create index price_observations_product_idx on price_observations (product_id, observed_at desc);

-- Security --------------------------------------------------------------
-- RLS on with no policies: only the service role (used by the MCP server
-- and the bot, never shipped to a browser) can read or write.

alter table products              enable row level security;
alter table stock_movements       enable row level security;
alter table diet_items            enable row level security;
alter table diet_consumption_log  enable row level security;
alter table shopping_lists        enable row level security;
alter table shopping_list_items   enable row level security;
alter table purchases             enable row level security;
alter table purchase_items        enable row level security;
alter table price_observations    enable row level security;
