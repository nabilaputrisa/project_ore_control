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

// ===== MODAL KONFIRMASI & INFORMASI CUSTOM (pengganti window.confirm / window.alert) =====
function getOrCreateDialogModal() {
  let mdl = document.getElementById("ocDialogModal");
  if (mdl) return mdl;
  mdl = document.createElement("div");
  mdl.id = "ocDialogModal";
  mdl.className = "mdl";
  mdl.hidden = true;
  mdl.innerHTML =
    '<div class="card mdl-card" role="dialog" aria-modal="true" aria-labelledby="ocDlgTitle">' +
      '<h3 id="ocDlgTitle">Konfirmasi</h3>' +
      '<p id="ocDlgMsg" style="white-space:pre-line;"></p>' +
      '<p id="ocDlgWarn" style="color:var(--bad);font-weight:600;white-space:pre-line;" hidden></p>' +
      '<div class="bar">' +
        '<button type="button" id="ocDlgNo">Batal</button>' +
        '<button type="button" id="ocDlgYes" class="danger">Ya, Lanjutkan</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(mdl);
  return mdl;
}

function ocConfirm(opts) {
  const cfg = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    const mdl = getOrCreateDialogModal();
    const titleEl = document.getElementById("ocDlgTitle");
    const msgEl = document.getElementById("ocDlgMsg");
    const warnEl = document.getElementById("ocDlgWarn");
    const noBtn = document.getElementById("ocDlgNo");
    const yesBtn = document.getElementById("ocDlgYes");

    titleEl.textContent = cfg.title || "Konfirmasi";
    msgEl.textContent = cfg.message || "";
    if (cfg.warn) {
      warnEl.textContent = cfg.warn;
      warnEl.hidden = false;
    } else {
      warnEl.textContent = "";
      warnEl.hidden = true;
    }

    noBtn.hidden = false;
    noBtn.textContent = cfg.cancelText || "Batal";
    yesBtn.textContent = cfg.confirmText || "Ya, Hapus";
    yesBtn.className = cfg.danger === false ? "pri" : "danger";

    let done = false;
    const finish = (ans) => {
      if (done) return;
      done = true;
      mdl.hidden = true;
      noBtn.onclick = null;
      yesBtn.onclick = null;
      mdl.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(ans);
    };
    const onKey = (e) => {
      if (e.key === "Escape") finish(false);
    };
    noBtn.onclick = () => finish(false);
    yesBtn.onclick = () => finish(true);
    mdl.onclick = (e) => { if (e.target === mdl) finish(false); };
    document.addEventListener("keydown", onKey);
    mdl.hidden = false;
  });
}

function ocAlert(opts) {
  const cfg = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    const mdl = getOrCreateDialogModal();
    const titleEl = document.getElementById("ocDlgTitle");
    const msgEl = document.getElementById("ocDlgMsg");
    const warnEl = document.getElementById("ocDlgWarn");
    const noBtn = document.getElementById("ocDlgNo");
    const yesBtn = document.getElementById("ocDlgYes");

    titleEl.textContent = cfg.title || "Informasi";
    msgEl.textContent = cfg.message || "";
    warnEl.textContent = "";
    warnEl.hidden = true;

    noBtn.hidden = true;
    yesBtn.textContent = cfg.okText || "Tutup";
    yesBtn.className = "pri";

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      mdl.hidden = true;
      yesBtn.onclick = null;
      mdl.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve();
    };
    const onKey = (e) => {
      if (e.key === "Escape" || e.key === "Enter") finish();
    };
    yesBtn.onclick = finish;
    mdl.onclick = (e) => { if (e.target === mdl) finish(); };
    document.addEventListener("keydown", onKey);
    mdl.hidden = false;
  });
}