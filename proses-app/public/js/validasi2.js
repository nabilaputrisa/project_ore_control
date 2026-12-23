// ============================================================================
// [BARU] js/validasi2.js — Tahap 3: Validasi Tahap 2 (ROMPAD vs Timbangan & LGSP/RIM)
// Memuat fungsi baca CSV 4 kolom (+ Netto) dengan loop if-not-empty / if-empty break,
// preview merge per tanggal, simpan ke server, dan render tabel ROMPAD + LGSP/RIM.
// ============================================================================

// Validasi Tahap 2: Pengelompokan (Date, Shift, Oreline_ID, Truck Type) & Validasi 5 Parameter (Date, Shift, Truck Type, Truck Number, Load)
function reconcileStage2(entriesList, stockpileList, weighbridgeList) {
  const validAll = reconcileStage1(entriesList, stockpileList).lapanganRows.filter((r) => r.status === "MATCH");
  const rompadRaw = validAll.filter((r) => !isDirectLgspOrRim(r.destination));
  const lgspRaw = validAll.filter((r) => isDirectLgspOrRim(r.destination));

  // [UPDATE] Kunci pencocokan Validasi 2 dipisah per Project (RR / HR / RR UG) + resolveTruckType (master truk DB)
  const olKey = (r) => norm(r.oreline_raw_id || r.oreline_id);
  const projOf = (v) => normProjectCode(v) || s(v).trim().toUpperCase() || "RR";
  const key5Of = (project, date, shift, truckType, truckNo) =>
    [norm(projOf(project)), norm(date), norm(normShift(shift)), norm(resolveTruckType(truckType, truckNo)), normTruckNo(truckNo)].join("|");

  // Kelompokkan ROMPAD berdasarkan (Date, Shift, Oreline_ID, Truck Type)
  const rompadGroupMap = new Map();
  for (const r of rompadRaw) {
    const proj = projOf(r.pit);
    const sh = normShift(r.shift) || "-";
    const tt = resolveTruckType(r.truck_type, r.truck_number) || "-";
    const k = [norm(r.date), norm(sh), olKey(r), norm(tt)].join("|");
    if (!rompadGroupMap.has(k)) {
      rompadGroupMap.set(k, {
        date: r.date,
        shift: sh,
        oreline_id: r.oreline_id,
        oreline_raw_id: r.oreline_raw_id,
        pit: proj,
        project: proj,
        truck_type: tt,
        raw_truck_types: new Set(),
        destinations: new Set(),
        truckSlots: new Map(),
        load_internal: 0,
        ton_internal: 0,
        first_id: Number(r.id || 0),
      });
    }
    const g = rompadGroupMap.get(k);
    g.raw_truck_types.add(s(r.truck_type).trim());
    g.destinations.add(s(r.destination).trim());
    g.load_internal += 1;
    g.ton_internal += Number(r.tonase || 0);

    const tnKey = normTruckNo(r.truck_number);
    if (!g.truckSlots.has(tnKey)) {
      g.truckSlots.set(tnKey, {
        display: s(r.truck_number).trim() || "-",
        tnKey,
        count: 0,
        ton_internal: 0,
        wb_count: 0,
        wb_ton: 0,
        wb_netto_kg: 0,
        wb_mud_count: 0,
        wb_mud_netto_kg: 0,
        wb_ore_count: 0,
        wb_ore_netto_kg: 0,
      });
    }
    const slot = g.truckSlots.get(tnKey);
    slot.count += 1;
    slot.ton_internal += Number(r.tonase || 0);
  }

  const wbByKey5 = new Map();
  const wbSorted = [...weighbridgeList].sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
  for (const w of wbSorted) {
    const k5 = key5Of(w.project, w.date, w.shift, w.truck_type, w.truck_number);
    if (!wbByKey5.has(k5)) wbByKey5.set(k5, []);
    wbByKey5.get(k5).push(w);
  }

  const allRompadGroups = [...rompadGroupMap.values()].sort(
    (a, b) =>
      s(a.date).localeCompare(s(b.date)) ||
      s(a.shift).localeCompare(s(b.shift)) ||
      s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
      a.first_id - b.first_id
  );

  // Alokasikan baris weighbridge 1-to-1 per (Project, Date, Shift, Truck Type, Truck Number)
  const slotsByKey5 = new Map();
  for (const g of allRompadGroups) {
    for (const slot of g.truckSlots.values()) {
      const k5 = key5Of(g.project, g.date, g.shift, g.truck_type, slot.display);
      if (!slotsByKey5.has(k5)) slotsByKey5.set(k5, []);
      slotsByKey5.get(k5).push(slot);
    }
  }

  for (const [k5, slots] of slotsByKey5.entries()) {
    const wbList = wbByKey5.get(k5) || [];
    let offset = 0;
    slots.forEach((slot, idx) => {
      const isLast = idx === slots.length - 1;
      const slice = isLast ? wbList.slice(offset) : wbList.slice(offset, offset + slot.count);
      offset += slice.length;
      slot.wb_count = slice.length;
      slot.wb_ton = slice.reduce((acc, w) => acc + Number(w.tonase || 0), 0);
      slot.wb_netto_kg = slice.reduce(
        (acc, w) => acc + (w.netto_kg != null && !Number.isNaN(Number(w.netto_kg)) ? Number(w.netto_kg) : Number(w.tonase || 0) * 1000),
        0
      );
      let mudCnt = 0, mudKg = 0, oreCnt = 0, oreKg = 0;
      for (const w of slice) {
        const kg = w.netto_kg != null && !Number.isNaN(Number(w.netto_kg)) ? Number(w.netto_kg) : Number(w.tonase || 0) * 1000;
        if (isMudRemark(w.remarks)) {
          mudCnt += 1;
          mudKg += kg;
        } else {
          oreCnt += 1;
          oreKg += kg;
        }
      }
      slot.wb_mud_count = mudCnt;
      slot.wb_mud_netto_kg = mudKg;
      slot.wb_ore_count = oreCnt;
      slot.wb_ore_netto_kg = oreKg;
    });
  }

  // [UPDATE] Catat (Project, Tanggal) yang sudah memiliki data CSV timbangan agar Pit lain tetap netral (MENUNGGU CSV)
  const wbProjectDates = new Set(
    weighbridgeList
      .filter((w) => norm(w.date))
      .map((w) => `${norm(projOf(w.project))}|${norm(w.date)}`)
  );

  // Evaluasi status MATCH / MISMATCH / WAITING per grup Oreline_ID berdasarkan kelengkapan truck & kecocokan load
  for (const g of allRompadGroups) {
    const slots = [...g.truckSlots.values()].sort((a, b) => a.display.localeCompare(b.display));
    const trucksInt = slots.map((sl) => sl.display);
    const trucksWb = slots.filter((sl) => sl.wb_count > 0).map((sl) => sl.display);
    const missingTrucks = slots.filter((sl) => sl.wb_count === 0).map((sl) => sl.display);
    const diffTrucks = slots.filter((sl) => sl.wb_count > 0 && sl.wb_count !== sl.count);

    g.trucks_internal = trucksInt.join(", ") || "-";
    g.trucks_wb = trucksWb.join(", ") || "-";
    g.load_wb = slots.reduce((acc, sl) => acc + sl.wb_count, 0);
    g.ton_wb = slots.reduce((acc, sl) => acc + sl.wb_ton, 0);
    g.wb_netto_kg = slots.reduce((acc, sl) => acc + sl.wb_netto_kg, 0);
    g.wb_mud_count = slots.reduce((acc, sl) => acc + sl.wb_mud_count, 0);
    g.wb_mud_netto_kg = slots.reduce((acc, sl) => acc + sl.wb_mud_netto_kg, 0);
    g.wb_ore_count = slots.reduce((acc, sl) => acc + sl.wb_ore_count, 0);
    g.wb_ore_netto_kg = slots.reduce((acc, sl) => acc + sl.wb_ore_netto_kg, 0);
    g.has_mud = g.project === "RR UG" && g.wb_mud_count > 0;
    g.has_wb = g.load_wb > 0;
    g.has_wb_date = wbProjectDates.has(`${norm(g.project)}|${norm(g.date)}`);
    g.truck_type_raw = [...g.raw_truck_types].filter(Boolean).join(", ");
    g.destination = [...g.destinations].filter(Boolean).join(", ") || "-";

    const isMatch = missingTrucks.length === 0 && diffTrucks.length === 0 && g.load_internal === g.load_wb;

    if (!g.has_wb_date) {
      g.status = "WAITING";
      g.error_report = "Menunggu impor CSV timbangan untuk tanggal ini";
    } else if (isMatch) {
      g.status = "MATCH";
      g.error_report = "";
    } else if (g.load_wb === 0) {
      g.status = "MISMATCH";
      g.error_report = `Belum ada data timbangan untuk truck ${g.trucks_internal}`;
    } else {
      g.status = "MISMATCH";
      const notes = [];
      if (missingTrucks.length) notes.push(`Tidak ada di timbangan: ${missingTrucks.join(", ")}`);
      if (diffTrucks.length) {
        notes.push(`Selisih load: ${diffTrucks.map((sl) => `${sl.display} (Int: ${sl.count}, WB: ${sl.wb_count})`).join(", ")}`);
      }
      g.error_report = notes.join("; ") || `Selisih Load (Int: ${g.load_internal}, WB: ${g.load_wb})`;
    }
  }

  // Kelompokkan LGSP (gabungan RR/HR/UG) & RIM berdasarkan (Scope, Date, Shift, Oreline_ID, Truck Type)
  const lgspGroupMap = new Map();
  for (const r of lgspRaw) {
    const sh = normShift(r.shift) || "-";
    const tt = resolveTruckType(r.truck_type, r.truck_number) || "-";
    const scope = resolveLgspRimScope(r.destination) || "LGSP";
    const k = [norm(scope), norm(r.date), norm(sh), olKey(r), norm(tt)].join("|");
    if (!lgspGroupMap.has(k)) {
      lgspGroupMap.set(k, {
        date: r.date,
        shift: sh,
        oreline_id: r.oreline_id,
        pit: r.pit,
        scope,
        truck_type: tt,
        raw_truck_types: new Set(),
        trucks: new Set(),
        destinations: new Set(),
        load: 0,
        tonase: 0,
      });
    }
    const g = lgspGroupMap.get(k);
    g.raw_truck_types.add(s(r.truck_type).trim());
    if (s(r.truck_number).trim() && s(r.truck_number).trim() !== "-") {
      g.trucks.add(s(r.truck_number).trim());
    }
    if (s(r.destination).trim() && s(r.destination).trim() !== "-") {
      g.destinations.add(s(r.destination).trim());
    }
    g.load += 1;
    g.tonase += Number(r.tonase || 0);
  }
  const allLgspGroups = [...lgspGroupMap.values()].map((g) => ({
    ...g,
    truck_type_raw: [...g.raw_truck_types].filter(Boolean).join(", "),
    truck_number: [...g.trucks].sort((a, b) => a.localeCompare(b)).join(", ") || "-",
    destination: [...g.destinations].sort((a, b) => a.localeCompare(b)).join(", ") || "-",
  }));

  const sortDesc = (a, b) =>
    s(b.date).localeCompare(s(a.date)) ||
    s(a.shift).localeCompare(s(b.shift)) ||
    s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
    s(a.truck_type).localeCompare(s(b.truck_type));

  allRompadGroups.sort(sortDesc);
  allLgspGroups.sort(sortDesc);
  return { rompadGroups: allRompadGroups, lgspGroups: allLgspGroups };
}

// Terapkan filter global (Bulan & Pit) pada hasil pengelompokan Validasi Tahap 2
function getStage2Reconciled() {
  const monthFilter = document.getElementById("global-month")?.value || "ALL";
  const pitFilter = document.getElementById("global-pit")?.value || "ALL";
  const { rompadGroups, lgspGroups } = reconcileStage2(
    masterDataLapangan,
    masterDataStockpile,
    masterDataWeighbridge
  );
  const matchesFilter = (g) => {
    const matchMonth = monthFilter === "ALL" || s(g.date).startsWith(monthFilter);
    const matchPit = pitFilter === "ALL" || s(g.pit).toUpperCase() === pitFilter;
    return matchMonth && matchPit;
  };
  return {
    rompadGroups: rompadGroups.filter(matchesFilter),
    lgspGroups: lgspGroups.filter(matchesFilter),
  };
}

function switchV2LgspTab(tab) {
  currentV2LgspTab = tab === "rim" ? "rim" : "lgsp";
  renderValidasi2AndSubpages();
}

function renderValidasi2AndSubpages() {
  const rompadBody = document.getElementById("v2-rompad-tbody");
  const lgspBody = document.getElementById("v2-lgsp-tbody");
  const badgeV2 = document.getElementById("badge-v2-mismatch");
  const masterTonEl = document.getElementById("sidebar-master-ton");
  const sumRompadEl = document.getElementById("v2-sum-rompad-count");
  const sumLgspEl = document.getElementById("v2-sum-lgsp-count");
  const badgeRompadEl = document.getElementById("badge-rompad-count");
  const badgeLgspEl = document.getElementById("badge-lgsp-count");
  const wbStatusEl = document.getElementById("wb-upload-status");

  if (wbStatusEl && !wbStatusEl.dataset.customMsg) {
    const wbDateCount = new Set(masterDataWeighbridge.map((r) => s(r.date).trim()).filter(Boolean)).size;
    wbStatusEl.textContent = `Data Timbangan tersimpan: ${masterDataWeighbridge.length} baris (${wbDateCount} tanggal).`;
  }

  const { rompadGroups: allRompadGroups, lgspGroups: allLgspGroups } = getStage2Reconciled();

  if (sumRompadEl) sumRompadEl.innerText = allRompadGroups.length;
  if (sumLgspEl) sumLgspEl.innerText = allLgspGroups.length;
  if (badgeRompadEl) badgeRompadEl.innerText = allRompadGroups.length;
  if (badgeLgspEl) badgeLgspEl.innerText = allLgspGroups.length;

  // [BARU] Auto-fokus date picker ke tanggal CSV yang baru di-upload (klik tombol × pada filter Tanggal untuk melihat semua tanggal)
  let focusedCsvDate = null;
  if (pendingRompadDateFocus) {
    focusedCsvDate = pendingRompadDateFocus;
    const yearSel = document.getElementById("v2-rompad-filter-year");
    const monthSel = document.getElementById("v2-rompad-filter-month");
    const dateInput = document.getElementById("v2-rompad-filter-date");
    if (yearSel) yearSel.value = "ALL";
    if (monthSel) monthSel.value = "ALL";
    if (dateInput) dateInput.value = focusedCsvDate;
    pendingRompadDateFocus = null;
  }

  const rompadGroups = populateAndApply4Filters(allRompadGroups, {
    year: "v2-rompad-filter-year",
    month: "v2-rompad-filter-month",
    date: "v2-rompad-filter-date",
    oreline: "v2-rompad-filter-oreline",
    shift: "v2-rompad-filter-shift",
    truckType: "v2-rompad-filter-truck-type",
  });

  if (focusedCsvDate && /^\d{4}-\d{2}-\d{2}$/.test(focusedCsvDate)) {
    const yearSel = document.getElementById("v2-rompad-filter-year");
    const monthSel = document.getElementById("v2-rompad-filter-month");
    if (yearSel && [...yearSel.options].some((o) => o.value === focusedCsvDate.slice(0, 4))) {
      yearSel.value = focusedCsvDate.slice(0, 4);
    }
    if (monthSel && [...monthSel.options].some((o) => o.value === focusedCsvDate.slice(5, 7))) {
      monthSel.value = focusedCsvDate.slice(5, 7);
    }
    syncDateInputBounds("v2-rompad-filter");
  }

  // Pisahkan Halaman LGSP & RIM menjadi 2 tab utama: LGSP (gabungan LGSP RR/HR/UG) dan RIM
  const v2LgspOnly = allLgspGroups.filter((g) => g.scope !== "RIM");
  const v2RimOnly = allLgspGroups.filter((g) => g.scope === "RIM");

  const elCntV2Lgsp = document.getElementById("cnt-v2-lgsp-main");
  const elCntV2Rim = document.getElementById("cnt-v2-rim-main");
  if (elCntV2Lgsp) elCntV2Lgsp.innerText = v2LgspOnly.length;
  if (elCntV2Rim) elCntV2Rim.innerText = v2RimOnly.length;

  document.getElementById("v2-lgsp-tab-lgsp")?.classList.toggle("active", currentV2LgspTab === "lgsp");
  document.getElementById("v2-lgsp-tab-rim")?.classList.toggle("active", currentV2LgspTab === "rim");

  const v2LgspScoped = currentV2LgspTab === "rim" ? v2RimOnly : v2LgspOnly;

  const lgspGroups = populateAndApply4Filters(v2LgspScoped, {
    year: "v2-lgsp-filter-year",
    month: "v2-lgsp-filter-month",
    date: "v2-lgsp-filter-date",
    oreline: "v2-lgsp-filter-oreline",
    shift: "v2-lgsp-filter-shift",
    truckType: "v2-lgsp-filter-truck-type",
  });

  const totalValidTon =
    allRompadGroups
      .filter((g) => !g.is_wb_only)
      .reduce((acc, g) => acc + (g.has_wb ? Number(g.ton_wb || 0) : Number(g.ton_internal || 0)), 0) +
    allLgspGroups.reduce((acc, g) => acc + Number(g.tonase || 0), 0);

  if (rompadBody) {
    if (!rompadGroups.length) {
      rompadBody.innerHTML = `<tr><td colspan="10" class="py-6 text-center text-muted italic">Belum ada data destinasi selain LGSP/RIM untuk filter ini.</td></tr>`;
    } else {
      rompadBody.innerHTML = rompadGroups
        .map((g) => {
          const isMatch = g.status === "MATCH";
          const isWaiting = g.status === "WAITING";

          const ttHint =
            g.truck_type_raw && norm(g.truck_type_raw) !== norm(g.truck_type)
              ? ` <span class="text-muted">(${esc(g.truck_type_raw)})</span>`
              : "";
          // [UPDATE] Status netral MENUNGGU CSV untuk tanggal tanpa CSV; MATCH & MISMATCH tetap tampil dengan keterangan lengkap
          const loadCls = isMatch ? "badge-emerald" : isWaiting ? "badge" : "badge-red";
          const loadIntHtml = `<span class="${loadCls}">${g.load_internal}</span>`;
          const loadWbHtml = `<span class="${loadCls}">${isWaiting ? "-" : g.load_wb}</span>`;
          const statusBadge = isMatch
            ? `<span class="badge-emerald">MATCH</span>`
            : isWaiting
            ? `<span class="badge">MENUNGGU CSV</span>`
            : `<span class="badge-red">MISMATCH</span>`;
          const noteCls = isWaiting ? "text-muted" : "text-red";
          const projBadgeCls = g.project === "RR UG" ? "badge-emerald" : "badge-orange";
          const mudTagHtml = g.has_mud
            ? `<div class="mt-1"><span class="badge-amber">${g.wb_ore_count > 0 ? "ORE &amp; MUD" : "MUD"}</span></div>`
            : "";

          return `
            <tr>
              <td class="p-2.5 font-mono">${esc(g.date)} • ${esc(g.shift)}</td>
              <td class="p-2.5 text-center"><span class="${projBadgeCls}">${esc(g.project || g.pit || "-")}</span>${mudTagHtml}</td>
              <td class="p-2.5">
                <div class="font-bold text-orange">${esc(g.oreline_id)}</div>
                <div class="text-muted">${esc(g.destination)}</div>
              </td>
              <td class="p-2.5 font-mono font-bold">${esc(g.truck_type)}${ttHint}</td>
              <td class="p-2.5 font-mono" style="white-space:normal;min-width:140px;">${esc(g.trucks_internal)}</td>
              <td class="p-2.5 font-mono" style="white-space:normal;min-width:140px;">${esc(g.trucks_wb)}</td>
              <td class="p-2.5 text-center font-mono">${loadIntHtml}</td>
              <td class="p-2.5 text-center font-mono">${loadWbHtml}</td>
              <td class="p-2.5 text-center">${statusBadge}</td>
              <td class="p-2.5 ${noteCls}" style="white-space:normal;min-width:170px;">${isMatch ? "-" : esc(g.error_report)}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

  if (lgspBody) {
    if (!lgspGroups.length) {
      const emptyLabel = currentV2LgspTab === "rim" ? "RIM" : "LGSP";
      lgspBody.innerHTML = `<tr><td colspan="8" class="py-6 text-center text-muted italic">Belum ada data destinasi ${esc(emptyLabel)} untuk filter ini.</td></tr>`;
    } else {
      lgspBody.innerHTML = lgspGroups
        .map((g) => {
          const tonVal = Number(g.tonase || 0);
          const ttHint =
            g.truck_type_raw && norm(g.truck_type_raw) !== norm(g.truck_type)
              ? ` <span class="text-muted">(${esc(g.truck_type_raw)})</span>`
              : "";
          return `
            <tr>
              <td class="p-2.5 font-mono">${esc(g.date)} • ${esc(g.shift)}</td>
              <td class="p-2.5 font-bold text-orange">${esc(g.oreline_id)}</td>
              <td class="p-2.5 font-mono font-bold">${esc(g.truck_type)}${ttHint}</td>
              <td class="p-2.5 font-mono" style="white-space:normal;min-width:140px;">${esc(g.truck_number)}</td>
              <td class="p-2.5 font-mono font-semibold text-emerald">${esc(g.destination)}</td>
              <td class="p-2.5 text-center font-mono"><span class="badge-emerald">${g.load}</span></td>
              <td class="p-2.5 text-right font-mono">${tonVal.toFixed(1)} T</td>
              <td class="p-2.5 text-center"><span class="badge-emerald">DIRECT (NO VALIDASI)</span></td>
            </tr>
          `;
        })
        .join("");
    }
  }

  if (badgeV2) badgeV2.innerText = allRompadGroups.filter((g) => g.status === "MISMATCH").length;
  if (masterTonEl) masterTonEl.innerText = `${totalValidTon.toFixed(1)} Ton`;
}

const WB_NORM = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const WB_ALIAS = {
  entry_date: ["date", "tanggal", "tgl", "tgltimbang", "tanggaltimbang", "datetime", "datein", "dateout", "entrydate"],
  shift: ["shift", "sh"],
  truck_type: ["class", "trucktype", "jenistruck", "jenistruk", "tipetruck", "tipetruk", "type", "tipe", "jenis", "classunit", "unittype", "vehicletype"],
  truck_no: ["trucknumber", "trucknomor", "nomortruk", "notruk", "truckno", "nopol", "nopolisi", "unit", "nounit", "unitno", "nolambung", "lambung", "truckid", "nodt", "dt", "vehicle", "equipment"],
  netto_kg: ["netto", "net", "nettokg", "nettoorekg", "beratnetto", "netweight", "beratbersih", "berat", "tonase", "wmt", "kg"],
  remarks: ["remarks", "remark", "keterangan", "ket", "note", "notes"],
};
const WB_MONTHS = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", mei: "05", jun: "06",
  jul: "07", aug: "08", agu: "08", sep: "09", oct: "10", okt: "10", nov: "11", dec: "12", des: "12",
};

function wbPad(n) {
  return String(n).padStart(2, "0");
}

function wbFormatValidDate(year, month, day) {
  const y = Number(year), m = Number(month), d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) return null;
  return `${y}-${wbPad(m)}-${wbPad(d)}`;
}

function wbToDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? wbFormatValidDate(d.y, d.m, d.d) : null;
  }
  if (v instanceof Date && !isNaN(v)) {
    return wbFormatValidDate(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  const str = String(v).trim();
  let m;
  if ((m = str.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:\b|[T\s])/))) {
    return wbFormatValidDate(m[1], m[2], m[3]);
  }
  if ((m = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:\b|[T\s])/))) {
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    const p1 = Number(m[1]), p2 = Number(m[2]);
    return p2 > 12 && p1 <= 12 ? wbFormatValidDate(yr, p1, p2) : wbFormatValidDate(yr, p2, p1);
  }
  if ((m = str.match(/^(\d{1,2})[\/\-\s]([a-zA-Z]{3,})[\/\-\s](\d{2,4})(?:\b|[T\s])/))) {
    const mon = WB_MONTHS[m[2].slice(0, 3).toLowerCase()];
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mon) return wbFormatValidDate(yr, mon, m[1]);
  }
  if ((m = str.match(/^([a-zA-Z]{3,})\s+(\d{1,2}),?\s+(\d{2,4})(?:\b|[T\s])/))) {
    const mon = WB_MONTHS[m[1].slice(0, 3).toLowerCase()];
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mon) return wbFormatValidDate(yr, mon, m[2]);
  }
  return null;
}

function wbToNumber(v) {
  if (v == null || v === "") return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  let str = String(v).trim().replace(/[^\d.,\-]/g, "");
  if (!str) return NaN;
  const hasComma = str.includes(",");
  const hasDot = str.includes(".");
  if (hasComma && hasDot) {
    str = str.lastIndexOf(",") > str.lastIndexOf(".") ? str.replace(/\./g, "").replace(",", ".") : str.replace(/,/g, "");
  } else if (hasComma) {
    const parts = str.split(",");
    str = parts.length === 2 && parts[1].length <= 2 ? parts.join(".") : parts.join("");
  } else if (hasDot) {
    const parts = str.split(".");
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].length >= 1)) {
      str = parts.join("");
    }
  }
  const n = Number(str);
  return Number.isFinite(n) ? n : NaN;
}

/* Baca File CSV */

// [BARU] Fungsi baca baris CSV/XLSX khusus 4 kolom wajib validasi (Date, Shift, Class, No.Unit) + opsional Netto:
// - baris tersembunyi (hidden / AutoFilter Excel) dilewati tanpa memutus loop
// - if not empty -> looping lanjut terus ke baris berikutnya
// - if empty     -> berhenti (break), data dianggap sudah selesai di baris tersebut
function extractWeighbridgeRowsUntilEmpty(matrix, headerRowIdx, colIdx, hiddenRows = null) {
  const extracted = [];
  let rowIdx = headerRowIdx + 1;

  while (rowIdx < matrix.length) {
    if (hiddenRows && hiddenRows.has(rowIdx)) {
      rowIdx += 1;
      continue;
    }
    const rowArr = matrix[rowIdx];
    const isArr = Array.isArray(rowArr);
    const rawDate = isArr ? rowArr[colIdx.entry_date.idx] : null;
    const rawShift = isArr ? rowArr[colIdx.shift.idx] : null;
    const rawClass = isArr ? rowArr[colIdx.truck_type.idx] : null;
    const rawUnit = isArr ? rowArr[colIdx.truck_no.idx] : null;

    const isEmpty = [rawDate, rawShift, rawClass, rawUnit].every(
      (cell) => cell == null || String(cell).trim() === ""
    );

    if (isEmpty) break;

    const rawNetto = colIdx.netto_kg && isArr ? rowArr[colIdx.netto_kg.idx] : null;
    const rawRemarks = colIdx.remarks && isArr ? rowArr[colIdx.remarks.idx] : null;
    extracted.push({
      rowNum: rowIdx + 1,
      rawDate,
      rawShift,
      rawClass,
      rawUnit,
      rawNetto,
      rawRemarks,
    });
    rowIdx += 1;
  }

  return extracted;
}

function buildSheetMatrixAndHiddenRows(sheet) {
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
  const hiddenRows = new Set();
  const rowsMeta = sheet && Array.isArray(sheet["!rows"]) ? sheet["!rows"] : null;
  if (rowsMeta && sheet["!ref"]) {
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    const startRow = range.s.r;
    for (let i = 0; i < matrix.length; i++) {
      if (rowsMeta[startRow + i] && rowsMeta[startRow + i].hidden) {
        hiddenRows.add(i);
      }
    }
  }
  return { matrix, hiddenRows };
}

// [UPDATE] Membaca hanya 4 kolom kunci validasi + opsional Netto, melewati baris hidden AutoFilter Excel, dan menandai project (RR / HR / RR UG)
function parseWeighbridgeArrayBuffer(buf, targetProject = "RR") {
  if (typeof XLSX === "undefined") {
    throw new Error("Library XLSX belum termuat di browser");
  }
  const u8 = new Uint8Array(buf);
  const looksBinary = (u8[0] === 0x50 && u8[1] === 0x4b) || (u8[0] === 0xd0 && u8[1] === 0xcf);
  let wb;
  if (looksBinary) {
    wb = XLSX.read(buf, { type: "array", raw: true, cellStyles: true });
  } else {
    let text = new TextDecoder("utf-8").decode(u8).replace(/^\uFEFF/, "");
    const firstLines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
    const sample = firstLines.join("\n");
    const commaCnt = (sample.match(/,/g) || []).length;
    const semiCnt = (sample.match(/;/g) || []).length;
    const tabCnt = (sample.match(/\t/g) || []).length;
    const sep = semiCnt > commaCnt && semiCnt >= firstLines.length ? ";" : tabCnt > commaCnt && tabCnt >= firstLines.length ? "\t" : null;
    if (sep) {
      text = text
        .split(/\r?\n/)
        .map((line) => line.split(sep).map((cell) => {
          const c = cell.trim();
          return c.includes(",") ? `"${c.replace(/"/g, '""')}"` : c;
        }).join(","))
        .join("\n");
    }
    wb = XLSX.read(text, { type: "string", raw: true });
  }

  if (!wb.SheetNames || !wb.SheetNames.length) throw new Error("Sheet tidak ditemukan di file");

  let matrix = [];
  let hiddenRows = new Set();
  for (const name of wb.SheetNames) {
    const built = buildSheetMatrixAndHiddenRows(wb.Sheets[name]);
    if (
      built.matrix.some(
        (r, idx) =>
          !built.hiddenRows.has(idx) &&
          Array.isArray(r) &&
          r.some((c) => c != null && String(c).trim() !== "")
      )
    ) {
      matrix = built.matrix;
      hiddenRows = built.hiddenRows;
      break;
    }
  }
  if (!matrix.length) throw new Error("File kosong atau semua baris tersembunyi");

  const allAliases = Object.values(WB_ALIAS).flat();
  const findHeaderRow = (minMatches) => matrix.findIndex((row, idx) => {
    if (hiddenRows.has(idx) || !Array.isArray(row)) return false;
    const matches = row.filter((cell) => cell != null && allAliases.includes(WB_NORM(cell)));
    return matches.length >= minMatches;
  });

  let headerRowIdx = findHeaderRow(3);
  if (headerRowIdx === -1) headerRowIdx = findHeaderRow(2);
  if (headerRowIdx === -1) {
    headerRowIdx = matrix.findIndex(
      (row, idx) => !hiddenRows.has(idx) && Array.isArray(row) && row.some((c) => c != null && String(c).trim() !== "")
    );
  }
  if (headerRowIdx === -1) throw new Error("File kosong");

  const rawHeads = matrix[headerRowIdx] || [];
  const headEntries = rawHeads.map((h, idx) => ({ idx, label: String(h ?? "").trim() })).filter((h) => h.label !== "");
  const heads = headEntries.map((h) => h.label);
  const colIdx = {};
  for (const [k, al] of Object.entries(WB_ALIAS)) {
    const found = headEntries.find((h) => al.includes(WB_NORM(h.label)));
    if (found) colIdx[k] = found;
  }

  const miss = ["entry_date", "shift", "truck_type", "truck_no"].filter((k) => !colIdx[k]);
  if (miss.length) {
    throw new Error(`Kolom wajib tidak ditemukan (${miss.join(", ")}). Kolom terbaca: ${heads.join(", ") || "(kosong)"}`);
  }

  const extractedRows = extractWeighbridgeRowsUntilEmpty(matrix, headerRowIdx, colIdx, hiddenRows);
  if (!extractedRows.length) throw new Error("Tidak ada baris data terlihat setelah header");

  const ok = [], bad = [];
  extractedRows.forEach((row, idx) => {
    const d = wbToDate(row.rawDate);
    const sh = normShift(row.rawShift);
    const tn = String(row.rawUnit ?? "").trim().toUpperCase().replace(/\s+/g, " ");
    const tt = resolveTruckType(row.rawClass, tn);

    const missingFields = [];
    if (!d) missingFields.push("Date");
    if (!sh) missingFields.push("Shift");
    if (!tt) missingFields.push("Class/Truck Type");
    if (!tn) missingFields.push("No.Unit");
    if (missingFields.length) {
      bad.push(`baris ${row.rowNum} (${missingFields.join("/")} invalid)`);
      return;
    }

    const net = row.rawNetto != null ? wbToNumber(row.rawNetto) : NaN;
    const remarksStr = row.rawRemarks != null ? String(row.rawRemarks).trim() : "";
    ok.push(mapWeighbridgeRow({
      id: idx + 1,
      project: normProjectCode(targetProject) || "RR",
      entry_date: d,
      shift: sh,
      truck_type: tt,
      truck_no: tn,
      netto_kg: isNaN(net) ? null : net,
      remarks: remarksStr,
      status: "PENDING",
      error_report: "",
    }));
  });

  if (!ok.length) {
    throw new Error(`Semua baris gagal diproses (${bad.length} dilewati): ${bad.slice(0, 3).join("; ")}`);
  }
  return { ok, bad };
}

function detectWeighbridgeProject(fileName, rows = []) {
  const fn = s(fileName).toUpperCase();
  if (/RR[\s_-]*UG|RIVER[\s_-]*REEF[\s_-]*UG|UNDERGROUND|\bUG\b/.test(fn)) return "RR UG";
  if (/HILL[\s_-]*REEF|\bHR\b|\bPB01\b/.test(fn)) return "HR";
  if (/RIVER[\s_-]*REEF|\bRR\b|\bPA01\b/.test(fn)) return "RR";
  if (Array.isArray(rows) && rows.length) {
    const ugCount = rows.filter(
      (r) => s(r.truck_type).toUpperCase() === "DT UG" || /^UT/i.test(s(r.truck_number))
    ).length;
    if (ugCount > rows.length / 2) return "RR UG";

    // Fallback: cocokkan (date, truck_no) terhadap data stockpile internal agar file tanpa nama pit di filename tetap akurat
    const rowKeys = new Set(rows.map((r) => `${s(r.date).trim()}|${normTruckNo(r.truck_number)}`));
    const pitVotes = { RR: 0, HR: 0, "RR UG": 0 };
    for (const st of masterDataStockpile) {
      if (isDirectLgspOrRim(st.destination)) continue;
      const k = `${s(st.date).trim()}|${normTruckNo(st.truck_number)}`;
      if (!rowKeys.has(k)) continue;
      const p = normProjectCode(st.pit) || "RR";
      if (pitVotes[p] != null) pitVotes[p] += 1;
    }
    const best = Object.entries(pitVotes).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > 0) return best[0];
  }
  return "RR";
}

function setWeighbridgePreviewButtons(show) {
  const saveBtn = document.getElementById("wb-save-btn");
  const discardBtn = document.getElementById("wb-discard-btn");
  if (saveBtn) saveBtn.classList.toggle("hidden", !show);
  if (discardBtn) discardBtn.classList.toggle("hidden", !show);
}

function applyWeighbridgePreviewSelection(selectedProject) {
  const chosenProject = normProjectCode(selectedProject) || "RR";
  const scopedOk = pendingWeighbridgeRows.map((r) => ({ ...r, project: chosenProject }));

  const csvDates = [...new Set(scopedOk.map((r) => s(r.date).trim()).filter(Boolean))].sort();
  const csvDateSet = new Set(csvDates);

  const serverGroups = reconcileStage2(masterDataLapangan, masterDataStockpile, serverWeighbridgeCache).rompadGroups;
  const alreadyMatchedDates = new Set();
  for (const d of csvDates) {
    const dayGroups = serverGroups.filter(
      (g) => s(g.date).trim() === d && (normProjectCode(g.project || g.pit) || "RR") === chosenProject
    );
    if (dayGroups.length && dayGroups.every((g) => g.status === "MATCH")) {
      alreadyMatchedDates.add(d);
    }
  }

  const keptServerRows = serverWeighbridgeCache.filter(
    (r) =>
      (normProjectCode(r.project) || "RR") !== chosenProject ||
      !csvDateSet.has(s(r.date).trim()) ||
      alreadyMatchedDates.has(s(r.date).trim())
  );
  const previewNewRows = scopedOk.filter((r) => !alreadyMatchedDates.has(s(r.date).trim()));

  masterDataWeighbridge = [...keptServerRows, ...previewNewRows];
  if (csvDates.length === 1) {
    pendingRompadDateFocus = csvDates[0];
  }

  populateMonthFilter();
  updateValidationBadgesOnly();
  renderValidasi2AndSubpages();
  return { scopedOk, alreadyMatchedDates, chosenProject };
}

/*Manggil Data*/

async function handleWeighbridgeUpload(event) {
  const inputEl = event && event.target;
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;

  const btn = document.getElementById("wb-upload-btn");
  const statusEl = document.getElementById("wb-upload-status");
  const prevBtnText = btn ? btn.textContent : "";

  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Membaca file...";
    }
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Membaca "${file.name}" di browser (belum di-backup)...`;
    }

    const buf = await file.arrayBuffer();
    if (!buf || !buf.byteLength) {
      throw new Error("File kosong (0 byte)");
    }

    // [UPDATE] Baca seluruh baris valid terlihat di file + deteksi otomatis Pit (RR / HR / RR UG) di balik layar
    const { ok, bad } = parseWeighbridgeArrayBuffer(buf);
    const detectedProject = detectWeighbridgeProject(file.name, ok);

    pendingWeighbridgeFile = file;
    pendingWeighbridgeRows = ok;
    hasUnsavedWeighbridge = true;

    const { scopedOk, alreadyMatchedDates } = applyWeighbridgePreviewSelection(detectedProject);
    setWeighbridgePreviewButtons(true);

    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = bad.length ? `, ${bad.length} baris dilewati` : "";
      const keptInfo = alreadyMatchedDates.size
        ? ` (${alreadyMatchedDates.size} tanggal sudah MATCH tetap dipertahankan)`
        : "";
      statusEl.textContent = `Preview lokal "${file.name}" (${detectedProject}): ${scopedOk.length} baris terbaca${skipInfo}${keptInfo}.`;
    }
  } catch (err) {
    console.error("Gagal membaca file weighbridge:", err);
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Gagal membaca "${file.name}": ${err.message}`;
    }
    await appAlert({
      title: "Gagal Membaca File Weighbridge",
      message: err.message || "Format file tidak valid.",
      tone: "error",
    });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevBtnText;
    }
    if (inputEl) inputEl.value = "";
  }
}

async function saveWeighbridgeToServer() {
  if (!pendingWeighbridgeFile) {
    await appAlert({
      title: "Belum Ada File Timbangan",
      message: "Silakan pilih/unggah file CSV atau XLSX weighbridge terlebih dahulu sebelum melakukan backup.",
      tone: "info",
    });
    return;
  }

  const file = pendingWeighbridgeFile;
  const saveBtn = document.getElementById("wb-save-btn");
  const statusEl = document.getElementById("wb-upload-status");
  const prevText = saveBtn ? saveBtn.textContent : "";

  try {
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Mem-backup...";
    }
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Mem-backup "${file.name}" ke data...`;
    }

    const detectedProject = detectWeighbridgeProject(file.name, pendingWeighbridgeRows);
    const qs = `name=${encodeURIComponent(file.name)}&project=${encodeURIComponent(detectedProject)}`;

    const buf = await file.arrayBuffer();
    const res = await fetch(`/api/weighbridge/upload?${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: buf,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    const valRes = await fetch("/api/validate", { method: "POST" });
    if (!valRes.ok) {
      const valData = await valRes.json().catch(() => ({}));
      throw new Error((valData && valData.error && valData.error.message) || `Validasi gagal (HTTP ${valRes.status})`);
    }

    pendingWeighbridgeFile = null;
    pendingWeighbridgeRows = [];
    hasUnsavedWeighbridge = false;
    setWeighbridgePreviewButtons(false);

    await loadDataFromServer(true);
    renderValidasi2AndSubpages();

    // [UPDATE] Ringkas notifikasi backup tanpa mencetak daftar panjang tanggal
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = data.dilewati ? `, ${data.dilewati} baris dilewati` : "";
      const keptDates = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
        ? ` • ${data.tanggal_terlindungi.length} tanggal sudah MATCH dipertahankan.`
        : "";
      statusEl.textContent = `Ter-backup "${file.name}" (${data.project || detectedProject}): ${data.masuk || 0} baris masuk${skipInfo}. Total data: ${masterDataWeighbridge.length} baris.${keptDates}`;
    }

    const skipMsg = data.dilewati
      ? `\nDilewati: ${data.dilewati} baris (${(data.contoh_dilewati || []).join(", ")})`
      : "";
    const keptMsg = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
      ? `\n${data.tanggal_terlindungi.length} tanggal sudah MATCH sehingga tidak ditimpa.`
      : "";
    await appAlert({
      title: "Backup Data Timbangan Berhasil",
      subtitle: `${file.name} (${data.project || detectedProject})`,
      message: `Berhasil backup ke data: ${data.masuk || 0} baris masuk.${skipMsg}${keptMsg}`,
      tone: "success",
    });
  } catch (err) {
    console.error("Gagal backup weighbridge:", err);
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Gagal backup "${file.name}": ${err.message}`;
    }
    await appAlert({
      title: "Gagal Backup Weighbridge",
      message: err.message || "Terjadi kesalahan saat mem-backup data.",
      tone: "error",
    });
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = prevText;
    }
  }
}

async function discardLocalWeighbridge() {
  pendingWeighbridgeFile = null;
  pendingWeighbridgeRows = [];
  hasUnsavedWeighbridge = false;
  setWeighbridgePreviewButtons(false);
  const statusEl = document.getElementById("wb-upload-status");
  if (statusEl) delete statusEl.dataset.customMsg;
  await loadDataFromServer(true);
  renderValidasi2AndSubpages();
}

function formatBackupTimestamp(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return s(isoStr).slice(0, 16);
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function closeWeighbridgeBackupModal() {
  const modal = document.getElementById("wb-backup-modal");
  if (modal) modal.classList.remove("flex");
}

async function openWeighbridgeBackupModal() {
  const modal = document.getElementById("wb-backup-modal");
  if (!modal) {
    return clearServerWeighbridge();
  }
  if (!modal.dataset.bound) {
    modal.dataset.bound = "1";
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeWeighbridgeBackupModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const dlg = document.getElementById("app-dialog-modal");
      if (dlg && dlg.classList.contains("flex")) return;
      if (modal.classList.contains("flex")) closeWeighbridgeBackupModal();
    });
  }
  modal.classList.add("flex");
  await loadWeighbridgeBackupList();
}

const WB_BACKUP_MONTH_NAMES = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];
let wbBackupListCache = [];

function getWbBackupItemYears(it) {
  if (Array.isArray(it.years) && it.years.length) return it.years.map((y) => String(y));
  const ys = new Set();
  const minY = s(it.min_date).slice(0, 4);
  const maxY = s(it.max_date).slice(0, 4);
  if (/^\d{4}$/.test(minY)) ys.add(minY);
  if (/^\d{4}$/.test(maxY)) ys.add(maxY);
  return [...ys];
}

function getWbBackupItemMonths(it) {
  if (Array.isArray(it.months) && it.months.length) return it.months.map((m) => Number(m)).filter((m) => m >= 1 && m <= 12);
  const ms = new Set();
  const minM = Number(s(it.min_date).slice(5, 7));
  const maxM = Number(s(it.max_date).slice(5, 7));
  if (minM >= 1 && minM <= 12) ms.add(minM);
  if (maxM >= 1 && maxM <= 12) ms.add(maxM);
  return [...ms];
}

function getFilteredWbBackupItems() {
  const fYear = s(document.getElementById("wb-backup-filter-year")?.value || "ALL");
  const fMonth = s(document.getElementById("wb-backup-filter-month")?.value || "ALL");
  const fProj = s(document.getElementById("wb-backup-filter-project")?.value || "ALL");

  const filtered = wbBackupListCache.filter((it) => {
    const proj = normProjectCode(it.project) || "RR";
    if (fProj !== "ALL" && proj !== fProj) return false;
    if (fYear !== "ALL" && !getWbBackupItemYears(it).includes(fYear)) return false;
    if (fMonth !== "ALL" && !getWbBackupItemMonths(it).includes(Number(fMonth))) return false;
    return true;
  });

  return {
    filtered,
    isFiltered: fYear !== "ALL" || fMonth !== "ALL" || fProj !== "ALL",
    fYear,
    fMonth,
    fProj,
  };
}

function populateWeighbridgeBackupFilters() {
  const yearSel = document.getElementById("wb-backup-filter-year");
  const monthSel = document.getElementById("wb-backup-filter-month");

  if (yearSel) {
    const keepY = yearSel.value || "ALL";
    const years = [...new Set(wbBackupListCache.flatMap(getWbBackupItemYears))].sort((a, b) => b.localeCompare(a));
    yearSel.replaceChildren();
    const allOpt = document.createElement("option");
    allOpt.value = "ALL";
    allOpt.textContent = "Semua Tahun";
    yearSel.appendChild(allOpt);
    years.forEach((y) => {
      const opt = document.createElement("option");
      opt.value = y;
      opt.textContent = y;
      yearSel.appendChild(opt);
    });
    yearSel.value = keepY === "ALL" || years.includes(keepY) ? keepY : "ALL";
  }

  if (monthSel) {
    const keepM = monthSel.value || "ALL";
    const months = [...new Set(wbBackupListCache.flatMap(getWbBackupItemMonths))].sort((a, b) => a - b);
    monthSel.replaceChildren();
    const allOpt = document.createElement("option");
    allOpt.value = "ALL";
    allOpt.textContent = "Semua Bulan";
    monthSel.appendChild(allOpt);
    months.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = String(m);
      opt.textContent = WB_BACKUP_MONTH_NAMES[m - 1] || `Bulan ${m}`;
      monthSel.appendChild(opt);
    });
    monthSel.value = keepM === "ALL" || months.includes(Number(keepM)) ? keepM : "ALL";
  }
}

function renderWeighbridgeBackupList() {
  const bodyEl = document.getElementById("wb-backup-modal-body");
  const subEl = document.getElementById("wb-backup-modal-sub");
  const delAllBtn = document.getElementById("wb-delete-all-btn");
  if (!bodyEl) return;

  const { filtered, isFiltered } = getFilteredWbBackupItems();
  const totalRows = filtered.reduce((acc, it) => acc + (Number(it.active_rows) || 0), 0);

  if (subEl) {
    if (!wbBackupListCache.length) {
      subEl.textContent = "Belum ada file backup timbangan yang tersimpan.";
    } else if (isFiltered) {
      subEl.textContent = `Menampilkan ${filtered.length} dari ${wbBackupListCache.length} file (${totalRows} baris aktif sesuai filter).`;
    } else {
      subEl.textContent = `${wbBackupListCache.length} file tersimpan (${totalRows} baris aktif). Hapus satu file tertentu atau gunakan filter.`;
    }
  }

  if (delAllBtn) {
    delAllBtn.disabled = filtered.length === 0;
    delAllBtn.classList.toggle("hidden", filtered.length === 0);
    delAllBtn.textContent = isFiltered
      ? `Hapus Data Terfilter (${filtered.length} file)`
      : "Hapus Semua Data";
  }

  if (!wbBackupListCache.length) {
    bodyEl.innerHTML = `<p class="text-xs text-muted italic" style="text-align:center;padding:28px 0;">Belum ada file backup timbangan tersimpan.</p>`;
    return;
  }

  if (!filtered.length) {
    bodyEl.innerHTML = `<p class="text-xs text-muted italic" style="text-align:center;padding:28px 0;">Tidak ada file backup yang cocok dengan filter Tahun / Bulan / Pit ini.</p>`;
    return;
  }

  const rowsHtml = filtered
    .map((it) => {
      const proj = normProjectCode(it.project) || "RR";
      const minD = s(it.min_date).slice(0, 10);
      const maxD = s(it.max_date).slice(0, 10);
      const dateRange = !minD
        ? "-"
        : minD === maxD
        ? minD
        : `${minD} s/d ${maxD}`;
      const dateNote = Number(it.date_count) > 1 ? ` <span class="text-muted">(${it.date_count} tgl)</span>` : "";
      const activeRows = Number(it.active_rows) || 0;
      const uploadedStr = formatBackupTimestamp(it.uploaded_at);
      const fileName = s(it.file_name || "upload");
      return `
        <tr>
          <td class="p-2.5 text-center"><span class="badge">${esc(proj)}</span></td>
          <td class="p-2.5" style="max-width:220px;white-space:normal;word-break:break-word;font-weight:600;">${esc(fileName)}</td>
          <td class="p-2.5 font-mono text-xs">${esc(dateRange)}${dateNote}</td>
          <td class="p-2.5 text-center font-mono">${activeRows}</td>
          <td class="p-2.5 font-mono text-xs text-muted">${esc(uploadedStr)}</td>
          <td class="p-2.5 text-center">
            <button type="button"
              class="btn-outline text-xs text-red"
              data-wb-del-id="${esc(it.id)}"
              data-wb-del-name="${esc(fileName)}"
              data-wb-del-rows="${activeRows}"
              data-wb-del-proj="${esc(proj)}"
              onclick="deleteWeighbridgeBatch(Number(this.dataset.wbDelId), this.dataset.wbDelName, Number(this.dataset.wbDelRows), this.dataset.wbDelProj, this)">
              Hapus
            </button>
          </td>
        </tr>`;
    })
    .join("");

  bodyEl.innerHTML = `
    <div class="table-container" style="margin:0;">
      <div class="table-responsive">
        <table class="data-table text-xs">
          <thead>
            <tr>
              <th class="p-2.5 text-center">Pit</th>
              <th class="p-2.5">Nama File</th>
              <th class="p-2.5">Tanggal Data</th>
              <th class="p-2.5 text-center">Baris</th>
              <th class="p-2.5">Waktu Backup</th>
              <th class="p-2.5 text-center">Aksi</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`;
}

async function loadWeighbridgeBackupList() {
  const bodyEl = document.getElementById("wb-backup-modal-body");
  if (!bodyEl) return;

  bodyEl.innerHTML = `<p class="text-xs text-muted italic" style="text-align:center;padding:24px 0;">Memuat daftar file backup...</p>`;
  try {
    const res = await fetch("/api/weighbridge/uploads", { cache: "no-store" });
    const list = await res.json().catch(() => []);
    if (!res.ok) {
      throw new Error((list && list.error && list.error.message) || `HTTP ${res.status}`);
    }
    wbBackupListCache = Array.isArray(list) ? list : [];
    populateWeighbridgeBackupFilters();
    renderWeighbridgeBackupList();
  } catch (err) {
    console.error("Gagal memuat daftar file backup:", err);
    bodyEl.innerHTML = `<p class="text-xs text-red italic" style="text-align:center;padding:24px 0;">Gagal memuat daftar file backup: ${esc(err.message || "Terjadi kesalahan")}</p>`;
  }
}

async function deleteWeighbridgeBatch(batchId, fileName, activeRows, proj, btnEl) {
  const ok = await appConfirm({
    title: "Hapus File Backup Ini?",
    subtitle: `${fileName} (${proj || "RR"})`,
    message: `Data timbangan dari file "${fileName}" (${activeRows} baris) akan dihapus permanen.\nFile backup lainnya tidak akan terhapus.`,
    confirmText: "Ya, Hapus File",
    danger: true,
  });
  if (!ok) return;

  const prevText = btnEl ? btnEl.textContent : "";
  try {
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Menghapus...";
    }
    const qs = batchId === 0 && proj ? `?project=${encodeURIComponent(proj)}` : "";
    const res = await fetch(`/api/weighbridge/uploads/${encodeURIComponent(batchId)}${qs}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    const statusEl = document.getElementById("wb-upload-status");
    if (statusEl) delete statusEl.dataset.customMsg;
    await loadDataFromServer(true);
    renderValidasi2AndSubpages();
    await loadWeighbridgeBackupList();
  } catch (err) {
    console.error("Gagal menghapus file backup:", err);
    await appAlert({
      title: "Gagal Menghapus File Backup",
      message: err.message || "Terjadi kesalahan saat menghapus file backup.",
      tone: "error",
    });
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = prevText;
    }
  }
}

async function deleteFilteredOrAllWeighbridge() {
  const { filtered, isFiltered, fYear, fMonth, fProj } = getFilteredWbBackupItems();
  if (!isFiltered) {
    return clearServerWeighbridge();
  }
  if (!filtered.length) return;

  const totalRows = filtered.reduce((acc, it) => acc + (Number(it.active_rows) || 0), 0);
  const parts = [];
  if (fYear !== "ALL") parts.push(`Tahun ${fYear}`);
  if (fMonth !== "ALL") parts.push(WB_BACKUP_MONTH_NAMES[Number(fMonth) - 1] || `Bulan ${fMonth}`);
  if (fProj !== "ALL") parts.push(`Pit ${fProj}`);
  const filterLabel = parts.join(" • ");

  const ok = await appConfirm({
    title: "Hapus Data Backup Terfilter?",
    subtitle: filterLabel,
    message: `Sebanyak ${filtered.length} file (${totalRows} baris) sesuai filter (${filterLabel}) akan dihapus permanen.\nFile di luar filter tetap aman.`,
    confirmText: `Ya, Hapus ${filtered.length} File`,
    danger: true,
  });
  if (!ok) return;

  const btn = document.getElementById("wb-delete-all-btn");
  const prevText = btn ? btn.textContent : "";
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Menghapus...";
    }
    const ids = filtered.map((it) => Number(it.id));
    const res = await fetch("/api/weighbridge/uploads/delete-many", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, orphan_project: fProj !== "ALL" ? fProj : null }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    const statusEl = document.getElementById("wb-upload-status");
    if (statusEl) delete statusEl.dataset.customMsg;
    await loadDataFromServer(true);
    renderValidasi2AndSubpages();
    await loadWeighbridgeBackupList();
  } catch (err) {
    console.error("Gagal menghapus file terfilter:", err);
    await appAlert({
      title: "Gagal Menghapus Data Terfilter",
      message: err.message || "Terjadi kesalahan saat menghapus data.",
      tone: "error",
    });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}

async function clearServerWeighbridge() {
  const ok = await appConfirm({
    title: "Hapus Semua Data Timbangan?",
    subtitle: "Seluruh file backup timbangan",
    message: "Seluruh data timbangan (weighbridge) dari semua file backup akan dihapus permanen.",
    confirmText: "Ya, Hapus Semua",
    danger: true,
  });
  if (!ok) return;
  const clearBtn = document.getElementById("wb-delete-all-btn") || document.getElementById("wb-clear-btn");
  const statusEl = document.getElementById("wb-upload-status");
  const prevText = clearBtn ? clearBtn.textContent : "";

  try {
    if (clearBtn) {
      clearBtn.disabled = true;
      clearBtn.textContent = "Menghapus...";
    }
    const res = await fetch("/api/weighbridge", { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    pendingWeighbridgeFile = null;
    pendingWeighbridgeRows = [];
    hasUnsavedWeighbridge = false;
    setWeighbridgePreviewButtons(false, []);
    if (statusEl) delete statusEl.dataset.customMsg;
    await loadDataFromServer(true);
    renderValidasi2AndSubpages();
    const modal = document.getElementById("wb-backup-modal");
    if (modal && modal.classList.contains("flex")) {
      await loadWeighbridgeBackupList();
    }
  } catch (err) {
    console.error("Gagal menghapus data timbangan:", err);
    await appAlert({
      title: "Gagal Menghapus Data Timbangan",
      message: err.message || "Terjadi kesalahan saat menghapus data.",
      tone: "error",
    });
  } finally {
    if (clearBtn) {
      clearBtn.disabled = false;
      clearBtn.textContent = prevText;
    }
  }
}
