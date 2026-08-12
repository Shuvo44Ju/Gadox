-- ============================================================
-- Gadox — Supabase (Postgres) schema
-- Run this in: Supabase Dashboard → SQL Editor → New query → Run
-- (or: supabase db push / psql "$DATABASE_URL" -f schema.sql)
-- ============================================================
-- Tables: products, orders, order_items, admin_users
-- RLS: public can READ products; orders are server-only (service
-- role) — clients NEVER touch orders/order_items/admin_users.
-- ============================================================

-- ---------- EXTENSIONS ----------
create extension if not exists pgcrypto;

-- ---------- PRODUCTS ----------
create table if not exists public.products (
  id            uuid primary key default gen_random_uuid(),
  slug          text unique not null,
  name          text not null,
  category      text not null default 'phones',
  brand         text not null default 'HONOR',
  series        text not null default '',
  badge         text not null default '',
  badge_cls     text not null default '',
  price         integer not null check (price >= 0),
  old_price     integer not null default 0 check (old_price >= 0),
  stock         integer not null default 0 check (stock >= 0),
  rating        numeric(2,1) not null default 0,
  reviews       integer not null default 0,
  sku           text not null default '',
  keywords      text not null default '',
  "desc"        text not null default '',
  variants      jsonb not null default '[]'::jsonb,
  specs         jsonb not null default '[]'::jsonb,
  specs_detailed jsonb not null default '[]'::jsonb,
  image         text not null default '',
  images        jsonb not null default '[]'::jsonb,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_products_category on public.products (category);
create index if not exists idx_products_brand    on public.products (brand);
create index if not exists idx_products_active   on public.products (active) where active;

-- ---------- ORDERS ----------
create table if not exists public.orders (
  id            uuid primary key default gen_random_uuid(),
  order_id      text unique not null,              -- GDX-XXXXXX (user-visible)
  status        text not null default 'confirmed'
                check (status in ('pending','confirmed','processing','shipped','delivered','cancelled')),
  guest         boolean not null default true,
  -- customer snapshot (name / phone / address / email?)
  customer      jsonb not null default '{}'::jsonb,
  -- items snapshot: [{id,name,price,qty,image,variant}]
  items         jsonb not null default '[]'::jsonb,
  -- totals (server-recomputed, never trusted from client)
  subtotal      integer not null default 0,
  delivery      integer not null default 0,
  discount      integer not null default 0,
  total         integer not null default 0,
  -- coupon snapshot: {code,label,type,value}
  coupon        jsonb,
  -- payment: method (cod|bkash|nagad), method_name, paid_to, trxid
  payment       jsonb not null default '{}'::jsonb,
  source        text not null default 'web',        -- 'web' | 'admin'
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists idx_orders_created_at on public.orders (created_at desc);
create index if not exists idx_orders_status     on public.orders (status);

-- ---------- ORDER ITEMS (normalized copy; items jsonb is the denormalized snapshot) ----------
create table if not exists public.order_items (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid not null references public.orders(id) on delete cascade,
  product_id  uuid references public.products(id) on delete set null,
  slug        text not null default '',
  name        text not null,
  variant     jsonb,
  qty         integer not null check (qty > 0),
  unit_price  integer not null check (unit_price >= 0)
);
create index if not exists idx_order_items_order on public.order_items (order_id);

-- ---------- ADMIN USERS ----------
-- Password is stored as a scrypt hash created by the Netlify
-- function lib/auth.js (format: scrypt$N$r$p$salt$hash).
-- NEVER store plaintext passwords.
create table if not exists public.admin_users (
  id            uuid primary key default gen_random_uuid(),
  email         text unique not null,
  password_hash text not null,
  role          text not null default 'admin',
  created_at    timestamptz not null default now()
);

-- ---------- TRIGGERS ----------
-- Keep updated_at fresh on products + orders.
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end; $$;

drop trigger if exists trg_products_updated on public.products;
create trigger trg_products_updated
  before update on public.products
  for each row execute function public.set_updated_at();

drop trigger if exists trg_orders_updated on public.orders;
create trigger trg_orders_updated
  before update on public.orders
  for each row execute function public.set_updated_at();

-- Guard: stock can never go negative (atomic decrement in the
-- Netlify function uses: update products set stock = stock - qty
-- where id = $1 and stock >= qty;  → 0 rows = insufficient stock).
create or replace function public.products_stock_guard()
returns trigger language plpgsql as $$
begin
  if new.stock < 0 then
    raise exception 'stock cannot be negative for product %', new.slug;
  end if;
  return new;
end; $$;

drop trigger if exists trg_products_stock_guard on public.products;
create trigger trg_products_stock_guard
  before update on public.products
  for each row execute function public.products_stock_guard();

-- Atomic stock decrement used by the Netlify function when an
-- order is placed. Returns 0 rows (affects nothing) if stock < qty,
-- so the caller can detect an oversell and flag it.
create or replace function public.decrement_stock(p_product_id uuid, p_qty integer)
returns integer language plpgsql as $$
declare
  updated integer;
begin
  update public.products
     set stock = stock - p_qty
   where id = p_product_id
     and stock >= p_qty;
  get diagnostics updated = row_count;
  return updated;
end; $$;

-- ---------- ROW LEVEL SECURITY ----------
alter table public.products     enable row level security;
alter table public.orders       enable row level security;
alter table public.order_items  enable row level security;
alter table public.admin_users  enable row level security;

-- Anyone (anon key) may read active products — powers future
-- server-side catalog reads / the seed idempotency check.
drop policy if exists products_public_read on public.products;
create policy products_public_read
  on public.products for select
  using (active = true);

-- Orders / order_items / admin_users: NO anon access. All reads
-- and writes go through the Netlify function with the SERVICE
-- ROLE key (bypasses RLS server-side). This keeps customer PII
-- out of the browser entirely.
