// ===== HALAMAN INPUT LAPANGAN (OREMINED) =====
(function () {
  let orelines = [], cur = null, lastQErr = "", editing = null, entries = [];
  let editingEntry = null;   // baris retase yang sedang diedit (null = mode tambah)
  let selOlMon = "";         // "" = belum pilih bulan; "0".."11" = index bulan Jan-Des; "-1" = tanpa bulan
  let delTarget = null, delCount = 0;
  let selYear = "";          // "" = otomatis pilih tahun terbaru yang ada datanya
  const Q = "oc_queue";
  const HEAD_PFX = "PRR-";   // awalan Heading Name (otomatis, terkunci)

  const getQ = () => { try { return JSON.parse(localStorage.getItem(Q)) || []; } catch (e) { return []; } };
  const setQ = (q) => { try { localStorage.setItem(Q, JSON.stringify(q)); } catch (e) {} };
  const cleanOlId = (id) => (id == null ? null : String(id).split(":")[0]);

  function fillSelect(el, items, placeholder) {
    if (!el) return;
    el.replaceChildren();
    if (placeholder != null) {
      const ph = document.createElement("option");
      ph.value = "";
      ph.textContent = placeholder;
      el.appendChild(ph);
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
      el.appendChild(opt);
    });
  }

  function updQ() {
    const n = getQ().length;
    $("qInfo").textContent = n ? `⏳ ${n} data menunggu terkirim${lastQErr ? " – ditolak: " + lastQErr : " (offline)"}` : "";
  }
  async function flush() {
    const q = getQ();
    if (!db || !q.length || !navigator.onLine) return updQ();
    const rest = [];
    lastQErr = "";
    for (const r of q) {
      const { _t, ...row } = r;
      const { error } = await db.from(_t || "entries").insert(row);
      if (error) { rest.push(r); lastQErr = error.message; }
    }
    setQ(rest);
    updQ();
  }
  window.addEventListener("online", () => flush().then(() => { if (cur) loadEntries(); }));

  // ---------- update lewat PUT (server: app.put("/api/:t/:id")) ----------
  async function apiUpdate(t, id, body) {
    try {
      const res = await fetch(`api/${t}/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      return res.ok ? { error: null } : { error: j.error || { message: "HTTP " + res.status } };
    } catch (e) { return { error: { message: e.message } }; }
  }

  // ---------- card konfirmasi hapus ----------
  const mdl = $("delModal");
  function closeDel() { if (mdl) mdl.hidden = true; delTarget = null; delCount = 0; }
  if (mdl) mdl.onclick = (e) => { if (e.target === mdl) closeDel(); };
  $("delNo").onclick = closeDel;
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && mdl && !mdl.hidden) closeDel(); });

  async function askDel(o) {
    delTarget = o; delCount = 0;
    $("delErr").textContent = "";
    $("delName").textContent = o.name || "";
    $("delLoc").textContent = o.location || "";
    $("delCnt").textContent = "Memeriksa data…";
    $("delYes").disabled = true;
    if (mdl) mdl.hidden = false;
    let n = 0;
    try {
      const { data } = await db.from("entries").select("*").eq("oreline_id", o.id);
      n = (data || []).length;
    } catch (e) {}
    if (delTarget !== o) return;
    delCount = n;
    $("delCnt").textContent = n
      ? `Oreline ini punya ${n} data input yang ikut terhapus. Tindakan ini tidak bisa dibatalkan.`
      : "Tindakan ini tidak bisa dibatalkan.";
    $("delYes").disabled = false;
  }

  $("delYes").onclick = async () => {
    const o = delTarget;
    if (!o) return;
    $("delYes").disabled = true;
    $("delErr").textContent = "Menghapus…";
    if (delCount) {
      const r = await db.from("entries").delete().eq("oreline_id", o.id);
      if (r.error) { $("delErr").textContent = "✗ Gagal menghapus data input: " + r.error.message; $("delYes").disabled = false; return; }
    }
    const { error } = await db.from("orelines").delete().eq("id", o.id);
    if (error) { $("delErr").textContent = "✗ Gagal menghapus: " + error.message; $("delYes").disabled = false; return; }
    setQ(getQ().filter((r) => r.oreline_id !== cleanOlId(o.id))); updQ();
    closeDel();
    if (cur && cur.id === o.id) { cur = null; $("entryCard").hidden = true; }
    if (editing && editing.id === o.id) resetReg();
    $("olMsg").textContent = "✓ Oreline dihapus";
    await loadOl();
  };

  // ---------- bulan & tanggal ----------
  const MON = ["jan", "feb", "mar", "apr", "mei", "jun", "jul", "agu", "sep", "okt", "nov", "des"];
  const MON_NAME = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  const MON_EN = { may: "mei", aug: "agu", oct: "okt", dec: "des" };
  function monIdx(m) {
    if (m == null || m === "") return -1;
    const s = String(m).trim().toLowerCase();
    if (/^\d{1,2}$/.test(s)) { const n = +s - 1; return n >= 0 && n < 12 ? n : -1; }
    const k = s.slice(0, 3);
    return MON.indexOf(MON_EN[k] || k);
  }
  function rowMon(o) {
    let i = monIdx(o.month);
    if (i < 0 && o.created_at) { const d = new Date(o.created_at); if (!isNaN(d)) i = d.getMonth(); }
    return i;
  }
  const isDup = (name, month, exceptId) => orelines.some((o) =>
    o.id !== exceptId &&
    String(o.name).trim().toLowerCase() === String(name).trim().toLowerCase() &&
    rowMon(o) === monIdx(month));

  const pad = (n) => String(n).padStart(2, "0");
  function dKey(v) {
    if (!v) return "";
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(v);
    return isNaN(d) ? s.slice(0, 10) : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  const dShow = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k); return m ? `${m[3]}/${m[2]}/${m[1]}` : k; };
  const tShow = (v) => String(v || "").slice(0, 5);

  async function loadOl() {
    const { data, error } = await db.from("orelines").select("*").order("created_at");
    if (!error) {
      orelines = data;
      try { localStorage.setItem("oc_ol", JSON.stringify(data)); } catch (e) {}
    } else {
      $("qInfo").textContent = "⚠ Gagal baca orelines: " + error.message;
      try { orelines = JSON.parse(localStorage.getItem("oc_ol")) || []; } catch (e) {}
    }
    renderOl();
  }

  function personLabel(r) {
    if (!r) return "";
    if (r.name) return String(r.name).trim();
    if (r.nickname) return r.surname ? `${r.nickname} (${r.surname})` : String(r.nickname).trim();
    return "";
  }

  async function loadOperators() {
    let list = [];
    try {
      const { data, error } = await db.from("operators").select("*").order("name");
      if (!error && Array.isArray(data)) {
        list = [...new Set(data.map(personLabel).filter(Boolean))];
        try { localStorage.setItem("oc_operators", JSON.stringify(list)); } catch (e) {}
      } else {
        try { list = JSON.parse(localStorage.getItem("oc_operators")) || []; } catch (e) {}
      }
    } catch (e) {
      try { list = JSON.parse(localStorage.getItem("oc_operators")) || []; } catch (err) {}
    }

    [["rSp", "-- Kosongkan (Opsional) --"], ["eOp", "-- Kosongkan (Opsional) --"]].forEach(([id, ph]) => {
      const selEl = $(id);
      if (!selEl) return;
      const keep = selEl.value;
      fillSelect(selEl, list, ph);
      if (keep) setSel(id, keep);
    });
  }

  // ---------- isi opsi awal form daftar oreline ----------
  $("rHeadingPfx").textContent = HEAD_PFX;
  fillSelect($("rLoc"), CONFIG.locations || [], "Pilih...");
  fillSelect($("rPit"), Object.keys(CONFIG.pits || {}), "Pilih...");
  fillSelect($("rInt"), CONFIG.intPits || [], "Pilih...");
  fillSelect($("rNo"), Array.from({ length: 50 }, (_, i) => String(i + 1)), "Pilih...");
  fillSelect($("rMo"), CONFIG.months || [], "Pilih...");

  const isUG = () => /ug/i.test($("rLoc").value);

  function setNo() {
    const ug = isUG(), max = ug ? 100 : 50, old = $("rNo").value;
    $("rNoLbl").textContent = ug ? "No. CAT (1-100) *" : "No Oreline (1-50) *";
    fillSelect($("rNo"), Array.from({ length: max }, (_, i) => String(i + 1)), "Pilih...");
    $("rNo").value = old && +old <= max ? old : "";
  }

  function setEl() {
    const dl = $("elList");
    dl.replaceChildren();
    (CONFIG.pits[$("rPit").value] || []).forEach((x) => {
      const o = document.createElement("option");
      o.value = x;
      dl.appendChild(o);
    });
  }

  function onLoc() {
    const rule = CONFIG.locationRule[$("rLoc").value], ug = isUG();
    ["rPit", "rInt", "rEl"].forEach((i) => ($(i).closest(".f").hidden = ug));
    $("rHeading").closest(".f").hidden = !ug;
    $("rPit").value = rule ? rule.pit : "";
    $("rInt").value = rule ? rule.int : "";
    $("rPit").disabled = $("rInt").disabled = !!rule;
    $("rEl").value = "";
    setNo();
    setEl();
    prev();
  }

  $("rLoc").onchange = onLoc;
  $("rPit").onchange = () => { setEl(); prev(); };
  ["rInt", "rEl", "rNo", "rMo"].forEach((i) => ($(i).onchange = $(i).oninput = prev));

  $("rHeading").onchange = $("rHeading").oninput = () => {
    const e = $("rHeading"), v = e.value.replace(/^\s*PRR-?/i, "");
    if (v !== e.value) e.value = v;
    prev();
  };
  const headFull = () => ($("rHeading").value.trim() ? HEAD_PFX + $("rHeading").value.trim() : "");

  function olName() {
    const v = (i) => $(i).value.trim();
    if (isUG()) return headFull() && v("rNo") ? `${headFull()}-${String(v("rNo")).padStart(3, "0")}` : "";
    if (!(v("rPit") && v("rInt") && v("rEl") && v("rNo") && v("rMo"))) return "";
    return `${v("rPit")}_${v("rInt")}_${v("rEl")}_${String(v("rNo")).padStart(2, "0")}_${v("rMo")}`.toLowerCase();
  }
  function prev() { $("rOreline").value = olName(); }

  function validate(ids, errEl) {
    const bad = [];
    ids.forEach(([id, lb]) => {
      const e = $(id), ok = e && e.value.trim() !== "";
      if (e) e.classList.toggle("bad", !ok);
      if (!ok) bad.push(lb);
    });
    $(errEl).textContent = bad.length ? "Wajib diisi: " + bad.join(", ") : "";
    return !bad.length;
  }

  function resetReg() {
    editing = null;
    ["rLoc", "rNo", "rMo", "rSrc", "rSp", "rHeading"].forEach((i) => { $(i).value = ""; $(i).classList.remove("bad"); });
    $("regBtn").textContent = "Save";
    $("regTitle").textContent = "1. Daftarkan Oreline/Heading Name";
    onLoc();
    $("regErr").textContent = "";
  }
  $("regCancel").onclick = resetReg;

  $("regBtn").onclick = async () => {
    const ug = isUG();
    const need = ug
      ? [["rLoc", "Location"], ["rHeading", "Heading Name"], ["rNo", "No. CAT"], ["rMo", "Month"]]
      : [["rLoc", "Location"], ["rPit", "Pit Code"], ["rInt", "Int Pit"], ["rEl", "Elevation"], ["rNo", "No Oreline"], ["rMo", "Month"]];
    if (!validate(need, "regErr")) return;
    const name = olName(), mo = $("rMo").value;
    if (isDup(name, mo, editing ? editing.id : null)) {
      $("regErr").textContent = `Oreline ${name} sudah terdaftar di bulan ${mo}. Nama yang sama hanya boleh di bulan berbeda.`;
      return;
    }
    const v = (i) => $(i).value;
    const payload = {
      name, heading_name: ug ? headFull() : null, location: v("rLoc"),
      pit_code: ug ? null : v("rPit"), int_pit: ug ? null : v("rInt"), elevation: ug ? null : v("rEl"),
      no_oreline: +v("rNo"), month: mo,
      source: v("rSrc").trim() || null, ore_spotter: v("rSp").trim() || null,
    };
    let error;
    if (editing) ({ error } = await apiUpdate("orelines", editing.id, payload));
    else ({ error } = await db.from("orelines").insert(payload));
    if (error) {
      $("regErr").textContent = error.code === "23505"
        ? "Oreline " + name + " sudah terdaftar (database menolak nama ganda)."
        : "✗ Gagal menyimpan: " + error.message;
      return;
    }
    const wasEdit = !!editing, editedId = editing ? editing.id : null;
    if (wasEdit) resetReg();
    $("regErr").textContent = wasEdit ? "✓ Oreline diperbarui" : "✓ Terdaftar";
    selOlMon = String(monIdx(mo));
    await loadOl();
    if (wasEdit && cur && cur.id === editedId) {
      cur = orelines.find((o) => o.id === editedId) || null;
      if (cur) { $("entryOl").textContent = cur.name; $("olInfo").textContent = infoLine(cur); }
    }
  };

  function startEdit(o) {
    editing = o;
    $("rLoc").value = o.location || "";
    onLoc();
    if (!isUG()) {
      if (!$("rPit").disabled) $("rPit").value = o.pit_code || "";
      if (!$("rInt").disabled) $("rInt").value = o.int_pit || "";
      setEl();
      $("rEl").value = o.elevation || "";
    } else {
      $("rHeading").value = String(o.heading_name || "").replace(/^\s*PRR-?/i, "");
    }
    $("rNo").value = o.no_oreline == null ? "" : String(o.no_oreline);
    $("rMo").value = o.month || "";
    $("rSrc").value = o.source || "";
    setSel("rSp", o.ore_spotter);
    $("regBtn").textContent = "Update";
    $("regTitle").textContent = "1. Edit Oreline: " + o.name;
    $("regErr").textContent = "";
    prev();
    $("regTitle").scrollIntoView({ behavior: "smooth" });
  }

  function buildOlRow(o) {
    const frag = $("olRowTpl").content.cloneNode(true);
    const row = frag.querySelector(".ol-row");
    row.dataset.id = String(o.id);
    row.classList.toggle("sel", !!(cur && cur.id === o.id));
    row.querySelector(".ol-name").textContent = o.name || "";
    row.querySelector(".ol-loc").textContent = o.location || "";
    return frag;
  }

  function renderOl() {
    const g = new Map();
    orelines.forEach((o) => { const i = rowMon(o); if (!g.has(i)) g.set(i, []); g.get(i).push(o); });

    const selMonEl = $("selOlMonth");
    if (selMonEl) {
      const optsList = MON_NAME.map((label, idx) => ({
        value: String(idx),
        label: `${label} (${(g.get(idx) || []).length})`,
      }));
      if (g.has(-1)) {
        optsList.push({ value: "-1", label: `Tanpa bulan (${g.get(-1).length})` });
      }
      fillSelect(selMonEl, optsList, "-- Pilih Bulan --");
      selMonEl.value = selOlMon;
      selMonEl.onchange = (e) => {
        selOlMon = e.target.value;
        renderOl();
      };
    }

    const listEl = $("olList");
    const emptyEl = $("olEmpty");
    listEl.replaceChildren();

    if (selOlMon === "") {
      emptyEl.hidden = false;
      emptyEl.textContent = "Pilih bulan (Januari–Desember) untuk menampilkan daftar oreline.";
      return;
    }

    const k = +selOlMon;
    const monLabel = k >= 0 ? MON_NAME[k] : "Tanpa bulan";
    const list = (g.get(k) || []).slice()
      .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true }));

    if (!list.length) {
      emptyEl.hidden = false;
      emptyEl.textContent = `Belum ada oreline di bulan ${monLabel}.`;
      return;
    }

    emptyEl.hidden = true;
    list.forEach((o) => listEl.appendChild(buildOlRow(o)));
  }

  $("olList").onclick = (e) => {
    const row = e.target.closest(".ol-row");
    if (!row) return;
    const o = orelines.find((x) => String(x.id) === row.dataset.id);
    if (!o) return;
    const act = e.target.closest("[data-act]");
    if (act) { act.dataset.act === "del" ? askDel(o) : startEdit(o); }
    else { cur = o; openEntry(); }
  };

  // ---------- isi opsi awal form retase ----------
  fillSelect($("eTT"), Object.keys(CONFIG.truckTypes || {}), "Pilih...");
  fillSelect($("eTN"), [], "Pilih type dulu");
  fillSelect($("eMat"), CONFIG.materials || [], "Pilih...");
  fillSelect($("eDest"), [], "Pilih Oreline Dulu");
  fillSelect($("eDig"), CONFIG.diggers || [], "Pilih...");

  $("eTT").onchange = () => fillSelect($("eTN"), CONFIG.truckTypes[$("eTT").value] || [], "Pilih...");

  // ---------- Fungsi Otomatis Shift Berdasarkan Waktu (06:01 - 18:00 = DS, 18:01 - 06:00 = NS) ----------
  function autoSetShift() {
    const timeVal = $("eTime").value;
    if (!timeVal) return;
    const parts = timeVal.split(":");
    const hour = parseInt(parts[0], 10);
    const minute = parseInt(parts[1] || 0, 10);
    const totalMins = hour * 60 + minute;

    const isDs = totalMins >= 361 && totalMins <= 1080;
    $("eShift").value = isDs ? "DS" : "NS";
  }

  document.addEventListener("input", (e) => {
    if (e.target && e.target.id === "eTime") {
      autoSetShift();
      hint();
    }
  });

  // ---------- Fungsi Otomatis Material (RR = Transisi & Dikunci, Hill Reef = Bebas Pilih) ----------
  function checkAndLockMaterial() {
    const eMat = $("eMat");
    if (!eMat) return;

    const oreName = cur && cur.name ? String(cur.name).toLowerCase() : "";
    const locLower = cur && cur.location ? String(cur.location).toLowerCase() : "";

    if (oreName.includes("rr") || locLower.includes("rr") || locLower.includes("river reef")) {
      eMat.disabled = false;
      let found = false;
      for (const opt of eMat.options) {
        if (opt.value.toLowerCase().includes("transisi") || opt.text.toLowerCase().includes("transisi")) {
          eMat.value = opt.value;
          found = true;
          break;
        }
      }
      if (!found) {
        const opt = document.createElement("option");
        opt.value = "Transisi";
        opt.textContent = "Transisi";
        eMat.appendChild(opt);
        eMat.value = "Transisi";
      }
      eMat.disabled = true;
    } else {
      eMat.disabled = false;
      if (eMat.value === "Transisi" || !eMat.value) {
        eMat.value = "";
      }
    }
  }

  function getSubCode() {
    if (!cur || !cur.location) return "";
    const loc = String(cur.location).trim().toLowerCase();
    const entry = Object.entries(CONFIG.destSub || {}).find(([, val]) => val.toLowerCase() === loc);
    return entry ? entry[0] : "";
  }

  function updateDestDropdown() {
    const eDest = $("eDest");
    if (!eDest) return;
    const currentVal = eDest.value;
    const sub = getSubCode();

    const items = (DEST || []).map((d) => {
      const label = /^F\d+$/i.test(d) && sub ? `${d} ${sub}` : d;
      return { value: label, label };
    });

    fillSelect(eDest, items, "Pilih...");
    if (currentVal) eDest.value = currentVal;
  }

  function dbDest(d) {
    const sub = getSubCode();
    return /^F\d+$/i.test(d) && sub && !d.includes(" ") ? `${d} ${sub}` : d;
  }

  const infoLine = (o) => [o.location, o.month].filter(Boolean).join(" · ");

  function setTab(t) {
    $("viewPane").hidden = t !== "view";
    $("addPane").hidden = t !== "add";
    $("tabView").classList.toggle("pri", t === "view");
    $("tabAdd").classList.toggle("pri", t === "add");
    if (t === "view") loadEntries();
  }

  $("tabView").onclick = () => {
    if (editingEntry) cancelEditEntry();
    setTab("view");
  };
  $("tabAdd").onclick = () => {
    if (editingEntry) cancelEditEntry();
    setTab("add");
  };

  // ---------- EDIT DATA RETASE ----------
  const entBtnText = $("entBtn").textContent;
  if ($("entCancel")) $("entCancel").onclick = cancelEditEntry;

  function setSel(id, val) {
    const el = $(id);
    if (!el) return;
    if (val && ![...el.options].some((o) => o.value === val)) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = val;
      el.appendChild(opt);
    }
    el.value = val || "";
  }

  function resetEntryForm() {
    $("eDate").value = nowDate();
    $("eTime").value = nowTime();
    autoSetShift();
    $("eTT").value = "";
    fillSelect($("eTN"), [], "Pilih Truck Type dulu...");
    $("eMat").disabled = false;
    $("eMat").value = "";
    checkAndLockMaterial();
    updateDestDropdown();
    $("eDest").value = "";
    $("eDig").value = "";
    $("eOp").value = "";
    ["eDate", "eTime", "eTT", "eTN", "eMat", "eDest"].forEach((i) => $(i).classList.remove("bad"));
    hint();
  }

  function cancelEditEntry() {
    editingEntry = null;
    $("entBtn").textContent = entBtnText;
    const c = $("entCancel"); if (c) c.hidden = true;
    resetEntryForm();
    $("entErr").textContent = "";
  }

  function startEditEntry(r) {
    editingEntry = r;
    setTab("add");
    $("eDate").value = dKey(r.entry_date);
    $("eTime").value = tShow(r.entry_time);
    autoSetShift();
    $("eTT").value = r.truck_type || "";
    fillSelect($("eTN"), CONFIG.truckTypes[r.truck_type] || [], "Pilih...");
    setSel("eTN", r.truck_no);
    checkAndLockMaterial();
    if (!$("eMat").disabled) setSel("eMat", r.material);
    updateDestDropdown();
    setSel("eDest", r.destination);
    setSel("eDig", r.digger);
    setSel("eOp", r.operator);

    $("entBtn").textContent = "Update";
    if ($("entCancel")) $("entCancel").hidden = false;
    $("entErr").textContent = "Mengedit data " + dShow(dKey(r.entry_date)) + " " + tShow(r.entry_time);
    hint();
    $("entForm").scrollIntoView({ behavior: "smooth" });
  }

  async function deleteEntryRow(id) {
    if (!cur) return;
    const ok = await ocConfirm({
      title: "Hapus Data Lapangan?",
      message: "Data retase lapangan yang dipilih akan dihapus permanen dari database.",
      confirmText: "Ya, Hapus",
      danger: true,
    });
    if (!ok) return;
    $("relMsg").textContent = "Menghapus…";
    try {
      const { error } = await db.from("entries").delete().eq("id", id);
      if (error) throw new Error(error.message || "Gagal menghapus data.");
      if (editingEntry && String(editingEntry.id) === String(id)) cancelEditEntry();
      await loadEntries();
      $("relMsg").textContent = "✓ Data lapangan berhasil dihapus.";
    } catch (e) {
      $("relMsg").textContent = "✗ " + (e.message || "Gagal menghapus data.");
    }
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-edit]");
    if (b) {
      const r = allRows().find((x) => String(x.id) === b.dataset.edit);
      if (!r) { $("relMsg").textContent = "⚠ Data tidak ditemukan untuk id " + b.dataset.edit; return; }
      try {
        startEditEntry(r);
      } catch (err) {
        console.error(err);
        setTab("add");
        $("entErr").textContent = "⚠ Gagal membuka edit: " + err.message;
      }
      return;
    }
    const d = e.target.closest("[data-del]");
    if (d) {
      deleteEntryRow(d.dataset.del);
    }
  });

  function openEntry() {
    selYear = "";
    cancelEditEntry();
    $("entryCard").hidden = false;
    $("entryOl").textContent = cur.name;
    $("olInfo").textContent = infoLine(cur);
    $("eDate").value = nowDate();
    $("eTime").value = nowTime();

    autoSetShift();
    checkAndLockMaterial();
    updateDestDropdown();

    $("entErr").textContent = "";
    $("relMsg").textContent = "";
    entries = [];
    renderOl();
    setTab("view");
    $("entryCard").scrollIntoView({ behavior: "smooth" });
    hint();
  }

  async function loadEntries() {
    if (!cur || !cur.id) return;
    const cleanId = cleanOlId(cur.id);

    try {
      const { data, error } = await db.from("entries").select("*").eq("oreline_id", cleanId);
      if (cur && cleanOlId(cur.id) === cleanId) {
        if (error) {
          entries = [];
          $("relMsg").textContent = "⚠ Gagal baca data: " + error.message;
        } else {
          entries = data || [];
          $("relMsg").textContent = "";
        }
      }
    } catch (e) {
      entries = [];
      $("relMsg").textContent = "⚠ Error: " + e.message;
    }
    renderRel();
  }

  function allRows() {
    const cid = cur ? cleanOlId(cur.id) : null;
    const pending = getQ()
      .filter((r) => cid && String(r.oreline_id) === cid)
      .map((r) => ({ ...r, _p: true }))
      .reverse();
    return [...pending, ...entries];
  }

  function rowYear(r) {
    const k = dKey(r.entry_date);
    const m = /^(\d{4})-/.exec(k);
    return m ? m[1] : "";
  }

  function getFilteredRows() {
    const rows = allRows();
    const years = [...new Set(rows.map(rowYear).filter(Boolean))].sort((a, b) => b.localeCompare(a));

    if (!years.length) {
      return { rows: [], years: [], activeYear: "" };
    }

    const activeYear = years.includes(selYear) ? selYear : years[0];
    const filtered = rows.filter((r) => rowYear(r) === activeYear);

    return { rows: filtered, years, activeYear };
  }

  function renderFilterBar(years, activeYear) {
    const selYearEl = $("fYear");
    if (!selYearEl) return;

    if (!years.length) {
      selYearEl.hidden = true;
      selYearEl.replaceChildren();
      return;
    }

    selYearEl.hidden = false;
    fillSelect(selYearEl, years.map((y) => ({ value: y, label: `Tahun ${y}` })));
    selYearEl.value = activeYear;

    selYearEl.onchange = (e) => {
      selYear = e.target.value;
      renderRel();
    };
  }

  function buildRelRow(r) {
    const frag = $("relRowTpl").content.cloneNode(true);
    const ol = (r.orelines && r.orelines.name) || (cur ? cur.name : "");
    const dateTxt = dShow(dKey(r.entry_date)) + (r._p ? " ⏳" : "");

    frag.querySelector(".c-date").textContent = dateTxt;
    frag.querySelector(".c-shift").textContent = r.shift || "";
    frag.querySelector(".c-time").textContent = tShow(r.entry_time);
    frag.querySelector(".late-chk").checked = !!r.is_late;
    frag.querySelector(".c-ol").textContent = ol;
    frag.querySelector(".c-tt").textContent = r.truck_type || "";
    frag.querySelector(".c-tn").textContent = r.truck_no || "";
    frag.querySelector(".c-mat").textContent = r.material || "";
    frag.querySelector(".c-dest").textContent = r.destination || "";
    frag.querySelector(".c-dig").textContent = r.digger || "";
    frag.querySelector(".c-op").textContent = r.operator || "";

    const btn = frag.querySelector("[data-edit]");
    const delBtn = frag.querySelector("[data-del]");
    if (r._p) {
      if (btn) btn.remove();
      if (delBtn) delBtn.remove();
    } else {
      if (btn) btn.dataset.edit = String(r.id);
      if (delBtn) delBtn.dataset.del = String(r.id);
    }
    return frag;
  }

  function renderRel() {
    const totalAll = allRows().length;
    const { rows, years, activeYear } = getFilteredRows();

    renderFilterBar(years, activeYear);

    $("relCount").textContent = years.length
      ? `${rows.length} / ${totalAll}`
      : `${rows.length}`;

    if ($("sumPeriod")) $("sumPeriod").textContent = activeYear ? `(Tahun ${activeYear})` : "";

    const bodyEl = $("relBody");
    const emptyEl = $("relEmpty");
    bodyEl.replaceChildren();

    if (!rows.length) {
      $("relTbl").hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = totalAll ? "Tidak ada data untuk tahun ini." : "Belum ada data. Klik Add untuk menambah.";
    } else {
      $("relTbl").hidden = false;
      emptyEl.hidden = true;
      rows.forEach((r) => bodyEl.appendChild(buildRelRow(r)));
    }
    renderSum(rows);
  }

  function renderSum(rows) {
    const bodyEl = $("sumBody");
    const emptyEl = $("sumEmpty");
    bodyEl.replaceChildren();

    if (!rows.length) {
      $("sumTbl").hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = "Belum ada data.";
      return;
    }

    $("sumTbl").hidden = false;
    emptyEl.hidden = true;

    const m = new Map();
    rows.forEach((r) => {
      const k = [dKey(r.entry_date), r.shift || "-", r.truck_type || "-"].join("|");
      m.set(k, (m.get(k) || 0) + 1);
    });
    const sIdx = (s) => { const i = (CONFIG.shifts || []).indexOf(s); return i < 0 ? 99 : i; };
    const list = [...m.entries()].map(([k, n]) => { const [d, s, t] = k.split("|"); return { d, s, t, n }; })
      .sort((a, b) => b.d.localeCompare(a.d) || sIdx(a.s) - sIdx(b.s) || a.t.localeCompare(b.t));

    let total = 0, i = 0;
    while (i < list.length) {
      const d = list[i].d;
      let sub = 0, first = true;
      while (i < list.length && list[i].d === d) {
        const x = list[i];
        sub += x.n;
        const frag = $("sumRowTpl").content.cloneNode(true);
        frag.querySelector(".s-date").textContent = first ? dShow(d) : "";
        frag.querySelector(".s-shift").textContent = x.s;
        frag.querySelector(".s-tt").textContent = x.t;
        frag.querySelector(".s-load").textContent = String(x.n);
        bodyEl.appendChild(frag);
        first = false;
        i++;
      }
      total += sub;
      const subFrag = $("sumSubTpl").content.cloneNode(true);
      subFrag.querySelector(".s-sub-lbl").textContent = `Total ${dShow(d)}`;
      subFrag.querySelector(".s-sub-val").textContent = String(sub);
      bodyEl.appendChild(subFrag);
    }

    const totFrag = $("sumTotTpl").content.cloneNode(true);
    totFrag.querySelector(".s-tot-val").textContent = String(total);
    bodyEl.appendChild(totFrag);
  }

  function isLate() {
    const t = new Date(`${$("eDate").value}T${$("eTime").value}`);
    return !isNaN(t) && Math.abs(Date.now() - t) > CONFIG.lateMinutes * 60000;
  }

  function hint() {
    $("timeHint").textContent = isLate()
      ? `⚠ Waktu berbeda >${CONFIG.lateMinutes} menit dari sekarang – akan ditandai "Late entry" (input susulan).`
      : "Waktu terisi otomatis dari jam sekarang; ubah bila input susulan.";
  }

  $("eDate").onchange = $("eTime").oninput = hint;

  $("entBtn").onclick = async () => {
    if (!validate([["eDate", "Date"], ["eTime", "Time"], ["eTT", "Truck Type"], ["eTN", "Truck Number"],
      ["eDest", "Destination"]], "entErr")) return;

    const matVal = $("eMat").disabled ? "Transisi" : $("eMat").value;
    if (!matVal) {
      $("entErr").textContent = "Wajib diisi: Material";
      return;
    }

    const validOrelineId = cur && cur.id ? cleanOlId(cur.id) : null;
    if (!validOrelineId) {
      $("entErr").textContent = "✗ Error: Oreline ID tidak valid!";
      return;
    }

    const row = {
      oreline_id: validOrelineId,
      entry_date: $("eDate").value,
      shift: $("eShift").value,
      entry_time: $("eTime").value,
      truck_type: $("eTT").value,
      truck_no: $("eTN").value,
      material: matVal,
      destination: dbDest($("eDest").value),
      digger: $("eDig").value && $("eDig").value !== "None" ? $("eDig").value : null,
      operator: $("eOp").value ? $("eOp").value.trim() : null,
      is_late: editingEntry ? !!editingEntry.is_late : isLate(),
    };

    if (editingEntry) {
      const { oreline_id, ...changes } = row;
      const { error } = await apiUpdate("entries", editingEntry.id, changes);
      if (error) { $("entErr").textContent = "✗ Gagal update: " + error.message; return; }
      cancelEditEntry();
      $("entErr").textContent = "✓ Data diperbarui";
      setTab("view");
      return;
    }

    row._t = "entries";
    let sent = false;
    if (navigator.onLine) {
      const { error } = await db.from("entries").insert(row);
      if (error) { $("entErr").textContent = "✗ Ditolak database: " + error.message; return; }
      sent = true;
    } else {
      const q = getQ(); q.push(row); setQ(q); updQ();
    }

    resetEntryForm();
    $("entErr").textContent = sent ? "✓ Tersimpan" : "✓ Disimpan di HP, dikirim otomatis saat online";
    loadEntries();
  };

  // ---------- start ----------
  onLoc();
  renderOl();
  loadOl();
  loadOptions();
  loadOperators();
  flush();
  updQ();
})();