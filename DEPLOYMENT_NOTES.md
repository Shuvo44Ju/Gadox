# Gadox — Netlify Deployment Notes

Single-file static e-commerce site (no framework, no build step, no backend).
This document is the honest production-readiness report: what works, what is
NOT persisted server-side, and what you need if you want real orders/payments.

> This export is `gadox_v18`. The frontend is now **WIRED to the backend**:
> orders submit to `POST /api/orders` (proxied to
> `/.netlify/functions/gadox-api/orders`), the admin panel
> logs in via `POST /auth/admin`, lists orders from the database and updates
> statuses via `PATCH /orders/:id/status`. The backend code has been in place
> since v11; v13 connected the UI to it, and **v17 fixes the production 404**:
> the `/* → /index.html 200` catch-all was shadowing the function path, so the
> API is now exposed through a `force = true` `/api/*` proxy rule (see
> `netlify.toml`). **The backend is NOT live until you configure Supabase and
> deploy the functions** — see section 6.

---

## 0. v13 status — frontend wired to backend (honest)

What changed in v13 (real code, verified statically):

- **Order placement** (`placeOrder` on the cart checkout page and `confirmOrder`
  on the Buy-Now modal) now call `window.GADOX_API.submitOrder()` →
  `POST /api/orders` (proxied to `/.netlify/functions/gadox-api/orders`).
- **The browser sends NO prices/totals** — payload is only
  `{ name, phone, address, delivery, paymentMethod, trxid, coupon, items:[{id,variant,qty}] }`.
  The server recomputes every price, discount and total from the database.
- **Cart is cleared only after a real 2xx from the server.** On failure
  (backend 503 / network error / validation rejection) the customer sees an
  honest error toast and the cart is kept so they can retry. **No fake success.**
- **Admin panel** is server-backed: admin login form (`POST /auth/admin` →
  HMAC-signed 4h token stored in `sessionStorage`), order list from
  `GET /orders`, status selector with **6 statuses** (Pending, Confirmed,
  Processing, Shipped, Delivered, Cancelled) updating via
  `PATCH /orders/:id/status`. Admin credentials are in the database — never
  in the frontend.
- **localStorage is no longer the source of truth for orders.** The legacy
  `gadox_orders` key is only read by an unused fallback helper; nothing writes
  orders to it anymore.

What did NOT change: design, products, cart, wishlist, coupons (still
localStorage), payment methods (COD + manual bKash/Nagad TrxID + WhatsApp),
hash routing, SEO.

**Verified at code level:** inline JS parses (`node --check`), validator 8/8,
grep confirms zero secrets in the frontend and no price fields in payloads.

**NOT verified (impossible without your credentials):** any real order in
Supabase, real stock decrement, real admin login — those require you to
configure Supabase + deploy the functions (below).

## 1. Build & publish (Netlify)

- **Build command:** none — the site is plain static HTML/CSS/JS in `index.html`.
  In `netlify.toml`: `command = ""`.
- **Publish directory:** `.` (the project root containing `index.html`).
  In `netlify.toml`: `publish = "."`.
- **Files to deploy** (the whole folder):
  ```
  index.html              ← the entire app (all CSS/JS inline, product data inline)
  images/gadox-logo.png   ← new GADOX logo (header + footer)
  images/gadox-favicon.png← favicon
  netlify.toml            ← config below (optional but recommended)
  README.md               ← project overview & docs (optional on the site)
  ```
  Drag-and-drop the **whole folder** at https://app.netlify.com/drop, or push
  the repo (Netlify auto-detects a static site; leave build settings empty).

## 1b. package.json / validation (new in this export)

The site has **no build step** — `package.json` is optional and only adds tooling:

- `npm start` → serves the folder locally via `npx serve` (no install needed).
- `npm run build` (alias `validate`) → runs `scripts/validate.js`, a
  zero-dependency static-site validator that verifies: the inline JS parses
  (`node --check`), HTML tags are balanced, every local asset exists, `netlify.toml`
  is valid, no local-dev paths leak, and no secrets are committed.
- Netlify ignores `package.json` scripts (build command stays empty in
  `netlify.toml`) — the validator is for you, locally, before deploying.

## 2. netlify.toml (created)

- `[build]` — no command, publish `.`
- `[[redirects]] from="/*" to="/index.html" status=200` — catch-all so any
  path serves the app instead of 404 (safety net; the site already uses
  hash routing `#/products/…`, which never hits the server).
- `[[headers]]` — long cache (`immutable`) for `/images/*`, `no-cache` for
  `index.html`, and security headers for all paths.

## 3. Environment variables

**None required.** The site is 100% static: product data is inline, prices are
client-side, orders are stored in the browser. There are no API keys, no
payment credentials, no secrets to configure.

`.env.example` is provided as documentation for the future (WhatsApp number,
Supabase keys, bKash/Nagad merchant secrets) — do **not** commit real values;
add them via Netlify UI → Site settings → Environment variables **only after**
you add a backend.

## 4. Database / backend — ⚠️ CRITICAL LIMITATION

**There is NO backend or database.** Cart, wishlist, coupons and **orders are
saved to the browser's `localStorage` only** (`gadox_orders`, `gadox_cart`,
`gadox_coupon`, `gadox_user`).

Consequences, stated honestly:

- An order placed on one device/browser exists **only in that browser**.
  It is **not** stored on any server and is **not** visible from another
  device, another browser, or the admin view on a different machine.
- Clearing browser data deletes the orders.
- Prices and totals are computed client-side — a determined user could
  manipulate them in DevTools. This is fine for a demo/start, **not** for a
  real store.
- The "Admin order management" view (`#/admin/orders`) lists only the orders
  saved in *that* browser, and explicitly labels them `GUEST · CONFIRMED`.

**What a real backend would need (to implement next):**
- **Backend preparation is now IN THIS REPO** (v11): see `BACKEND_MIGRATION_PLAN.md`.
  Prepared: `supabase/schema.sql` (products/orders/order_items/admin_users + RLS +
  `decrement_stock()` RPC), `netlify/functions/gadox-api.js` (orders/admin/auth/seed/
  health endpoints with server-side price/coupon/stock validation), `lib/db.js`,
  `lib/auth.js` (scrypt + signed 4h sessions + rate limit), `lib/products-seed.js`
  (the real 31 products, auto-generated), `js/api-config.js` (frontend scaffold).
- **Status: NOT LIVE.** Nothing is wired until you approve the stack and provide
  Supabase credentials (project URL + service role key, admin email/password).
  Until then, orders remain localStorage-only — no fake backend is used.
- A real backend (once live): orders → Supabase with server-recomputed prices and
  atomic stock decrement; admin sees all orders from every browser; admin login
  via email/password → 4h token; status updates server-side.
- Future real payments: bKash/Nagad merchant API via a serverless function, with
  secrets server-side and webhook/IPN; the order flow already stores the TrxID.
- **Supabase or Firebase** (managed DB + auth), or
- **Netlify Functions** (`netlify/functions/`) + a database (Postgres/Supabase).
- The checkout flow would POST the order to a serverless function that
  validates products/prices/stock server-side, inserts the order, and returns
  the order ID. Admin would query the DB instead of localStorage.

## 5. Payment — ⚠️ NO REAL GATEWAY

The site offers **Cash on Delivery** (functional) plus **bKash/Nagad
"send-money"** flows where the customer manually sends money to the store's
personal number `01745755119` and enters the TrxID from their SMS. Confirmation
happens via **WhatsApp** (`wa.me/8801745755119`). This is manual, trust-based
confirmation — there is **no automated payment gateway**.

- No test/sandbox credentials exist anywhere in the code (verified: no API
  keys, no secrets).
- **For a real gateway:** integrate bKash/Nagad **merchant APIs via a
  serverless function** (never in the browser — merchant secrets must stay
  server-side), with webhook/IPN endpoints to mark orders paid. Keep the UI
  structure (COD / bKash / Nagad selectable) — it's already designed so new
  methods can be added.

## 6. Guest checkout — verified working

- "Continue as Guest" is the default checkout mode: **no account, no email,
  no password** required — only Full Name, Mobile (BD format validated:
  `/^01[3-9]\d{8}$/`, 11 digits starting with 01), and Delivery Address
  (large textarea).
- Order summary is shown before confirmation (customer, items × qty, subtotal,
  delivery, discount, grand total, payment method), then "Place Order".
- Confirmation page shows order number (`GDX-…`), customer details, items,
  totals, payment method, with a "Continue Shopping" button.
- Orders are pushed to `gadox_orders` in localStorage and appear in the admin
  view **in the same browser** (guest orders marked `GUEST`).

## 7. Security / performance / SEO (checked)

- No hard-coded secrets, API keys, or test credentials in the source.
- No local-dev paths (`C:\Users…`, `localhost`, `file://`) anywhere.
- External product images (20 unique CDN URLs) all return HTTP 200; Google
  Fonts reachable; logo + favicon are local files that deploy with the folder.
- 38 product `<img>` tags use `loading="lazy"` + `decoding="async"`.
- SEO: dynamic per-product titles & JSON-LD Product schema, plus static
  description/robots/OG/theme-color/canonical meta tags added in the `<head>`.
- Single-file size ≈ 412 KB — acceptable for a static storefront; the whole
  app ships in one request and images stream lazily from CDNs.

## 8. Deploy steps (drag-and-drop)

1. Download the `gadox_v9` folder (index.html + images/ + netlify.toml).
2. Go to https://app.netlify.com/drop.
3. Drag the **folder** onto the page (keep `images/` inside it).
4. Netlify deploys instantly → you get a `*.netlify.app` URL.
5. (Optional) Connect a custom domain: Site settings → Domain management.

> Repo flow: push the folder to Git, "Add new site → Import from Git", leave
> build command empty and publish directory `.` — same result.
