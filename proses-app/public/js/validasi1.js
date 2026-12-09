// ============================================================================
// [BARU] js/validasi1.js — Tahap 2: Validasi Tahap 1 (Lapangan vs Stockpile)
// Pencocokan 8 parameter acuan (Date, Shift, Oreline_ID, Truck Type, Truck No, Material, Destination, Load).
// ============================================================================

// Validasi Tahap 1: Lapangan vs Stockpile (8 parameter: Date, Shift, Oreline_ID, Truck Type, Truck Number, Material, Destination, Load)
function countByKey(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

function reconcileStage1(entriesList, stockpileList) {
  const cmpRow = (a, b) =>
    s(a.date).localeCompare(s(b.date)) ||
    s(a.time).localeCompare(s(b.time)) ||
    Number(a.id || 0) - Number(b.id || 0);

  const entSorted = [...entriesList].sort(cmpRow);
  const stkSorted = [...stockpileList].sort(cmpRow);

  const olKey = (r) => norm(r.oreline_raw_id || r.oreline_id);
  const key7 = (r) =>
    [
      norm(r.date),
      norm(r.shift),
      olKey(r),
      norm(r.truck_type),
      normTruckNo(r.truck_number),
      norm(r.material),
      norm(r.destination),
    ].join("|");
  const keyTruck = (r) =>
    [norm(r.date), norm(r.shift), norm(r.truck_type), normTruckNo(r.truck_number)].join("|");
  const keyOl = (r) => [norm(r.date), norm(r.shift), olKey(r)].join("|");

  const lapCnt7 = countByKey(entSorted, key7);
  const stkCnt7 = countByKey(stkSorted, key7);
  const lapCntOl = countByKey(entSorted, keyOl);
  const stkCntOl = countByKey(stkSorted, keyOl);

  const usedStk = new Set();
  const lapResultMap = new Map();
  const stkPairReasonMap = new Map();

  // Pass 1: 1-to-1 pairing pada 7 parameter (memastikan Load ke-8 ikut divalidasi)
  const unmatchedEnt = [];
  for (const e of entSorted) {
    const k = key7(e);
    const match = stkSorted.find((sp) => !usedStk.has(sp.id) && key7(sp) === k);
    if (match) {
      usedStk.add(match.id);
      lapResultMap.set(e.id, { status: "MATCH", error_report: "" });
    } else {
      unmatchedEnt.push(e);
    }
  }

  // Pass 2a: Date, Shift, Truck Type, Truck Number sama -> beda Oreline_ID / Material / Destination
  const stillUnmatched = [];
  for (const e of unmatchedEnt) {
    const kt = keyTruck(e);
    const cand = stkSorted.find((sp) => !usedStk.has(sp.id) && keyTruck(sp) === kt);
    if (!cand) {
      stillUnmatched.push(e);
      continue;
    }
    usedStk.add(cand.id);
    const diffs = [];
    const stkDiffs = [];
    if (olKey(cand) !== olKey(e)) {
      diffs.push(`Oreline_ID (Lapangan: ${e.oreline_id} vs Stockpile: ${cand.oreline_id})`);
      stkDiffs.push(`Oreline_ID (Stockpile: ${cand.oreline_id} vs Lapangan: ${e.oreline_id})`);
    }
    if (norm(cand.material) !== norm(e.material)) {
      diffs.push(`Material (Lapangan: ${e.material} vs Stockpile: ${cand.material})`);
      stkDiffs.push(`Material (Stockpile: ${cand.material} vs Lapangan: ${e.material})`);
    }
    if (norm(cand.destination) !== norm(e.destination)) {
      diffs.push(`Destination (Lapangan: ${e.destination} vs Stockpile: ${cand.destination})`);
      stkDiffs.push(`Destination (Stockpile: ${cand.destination} vs Lapangan: ${e.destination})`);
    }
    lapResultMap.set(e.id, {
      status: "MISMATCH",
      error_report: diffs.length
        ? `Beda dengan stockpile pada: ${diffs.join("; ")}`
        : "Data tidak cocok dengan stockpile",
    });
    stkPairReasonMap.set(
      cand.id,
      stkDiffs.length
        ? `Beda dengan lapangan pada: ${stkDiffs.join("; ")}`
        : "Data tidak cocok dengan lapangan"
    );
  }

  // Pass 2b: Date, Shift, Oreline_ID sama -> beda Truck Type / Truck Number / Material / Destination
  const finalUnmatched = [];
  for (const e of stillUnmatched) {
    const ko = keyOl(e);
    const cand = stkSorted.find((sp) => !usedStk.has(sp.id) && keyOl(sp) === ko);
    if (!cand) {
      finalUnmatched.push(e);
      continue;
    }
    usedStk.add(cand.id);
    const diffs = [];
    const stkDiffs = [];
    if (norm(cand.truck_type) !== norm(e.truck_type)) {
      diffs.push(`Truck Type (Lapangan: ${e.truck_type} vs Stockpile: ${cand.truck_type})`);
      stkDiffs.push(`Truck Type (Stockpile: ${cand.truck_type} vs Lapangan: ${e.truck_type})`);
    }
    if (normTruckNo(cand.truck_number) !== normTruckNo(e.truck_number)) {
      diffs.push(`Truck Number (Lapangan: ${e.truck_number} vs Stockpile: ${cand.truck_number})`);
      stkDiffs.push(`Truck Number (Stockpile: ${cand.truck_number} vs Lapangan: ${e.truck_number})`);
    }
    if (norm(cand.material) !== norm(e.material)) {
      diffs.push(`Material (Lapangan: ${e.material} vs Stockpile: ${cand.material})`);
      stkDiffs.push(`Material (Stockpile: ${cand.material} vs Lapangan: ${e.material})`);
    }
    if (norm(cand.destination) !== norm(e.destination)) {
      diffs.push(`Destination (Lapangan: ${e.destination} vs Stockpile: ${cand.destination})`);
      stkDiffs.push(`Destination (Stockpile: ${cand.destination} vs Lapangan: ${e.destination})`);
    }
    const lc = lapCntOl.get(ko) || 0;
    const sc = stkCntOl.get(ko) || 0;
    const loadNote =
      lc === sc
        ? `Load Oreline_ID sama (${lc} vs ${sc})`
        : `Load Oreline_ID beda (Lapangan ${lc} vs Stockpile ${sc})`;
    lapResultMap.set(e.id, {
      status: "MISMATCH",
      error_report: diffs.length ? `${loadNote}, beda pada: ${diffs.join("; ")}` : loadNote,
    });
    stkPairReasonMap.set(
      cand.id,
      stkDiffs.length ? `${loadNote}, beda pada: ${stkDiffs.join("; ")}` : loadNote
    );
  }

  // Pass 3: Kelebihan Load di Lapangan atau belum ada data Stockpile sama sekali
  for (const e of finalUnmatched) {
    const k7 = key7(e);
    const ko = keyOl(e);
    const lc7 = lapCnt7.get(k7) || 0;
    const sc7 = stkCnt7.get(k7) || 0;
    const lcOl = lapCntOl.get(ko) || 0;
    const scOl = stkCntOl.get(ko) || 0;
    let msg = "Tidak ada data stockpile dengan Date, Shift, Oreline_ID / Truck yang sama";
    if (sc7 > 0 && lc7 > sc7) {
      msg = `Selisih Load: Lapangan ${lc7} load vs Stockpile ${sc7} load (kelebihan ${lc7 - sc7} load di Lapangan)`;
    } else if (scOl > 0) {
      msg = `Selisih Load Oreline_ID: Lapangan ${lcOl} load vs Stockpile ${scOl} load (tidak ada pasangan Truck ${e.truck_type} ${e.truck_number} di Stockpile)`;
    }
    lapResultMap.set(e.id, { status: "MISMATCH", error_report: msg });
  }

  const lapanganRows = entriesList.map((row) => {
    const k7 = key7(row);
    const res = lapResultMap.get(row.id) || { status: "MISMATCH", error_report: "Data belum tervalidasi" };
    return {
      ...row,
      _source: "LAPANGAN",
      load_lap: lapCnt7.get(k7) || 0,
      load_stk: stkCnt7.get(k7) || 0,
      status: res.status,
      error_report: res.error_report,
    };
  });

  // Pass 4: Sisa Stockpile yang tidak punya pasangan di Lapangan (kelebihan load / hanya ada di Stockpile)
  const buildStkError = (sp) => {
    const k7 = key7(sp);
    const ko = keyOl(sp);
    const lc7 = lapCnt7.get(k7) || 0;
    const sc7 = stkCnt7.get(k7) || 0;
    const lcOl = lapCntOl.get(ko) || 0;
    const scOl = stkCntOl.get(ko) || 0;
    if (lc7 > 0 && sc7 > lc7) {
      return `Selisih Load: Stockpile ${sc7} load vs Lapangan ${lc7} load (kelebihan ${sc7 - lc7} load di Stockpile)`;
    }
    if (lcOl > 0) {
      return `Selisih Load Oreline_ID: Stockpile ${scOl} load vs Lapangan ${lcOl} load (Truck ${sp.truck_type} ${sp.truck_number} tidak ada di Lapangan)`;
    }
    return `Data ada di Stockpile (${sp.oreline_id}), belum ada input Lapangan yang sama`;
  };

  const surplusStockpileRows = stkSorted
    .filter((sp) => !usedStk.has(sp.id))
    .map((sp) => {
      const k7 = key7(sp);
      return {
        ...sp,
        _source: "STOCKPILE",
        load_lap: lapCnt7.get(k7) || 0,
        load_stk: stkCnt7.get(k7) || 0,
        status: "MISMATCH",
        error_report: buildStkError(sp),
      };
    });

  // Rekap per grup (Date, Shift, Oreline_ID, Truck Type) -> menampilkan Truck No & Load terpisah tanpa "vs"
  const keyGroup = (r) =>
    [norm(r.date), norm(normShift(r.shift)), olKey(r), norm(r.truck_type)].join("|");
  const groupMap = new Map();
  for (const r of entSorted) {
    const k = keyGroup(r);
    if (!groupMap.has(k)) groupMap.set(k, { sample: r, lap: [], stk: [] });
    groupMap.get(k).lap.push(r);
  }
  for (const r of stkSorted) {
    const k = keyGroup(r);
    if (!groupMap.has(k)) groupMap.set(k, { sample: r, lap: [], stk: [] });
    groupMap.get(k).stk.push(r);
  }

  const uniqSorted = (arr, fn) =>
    [...new Set(arr.map(fn).map((v) => s(v).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
      a.localeCompare(b)
    );

  const groupRows = [...groupMap.values()]
    .map(({ sample, lap, stk }) => {
      const loadLap = lap.length;
      const loadStk = stk.length;
      const trucksLapList = uniqSorted(lap, (r) => r.truck_number);
      const trucksStkList = uniqSorted(stk, (r) => r.truck_number);
      const matsLapList = uniqSorted(lap, (r) => r.material);
      const matsStkList = uniqSorted(stk, (r) => r.material);
      const destsLapList = uniqSorted(lap, (r) => r.destination);
      const destsStkList = uniqSorted(stk, (r) => r.destination);

      // Status MATCH hanya jika total load sama dan seluruh retase di grup lolos pencocokan 8 parameter
      const allLapMatched = lap.every((r) => lapResultMap.get(r.id)?.status === "MATCH");
      const allStkMatched = stk.every((r) => usedStk.has(r.id));
      const isMatch = loadLap === loadStk && allLapMatched && allStkMatched;

      let source = "BOTH";
      if (loadLap > 0 && loadStk === 0) source = "LAPANGAN";
      else if (loadLap === 0 && loadStk > 0) source = "STOCKPILE";

      // Susun keterangan error spesifik untuk setiap perbedaan (Truck No, Load per truck, Material, Destination)
      let errorReport = "";
      if (!isMatch) {
        if (loadLap > 0 && loadStk === 0) {
          errorReport = `Belum ada data Stockpile (Load Lap: ${loadLap}, Load Stk: 0)`;
        } else if (loadLap === 0 && loadStk > 0) {
          errorReport = `Belum ada data Lapangan (Load Lap: 0, Load Stk: ${loadStk})`;
        } else {
          const lapByTruck = new Map();
          for (const r of lap) {
            const tn = normTruckNo(r.truck_number);
            if (!lapByTruck.has(tn)) lapByTruck.set(tn, { label: r.truck_number, count: 0 });
            lapByTruck.get(tn).count += 1;
          }
          const stkByTruck = new Map();
          for (const r of stk) {
            const tn = normTruckNo(r.truck_number);
            if (!stkByTruck.has(tn)) stkByTruck.set(tn, { label: r.truck_number, count: 0 });
            stkByTruck.get(tn).count += 1;
          }

          const diffs = [];
          const onlyLapTrucks = [...lapByTruck.entries()].filter(([tn]) => !stkByTruck.has(tn)).map(([, v]) => v.label);
          const onlyStkTrucks = [...stkByTruck.entries()].filter(([tn]) => !lapByTruck.has(tn)).map(([, v]) => v.label);
          if (onlyLapTrucks.length) diffs.push(`Truck No hanya di Lapangan (${onlyLapTrucks.join(", ")})`);
          if (onlyStkTrucks.length) diffs.push(`Truck No hanya di Stockpile (${onlyStkTrucks.join(", ")})`);

          const diffLoadTrucks = [];
          for (const [tn, lv] of lapByTruck.entries()) {
            const sv = stkByTruck.get(tn);
            if (sv && lv.count !== sv.count) {
              diffLoadTrucks.push(`${lv.label} (Lap: ${lv.count}, Stk: ${sv.count})`);
            }
          }
          if (diffLoadTrucks.length) diffs.push(`Selisih load truck: ${diffLoadTrucks.join(", ")}`);

          const matLapStr = matsLapList.join(", ") || "-";
          const matStkStr = matsStkList.join(", ") || "-";
          if (norm(matLapStr) !== norm(matStkStr)) {
            diffs.push(`Material beda (Lap: ${matLapStr} vs Stk: ${matStkStr})`);
          }

          const destLapStr = destsLapList.join(", ") || "-";
          const destStkStr = destsStkList.join(", ") || "-";
          if (norm(destLapStr) !== norm(destStkStr)) {
            diffs.push(`Destination beda (Lap: ${destLapStr} vs Stk: ${destStkStr})`);
          }

          if (!diffs.length && loadLap !== loadStk) {
            diffs.push(`Total Load beda (Lap: ${loadLap}, Stk: ${loadStk})`);
          }
          if (!diffs.length) {
            const fallback = lap
              .map((r) => lapResultMap.get(r.id)?.error_report)
              .find((m) => m);
            diffs.push(fallback || "Kombinasi Truck No / Material / Destination tidak sama");
          }
          errorReport = diffs.join("; ");
        }
      }

      return {
        ...sample,
        _source: source,
        trucks_lap: trucksLapList.join(", ") || "-",
        trucks_stk: trucksStkList.join(", ") || "-",
        truck_number: [...new Set([...trucksLapList, ...trucksStkList])].join(", ") || "-",
        material_lap: matsLapList.join(", ") || "-",
        material_stk: matsStkList.join(", ") || "-",
        destination_lap: destsLapList.join(", ") || "-",
        destination_stk: destsStkList.join(", ") || "-",
        load_lap: loadLap,
        load_stk: loadStk,
        status: isMatch ? "MATCH" : "MISMATCH",
        error_report: errorReport,
      };
    })
    .sort(
      (a, b) =>
        s(b.date).localeCompare(s(a.date)) ||
        s(a.shift).localeCompare(s(b.shift)) ||
        s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
        s(a.truck_type).localeCompare(s(b.truck_type))
    );

  return { lapanganRows, surplusStockpileRows, groupRows };
}

async function runValidasiTahap1() {
  const body = document.getElementById("v1-table-body");
  if (body) {
    body.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-muted italic">Menjalankan validasi ke server...</td></tr>`;
  }

  try {
    const res = await fetch("/api/validate", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    const ok = await loadDataFromServer();
    if (!ok) {
      throw new Error(syncState.lastError || "Data gagal dimuat ulang setelah validasi");
    }

    renderValidasi1Page();
  } catch (err) {
    console.error("Gagal validasi tahap 1:", err);
    if (body) {
      body.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-red italic">Gagal validasi: ${esc(err.message)}</td></tr>`;
    }
  }
}

function getStage1Reconciled() {
  const monthFilter = document.getElementById("global-month")?.value || "ALL";
  const pitFilter = document.getElementById("global-pit")?.value || "ALL";
  const reconciled = reconcileStage1(masterDataLapangan, masterDataStockpile);

  const matchesGlobal = (item) => {
    const d = s(item.date);
    const matchMonth = monthFilter === "ALL" || d.startsWith(monthFilter);
    const matchPit = pitFilter === "ALL" || s(item.pit).toUpperCase() === pitFilter;
    return matchMonth && matchPit;
  };

  return {
    lapanganRows: reconciled.lapanganRows.filter(matchesGlobal),
    surplusStockpileRows: reconciled.surplusStockpileRows.filter(matchesGlobal),
    groupRows: reconciled.groupRows.filter(matchesGlobal),
  };
}

function getValidatedLapanganRows() {
  return getStage1Reconciled().lapanganRows;
}

function getValidasi1Rows() {
  const { lapanganRows, surplusStockpileRows } = getStage1Reconciled();
  return [...lapanganRows, ...surplusStockpileRows];
}

function getValidasi1Groups() {
  return getStage1Reconciled().groupRows;
}

function setValidasi1Filter(status) {
  v1StatusFilter = status;
  renderValidasi1Page();
}

function setValidasi1View(mode) {
  v1ViewMode = mode === "detail" ? "detail" : "rekap";
  const btnRekap = document.getElementById("v1-mode-rekap");
  const btnDetail = document.getElementById("v1-mode-detail");
  if (btnRekap) btnRekap.classList.toggle("active", v1ViewMode === "rekap");
  if (btnDetail) btnDetail.classList.toggle("active", v1ViewMode === "detail");
  renderValidasi1Page();
}

function renderValidasi1Page() {
  const head = document.getElementById("v1-table-head");
  const body = document.getElementById("v1-table-body");
  if (!body) return;

  const isDetail = v1ViewMode === "detail";
  const colCount = isDetail ? 12 : 13;

  if (head) {
    if (isDetail) {
      head.innerHTML = `<tr>
        <th class="py-3.5 px-3">Date &amp; Shift</th>
        <th class="py-3.5 px-3">Oreline_ID</th>
        <th class="py-3.5 px-3 text-center">Pit</th>
        <th class="py-3.5 px-3">Truck Type &amp; No</th>
        <th class="py-3.5 px-3">Material</th>
        <th class="py-3.5 px-3">Destination</th>
        <th class="py-3.5 px-3 text-center">Time</th>
        <th class="py-3.5 px-3 text-center">Load Lap</th>
        <th class="py-3.5 px-3 text-center">Load Stk</th>
        <th class="py-3.5 px-3 text-center">Status Validasi</th>
        <th class="py-3.5 px-3 text-red font-bold">Error Report</th>
        <th class="py-3.5 px-3 text-center">Aksi</th>
      </tr>`;
    } else {
      head.innerHTML = `<tr>
        <th class="py-3.5 px-3">Date &amp; Shift</th>
        <th class="py-3.5 px-3">Oreline_ID</th>
        <th class="py-3.5 px-3 text-center">Pit</th>
        <th class="py-3.5 px-3">Truck Type</th>
        <th class="py-3.5 px-3">Truck No (Lap)</th>
        <th class="py-3.5 px-3">Truck No (Stk)</th>
        <th class="py-3.5 px-3">Material</th>
        <th class="py-3.5 px-3">Destination</th>
        <th class="py-3.5 px-3 text-center">Load Lap</th>
        <th class="py-3.5 px-3 text-center">Load Stk</th>
        <th class="py-3.5 px-3 text-center">Status Validasi</th>
        <th class="py-3.5 px-3 text-red font-bold">Error Report</th>
        <th class="py-3.5 px-3 text-center">Aksi</th>
      </tr>`;
    }
  }

  if (!syncState.loaded) {
    body.innerHTML = `<tr><td colspan="${colCount}" class="py-8 text-center text-red italic">Data belum masuk dari server: ${esc(syncState.lastError || "Koneksi terputus")}</td></tr>`;
    return;
  }

  const { lapanganRows, surplusStockpileRows, groupRows } = getStage1Reconciled();
  const detailRows = [...lapanganRows, ...surplusStockpileRows];

  const cntRekap = document.getElementById("cnt-v1-rekap");
  const cntDetail = document.getElementById("cnt-v1-detail");
  if (cntRekap) cntRekap.innerText = groupRows.length;
  if (cntDetail) cntDetail.innerText = detailRows.length;

  const baseRows = isDetail ? detailRows : groupRows;
  const filtered4 = populateAndApply4Filters(baseRows, {
    year: "v1-filter-year",
    month: "v1-filter-month",
    date: "v1-filter-date",
    oreline: "v1-filter-oreline",
    shift: "v1-filter-shift",
    truckType: "v1-filter-truck-type",
  });

  const search = norm(document.getElementById("v1-search")?.value);
  const allRows = !search
    ? filtered4
    : filtered4.filter(
        (r) =>
          norm(r.oreline_id).includes(search) ||
          norm(r.pit).includes(search) ||
          norm(r.truck_type).includes(search) ||
          norm(r.truck_number).includes(search) ||
          norm(r.trucks_lap).includes(search) ||
          norm(r.trucks_stk).includes(search) ||
          norm(r.material).includes(search) ||
          norm(r.destination).includes(search) ||
          norm(r.error_report).includes(search)
      );

  const mismatchRows = allRows.filter((r) => r.status === "MISMATCH");
  const matchRows = allRows.filter((r) => r.status === "MATCH");
  const globalMismatchCount = baseRows.filter((r) => r.status === "MISMATCH").length;

  const elTotal = document.getElementById("v1-kpi-total");
  const elMismatch = document.getElementById("v1-kpi-mismatch");
  const elMatch = document.getElementById("v1-kpi-match");
  const elBadge = document.getElementById("badge-v1-mismatch");

  if (elTotal) elTotal.innerText = allRows.length;
  if (elMismatch) elMismatch.innerText = mismatchRows.length;
  if (elMatch) elMatch.innerText = matchRows.length;
  if (elBadge) elBadge.innerText = globalMismatchCount;

  ["all", "mismatch", "match"].forEach((k) => {
    const card = document.getElementById("kpi-card-" + k);
    if (!card) return;
    const active =
      (k === "all" && v1StatusFilter === "ALL") ||
      (k === "mismatch" && v1StatusFilter === "MISMATCH") ||
      (k === "match" && v1StatusFilter === "MATCH");
    // [UPDATE] Sorot kartu KPI aktif dengan warna aksen corporate
    card.style.outline = active ? "2px solid var(--ac, #d9531e)" : "none";
  });

  const rowsToRender =
    v1StatusFilter === "MISMATCH"
      ? mismatchRows
      : v1StatusFilter === "MATCH"
      ? matchRows
      : allRows;

  if (!rowsToRender.length) {
    const label =
      v1StatusFilter === "MISMATCH"
        ? "data MISMATCH"
        : v1StatusFilter === "MATCH"
        ? "data MATCH"
        : "data validasi";
    body.innerHTML = `<tr><td colspan="${colCount}" class="py-8 text-center text-muted italic">Tidak ada ${label} pada filter saat ini.</td></tr>`;
    return;
  }

  body.innerHTML = rowsToRender
    .map((r) => {
      const isMismatch = r.status === "MISMATCH";
      const isMatch = r.status === "MATCH";
      const badgeHtml = isMismatch
        ? `<span class="badge-red">MISMATCH</span>`
        : isMatch
        ? `<span class="badge-emerald">MATCH</span>`
        : `<span class="badge">${esc(r.status)}</span>`;
      const sourceBadge =
        r._source === "STOCKPILE"
          ? `<div><span class="badge-amber">STOCKPILE</span></div>`
          : "";
      const timeHtml = r.is_late
        ? `<div class="font-mono">${esc(r.time || "-")}</div><div><span class="badge-amber">LATE</span></div>`
        : `<span class="font-mono">${esc(r.time || "-")}</span>`;
      const loadSame = Number(r.load_lap) === Number(r.load_stk);
      const loadCls = loadSame ? "badge-emerald" : "badge-red";
      const loadLapHtml = `<span class="${loadCls}">${Number(r.load_lap || 0)}</span>`;
      const loadStkHtml = `<span class="${loadCls}">${Number(r.load_stk || 0)}</span>`;

      if (isDetail) {
        return `
          <tr>
            <td class="py-3 px-3 font-mono">
              <div>${esc(r.date)} • ${esc(r.shift)}</div>
              ${sourceBadge}
            </td>
            <td class="py-3 px-3 font-bold text-orange">${esc(r.oreline_id)}</td>
            <td class="py-3 px-3 text-center font-mono font-bold">${esc(r.pit)}</td>
            <td class="py-3 px-3">
              <div>${esc(r.truck_type)}</div>
              <div class="font-mono text-xs">${esc(r.truck_number)}</div>
            </td>
            <td class="py-3 px-3">${esc(r.material)}</td>
            <td class="py-3 px-3">${esc(r.destination)}</td>
            <td class="py-3 px-3 text-center">${timeHtml}</td>
            <td class="py-3 px-3 text-center font-mono">${loadLapHtml}</td>
            <td class="py-3 px-3 text-center font-mono">${loadStkHtml}</td>
            <td class="py-3 px-3 text-center">${badgeHtml}</td>
            <td class="py-3 px-3 text-red text-xs">${isMismatch ? esc(r.error_report) : "-"}</td>
            <td class="py-3 px-3 text-center">
              <button type="button" onclick="runValidasiTahap1()" class="btn-outline text-xs">Validasi Ulang</button>
            </td>
          </tr>
        `;
      }

      const matDisplay =
        norm(r.material_lap) === norm(r.material_stk)
          ? esc(r.material_lap)
          : `<div>Lap: ${esc(r.material_lap)}</div><div class="text-muted">Stk: ${esc(r.material_stk)}</div>`;
      const destDisplay =
        norm(r.destination_lap) === norm(r.destination_stk)
          ? esc(r.destination_lap)
          : `<div>Lap: ${esc(r.destination_lap)}</div><div class="text-muted">Stk: ${esc(r.destination_stk)}</div>`;

      return `
        <tr>
          <td class="py-3 px-3 font-mono">
            <div>${esc(r.date)} • ${esc(r.shift)}</div>
            ${sourceBadge}
          </td>
          <td class="py-3 px-3 font-bold text-orange">${esc(r.oreline_id)}</td>
          <td class="py-3 px-3 text-center font-mono font-bold">${esc(r.pit)}</td>
          <td class="py-3 px-3 font-mono font-bold">${esc(r.truck_type)}</td>
          <td class="py-3 px-3 font-mono text-xs" style="white-space:normal;min-width:140px;">${esc(r.trucks_lap)}</td>
          <td class="py-3 px-3 font-mono text-xs" style="white-space:normal;min-width:140px;">${esc(r.trucks_stk)}</td>
          <td class="py-3 px-3">${matDisplay}</td>
          <td class="py-3 px-3">${destDisplay}</td>
          <td class="py-3 px-3 text-center font-mono">${loadLapHtml}</td>
          <td class="py-3 px-3 text-center font-mono">${loadStkHtml}</td>
          <td class="py-3 px-3 text-center">${badgeHtml}</td>
          <td class="py-3 px-3 text-red text-xs" style="white-space:normal;min-width:180px;">${isMismatch ? esc(r.error_report) : "-"}</td>
          <td class="py-3 px-3 text-center">
            <button type="button" onclick="runValidasiTahap1()" class="btn-outline text-xs">Validasi Ulang</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function closeCorrectionModal() {
  document.getElementById("correction-modal").classList.remove("flex");
}
