# Gadox — E-commerce Website

A complete, single-file static e-commerce storefront for mobile phones, earbuds,
smartwatches and routers (Bangladesh market). Plain **HTML + CSS + JavaScript** —
no framework, no build step, no backend.

> **Deployed live:** see your Netlify URL after deploying (drag-and-drop the folder).
> **Latest export:** `gadox_v18/` — this folder is the deployable project.
> **Backend status:** frontend is WIRED to the Netlify Function + Supabase backend.
> Orders place through `POST /api/orders` (proxied to
> `/.netlify/functions/gadox-api/orders`) and are stored in the central
> database. Until you configure Supabase (env vars + schema.sql) and deploy
> the functions, the API returns 503 and the UI shows an honest error.

---

## ✨ Features

- **31 real products** (15 HONOR phones, 6 earbuds, 6 smartwatches, 6 Netis routers)
  with inline product data, realistic specs (8 grouped spec sections per phone), prices in ৳
- **Full product details page** — two-column layout, image gallery + thumbnails + lightbox,
  variants, quantity selector, Add to Cart / Buy Now, wishlist, stock status
- **Related Products carousel** — horizontal swipe/arrow carousel with smart selection
  (same brand → category → series), plus Recently Viewed
- **Shopping cart** — live badge, dedicated cart page, coupons (`GADOX10`, `GADOX50`,
  `SAVE100`, `WELCOME5`), delivery charge, quantity rules
- **Guest checkout** — no account/email needed: name + BD mobile (`01XXXXXXXXX`) + address
- **Payment (manual)** — Cash on Delivery, or bKash/Nagad send-money + TrxID, WhatsApp confirmation
- **Admin order view** — `#/admin/orders` — server-backed: admin login, order list from the
  database, 6 statuses (Pending / Confirmed / Processing / Shipped / Delivered / Cancelled)
- **Search, filters, sorting, dark mode, SEO** (per-product titles + JSON-LD), hash-based routing
- **New GADOX logo** (header + footer) and favicon — transparent PNG, works in dark/light mode

## 🧱 Tech stack

| Layer | Technology |
|---|---|
| Frontend | Plain HTML5 / CSS3 / Vanilla JS (ES6+) — everything inline in `index.html` |
| Routing | Hash-based client-side (`#/`, `#/products/:slug`, `#/cart`, `#/checkout`, …) |
| Data | Product data inline in JS; cart/wishlist/coupons in `localStorage`; **orders in Supabase (Postgres) via Netlify Function** |
| Images | Product images from external CDN; logo/favicon local under `images/` |
| Backend | Netlify Function — `/api/*` (proxied to `/.netlify/functions/gadox-api`) (serverless) |

## 📁 Project structure

```
gadox_v13/
├── index.html              ← the ENTIRE app (CSS + JS + product data, single file)
├── netlify.toml            ← Netlify config (no build, publish ".", redirects, headers, functions)
├── package.json            ← optional: local preview + validation + product-export scripts
├── scripts/
│   ├── validate.js         ← zero-dependency static-site validator (npm run build)
│   └── export-products.js  ← extracts the 31 products from index.html → backend seed (npm run export:products)
├── js/
│   └── api-config.js       ← backend integration layer (WIRED): order submit, admin login, order list, status update
├── netlify/functions/      ← serverless backend (PREPARED, awaiting your Supabase credentials)
│   ├── gadox-api.js        ← POST /orders · GET /orders · PATCH status · auth/admin · seed/products · health
│   └── lib/                ← db.js (Supabase client), auth.js (scrypt + signed sessions), products-seed.js
├── supabase/
│   └── schema.sql          ← Postgres schema: products, orders, order_items, admin_users + RLS/RPC
├── .env.example            ← documents backend env vars (placeholders — none required for static deploy)
├── .gitignore              ← keeps .env / node_modules out of git
├── DEPLOYMENT_NOTES.md     ← honest production-readiness report + limitations
├── BACKEND_MIGRATION_PLAN.md ← the plan + what you must provide (read this before wiring the backend)
├── README.md               ← this file
└── images/
    ├── gadox-logo.png      ← new GADOX logo (header + footer)
    └── gadox-favicon.png   ← favicon
```

> **Backend status:** the `netlify/functions` + `supabase/` folders are a
> **prepared, credential-independent package** — they do nothing until you
> approve the plan (see `BACKEND_MIGRATION_PLAN.md`) and provide Supabase
> credentials. The site remains 100% functional in localStorage mode.

## 🚀 Run locally

```bash
# Option A — no tools, just open the file
open index.html            # (macOS/Linux) or double-click it — everything is inline

# Option B — local static server (recommended, keeps routing/relative paths clean)
npm start                  # runs: npx serve . -l 3000
# then open http://localhost:3000
```

> No `npm install` needed — `serve` is fetched on demand via `npx`.

## ✅ Validate the build

```bash
npm run build      # == npm run validate → node scripts/validate.js
```

Checks: JS parses, HTML tags balanced, all local assets exist, `netlify.toml`
valid, no local-dev paths, no committed secrets. For a site with no build step,
this **is** the build.

## 🌐 Deploy to Netlify

### Drag-and-drop (easiest)
1. Download the `gadox_v10` folder
2. Go to **https://app.netlify.com/drop**
3. Drag the **whole folder** (keep `images/` inside) onto the page
4. Done — you get a `*.netlify.app` URL instantly

### Git repo
1. Push this folder to GitHub/GitLab
2. Netlify → **Add new site → Import an existing project**
3. Build command: **empty** · Publish directory: **`.`**
4. Deploy

`netlify.toml` already sets: empty build command, publish `.`, catch-all
redirect `/* → /index.html` (200), cache + security headers.

### Custom domain
Site settings → **Domain management** → Add custom domain. No hard-coded URLs
anywhere in the app — relative paths only — so a custom domain works with zero
changes.

## ⚠️ Honest limitations (read before going live with real orders)

1. **No backend / database.** Cart, wishlist, coupons and **orders live in the
   browser's `localStorage` only** (`gadox_orders`, `gadox_cart`, …). Orders are
   NOT stored on any server: they are per-browser, not visible on other devices,
   and lost if browser data is cleared. The admin view (`#/admin/orders`) shows
   only same-browser orders.
2. **Prices & totals are client-side.** A determined user could edit them in
   DevTools. Fine for a demo/start — not for a real store.
3. **No real payment gateway.** COD is functional; bKash/Nagad is manual
   "send-money to 01745755119 + enter TrxID" with WhatsApp confirmation
   (`wa.me/8801745755119`). No merchant API, no test credentials.
4. **No authentication.** "Continue as Guest" means no account system exists.

## 🗺️ Roadmap — what a real backend needs

To make this a fully production-grade store you would add (in order):

| Need | Solution |
|---|---|
| Order persistence | **Supabase** (Postgres + Auth) or **Netlify Functions + DB**; checkout POSTs to a serverless function that validates prices/stock server-side and inserts the order; admin queries the DB |
| Auth (optional) | Supabase Auth / Netlify Identity — registered users get real accounts |
| Real payments | **bKash / Nagad merchant API** via a serverless function (secrets stay server-side), webhook/IPN marks orders paid — the UI already supports COD/bKash/Nagad selection |
| Env vars | After adding the backend, set them in Netlify → Site settings → Environment variables (see `.env.example`). **Never commit real values.** |

> The site was deliberately built as a static single file so it deploys anywhere
> with zero cost. The next step (serverless + DB) can be layered on without
> redesigning the frontend.

## 🔒 Security notes

- No API keys, payment credentials or secrets exist in the repo (verified by
  `npm run validate`).
- `netlify.toml` adds `X-Content-Type-Options: nosniff`, a strict
  `Referrer-Policy`, and a restrictive `Permissions-Policy`.
- `X-Frame-Options: ALLOWALL` is intentional (WhatsApp/embed links work) —
  tighten it if you don't need embedding.

## 📄 License

Private project — all rights reserved. Product names (HONOR, Netis) are
trademarks of their respective owners.
