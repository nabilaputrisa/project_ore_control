// ============================================================================
// [BARU] js/state.js — State Global, Helper Normalisasi, Master Truk & Filter
// Dipakai bersama oleh seluruh modul halaman (Data Mentah, Validasi 1 & 2, Adjustment).
// ============================================================================

let currentActivePage = "data";
let currentRawTab = "lapangan";
let currentV2LgspTab = "lgsp"; // "lgsp" | "rim"
let currentAdjTempTab = "rompad"; // "rompad" | "lgsp" | "rim"
let currentAdjTempProject = "RR"; // "RR" | "HR" | "RR UG"
let currentAdjTempUgSub = "ORE"; // "ORE" | "MUD"
let currentAdjFinalTab = "rompad"; // "rompad" | "lgsp" | "rim"
let currentAdjFinalProject = "RR"; // "RR" | "HR" | "RR UG"
let currentAdjFinalUgSub = "ORE"; // "ORE" | "MUD"
let v1StatusFilter = "ALL"; // "ALL" | "MISMATCH" | "MATCH"
let v1ViewMode = "rekap"; // "rekap" | "detail"
let isSyncing = false;
let pendingWeighbridgeFile = null;
let pendingWeighbridgeRows = [];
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
// [BARU] Data survey mingguan LGSP / RIM (Senin - Minggu) dari PostgreSQL (/api/lgsp-surveys)
let masterLgspSurveys = [];
// [BARU] Pengaturan MC% ROMPAD per (Bucket, Bulan) + snapshot Truck Factor dari PostgreSQL (/api/rompad-mc)
let masterRompadMcSettings = [];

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

function normProjectCode(v) {
  const raw = s(v).trim().toUpperCase().replace(/\s+/g, " ");
  if (!raw) return null;
  if (raw === "UG" || raw === "RR UG" || raw === "RIVER REEF UG" || raw === "DT UG") return "RR UG";
  if (raw === "HR" || raw === "HILL REEF" || raw === "PB01") return "HR";
  if (raw === "RR" || raw === "RIVER REEF" || raw === "PA01") return "RR";
  return null;
}

function isMudRemark(remarks) {
  const r = norm(remarks);
  return Boolean(r) && r.includes("mud");
}

function getProjectTabLabel(code) {
  const raw = s(code).trim().toUpperCase();
  if (raw === "RR UG MUD" || raw === "UG MUD") return "UG (MUD)";
  if (raw === "RR UG ORE" || raw === "UG ORE" || raw === "RR UG" || raw === "UG") return "UG (ORE BLAST)";
  const p = normProjectCode(code) || "RR";
  if (p === "HR") return "HR";
  if (p === "RR UG") return "UG (ORE BLAST)";
  return "RR";
}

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

function isRimDestination(destination) {
  const d = norm(destination);
  if (!d) return false;
  return d === "rim" || /(^|[\s/_-])rim([\s/_-]|$)/i.test(d) || (d.includes("rim") && !d.includes("lgsp"));
}

function isLgspDestination(destination) {
  const d = norm(destination);
  if (!d) return false;
  return d.includes("lgsp") || d.includes("lgm");
}

function isDirectLgspOrRim(destination) {
  return isLgspDestination(destination) || isRimDestination(destination);
}

function normSurveyScope(v) {
  const raw = s(v).trim().toUpperCase().replace(/\s+/g, " ");
  if (raw === "RIM") return "RIM";
  return "LGSP";
}

function resolveLgspRimScope(destination) {
  if (isRimDestination(destination)) return "RIM";
  if (isLgspDestination(destination)) return "LGSP";
  return null;
}

// [BARU] Cadangan master tipe truk jika server belum merespons; normalnya membaca dari DB via /api/truck-master
const DEFAULT_TRUCK_TYPES_FALLBACK = [
  { code: "VOL", hauler_name: "ADT VOLVO", wb_class: "60T", aliases: ["VOL", "ADT VOL", "ADT VOLVO", "60T", "ADT 60T"] },
  { code: "CAT", hauler_name: "ADT CAT", wb_class: "40T", aliases: ["CAT", "ADT CAT", "40T", "ADT 40T"] },
  { code: "DT AKM", hauler_name: "DT AKM", wb_class: "20T", aliases: ["DT AKM", "AKM"] },
  { code: "DT FEED", hauler_name: "DT FEED", wb_class: "20T", aliases: ["DT FEED", "FEED"] },
  { code: "DT UG", hauler_name: "UT/DT UG", wb_class: "20T", aliases: ["DT UG", "DT UG/UT", "UT/DT UG", "DT UT", "UG/UT", "UG", "20T"] },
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

const DEFAULT_TRUCK_FACTORS_FALLBACK = [
  { truck_type_code: "DT AKM", material: "Oxide", factor: 15.0 },
  { truck_type_code: "DT AKM", material: "Transisi", factor: 21.0 },
  { truck_type_code: "DT AKM", material: "Fresh", factor: 25.0 },
  { truck_type_code: "DT AKM", material: "Transisi 2", factor: 21.0 },
  { truck_type_code: "DT AKM", material: "Fresh 2", factor: 21.0 },
  { truck_type_code: "Wheel Loader", material: "Transisi", factor: 5.7 },
  { truck_type_code: "Wheel Loader", material: "Fresh", factor: 6.0 },
  { truck_type_code: "Wheel Loader", material: "Transisi 2", factor: 5.7 },
  { truck_type_code: "Wheel Loader", material: "Fresh 2", factor: 5.7 },
  { truck_type_code: "DT FEED", material: "Transisi", factor: 20.0 },
  { truck_type_code: "DT FEED", material: "Transisi 2", factor: 20.0 },
  { truck_type_code: "CAT", material: "Transisi", factor: 37.21 },
  { truck_type_code: "CAT", material: "Transisi 2", factor: 32.0 },
  { truck_type_code: "VOL", material: "Transisi", factor: 50.22 },
  { truck_type_code: "DT UG", material: "Transisi", factor: 20.0 },
];

function resolveTruckTypeCode(rawClass, rawUnit) {
  const hauler = resolveTruckType(rawClass, rawUnit);
  const listTypes = Array.isArray(masterTruckTypes) && masterTruckTypes.length ? masterTruckTypes : DEFAULT_TRUCK_TYPES_FALLBACK;
  const rawCk = compactTruckKey(rawClass);
  const haulerCk = compactTruckKey(hauler);

  const byExactCode = listTypes.find((t) => compactTruckKey(t.code) === rawCk);
  if (byExactCode) return byExactCode.code;

  const byHauler = listTypes.find((t) => compactTruckKey(t.hauler_name) === haulerCk || compactTruckKey(t.code) === haulerCk);
  return byHauler ? byHauler.code : s(rawClass || hauler).trim();
}

function getTruckFactor(rawClass, rawUnit, material, overrideFactorList = null) {
  const code = resolveTruckTypeCode(rawClass, rawUnit);
  const codeCk = compactTruckKey(code);
  const matKey = norm(material);
  if (!codeCk || !matKey) return null;

  if (Array.isArray(overrideFactorList) && overrideFactorList.length) {
    const snapHit = overrideFactorList.find(
      (f) => compactTruckKey(f.truck_type_code) === codeCk && norm(f.material) === matKey
    );
    if (snapHit && snapHit.factor != null && !Number.isNaN(Number(snapHit.factor))) {
      return Number(snapHit.factor);
    }
  }

  const hasLoadedFromDb = Array.isArray(masterTruckTypes) && masterTruckTypes.length > 0;
  const list = hasLoadedFromDb ? masterTruckFactors : DEFAULT_TRUCK_FACTORS_FALLBACK;
  const hit = list.find((f) => compactTruckKey(f.truck_type_code) === codeCk && norm(f.material) === matKey);
  if (hit && hit.factor != null && !Number.isNaN(Number(hit.factor))) {
    return Number(hit.factor);
  }
  if (hasLoadedFromDb) return null;
  const fallbackHit = DEFAULT_TRUCK_FACTORS_FALLBACK.find(
    (f) => compactTruckKey(f.truck_type_code) === codeCk && norm(f.material) === matKey
  );
  return fallbackHit ? Number(fallbackHit.factor) : null;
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

// [UPDATE] Mapping baris weighbridge memakai lookup master truk (resolveTruckType) + project (RR / HR / RR UG)
function mapWeighbridgeRow(r) {
  const rawNet = r.netto_kg != null ? Number(r.netto_kg) : Number(r.tonase || 0);
  const tonVal = Number.isNaN(rawNet) ? 0 : rawNet > 500 ? rawNet / 1000 : rawNet;
  const rawUnit = s(r.truck_no || r.truck_number || r.no_unit).trim();
  return {
    ...r,
    id: r.id,
    project: normProjectCode(r.project) || "RR",
    date: s(r.entry_date || r.date).slice(0, 10),
    shift: normShift(r.shift) || "-",
    truck_type: resolveTruckType(r.truck_type || r.class, rawUnit) || "-",
    truck_number: rawUnit || "-",
    netto_kg: r.netto_kg != null ? Number(r.netto_kg) : null,
    remarks: s(r.remarks ?? (r.raw && r.raw.remarks)).trim(),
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

const MONTH_NAMES_ID = {
  "01": "Januari",
  "02": "Februari",
  "03": "Maret",
  "04": "April",
  "05": "Mei",
  "06": "Juni",
  "07": "Juli",
  "08": "Agustus",
  "09": "September",
  "10": "Oktober",
  "11": "November",
  "12": "Desember",
};

// Isi opsi dropdown filter secara dinamis sambil mempertahankan pilihan sebelumnya jika masih tersedia
function populateSelectFilter(selectId, values, defaultLabel, labelFn) {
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
    opt.textContent = typeof labelFn === "function" ? labelFn(v) : v;
    el.appendChild(opt);
  });
  el.value = unique.includes(prev) ? prev : "ALL";
  return el.value;
}

function syncDateInputBounds(prefix) {
  const yearEl = document.getElementById(`${prefix}-year`);
  const monthEl = document.getElementById(`${prefix}-month`);
  const dateEl = document.getElementById(`${prefix}-date`);
  const clearBtn = document.getElementById(`${prefix}-date-clear`);
  if (!dateEl) return;

  const y = yearEl ? yearEl.value : "ALL";
  const m = monthEl ? monthEl.value : "ALL";
  if (y !== "ALL" && m !== "ALL") {
    const lastDay = new Date(Number(y), Number(m), 0).getDate();
    dateEl.min = `${y}-${m}-01`;
    dateEl.max = `${y}-${m}-${String(lastDay).padStart(2, "0")}`;
  } else if (y !== "ALL") {
    dateEl.min = `${y}-01-01`;
    dateEl.max = `${y}-12-31`;
  } else {
    dateEl.removeAttribute("min");
    dateEl.removeAttribute("max");
  }
  if (clearBtn) clearBtn.classList.toggle("hidden", !s(dateEl.value).trim());
}

function onYearMonthFilterChange(prefix, renderFn) {
  const yearEl = document.getElementById(`${prefix}-year`);
  const monthEl = document.getElementById(`${prefix}-month`);
  const dateEl = document.getElementById(`${prefix}-date`);
  if (dateEl && dateEl.value) {
    const y = yearEl ? yearEl.value : "ALL";
    const m = monthEl ? monthEl.value : "ALL";
    const cur = s(dateEl.value).trim();
    const mismatchYear = y !== "ALL" && !cur.startsWith(`${y}-`);
    const mismatchMonth = m !== "ALL" && cur.slice(5, 7) !== m;
    if (mismatchYear || mismatchMonth) dateEl.value = "";
  }
  syncDateInputBounds(prefix);
  if (typeof renderFn === "function") renderFn();
}

function ensureSelectOptionAndSet(sel, value, label) {
  if (!sel) return;
  if (![...sel.options].some((o) => o.value === value)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label || value;
    sel.appendChild(opt);
  }
  sel.value = value;
}

function onDatePickerFilterChange(prefix, renderFn) {
  const yearEl = document.getElementById(`${prefix}-year`);
  const monthEl = document.getElementById(`${prefix}-month`);
  const dateEl = document.getElementById(`${prefix}-date`);
  const val = dateEl ? s(dateEl.value).trim() : "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const y = val.slice(0, 4);
    const m = val.slice(5, 7);
    ensureSelectOptionAndSet(yearEl, y, y);
    ensureSelectOptionAndSet(monthEl, m, MONTH_NAMES_ID[m] || m);
  }
  syncDateInputBounds(prefix);
  if (typeof renderFn === "function") renderFn();
}

function clearDatePickerFilter(prefix, renderFn) {
  const dateEl = document.getElementById(`${prefix}-date`);
  if (dateEl) dateEl.value = "";
  syncDateInputBounds(prefix);
  if (typeof renderFn === "function") renderFn();
}

// Terapkan filter Tahun, Bulan, Tanggal (date picker), Oreline_ID, Shift, Truck Type pada daftar baris Validasi 1 / 2
function populateAndApply4Filters(rows, ids) {
  const yearId = ids.year || ids.date.replace(/-date$/, "-year");
  const monthId = ids.month || ids.date.replace(/-date$/, "-month");
  const prefix = ids.date.replace(/-date$/, "");

  const years = [...new Set(rows.map((r) => s(r.date).trim().slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort((a, b) =>
    b.localeCompare(a)
  );
  const fYear = populateSelectFilter(yearId, years, "Semua Tahun");

  const months = [
    ...new Set(
      rows
        .filter((r) => fYear === "ALL" || s(r.date).trim().startsWith(`${fYear}-`))
        .map((r) => s(r.date).trim().slice(5, 7))
        .filter((m) => /^\d{2}$/.test(m))
    ),
  ].sort((a, b) => a.localeCompare(b));
  const fMonth = populateSelectFilter(monthId, months, "Semua Bulan", (m) => MONTH_NAMES_ID[m] || m);

  const dateEl = document.getElementById(ids.date);
  const fDate = dateEl ? s(dateEl.value).trim() : "";
  syncDateInputBounds(prefix);

  const dateScopedRows = rows.filter((r) => {
    const d = s(r.date).trim();
    const okYear = fYear === "ALL" || d.startsWith(`${fYear}-`);
    const okMonth = fMonth === "ALL" || d.slice(5, 7) === fMonth;
    const okDate = !fDate || d === fDate;
    return okYear && okMonth && okDate;
  });

  const orelines = [...new Set(dateScopedRows.map((r) => s(r.oreline_id).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );
  const shifts = [...new Set(dateScopedRows.map((r) => s(r.shift).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );
  const truckTypes = [...new Set(dateScopedRows.map((r) => s(r.truck_type).trim()).filter((v) => v && v !== "-"))].sort((a, b) =>
    a.localeCompare(b)
  );

  const fOl = populateSelectFilter(ids.oreline, orelines, "Semua Oreline_ID");
  const fShift = populateSelectFilter(ids.shift, shifts, "Semua Shift");
  const fTT = populateSelectFilter(ids.truckType, truckTypes, "Semua Truck Type");

  return dateScopedRows.filter(
    (r) =>
      (fOl === "ALL" || s(r.oreline_id).trim() === fOl) &&
      (fShift === "ALL" || norm(r.shift) === norm(fShift)) &&
      (fTT === "ALL" || norm(r.truck_type) === norm(fTT))
  );
}

// ===== MODAL KONFIRMASI & INFORMASI CUSTOM (pengganti window.confirm / window.alert) =====
function getOrCreateAppDialog() {
  let backdrop = document.getElementById("app-dialog-modal");
  if (backdrop) return backdrop;
  backdrop = document.createElement("div");
  backdrop.id = "app-dialog-modal";
  backdrop.className = "modal-backdrop";
  backdrop.style.zIndex = "70";
  backdrop.innerHTML = `
    <div class="modal-box" style="max-width:440px;">
      <div class="modal-header">
        <div class="modal-title-wrapper">
          <div id="app-dlg-icon" class="modal-icon-box">
            <svg class="icon-svg" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
          </div>
          <div>
            <h3 id="app-dlg-title" class="modal-title-text">Konfirmasi</h3>
            <p id="app-dlg-sub" class="modal-subtitle-text"></p>
          </div>
        </div>
        <button type="button" id="app-dlg-close" class="modal-close-btn" aria-label="Tutup">
          <svg class="icon-svg" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="modal-body-content">
        <p id="app-dlg-msg" class="text-sm text-main" style="margin:0;white-space:pre-line;line-height:1.55;"></p>
      </div>
      <div class="modal-footer" style="justify-content:flex-end;">
        <div class="modal-footer-actions">
          <button type="button" id="app-dlg-no" class="btn-outline">Batal</button>
          <button type="button" id="app-dlg-yes" class="btn-primary">Ya, Lanjutkan</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  return backdrop;
}

function appConfirm(opts) {
  const cfg = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    const backdrop = getOrCreateAppDialog();
    const iconBox = document.getElementById("app-dlg-icon");
    const titleEl = document.getElementById("app-dlg-title");
    const subEl = document.getElementById("app-dlg-sub");
    const msgEl = document.getElementById("app-dlg-msg");
    const noBtn = document.getElementById("app-dlg-no");
    const yesBtn = document.getElementById("app-dlg-yes");
    const closeBtn = document.getElementById("app-dlg-close");

    const isDanger = cfg.danger !== false;
    titleEl.textContent = cfg.title || "Konfirmasi Hapus";
    subEl.textContent = cfg.subtitle || "Pastikan tindakan ini sudah sesuai";
    msgEl.textContent = cfg.message || "";
    iconBox.style.backgroundColor = isDanger ? "var(--bad-bg)" : "var(--ac-soft)";
    iconBox.style.color = isDanger ? "var(--bad)" : "var(--ac)";
    iconBox.style.borderColor = isDanger ? "var(--bad-border)" : "rgba(217,83,30,0.25)";

    noBtn.classList.remove("hidden");
    noBtn.textContent = cfg.cancelText || "Batal";
    yesBtn.textContent = cfg.confirmText || "Ya, Hapus";
    yesBtn.style.backgroundColor = isDanger ? "var(--bad)" : "";
    yesBtn.style.borderColor = isDanger ? "var(--bad)" : "";

    let done = false;
    const finish = (ans) => {
      if (done) return;
      done = true;
      backdrop.classList.remove("flex");
      noBtn.onclick = null;
      yesBtn.onclick = null;
      closeBtn.onclick = null;
      backdrop.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve(ans);
    };
    const onKey = (e) => { if (e.key === "Escape") finish(false); };
    noBtn.onclick = () => finish(false);
    closeBtn.onclick = () => finish(false);
    yesBtn.onclick = () => finish(true);
    backdrop.onclick = (e) => { if (e.target === backdrop) finish(false); };
    document.addEventListener("keydown", onKey);
    backdrop.classList.add("flex");
  });
}

function appAlert(opts) {
  const cfg = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    const backdrop = getOrCreateAppDialog();
    const iconBox = document.getElementById("app-dlg-icon");
    const titleEl = document.getElementById("app-dlg-title");
    const subEl = document.getElementById("app-dlg-sub");
    const msgEl = document.getElementById("app-dlg-msg");
    const noBtn = document.getElementById("app-dlg-no");
    const yesBtn = document.getElementById("app-dlg-yes");
    const closeBtn = document.getElementById("app-dlg-close");

    const tone = cfg.tone || "info"; // "success" | "error" | "info"
    titleEl.textContent = cfg.title || (tone === "error" ? "Terjadi Kesalahan" : tone === "success" ? "Berhasil" : "Informasi");
    subEl.textContent = cfg.subtitle || "";
    msgEl.textContent = cfg.message || "";

    if (tone === "success") {
      iconBox.style.backgroundColor = "var(--ok-bg)";
      iconBox.style.color = "var(--ok)";
      iconBox.style.borderColor = "var(--ok-border)";
    } else if (tone === "error") {
      iconBox.style.backgroundColor = "var(--bad-bg)";
      iconBox.style.color = "var(--bad)";
      iconBox.style.borderColor = "var(--bad-border)";
    } else {
      iconBox.style.backgroundColor = "var(--ac-soft)";
      iconBox.style.color = "var(--ac)";
      iconBox.style.borderColor = "rgba(217,83,30,0.25)";
    }

    noBtn.classList.add("hidden");
    yesBtn.textContent = cfg.okText || "Tutup";
    yesBtn.style.backgroundColor = "";
    yesBtn.style.borderColor = "";

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      backdrop.classList.remove("flex");
      yesBtn.onclick = null;
      closeBtn.onclick = null;
      backdrop.onclick = null;
      document.removeEventListener("keydown", onKey);
      resolve();
    };
    const onKey = (e) => { if (e.key === "Escape" || e.key === "Enter") finish(); };
    yesBtn.onclick = finish;
    closeBtn.onclick = finish;
    backdrop.onclick = (e) => { if (e.target === backdrop) finish(); };
    document.addEventListener("keydown", onKey);
    backdrop.classList.add("flex");
  });
}
