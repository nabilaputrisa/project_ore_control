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

  // [UPDATE] Kunci pencocokan Validasi 2 memakai resolveTruckType (lookup Class & No.Unit ke database master truk)
  const olKey = (r) => norm(r.oreline_raw_id || r.oreline_id);
  const projOf = (v) => normProjectCode(v) || s(v).trim().toUpperCase() || "RR";
  const key4Of = (date, shift, truckType, truckNo) =>
    [norm(date), norm(normShift(shift)), norm(resolveTruckType(truckType, truckNo)), normTruckNo(truckNo)].join("|");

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

  const wbByKey4 = new Map();
  const wbSorted = [...weighbridgeList].sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
  for (const w of wbSorted) {
    const k4 = key4Of(w.date, w.shift, w.truck_type, w.truck_number);
    if (!wbByKey4.has(k4)) wbByKey4.set(k4, []);
    wbByKey4.get(k4).push(w);
  }

  const allRompadGroups = [...rompadGroupMap.values()].sort(
    (a, b) =>
      s(a.date).localeCompare(s(b.date)) ||
      s(a.shift).localeCompare(s(b.shift)) ||
      s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
      a.first_id - b.first_id
  );

  // Alokasikan baris weighbridge 1-to-1 per (Date, Shift, Truck Type, Truck Number)
  const slotsByKey4 = new Map();
  for (const g of allRompadGroups) {
    for (const slot of g.truckSlots.values()) {
      const k4 = key4Of(g.date, g.shift, g.truck_type, slot.display);
      if (!slotsByKey4.has(k4)) slotsByKey4.set(k4, []);
      slotsByKey4.get(k4).push(slot);
    }
  }

  for (const [k4, slots] of slotsByKey4.entries()) {
    const wbList = wbByKey4.get(k4) || [];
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

  // [UPDATE] Catat tanggal yang sudah memiliki data CSV timbangan agar tanggal tanpa CSV tampil netral (MENUNGGU CSV)
  const wbDates = new Set(weighbridgeList.map((w) => norm(w.date)).filter(Boolean));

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
    g.has_wb_date = wbDates.has(norm(g.date));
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
    wbStatusEl.textContent = `Data Timbangan tersimpan di server: ${masterDataWeighbridge.length} baris (${wbDateCount} tanggal).`;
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

function setWeighbridgePreviewButtons(show, csvDates = []) {
  const saveBtn = document.getElementById("wb-save-btn");
  const discardBtn = document.getElementById("wb-discard-btn");
  const dateBox = document.getElementById("wb-preview-date-box");
  if (saveBtn) saveBtn.classList.toggle("hidden", !show);
  if (discardBtn) discardBtn.classList.toggle("hidden", !show);
  if (dateBox) dateBox.classList.toggle("hidden", !(show && csvDates.length > 1));
}

function applyWeighbridgePreviewSelection(selectedDate) {
  const chosen = selectedDate && selectedDate !== "ALL" ? selectedDate : "ALL";
  const scopedOk = chosen === "ALL"
    ? pendingWeighbridgeRows
    : pendingWeighbridgeRows.filter((r) => s(r.date).trim() === chosen);

  const csvDates = [...new Set(scopedOk.map((r) => s(r.date).trim()).filter(Boolean))].sort();
  const csvDateSet = new Set(csvDates);

  const serverGroups = reconcileStage2(masterDataLapangan, masterDataStockpile, serverWeighbridgeCache).rompadGroups;
  const alreadyMatchedDates = new Set();
  for (const d of csvDates) {
    const dayGroups = serverGroups.filter((g) => s(g.date).trim() === d);
    if (dayGroups.length && dayGroups.every((g) => g.status === "MATCH")) {
      alreadyMatchedDates.add(d);
    }
  }

  const keptServerRows = serverWeighbridgeCache.filter(
    (r) => !csvDateSet.has(s(r.date).trim()) || alreadyMatchedDates.has(s(r.date).trim())
  );
  const previewNewRows = scopedOk.filter((r) => !alreadyMatchedDates.has(s(r.date).trim()));

  masterDataWeighbridge = [...keptServerRows, ...previewNewRows];
  if (csvDates.length === 1) {
    pendingRompadDateFocus = csvDates[0];
  }

  populateMonthFilter();
  updateValidationBadgesOnly();
  renderValidasi2AndSubpages();
  return { scopedOk, alreadyMatchedDates };
}

function onWeighbridgePreviewDateChange() {
  const sel = document.getElementById("wb-preview-date-select");
  if (!sel || !hasUnsavedWeighbridge) return;
  applyWeighbridgePreviewSelection(sel.value);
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
      statusEl.textContent = `Membaca "${file.name}" di browser (belum disimpan ke server)...`;
    }

    const buf = await file.arrayBuffer();
    if (!buf || !buf.byteLength) {
      throw new Error("File kosong (0 byte)");
    }

    // [UPDATE] Baca baris terlihat saja (skip hidden AutoFilter Excel) + izinkan pilih 1 tanggal saat file berisi banyak tanggal
    const { ok, bad } = parseWeighbridgeArrayBuffer(buf);
    const allCsvDates = [...new Set(ok.map((r) => s(r.date).trim()).filter(Boolean))].sort((a, b) => b.localeCompare(a));

    pendingWeighbridgeFile = file;
    pendingWeighbridgeRows = ok;
    hasUnsavedWeighbridge = true;

    const previewSel = document.getElementById("wb-preview-date-select");
    let initialChoice = "ALL";
    if (previewSel) {
      previewSel.replaceChildren();
      const allOpt = document.createElement("option");
      allOpt.value = "ALL";
      allOpt.textContent = `Semua (${allCsvDates.length} tgl)`;
      previewSel.appendChild(allOpt);
      allCsvDates.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = d;
        opt.textContent = d;
        previewSel.appendChild(opt);
      });
      const currentRompadDate = s(document.getElementById("v2-rompad-filter-date")?.value).trim();
      if (allCsvDates.length > 1 && currentRompadDate && allCsvDates.includes(currentRompadDate)) {
        initialChoice = currentRompadDate;
      }
      previewSel.value = initialChoice;
    }

    const { scopedOk, alreadyMatchedDates } = applyWeighbridgePreviewSelection(initialChoice);
    setWeighbridgePreviewButtons(true, allCsvDates);

    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = bad.length ? `, ${bad.length} baris dilewati` : "";
      const keptInfo = alreadyMatchedDates.size
        ? ` (${alreadyMatchedDates.size} tanggal sudah MATCH tetap dipertahankan)`
        : "";
      statusEl.textContent = `Preview lokal "${file.name}": ${scopedOk.length} baris terbaca${skipInfo}${keptInfo}.`;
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
      message: "Silakan pilih/unggah file CSV atau XLSX weighbridge terlebih dahulu sebelum menyimpan.",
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
      saveBtn.textContent = "Menyimpan...";
    }
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Menyimpan "${file.name}" ke server...`;
    }

    const previewSel = document.getElementById("wb-preview-date-select");
    const chosenDate = previewSel && previewSel.value && previewSel.value !== "ALL" ? previewSel.value : "";
    const qs = chosenDate
      ? `name=${encodeURIComponent(file.name)}&date=${encodeURIComponent(chosenDate)}`
      : `name=${encodeURIComponent(file.name)}`;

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
    setWeighbridgePreviewButtons(false, []);

    await loadDataFromServer(true);
    renderValidasi2AndSubpages();

    // [UPDATE] Ringkas notifikasi simpan tanpa mencetak daftar panjang tanggal
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = data.dilewati ? `, ${data.dilewati} baris dilewati` : "";
      const keptDates = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
        ? ` • ${data.tanggal_terlindungi.length} tanggal sudah MATCH dipertahankan.`
        : "";
      statusEl.textContent = `Tersimpan "${file.name}": ${data.masuk || 0} baris masuk${skipInfo}. Total di server: ${masterDataWeighbridge.length} baris.${keptDates}`;
    }

    const skipMsg = data.dilewati
      ? `\nDilewati: ${data.dilewati} baris (${(data.contoh_dilewati || []).join(", ")})`
      : "";
    const keptMsg = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
      ? `\n${data.tanggal_terlindungi.length} tanggal sudah MATCH di server sehingga tidak ditimpa.`
      : "";
    await appAlert({
      title: "Data Timbangan Tersimpan",
      subtitle: file.name,
      message: `Berhasil disimpan ke server: ${data.masuk || 0} baris masuk.${skipMsg}${keptMsg}`,
      tone: "success",
    });
  } catch (err) {
    console.error("Gagal simpan weighbridge:", err);
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Gagal simpan "${file.name}": ${err.message}`;
    }
    await appAlert({
      title: "Gagal Simpan Weighbridge",
      message: err.message || "Terjadi kesalahan saat menyimpan data.",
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
  setWeighbridgePreviewButtons(false, []);
  const statusEl = document.getElementById("wb-upload-status");
  if (statusEl) delete statusEl.dataset.customMsg;
  await loadDataFromServer(true);
  renderValidasi2AndSubpages();
}

async function clearServerWeighbridge() {
  const ok = await appConfirm({
    title: "Hapus Semua Data Timbangan?",
    subtitle: "Data weighbridge di server",
    message: "Seluruh data timbangan (weighbridge) yang tersimpan di server akan dihapus permanen.",
    confirmText: "Ya, Hapus Semua",
    danger: true,
  });
  if (!ok) return;
  const clearBtn = document.getElementById("wb-clear-btn");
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
