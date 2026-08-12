# Gadox — Backend Migration Plan

**Status: PLAN + PREP DONE — AWAITING YOUR APPROVAL & CREDENTIALS**

This document is the honest plan for converting Gadox from a browser-only
(localStorage) store into a production system with a central backend/database.

> ⚠️ **Nothing in this repo is live yet.** The site you deploy today still
> stores cart/wishlist/orders in **localStorage only** (per-browser). The
> backend code below is **prepared, parsed-verified, and ready to wire** —
> but it will NOT take effect until you create the database and provide
> credentials. We will **never** fake backend responses or demo orders.

---

## 1. Proposed stack (why)

| Layer | Choice | Why |
|---|---|---|
| **Backend** | **Netlify Functions** (serverless JS) | Deploys on the same Netlify site — no separate server to manage, free tier, scales automatically |
| **Database** | **Supabase** (Postgres) | Free tier, real relational DB, row-level security, works perfectly with Netlify Functions |
| **Admin auth** | Supabase-style: `admin_users` table + scrypt-hashed passwords + HMAC-signed session tokens (4h) | Simple, secure, no third-party auth dependency; rate-limited login |
| **Payments** | Keep **COD + manual bKash/Nagad TrxID + WhatsApp** (no change) | Real gateway integration (bKash/Nagad merchant API) is a later, separate step requiring merchant accounts |

Alternative: **Firebase Firestore** instead of Supabase (also free tier). Supabase
is recommended because it is a proper SQL database with atomic stock updates,
row-level security, and easy SQL migrations.

---

## 2. What is already prepared (in this project, v11)

| File | Purpose | Status |
|---|---|---|
| `supabase/schema.sql` | Tables: `products`, `orders`, `order_items`, `admin_users`; triggers (`updated_at`, stock guard), `decrement_stock()` RPC, RLS (products public-read; orders/admin server-only) | ✅ created |
| `netlify/functions/gadox-api.js` | Single serverless endpoint: `POST /orders` (server-side validation: products exist → stock sufficient → **prices recomputed from DB** → coupon revalidated → delivery recomputed → atomic stock decrement → insert), `GET /orders` (admin), `PATCH /orders/:id/status` (admin), `POST /auth/admin` (login → token), `POST /seed/products` (seed 31 products), `GET /health` | ✅ created, parse-verified |
| `netlify/functions/lib/db.js` | Supabase client (service role key, server-side only) | ✅ created |
| `netlify/functions/lib/auth.js` | scrypt password hash/verify (constant-time), HMAC-signed 4h session, login rate-limit (5 fails → backoff) | ✅ created, unit-tested |
| `netlify/functions/lib/products-seed.js` | The **real 31 products** extracted from `index.html` (auto-generated) | ✅ created, verified 31 |
| `scripts/export-products.js` | Re-extracts products from index.html → seed file (single source of truth) | ✅ created, ran OK |
| `js/api-config.js` | Frontend integration scaffold: `API_BASE`, `isBackendConfigured()`, `submitOrderToBackend()` with **honest fallback** (never fakes success) | ✅ created |
| `.env.example` | All required env vars documented (placeholders only) | ✅ updated |
| `netlify.toml` | `[functions] directory = "netlify/functions"` + esbuild bundler | ✅ updated |
| `package.json` | Added `@supabase/supabase-js` + `export:products` / `functions:dev` scripts | ✅ updated |

**Endpoint map** (once deployed, all under your Netlify site):
```
POST /.netlify/functions/gadox-api/orders             guest checkout → creates order (server-validated)
GET  /.netlify/functions/gadox-api/orders             admin list orders (Bearer token)
PATCH /.netlify/functions/gadox-api/orders/:id/status admin update status (Bearer token)
POST /.netlify/functions/gadox-api/auth/admin         admin login → token
POST /.netlify/functions/gadox-api/seed/products      one-time seed (X-Seed-Token header)
GET  /.netlify/functions/gadox-api/health             backend liveness
```

---

## 3. What YOU must provide (I cannot create these)

I cannot sign up for external services or create real credentials for you.
You need to do these **once** (≈15 minutes):

1. **Create a free Supabase project** → https://supabase.com → *New project*
   - Copy: **Project URL** (e.g. `https://abcdefgh.supabase.co`)
   - Copy: **anon key** and **service_role key** (Settings → API)
     - 🔒 *service_role key bypasses RLS — never expose it in the browser; it goes only in Netlify env vars*
2. **Run the schema** — Supabase Dashboard → SQL Editor → paste the contents of
   `supabase/schema.sql` → *Run* (creates all tables, triggers, RPC, RLS)
3. **In Netlify** → Site settings → Environment variables, add:
   ```
   SUPABASE_URL=
   SUPABASE_SERVICE_ROLE_KEY=
   SUPABASE_ANON_KEY=
   GADOX_ADMIN_SECRET=        (long random string — run: openssl rand -hex 32)
   GADOX_SEED_TOKEN=          (long random string — run: openssl rand -hex 32)
   ADMIN_EMAIL=admin@gadox.com
   ADMIN_PASSWORD=            (strong password — stored scrypt-hashed)
   ```
4. **Seed the database** — after deploying the site once, run:
   ```
   curl -X POST https://<your-site>.netlify.app/.netlify/functions/gadox-api/seed/products \
     -H "X-Seed-Token: <GADOX_SEED_TOKEN>"
   ```
   → inserts the 31 real products (verified: count = 31).
5. **Create the admin user** — a setup helper (or a one-off script) creates the
   scrypt hash of `ADMIN_PASSWORD` into `admin_users`. (I can generate the
   exact SQL/script for this when you approve.)

---

## 4. What changes once the backend is live (after approval)

- **Orders** → `POST /orders` stores them in Supabase (`orders` + `order_items`),
  with **server-recomputed prices, coupon validation, delivery fee, and atomic
  stock decrement**. Admin sees ALL orders from every browser, not just one.
- **Admin** → login via `POST /auth/admin` (email + password) → 4h token →
  list orders / update status from the central DB.
- **Stock** → validated server-side against the DB (no more trusting the client).
- **Guest checkout** → unchanged UX; the order goes to the server (and still
  fires the WhatsApp confirmation).
- **Cart / wishlist / recent / coupons** → stay in localStorage (client-side
  convenience state). Orders are the only data that becomes server-persisted.

## 5. What does NOT change (honest)

- ❌ **No real payment gateway** yet — COD + manual bKash/Nagad TrxID + WhatsApp
  remain (real bKash/Nagad merchant API = future step, needs merchant accounts).
- ❌ **No full customer accounts** — checkout stays guest-only (name/phone/address).
- ⚠️ **Until you provide credentials, the deployed site keeps working exactly
  as today: localStorage orders only.** No fake backend is wired in.

---

## 6. Order of operations (after your approval)

1. You reply: **"Approved — Supabase"** + provide the 4 secrets (or confirm
   you've set them in Netlify yourself).
2. I wire `index.html` → `js/api-config.js` (submit orders to the function;
   status banners "Synced to server" vs "Saved in this browser only"; admin
   fetches central orders).
3. I add the admin-user creation script (scrypt hash of ADMIN_PASSWORD → DB).
4. You run the schema + set env vars + deploy; we verify end-to-end together
   (place an order → appears in DB → admin sees it → stock decremented).
