// ===== API server sendiri (PostgreSQL lokal), tanpa Supabase =====
const TK = "oc_token";
const tok = () => sessionStorage.getItem(TK);

async function call(method, path, body) {
  try {
    const headers = {
      "Content-Type": "application/json",
      ...(tok() ? { Authorization: "Bearer " + tok() } : {})
    };

    const r = await fetch("/api" + path, {
      method,
      cache: method === "GET" ? "no-store" : undefined,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    const j = await r.json().catch(() => ({}));

    if (r.ok) {
      return { data: j, error: null };
    } else {
      // Menangani status HTTP spesifik
      let msg = j.error || j.message;
      if (!msg) {
        if (r.status === 401) msg = "Invalid login credentials";
        else if (r.status === 404) msg = "Endpoint tidak ditemukan";
        else msg = "HTTP Error " + r.status;
      }
      return { data: null, error: typeof msg === "object" ? msg : { message: msg } };
    }
  } catch (e) {
    return { data: null, error: { message: "Server tidak terjangkau (Cek jaringan / backend)" } };
  }
}

const db = {
  from(t) {
    const s = { op: "GET", q: new URLSearchParams(), body: null };
    const b = {
      select() { return b; },
      insert(x) { s.op = "POST"; s.body = x; return b; },
      update(x) { s.op = "PUT"; s.body = x; return b; },
      delete() { s.op = "DELETE"; return b; },
      eq(k, v) { s.q.set("f." + k, v); return b; },
      order() { return b; },
      limit(n) { s.q.set("limit", n); return b; },
      then(ok, ng) { return call(s.op, `/${t}?${s.q}`, s.body).then(ok, ng); },
    };
    return b;
  },
  auth: {
    async getSession() {
      if (!tok()) return { data: { session: null } };
      const r = await call("GET", "/me");
      return { data: { session: r.error ? null : (r.data || {}) } };
    },
    async signInWithPassword(credentials) {
      // Menerima credentials berupa { email, password } atau { username, password }
      const payload = {
        email: credentials.email || credentials.username,
        username: credentials.email || credentials.username,
        password: credentials.password
      };

      const r = await call("POST", "/login", payload);
      if (r.error) return { error: r.error };

      if (r.data && r.data.token) {
        sessionStorage.setItem(TK, r.data.token);
      }
      return { data: r.data, error: null };
    },
    async signOut() {
      sessionStorage.removeItem(TK);
    },
  },
};

const NOCONN = "⚠ Server tidak terhubung. Buka halaman ini lewat alamat server (http://IP-SERVER:3500).";

// ===== HELPER DOM & FORMATTING =====
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const opts = (a, ph) => `<option value="">${ph || "Pilih…"}</option>` + a.map((x) => `<option>${esc(x)}</option>`).join("");
const sel = (id, a) => `<select id="${id}">${opts(a)}</select>`;
const fld = (lb, inner) => `<div><label>${lb}</label>${inner}</div>`;
const R = (t) => `${t} <span class=req>*</span>`;
const pad = (n) => String(n).padStart(2, "0");
const nowDate = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const val = (id) => ($(id) ? $(id).value : "");