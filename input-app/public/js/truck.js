// ===== HALAMAN ADMIN KELOLA DATA TRUK (Tipe Truk + Truck Factor & Daftar Unit) =====
(function () {
  "use strict";

  let isAdmin = false;
  let activeTab = "types"; // "types" | "units"
  let truckTypes = [];
  let trucks = [];
  let editingCode = null;
  let editingUnitId = null;
  let pendingDelete = null; // { kind: "type"|"unit", idOrCode, label }

  const FACTOR_FIELDS = [
    { col: "tf_oxide", id: "fTfOxide", label: "Oxide" },
    { col: "tf_transisi", id: "fTfTransisi", label: "Transisi" },
    { col: "tf_transisi_2", id: "fTfTransisi2", label: "Transisi 2" },
    { col: "tf_transisi_ug", id: "fTfTransisiUg", label: "Transisi UG" },
    { col: "tf_fresh", id: "fTfFresh", label: "Fresh" },
    { col: "tf_fresh_2", id: "fTfFresh2", label: "Fresh 2" },
    { col: "tf_reclaim", id: "fTfReclaim", label: "Reclaim" },
  ];

  const el = (id) => document.getElementById(id);
  const s = (v) => String(v ?? "");
  const norm = (v) => s(v).trim().toLowerCase();
  const escH = (v) =>
    s(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function setMsg(text) {
    const m = el("tmMsg");
    if (m) m.textContent = text || "";
  }

  function fmtFactor(v) {
    if (v === null || v === undefined || v === "" || Number.isNaN(Number(v))) {
      return '<span class="hint">-</span>';
    }
    return `<b>${Number(v).toFixed(2)}</b>`;
  }

  async function loadMaster() {
    const r = await call("GET", "/truck-master");
    if (r.error) {
      setMsg("✗ " + (r.error.message || "Gagal memuat data truk"));
      return;
    }
    truckTypes = Array.isArray(r.data && r.data.truckTypes) ? r.data.truckTypes : [];
    trucks = Array.isArray(r.data && r.data.trucks) ? r.data.trucks : [];
    render();
  }

  function switchTab(tab) {
    activeTab = tab === "units" ? "units" : "types";
    el("tabTypes").classList.toggle("pri", activeTab === "types");
    el("tabUnits").classList.toggle("pri", activeTab === "units");
    el("panelTypes").hidden = activeTab !== "types";
    el("panelUnits").hidden = activeTab !== "units";
    el("unitTypeFilter").hidden = activeTab !== "units";
    render();
  }

  function render() {
    const activeUnits = trucks.filter((u) => u.is_active !== false);
    const filledFactors = truckTypes.reduce(
      (acc, t) => acc + FACTOR_FIELDS.filter((f) => t[f.col] !== null && t[f.col] !== undefined && t[f.col] !== "").length,
      0
    );

    el("kpiTypes").textContent = String(truckTypes.length);
    el("kpiUnits").textContent = `${activeUnits.length} / ${trucks.length}`;
    el("kpiFactors").textContent = String(filledFactors);
    el("cntTypes").textContent = String(truckTypes.length);
    el("cntUnits").textContent = String(trucks.length);

    const unitCountByCode = new Map();
    trucks.forEach((u) => {
      const k = s(u.truck_type_code);
      unitCountByCode.set(k, (unitCountByCode.get(k) || 0) + 1);
    });
    const typeByCode = new Map(truckTypes.map((t) => [s(t.code), t]));

    const filterSel = el("unitTypeFilter");
    const prevFilter = filterSel.value || "ALL";
    filterSel.innerHTML =
      '<option value="ALL">Semua Tipe Truk</option>' +
      truckTypes
        .map((t) => `<option value="${escH(t.code)}">${escH(t.code)} — ${escH(t.hauler_name)}${t.wb_class ? ` (${escH(t.wb_class)})` : ""}</option>`)
        .join("");
    filterSel.value = truckTypes.some((t) => t.code === prevFilter) ? prevFilter : "ALL";

    const q = norm(el("tmSearch").value);

    // Render Tab 1: Tipe Truk & Truck Factor
    const fTypes = !q
      ? truckTypes
      : truckTypes.filter((t) => {
          const al = Array.isArray(t.aliases) ? t.aliases.join(" ") : s(t.aliases);
          return norm(t.code).includes(q) || norm(t.hauler_name).includes(q) || norm(t.wb_class).includes(q) || norm(al).includes(q);
        });

    const tbTypes = el("typesBody");
    if (!fTypes.length) {
      tbTypes.innerHTML = '<tr><td colspan="13" class="hint" style="text-align:center;padding:20px;">Tidak ada data tipe truk yang cocok.</td></tr>';
    } else {
      tbTypes.innerHTML = fTypes
        .map((t) => {
          const cnt = unitCountByCode.get(s(t.code)) || 0;
          const aliasesStr = Array.isArray(t.aliases) && t.aliases.length ? t.aliases.join(", ") : "-";
          const classCell = t.wb_class ? `<span class="tm-pill">${escH(t.wb_class)}</span>` : '<span class="hint">-</span>';
          const codeAttr = escH(t.code);
          return `
            <tr>
              <td><b style="color:var(--ac);">${escH(t.code)}</b></td>
              <td><b>${escH(t.hauler_name)}</b></td>
              <td>${classCell}</td>
              <td class="num">${cnt}</td>
              <td class="num">${fmtFactor(t.tf_oxide)}</td>
              <td class="num">${fmtFactor(t.tf_transisi)}</td>
              <td class="num">${fmtFactor(t.tf_transisi_2)}</td>
              <td class="num">${fmtFactor(t.tf_transisi_ug)}</td>
              <td class="num">${fmtFactor(t.tf_fresh)}</td>
              <td class="num">${fmtFactor(t.tf_fresh_2)}</td>
              <td class="num">${fmtFactor(t.tf_reclaim)}</td>
              <td class="tm-alias-cell">${escH(aliasesStr)}</td>
              <td>
                <div class="row" style="gap:6px;">
                  <button type="button" class="tm-btn-sm" data-edit-type="${codeAttr}">Edit</button>
                  <button type="button" class="tm-btn-sm danger" data-del-type="${codeAttr}">Hapus</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join("");
    }

    // Render Tab 2: Daftar Nomor Unit
    const selType = filterSel.value;
    const fUnits = trucks.filter((u) => {
      if (selType !== "ALL" && s(u.truck_type_code) !== selType) return false;
      if (!q) return true;
      const parent = typeByCode.get(s(u.truck_type_code));
      return (
        norm(u.truck_no).includes(q) ||
        norm(u.truck_type_code).includes(q) ||
        norm(parent && parent.hauler_name).includes(q) ||
        norm(parent && parent.wb_class).includes(q)
      );
    });

    const tbUnits = el("unitsBody");
    if (!fUnits.length) {
      tbUnits.innerHTML = '<tr><td colspan="7" class="hint" style="text-align:center;padding:20px;">Tidak ada data unit truk yang cocok.</td></tr>';
    } else {
      tbUnits.innerHTML = fUnits
        .map((u, idx) => {
          const parent = typeByCode.get(s(u.truck_type_code));
          const classCell = parent && parent.wb_class ? `<span class="tm-pill">${escH(parent.wb_class)}</span>` : '<span class="hint">-</span>';
          const statusCell = u.is_active !== false ? '<span class="tm-pill ok">AKTIF</span>' : '<span class="tm-pill off">NONAKTIF</span>';
          return `
            <tr>
              <td>${idx + 1}</td>
              <td><b style="color:var(--ac);">${escH(u.truck_type_code)}</b></td>
              <td>${escH((parent && parent.hauler_name) || "-")}</td>
              <td>${classCell}</td>
              <td><b>${escH(u.truck_no)}</b></td>
              <td>${statusCell}</td>
              <td>
                <div class="row" style="gap:6px;">
                  <button type="button" class="tm-btn-sm" data-edit-unit="${Number(u.id)}">Edit</button>
                  <button type="button" class="tm-btn-sm danger" data-del-unit="${Number(u.id)}">Hapus</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join("");
    }
  }

  // ---------- Modal Tipe Truk & Truck Factor ----------
  function openTypeModal(code) {
    const existing = code ? truckTypes.find((t) => s(t.code) === s(code)) : null;
    editingCode = existing ? existing.code : null;

    el("typeModalTitle").textContent = existing ? `Edit Tipe Truk: ${existing.code}` : "Tambah Tipe Truk & Truck Factor";
    el("typeModalErr").textContent = "";

    el("fCode").value = existing ? existing.code : "";
    el("fCode").readOnly = Boolean(existing);
    el("fHauler").value = existing ? existing.hauler_name || "" : "";
    el("fClass").value = existing ? existing.wb_class || "" : "";
    el("fAliases").value = existing && Array.isArray(existing.aliases) ? existing.aliases.join(", ") : "";

    FACTOR_FIELDS.forEach((f) => {
      const v = existing ? existing[f.col] : null;
      el(f.id).value = v !== null && v !== undefined && v !== "" ? String(v) : "";
    });

    el("typeModal").hidden = false;
  }

  function closeTypeModal() {
    el("typeModal").hidden = true;
    editingCode = null;
  }

  async function saveTypeModal() {
    el("typeModalErr").textContent = "";
    const code = el("fCode").value.trim();
    const hauler_name = el("fHauler").value.trim();
    const wb_class = el("fClass").value.trim();
    const aliases = el("fAliases").value.trim();

    if (!code) { el("typeModalErr").textContent = "Kode Tipe Truk wajib diisi."; return; }
    if (!hauler_name) { el("typeModalErr").textContent = "Nama Hauler wajib diisi."; return; }

    const payload = { code, hauler_name, wb_class, aliases };
    for (const f of FACTOR_FIELDS) {
      const raw = el(f.id).value.trim();
      payload[f.col] = raw === "" ? null : Number(raw);
    }

    const isEdit = Boolean(editingCode);
    const path = isEdit ? `/truck-types/${encodeURIComponent(editingCode)}` : "/truck-types";
    const method = isEdit ? "PUT" : "POST";

    const btn = el("typeSaveBtn");
    btn.disabled = true;
    try {
      const r = await call(method, path, payload);
      if (r.error) {
        el("typeModalErr").textContent = "✗ " + (r.error.message || "Gagal menyimpan data");
        return;
      }
      closeTypeModal();
      await loadMaster();
      setMsg(isEdit ? `✓ Data Tipe Truk "${code}" & Truck Factor berhasil diperbarui.` : `✓ Tipe Truk "${code}" berhasil ditambahkan.`);
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- Modal Konfirmasi Hapus ----------
  function openDeleteModal({ kind, idOrCode, title, desc, warn, label }) {
    pendingDelete = { kind, idOrCode, label };
    el("delConfirmTitle").textContent = title;
    el("delConfirmDesc").textContent = desc;
    const warnEl = el("delConfirmWarn");
    if (warn) {
      warnEl.textContent = warn;
      warnEl.hidden = false;
    } else {
      warnEl.textContent = "";
      warnEl.hidden = true;
    }
    el("delConfirmErr").textContent = "";
    el("delConfirmYes").disabled = false;
    el("delConfirmModal").hidden = false;
  }

  function closeDeleteModal() {
    el("delConfirmModal").hidden = true;
    pendingDelete = null;
  }

  async function confirmDeleteAction() {
    if (!pendingDelete) return;
    const { kind, idOrCode, label } = pendingDelete;
    const yesBtn = el("delConfirmYes");
    el("delConfirmErr").textContent = "";
    yesBtn.disabled = true;

    try {
      const path = kind === "type"
        ? `/truck-types/${encodeURIComponent(idOrCode)}`
        : `/trucks/${Number(idOrCode)}`;
      const r = await call("DELETE", path);
      if (r.error) {
        el("delConfirmErr").textContent = "✗ " + (r.error.message || "Gagal menghapus data");
        yesBtn.disabled = false;
        return;
      }
      closeDeleteModal();
      await loadMaster();
      setMsg(
        kind === "type"
          ? `✓ Tipe Truk "${label}" berhasil dihapus.`
          : `✓ Unit truk "${label}" berhasil dihapus.`
      );
    } catch (e) {
      el("delConfirmErr").textContent = "✗ Gagal menghapus data";
      yesBtn.disabled = false;
    }
  }

  function deleteType(code) {
    const cnt = trucks.filter((u) => s(u.truck_type_code) === s(code)).length;
    openDeleteModal({
      kind: "type",
      idOrCode: code,
      label: code,
      title: "Hapus Tipe Truk?",
      desc: `Data Tipe Truk "${code}" beserta nilai Truck Factor-nya akan dihapus dari database.`,
      warn: cnt > 0 ? `Perhatian: ${cnt} nomor unit truk di bawah tipe ini juga akan ikut terhapus.` : "",
    });
  }

  // ---------- Modal Nomor Unit Truk ----------
  function openUnitModal(id) {
    const existing = id != null ? trucks.find((u) => Number(u.id) === Number(id)) : null;
    editingUnitId = existing ? Number(existing.id) : null;

    el("unitModalTitle").textContent = existing ? `Edit Unit Truk: ${existing.truck_no}` : "Tambah Nomor Unit Truk";
    el("unitModalErr").textContent = "";

    const sel = el("uType");
    sel.innerHTML = truckTypes
      .map((t) => `<option value="${escH(t.code)}">${escH(t.code)} — ${escH(t.hauler_name)}${t.wb_class ? ` (${escH(t.wb_class)})` : ""}</option>`)
      .join("");
    if (existing) {
      sel.value = existing.truck_type_code;
    } else if (el("unitTypeFilter").value !== "ALL") {
      sel.value = el("unitTypeFilter").value;
    }

    el("uNo").value = existing ? existing.truck_no || "" : "";
    el("uActive").checked = existing ? existing.is_active !== false : true;
    el("unitModal").hidden = false;
  }

  function closeUnitModal() {
    el("unitModal").hidden = true;
    editingUnitId = null;
  }

  async function saveUnitModal() {
    el("unitModalErr").textContent = "";
    const truck_type_code = el("uType").value.trim();
    const truck_no = el("uNo").value.trim();
    const is_active = Boolean(el("uActive").checked);

    if (!truck_type_code) { el("unitModalErr").textContent = "Pilih Tipe Truk terlebih dahulu."; return; }
    if (!truck_no) { el("unitModalErr").textContent = "Nomor Unit Truk wajib diisi."; return; }

    const isEdit = editingUnitId != null;
    const path = isEdit ? `/trucks/${editingUnitId}` : "/trucks";
    const method = isEdit ? "PUT" : "POST";

    const btn = el("unitSaveBtn");
    btn.disabled = true;
    try {
      const r = await call(method, path, { truck_type_code, truck_no, is_active });
      if (r.error) {
        el("unitModalErr").textContent = "✗ " + (r.error.message || "Gagal menyimpan unit truk");
        return;
      }
      closeUnitModal();
      await loadMaster();
      setMsg(isEdit ? `✓ Unit "${truck_no}" berhasil diperbarui.` : `✓ Unit "${truck_no}" (${truck_type_code}) berhasil ditambahkan.`);
    } finally {
      btn.disabled = false;
    }
  }

  function deleteUnit(id) {
    const unit = trucks.find((u) => Number(u.id) === Number(id));
    const label = unit ? `${unit.truck_no} (${unit.truck_type_code})` : `#${id}`;
    openDeleteModal({
      kind: "unit",
      idOrCode: id,
      label,
      title: "Hapus Nomor Unit Truk?",
      desc: `Nomor unit "${label}" akan dihapus dari daftar unit truk.`,
      warn: "",
    });
  }

  // ---------- Bind Events ----------
  function bindEvents() {
    el("tabTypes").onclick = () => switchTab("types");
    el("tabUnits").onclick = () => switchTab("units");
    el("unitTypeFilter").onchange = () => render();
    el("tmSearch").oninput = () => render();

    el("addTypeBtn").onclick = () => openTypeModal(null);
    el("addUnitBtn").onclick = () => openUnitModal(null);

    el("typeCancelBtn").onclick = closeTypeModal;
    el("typeSaveBtn").onclick = saveTypeModal;
    el("typeModal").onclick = (e) => { if (e.target === el("typeModal")) closeTypeModal(); };

    el("unitCancelBtn").onclick = closeUnitModal;
    el("unitSaveBtn").onclick = saveUnitModal;
    el("unitModal").onclick = (e) => { if (e.target === el("unitModal")) closeUnitModal(); };

    el("delConfirmNo").onclick = closeDeleteModal;
    el("delConfirmYes").onclick = confirmDeleteAction;
    el("delConfirmModal").onclick = (e) => { if (e.target === el("delConfirmModal")) closeDeleteModal(); };

    el("typesBody").addEventListener("click", (e) => {
      const ed = e.target.closest("[data-edit-type]");
      if (ed) return openTypeModal(ed.dataset.editType);
      const del = e.target.closest("[data-del-type]");
      if (del) return deleteType(del.dataset.delType);
    });

    el("unitsBody").addEventListener("click", (e) => {
      const ed = e.target.closest("[data-edit-unit]");
      if (ed) return openUnitModal(Number(ed.dataset.editUnit));
      const del = e.target.closest("[data-del-unit]");
      if (del) return deleteUnit(Number(del.dataset.delUnit));
    });
  }

  // ---------- Auth ----------
  async function checkAuth() {
    if (typeof db === "undefined" || !db || !db.auth) return;
    const { data } = await db.auth.getSession();
    isAdmin = !!(data && data.session);
    if (!isAdmin) {
      sessionStorage.removeItem("oc_role");
      location.replace("/login");
      return;
    }
    el("tmPanel").hidden = false;
    await loadMaster();
  }

  bindEvents();
  window.addEventListener("pageshow", (e) => {
    if (e.persisted && isAdmin) loadMaster();
  });
  checkAuth();
})();
