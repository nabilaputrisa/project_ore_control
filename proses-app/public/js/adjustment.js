// ============================================================================
// [UPDATE] js/adjustment.js — Tahap 4 & 5: Orefeed, Adjustment Sementara & Adjustment Final
// - Memisahkan ROMPAD (RR / HR / UG), LGSP (LGSP RR / LGSP HR / LGSP UG), dan RIM
// - Adjustment Sementara & Final: digabung 1 baris bila
//   (Date, Shift, Project, Oreline ID, ToM, Hauler, Destination) sama
// - Tonnage Sementara = Load x Truck Factor (sesuai database, 2 angka desimal)
// - Adjustment Final:
//   * ROMPAD (RR / HR / UG): Total DMT Timbangan per (Project, Date, Shift, Hauler)
//     = (SUM(netto_kg)/1000) x (1 - MC/100)
//   * LGSP (RR / HR / UG) & RIM: Survey periode rentang tanggal custom terpisah per scope,
//     Tonase Survey = Volume x Density, Selisih = Tonase Survey - Stock Sebelumnya,
//     Final Tonnage (hijau) = Tonnage Sementara x Selisih / Total Tonase Sementara Periode,
//     Adjust Tonnage (oren) = Final Tonnage - Tonnage Sementara (seluruhnya 2 angka desimal)
// ============================================================================

const adjFinalMcByProject = {
  RR: 4,
  HR: 4,
  "RR UG ORE": 4,
  "RR UG MUD": 4,
};
// Draft MC% per (Bucket|YYYY-MM atau Bucket|DEFAULT) yang sedang diketik sebelum disimpan ke DB
const adjFinalMcDrafts = {};
let activeAdjFinalMcMonthKey = "DEFAULT";

function normRompadBucket(code) {
  const raw = s(code).trim().toUpperCase().replace(/\s+/g, " ");
  if (raw === "RR UG MUD" || raw === "UG MUD") return "RR UG MUD";
  if (raw === "RR UG ORE" || raw === "UG ORE" || raw === "RR UG" || raw === "UG") return "RR UG ORE";
  if (raw === "HR" || raw === "HILL REEF") return "HR";
  return "RR";
}

function getSavedRompadMcRecord(bucket, monthYm, allowDefaultFallback = true) {
  const b = normRompadBucket(bucket);
  const ym = /^\d{4}-\d{2}$/.test(s(monthYm).trim()) ? s(monthYm).trim() : "DEFAULT";
  if (!Array.isArray(masterRompadMcSettings) || !masterRompadMcSettings.length) return null;
  const exact = masterRompadMcSettings.find(
    (x) => normRompadBucket(x.bucket) === b && s(x.month_ym).trim().toUpperCase() === ym.toUpperCase()
  );
  if (exact) return exact;
  if (allowDefaultFallback && ym !== "DEFAULT") {
    return (
      masterRompadMcSettings.find(
        (x) => normRompadBucket(x.bucket) === b && s(x.month_ym).trim().toUpperCase() === "DEFAULT"
      ) || null
    );
  }
  return null;
}

function getEffectiveRompadMcPct(bucket, monthYm) {
  const b = normRompadBucket(bucket);
  const ym = /^\d{4}-\d{2}$/.test(s(monthYm).trim()) ? s(monthYm).trim() : "DEFAULT";
  const exactKey = `${b}|${ym}`;
  if (adjFinalMcDrafts[exactKey] != null && Number.isFinite(Number(adjFinalMcDrafts[exactKey]))) {
    return Math.min(100, Math.max(0, Number(adjFinalMcDrafts[exactKey])));
  }
  const exactSaved = getSavedRompadMcRecord(b, ym, false);
  if (exactSaved && Number.isFinite(Number(exactSaved.mc_pct))) {
    return Math.min(100, Math.max(0, Number(exactSaved.mc_pct)));
  }
  const defKey = `${b}|DEFAULT`;
  if (adjFinalMcDrafts[defKey] != null && Number.isFinite(Number(adjFinalMcDrafts[defKey]))) {
    return Math.min(100, Math.max(0, Number(adjFinalMcDrafts[defKey])));
  }
  const defSaved = getSavedRompadMcRecord(b, "DEFAULT", false);
  if (defSaved && Number.isFinite(Number(defSaved.mc_pct))) {
    return Math.min(100, Math.max(0, Number(defSaved.mc_pct)));
  }
  const fallback = Number(adjFinalMcByProject[b] ?? 4);
  return Number.isFinite(fallback) ? Math.min(100, Math.max(0, fallback)) : 4;
}

function getSavedTruckFactorsForRompad(bucket, monthYm) {
  const rec = getSavedRompadMcRecord(bucket, monthYm, false);
  if (rec && Array.isArray(rec.truck_factors) && rec.truck_factors.length) {
    return rec.truck_factors;
  }
  return null;
}

function getSavedTruckFactorsForSurvey(scope, dateYmd) {
  if (!isValidYmd(dateYmd)) return null;
  const savedList = getNormalizedSavedLgspSurveys(scope);
  for (const sv of savedList) {
    if (dateYmd >= sv.week_start && dateYmd <= sv.week_end) {
      if (Array.isArray(sv.truck_factors) && sv.truck_factors.length) {
        return sv.truck_factors;
      }
      return null;
    }
  }
  return null;
}

function resolveActiveRompadMcMonthKey(rompadProjectBase = []) {
  const dateVal = s(document.getElementById("adj-final-filter-date")?.value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) return dateVal.slice(0, 7);

  const yearVal = s(document.getElementById("adj-final-filter-year")?.value).trim();
  const monthVal = s(document.getElementById("adj-final-filter-month")?.value).trim();
  if (/^\d{4}$/.test(yearVal) && /^\d{2}$/.test(monthVal)) {
    return `${yearVal}-${monthVal}`;
  }

  const ymSet = new Set(
    (rompadProjectBase || [])
      .map((r) => s(r.date).trim().slice(0, 7))
      .filter((ym) => /^\d{4}-\d{2}$/.test(ym))
  );
  if (ymSet.size === 1) return [...ymSet][0];
  return "DEFAULT";
}

function formatMcPeriodShort(monthYm) {
  if (!monthYm || monthYm === "DEFAULT") return "Default";
  const m = /^(\d{4})-(\d{2})$/.exec(monthYm);
  if (!m) return monthYm;
  const shortMonths = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${shortMonths[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function createEmptySurveyState() {
  return {
    initialized: false,
    selectedSurveyId: "NEW", // "NEW" atau string id dari DB
    dateFrom: "",
    dateTo: "",
    volume: "",
    density: "",
    prevStock: "",
    dirty: false,
    statusMsg: "",
  };
}

// State survey terpisah untuk LGSP (gabungan RR/HR/UG) dan RIM
const lgspSurveyStatesByScope = {
  LGSP: createEmptySurveyState(),
  RIM: createEmptySurveyState(),
};

function getActiveSurveyScope() {
  return currentAdjFinalTab === "rim" ? "RIM" : "LGSP";
}

function getSurveyState(scope) {
  const sc = normSurveyScope(scope);
  if (!lgspSurveyStatesByScope[sc]) {
    lgspSurveyStatesByScope[sc] = createEmptySurveyState();
  }
  return lgspSurveyStatesByScope[sc];
}

function renderOrefeedPage() {
  const body = document.getElementById("orefeed-table-body");
  if (body) {
    body.innerHTML = `<tr><td colspan="4" class="py-8 text-center text-muted italic">Belum ada data orefeed & rehandling.</td></tr>`;
  }
}

function fmtTon(val, decimals = 2) {
  if (val == null || Number.isNaN(Number(val))) return "-";
  return Number(val).toFixed(decimals);
}

function fmtInt(val) {
  if (val == null || Number.isNaN(Number(val))) return "-";
  return Math.round(Number(val)).toLocaleString("id-ID");
}

function isValidYmd(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s(str).trim().slice(0, 10));
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function addDaysYmd(ymd, deltaDays) {
  if (!isValidYmd(ymd)) return "";
  const [y, mo, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function countDaysInclusive(fromYmd, toYmd) {
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd) || fromYmd > toYmd) return 0;
  const [y1, m1, d1] = fromYmd.split("-").map(Number);
  const [y2, m2, d2] = toYmd.split("-").map(Number);
  const ms = Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1);
  return Math.round(ms / 86400000) + 1;
}

function formatShortDateId(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s(ymd).trim());
  if (!m) return ymd || "-";
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${m[3]} ${months[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function formatPeriodRangeLabel(fromYmd, toYmd) {
  if (!fromYmd || !toYmd) return "-";
  return `${formatShortDateId(fromYmd)} – ${formatShortDateId(toYmd)}`;
}

function parseOptionalNumber(val) {
  const str = s(val).trim();
  if (!str) return null;
  const n = Number(str);
  return Number.isFinite(n) ? n : null;
}

function getNormalizedSavedLgspSurveys(scope) {
  if (!Array.isArray(masterLgspSurveys)) return [];
  const targetScope = scope ? normSurveyScope(scope) : null;
  return masterLgspSurveys
    .map((item) => {
      const ws = s(item.week_start).trim().slice(0, 10);
      const we = s(item.week_end).trim().slice(0, 10);
      if (!isValidYmd(ws) || !isValidYmd(we)) return null;
      const sc = normSurveyScope(item.scope);
      return {
        ...item,
        id: item.id != null ? String(item.id) : `${sc}|${ws}`,
        scope: sc,
        week_start: ws,
        week_end: we,
        volume: Number(item.volume),
        density: Number(item.density),
        survey_tonnage: Number(item.survey_tonnage),
        prev_stock_tonnage: Number(item.prev_stock_tonnage || 0),
        diff_tonnage: Number(item.diff_tonnage),
      };
    })
    .filter((item) => item && (!targetScope || item.scope === targetScope))
    .sort((a, b) => b.week_start.localeCompare(a.week_start));
}

function findPrevSavedLgspSurvey(dateFrom, scope, excludeId = null) {
  if (!isValidYmd(dateFrom)) return null;
  const saved = getNormalizedSavedLgspSurveys(scope)
    .filter((x) => (excludeId == null || x.id !== String(excludeId)) && x.week_end < dateFrom)
    .sort((a, b) => b.week_end.localeCompare(a.week_end));
  return saved.length ? saved[0] : null;
}

// Hitung total Tonase Sementara (presisi mentah) untuk rentang tanggal inklusif [fromYmd, toYmd] pada scope tertentu
function sumLgspTempInRange(scopedRows, fromYmd, toYmd) {
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd) || fromYmd > toYmd) return 0;
  let total = 0;
  for (const r of scopedRows) {
    if (r.date >= fromYmd && r.date <= toYmd && r.tonnage_temp != null) {
      total += r.tonnage_temp;
    }
  }
  return total;
}

// Bangun objek survey aktif dari form input untuk scope aktif
function getActiveFormLgspSurvey(scope) {
  const st = getSurveyState(scope);
  const fromYmd = s(st.dateFrom).trim();
  const toYmd = s(st.dateTo).trim();
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd) || fromYmd > toYmd) return null;

  const vol = parseOptionalNumber(st.volume);
  const den = parseOptionalNumber(st.density);
  const prev = parseOptionalNumber(st.prevStock);
  if (vol == null || vol < 0 || den == null || den <= 0) return null;

  const prevVal = prev != null && prev >= 0 ? prev : 0;
  const surveyTonnage = vol * den;
  return {
    id: st.selectedSurveyId,
    scope: normSurveyScope(scope),
    week_start: fromYmd,
    week_end: toYmd,
    volume: vol,
    density: den,
    prev_stock_tonnage: prevVal,
    survey_tonnage: surveyTonnage,
    diff_tonnage: surveyTonnage - prevVal,
    isDraft: st.dirty || st.selectedSurveyId === "NEW",
  };
}

// Cari survey yang berlaku untuk tanggal baris tertentu pada scope tertentu
function findEffectiveSurveyForDate(dateYmd, activeFormSurvey, savedList, scope) {
  if (!isValidYmd(dateYmd)) return null;
  if (
    activeFormSurvey &&
    dateYmd >= activeFormSurvey.week_start &&
    dateYmd <= activeFormSurvey.week_end
  ) {
    return activeFormSurvey;
  }
  const st = getSurveyState(scope);
  const editingId = st.selectedSurveyId !== "NEW" ? String(st.selectedSurveyId) : null;
  for (const sv of savedList) {
    if (st.dirty && editingId && sv.id === editingId) continue;
    if (dateYmd >= sv.week_start && dateYmd <= sv.week_end) {
      return sv;
    }
  }
  return null;
}

// Gabungkan baris untuk Adjustment Sementara & Final menjadi 1 baris per (Bucket, Date, Shift, Project, Oreline ID, ToM, Hauler, Destination)
function groupAdjustmentFinalRows(rows, sortFn) {
  const map = new Map();
  for (const r of rows) {
    const key = [
      norm(r.rompad_bucket || r.lgsp_scope || r.project),
      norm(r.date),
      norm(r.shift),
      norm(r.project),
      norm(r.oreline_raw_id || r.oreline_id),
      norm(r.material),
      norm(r.hauler),
      norm(r.destination),
    ].join("|");

    if (!map.has(key)) {
      map.set(key, {
        ...r,
        load: 0,
        tonnage_temp: 0,
        has_missing_factor: false,
        first_id: r.first_id,
      });
    }
    const g = map.get(key);
    g.load += r.load;
    if (r.tonnage_temp == null) {
      g.has_missing_factor = true;
    } else {
      g.tonnage_temp += r.tonnage_temp;
    }
    if (r.first_id < g.first_id) {
      g.first_id = r.first_id;
    }
  }

  return [...map.values()]
    .map((g) => ({
      ...g,
      destination: g.destination || "-",
      tonnage_temp: g.has_missing_factor ? null : g.tonnage_temp,
    }))
    .sort(sortFn);
}

function buildAdjustmentBufferData() {
  const monthFilter = document.getElementById("global-month")?.value || "ALL";
  const pitFilter = document.getElementById("global-pit")?.value || "ALL";

  const s1Matched = reconcileStage1(masterDataLapangan, masterDataStockpile).lapanganRows.filter(
    (r) => r.status === "MATCH"
  );
  const s2 = reconcileStage2(masterDataLapangan, masterDataStockpile, masterDataWeighbridge);
  const s2MatchKeys = new Set();
  const s2SlotRemarkMap = new Map();
  for (const g of s2.rompadGroups) {
    if (g.status !== "MATCH") continue;
    const projNorm = normProjectCode(g.pit) || g.pit;
    const gk = [norm(projNorm), norm(g.date), norm(normShift(g.shift)), norm(g.oreline_raw_id || g.oreline_id), norm(g.truck_type)].join("|");
    s2MatchKeys.add(gk);
    if (g.truckSlots && typeof g.truckSlots.entries === "function") {
      for (const [tnKey, slot] of g.truckSlots.entries()) {
        s2SlotRemarkMap.set(`${gk}|${tnKey}`, {
          oreCount: Number(slot.wb_ore_count || 0),
          mudCount: Number(slot.wb_mud_count || 0),
        });
      }
    }
  }

  const rowMap = new Map();
  for (const r of s1Matched) {
    const d = s(r.date).trim();
    const sh = normShift(r.shift) || "-";
    const project = s(r.pit).trim() || "-";
    const olKey = norm(r.oreline_raw_id || r.oreline_id);
    const mat = s(r.material).trim() || "-";
    const hauler = resolveTruckType(r.truck_type, r.truck_number) || "-";
    const tnKey = normTruckNo(r.truck_number);
    const dest = s(r.destination).trim() || "-";
    const lgspScope = resolveLgspRimScope(dest, project);

    const k = [norm(d), norm(sh), norm(project), olKey, norm(mat), norm(hauler), tnKey, norm(dest)].join("|");
    if (!rowMap.has(k)) {
      rowMap.set(k, {
        date: d,
        shift: sh,
        project,
        pit: project,
        oreline_id: s(r.oreline_id).trim() || "-",
        oreline_raw_id: s(r.oreline_raw_id || r.oreline_id).trim(),
        material: mat,
        hauler,
        truck_type: hauler,
        raw_truck_type: s(r.truck_type).trim(),
        sample_truck_no: s(r.truck_number).trim(),
        destination: dest,
        is_lgsp: Boolean(lgspScope),
        lgsp_scope: lgspScope,
        load: 0,
        first_id: Number(r.id || 0),
      });
    }
    rowMap.get(k).load += 1;
  }

  const matchesGlobal = (row) => {
    const okMonth = monthFilter === "ALL" || s(row.date).startsWith(monthFilter);
    const okPit = pitFilter === "ALL" || s(row.pit).toUpperCase() === pitFilter;
    return okMonth && okPit;
  };

  const sortDesc = (a, b) =>
    s(b.date).localeCompare(s(a.date)) ||
    s(a.shift).localeCompare(s(b.shift)) ||
    s(a.project).localeCompare(s(b.project)) ||
    s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
    s(a.material).localeCompare(s(b.material)) ||
    s(a.hauler).localeCompare(s(b.hauler)) ||
    s(a.destination).localeCompare(s(b.destination)) ||
    a.first_id - b.first_id;

  const allMapped = [];
  for (const row of rowMap.values()) {
    const projNorm = normProjectCode(row.project) || row.project;
    const rowYm = s(row.date).trim().slice(0, 7);
    const factorForBucket = (bucketName) => {
      const snapList = row.is_lgsp
        ? getSavedTruckFactorsForSurvey(row.lgsp_scope, row.date)
        : getSavedTruckFactorsForRompad(bucketName, rowYm);
      return getTruckFactor(row.raw_truck_type || row.hauler, row.sample_truck_no, row.material, snapList);
    };
    const s2Key = [norm(projNorm), norm(row.date), norm(row.shift), norm(row.oreline_raw_id || row.oreline_id), norm(row.hauler)].join("|");
    const isS2Match = row.is_lgsp ? true : s2MatchKeys.has(s2Key);

    // Khusus RR UG ROMPAD yang MATCH: pisahkan otomatis berdasarkan Remarks CSV timbangan (ORE BLAST vs MUD)
    if (!row.is_lgsp && isS2Match && projNorm === "RR UG") {
      const slotInfo = s2SlotRemarkMap.get(`${s2Key}|${normTruckNo(row.sample_truck_no)}`);
      const mudCnt = slotInfo ? slotInfo.mudCount : 0;
      const oreCnt = slotInfo ? slotInfo.oreCount : 0;

      if (mudCnt > 0 && oreCnt === 0) {
        const fMud = factorForBucket("RR UG MUD");
        allMapped.push({
          ...row,
          rompad_bucket: "RR UG MUD",
          remarks_type: "MUD",
          truck_factor: fMud,
          tonnage_temp: fMud != null ? row.load * fMud : null,
          is_s2_match: true,
        });
        continue;
      }
      if (mudCnt > 0 && oreCnt > 0) {
        const totalWb = oreCnt + mudCnt;
        const mudLoad = totalWb === row.load ? mudCnt : Math.round((row.load * mudCnt) / totalWb);
        const oreLoad = Math.max(0, row.load - mudLoad);
        if (oreLoad > 0) {
          const fOre = factorForBucket("RR UG ORE");
          allMapped.push({
            ...row,
            load: oreLoad,
            rompad_bucket: "RR UG ORE",
            remarks_type: "ORE BLAST",
            truck_factor: fOre,
            tonnage_temp: fOre != null ? oreLoad * fOre : null,
            is_s2_match: true,
          });
        }
        if (mudLoad > 0) {
          const fMud = factorForBucket("RR UG MUD");
          allMapped.push({
            ...row,
            load: mudLoad,
            rompad_bucket: "RR UG MUD",
            remarks_type: "MUD",
            truck_factor: fMud,
            tonnage_temp: fMud != null ? mudLoad * fMud : null,
            is_s2_match: true,
          });
        }
        continue;
      }
    }

    const bucket = row.is_lgsp
      ? row.lgsp_scope
      : projNorm === "RR UG"
      ? "RR UG ORE"
      : projNorm === "HR"
      ? "HR"
      : "RR";
    const factor = factorForBucket(bucket);
    allMapped.push({
      ...row,
      rompad_bucket: bucket,
      remarks_type: !row.is_lgsp && projNorm === "RR UG" ? "ORE BLAST" : "",
      truck_factor: factor,
      tonnage_temp: factor != null ? row.load * factor : null,
      is_s2_match: isS2Match,
    });
  }

  // Seluruh data LGSP & RIM yang MATCH Validasi 1 (digabung 1 baris per key) untuk perhitungan total periode akurat per scope
  const lgspAllRows = groupAdjustmentFinalRows(
    allMapped.filter((r) => r.is_lgsp),
    sortDesc
  );

  // Adjustment Sementara & Final sama-sama digabung 1 baris per (Date, Shift, Project, Oreline ID, ToM, Hauler, Destination)
  const allRows = allMapped.filter(matchesGlobal).sort(sortDesc);
  const rompadTemp = groupAdjustmentFinalRows(
    allRows.filter((r) => !r.is_lgsp && r.is_s2_match),
    sortDesc
  );
  const directTemp = groupAdjustmentFinalRows(
    allRows.filter((r) => r.is_lgsp),
    sortDesc
  );
  const lgspOnlyTemp = directTemp.filter((r) => r.lgsp_scope !== "RIM");
  const rimTemp = directTemp.filter((r) => r.lgsp_scope === "RIM");

  return {
    rompadTemp,
    lgspTemp: directTemp,
    lgspOnlyTemp,
    rimTemp,
    rompadFinal: rompadTemp,
    lgspFinal: directTemp,
    lgspOnlyFinal: lgspOnlyTemp,
    rimFinal: rimTemp,
    lgspAllRows,
    s2RompadGroups: s2.rompadGroups,
  };
}

// Hitung Total WMT & DMT per (Bucket, Date, Shift, Hauler) dari baris timbangan yang MATCH di Validasi 2
// Memisahkan RR, HR, UG (ORE BLAST), dan UG (MUD), serta memakai MC% per (Bucket, Bulan)
function buildWeighbridgeDmtMap(mcPctOrResolver, s2RompadGroups = []) {
  const isFn = typeof mcPctOrResolver === "function";
  const staticPct = !isFn && Number.isFinite(Number(mcPctOrResolver))
    ? Math.min(100, Math.max(0, Number(mcPctOrResolver)))
    : 4;
  const resolveMc = (bucket, dateYmd) => {
    const raw = isFn ? Number(mcPctOrResolver(bucket, s(dateYmd).trim().slice(0, 7))) : staticPct;
    return Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 4;
  };
  const factor = 1 - staticPct / 100;
  const wbGroupMap = new Map();

  const addToBucket = (bucket, d, sh, hauler, kg, cnt) => {
    if (!d || !sh || !hauler || cnt <= 0) return;
    const k = [norm(bucket), norm(d), norm(sh), norm(hauler)].join("|");
    if (!wbGroupMap.has(k)) {
      wbGroupMap.set(k, { key: k, bucket, date: d, shift: sh, hauler, nettoKg: 0, wbCount: 0 });
    }
    const acc = wbGroupMap.get(k);
    acc.nettoKg += Number(kg || 0);
    acc.wbCount += Number(cnt || 0);
  };

  const matchedS2 = Array.isArray(s2RompadGroups)
    ? s2RompadGroups.filter((g) => g.status === "MATCH" && g.wb_netto_kg != null)
    : [];

  if (matchedS2.length) {
    for (const grp of matchedS2) {
      const proj = normProjectCode(grp.project || grp.pit) || "RR";
      const d = s(grp.date).trim();
      const sh = normShift(grp.shift);
      const hauler = s(grp.truck_type).trim();

      if (proj === "RR UG") {
        const oreCnt = grp.wb_ore_count != null ? Number(grp.wb_ore_count) : Number(grp.load_wb || 0);
        const oreKg = grp.wb_ore_netto_kg != null ? Number(grp.wb_ore_netto_kg) : Number(grp.wb_netto_kg || 0);
        const mudCnt = Number(grp.wb_mud_count || 0);
        const mudKg = Number(grp.wb_mud_netto_kg || 0);
        addToBucket("RR UG ORE", d, sh, hauler, oreKg, oreCnt);
        addToBucket("RR UG MUD", d, sh, hauler, mudKg, mudCnt);
      } else {
        addToBucket(proj, d, sh, hauler, Number(grp.wb_netto_kg || 0), Number(grp.load_wb || 0));
      }
    }
  } else {
    for (const w of masterDataWeighbridge) {
      const proj = normProjectCode(w.project) || "RR";
      const bucket = proj === "RR UG" ? (isMudRemark(w.remarks) ? "RR UG MUD" : "RR UG ORE") : proj;
      const d = s(w.date).trim();
      const sh = normShift(w.shift);
      const hauler = resolveTruckType(w.truck_type, w.truck_number);
      const kg = w.netto_kg != null && !Number.isNaN(Number(w.netto_kg))
        ? Number(w.netto_kg)
        : Number(w.tonase || 0) * 1000;
      addToBucket(bucket, d, sh, hauler, kg, 1);
    }
  }

  for (const g of wbGroupMap.values()) {
    const rowPct = resolveMc(g.bucket, g.date);
    g.mcPct = rowPct;
    g.wmt = g.nettoKg / 1000;
    g.dmt = g.wmt * (1 - rowPct / 100);
  }
  return { pct: staticPct, factor, wbGroupMap };
}

function updateAdjustmentBadgesOnly() {
  const { rompadTemp, lgspTemp, rompadFinal, lgspFinal } = buildAdjustmentBufferData();
  const summaryRows = buildAdjustmentSummaryRows();
  const tempTotal = rompadTemp.length + lgspTemp.length;
  const finalTotal = rompadFinal.length + lgspFinal.length;

  const elBadgeMain = document.getElementById("badge-adj-count");
  const elBadgeTemp = document.getElementById("badge-adj-temp-count");
  const elBadgeFinal = document.getElementById("badge-adj-final-count");
  const elBadgeSummary = document.getElementById("badge-adj-summary-count");
  const elBadgeOreInv = document.getElementById("badge-ore-inv-count");
  if (elBadgeMain) elBadgeMain.innerText = tempTotal;
  if (elBadgeTemp) elBadgeTemp.innerText = tempTotal;
  if (elBadgeFinal) elBadgeFinal.innerText = finalTotal;
  if (elBadgeSummary) elBadgeSummary.innerText = summaryRows.length;
  if (elBadgeOreInv) elBadgeOreInv.innerText = summaryRows.length;

  const elSumTempR = document.getElementById("adj-sum-temp-rompad");
  const elSumTempL = document.getElementById("adj-sum-temp-lgsp");
  const elSumFinalR = document.getElementById("adj-sum-final-rompad");
  const elSumFinalL = document.getElementById("adj-sum-final-lgsp");
  const elSumSummary = document.getElementById("adj-sum-summary-count");
  if (elSumTempR) elSumTempR.innerText = rompadTemp.length;
  if (elSumTempL) elSumTempL.innerText = lgspTemp.length;
  if (elSumFinalR) elSumFinalR.innerText = rompadFinal.length;
  if (elSumFinalL) elSumFinalL.innerText = lgspFinal.length;
  if (elSumSummary) elSumSummary.innerText = summaryRows.length;
}

function renderAdjustmentOverview() {
  updateAdjustmentBadgesOnly();
}

function switchAdjTempTab(tabName) {
  currentAdjTempTab = tabName === "lgsp" ? "lgsp" : tabName === "rim" ? "rim" : "rompad";
  renderAdjustmentSementaraPage();
}

function getActiveAdjTempBucket() {
  const proj = normProjectCode(currentAdjTempProject) || "RR";
  if (proj === "RR UG") return currentAdjTempUgSub === "MUD" ? "RR UG MUD" : "RR UG ORE";
  return proj;
}

function getActiveAdjFinalBucket() {
  const proj = normProjectCode(currentAdjFinalProject) || "RR";
  if (proj === "RR UG") return currentAdjFinalUgSub === "MUD" ? "RR UG MUD" : "RR UG ORE";
  return proj;
}

function switchAdjTempProject(proj) {
  currentAdjTempProject = normProjectCode(proj) || "RR";
  renderAdjustmentSementaraPage();
}

function switchAdjTempUgSub(sub) {
  currentAdjTempUgSub = s(sub).trim().toUpperCase() === "MUD" ? "MUD" : "ORE";
  renderAdjustmentSementaraPage();
}

function switchAdjFinalTab(tabName) {
  currentAdjFinalTab = tabName === "lgsp" ? "lgsp" : tabName === "rim" ? "rim" : "rompad";
  renderAdjustmentFinalPage();
}

function switchAdjFinalProject(proj) {
  currentAdjFinalProject = normProjectCode(proj) || "RR";
  const mcInput = document.getElementById("adj-final-mc");
  if (mcInput) {
    mcInput.value = adjFinalMcByProject[getActiveAdjFinalBucket()] ?? 4;
  }
  renderAdjustmentFinalPage();
}

function switchAdjFinalUgSub(sub) {
  currentAdjFinalUgSub = s(sub).trim().toUpperCase() === "MUD" ? "MUD" : "ORE";
  const mcInput = document.getElementById("adj-final-mc");
  if (mcInput) {
    mcInput.value = adjFinalMcByProject[getActiveAdjFinalBucket()] ?? 4;
  }
  renderAdjustmentFinalPage();
}

function onAdjFinalMcInput() {
  const mcInput = document.getElementById("adj-final-mc");
  const bucket = getActiveAdjFinalBucket();
  const ym = activeAdjFinalMcMonthKey || "DEFAULT";
  if (mcInput) {
    const val = Number(mcInput.value);
    if (Number.isFinite(val)) {
      const clamped = Math.min(100, Math.max(0, val));
      adjFinalMcDrafts[`${bucket}|${ym}`] = clamped;
      adjFinalMcByProject[bucket] = clamped;
    }
  }
  renderAdjustmentFinalPage();
}

async function saveRompadMcSetting() {
  const bucket = getActiveAdjFinalBucket();
  const ym = activeAdjFinalMcMonthKey || "DEFAULT";
  const mcInput = document.getElementById("adj-final-mc");
  const mcPct = Number(mcInput ? mcInput.value : getEffectiveRompadMcPct(bucket, ym));
  if (!Number.isFinite(mcPct) || mcPct < 0 || mcPct > 100) {
    await appAlert({
      title: "Nilai MC% Tidak Valid",
      message: "Masukkan angka Moisture Content (MC %) antara 0 sampai 100.",
      tone: "error",
    });
    return;
  }

  const btn = document.getElementById("adj-final-mc-save-btn");
  const prevText = btn ? btn.textContent : "";
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Menyimpan...";
    }
    const res = await fetch("/api/rompad-mc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bucket,
        month_ym: ym,
        mc_pct: mcPct,
        truck_factors: Array.isArray(masterTruckFactors) && masterTruckFactors.length ? masterTruckFactors : null,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    masterRompadMcSettings = [
      data,
      ...masterRompadMcSettings.filter(
        (x) => !(normRompadBucket(x.bucket) === normRompadBucket(data.bucket) && s(x.month_ym).toUpperCase() === s(data.month_ym).toUpperCase())
      ),
    ];
    delete adjFinalMcDrafts[`${bucket}|${ym}`];
    adjFinalMcByProject[bucket] = Number(data.mc_pct);
    renderAdjustmentFinalPage();

    await appAlert({
      title: "MC% & Truck Factor Tersimpan",
      subtitle: `${getProjectTabLabel(bucket)} • ${formatMcPeriodShort(ym)}`,
      message: `Moisture Content ${Number(data.mc_pct)}% beserta Truck Factor aktif berhasil disimpan ke database.\nPerubahan Truck Factor atau MC% di bulan lain tidak akan mengubah bulan ini.`,
      tone: "success",
    });
  } catch (err) {
    await appAlert({
      title: "Gagal Menyimpan MC%",
      message: err.message || "Terjadi kesalahan saat menyimpan pengaturan MC%.",
      tone: "error",
    });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}

async function deleteRompadMcSetting() {
  const bucket = getActiveAdjFinalBucket();
  const ym = activeAdjFinalMcMonthKey || "DEFAULT";
  const savedRec = getSavedRompadMcRecord(bucket, ym, false);
  if (!savedRec) return;

  const periodLabel = formatMcPeriodShort(ym);
  const ok = await appConfirm({
    title: "Hapus MC% Tersimpan?",
    subtitle: `${getProjectTabLabel(bucket)} • ${periodLabel}`,
    message: `Pengaturan MC% (${Number(savedRec.mc_pct)}%) dan snapshot Truck Factor untuk ${getProjectTabLabel(bucket)} (${periodLabel}) akan dihapus.\nPerhitungan periode ini akan kembali memakai default (4%) & Truck Factor terbaru.`,
    confirmText: "Ya, Hapus MC%",
    danger: true,
  });
  if (!ok) return;

  const btn = document.getElementById("adj-final-mc-del-btn");
  const prevText = btn ? btn.textContent : "";
  try {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Menghapus...";
    }
    const qs = `bucket=${encodeURIComponent(bucket)}&month_ym=${encodeURIComponent(ym)}`;
    const res = await fetch(`/api/rompad-mc?${qs}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }

    masterRompadMcSettings = masterRompadMcSettings.filter(
      (x) => !(normRompadBucket(x.bucket) === bucket && s(x.month_ym).trim().toUpperCase() === ym.toUpperCase())
    );
    delete adjFinalMcDrafts[`${bucket}|${ym}`];
    adjFinalMcByProject[bucket] = getEffectiveRompadMcPct(bucket, ym);
    renderAdjustmentFinalPage();

    await appAlert({
      title: "MC% Tersimpan Dihapus",
      subtitle: `${getProjectTabLabel(bucket)} • ${periodLabel}`,
      message: `Pengaturan MC% untuk ${periodLabel} berhasil dihapus dan dikembalikan ke nilai default.`,
      tone: "success",
    });
  } catch (err) {
    await appAlert({
      title: "Gagal Menghapus MC%",
      message: err.message || "Terjadi kesalahan saat menghapus pengaturan MC%.",
      tone: "error",
    });
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }
}

function applyAdjSearch(rows, inputId) {
  const q = norm(document.getElementById(inputId)?.value);
  if (!q) return rows;
  return rows.filter(
    (r) =>
      norm(r.oreline_id).includes(q) ||
      norm(r.project).includes(q) ||
      norm(r.material).includes(q) ||
      norm(r.hauler).includes(q) ||
      norm(r.destination).includes(q)
  );
}

function getDefaultCustomDateRange(scopedRows) {
  const dates = [...new Set(scopedRows.map((r) => r.date).filter(isValidYmd))].sort();
  if (dates.length) {
    const earliest = dates[0];
    const latest = dates[dates.length - 1];
    if (countDaysInclusive(earliest, latest) <= 7) {
      return { from: earliest, to: latest };
    }
    return { from: addDaysYmd(latest, -6), to: latest };
  }
  const today = new Date();
  const todayYmd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  return { from: addDaysYmd(todayYmd, -6), to: todayYmd };
}

function hydrateLgspFormFromState(scope, savedList) {
  const st = getSurveyState(scope);
  const fromEl = document.getElementById("adj-lgsp-date-from");
  const toEl = document.getElementById("adj-lgsp-date-to");
  const volEl = document.getElementById("adj-lgsp-volume");
  const denEl = document.getElementById("adj-lgsp-density");
  const prevEl = document.getElementById("adj-lgsp-prev-stock");
  const hintEl = document.getElementById("adj-lgsp-prev-hint");

  if (fromEl && fromEl.value !== st.dateFrom) fromEl.value = st.dateFrom;
  if (toEl && toEl.value !== st.dateTo) toEl.value = st.dateTo;
  if (volEl && volEl.value !== st.volume) volEl.value = st.volume;
  if (denEl && denEl.value !== st.density) denEl.value = st.density;
  if (prevEl && prevEl.value !== st.prevStock) prevEl.value = st.prevStock;

  if (hintEl) {
    const activeSaved = savedList.find((x) => x.id === String(st.selectedSurveyId)) || null;
    if (activeSaved && !st.dirty) {
      hintEl.textContent = `Tersimpan di database (${scope}: ${formatPeriodRangeLabel(activeSaved.week_start, activeSaved.week_end)})`;
    } else {
      const prevSurvey = findPrevSavedLgspSurvey(st.dateFrom, scope, activeSaved ? activeSaved.id : null);
      hintEl.textContent = prevSurvey
        ? `Otomatis dari survey ${scope} ${formatPeriodRangeLabel(prevSurvey.week_start, prevSurvey.week_end)} (${fmtTon(prevSurvey.survey_tonnage, 2)} T)`
        : `Belum ada survey ${scope} sebelumnya (isi manual jika ada stock awal)`;
    }
  }
}

function syncLgspSurveyPanel(scope, scopedAllRows) {
  const st = getSurveyState(scope);
  const savedList = getNormalizedSavedLgspSurveys(scope);

  const titleEl = document.getElementById("adj-lgsp-panel-title");
  if (titleEl) {
    titleEl.textContent = `Survey Periode ${scope} (Rentang Tanggal Custom)`;
  }

  if (!st.initialized || (!st.dateFrom && !st.dateTo)) {
    if (savedList.length) {
      const latest = savedList[0];
      st.selectedSurveyId = latest.id;
      st.dateFrom = latest.week_start;
      st.dateTo = latest.week_end;
      st.volume = String(latest.volume);
      st.density = String(latest.density);
      st.prevStock = String(latest.prev_stock_tonnage);
      st.dirty = false;
    } else {
      const defRange = getDefaultCustomDateRange(scopedAllRows);
      st.selectedSurveyId = "NEW";
      st.dateFrom = defRange.from;
      st.dateTo = defRange.to;
      st.volume = "";
      st.density = "";
      st.prevStock = "";
      st.dirty = false;
    }
    st.initialized = true;
  } else if (!st.dirty && st.selectedSurveyId !== "NEW") {
    const matched = savedList.find((x) => x.id === String(st.selectedSurveyId));
    if (matched) {
      st.dateFrom = matched.week_start;
      st.dateTo = matched.week_end;
      st.volume = String(matched.volume);
      st.density = String(matched.density);
      st.prevStock = String(matched.prev_stock_tonnage);
    } else {
      st.selectedSurveyId = "NEW";
    }
  }

  const sel = document.getElementById("adj-lgsp-period-select");
  if (sel) {
    sel.replaceChildren();
    const newOpt = document.createElement("option");
    newOpt.value = "NEW";
    newOpt.textContent = "+ Periode Baru (Custom)";
    sel.appendChild(newOpt);

    savedList.forEach((sv) => {
      const opt = document.createElement("option");
      opt.value = sv.id;
      opt.textContent = `${formatPeriodRangeLabel(sv.week_start, sv.week_end)} ✓`;
      sel.appendChild(opt);
    });
    sel.value = savedList.some((sv) => sv.id === String(st.selectedSurveyId))
      ? String(st.selectedSurveyId)
      : "NEW";
  }

  hydrateLgspFormFromState(scope, savedList);

  const activeSaved = savedList.find((x) => x.id === String(st.selectedSurveyId)) || null;
  const activeFormSurvey = getActiveFormLgspSurvey(scope);
  const validRange = isValidYmd(st.dateFrom) && isValidYmd(st.dateTo) && st.dateFrom <= st.dateTo;
  const periodTotalTemp = validRange ? sumLgspTempInRange(scopedAllRows, st.dateFrom, st.dateTo) : 0;

  const rangeInfoEl = document.getElementById("adj-lgsp-range-info");
  if (rangeInfoEl) {
    if (!st.dateFrom || !st.dateTo) {
      rangeInfoEl.className = "text-xs text-muted";
      rangeInfoEl.textContent = "Pilih rentang Dari Tanggal dan Sampai Tanggal untuk menghitung periode.";
    } else if (!validRange) {
      rangeInfoEl.className = "text-xs text-red font-semibold";
      rangeInfoEl.textContent = "Dari Tanggal tidak boleh lebih besar dari Sampai Tanggal.";
    } else {
      const days = countDaysInclusive(st.dateFrom, st.dateTo);
      rangeInfoEl.className = "text-xs text-muted";
      rangeInfoEl.textContent = `Rentang aktif (${scope}): ${formatPeriodRangeLabel(st.dateFrom, st.dateTo)} (${days} hari)`;
    }
  }

  const badgeEl = document.getElementById("adj-lgsp-status-badge");
  if (badgeEl) {
    if (st.dirty) {
      badgeEl.className = "badge-dest";
      badgeEl.textContent = "Preview (Belum Disimpan)";
    } else if (activeSaved) {
      badgeEl.className = "badge-dest-emerald";
      badgeEl.textContent = "Tersimpan di Database";
    } else {
      badgeEl.className = "badge-dest";
      badgeEl.textContent = "Periode Baru";
    }
  }

  const calcSurveyEl = document.getElementById("adj-lgsp-calc-survey");
  const calcDiffEl = document.getElementById("adj-lgsp-calc-diff");
  const calcTempEl = document.getElementById("adj-lgsp-calc-temp");
  if (calcSurveyEl) calcSurveyEl.textContent = activeFormSurvey ? `${fmtTon(activeFormSurvey.survey_tonnage, 2)} T` : "-";
  if (calcDiffEl) {
    calcDiffEl.textContent = activeFormSurvey ? `${fmtTon(activeFormSurvey.diff_tonnage, 2)} T` : "-";
    calcDiffEl.className = `font-mono font-bold ${activeFormSurvey && activeFormSurvey.diff_tonnage < 0 ? "text-red" : "text-emerald"}`;
  }
  if (calcTempEl) calcTempEl.textContent = validRange ? `${fmtTon(periodTotalTemp, 2)} T` : "-";

  const delBtn = document.getElementById("adj-lgsp-delete-btn");
  if (delBtn) delBtn.classList.toggle("hidden", !activeSaved);

  const msgEl = document.getElementById("adj-lgsp-save-msg");
  if (msgEl) {
    msgEl.textContent =
      st.statusMsg ||
      "Rumus: Final = Tonase Sementara × Selisih / Total Tonase Sementara Periode • Adjust = Final − Tonase Sementara";
  }

  return { st, savedList, activeFormSurvey, validRange, periodTotalTemp };
}

function onLgspSavedPeriodChange() {
  const scope = getActiveSurveyScope();
  const st = getSurveyState(scope);
  const sel = document.getElementById("adj-lgsp-period-select");
  if (!sel) return;
  const val = sel.value;
  const savedList = getNormalizedSavedLgspSurveys(scope);
  st.statusMsg = "";

  if (val === "NEW") {
    const latestSaved = savedList[0] || null;
    const { lgspAllRows } = buildAdjustmentBufferData();
    const scopedAllRows = lgspAllRows.filter((r) => r.lgsp_scope === scope);
    let nextFrom = "";
    let nextTo = "";
    if (latestSaved) {
      nextFrom = addDaysYmd(latestSaved.week_end, 1);
      nextTo = addDaysYmd(nextFrom, 6);
    } else {
      const def = getDefaultCustomDateRange(scopedAllRows);
      nextFrom = def.from;
      nextTo = def.to;
    }
    const prevSurvey = findPrevSavedLgspSurvey(nextFrom, scope);
    st.selectedSurveyId = "NEW";
    st.dateFrom = nextFrom;
    st.dateTo = nextTo;
    st.volume = "";
    st.density = "";
    st.prevStock = prevSurvey ? String(Number(prevSurvey.survey_tonnage.toFixed(2))) : "";
    st.dirty = false;
  } else {
    const found = savedList.find((x) => x.id === String(val));
    if (found) {
      st.selectedSurveyId = found.id;
      st.dateFrom = found.week_start;
      st.dateTo = found.week_end;
      st.volume = String(found.volume);
      st.density = String(found.density);
      st.prevStock = String(found.prev_stock_tonnage);
      st.dirty = false;
    }
  }
  renderAdjustmentFinalPage();
}

function onLgspDateRangeChange() {
  const scope = getActiveSurveyScope();
  const st = getSurveyState(scope);
  const fromVal = s(document.getElementById("adj-lgsp-date-from")?.value).trim();
  const toVal = s(document.getElementById("adj-lgsp-date-to")?.value).trim();

  st.dateFrom = fromVal;
  st.dateTo = toVal;
  st.statusMsg = "";

  if (st.selectedSurveyId === "NEW" && !st.dirty && isValidYmd(fromVal)) {
    const prevSurvey = findPrevSavedLgspSurvey(fromVal, scope);
    st.prevStock = prevSurvey ? String(Number(prevSurvey.survey_tonnage.toFixed(2))) : "";
  }
  if (st.selectedSurveyId !== "NEW") {
    st.dirty = true;
  }
  renderAdjustmentFinalPage();
}

function onLgspSurveyInputChange() {
  const scope = getActiveSurveyScope();
  const st = getSurveyState(scope);
  st.dateFrom = s(document.getElementById("adj-lgsp-date-from")?.value).trim();
  st.dateTo = s(document.getElementById("adj-lgsp-date-to")?.value).trim();
  st.volume = document.getElementById("adj-lgsp-volume")?.value ?? "";
  st.density = document.getElementById("adj-lgsp-density")?.value ?? "";
  st.prevStock = document.getElementById("adj-lgsp-prev-stock")?.value ?? "";
  st.dirty = true;
  st.statusMsg = "";
  renderAdjustmentFinalPage();
}

async function saveLgspWeeklySurvey() {
  const scope = getActiveSurveyScope();
  const st = getSurveyState(scope);
  const fromYmd = s(document.getElementById("adj-lgsp-date-from")?.value).trim();
  const toYmd = s(document.getElementById("adj-lgsp-date-to")?.value).trim();
  const vol = parseOptionalNumber(document.getElementById("adj-lgsp-volume")?.value);
  const den = parseOptionalNumber(document.getElementById("adj-lgsp-density")?.value);
  const prevRaw = document.getElementById("adj-lgsp-prev-stock")?.value;
  const prev = s(prevRaw).trim() === "" ? 0 : parseOptionalNumber(prevRaw);

  const msgEl = document.getElementById("adj-lgsp-save-msg");
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd)) {
    if (msgEl) msgEl.textContent = "Isi Dari Tanggal dan Sampai Tanggal terlebih dahulu.";
    return;
  }
  if (fromYmd > toYmd) {
    if (msgEl) msgEl.textContent = "Dari Tanggal tidak boleh lebih besar dari Sampai Tanggal.";
    return;
  }
  if (vol == null || vol < 0) {
    if (msgEl) msgEl.textContent = "Isi Volume dengan angka >= 0 terlebih dahulu.";
    return;
  }
  if (den == null || den <= 0) {
    if (msgEl) msgEl.textContent = "Isi Density dengan angka > 0 terlebih dahulu.";
    return;
  }
  if (prev == null || prev < 0) {
    if (msgEl) msgEl.textContent = "Isi Stock Tonase Sebelumnya dengan angka >= 0.";
    return;
  }

  const btn = document.getElementById("adj-lgsp-save-btn");
  if (btn) btn.disabled = true;
  if (msgEl) msgEl.textContent = `Menyimpan survey ${scope} ke database...`;

  const editId =
    st.selectedSurveyId !== "NEW" && /^\d+$/.test(String(st.selectedSurveyId))
      ? Number(st.selectedSurveyId)
      : null;

  try {
    const res = await fetch("/api/lgsp-surveys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: editId,
        scope,
        week_start: fromYmd,
        week_end: toYmd,
        volume: vol,
        density: den,
        prev_stock_tonnage: prev,
        truck_factors: Array.isArray(masterTruckFactors) && masterTruckFactors.length ? masterTruckFactors : null,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);

    const savedId = String(data.id);
    const savedScope = normSurveyScope(data.scope || scope);
    masterLgspSurveys = [
      { ...data, scope: savedScope },
      ...masterLgspSurveys.filter(
        (x) => String(x.id) !== savedId && !(normSurveyScope(x.scope) === savedScope && s(x.week_start).slice(0, 10) === data.week_start)
      ),
    ].sort((a, b) => s(b.week_start).localeCompare(s(a.week_start)));

    st.selectedSurveyId = savedId;
    st.dateFrom = data.week_start;
    st.dateTo = data.week_end;
    st.volume = String(data.volume);
    st.density = String(data.density);
    st.prevStock = String(data.prev_stock_tonnage);
    st.dirty = false;
    st.statusMsg = `Survey ${savedScope} (${formatPeriodRangeLabel(data.week_start, data.week_end)}) berhasil disimpan ke database.`;
    renderAdjustmentFinalPage();
  } catch (err) {
    st.statusMsg = `Gagal menyimpan survey: ${err.message}`;
    if (msgEl) msgEl.textContent = st.statusMsg;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function deleteLgspWeeklySurvey() {
  const scope = getActiveSurveyScope();
  const st = getSurveyState(scope);
  const idStr = String(st.selectedSurveyId || "");
  if (!idStr || idStr === "NEW") return;
  const savedList = getNormalizedSavedLgspSurveys(scope);
  const target = savedList.find((x) => x.id === idStr);
  if (!target) return;

  const ok = await appConfirm({
    title: `Hapus Data Survey ${scope}?`,
    subtitle: `Periode ${formatPeriodRangeLabel(target.week_start, target.week_end)}`,
    message: `Data survey ${scope} periode ${formatPeriodRangeLabel(target.week_start, target.week_end)} akan dihapus dari database.`,
    confirmText: "Ya, Hapus",
    danger: true,
  });
  if (!ok) return;

  const btn = document.getElementById("adj-lgsp-delete-btn");
  if (btn) btn.disabled = true;

  try {
    const res = await fetch(`/api/lgsp-surveys/${encodeURIComponent(target.id)}`, { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);

    masterLgspSurveys = masterLgspSurveys.filter((x) => String(x.id) !== target.id);
    st.selectedSurveyId = "NEW";
    st.volume = "";
    st.density = "";
    const prevSurvey = findPrevSavedLgspSurvey(target.week_start, scope);
    st.prevStock = prevSurvey ? String(Number(prevSurvey.survey_tonnage.toFixed(2))) : "";
    st.dirty = false;
    st.statusMsg = `Data survey ${scope} periode ${formatPeriodRangeLabel(target.week_start, target.week_end)} telah dihapus.`;
    renderAdjustmentFinalPage();
  } catch (err) {
    st.statusMsg = `Gagal menghapus survey: ${err.message}`;
    const msgEl = document.getElementById("adj-lgsp-save-msg");
    if (msgEl) msgEl.textContent = st.statusMsg;
  } finally {
    if (btn) btn.disabled = false;
  }
}

function renderAdjustmentSementaraPage() {
  const body = document.getElementById("adj-temp-tbody");
  if (!body) return;

  const { rompadTemp, lgspOnlyTemp, rimTemp } = buildAdjustmentBufferData();
  const cntR = document.getElementById("cnt-adj-temp-rompad");
  const cntL = document.getElementById("cnt-adj-temp-lgsp");
  const cntRim = document.getElementById("cnt-adj-temp-rim");
  if (cntR) cntR.innerText = rompadTemp.length;
  if (cntL) cntL.innerText = lgspOnlyTemp.length;
  if (cntRim) cntRim.innerText = rimTemp.length;
  updateAdjustmentBadgesOnly();

  document.getElementById("adj-temp-tab-rompad")?.classList.toggle("active", currentAdjTempTab === "rompad");
  document.getElementById("adj-temp-tab-lgsp")?.classList.toggle("active", currentAdjTempTab === "lgsp");
  document.getElementById("adj-temp-tab-rim")?.classList.toggle("active", currentAdjTempTab === "rim");

  document.getElementById("adj-temp-proj-tabs")?.classList.toggle("hidden", currentAdjTempTab !== "rompad");

  const activeTempProj = normProjectCode(currentAdjTempProject) || "RR";
  currentAdjTempProject = activeTempProj;
  const activeTempBucket = getActiveAdjTempBucket();

  const rrTemp = rompadTemp.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR");
  const hrTemp = rompadTemp.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "HR");
  const ugOreTemp = rompadTemp.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR UG ORE");
  const ugMudTemp = rompadTemp.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR UG MUD");

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setTxt("cnt-adj-temp-rr", rrTemp.length);
  setTxt("cnt-adj-temp-hr", hrTemp.length);
  setTxt("cnt-adj-temp-ug", ugOreTemp.length + ugMudTemp.length);
  setTxt("cnt-adj-temp-ug-ore", ugOreTemp.length);
  setTxt("cnt-adj-temp-ug-mud", ugMudTemp.length);

  document.getElementById("adj-temp-proj-rr")?.classList.toggle("active", activeTempProj === "RR");
  document.getElementById("adj-temp-proj-hr")?.classList.toggle("active", activeTempProj === "HR");
  document.getElementById("adj-temp-proj-ug")?.classList.toggle("active", activeTempProj === "RR UG");
  document.getElementById("adj-temp-ug-sub-tabs")?.classList.toggle("hidden", !(currentAdjTempTab === "rompad" && activeTempProj === "RR UG"));
  document.getElementById("adj-temp-ug-ore")?.classList.toggle("active", currentAdjTempUgSub !== "MUD");
  document.getElementById("adj-temp-ug-mud")?.classList.toggle("active", currentAdjTempUgSub === "MUD");

  if (!syncState.loaded) {
    body.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-red italic">Data belum masuk dari server: ${esc(syncState.lastError || "Koneksi terputus")}</td></tr>`;
    return;
  }

  let baseRows = rrTemp;
  let emptyLabel = `ROMPAD ${getProjectTabLabel(activeTempBucket)}`;
  if (currentAdjTempTab === "rompad") {
    baseRows =
      activeTempBucket === "HR"
        ? hrTemp
        : activeTempBucket === "RR UG ORE"
        ? ugOreTemp
        : activeTempBucket === "RR UG MUD"
        ? ugMudTemp
        : rrTemp;
  } else if (currentAdjTempTab === "lgsp") {
    baseRows = lgspOnlyTemp;
    emptyLabel = "LGSP";
  } else {
    baseRows = rimTemp;
    emptyLabel = "RIM";
  }

  const filtered = applyAdjSearch(
    populateAndApply4Filters(baseRows, {
      year: "adj-temp-filter-year",
      month: "adj-temp-filter-month",
      date: "adj-temp-filter-date",
      oreline: "adj-temp-filter-oreline",
      shift: "adj-temp-filter-shift",
      truckType: "adj-temp-filter-truck-type",
    }),
    "adj-temp-search"
  );

  const totalLoad = filtered.reduce((acc, r) => acc + r.load, 0);
  const totalTon = filtered.reduce((acc, r) => acc + (r.tonnage_temp != null ? r.tonnage_temp : 0), 0);

  setTxt("adj-temp-kpi-rows", filtered.length);
  setTxt("adj-temp-kpi-load", totalLoad);
  setTxt("adj-temp-kpi-ton", `${fmtTon(totalTon)} T`);

  if (!filtered.length) {
    body.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-muted italic">Belum ada data ${esc(emptyLabel)} yang MATCH untuk filter ini.</td></tr>`;
    return;
  }

  body.innerHTML = filtered
    .map((r) => {
      const destCls = r.is_lgsp ? "badge-emerald" : "badge-orange";
      const tonHtml =
        r.tonnage_temp != null
          ? `<span class="font-semibold">${fmtTon(r.tonnage_temp)}</span>`
          : `<span class="text-red" title="Truck Factor belum diisi di menu Kelola Data Truk (Admin Input)">-</span>`;

      return `
        <tr>
          <td class="p-2.5 font-mono">${esc(r.date)}</td>
          <td class="p-2.5 text-center font-mono">${esc(r.shift)}</td>
          <td class="p-2.5 text-center font-mono font-bold">${esc(r.project)}</td>
          <td class="p-2.5 font-bold text-orange">${esc(r.oreline_id)}</td>
          <td class="p-2.5">${esc(r.material)}</td>
          <td class="p-2.5 font-mono font-semibold">${esc(r.hauler)}</td>
          <td class="p-2.5 text-center font-mono font-bold">${r.load}</td>
          <td class="p-2.5 text-right font-mono">${tonHtml}</td>
          <td class="p-2.5"><span class="${destCls}">${esc(r.destination)}</span></td>
          <td class="p-2.5 text-right font-mono text-muted">-</td>
        </tr>
      `;
    })
    .join("");
}

function renderAdjustmentFinalPage() {
  const head = document.getElementById("adj-final-thead");
  const body = document.getElementById("adj-final-tbody");
  if (!body) return;

  const isRompad = currentAdjFinalTab === "rompad";
  const isLgspTab = currentAdjFinalTab === "lgsp";
  const isRimTab = currentAdjFinalTab === "rim";
  const isSurveyTab = isLgspTab || isRimTab;
  const activeScope = getActiveSurveyScope();

  document.getElementById("adj-final-tab-rompad")?.classList.toggle("active", isRompad);
  document.getElementById("adj-final-tab-lgsp")?.classList.toggle("active", isLgspTab);
  document.getElementById("adj-final-tab-rim")?.classList.toggle("active", isRimTab);

  document.getElementById("adj-final-mc-box")?.classList.toggle("hidden", !isRompad);
  document.getElementById("adj-final-proj-tabs")?.classList.toggle("hidden", !isRompad);
  document.getElementById("adj-final-lgsp-panel")?.classList.toggle("hidden", !isSurveyTab);

  const descEl = document.getElementById("adj-final-desc");
  const kpiWmtLabel = document.getElementById("adj-final-kpi-wmt-label");
  const kpiDmtLabel = document.getElementById("adj-final-kpi-dmt-label");
  const activeFinalProj = normProjectCode(currentAdjFinalProject) || "RR";
  currentAdjFinalProject = activeFinalProj;
  const activeFinalBucket = getActiveAdjFinalBucket();

  if (descEl) {
    descEl.textContent = isSurveyTab
      ? `${activeScope} (1 baris per Date, Shift, Project, Oreline ID, ToM, Hauler, Destination): Survey periode rentang tanggal custom Volume × Density − Stock Sebelumnya.`
      : `ROMPAD ${getProjectTabLabel(activeFinalBucket)} (1 baris per Date, Shift, Project, Oreline ID, ToM, Hauler, Destination): Total Netto Timbangan / 1000 × (1 − MC%) per (Project, Date, Shift, Hauler) lalu dikurangi Tonnage Sementara.`;
  }
  if (kpiWmtLabel) kpiWmtLabel.textContent = isSurveyTab ? "Total Tonase Sementara" : "Netto Timbangan (WMT)";
  if (kpiDmtLabel) kpiDmtLabel.textContent = isSurveyTab ? "Total Final Tonnage" : "Total DMT Grup (Unik)";

  const { rompadFinal, lgspOnlyFinal, rimFinal, lgspAllRows, s2RompadGroups } = buildAdjustmentBufferData();
  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setTxt("cnt-adj-final-rompad", rompadFinal.length);
  setTxt("cnt-adj-final-lgsp", lgspOnlyFinal.length);
  setTxt("cnt-adj-final-rim", rimFinal.length);
  updateAdjustmentBadgesOnly();

  const rrFinal = rompadFinal.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR");
  const hrFinal = rompadFinal.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "HR");
  const ugOreFinal = rompadFinal.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR UG ORE");
  const ugMudFinal = rompadFinal.filter((r) => normRompadBucket(r.rompad_bucket || r.project) === "RR UG MUD");

  setTxt("cnt-adj-final-rr", rrFinal.length);
  setTxt("cnt-adj-final-hr", hrFinal.length);
  setTxt("cnt-adj-final-ug", ugOreFinal.length + ugMudFinal.length);
  setTxt("cnt-adj-final-ug-ore", ugOreFinal.length);
  setTxt("cnt-adj-final-ug-mud", ugMudFinal.length);

  document.getElementById("adj-final-proj-rr")?.classList.toggle("active", activeFinalProj === "RR");
  document.getElementById("adj-final-proj-hr")?.classList.toggle("active", activeFinalProj === "HR");
  document.getElementById("adj-final-proj-ug")?.classList.toggle("active", activeFinalProj === "RR UG");
  document.getElementById("adj-final-ug-sub-tabs")?.classList.toggle("hidden", !(isRompad && activeFinalProj === "RR UG"));
  document.getElementById("adj-final-ug-ore")?.classList.toggle("active", currentAdjFinalUgSub !== "MUD");
  document.getElementById("adj-final-ug-mud")?.classList.toggle("active", currentAdjFinalUgSub === "MUD");

  const rompadProjectBase =
    activeFinalBucket === "HR"
      ? hrFinal
      : activeFinalBucket === "RR UG ORE"
      ? ugOreFinal
      : activeFinalBucket === "RR UG MUD"
      ? ugMudFinal
      : rrFinal;

  activeAdjFinalMcMonthKey = resolveActiveRompadMcMonthKey(rompadProjectBase);
  const mcPeriodEl = document.getElementById("adj-final-mc-period");
  if (mcPeriodEl) mcPeriodEl.textContent = formatMcPeriodShort(activeAdjFinalMcMonthKey);
  const mcDelBtn = document.getElementById("adj-final-mc-del-btn");
  if (mcDelBtn) {
    const hasExactSavedMc = Boolean(getSavedRompadMcRecord(activeFinalBucket, activeAdjFinalMcMonthKey, false));
    mcDelBtn.classList.toggle("hidden", !hasExactSavedMc);
  }

  const mcInput = document.getElementById("adj-final-mc");
  const activeMcVal = getEffectiveRompadMcPct(activeFinalBucket, activeAdjFinalMcMonthKey);
  if (mcInput && document.activeElement !== mcInput) {
    mcInput.value = activeMcVal;
  }
  const shownPct = Number.isFinite(Number(mcInput ? mcInput.value : activeMcVal))
    ? Math.min(100, Math.max(0, Number(mcInput ? mcInput.value : activeMcVal)))
    : activeMcVal;
  const factor = 1 - shownPct / 100;
  const { wbGroupMap } = buildWeighbridgeDmtMap(
    (b, ym) => getEffectiveRompadMcPct(b, ym),
    s2RompadGroups
  );
  const mcFactorEl = document.getElementById("adj-final-mc-factor");
  if (mcFactorEl) mcFactorEl.textContent = `(× ${factor.toFixed(4)})`;

  if (head) {
    head.innerHTML = isSurveyTab
      ? `<tr>
          <th class="p-2.5">Date</th>
          <th class="p-2.5 text-center">Shift</th>
          <th class="p-2.5 text-center">Project</th>
          <th class="p-2.5">Oreline ID</th>
          <th class="p-2.5">Type of Material (ToM)</th>
          <th class="p-2.5">Hauler</th>
          <th class="p-2.5 text-center">Load</th>
          <th class="p-2.5 text-right">Tonnage Sementara</th>
          <th class="p-2.5">Destination</th>
          <th class="p-2.5 text-right">Adjust Tonnage</th>
          <th class="p-2.5 text-right">Final Tonnage</th>
        </tr>`
      : `<tr>
          <th class="p-2.5">Date</th>
          <th class="p-2.5 text-center">Shift</th>
          <th class="p-2.5 text-center">Project</th>
          <th class="p-2.5">Oreline ID</th>
          <th class="p-2.5">Type of Material (ToM)</th>
          <th class="p-2.5">Hauler</th>
          <th class="p-2.5 text-center">Load</th>
          <th class="p-2.5 text-right">Tonnage Sementara</th>
          <th class="p-2.5">Destination</th>
          <th class="p-2.5 text-right">Total DMT (${shownPct}%)</th>
          <th class="p-2.5 text-right">Adjust Tonnage</th>
          <th class="p-2.5 text-right">Final Tonnage</th>
        </tr>`;
  }

  const colCount = isSurveyTab ? 11 : 12;
  if (!syncState.loaded) {
    body.innerHTML = `<tr><td colspan="${colCount}" class="py-8 text-center text-red italic">Data belum masuk dari server: ${esc(syncState.lastError || "Koneksi terputus")}</td></tr>`;
    return;
  }

  if (isSurveyTab) {
    const scopedAllRows = lgspAllRows.filter((r) => r.lgsp_scope === activeScope);
    const { st, savedList, activeFormSurvey, validRange } = syncLgspSurveyPanel(activeScope, scopedAllRows);
    const filterBySelectedPeriod = document.getElementById("adj-lgsp-filter-period")?.checked;

    const scopedFinalRows = isRimTab ? rimFinal : lgspOnlyFinal;

    const rangeScoped =
      filterBySelectedPeriod && validRange
        ? scopedFinalRows.filter((r) => r.date >= st.dateFrom && r.date <= st.dateTo)
        : scopedFinalRows;

    const filtered = applyAdjSearch(
      populateAndApply4Filters(rangeScoped, {
        year: "adj-final-filter-year",
        month: "adj-final-filter-month",
        date: "adj-final-filter-date",
        oreline: "adj-final-filter-oreline",
        shift: "adj-final-filter-shift",
        truckType: "adj-final-filter-truck-type",
      }),
      "adj-final-search"
    );

    const periodTotalCache = new Map();
    const getPeriodTotal = (fromYmd, toYmd) => {
      const k = `${fromYmd}|${toYmd}`;
      if (!periodTotalCache.has(k)) {
        periodTotalCache.set(k, sumLgspTempInRange(scopedAllRows, fromYmd, toYmd));
      }
      return periodTotalCache.get(k);
    };

    const enrichedSurvey = filtered.map((r) => {
      const survey = findEffectiveSurveyForDate(r.date, activeFormSurvey, savedList, activeScope);
      const periodTotalTemp = survey ? getPeriodTotal(survey.week_start, survey.week_end) : 0;

      let finalTonnage = null;
      let adjustTonnage = null;
      if (survey && r.tonnage_temp != null && periodTotalTemp > 0) {
        finalTonnage = (r.tonnage_temp * survey.diff_tonnage) / periodTotalTemp;
        adjustTonnage = finalTonnage - r.tonnage_temp;
      }
      return { ...r, finalTonnage, adjustTonnage, survey };
    });

    const totalLoad = enrichedSurvey.reduce((acc, r) => acc + r.load, 0);
    const totalTempRaw = enrichedSurvey.reduce((acc, r) => acc + (r.tonnage_temp != null ? r.tonnage_temp : 0), 0);
    const hasAnyFinal = enrichedSurvey.some((r) => r.finalTonnage != null);
    const totalFinalSurvey = enrichedSurvey.reduce((acc, r) => acc + (r.finalTonnage != null ? r.finalTonnage : 0), 0);

    setTxt("adj-final-kpi-load", `${enrichedSurvey.length} / ${totalLoad}`);
    setTxt("adj-final-kpi-wmt", `${fmtTon(totalTempRaw, 2)} T`);
    setTxt("adj-final-kpi-dmt", hasAnyFinal ? `${fmtTon(totalFinalSurvey, 2)} T` : "-");

    if (!enrichedSurvey.length) {
      body.innerHTML = `<tr><td colspan="11" class="py-8 text-center text-muted italic">Belum ada data ${esc(activeScope)} yang MATCH untuk rentang tanggal / filter ini.</td></tr>`;
      return;
    }

    body.innerHTML = enrichedSurvey
      .map((r) => {
        const tonText = r.tonnage_temp != null ? fmtTon(r.tonnage_temp, 2) : "-";
        const adjHtml =
          r.adjustTonnage != null
            ? `<span class="font-bold text-orange">${fmtTon(Math.abs(r.adjustTonnage), 2)}</span>`
            : `<span class="text-muted" title="Isi rentang tanggal, Volume & Density terlebih dahulu">-</span>`;
        const finalHtml =
          r.finalTonnage != null
            ? `<span class="font-bold text-emerald">${fmtTon(r.finalTonnage, 2)}</span>`
            : `<span class="text-muted" title="Isi rentang tanggal, Volume & Density terlebih dahulu">-</span>`;

        return `
          <tr>
            <td class="p-2.5 font-mono">${esc(r.date)}</td>
            <td class="p-2.5 text-center font-mono">${esc(r.shift)}</td>
            <td class="p-2.5 text-center font-mono font-bold">${esc(r.project)}</td>
            <td class="p-2.5 font-bold text-orange">${esc(r.oreline_id)}</td>
            <td class="p-2.5">${esc(r.material)}</td>
            <td class="p-2.5 font-mono font-semibold">${esc(r.hauler)}</td>
            <td class="p-2.5 text-center font-mono font-bold">${r.load}</td>
            <td class="p-2.5 text-right font-mono">${tonText}</td>
            <td class="p-2.5"><span class="badge-emerald">${esc(r.destination)}</span></td>
            <td class="p-2.5 text-right font-mono">${adjHtml}</td>
            <td class="p-2.5 text-right font-mono">${finalHtml}</td>
          </tr>
        `;
      })
      .join("");
    return;
  }

  // ROMPAD Final: filter sesuai sub-tab aktif (RR / HR / UG ORE BLAST / UG MUD), lalu hitung Total DMT per (Bucket, Date, Shift, Hauler)
  const filtered = applyAdjSearch(
    populateAndApply4Filters(rompadProjectBase, {
      year: "adj-final-filter-year",
      month: "adj-final-filter-month",
      date: "adj-final-filter-date",
      oreline: "adj-final-filter-oreline",
      shift: "adj-final-filter-shift",
      truckType: "adj-final-filter-truck-type",
    }),
    "adj-final-search"
  );

  const totalLoad = filtered.reduce((acc, r) => acc + r.load, 0);
  setTxt("adj-final-kpi-load", `${filtered.length} / ${totalLoad}`);

  // Hitung total load per grup unik (Bucket, Date, Shift, Hauler) agar DMT dibagi proporsional per baris (selaras dengan Summary Adjustment)
  const rompadGroupLoadMap = new Map();
  for (const r of rompadProjectBase) {
    const gk = [norm(normRompadBucket(r.rompad_bucket || r.project)), norm(r.date), norm(r.shift), norm(r.hauler)].join("|");
    rompadGroupLoadMap.set(gk, (rompadGroupLoadMap.get(gk) || 0) + Number(r.load || 0));
  }

  const seenGroupKeys = new Set();
  let sumUniqueWmt = 0;
  let sumUniqueDmt = 0;

  const enriched = filtered.map((r) => {
    const gk = [norm(normRompadBucket(r.rompad_bucket || r.project)), norm(r.date), norm(r.shift), norm(r.hauler)].join("|");
    const wbGroup = wbGroupMap.get(gk) || null;
    if (wbGroup && !seenGroupKeys.has(gk)) {
      seenGroupKeys.add(gk);
      sumUniqueWmt += wbGroup.wmt;
      sumUniqueDmt += wbGroup.dmt;
    }
    const totalGroupLoad = rompadGroupLoadMap.get(gk) || Number(r.load || 0);
    const totalDmt = wbGroup && totalGroupLoad > 0 ? (wbGroup.dmt * Number(r.load || 0)) / totalGroupLoad : null;
    const adjustTonnage = totalDmt != null && r.tonnage_temp != null ? totalDmt - r.tonnage_temp : null;
    const finalTonnage = totalDmt;
    return { ...r, wbGroup, totalDmt, adjustTonnage, finalTonnage };
  });

  setTxt("adj-final-kpi-wmt", `${fmtTon(sumUniqueWmt)} T`);
  setTxt("adj-final-kpi-dmt", `${fmtTon(sumUniqueDmt)} T`);

  if (!enriched.length) {
    body.innerHTML = `<tr><td colspan="12" class="py-8 text-center text-muted italic">Belum ada data ROMPAD ${esc(getProjectTabLabel(activeFinalBucket))} yang MATCH (Tahap 1 &amp; 2) untuk filter ini.</td></tr>`;
    return;
  }

  body.innerHTML = enriched
    .map((r) => {
      const tonTempText = r.tonnage_temp != null ? fmtTon(r.tonnage_temp) : "-";
      const dmtText = r.totalDmt != null ? fmtTon(r.totalDmt) : "-";
      const finalText = r.finalTonnage != null ? fmtTon(r.finalTonnage) : "-";
      let adjHtml = `<span class="text-muted">-</span>`;
      if (r.adjustTonnage != null) {
        adjHtml = `<span class="font-bold text-orange">${fmtTon(Math.abs(r.adjustTonnage))}</span>`;
      }
      return `
        <tr>
          <td class="p-2.5 font-mono">${esc(r.date)}</td>
          <td class="p-2.5 text-center font-mono">${esc(r.shift)}</td>
          <td class="p-2.5 text-center font-mono font-bold">${esc(r.project)}</td>
          <td class="p-2.5 font-bold text-orange">${esc(r.oreline_id)}</td>
          <td class="p-2.5">${esc(r.material)}</td>
          <td class="p-2.5 font-mono font-semibold">${esc(r.hauler)}</td>
          <td class="p-2.5 text-center font-mono font-bold">${r.load}</td>
          <td class="p-2.5 text-right font-mono">${tonTempText}</td>
          <td class="p-2.5"><span class="badge-orange">${esc(r.destination)}</span></td>
          <td class="p-2.5 text-right font-mono font-semibold">${dmtText}</td>
          <td class="p-2.5 text-right font-mono">${adjHtml}</td>
          <td class="p-2.5 text-right font-mono font-bold text-emerald">${finalText}</td>
        </tr>
      `;
    })
    .join("");
}

// ============================================================================
// [BARU] Tahap 4C: Summary Adjustment Bulanan per (Bulan, Oreline_ID, Destination)
// Menggabungkan semua hasil Adjustment Final (ROMPAD + LGSP + RIM) dalam bulan yang sama
// menjadi 1 baris apabila Oreline_ID & Destination sama persis (mengabaikan tanggal, shift, hauler, ToM).
// ============================================================================
function buildAdjustmentSummaryRows() {
  const { rompadFinal, lgspOnlyFinal, rimFinal, lgspAllRows, s2RompadGroups } = buildAdjustmentBufferData();

  // 1. Hitung DMT map ROMPAD memakai MC% tersimpan per (Bucket, Bulan)
  const { wbGroupMap: allRompadDmtMap } = buildWeighbridgeDmtMap(
    (bucket, ym) => getEffectiveRompadMcPct(bucket, ym),
    s2RompadGroups
  );

  // Hitung total load per grup unik (Bucket, Date, Shift, Hauler) agar DMT dibagi proporsional tanpa double-counting antar destinasi
  const rompadGroupLoadMap = new Map();
  for (const r of rompadFinal) {
    const bucket = normRompadBucket(r.rompad_bucket || r.project);
    const gk = [norm(bucket), norm(r.date), norm(r.shift), norm(r.hauler)].join("|");
    rompadGroupLoadMap.set(gk, (rompadGroupLoadMap.get(gk) || 0) + Number(r.load || 0));
  }

  const flatFinalRows = [];

  for (const r of rompadFinal) {
    const bucket = normRompadBucket(r.rompad_bucket || r.project);
    const gk = [norm(bucket), norm(r.date), norm(r.shift), norm(r.hauler)].join("|");
    const wbGroup = allRompadDmtMap.get(gk) || null;
    const totalGroupLoad = rompadGroupLoadMap.get(gk) || Number(r.load || 0);
    const rowFinal = wbGroup && totalGroupLoad > 0 ? (wbGroup.dmt * Number(r.load || 0)) / totalGroupLoad : null;
    const rowAdjust = rowFinal != null && r.tonnage_temp != null ? rowFinal - r.tonnage_temp : null;

    flatFinalRows.push({
      date: r.date,
      month_ym: s(r.date).slice(0, 7),
      category: "ROMPAD",
      is_mud: bucket === "RR UG MUD",
      project: r.project,
      oreline_id: r.oreline_id,
      destination: r.destination,
      load: Number(r.load || 0),
      tonnage_temp: r.tonnage_temp,
      adjust_tonnage: rowAdjust,
      final_tonnage: rowFinal,
    });
  }

  // 2. Hitung Final & Adjust Tonnage untuk LGSP dan RIM berdasarkan survey periode masing-masing
  const pushSurveyRows = (rows, scope) => {
    const scopedAllRows = lgspAllRows.filter((x) => x.lgsp_scope === scope);
    const savedList = getNormalizedSavedLgspSurveys(scope);
    const activeFormSurvey = getActiveFormLgspSurvey(scope);
    const periodTotalCache = new Map();
    const getPeriodTotal = (fromYmd, toYmd) => {
      const k = `${fromYmd}|${toYmd}`;
      if (!periodTotalCache.has(k)) {
        periodTotalCache.set(k, sumLgspTempInRange(scopedAllRows, fromYmd, toYmd));
      }
      return periodTotalCache.get(k);
    };

    for (const r of rows) {
      const survey = findEffectiveSurveyForDate(r.date, activeFormSurvey, savedList, scope);
      const periodTotalTemp = survey ? getPeriodTotal(survey.week_start, survey.week_end) : 0;
      const rowFinal =
        survey && r.tonnage_temp != null && periodTotalTemp > 0
          ? (r.tonnage_temp * survey.diff_tonnage) / periodTotalTemp
          : null;
      const rowAdjust = rowFinal != null && r.tonnage_temp != null ? rowFinal - r.tonnage_temp : null;

      flatFinalRows.push({
        date: r.date,
        month_ym: s(r.date).slice(0, 7),
        category: scope,
        is_mud: false,
        project: r.project,
        oreline_id: r.oreline_id,
        destination: r.destination,
        load: Number(r.load || 0),
        tonnage_temp: r.tonnage_temp,
        adjust_tonnage: rowAdjust,
        final_tonnage: rowFinal,
      });
    }
  };

  pushSurveyRows(lgspOnlyFinal, "LGSP");
  pushSurveyRows(rimFinal, "RIM");

  // 3. Gabungkan menjadi 1 baris per (Bulan YYYY-MM, Oreline_ID, Destination) yang sama persis
  const summaryMap = new Map();
  for (const r of flatFinalRows) {
    const ym = /^\d{4}-\d{2}$/.test(r.month_ym) ? r.month_ym : "UNKNOWN";
    const key = [ym, norm(r.oreline_id), norm(r.destination)].join("|");
    if (!summaryMap.has(key)) {
      summaryMap.set(key, {
        month_ym: ym,
        year: ym.slice(0, 4),
        month: ym.slice(5, 7),
        oreline_id: r.oreline_id,
        destination: r.destination,
        categories: new Set(),
        projects: new Set(),
        has_mud: false,
        load: 0,
        tonnage_temp: 0,
        has_temp: false,
        final_tonnage: 0,
        has_final: false,
        partial_final: false,
        row_count: 0,
      });
    }
    const g = summaryMap.get(key);
    g.categories.add(r.category);
    if (r.project && r.project !== "-") g.projects.add(r.project);
    if (r.is_mud) g.has_mud = true;
    g.load += r.load;
    g.row_count += 1;
    if (r.tonnage_temp != null) {
      g.tonnage_temp += r.tonnage_temp;
      g.has_temp = true;
    }
    if (r.final_tonnage != null) {
      g.final_tonnage += r.final_tonnage;
      g.has_final = true;
    } else {
      g.partial_final = true;
    }
  }

  return [...summaryMap.values()]
    .map((g) => {
      const catList = [...g.categories];
      const primaryCat = catList.length === 1 ? catList[0] : catList.join(", ");
      const finalVal = g.has_final ? g.final_tonnage : null;
      const tempVal = g.has_temp ? g.tonnage_temp : null;
      const adjVal = finalVal != null && tempVal != null ? finalVal - tempVal : null;
      return {
        month_ym: g.month_ym,
        year: g.year,
        month: g.month,
        month_label: g.month_ym !== "UNKNOWN" ? formatMonthLabel(g.month_ym) : "-",
        category: primaryCat,
        project: [...g.projects].join(", ") || "-",
        oreline_id: g.oreline_id,
        destination: g.destination,
        has_mud: g.has_mud,
        load: g.load,
        tonnage_temp: tempVal,
        adjust_tonnage: adjVal,
        final_tonnage: finalVal,
        partial_final: g.has_final && g.partial_final,
        row_count: g.row_count,
      };
    })
    .sort(
      (a, b) =>
        s(b.month_ym).localeCompare(s(a.month_ym)) ||
        s(a.oreline_id).localeCompare(s(b.oreline_id)) ||
        s(a.destination).localeCompare(s(b.destination))
    );
}

function renderAdjustmentSummaryPage() {
  const body = document.getElementById("adj-sum-tbody");
  if (!body) return;

  const allSummary = buildAdjustmentSummaryRows();
  updateAdjustmentBadgesOnly();

  if (!syncState.loaded) {
    body.innerHTML = `<tr><td colspan="9" class="py-8 text-center text-red italic">Data belum masuk dari server: ${esc(syncState.lastError || "Koneksi terputus")}</td></tr>`;
    return;
  }

  const years = [...new Set(allSummary.map((r) => r.year).filter((y) => /^\d{4}$/.test(y)))].sort((a, b) => b.localeCompare(a));
  const fYear = populateSelectFilter("adj-sum-filter-year", years, "Semua Tahun");

  const months = [
    ...new Set(
      allSummary
        .filter((r) => fYear === "ALL" || r.year === fYear)
        .map((r) => r.month)
        .filter((m) => /^\d{2}$/.test(m))
    ),
  ].sort((a, b) => a.localeCompare(b));
  const fMonth = populateSelectFilter("adj-sum-filter-month", months, "Semua Bulan", (m) => MONTH_NAMES_ID[m] || m);

  const fCat = document.getElementById("adj-sum-filter-cat")?.value || "ALL";
  const ymScoped = allSummary.filter(
    (r) =>
      (fYear === "ALL" || r.year === fYear) &&
      (fMonth === "ALL" || r.month === fMonth) &&
      (fCat === "ALL" || r.category.includes(fCat))
  );

  const projects = [...new Set(ymScoped.map((r) => r.project).filter((v) => v && v !== "-"))].sort((a, b) => a.localeCompare(b));
  const dests = [...new Set(ymScoped.map((r) => r.destination).filter((v) => v && v !== "-"))].sort((a, b) => a.localeCompare(b));
  const fProj = populateSelectFilter("adj-sum-filter-project", projects, "Semua Project");
  const fDest = populateSelectFilter("adj-sum-filter-dest", dests, "Semua Destination");

  const q = norm(document.getElementById("adj-sum-search")?.value);
  const filtered = ymScoped.filter(
    (r) =>
      (fProj === "ALL" || r.project === fProj) &&
      (fDest === "ALL" || r.destination === fDest) &&
      (!q ||
        norm(r.oreline_id).includes(q) ||
        norm(r.destination).includes(q) ||
        norm(r.project).includes(q) ||
        norm(r.category).includes(q) ||
        norm(r.month_label).includes(q))
  );

  const totalLoad = filtered.reduce((acc, r) => acc + r.load, 0);
  const totalTemp = filtered.reduce((acc, r) => acc + (r.tonnage_temp != null ? r.tonnage_temp : 0), 0);
  const hasAnyFinal = filtered.some((r) => r.final_tonnage != null);
  const totalFinal = filtered.reduce((acc, r) => acc + (r.final_tonnage != null ? r.final_tonnage : 0), 0);

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setTxt("adj-sum-kpi-rows", `${filtered.length} / ${totalLoad}`);
  setTxt("adj-sum-kpi-temp", `${fmtTon(totalTemp, 2)} T`);
  setTxt("adj-sum-kpi-final", hasAnyFinal ? `${fmtTon(totalFinal, 2)} T` : "-");

  if (!filtered.length) {
    body.innerHTML = `<tr><td colspan="9" class="py-8 text-center text-muted italic">Belum ada data Summary Adjustment untuk filter ini.</td></tr>`;
    return;
  }

  body.innerHTML = filtered
    .map((r) => {
      const catBadgeCls = r.category === "ROMPAD" ? "badge-orange" : "badge-emerald";
      const destBadgeCls = r.category === "ROMPAD" ? "badge-orange" : "badge-emerald";
      const mudHint = r.has_mud ? ` <span class="badge-amber">MUD</span>` : "";
      const tonTempText = r.tonnage_temp != null ? fmtTon(r.tonnage_temp, 2) : "-";
      const adjHtml =
        r.adjust_tonnage != null
          ? `<span class="font-bold text-orange">${fmtTon(Math.abs(r.adjust_tonnage), 2)}</span>`
          : `<span class="text-muted">-</span>`;
      const finalHtml =
        r.final_tonnage != null
          ? `<span class="font-bold text-emerald">${fmtTon(r.final_tonnage, 2)}</span>${r.partial_final ? ` <span class="text-xs text-muted" title="Sebagian tanggal belum memiliki survey/DMT">*</span>` : ""}`
          : `<span class="text-muted" title="Lengkapi survey periode / timbangan di Adjustment Final">-</span>`;

      return `
        <tr>
          <td class="p-2.5 font-mono font-semibold">${esc(r.month_label)}</td>
          <td class="p-2.5 text-center"><span class="${catBadgeCls}">${esc(r.category)}</span>${mudHint}</td>
          <td class="p-2.5 text-center font-mono font-bold">${esc(r.project)}</td>
          <td class="p-2.5 font-bold text-orange">${esc(r.oreline_id)}</td>
          <td class="p-2.5"><span class="${destBadgeCls}">${esc(r.destination)}</span></td>
          <td class="p-2.5 text-center font-mono font-bold">${r.load}</td>
          <td class="p-2.5 text-right font-mono">${tonTempText}</td>
          <td class="p-2.5 text-right font-mono">${adjHtml}</td>
          <td class="p-2.5 text-right font-mono">${finalHtml}</td>
        </tr>
      `;
    })
    .join("");
}

function renderOreInventoryPage() {
  const summaryRows = buildAdjustmentSummaryRows();
  const readyEl = document.getElementById("ore-inv-ready-rows");
  if (readyEl) readyEl.innerText = summaryRows.length;
  updateAdjustmentBadgesOnly();
}
