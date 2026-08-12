'use strict';
/* ============================================================
 * Gadox — frontend ↔ backend integration layer (WIRED v13)
 * ------------------------------------------------------------
 * The frontend now calls the Netlify Function backend for:
 *   - placing orders (POST /orders)      → saved to Supabase
 *   - admin login (POST /auth/admin)     → scrypt + HMAC session
 *   - admin order list (GET /orders)
 *   - admin status change (PATCH /orders/:id/status)
 *
 * HONESTY RULES (enforced in code):
 *   1. The browser NEVER sends prices/totals — only product ids,
 *      variant + qty. The server recomputes everything.
 *   2. A success is ONLY ever reported after a real 2xx response.
 *      If the backend is not configured / unreachable / rejects,
 *      we return { ok:false, ... } and the UI shows the real
 *      reason. We NEVER fake success.
 *   3. No secrets live here — the service-role key, admin
 *      password, session secret are Netlify env vars, server-only.
 * ============================================================ */
(function () {
  'use strict';

  var CONFIG = {
    // Netlify Function endpoint (same deployment — no CORS issues).
    API_BASE: '/api',
    // Anon key is only for future direct client reads of public
    // product data; empty until you choose to enable it.
    SUPABASE_URL: '',
    SUPABASE_ANON_KEY: '',
    // The frontend is now wired to the backend. If the function
    // responds 503 (env vars not set), the UI reports the truth.
    backendEnabled: true,
    // Admin session token (sessionStorage — never localStorage).
    TOKEN_KEY: 'gadox_admin_token',
    ORDER_STATUSES: ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'],
  };

  function getToken() {
    try { return sessionStorage.getItem(CONFIG.TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function setToken(t) {
    try {
      if (t) sessionStorage.setItem(CONFIG.TOKEN_KEY, t);
      else sessionStorage.removeItem(CONFIG.TOKEN_KEY);
    } catch (e) { /* private mode */ }
  }
  function authHeaders(extra) {
    var h = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
    var t = getToken();
    if (t) h.Authorization = 'Bearer ' + t;
    return h;
  }

  async function req(method, path, body) {
    var res = await fetch(CONFIG.API_BASE + path, {
      method: method,
      headers: authHeaders(),
      body: body ? JSON.stringify(body) : undefined,
    });
    var data = {};
    try { data = await res.json(); } catch (e) { /* non-JSON */ }
    return { status: res.status, ok: res.ok, data: data };
  }

  window.GADOX_CONFIG = CONFIG;

  window.GADOX_API = {
    isBackendConfigured: function () {
      return !!(CONFIG.backendEnabled && CONFIG.API_BASE);
    },

    /* --------------------------------------------------------
     * Health — used by admin UI to show the real backend state.
     * ------------------------------------------------------ */
    async health() {
      if (!this.isBackendConfigured()) {
        return { ok: false, backend: 'off', configured: false };
      }
      try {
        var r = await req('GET', '/health');
        return {
          ok: !!(r.ok && r.data && r.data.ok),
          backend: r.data && r.data.backend,
          dbConfigured: !!(r.data && r.data.dbConfigured),
          dbReachable: !!(r.data && r.data.dbReachable),
          productCount: (r.data && r.data.productCount) || null,
        };
      } catch (e) {
        return { ok: false, backend: 'off', configured: true };
      }
    },

    /* --------------------------------------------------------
     * Order placement.
     * payload: { name, phone, address, delivery, paymentMethod,
     *            trxid, coupon:{code}, items:[{id, variant, qty}] }
     * NOTE: no price/total fields are sent — server recomputes.
     * ------------------------------------------------------ */
    async submitOrder(order) {
      if (!this.isBackendConfigured()) {
        return { ok: false, code: 'BACKEND_NOT_CONFIGURED',
          message: 'The order server is not configured yet.' };
      }
      try {
        var r = await req('POST', '/orders', order);
        if (r.ok && r.data && r.data.ok) {
          return { ok: true, order: r.data.order || null, stockApplied: !!r.data.stockApplied };
        }
        return {
          ok: false,
          code: (r.data && r.data.code) || 'BACKEND_REJECTED',
          message: (r.data && r.data.message) || 'Order could not be saved to the server.',
          status: r.status,
        };
      } catch (e) {
        return { ok: false, code: 'BACKEND_UNREACHABLE',
          message: 'Could not reach the order server. Please check your connection and try again.' };
      }
    },

    /* --------------------------------------------------------
     * Admin auth
     * ------------------------------------------------------ */
    async adminLogin(email, password) {
      try {
        var r = await req('POST', '/auth/admin', { email: email, password: password });
        if (r.ok && r.data && r.data.ok && r.data.token) {
          setToken(r.data.token);
          return { ok: true, token: r.data.token, admin: r.data.admin, expiresIn: r.data.expiresIn };
        }
        return {
          ok: false,
          code: (r.data && r.data.code) || 'LOGIN_FAILED',
          message: (r.data && r.data.message) || 'Invalid email or password.',
          status: r.status,
        };
      } catch (e) {
        return { ok: false, code: 'BACKEND_UNREACHABLE', message: 'Could not reach the login server.' };
      }
    },

    adminLogout: function () { setToken(''); },

    isAdminLoggedIn: function () { return !!getToken(); },

    /* --------------------------------------------------------
     * Admin order operations
     * ------------------------------------------------------ */
    async listOrders() {
      try {
        var r = await req('GET', '/orders');
        if (r.ok && r.data && r.data.ok) return { ok: true, orders: r.data.orders || [] };
        if (r.status === 401) {
          setToken('');
          return { ok: false, code: 'UNAUTHORIZED', message: 'Session expired — please log in again.' };
        }
        return { ok: false, code: (r.data && r.data.code) || 'LOAD_FAILED',
          message: (r.data && r.data.message) || 'Failed to load orders.' };
      } catch (e) {
        return { ok: false, code: 'BACKEND_UNREACHABLE', message: 'Could not reach the order server.' };
      }
    },

    async updateOrderStatus(orderId, status) {
      try {
        var r = await req('PATCH', '/orders/' + encodeURIComponent(orderId) + '/status', { status: status });
        if (r.ok && r.data && r.data.ok) return { ok: true, order: r.data.order };
        if (r.status === 401) {
          setToken('');
          return { ok: false, code: 'UNAUTHORIZED', message: 'Session expired — please log in again.' };
        }
        return { ok: false, code: (r.data && r.data.code) || 'UPDATE_FAILED',
          message: (r.data && r.data.message) || 'Failed to update order status.' };
      } catch (e) {
        return { ok: false, code: 'BACKEND_UNREACHABLE', message: 'Could not reach the order server.' };
      }
    },

    /* --------------------------------------------------------
     * Helpers for the admin UI
     * ------------------------------------------------------ */
    statusLabel: function (s) {
      var m = {
        pending: 'Pending', confirmed: 'Confirmed', processing: 'Processing',
        shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled',
      };
      return m[s] || String(s || '').toUpperCase();
    },
    statusClass: function (s) {
      var c = { pending: 'st-pending', confirmed: 'st-confirmed', processing: 'st-processing',
        shipped: 'st-shipped', delivered: 'st-delivered', cancelled: 'st-cancelled' };
      return c[s] || 'st-confirmed';
    },
  };
})();
