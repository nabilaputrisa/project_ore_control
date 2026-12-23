// ============================================================================
// [BARU] js/data-mentah.js — Sinkronisasi Server & Tahap 1: Data Mentah
// Mengambil data entries, stockpile_entries, weighbridge, orelines, dan /api/truck-master.
// ============================================================================

let activeSyncPromise = null;
async function loadDataFromServer(force = false) {
  if (isSyncing) {
    if (!force) return false;
    if (activeSyncPromise) await activeSyncPromise.catch(() => false);
  }
  isSyncing = true;

  const msgEl = document.getElementById("raw-status-msg");
  if (msgEl) msgEl.textContent = "Memeriksa data masuk dari server...";

  activeSyncPromise = (async () => {
    try {
    // [UPDATE] Ikut memuat /api/truck-master, /api/lgsp-surveys, /api/rompad-mc dan menyimpan salinan data timbangan untuk merge preview harian
    const [rawEntries, rawStockpile, rawWb, rawOrelines, rawTruckMaster, rawLgspSurveys, rawRompadMc] = await Promise.all([
      fetchVerifiedList("/api/data/entries?limit=50000"),
      fetchVerifiedList("/api/data/stockpile_entries?limit=50000"),
      fetchVerifiedList("/api/data/weighbridge?limit=50000").catch(() => []),
      fetchVerifiedList("/api/orelines").catch(() => []),
      fetch("/api/truck-master", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchVerifiedList("/api/lgsp-surveys").catch(() => []),
      fetchVerifiedList("/api/rompad-mc").catch(() => []),
    ]);

    if (rawTruckMaster && Array.isArray(rawTruckMaster.truckTypes)) {
      masterTruckTypes = rawTruckMaster.truckTypes;
      masterTrucks = Array.isArray(rawTruckMaster.trucks) ? rawTruckMaster.trucks : [];
      masterTruckFactors = Array.isArray(rawTruckMaster.truckFactors) ? rawTruckMaster.truckFactors : [];
      truckMasterIndex = buildTruckMasterIndex(masterTruckTypes, masterTrucks);
    }

    masterLgspSurveys = Array.isArray(rawLgspSurveys) ? rawLgspSurveys : [];
    masterRompadMcSettings = Array.isArray(rawRompadMc) ? rawRompadMc : [];

    masterDataLapangan = rawEntries.map(mapEntryRow);
    masterDataStockpile = rawStockpile.map(mapStockpileRow);
    serverWeighbridgeCache = rawWb.map(mapWeighbridgeRow);
    if (!hasUnsavedWeighbridge) {
      masterDataWeighbridge = serverWeighbridgeCache;
    }
    masterDataOrelines = rawOrelines;

    populateMonthFilter();

    syncState = {
      loaded: true,
      lastSync: new Date().toLocaleTimeString("id-ID"),
      rawEntriesCount: masterDataLapangan.length,
      rawStockpileCount: masterDataStockpile.length,
      rawWeighbridgeCount: masterDataWeighbridge.length,
      rawOrelinesCount: masterDataOrelines.length,
      lastError: null,
    };

    if (msgEl) {
      msgEl.textContent =
        `Terhubung ke smart_ore (${syncState.lastSync}) • ` +
        `Oreline: ${syncState.rawOrelinesCount}, Lapangan: ${syncState.rawEntriesCount} baris, Stockpile: ${syncState.rawStockpileCount} baris, Timbangan: ${syncState.rawWeighbridgeCount} baris`;
    }

    renderRawTable();
    updateValidationBadgesOnly();
    if (currentActivePage === "validasi-1") renderValidasi1Page();
    if (currentActivePage === "validasi-2" || currentActivePage === "rompad" || currentActivePage === "lgsp") {
      renderValidasi2AndSubpages();
    }
    if (currentActivePage === "adjustment") renderAdjustmentOverview();
    if (currentActivePage === "adjustment-sementara") renderAdjustmentSementaraPage();
    if (currentActivePage === "adjustment-final") renderAdjustmentFinalPage();
    if (currentActivePage === "adjustment-summary") renderAdjustmentSummaryPage();
    if (currentActivePage === "ore-inventory") renderOreInventoryPage();
    return true;
  } catch (err) {
    syncState = {
      loaded: false,
      lastSync: null,
      rawEntriesCount: 0,
      rawStockpileCount: 0,
      rawWeighbridgeCount: 0,
      rawOrelinesCount: 0,
      lastError: err.message,
    };
    masterDataLapangan = [];
    masterDataStockpile = [];
    if (!hasUnsavedWeighbridge) masterDataWeighbridge = [];
    masterDataOrelines = [];

    console.error("Verifikasi data masuk gagal:", err);
    if (msgEl) {
      msgEl.textContent = `Gagal memverifikasi data masuk: ${err.message}`;
    }
    renderRawTable();
    return false;
  } finally {
    isSyncing = false;
    activeSyncPromise = null;
  }
  })();
  return activeSyncPromise;
}

function switchRawTab(tabName) {
  currentRawTab = tabName;
  document.querySelectorAll(".raw-tab-btn").forEach((btn) => {
    btn.classList.remove("active");
  });
  const activeBtn = document.getElementById("raw-tab-" + tabName);
  if (activeBtn) {
    activeBtn.classList.add("active");
  }
  renderRawTable();
}

function renderRawTable() {
  const head = document.getElementById("raw-table-head");
  const body = document.getElementById("raw-table-body");
  const search = norm(document.getElementById("raw-search")?.value);
  const filtersBar = document.getElementById("raw-filters-bar");
  if (!head || !body) return;

  if (filtersBar) filtersBar.classList.toggle("hidden", currentRawTab === "orefeed");

  if (!syncState.loaded && currentRawTab !== "orefeed") {
    head.innerHTML = "";
    body.innerHTML = `<tr><td class="py-8 text-center text-red italic">Data belum masuk dari server: ${s(syncState.lastError || "Periksa koneksi backend")}</td></tr>`;
    return;
  }

  const applyRawFilters = (sourceRows) => {
    const pits = [...new Set(sourceRows.map((r) => s(r.pit).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
      a.localeCompare(b)
    );
    const fPit = populateSelectFilter("raw-filter-pit", pits, "Semua Pit");
    const pitScoped = fPit === "ALL" ? sourceRows : sourceRows.filter((r) => s(r.pit).trim() === fPit);

    return populateAndApply4Filters(pitScoped, {
      year: "raw-filter-year",
      month: "raw-filter-month",
      date: "raw-filter-date",
      oreline: "raw-filter-oreline",
      shift: "raw-filter-shift",
      truckType: "raw-filter-truck-type",
    });
  };

  if (currentRawTab === "lapangan") {
    head.innerHTML = `<tr>
      <th class="py-3 px-3">Date</th>
      <th class="py-3 px-3">Shift</th>
      <th class="py-3 px-3">Time</th>
      <th class="py-3 px-3 text-center">Late</th>
      <th class="py-3 px-3">Oreline_ID</th>
      <th class="py-3 px-3 text-center">Pit</th>
      <th class="py-3 px-3">Truck Type</th>
      <th class="py-3 px-3">Truck No</th>
      <th class="py-3 px-3">Material</th>
      <th class="py-3 px-3">Destination</th>
      <th class="py-3 px-3">Digger</th>
      <th class="py-3 px-3">Operator</th>
      <th class="py-3 px-3 text-center">Status</th>
    </tr>`;

    const rows = applyRawFilters(getValidatedLapanganRows()).filter(
      (i) =>
        !search ||
        norm(i.oreline_id).includes(search) ||
        norm(i.pit).includes(search) ||
        norm(i.truck_type).includes(search) ||
        norm(i.truck_number).includes(search) ||
        norm(i.material).includes(search) ||
        norm(i.destination).includes(search) ||
        norm(i.digger).includes(search) ||
        norm(i.operator).includes(search)
    );

    if (!rows.length) {
      body.innerHTML = `<tr><td colspan="13" class="py-8 text-center text-muted italic">Tidak ada data lapangan masuk untuk filter ini.</td></tr>`;
    } else {
      body.innerHTML = rows
        .map((i) => {
          const dest = s(i.destination);
          const badgeCls = isDirectLgspOrRim(dest) ? "badge-emerald" : "badge-orange";
          const statusBadge =
            i.status === "MATCH"
              ? `<span class="badge-emerald">MATCH</span>`
              : i.status === "MISMATCH"
              ? `<span class="badge-red">MISMATCH</span>`
              : `<span class="badge">${esc(i.status)}</span>`;
          const lateCell = i.is_late ? `<span class="badge-amber">LATE</span>` : `-`;
          return `
            <tr>
              <td class="py-3 px-3 font-mono">${esc(i.date)}</td>
              <td class="py-3 px-3">${esc(i.shift)}</td>
              <td class="py-3 px-3 font-mono">${esc(i.time || "-")}</td>
              <td class="py-3 px-3 text-center">${lateCell}</td>
              <td class="py-3 px-3 font-bold text-orange">${esc(i.oreline_id)}</td>
              <td class="py-3 px-3 text-center font-mono font-bold">${esc(i.pit)}</td>
              <td class="py-3 px-3">${esc(i.truck_type)}</td>
              <td class="py-3 px-3 font-mono">${esc(i.truck_number)}</td>
              <td class="py-3 px-3">${esc(i.material)}</td>
              <td class="py-3 px-3"><span class="${badgeCls}">${esc(dest)}</span></td>
              <td class="py-3 px-3">${esc(i.digger)}</td>
              <td class="py-3 px-3">${esc(i.operator)}</td>
              <td class="py-3 px-3 text-center">${statusBadge}</td>
            </tr>
          `;
        })
        .join("");
    }
  } else if (currentRawTab === "stockpile") {
    head.innerHTML = `<tr>
      <th class="py-3 px-3">Date</th>
      <th class="py-3 px-3">Shift</th>
      <th class="py-3 px-3">Time</th>
      <th class="py-3 px-3 text-center">Late</th>
      <th class="py-3 px-3">Oreline_ID</th>
      <th class="py-3 px-3 text-center">Pit</th>
      <th class="py-3 px-3">Truck Type</th>
      <th class="py-3 px-3">Truck No</th>
      <th class="py-3 px-3">Material</th>
      <th class="py-3 px-3">Destination</th>
      <th class="py-3 px-3">Ore Checker</th>
      <th class="py-3 px-3 text-center">Status</th>
    </tr>`;

    const stkRows = applyRawFilters(masterDataStockpile).filter((i) => {
      return (
        !search ||
        norm(i.oreline_id).includes(search) ||
        norm(i.pit).includes(search) ||
        norm(i.truck_type).includes(search) ||
        norm(i.truck_number).includes(search) ||
        norm(i.material).includes(search) ||
        norm(i.destination).includes(search) ||
        norm(i.ore_checker).includes(search)
      );
    });

    if (!stkRows.length) {
      body.innerHTML = `<tr><td colspan="12" class="py-8 text-center text-muted italic">Tidak ada data stockpile masuk untuk filter ini.</td></tr>`;
    } else {
      body.innerHTML = stkRows
        .map((i) => {
          const dest = s(i.destination);
          const badgeCls = isDirectLgspOrRim(dest) ? "badge-emerald" : "badge-orange";
          const lateCell = i.is_late ? `<span class="badge-amber">LATE</span>` : `-`;
          return `
          <tr>
            <td class="py-3 px-3 font-mono">${esc(i.date)}</td>
            <td class="py-3 px-3">${esc(i.shift)}</td>
            <td class="py-3 px-3 font-mono">${esc(i.time || "-")}</td>
            <td class="py-3 px-3 text-center">${lateCell}</td>
            <td class="py-3 px-3 font-bold text-orange">${esc(i.oreline_id)}</td>
            <td class="py-3 px-3 text-center font-mono font-bold">${esc(i.pit)}</td>
            <td class="py-3 px-3">${esc(i.truck_type)}</td>
            <td class="py-3 px-3 font-mono">${esc(i.truck_number)}</td>
            <td class="py-3 px-3">${esc(i.material)}</td>
            <td class="py-3 px-3"><span class="${badgeCls}">${esc(dest)}</span></td>
            <td class="py-3 px-3">${esc(i.ore_checker)}</td>
            <td class="py-3 px-3 text-center font-mono">${esc(i.status)}</td>
          </tr>
        `;
        })
        .join("");
    }
  } else {
    head.innerHTML = `<tr>
      <th class="py-3 px-3">Date</th><th class="py-3 px-3">Shift</th><th class="py-3 px-3">Feed Source</th><th class="py-3 px-3 text-right">Feed Tonase</th>
    </tr>`;
    body.innerHTML = `<tr><td colspan="4" class="py-8 text-center text-muted italic">Belum ada data orefeed masuk.</td></tr>`;
  }

  document.getElementById("cnt-raw-lap").innerText = masterDataLapangan.length;
  document.getElementById("cnt-raw-stk").innerText = masterDataStockpile.length;
  document.getElementById("cnt-raw-feed").innerText = masterDataOrefeed.length;
  document.getElementById("badge-data-count").innerText = masterDataLapangan.length;
}
