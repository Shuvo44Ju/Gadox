'use strict';
// ============================================================
// Gadox — Netlify Function: /api (single serverless endpoint)
//
// Routes (under BOTH /.netlify/functions/gadox-api AND /api via proxy):
//   POST /api/orders            — create order (guest checkout)
//   GET  /api/orders            — admin: list orders (auth token)
//   PATCH /api/orders/:id/status— admin: update status (auth token)
//   POST /api/auth/admin        — admin login → signed token (4h)
//   POST /api/seed/products     — seed 31 products (setup)
//   GET  /api/health            — is the backend live?
//
// IMPORTANT: if SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are NOT
// set (static-only deploy), every route returns 503 with a clear
// message — the frontend falls back to localStorage. We NEVER
// fake success.
// ============================================================
const { supabase, dbReady } = require('./lib/db');
const {
  hashPassword, verifyPassword, signSession, verifySession,
  checkRateLimit, recordFailure, recordSuccess, FAIL,
} = require('./lib/auth');
const SEED_PRODUCTS = require('./lib/products-seed');

// ---- business constants (must mirror index.html) ----
const DELIVERY_FEE = 100;
const FREE_DELIVERY_ABOVE = 50000;
const EXPRESS_FEE = 150;
const COUPONS = {
  GADOX10: { type: 'percent', value: 10, label: '10% off' },
  GADOX50: { type: 'flat', value: 50, label: '৳50 off' },
  SAVE100: { type: 'flat', value: 100, label: '৳100 off' },
  WELCOME5: { type: 'percent', value: 5, label: '5% off' },
};

const json = (statusCode, body, extra = {}) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Cache-Control': 'no-store',
    ...extra,
  },
  body: JSON.stringify(body),
});

const bad = (msg, code = 'BAD_REQUEST') => json(400, { ok: false, code, message: msg });
const notFound = (msg = 'Not found') => json(404, { ok: false, code: 'NOT_FOUND', message: msg });
const unauthorized = (msg = 'Unauthorized') => json(401, { ok: false, code: 'UNAUTHORIZED', message: msg });

// ---------------- helpers ----------------

function parseBody(event) {
  try {
    const raw = event.body || '{}';
    const body = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return body && typeof body === 'object' ? body : {};
  } catch (e) {
    return {};
  }
}

function variantExtras(variants, selectedVariant) {
  // selectedVariant: {Color: "Ocean Blue", RAM: "12GB/512GB"}
  let extra = 0;
  if (!selectedVariant || typeof selectedVariant !== 'object') return 0;
  for (const v of Array.isArray(variants) ? variants : []) {
    if (v && typeof v === 'object' && v.name && selectedVariant[v.label] === v.name) {
      extra += Number(v.extra) || 0;
    }
  }
  return extra;
}

function normalizeBDPhone(phone) {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && /^01[3-9]/.test(digits)) return digits;
  if (digits.length === 13 && digits.startsWith('880')) {
    const eleven = '0' + digits.slice(3);
    if (/^01[3-9]/.test(eleven)) return eleven;
  }
  return null;
}

// ---------------- admin helpers ----------------

function requireAdmin(event) {
  const auth = (event.headers && (event.headers.authorization || event.headers.Authorization)) || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const session = verifySession(token);
  if (!session) return null;
  return session;
}

// ---------------- routes ----------------

async function createOrder(event) {
  const b = parseBody(event);
  const items = Array.isArray(b.items) ? b.items : [];

  if (!items.length) return bad('Order has no items', 'EMPTY_ORDER');
  if (items.length > 50) return bad('Too many items', 'ORDER_TOO_LARGE');

  // customer validation
  const name = String(b.name || '').trim();
  const address = String(b.address || '').trim();
  const phone = normalizeBDPhone(b.phone);
  if (name.length < 2 || name.length > 120) return bad('Please enter your full name', 'INVALID_NAME');
  if (!phone) return bad('Enter a valid BD number (11 digits starting with 01)', 'INVALID_PHONE');
  if (address.length < 5 || address.length > 2000) return bad('Please enter your delivery address', 'INVALID_ADDRESS');

  // payment validation
  const payMethod = String(b.paymentMethod || '').toLowerCase();
  const payNames = { cod: 'Cash on Delivery', bkash: 'bKash', nagad: 'Nagad' };
  if (!payNames[payMethod]) return bad('Please choose a payment method', 'INVALID_PAYMENT');
  let trxid = String(b.trxid || '').trim();
  if (payMethod !== 'cod') {
    if (!trxid || trxid.length < 6 || trxid.length > 64) return bad('Enter the TrxID from your SMS', 'INVALID_TRXID');
  } else {
    trxid = '';
  }

  const deliveryOpt = b.delivery === 'express' ? 'express' : 'standard';

  // ---- validate products + recompute prices SERVER-SIDE ----
  const db = supabase();
  const slugs = [...new Set(items.map((it) => String(it.id || '')))].filter(Boolean);
  if (!slugs.length) return bad('Order has no valid products', 'EMPTY_ORDER');

  const { data: prods, error: prodErr } = await db
    .from('products')
    .select('id, slug, name, price, old_price, stock, variants, image')
    .in('slug', slugs)
    .eq('active', true);

  if (prodErr) return json(500, { ok: false, code: 'DB_ERROR', message: 'Database error reading products' });
  const bySlug = new Map((prods || []).map((p) => [p.slug, p]));

  const validated = [];
  for (const it of items) {
    const slug = String(it.id || '');
    const p = bySlug.get(slug);
    if (!p) return bad(`One of your items is no longer available (${slug})`, 'PRODUCT_UNAVAILABLE');
    const qty = Math.floor(Number(it.qty) || 0);
    if (qty < 1 || qty > 99) return bad(`Invalid quantity for ${p.name}`, 'INVALID_QTY');
    if (p.stock <= 0) return bad(`${p.name} is out of stock`, 'OUT_OF_STOCK');
    if (qty > p.stock) return bad(`Only ${p.stock} of ${p.name} in stock`, 'INSUFFICIENT_STOCK');
    const variant = (it.variant && typeof it.variant === 'object') ? it.variant : null;
    const unit = Number(p.price) + variantExtras(p.variants, variant);
    validated.push({ productId: p.id, slug, name: p.name, qty, unit, variant, image: p.image });
  }

  // ---- coupon (server-side revalidation) ----
  let coupon = null;
  let discount = 0;
  if (b.coupon && b.coupon.code) {
    const c = COUPONS[String(b.coupon.code).toUpperCase()];
    if (!c) return bad('Invalid coupon code', 'INVALID_COUPON');
    const sub = validated.reduce((s, i) => s + i.unit * i.qty, 0);
    discount = c.type === 'percent'
      ? Math.round((sub * c.value) / 100)
      : Math.min(c.value, sub);
    coupon = { code: String(b.coupon.code).toUpperCase(), label: c.label, type: c.type, value: c.value };
  }

  // ---- totals (server-computed, client values ignored) ----
  const subtotal = validated.reduce((s, i) => s + i.unit * i.qty, 0);
  const delivery = subtotal === 0 ? 0 : (deliveryOpt === 'express' ? EXPRESS_FEE : (FREE_DELIVERY_ABOVE > 0 && subtotal >= FREE_DELIVERY_ABOVE ? 0 : DELIVERY_FEE));
  const total = Math.max(0, subtotal + delivery - discount);

  // ---- insert order + items (single insert; order_items populated
  //      from the items jsonb snapshot for normalized queries) ----
  const orderItemsRows = validated.map((v) => ({
    product_id: v.productId,
    slug: v.slug,
    name: v.name,
    variant: v.variant,
    qty: v.qty,
    unit_price: v.unit,
  }));
  const orderId = 'GDX-' + Date.now().toString(36).toUpperCase();
  const payload = {
    order_id: orderId,
    status: 'confirmed',
    guest: true,
    customer: { name, phone, address },
    items: validated.map((v) => ({
      id: v.slug, name: v.name, price: v.unit, qty: v.qty, image: v.image, variant: v.variant,
    })),
    subtotal,
    delivery,
    discount,
    total,
    coupon,
    payment: { method: payMethod, method_name: payNames[payMethod], paid_to: '01745755119', trxid },
    source: 'web',
  };

  const { data: orderRow, error: orderErr } = await db
    .from('orders')
    .insert(payload)
    .select('id, order_id, status, total, created_at')
    .single();

  if (orderErr) {
    return json(500, { ok: false, code: 'DB_ERROR', message: 'Failed to save order' });
  }

  // normalized order_items (best-effort; the jsonb snapshot is authoritative)
  if (orderItemsRows.length) {
    await db.from('order_items').insert(
      orderItemsRows.map((r) => ({ ...r, order_id: orderRow.id }))
    );
  }

  // stock decrement AFTER successful insert — best effort with guard.
  // Requires the SQL function decrement_stock() from supabase/schema.sql:
  //   update products set stock = stock - qty where id = $1 and stock >= qty
  const stockResults = [];
  for (const v of validated) {
    const { error } = await db.rpc('decrement_stock', { p_product_id: v.productId, p_qty: v.qty });
    stockResults.push({ slug: v.slug, ok: !error, error: error ? error.message : null });
  }
  const anyStockFail = stockResults.some((r) => !r.ok);

  return json(201, {
    ok: true,
    order: {
      orderId: orderRow.order_id,
      status: orderRow.status,
      total: orderRow.total,
      subtotal, delivery, discount,
      items: validated.map((v) => ({ name: v.name, qty: v.qty, unit: v.unit })),
      createdAt: orderRow.created_at,
    },
    stockApplied: !anyStockFail,
    stockResults,
  });
}

async function adminListOrders(event) {
  const session = requireAdmin(event);
  if (!session) return unauthorized();
  const db = supabase();
  const { data, error } = await db
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) return json(500, { ok: false, code: 'DB_ERROR', message: 'Failed to load orders' });
  return json(200, { ok: true, orders: data || [] });
}

async function adminUpdateStatus(event) {
  const session = requireAdmin(event);
  if (!session) return unauthorized();
  const id = (event.path || '').split('/').filter(Boolean).pop();
  const b = parseBody(event);
  const status = String(b.status || '');
  const allowed = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];
  if (!allowed.includes(status)) return bad('Invalid status', 'INVALID_STATUS');
  const db = supabase();
  const { data, error } = await db
    .from('orders')
    .update({ status })
    .eq('id', id)
    .select('id, order_id, status')
    .single();
  if (error) return notFound('Order not found');
  return json(200, { ok: true, order: data });
}

async function adminLogin(event) {
  const b = parseBody(event);
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  if (!email || !password) return bad('Email and password are required', 'INVALID_CREDENTIALS');

  const rl = checkRateLimit(email);
  if (rl.blocked) {
    return json(429, {
      ok: false, code: 'RATE_LIMITED',
      message: `Too many attempts. Try again in ${Math.ceil(rl.retryAfterMs / 1000)}s.`,
    });
  }

  const db = supabase();
  const { data: users } = await db
    .from('admin_users')
    .select('id, email, password_hash, role')
    .eq('email', email)
    .limit(1);

  const user = users && users[0];
  const valid = user && verifyPassword(password, user.password_hash);
  if (!valid) {
    recordFailure(email);
    return json(401, FAIL);
  }
  recordSuccess(email);
  const token = signSession(user.id, user.email);
  return json(200, { ok: true, token, admin: { id: user.id, email: user.email, role: user.role }, expiresIn: 4 * 3600 });
}

async function seedProducts(event) {
  // Guarded by GADOX_SEED_TOKEN (or GADOX_ADMIN_SECRET) — setup only.
  const provided = String((event.headers && (event.headers['x-seed-token'] || event.headers['X-Seed-Token'])) || '');
  const expect = process.env.GADOX_SEED_TOKEN || process.env.GADOX_ADMIN_SECRET;
  if (!expect || provided !== expect) return unauthorized('Invalid seed token');
  const db = supabase();
  const { count, error: cntErr } = await db.from('products').select('id', { count: 'exact', head: true });
  if (cntErr) return json(500, { ok: false, code: 'DB_ERROR', message: 'DB error' });
  if ((count || 0) > 0) {
    return json(409, { ok: false, code: 'ALREADY_SEEDED', message: `Products already exist (${count}). Delete the rows to re-seed.` });
  }
  const { data, error } = await db.from('products').insert(SEED_PRODUCTS).select('slug');
  if (error) return json(500, { ok: false, code: 'DB_ERROR', message: error.message });
  return json(201, { ok: true, seeded: (data || []).length, slugs: (data || []).map((r) => r.slug) });
}

async function health() {
  const dbOk = dbReady();
  let dbReachable = false;
  let productCount = null;
  if (dbOk) {
    try {
      const { count, error } = await supabase().from('products').select('id', { count: 'exact', head: true });
      if (!error) { dbReachable = true; productCount = count || 0; }
    } catch (e) { /* not reachable */ }
  }
  return json(200, { ok: true, backend: 'live', dbConfigured: dbOk, dbReachable, productCount });
}

// ---------------- router ----------------

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return json(204, {});
  if (!dbReady()) {
    return json(503, {
      ok: false,
      code: 'BACKEND_NOT_CONFIGURED',
      message: 'Backend is not configured yet — set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Netlify env vars. The site continues in offline (localStorage) mode.',
    });
  }
  try {
    const { path, httpMethod } = event;
    // The function can be reached via either URL form:
    //   1) /.netlify/functions/gadox-api/orders   (direct function URL)
    //   2) /api/orders                            (proxy rule in netlify.toml)
    // Strip BOTH prefixes so `route` is always the clean path like "orders".
    const base1 = '/.netlify/functions/gadox-api';
    const base2 = '/api';
    let rest = String(path || '').replace(base1, '').replace(base2, '');
    // Netlify proxy rules may also deliver the full path; normalise any
    // leading slashes so segment parsing is deterministic.
    rest = rest.replace(/^\/+/, '');
    const segments = rest.split('/').filter(Boolean);
    const route = segments.join('/');

    if (httpMethod === 'GET' && route === 'health') return await health();
    if (httpMethod === 'POST' && route === 'orders') return await createOrder(event);
    if (httpMethod === 'GET' && route === 'orders') return await adminListOrders(event);
    if (httpMethod === 'PATCH' && route.startsWith('orders/') && route.endsWith('/status')) return await adminUpdateStatus(event);
    if (httpMethod === 'POST' && route === 'auth/admin') return await adminLogin(event);
    if (httpMethod === 'POST' && route === 'seed/products') return await seedProducts(event);

    return notFound(`No route: ${httpMethod} /${route}`);
  } catch (e) {
    return json(500, { ok: false, code: 'INTERNAL', message: String((e && e.message) || 'Internal error') });
  }
};
