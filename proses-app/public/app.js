let currentActivePage = "data";
let currentRawTab = "lapangan";
let v1StatusFilter = "ALL"; // "ALL" | "MISMATCH" | "MATCH"
let v1ViewMode = "rekap"; // "rekap" | "detail"
let isSyncing = false;
let pendingWeighbridgeFile = null;
let hasUnsavedWeighbridge = false;

let masterDataLapangan = [];
let masterDataStockpile = [];
let masterDataWeighbridge = [];
// [BARU] Simpan salinan data timbangan server agar preview CSV harian tidak menimpa tanggal lain
let serverWeighbridgeCache = [];
// [BARU] Tanggal fokus otomatis pada dropdown Halaman ROMPAD setelah impor CSV harian
let pendingRompadDateFocus = null;
let masterDataOrefeed = [];
let masterDataOrelines = [];
// [BARU] State master truk & library truck factor yang dimuat dari PostgreSQL (/api/truck-master)
let masterTruckTypes = [];
let masterTrucks = [];
let masterTruckFactors = [];
let truckMasterIndex = null;

let syncState = {
  loaded: false,
  lastSync: null,
  rawEntriesCount: 0,
  rawStockpileCount: 0,
  rawWeighbridgeCount: 0,
  rawOrelinesCount: 0,
  lastError: null,
};

const s = (v) => String(v ?? "");
const esc = (v) =>
  s(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (v) => s(v).trim().toLowerCase();
// [UPDATE] Normalisasi No.Unit menghapus spasi & tanda hubung agar "TD 9051", "TD-9051", dan "TD9051" cocok
const normTruckNo = (v) => s(v).trim().toLowerCase().replace(/[^a-z0-9]/g, "");
const compactTruckKey = (v) => s(v).trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

function resolvePitCode(r) {
  const intPit = norm(r.int_pit);
  const pitCode = norm(r.pit_code);
  const loc = norm(r.location);
  const ore = norm(r.oreline || r.oreline_id);

  if (loc.includes("ug") || /^prr-/i.test(ore)) {
    return "RR UG";
  }
  if (
    intPit === "rr" ||
    pitCode === "pa01" ||
    loc.includes("river reef") ||
    /(^|[_\s-])rr([_\s-]|$)/.test(ore)
  ) {
    return "RR";
  }
  if (
    intPit === "hr" ||
    pitCode === "pb01" ||
    loc.includes("hill reef") ||
    /(^|[_\s-])hr([_\s-]|$)/.test(ore)
  ) {
    return "HR";
  }
  return s(r.int_pit || r.pit_code || r.location).toUpperCase() || "-";
}

function isDirectLgspOrRim(destination) {
  const d = norm(destination);
  if (!d) return false;
  return (
    d === "lgsp" ||
    d === "rim" ||
    d.includes("lgsp") ||
    d.includes("rim") ||
    d.includes("lgsp/rim")
  );
}

// [BARU] Cadangan master tipe truk jika server belum merespons; normalnya membaca dari DB via /api/truck-master
const DEFAULT_TRUCK_TYPES_FALLBACK = [
  { code: "VOL", hauler_name: "ADT VOLVO", wb_class: "60T", aliases: ["VOL", "ADT VOL", "ADT VOLVO", "60T", "ADT 60T"] },
  { code: "CAT", hauler_name: "ADT CAT", wb_class: "40T", aliases: ["CAT", "ADT CAT", "40T", "ADT 40T"] },
  { code: "DT AKM", hauler_name: "DT AKM", wb_class: "20T", aliases: ["DT AKM", "AKM"] },
  { code: "DT FEED", hauler_name: "DT FEED", wb_class: "20T", aliases: ["DT FEED", "FEED"] },
  { code: "DT UG", hauler_name: "UT/DT UG", wb_class: "20T", aliases: ["DT UG", "DT UG/UT", "UT/DT UG", "DT UT", "UG/UT", "UG", "20T"] },
  { code: "DT MUD", hauler_name: "DT MUD", wb_class: "65T", aliases: ["DT MUD", "MUD", "65T"] },
  { code: "Wheel Loader", hauler_name: "Wheel Loader", wb_class: null, aliases: ["WHEEL LOADER", "WL"] },
];

// [BARU] Bangun indeks lookup cepat dari tabel master truck_types & trucks
function buildTruckMasterIndex(truckTypes, trucks) {
  const classToHauler = new Map();
  const classToHaulers = new Map();
  const codeToHauler = new Map();
  const listTypes = Array.isArray(truckTypes) && truckTypes.length ? truckTypes : DEFAULT_TRUCK_TYPES_FALLBACK;
  for (const t of listTypes) {
    const hauler = s(t.hauler_name || t.code).trim();
    if (!hauler) continue;
    codeToHauler.set(compactTruckKey(t.code), hauler);
    const keys = [t.code, t.hauler_name, t.wb_class, ...(Array.isArray(t.aliases) ? t.aliases : [])];
    for (const k of keys) {
      const ck = compactTruckKey(k);
      if (!ck) continue;
      if (!classToHauler.has(ck)) classToHauler.set(ck, hauler);
      if (!classToHaulers.has(ck)) classToHaulers.set(ck, new Set());
      classToHaulers.get(ck).add(hauler);
    }
  }
  const unitToHaulers = new Map();
  if (Array.isArray(trucks)) {
    for (const u of trucks) {
      const uk = normTruckNo(u.truck_no);
      const hauler = codeToHauler.get(compactTruckKey(u.truck_type_code)) || s(u.truck_type_code).trim();
      if (!uk || !hauler) continue;
      if (!unitToHaulers.has(uk)) unitToHaulers.set(uk, new Set());
      unitToHaulers.get(uk).add(hauler);
    }
  }
  return { classToHauler, classToHaulers, unitToHaulers };
}

const DEFAULT_TRUCK_MASTER_INDEX = buildTruckMasterIndex(DEFAULT_TRUCK_TYPES_FALLBACK, []);

// [UPDATE] Normalisasi Truck Type / Class berdasarkan database master truck_types (mis. VOL / 60T -> ADT VOLVO, CAT / 40T -> ADT CAT, DT UG / 20T -> UT/DT UG)
function canonicalTruckType(v) {
  const raw = s(v).trim().toUpperCase().replace(/\s+/g, " ");
  if (!raw || raw === "-") return raw === "-" ? "-" : "";
  const compact = compactTruckKey(raw);
  const idx = truckMasterIndex || DEFAULT_TRUCK_MASTER_INDEX;
  return idx.classToHauler.get(compact) || DEFAULT_TRUCK_MASTER_INDEX.classToHauler.get(compact) || raw;
}

// [BARU] Lookup Truck Type terhadap master database truck_types & trucks (cek Class dulu, lalu disambiguasi via No.Unit di tabel trucks bila Class sama)
function resolveTruckType(rawClass, rawUnit) {
  const idx = truckMasterIndex || DEFAULT_TRUCK_MASTER_INDEX;
  const ck = compactTruckKey(rawClass);
  const uk = normTruckNo(rawUnit);
  const classSet = ck ? ((idx.classToHaulers && idx.classToHaulers.get(ck)) || DEFAULT_TRUCK_MASTER_INDEX.classToHaulers.get(ck)) : null;
  if (classSet && classSet.size === 1) {
    return [...classSet][0];
  }
  if (uk) {
    const unitSet = idx.unitToHaulers.get(uk);
    if (unitSet && unitSet.size) {
      if (classSet && classSet.size > 1) {
        const matched = [...classSet].filter((h) => unitSet.has(h));
        if (matched.length) return matched[0];
      }
      if (unitSet.size === 1) return [...unitSet][0];
    }
  }
  if (ck) {
    const byClass = idx.classToHauler.get(ck) || DEFAULT_TRUCK_MASTER_INDEX.classToHauler.get(ck);
    if (byClass) return byClass;
  }
  return canonicalTruckType(rawClass);
}

// Normalisasi variasi penulisan Shift (Day/1/Siang -> DS, Night/2/Malam -> NS)
function normShift(v) {
  const sh = s(v).trim();
  if (!sh || sh === "-") return sh === "-" ? "-" : "";
  if (/^d/i.test(sh) || sh === "1" || /^siang|pagi/i.test(sh)) return "DS";
  if (/^n/i.test(sh) || sh === "2" || /^malam/i.test(sh)) return "NS";
  return sh.toUpperCase();
}

async function fetchVerifiedList(url) {
  const res = await fetch(url, { cache: "no-store" });
  const rawText = await res.text();
  let parsed = null;

  try {
    parsed = rawText ? JSON.parse(rawText) : [];
  } catch (e) {
    throw new Error(`Response ${url} bukan JSON valid: ${rawText.slice(0, 120)}`);
  }

  if (!res.ok) {
    const msg =
      (parsed && parsed.error && parsed.error.message) ||
      (parsed && parsed.message) ||
      `HTTP ${res.status}`;
    throw new Error(`${url} -> ${msg}`);
  }

  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && Array.isArray(parsed.data)
    ? parsed.data
    : null;

  if (!rows) {
    throw new Error(`Format data dari ${url} tidak sesuai (bukan array)`);
  }

  return rows;
}

function mapEntryRow(r) {
  return {
    ...r,
    id: r.id,
    oreline_raw_id: s(r.oreline_id ?? r.oreline).trim(),
    date: s(r.entry_date || r.date).slice(0, 10),
    shift: s(r.shift).trim() || "-",
    time: s(r.entry_time || r.time).slice(0, 5),
    oreline_id: s(r.oreline || r.oreline_id).trim() || "-",
    pit: resolvePitCode(r),
    truck_type: s(r.truck_type).trim() || "-",
    truck_number: s(r.truck_no || r.truck_number).trim() || "-",
    material: s(r.material).trim() || "-",
    destination: s(r.destination).trim() || "-",
    digger: s(r.digger).trim() || "-",
    operator: s(r.operator).trim() || "-",
    ore_spotter: s(r.ore_spotter).trim() || "-",
    is_late: Boolean(r.is_late),
    tonase:
      Number(
        r.tonase ??
          r.netto_ton ??
          (r.netto_kg != null ? Number(r.netto_kg) / 1000 : 0)
      ) || 0,
    status: s(r.status || "PENDING").trim().toUpperCase(),
    error_report: s(r.error_report).trim(),
  };
}

function mapStockpileRow(r) {
  return {
    ...r,
    id: r.id,
    oreline_raw_id: s(r.oreline_id ?? r.oreline).trim(),
    date: s(r.entry_date || r.date).slice(0, 10),
    shift: s(r.shift).trim() || "-",
    time: s(r.entry_time || r.time).slice(0, 5),
    oreline_id: s(r.oreline || r.oreline_id).trim() || "-",
    pit: resolvePitCode(r),
    truck_type: s(r.truck_type).trim() || "-",
    truck_number: s(r.truck_no || r.truck_number).trim() || "-",
    material: s(r.material).trim() || "-",
    destination: s(r.destination).trim() || "-",
    ore_checker: s(r.ore_checker).trim() || "-",
    is_late: Boolean(r.is_late),
    tonase: Number(r.tonase ?? r.volume ?? 0) || 0,
    status: s(r.status || "PENDING").trim().toUpperCase(),
    error_report: s(r.error_report).trim(),
  };
}

// [UPDATE] Mapping baris weighbridge memakai lookup master truk (resolveTruckType)
function mapWeighbridgeRow(r) {
  const rawNet = r.netto_kg != null ? Number(r.netto_kg) : Number(r.tonase || 0);
  const tonVal = Number.isNaN(rawNet) ? 0 : rawNet > 500 ? rawNet / 1000 : rawNet;
  const rawUnit = s(r.truck_no || r.truck_number || r.no_unit).trim();
  return {
    ...r,
    id: r.id,
    date: s(r.entry_date || r.date).slice(0, 10),
    shift: normShift(r.shift) || "-",
    truck_type: resolveTruckType(r.truck_type || r.class, rawUnit) || "-",
    truck_number: rawUnit || "-",
    netto_kg: r.netto_kg != null ? Number(r.netto_kg) : null,
    tonase: tonVal,
    status: s(r.status || "PENDING").trim().toUpperCase(),
    error_report: s(r.error_report).trim(),
  };
}

function formatMonthLabel(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
  if (isNaN(d)) return ym;
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" }).format(d);
}

function populateMonthFilter() {
  const sel = document.getElementById("global-month");
  if (!sel) return;
  const currentVal = sel.value || "ALL";
  const months = new Set();

  [...masterDataLapangan, ...masterDataStockpile, ...masterDataWeighbridge].forEach((r) => {
    const ym = s(r.date).slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) months.add(ym);
  });

  const sorted = [...months].sort((a, b) => b.localeCompare(a));
  sel.replaceChildren();

  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = "Semua Bulan";
  sel.appendChild(allOpt);

  sorted.forEach((ym) => {
    const opt = document.createElement("option");
    opt.value = ym;
    opt.textContent = formatMonthLabel(ym);
    sel.appendChild(opt);
  });

  sel.value = sorted.includes(currentVal) ? currentVal : "ALL";
}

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
    // [UPDATE] Ikut memuat /api/truck-master dan menyimpan salinan data timbangan server untuk merge preview harian
    const [rawEntries, rawStockpile, rawWb, rawOrelines, rawTruckMaster] = await Promise.all([
      fetchVerifiedList("/api/data/entries?limit=50000"),
      fetchVerifiedList("/api/data/stockpile_entries?limit=50000"),
      fetchVerifiedList("/api/data/weighbridge?limit=50000").catch(() => []),
      fetchVerifiedList("/api/orelines").catch(() => []),
      fetch("/api/truck-master", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    if (rawTruckMaster && Array.isArray(rawTruckMaster.truckTypes)) {
      masterTruckTypes = rawTruckMaster.truckTypes;
      masterTrucks = Array.isArray(rawTruckMaster.trucks) ? rawTruckMaster.trucks : [];
      masterTruckFactors = Array.isArray(rawTruckMaster.truckFactors) ? rawTruckMaster.truckFactors : [];
      truckMasterIndex = buildTruckMasterIndex(masterTruckTypes, masterTrucks);
    }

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
  const monthFilter = document.getElementById("global-month").value;
  const pitFilter = document.getElementById("global-pit").value;

  const filteredEntries = masterDataLapangan.filter((item) => {
    const d = s(item.date);
    const matchMonth = monthFilter === "ALL" || d.startsWith(monthFilter);
    const matchPit = pitFilter === "ALL" || s(item.pit).toUpperCase() === pitFilter;
    return matchMonth && matchPit;
  });

  const filteredStockpile = masterDataStockpile.filter((item) => {
    const d = s(item.date);
    const matchMonth = monthFilter === "ALL" || d.startsWith(monthFilter);
    const matchPit = pitFilter === "ALL" || s(item.pit).toUpperCase() === pitFilter;
    return matchMonth && matchPit;
  });

  return reconcileStage1(filteredEntries, filteredStockpile);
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

function updateValidationBadgesOnly() {
  const { lapanganRows, surplusStockpileRows, groupRows } = getStage1Reconciled();
  const detailRows = [...lapanganRows, ...surplusStockpileRows];
  const activeRows = v1ViewMode === "detail" ? detailRows : groupRows;
  const mismatchCount = activeRows.filter((r) => r.status === "MISMATCH").length;

  const { rompadGroups, lgspGroups } = getStage2Reconciled();
  const rompadMismatchCount = rompadGroups.filter((g) => g.status === "MISMATCH").length;

  const badge = document.getElementById("badge-v1-mismatch");
  if (badge) badge.innerText = mismatchCount;

  const badgeV2 = document.getElementById("badge-v2-mismatch");
  if (badgeV2) badgeV2.innerText = rompadMismatchCount;

  const rompadBadge = document.getElementById("badge-rompad-count");
  if (rompadBadge) rompadBadge.innerText = rompadGroups.length;

  const lgspBadge = document.getElementById("badge-lgsp-count");
  if (lgspBadge) lgspBadge.innerText = lgspGroups.length;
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

// Isi opsi dropdown filter secara dinamis sambil mempertahankan pilihan sebelumnya jika masih tersedia
function populateSelectFilter(selectId, values, defaultLabel) {
  const el = document.getElementById(selectId);
  if (!el) return "ALL";
  const prev = el.value || "ALL";
  const unique = [...new Set(values.map((v) => s(v).trim()).filter((v) => v && v !== "-"))];
  el.replaceChildren();
  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = defaultLabel;
  el.appendChild(allOpt);
  unique.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = v;
    el.appendChild(opt);
  });
  el.value = unique.includes(prev) ? prev : "ALL";
  return el.value;
}

// Terapkan 4 filter (Tanggal, Oreline_ID, Shift, Truck Type) pada daftar baris Validasi 1 / 2
function populateAndApply4Filters(rows, ids) {
  const dates = [...new Set(rows.map((r) => s(r.date).trim()).filter(Boolean))].sort((a, b) => b.localeCompare(a));
  const orelines = [...new Set(rows.map((r) => s(r.oreline_id).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );
  const shifts = [...new Set(rows.map((r) => s(r.shift).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );
  const truckTypes = [...new Set(rows.map((r) => s(r.truck_type).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );

  const fDate = populateSelectFilter(ids.date, dates, "Semua Tanggal");
  const fOl = populateSelectFilter(ids.oreline, orelines, "Semua Oreline_ID");
  const fShift = populateSelectFilter(ids.shift, shifts, "Semua Shift");
  const fTT = populateSelectFilter(ids.truckType, truckTypes, "Semua Truck Type");

  return rows.filter(
    (r) =>
      (fDate === "ALL" || s(r.date).trim() === fDate) &&
      (fOl === "ALL" || s(r.oreline_id).trim() === fOl) &&
      (fShift === "ALL" || norm(r.shift) === norm(fShift)) &&
      (fTT === "ALL" || norm(r.truck_type) === norm(fTT))
  );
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

  const elTotal = document.getElementById("v1-kpi-total");
  const elMismatch = document.getElementById("v1-kpi-mismatch");
  const elMatch = document.getElementById("v1-kpi-match");
  const elBadge = document.getElementById("badge-v1-mismatch");

  if (elTotal) elTotal.innerText = allRows.length;
  if (elMismatch) elMismatch.innerText = mismatchRows.length;
  if (elMatch) elMatch.innerText = matchRows.length;
  if (elBadge) elBadge.innerText = mismatchRows.length;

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

// Validasi Tahap 2: Pengelompokan (Date, Shift, Oreline_ID, Truck Type) & Validasi 5 Parameter (Date, Shift, Truck Type, Truck Number, Load)
function reconcileStage2(entriesList, stockpileList, weighbridgeList) {
  const validAll = reconcileStage1(entriesList, stockpileList).lapanganRows.filter((r) => r.status === "MATCH");
  const rompadRaw = validAll.filter((r) => !isDirectLgspOrRim(r.destination));
  const lgspRaw = validAll.filter((r) => isDirectLgspOrRim(r.destination));

  // [UPDATE] Kunci pencocokan Validasi 2 memakai resolveTruckType (lookup Class & No.Unit ke database master truk)
  const olKey = (r) => norm(r.oreline_raw_id || r.oreline_id);
  const key4Of = (date, shift, truckType, truckNo) =>
    [norm(date), norm(normShift(shift)), norm(resolveTruckType(truckType, truckNo)), normTruckNo(truckNo)].join("|");

  // Kelompokkan ROMPAD berdasarkan (Date, Shift, Oreline_ID, Truck Type)
  const rompadGroupMap = new Map();
  for (const r of rompadRaw) {
    const sh = normShift(r.shift) || "-";
    const tt = resolveTruckType(r.truck_type, r.truck_number) || "-";
    const k = [norm(r.date), norm(sh), olKey(r), norm(tt)].join("|");
    if (!rompadGroupMap.has(k)) {
      rompadGroupMap.set(k, {
        date: r.date,
        shift: sh,
        oreline_id: r.oreline_id,
        oreline_raw_id: r.oreline_raw_id,
        pit: r.pit,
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

  // Kelompokkan LGSP / RIM berdasarkan (Date, Shift, Oreline_ID, Truck Type)
  const lgspGroupMap = new Map();
  for (const r of lgspRaw) {
    const sh = normShift(r.shift) || "-";
    const tt = resolveTruckType(r.truck_type, r.truck_number) || "-";
    const k = [norm(r.date), norm(sh), olKey(r), norm(tt)].join("|");
    if (!lgspGroupMap.has(k)) {
      lgspGroupMap.set(k, {
        date: r.date,
        shift: sh,
        oreline_id: r.oreline_id,
        pit: r.pit,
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

  // [BARU] Auto-fokus dropdown tanggal ke tanggal CSV yang baru di-upload (user tetap bisa pilih Semua Tanggal kapan saja)
  if (pendingRompadDateFocus) {
    const dateSel = document.getElementById("v2-rompad-filter-date");
    if (dateSel) {
      const exists = [...dateSel.options].some((o) => o.value === pendingRompadDateFocus);
      if (!exists) {
        const tmp = document.createElement("option");
        tmp.value = pendingRompadDateFocus;
        tmp.textContent = pendingRompadDateFocus;
        dateSel.appendChild(tmp);
      }
      dateSel.value = pendingRompadDateFocus;
    }
    pendingRompadDateFocus = null;
  }

  const rompadGroups = populateAndApply4Filters(allRompadGroups, {
    date: "v2-rompad-filter-date",
    oreline: "v2-rompad-filter-oreline",
    shift: "v2-rompad-filter-shift",
    truckType: "v2-rompad-filter-truck-type",
  });

  const lgspGroups = populateAndApply4Filters(allLgspGroups, {
    date: "v2-lgsp-filter-date",
    oreline: "v2-lgsp-filter-oreline",
    shift: "v2-lgsp-filter-shift",
    truckType: "v2-lgsp-filter-truck-type",
  });

  let rompadMismatchCount = 0;
  let totalValidTon = 0;

  if (rompadBody) {
    if (!rompadGroups.length) {
      rompadBody.innerHTML = `<tr><td colspan="9" class="py-6 text-center text-muted italic">Belum ada data destinasi selain LGSP/RIM untuk filter ini.</td></tr>`;
    } else {
      rompadBody.innerHTML = rompadGroups
        .map((g) => {
          const tonInternal = Number(g.ton_internal || 0);
          const hasWb = Boolean(g.has_wb);
          const tonWb = hasWb ? Number(g.ton_wb || 0) : 0;
          const isMatch = g.status === "MATCH";
          const isWaiting = g.status === "WAITING";

          if (g.status === "MISMATCH") rompadMismatchCount += 1;
          totalValidTon += hasWb ? tonWb : tonInternal;

          const ttHint =
            g.truck_type_raw && norm(g.truck_type_raw) !== norm(g.truck_type)
              ? ` <span class="text-muted">(${esc(g.truck_type_raw)})</span>`
              : "";
          // [UPDATE] Status netral MENUNGGU CSV untuk tanggal tanpa CSV; MATCH & MISMATCH tetap bersih tanpa label kunci
          const loadCls = isMatch ? "badge-emerald" : isWaiting ? "badge" : "badge-red";
          const loadIntHtml = `<span class="${loadCls}">${g.load_internal}</span>`;
          const loadWbHtml = `<span class="${loadCls}">${isWaiting ? "-" : g.load_wb}</span>`;
          const statusBadge = isMatch
            ? `<span class="badge-emerald">MATCH</span>`
            : isWaiting
            ? `<span class="badge">MENUNGGU CSV</span>`
            : `<span class="badge-red">MISMATCH</span>`;
          const noteCls = isWaiting ? "text-muted" : "text-red";

          return `
            <tr>
              <td class="p-2.5 font-mono">${esc(g.date)} • ${esc(g.shift)}</td>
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
  } else {
    rompadMismatchCount = allRompadGroups.filter((g) => g.status === "MISMATCH").length;
    totalValidTon += allRompadGroups.reduce((acc, g) => acc + (g.has_wb ? Number(g.ton_wb || 0) : Number(g.ton_internal || 0)), 0);
  }

  if (lgspBody) {
    if (!lgspGroups.length) {
      lgspBody.innerHTML = `<tr><td colspan="8" class="py-6 text-center text-muted italic">Belum ada data destinasi LGSP / RIM untuk filter ini.</td></tr>`;
    } else {
      lgspBody.innerHTML = lgspGroups
        .map((g) => {
          const tonVal = Number(g.tonase || 0);
          totalValidTon += tonVal;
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
  } else {
    totalValidTon += allLgspGroups.reduce((acc, g) => acc + Number(g.tonase || 0), 0);
  }

  if (badgeV2) badgeV2.innerText = allRompadGroups.filter((g) => g.status === "MISMATCH").length;
  if (masterTonEl) masterTonEl.innerText = `${totalValidTon.toFixed(1)} Ton`;
}

function switchPage(pageId) {
  document.querySelectorAll(".page-section").forEach((el) => el.classList.add("hidden"));
  const target = document.getElementById("page-" + pageId);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".nav-item").forEach((el) => {
    el.classList.remove("active");
  });

  const activeNav = document.getElementById("nav-" + pageId);
  if (activeNav) {
    activeNav.classList.add("active");
  }

  currentActivePage = pageId;
  if (pageId === "data") loadDataFromServer();
  if (pageId === "validasi-1") runValidasiTahap1();
  if (pageId === "validasi-2" || pageId === "rompad" || pageId === "lgsp") {
    renderValidasi2AndSubpages();
  }
  if (pageId === "orefeed") renderOrefeedPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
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
  const search = norm(document.getElementById("raw-search").value);
  const monthFilter = document.getElementById("global-month").value;
  const pitFilter = document.getElementById("global-pit").value;
  if (!head || !body) return;

  if (!syncState.loaded && currentRawTab !== "orefeed") {
    head.innerHTML = "";
    body.innerHTML = `<tr><td class="py-8 text-center text-red italic">Data belum masuk dari server: ${s(syncState.lastError || "Periksa koneksi backend")}</td></tr>`;
    return;
  }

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

    const rows = getValidatedLapanganRows().filter(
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
      body.innerHTML = `<tr><td colspan="13" class="py-8 text-center text-muted italic">Tidak ada data lapangan masuk untuk filter ini (coba pilih "Semua Bulan").</td></tr>`;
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

    const stkRows = masterDataStockpile.filter((i) => {
      const matchMonth = monthFilter === "ALL" || s(i.date).startsWith(monthFilter);
      const matchPit = pitFilter === "ALL" || s(i.pit).toUpperCase() === pitFilter;
      const matchSearch =
        !search ||
        norm(i.oreline_id).includes(search) ||
        norm(i.pit).includes(search) ||
        norm(i.truck_type).includes(search) ||
        norm(i.truck_number).includes(search) ||
        norm(i.material).includes(search) ||
        norm(i.destination).includes(search) ||
        norm(i.ore_checker).includes(search);
      return matchMonth && matchPit && matchSearch;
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

function renderOrefeedPage() {
  document.getElementById("orefeed-table-body").innerHTML = `<tr><td colspan="4" class="py-8 text-center text-muted italic">Belum ada data orefeed & rehandling.</td></tr>`;
}

function closeCorrectionModal() {
  document.getElementById("correction-modal").classList.remove("flex");
}

const WB_NORM = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const WB_ALIAS = {
  entry_date: ["date", "tanggal", "tgl", "tgltimbang", "tanggaltimbang", "datetime", "datein", "dateout", "entrydate"],
  shift: ["shift", "sh"],
  truck_type: ["class", "trucktype", "jenistruck", "jenistruk", "tipetruck", "tipetruk", "type", "tipe", "jenis", "classunit", "unittype", "vehicletype"],
  truck_no: ["trucknumber", "trucknomor", "nomortruk", "notruk", "truckno", "nopol", "nopolisi", "unit", "nounit", "unitno", "nolambung", "lambung", "truckid", "nodt", "dt", "vehicle", "equipment"],
  netto_kg: ["netto", "net", "nettokg", "nettoorekg", "beratnetto", "netweight", "beratbersih", "berat", "tonase", "wmt", "kg"],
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

// [BARU] Fungsi baca baris CSV khusus 4 kolom wajib validasi (Date, Shift, Class, No.Unit) + opsional Netto (untuk Adjustment):
// - if not empty -> looping lanjut terus ke baris berikutnya
// - if empty     -> berhenti (break), data dianggap sudah selesai di baris tersebut
function extractWeighbridgeRowsUntilEmpty(matrix, headerRowIdx, colIdx) {
  const extracted = [];
  let rowIdx = headerRowIdx + 1;

  while (rowIdx < matrix.length) {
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
    extracted.push({
      rowNum: rowIdx + 1,
      rawDate,
      rawShift,
      rawClass,
      rawUnit,
      rawNetto,
    });
    rowIdx += 1;
  }

  return extracted;
}

// [UPDATE] Membaca hanya 4 kolom kunci validasi + opsional Netto lalu berhenti otomatis pada baris kosong pertama
function parseWeighbridgeArrayBuffer(buf) {
  if (typeof XLSX === "undefined") {
    throw new Error("Library XLSX belum termuat di browser");
  }
  const u8 = new Uint8Array(buf);
  const looksBinary = (u8[0] === 0x50 && u8[1] === 0x4b) || (u8[0] === 0xd0 && u8[1] === 0xcf);
  let wb;
  if (looksBinary) {
    wb = XLSX.read(buf, { type: "array", raw: true });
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
  for (const name of wb.SheetNames) {
    const m = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null });
    if (m.some((r) => Array.isArray(r) && r.some((c) => c != null && String(c).trim() !== ""))) {
      matrix = m;
      break;
    }
  }
  if (!matrix.length) throw new Error("File kosong");

  const allAliases = Object.values(WB_ALIAS).flat();
  const findHeaderRow = (minMatches) => matrix.findIndex((row) => {
    if (!Array.isArray(row)) return false;
    const matches = row.filter((cell) => cell != null && allAliases.includes(WB_NORM(cell)));
    return matches.length >= minMatches;
  });

  let headerRowIdx = findHeaderRow(3);
  if (headerRowIdx === -1) headerRowIdx = findHeaderRow(2);
  if (headerRowIdx === -1) {
    headerRowIdx = matrix.findIndex((row) => Array.isArray(row) && row.some((c) => c != null && String(c).trim() !== ""));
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

  const extractedRows = extractWeighbridgeRowsUntilEmpty(matrix, headerRowIdx, colIdx);
  if (!extractedRows.length) throw new Error("Tidak ada baris data setelah header");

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
    ok.push(mapWeighbridgeRow({
      id: idx + 1,
      entry_date: d,
      shift: sh,
      truck_type: tt,
      truck_no: tn,
      netto_kg: isNaN(net) ? null : net,
      status: "PENDING",
      error_report: "",
    }));
  });

  if (!ok.length) {
    throw new Error(`Semua baris gagal diproses (${bad.length} dilewati): ${bad.slice(0, 3).join("; ")}`);
  }
  return { ok, bad };
}

function setWeighbridgePreviewButtons(show) {
  const saveBtn = document.getElementById("wb-save-btn");
  const discardBtn = document.getElementById("wb-discard-btn");
  if (saveBtn) saveBtn.classList.toggle("hidden", !show);
  if (discardBtn) discardBtn.classList.toggle("hidden", !show);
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

    // [UPDATE] Gabungkan preview CSV hanya untuk tanggal di file (tanggal lain di server tetap utuh & tidak berubah)
    const { ok, bad } = parseWeighbridgeArrayBuffer(buf);
    const csvDates = [...new Set(ok.map((r) => s(r.date).trim()).filter(Boolean))].sort();
    const csvDateSet = new Set(csvDates);

    // Lindungi tanggal yang sudah 100% MATCH di server agar preview tidak mengubahnya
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
    const previewNewRows = ok.filter((r) => !alreadyMatchedDates.has(s(r.date).trim()));

    pendingWeighbridgeFile = file;
    hasUnsavedWeighbridge = true;
    masterDataWeighbridge = [...keptServerRows, ...previewNewRows];
    if (csvDates.length) {
      pendingRompadDateFocus = csvDates[0];
    }

    populateMonthFilter();
    updateValidationBadgesOnly();
    renderValidasi2AndSubpages();
    setWeighbridgePreviewButtons(true);

    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = bad.length ? `, ${bad.length} baris dilewati` : "";
      const keptInfo = alreadyMatchedDates.size
        ? ` (tanggal ${[...alreadyMatchedDates].join(", ")} sudah MATCH di server sehingga tetap dipertahankan)`
        : "";
      statusEl.textContent = `Preview lokal "${file.name}" (${csvDates.join(", ")}): ${ok.length} baris terbaca${skipInfo}${keptInfo}. Klik "Simpan ke Server" jika sudah sesuai.`;
    }
  } catch (err) {
    console.error("Gagal membaca file weighbridge:", err);
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Gagal membaca "${file.name}": ${err.message}`;
    }
    alert("Gagal membaca file weighbridge: " + err.message);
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
    alert("Belum ada file timbangan lokal yang siap disimpan.");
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

    const buf = await file.arrayBuffer();
    const res = await fetch(`/api/weighbridge/upload?name=${encodeURIComponent(file.name)}`, {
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
    hasUnsavedWeighbridge = false;
    setWeighbridgePreviewButtons(false);

    await loadDataFromServer(true);
    renderValidasi2AndSubpages();

    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      const skipInfo = data.dilewati ? `, ${data.dilewati} baris dilewati` : "";
      const keptDates = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
        ? ` • Tanggal ${data.tanggal_terlindungi.join(", ")} sudah MATCH sehingga dipertahankan.`
        : "";
      statusEl.textContent = `Tersimpan "${file.name}": ${data.masuk || 0} baris masuk${skipInfo}. Total di server: ${masterDataWeighbridge.length} baris.${keptDates}`;
    }

    const skipMsg = data.dilewati
      ? `\nDilewati: ${data.dilewati} baris (${(data.contoh_dilewati || []).join(", ")})`
      : "";
    const keptMsg = Array.isArray(data.tanggal_terlindungi) && data.tanggal_terlindungi.length
      ? `\nTanggal ${data.tanggal_terlindungi.join(", ")} sudah MATCH di server sehingga tidak ditimpa.`
      : "";
    alert(`Berhasil disimpan ke server: ${data.masuk || 0} baris masuk.${skipMsg}${keptMsg}`);
  } catch (err) {
    console.error("Gagal simpan weighbridge:", err);
    if (statusEl) {
      statusEl.dataset.customMsg = "1";
      statusEl.textContent = `Gagal simpan "${file.name}": ${err.message}`;
    }
    alert("Gagal simpan weighbridge: " + err.message);
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = prevText;
    }
  }
}

async function discardLocalWeighbridge() {
  pendingWeighbridgeFile = null;
  hasUnsavedWeighbridge = false;
  setWeighbridgePreviewButtons(false);
  const statusEl = document.getElementById("wb-upload-status");
  if (statusEl) delete statusEl.dataset.customMsg;
  await loadDataFromServer(true);
  renderValidasi2AndSubpages();
}

async function clearServerWeighbridge() {
  if (!confirm("Hapus semua data timbangan yang tersimpan di server?")) return;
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
    hasUnsavedWeighbridge = false;
    setWeighbridgePreviewButtons(false);
    if (statusEl) delete statusEl.dataset.customMsg;
    await loadDataFromServer(true);
    renderValidasi2AndSubpages();
  } catch (err) {
    console.error("Gagal menghapus data timbangan:", err);
    alert("Gagal menghapus data timbangan: " + err.message);
  } finally {
    if (clearBtn) {
      clearBtn.disabled = false;
      clearBtn.textContent = prevText;
    }
  }
}

function onGlobalFilterChange() {
  renderRawTable();
  updateValidationBadgesOnly();
  if (currentActivePage === "validasi-1") {
    renderValidasi1Page();
  }
  if (currentActivePage === "validasi-2" || currentActivePage === "rompad" || currentActivePage === "lgsp") {
    renderValidasi2AndSubpages();
  }
}

function toggleSidebar() {
  const sidebar = document.getElementById("sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  if (sidebar && backdrop) {
    sidebar.classList.toggle("translate-zero");
    backdrop.classList.toggle("hidden");
  }
}

// [UPDATE] Tema default Light Mode (selaras corporate UI input-app) dengan penyimpanan preferensi di localStorage
function applyTheme(mode) {
  const isDark = mode === "dark";
  document.body.classList.toggle("dark-mode", isDark);
  document.body.classList.toggle("light-mode", !isDark);
  const sun = document.getElementById("icon-sun");
  const moon = document.getElementById("icon-moon");
  if (sun) sun.classList.toggle("hidden", !isDark);
  if (moon) moon.classList.toggle("hidden", isDark);
}

function toggleTheme() {
  const next = document.body.classList.contains("dark-mode") ? "light" : "dark";
  try { localStorage.setItem("proses_theme", next); } catch (_) {}
  applyTheme(next);
}

document.addEventListener("DOMContentLoaded", () => {
  let savedTheme = "light";
  try { savedTheme = localStorage.getItem("proses_theme") || "light"; } catch (_) {}
  applyTheme(savedTheme);
  const monthSel = document.getElementById("global-month");
  if (monthSel) monthSel.value = "ALL";
  switchPage("data");
  switchRawTab("lapangan");
  loadDataFromServer();

  setInterval(() => {
    if (document.visibilityState === "visible" && !isSyncing) {
      loadDataFromServer();
    }
  }, 20000);
});