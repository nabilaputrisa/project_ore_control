// ===== LOGIKA HALAMAN INPUT STOCKPILE =====
// Urutan script di stockpile.html harus:
//   <script src="/js/api.js"></script>
//   <script src="/js/config.js"></script>
//   <script src="/js/stockpile.js?v=4"></script>
(() => {
  const Q_KEY = "oc_stockpile_queue";
  const el = (id) => document.getElementById(id);
  let orelines = [], selected = null;
  let selMon = ""; // "" = belum pilih bulan; "0".."11" = Jan-Des; "-1" = tanpa bulan

  // State tabel, filter tahun & edit (hapus khusus Admin)
  let spAdmRows = [];
  let spEditId = null;
  const isAdminRole = () => sessionStorage.getItem("oc_role") === "admin";
  const escH = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function fmtDate(val) {
    if (!val) return "";
    const s = String(val);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    if (isNaN(d)) return s.slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Nilai cadangan: selalu baca CONFIG terbaru secara dinamis agar sinkron setelah loadOptions()
  const CFG_FALLBACK = {
    shifts: ["Day", "Night"],
    materials: [],
    truckTypes: {},
    lateMinutes: 30,
    destSub: { A: "River Reef", B: "Hill Reef", C: "River Reef UG_Dev", D: "River Reef UG_STP" },
  };
  const CFG = {
    get shifts() { return typeof CONFIG !== "undefined" && Array.isArray(CONFIG.shifts) ? CONFIG.shifts : CFG_FALLBACK.shifts; },
    get materials() { return typeof CONFIG !== "undefined" && Array.isArray(CONFIG.materials) ? CONFIG.materials : CFG_FALLBACK.materials; },
    get truckTypes() { return typeof CONFIG !== "undefined" && CONFIG.truckTypes && typeof CONFIG.truckTypes === "object" ? CONFIG.truckTypes : CFG_FALLBACK.truckTypes; },
    get lateMinutes() { return typeof CONFIG !== "undefined" && CONFIG.lateMinutes != null ? CONFIG.lateMinutes : CFG_FALLBACK.lateMinutes; },
    get destSub() { return typeof CONFIG !== "undefined" && CONFIG.destSub && typeof CONFIG.destSub === "object" ? CONFIG.destSub : CFG_FALLBACK.destSub; },
  };

  const getBaseDests = () => (typeof DEST !== "undefined" && DEST.length ? DEST : ["F1", "F2", "F3", "F4", "F5", "F6", "LGSP", "LGM UG", "RIM"]);

  // ---------- bulan ----------
  const MON = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
  const MON_NAME = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember"
  ];
  const MON_EN = { may: "mei", aug: "agu", oct: "okt", dec: "des" };

  function monIdx(m) {
    if (m == null || m === "") return -1;
    const s = String(m).trim().toLowerCase();
    if (/^\d{1,2}$/.test(s)) {
      const n = +s - 1;
      return n >= 0 && n < 12 ? n : -1;
    }
    const k = s.slice(0, 3);
    return MON.indexOf(MON_EN[k] || k);
  }

  function rowMon(o) {
    let i = monIdx(o.month);
    if (i < 0 && o.created_at) {
      const d = new Date(o.created_at);
      if (!isNaN(d)) i = d.getMonth();
    }
    return i;
  }

  function fillSelect(target, items, placeholder) {
    if (!target) return;
    target.replaceChildren();
    if (placeholder != null) {
      const ph = document.createElement("option");
      ph.value = "";
      ph.textContent = placeholder;
      target.appendChild(ph);
    }
    items.forEach((item) => {
      const opt = document.createElement("option");
      if (item && typeof item === "object") {
        opt.value = item.value;
        opt.textContent = item.label;
      } else {
        opt.value = item;
        opt.textContent = item;
      }
      target.appendChild(opt);
    });
  }

  function setSelectVal(selectEl, val) {
    if (!selectEl) return;
    const v = String(val == null ? "" : val);
    if (v && ![...selectEl.options].some((o) => o.value === v)) {
      const opt = document.createElement("option");
      opt.value = v;
      opt.textContent = v;
      selectEl.appendChild(opt);
    }
    selectEl.value = v;
  }

  // ---------- antrean offline ----------
  const getQ = () => { try { return JSON.parse(localStorage.getItem(Q_KEY)) || []; } catch (e) { return []; } };
  const setQ = (q) => { try { localStorage.setItem(Q_KEY, JSON.stringify(q)); } catch (e) {} };
  const updQ = () => {
    const n = getQ().length;
    if (el("qInfo")) el("qInfo").textContent = n ? `⏳ ${n} data stockpile menunggu terkirim (offline)` : "";
  };
  async function flush() {
    const q = getQ();
    if (!q.length || !navigator.onLine) return updQ();
    const rest = [];
    for (const r of q) {
      const { error } = await db.from("stockpile_entries").insert(r);
      if (error) rest.push(r);
    }
    setQ(rest);
    updQ();
  }
  window.addEventListener("online", flush);

  // ---------- helper destinasi otomatis (A/B/C/D) ----------
  const getSubCode = () => {
    if (!selected || !selected.location) return "";
    const loc = String(selected.location).trim().toLowerCase();
    const entry = Object.entries(CFG.destSub || {}).find(([, val]) => val.toLowerCase() === loc);
    return entry ? entry[0] : "";
  };

  const getDestItems = () => {
    const sub = getSubCode();
    return getBaseDests().map((d) => {
      const label = /^F\d+$/i.test(d) && sub ? `${d} ${sub}` : d;
      return { value: label, label };
    });
  };

  const updateDestDropdown = () => {
    const eDest = el("eDest");
    if (!eDest) return;
    const currentVal = eDest.value;
    fillSelect(eDest, getDestItems(), "Pilih...");
    if (currentVal) eDest.value = currentVal;
  };

  const dbDest = (d) => {
    const sub = getSubCode();
    return /^F\d+$/i.test(d) && sub && !d.includes(" ") ? `${d} ${sub}` : d;
  };

  function check(ids) {
    const bad = [];
    ids.forEach(([id, lb]) => {
      const e = el(id), ok = e.value.trim() !== "";
      e.classList.toggle("bad", !ok);
      if (!ok) bad.push(lb);
    });
    el("entErr").textContent = bad.length ? "Wajib diisi: " + bad.join(", ") : "";
    el("entErr").style.color = "";
    return !bad.length;
  }

  const isLate = () => {
    const t = new Date(`${el("eDate").value}T${el("eTime").value}`);
    return !isNaN(t) && Math.abs(Date.now() - t) > CFG.lateMinutes * 60000;
  };

  const hint = () => {
    if (el("timeHint")) el("timeHint").textContent = isLate()
      ? `⚠ Waktu berbeda >${CFG.lateMinutes} menit dari sekarang – akan ditandai "Late entry".`
      : "Waktu terisi otomatis dari jam sekarang; ubah bila input susulan.";
  };

  // ---------- shift otomatis ----------
  const shiftByTime = (t) => {
    if (!t) return "";
    const [h, m] = t.split(":").map(Number);
    const min = h * 60 + m;
    const want = min > 360 && min <= 1080 ? "d" : "n";
    return CFG.shifts.find((s) => String(s).trim().toLowerCase().startsWith(want)) || "";
  };
  const autoShift = () => {
    const v = shiftByTime(el("eTime").value);
    if (v) el("eShift").value = v;
  };

  // ---------- material otomatis ----------
  let matAuto = false;
  const isRiverReef = () => {
    if (!selected) return false;
    const loc = String(selected.location || "").toLowerCase();
    const nm = String(selected.name || "").toLowerCase();
    return loc.includes("river reef") || /(^|[_\s-])rr([_\s-]|$)/.test(nm);
  };
  const autoMaterial = () => {
    const m = el("eMat");
    if (!m) return;
    if (isRiverReef()) {
      const tp = CFG.materials.find((x) => /transisi|^\s*tp\s*$/i.test(String(x)));
      if (tp) { m.value = tp; m.disabled = true; matAuto = true; }
    } else {
      m.disabled = false;
      if (matAuto) m.value = "";
      matAuto = false;
    }
  };

  // ---------- TAB VIEW / ADD & RESET FORM ----------
  function showSpTab(mode) {
    const isView = mode === "view";
    if (el("viewPane")) el("viewPane").hidden = !isView;
    if (el("addPane")) el("addPane").hidden = isView;
    if (el("tabView")) el("tabView").classList.toggle("pri", isView);
    if (el("tabAdd")) el("tabAdd").classList.toggle("pri", !isView);
  }

  function resetSpForm() {
    spEditId = null;
    el("entBtn").textContent = "Simpan Data Stockpile";
    if (el("entCancel")) el("entCancel").hidden = true;

    el("eDate").value = nowDate();
    el("eTime").value = nowTime();
    autoShift();

    el("eTT").value = "";
    fillSelect(el("eTN"), [], "Pilih type dulu");
    el("eMat").value = "";
    autoMaterial();
    el("eDest").value = "";
    if (el("eChecker")) el("eChecker").value = "";

    el("entErr").textContent = "";
    el("entErr").style.color = "";
    hint();
  }

  // ---------- ADMIN: Related Data, Filter Tahun, Summary, Edit & Hapus ----------
  async function getAdminHeaders() {
    const h = { "Content-Type": "application/json" };
    if (typeof db !== "undefined" && db && db.auth) {
      try {
        const { data } = await db.auth.getSession();
        const tok = data && data.session && data.session.access_token;
        if (tok) h["Authorization"] = "Bearer " + tok;
      } catch (e) {}
    }
    return h;
  }

  function renderSpSummary(rows) {
    const tbody = el("spSumBody");
    const emptyEl = el("spSumEmpty");
    if (!tbody) return;

    if (!rows.length) {
      tbody.innerHTML = "";
      if (emptyEl) emptyEl.hidden = false;
      return;
    }

    if (emptyEl) emptyEl.hidden = true;

    const byDate = new Map();
    rows.forEach((r) => {
      const d = fmtDate(r.entry_date) || "-";
      const sh = r.shift || "-";
      const tt = r.truck_type || "-";
      if (!byDate.has(d)) byDate.set(d, new Map());
      const byKey = byDate.get(d);
      const k = sh + "||" + tt;
      if (!byKey.has(k)) byKey.set(k, { shift: sh, tt, count: 0 });
      byKey.get(k).count += 1;
    });

    const dates = [...byDate.keys()].sort((a, b) => b.localeCompare(a));
    let html = "";
    let grandTotal = 0;

    dates.forEach((d) => {
      const entries = [...byDate.get(d).values()].sort((a, b) =>
        (a.shift + a.tt).localeCompare(b.shift + b.tt)
      );
      let dayTotal = 0;
      entries.forEach((item) => {
        dayTotal += item.count;
        html += `<tr>
          <td>${escH(d)}</td>
          <td>${escH(item.shift)}</td>
          <td>${escH(item.tt)}</td>
          <td class="num">${item.count}</td>
        </tr>`;
      });
      grandTotal += dayTotal;
      html += `<tr class="sub">
        <td colspan="3">Subtotal ${escH(d)}</td>
        <td class="num">${dayTotal}</td>
      </tr>`;
    });

    html += `<tr class="tot">
      <td colspan="3">TOTAL</td>
      <td class="num">${grandTotal}</td>
    </tr>`;

    tbody.innerHTML = html;
  }

  function renderAdminStockpile() {
    const tbody = el("spAdmBody");
    const emptyEl = el("spAdmEmpty");
    const cntEl = el("spAdmCount");
    const fYear = el("spFilterYear");
    if (!tbody) return;

    const yr = fYear ? fYear.value : "";
    const filtered = yr
      ? spAdmRows.filter((r) => fmtDate(r.entry_date).slice(0, 4) === yr)
      : spAdmRows;

    if (cntEl) cntEl.textContent = `${filtered.length} / ${spAdmRows.length}`;
    renderSpSummary(filtered);

    if (!filtered.length) {
      tbody.innerHTML = "";
      if (emptyEl) emptyEl.hidden = false;
      return;
    }

    if (emptyEl) emptyEl.hidden = true;
    tbody.innerHTML = filtered.map((r) => {
      const d = fmtDate(r.entry_date);
      const t = String(r.entry_time || "").slice(0, 5);
      return `<tr>
        <td>${escH(d)}</td>
        <td>${escH(r.shift || "")}</td>
        <td>${escH(t)}</td>
        <td>${escH(r.truck_type || "")}</td>
        <td>${escH(r.truck_no || "")}</td>
        <td>${escH(r.material || "")}</td>
        <td>${escH(r.destination || "")}</td>
        <td>${escH(r.ore_checker || "")}</td>
        <td style="white-space:nowrap">
          <button type="button" class="ic" data-sp-edit="${escH(r.id)}" title="Edit" aria-label="Edit"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
          ${isAdminRole() ? `<button type="button" class="ic del" data-sp-del="${escH(r.id)}" title="Hapus" aria-label="Hapus"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg></button>` : ""}
        </td>
      </tr>`;
    }).join("");
  }

  async function loadAdminStockpile(orelineId) {
    const tbody = el("spAdmBody");
    const msgEl = el("spAdmMsg");
    const fYear = el("spFilterYear");
    if (!tbody) return;

    if (msgEl) msgEl.textContent = "Memuat data stockpile…";

    try {
      const res = await fetch(`/api/stockpile_entries?f.oreline_id=${encodeURIComponent(orelineId)}&limit=1000`, {
        cache: "no-store"
      });
      if (!res.ok) throw new Error("Gagal memuat data stockpile.");
      spAdmRows = await res.json();
      if (msgEl) msgEl.textContent = "";

      if (fYear) {
        const keep = fYear.value;
        const years = [...new Set(
          spAdmRows.map((r) => fmtDate(r.entry_date).slice(0, 4)).filter((y) => /^\d{4}$/.test(y))
        )].sort((a, b) => b.localeCompare(a));

        const opts = years.map((y) => ({ value: y, label: `Tahun ${y}` }));
        opts.push({ value: "", label: "Semua Tahun" });
        fillSelect(fYear, opts, null);

        if (keep && [...fYear.options].some((o) => o.value === keep)) {
          fYear.value = keep;
        } else if (years.length) {
          fYear.value = years[0];
        } else {
          fYear.value = "";
        }
      }

      renderAdminStockpile();
    } catch (e) {
      if (msgEl) msgEl.textContent = "✗ " + (e.message || "Gagal memuat data.");
    }
  }

  function startSpEdit(id) {
    const row = spAdmRows.find((r) => String(r.id) === String(id));
    if (!row) return;
    spEditId = row.id;

    el("eDate").value = fmtDate(row.entry_date);
    el("eTime").value = String(row.entry_time || "").slice(0, 5);
    setSelectVal(el("eShift"), row.shift || "");

    const tt = row.truck_type || "";
    setSelectVal(el("eTT"), tt);
    fillSelect(el("eTN"), (CFG.truckTypes && CFG.truckTypes[tt]) || [], "Pilih...");
    setSelectVal(el("eTN"), row.truck_no || "");

    setSelectVal(el("eMat"), row.material || "");
    setSelectVal(el("eDest"), row.destination || "");
    if (el("eChecker")) setSelectVal(el("eChecker"), row.ore_checker || "");

    el("entBtn").textContent = "Simpan Perubahan";
    if (el("entCancel")) el("entCancel").hidden = false;
    el("entErr").textContent = "Mode edit aktif — ubah data lalu klik Simpan Perubahan.";
    el("entErr").style.color = "";
    hint();

    showSpTab("add");
    const card = el("entryCard");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelSpEdit() {
    resetSpForm();
    showSpTab("view");
  }

  async function deleteSpRow(id) {
    if (!isAdminRole() || !selected) return;
    const ok = await ocConfirm({
      title: "Hapus Data Stockpile?",
      message: "Data retase stockpile yang dipilih akan dihapus permanen dari database.",
      confirmText: "Ya, Hapus",
      danger: true,
    });
    if (!ok) return;
    const msgEl = el("spAdmMsg");
    if (msgEl) msgEl.textContent = "Menghapus…";
    try {
      const res = await fetch(`/api/stockpile_entries/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: await getAdminHeaders(),
      });
      const json = await res.json();
      if (!res.ok) throw new Error((json.error && json.error.message) || "Gagal menghapus data.");

      if (String(spEditId) === String(id)) resetSpForm();
      await loadAdminStockpile(selected.id);
      if (msgEl) msgEl.textContent = "✓ Data stockpile berhasil dihapus.";
    } catch (e) {
      if (msgEl) msgEl.textContent = "✗ " + e.message;
    }
  }

  function bindAdminStockpile() {
    if (el("tabView")) el("tabView").onclick = () => {
      if (spEditId !== null) resetSpForm();
      showSpTab("view");
    };
    if (el("tabAdd")) el("tabAdd").onclick = () => { resetSpForm(); showSpTab("add"); };
    if (el("entCancel")) el("entCancel").onclick = cancelSpEdit;
    if (el("spFilterYear")) el("spFilterYear").onchange = renderAdminStockpile;

    const tbody = el("spAdmBody");
    if (tbody) {
      tbody.addEventListener("click", (e) => {
        const editBtn = e.target.closest("[data-sp-edit]");
        if (editBtn) { startSpEdit(editBtn.dataset.spEdit); return; }
        const delBtn = e.target.closest("[data-sp-del]");
        if (delBtn) deleteSpRow(delBtn.dataset.spDel);
      });
    }
  }

  function syncSelectedOreline() {
    const s = el("sOreline");
    const prevId = selected ? String(selected.id) : "";
    selected = s ? (orelines.find((o) => String(o.id) === String(s.value)) || null) : null;
    const newId = selected ? String(selected.id) : "";
    const changed = prevId !== newId;

    const sub = getSubCode();
    const infoEl = el("olInfo");
    if (infoEl) {
      infoEl.textContent = selected
        ? `✓ Terpilih: ${selected.name} | Lokasi: ${selected.location || "-"} ${sub ? `[Auto Suffix: ${sub}]` : ""}`
        : "";
      infoEl.classList.toggle("ok", !!selected);
    }

    if (!changed) return;

    updateDestDropdown();
    autoMaterial();
    resetSpForm();

    const card = el("entryCard");
    if (!card) return;

    if (!selected) {
      card.hidden = true;
      return;
    }

    card.hidden = false;
    if (el("entryOl")) el("entryOl").textContent = selected.name;

    if (el("spTabs")) el("spTabs").hidden = false;
    showSpTab("view");
    loadAdminStockpile(selected.id);
  }

  async function loadOreCheckers() {
    const chk = el("eChecker");
    if (!chk || typeof db === "undefined") return;
    const personLabel = (r) => {
      if (!r) return "";
      if (r.name) return String(r.name).trim();
      if (r.nickname) return r.surname ? `${r.nickname} (${r.surname})` : String(r.nickname).trim();
      return "";
    };
    let list = [];
    try {
      const { data, error } = await db.from("ore_checkers").select("*").order("name");
      if (!error && Array.isArray(data)) {
        list = [...new Set(data.map(personLabel).filter(Boolean))];
        try { localStorage.setItem("oc_ore_checkers", JSON.stringify(list)); } catch (e) {}
      } else {
        try { list = JSON.parse(localStorage.getItem("oc_ore_checkers")) || []; } catch (e) {}
      }
    } catch (e) {
      try { list = JSON.parse(localStorage.getItem("oc_ore_checkers")) || []; } catch (err) {}
    }

    const keep = chk.value;
    fillSelect(chk, list, "-- Kosongkan (Opsional) --");
    if (keep) setSelectVal(chk, keep);
  }

  // ---------- render dropdown bulan dulu, lalu daftar oreline di bulan tersebut ----------
  function renderOrelinePicker(keepId) {
    const mEl = el("sMonth");
    const sEl = el("sOreline");
    const hEl = el("spOlHint");
    if (!sEl) return;

    const g = new Map();
    orelines.forEach((o) => {
      const i = rowMon(o);
      if (!g.has(i)) g.set(i, []);
      g.get(i).push(o);
    });

    if (mEl) {
      const monOpts = MON_NAME.map((label, idx) => ({
        value: String(idx),
        label: `${label} (${(g.get(idx) || []).length})`,
      }));
      if (g.has(-1)) {
        monOpts.push({ value: "-1", label: `Tanpa bulan (${g.get(-1).length})` });
      }
      fillSelect(mEl, monOpts, "-- Pilih Bulan --");
      if (selMon !== "" && ![...mEl.options].some((o) => o.value === selMon)) selMon = "";
      mEl.value = selMon;
    }

    if (selMon === "") {
      sEl.disabled = true;
      fillSelect(sEl, [], "-- Pilih Bulan Dulu --");
      if (hEl) hEl.textContent = "Pilih bulan terlebih dahulu untuk memilih oreline.";
      syncSelectedOreline();
      return;
    }

    const k = +selMon;
    const monLabel = k >= 0 ? MON_NAME[k] : "Tanpa bulan";
    const list = (g.get(k) || [])
      .slice()
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));

    if (!list.length) {
      sEl.disabled = true;
      fillSelect(sEl, [], `Oreline kosong di Bulan ${monLabel}`);
      if (hEl) hEl.textContent = `Belum ada oreline yang terdaftar di bulan ${monLabel}.`;
      syncSelectedOreline();
      return;
    }

    sEl.disabled = false;
    fillSelect(
      sEl,
      list.map((o) => ({ value: String(o.id), label: String(o.name) })),
      "-- Pilih Oreline ID --"
    );
    if (hEl) hEl.textContent = "Pilih oreline yang sedang berjalan dari lapangan.";

    if (keepId && list.some((o) => String(o.id) === String(keepId))) {
      sEl.value = String(keepId);
    } else {
      sEl.value = "";
    }
    syncSelectedOreline();
  }

  async function loadOrelines(first) {
    const s = el("sOreline");
    const mEl = el("sMonth");
    const keepId = s ? s.value : "";

    if (first) {
      fillSelect(mEl, [], "Memuat daftar bulan…");
      s.disabled = true;
      fillSelect(s, [], "Memuat daftar oreline…");
    }

    const { data, error } = await db.from("orelines").select("*").order("created_at");
    if (error) {
      s.disabled = true;
      fillSelect(s, [], `✗ Gagal memuat: ${error.message}`);
      return;
    }

    orelines = data || [];
    if (!orelines.length) {
      fillSelect(mEl, [], "Belum ada oreline terdaftar");
      s.disabled = true;
      fillSelect(s, [], "Belum ada oreline terdaftar");
      syncSelectedOreline();
      return;
    }

    renderOrelinePicker(keepId);
  }

  // ---------- mulai ----------
  function init() {
    const s = el("sOreline");
    const mEl = el("sMonth");
    if (typeof db === "undefined") {
      fillSelect(s, [], "✗ api.js belum dimuat (cek urutan script)");
      return;
    }

    loadOrelines(true);
    setInterval(() => loadOrelines(false), 30000);

    fillSelect(el("eShift"), CFG.shifts || [], "Pilih...");
    fillSelect(el("eTT"), Object.keys(CFG.truckTypes || {}), "Pilih...");
    fillSelect(el("eTN"), [], "Pilih type dulu");
    fillSelect(el("eMat"), CFG.materials || [], "Pilih...");
    fillSelect(el("eDest"), [], "Pilih Oreline ID dulu");

    el("eTT").onchange = () => fillSelect(el("eTN"), CFG.truckTypes[el("eTT").value] || [], "Pilih...");

    if (mEl) {
      mEl.onchange = () => {
        selMon = mEl.value;
        renderOrelinePicker("");
      };
    }

    s.onchange = syncSelectedOreline;

    el("eDate").value = nowDate();
    el("eTime").value = nowTime();
    autoShift();
    el("eDate").onchange = hint;
    el("eTime").oninput = el("eTime").onchange = () => { autoShift(); hint(); };
    hint();

    el("entBtn").onclick = async () => {
      if (!selected) { el("entErr").textContent = "Wajib dipilih: Oreline ID terlebih dahulu!"; return; }
      if (!check([["eDate", "Date"], ["eShift", "Shift"], ["eTime", "Time"], ["eTT", "Truck Type"], ["eTN", "Truck Number"],
        ["eMat", "Material"], ["eDest", "Destination"]])) return;

      const editingRow = spEditId !== null
        ? spAdmRows.find((r) => String(r.id) === String(spEditId))
        : null;

      const row = {
        oreline_id: selected.id,
        entry_date: el("eDate").value,
        shift: el("eShift").value,
        entry_time: el("eTime").value,
        truck_type: el("eTT").value,
        truck_no: el("eTN").value,
        material: el("eMat").value,
        destination: dbDest(el("eDest").value),
        ore_checker: el("eChecker").value.trim() || null,
        is_late: editingRow ? !!editingRow.is_late : isLate(),
      };

      const savedYear = String(row.entry_date || "").slice(0, 4);

      // Mode EDIT
      if (spEditId !== null) {
        try {
          const res = await fetch(`/api/stockpile_entries/${encodeURIComponent(spEditId)}`, {
            method: "PUT",
            headers: await getAdminHeaders(),
            body: JSON.stringify(row),
          });
          const json = await res.json();
          if (!res.ok) throw new Error((json.error && json.error.message) || "Gagal memperbarui data.");

          resetSpForm();
          showSpTab("view");
          await loadAdminStockpile(selected.id);
          if (el("spFilterYear") && [...el("spFilterYear").options].some((o) => o.value === savedYear)) {
            el("spFilterYear").value = savedYear;
            renderAdminStockpile();
          }
          if (el("spAdmMsg")) el("spAdmMsg").textContent = "✓ Perubahan data stockpile tersimpan.";
        } catch (e) {
          el("entErr").textContent = "✗ " + e.message;
          el("entErr").style.color = "";
        }
        return;
      }

      // Mode TAMBAH BARU
      let sent = false;
      if (navigator.onLine) {
        const { error } = await db.from("stockpile_entries").insert(row);
        if (error) { el("entErr").textContent = "✗ Ditolak database: " + error.message; return; }
        sent = true;
      } else {
        const q = getQ(); q.push(row); setQ(q); updQ();
      }

      resetSpForm();
      el("entErr").textContent = sent ? "✓ Data stockpile tersimpan" : "✓ Disimpan di HP, dikirim otomatis saat online";
      el("entErr").style.color = "#22c55e";

      if (sent && selected) {
        await loadAdminStockpile(selected.id);
        if (el("spFilterYear") && [...el("spFilterYear").options].some((o) => o.value === savedYear)) {
          el("spFilterYear").value = savedYear;
          renderAdminStockpile();
        }
      }
    };

    bindAdminStockpile();

    if (typeof loadOptions === "function") {
      Promise.resolve(loadOptions()).then(() => {
        if (el("eShift")) {
          const curShift = el("eShift").value;
          fillSelect(el("eShift"), CFG.shifts || [], "Pilih...");
          if (curShift) setSelectVal(el("eShift"), curShift);
          else autoShift();
        }
        if (el("eTT") && el("eTT").value) {
          const curTn = el("eTN") ? el("eTN").value : "";
          fillSelect(el("eTN"), CFG.truckTypes[el("eTT").value] || [], "Pilih...");
          if (curTn) setSelectVal(el("eTN"), curTn);
        }
        if (selected) {
          updateDestDropdown();
          autoMaterial();
        }
      }).catch(() => {});
    }
    loadOreCheckers();
    flush();
    updQ();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();