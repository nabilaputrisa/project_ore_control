// ============================================================================
// [UPDATE] lib/truckMaster.js — Master Tipe Truk (termasuk Truck Factor) & Unit Truk
// Menyimpan helper normalisasi bersama, inisialisasi & migrasi otomatis tabel master DB,
// dan fungsi lookup Class/No.Unit langsung terhadap tabel truck_types & trucks.
// ============================================================================

const normVal = (v) => String(v ?? "").trim().toLowerCase();
const normTN = (v) => String(v ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const disp = (v) => String(v ?? "").trim() || "-";
const compactKey = (v) => String(v ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

// Pemetaan kolom Truck Factor di tabel truck_types terhadap nama Type of Material
const TRUCK_FACTOR_COLUMNS = [
  { col: "tf_oxide", material: "Oxide" },
  { col: "tf_transisi", material: "Transisi" },
  { col: "tf_transisi_2", material: "Transisi 2" },
  { col: "tf_transisi_ug", material: "Transisi UG" },
  { col: "tf_fresh", material: "Fresh" },
  { col: "tf_fresh_2", material: "Fresh 2" },
  { col: "tf_reclaim", material: "Reclaim" },
];

// Data awal Master Tipe Truk + Truck Factor (digabung 1 tabel, sinkron dengan schema.sql)
const DEFAULT_TRUCK_TYPES = [
  {
    code: "VOL", hauler_name: "ADT VOLVO", wb_class: "60T",
    aliases: ["VOL", "ADT VOL", "ADT VOLVO", "60T", "ADT 60T"],
    tf_oxide: null, tf_transisi: 50.22, tf_transisi_2: null, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null,
  },
  {
    code: "CAT", hauler_name: "ADT CAT", wb_class: "40T",
    aliases: ["CAT", "ADT CAT", "40T", "ADT 40T"],
    tf_oxide: null, tf_transisi: 37.21, tf_transisi_2: 32.0, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null,
  },
  {
    code: "DT AKM", hauler_name: "DT AKM", wb_class: "20T",
    aliases: ["DT AKM", "AKM"],
    tf_oxide: 15.0, tf_transisi: 21.0, tf_transisi_2: 21.0, tf_transisi_ug: null, tf_fresh: 25.0, tf_fresh_2: 21.0, tf_reclaim: null,
  },
  {
    code: "DT FEED", hauler_name: "DT FEED", wb_class: "20T",
    aliases: ["DT FEED", "FEED"],
    tf_oxide: null, tf_transisi: 20.0, tf_transisi_2: 20.0, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null,
  },
  {
    code: "DT UG", hauler_name: "UT/DT UG", wb_class: "20T",
    aliases: ["DT UG", "DT UG/UT", "UT/DT UG", "DT UT", "UG/UT", "UG", "20T"],
    tf_oxide: null, tf_transisi: 20.0, tf_transisi_2: null, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null,
  },
  {
    code: "Wheel Loader", hauler_name: "Wheel Loader", wb_class: null,
    aliases: ["WHEEL LOADER", "WL"],
    tf_oxide: null, tf_transisi: 5.7, tf_transisi_2: 5.7, tf_transisi_ug: null, tf_fresh: 6.0, tf_fresh_2: 5.7, tf_reclaim: null,
  },
];

// Ubah kolom tf_* pada tabel truck_types menjadi daftar [{ truck_type_code, material, factor }] agar perhitungan Adjustment tidak berubah
function truckTypesToFactorList(truckTypes = []) {
  const list = [];
  for (const t of truckTypes) {
    if (!t || !t.code) continue;
    for (const fc of TRUCK_FACTOR_COLUMNS) {
      const raw = t[fc.col];
      if (raw !== null && raw !== undefined && raw !== "" && !Number.isNaN(Number(raw))) {
        list.push({
          truck_type_code: t.code,
          material: fc.material,
          factor: Number(raw),
        });
      }
    }
  }
  return list;
}

const DEFAULT_AKM_UNITS = [
  "DT 9027 LIN", "DT 9029 LIN", "DT 9032 LIN", "DT 9044 LIN", "DT 9045 LIN",
  "DT 9046 LIN", "DT 9041 LIN", "DT 9042 LIN", "DT 9077 LIN", "DT 9020 LIN",
  "DT 39 AKM", "DT 40 AKM", "DT 41 AKM", "DT 42 AKM", "DT 43 AKM",
  "DT 46 AKM", "DT 47 AKM", "DT 48 AKM", "DT 49 AKM", "DT 50 AKM",
  "DT 51 AKM", "DT 52 AKM", "DT 53 AKM", "DT 54 AKM", "DT 55 AKM",
  "DT 60 AKM", "DT 61 AKM", "DT 62 AKM", "DT 63 AKM", "DT 64 AKM",
  "DT 65 AKM", "DT 66 AKM", "DT 67 AKM", "DT 68 AKM", "DT 69 AKM",
];

const DEFAULT_TRUCKS = [
  ...["TD 9173", "TD 9174", "TD 9175", "TD 9176", "TD 9177", "TD 9178", "TD 9181", "TD 9182", "TD 9183", "TD 9192", "TD 9193", "TD 9194"]
    .map((truck_no) => ({ truck_type_code: "VOL", truck_no })),
  ...["TD 9051", "TD 9052", "TD 9055", "TD 9058", "TD 9073", "TD 9074", "TD 9075", "TD 9076", "TD 9077", "TD 9210", "TD 9211", "TD 9212", "TD 9213", "TD 9231", "TD 9232", "TD 9233", "TD 9234"]
    .map((truck_no) => ({ truck_type_code: "CAT", truck_no })),
  ...["UT1008MUG", "UT1009MUG", "UT1012MUG", "UT1013MUG", "UT1014MUG", "UT1015MUG", "UT1016MUG"]
    .map((truck_no) => ({ truck_type_code: "DT UG", truck_no })),
  ...DEFAULT_AKM_UNITS.map((truck_no) => ({ truck_type_code: "DT AKM", truck_no })),
  ...DEFAULT_AKM_UNITS.map((truck_no) => ({ truck_type_code: "DT FEED", truck_no })),
];

const DEFAULT_TRUCK_FACTORS = truckTypesToFactorList(DEFAULT_TRUCK_TYPES);

// Bangun indeks lookup cepat dari tabel master truck_types & trucks di database
function buildTruckMasterIndex(truckTypes = DEFAULT_TRUCK_TYPES, trucks = DEFAULT_TRUCKS) {
  const classToHauler = new Map();
  const classToHaulers = new Map();
  const codeToHauler = new Map();
  for (const t of truckTypes) {
    const hauler = String(t.hauler_name || t.code || "").trim();
    if (!hauler) continue;
    codeToHauler.set(compactKey(t.code), hauler);
    const keys = [t.code, t.hauler_name, t.wb_class, ...(Array.isArray(t.aliases) ? t.aliases : [])];
    for (const k of keys) {
      const ck = compactKey(k);
      if (!ck) continue;
      if (!classToHauler.has(ck)) classToHauler.set(ck, hauler);
      if (!classToHaulers.has(ck)) classToHaulers.set(ck, new Set());
      classToHaulers.get(ck).add(hauler);
    }
  }

  const unitToHaulers = new Map();
  for (const u of trucks) {
    const unitKey = normTN(u.truck_no);
    const hauler = codeToHauler.get(compactKey(u.truck_type_code)) || String(u.truck_type_code || "").trim();
    if (!unitKey || !hauler) continue;
    if (!unitToHaulers.has(unitKey)) unitToHaulers.set(unitKey, new Set());
    unitToHaulers.get(unitKey).add(hauler);
  }
  return { classToHauler, classToHaulers, unitToHaulers };
}

const DEFAULT_TRUCK_MASTER = buildTruckMasterIndex(DEFAULT_TRUCK_TYPES, DEFAULT_TRUCKS);

// Samakan penamaan Truck Type internal dengan kolom Class CSV timbangan berdasarkan master database
function canonicalTruckType(v, master = DEFAULT_TRUCK_MASTER) {
  const raw = String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!raw) return "";
  const compact = compactKey(raw);
  const idx = master && master.classToHauler ? master : DEFAULT_TRUCK_MASTER;
  return idx.classToHauler.get(compact) || DEFAULT_TRUCK_MASTER.classToHauler.get(compact) || raw;
}

// Lookup tipe truk dari database master: cek kolom Class lebih dulu, lalu disambiguasi via No.Unit di tabel trucks bila Class sama (mis. 20T)
function resolveTruckType(rawClass, rawUnit, master = DEFAULT_TRUCK_MASTER) {
  const idx = master && master.classToHauler ? master : DEFAULT_TRUCK_MASTER;
  const ck = compactKey(rawClass);
  const uk = normTN(rawUnit);
  const classSet = ck ? (idx.classToHaulers?.get(ck) || DEFAULT_TRUCK_MASTER.classToHaulers.get(ck)) : null;

  if (classSet && classSet.size === 1) {
    return [...classSet][0];
  }
  if (uk) {
    const unitSet = idx.unitToHaulers.get(uk) || DEFAULT_TRUCK_MASTER.unitToHaulers.get(uk);
    if (unitSet && unitSet.size) {
      if (classSet && classSet.size > 1) {
        const matched = [...classSet].filter((h) => unitSet.has(h));
        if (matched.length) return matched[0];
      }
      if (unitSet.size === 1) return [...unitSet][0];
    }
  }
  if (ck) {
    const byClass = idx.classToHauler.get(ck) || DEFAULT_TRUCK_MASTER.classToHauler.get(ck);
    if (byClass) return byClass;
  }
  return canonicalTruckType(rawClass, idx);
}

// Normalisasi variasi penulisan Shift (Day/1/Siang -> DS, Night/2/Malam -> NS)
function normShift(v) {
  const sh = String(v ?? "").trim();
  if (!sh) return "";
  if (/^d/i.test(sh) || sh === "1" || /^siang|pagi/i.test(sh)) return "DS";
  if (/^n/i.test(sh) || sh === "2" || /^malam/i.test(sh)) return "NS";
  return sh.toUpperCase();
}

// Cek apakah destinasi langsung ke LGSP / LGM UG / RIM (tanpa melewati validasi timbangan)
function isDirectLgspOrRim(dest) {
  const d = normVal(dest);
  return d === "lgsp" || d === "rim" || d.includes("lgsp") || d.includes("lgm") || d.includes("rim");
}

function normSurveyScope(v) {
  const raw = String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!raw) return "LGSP";
  if (raw === "RIM") return "RIM";
  if (raw === "LGSP" || raw.startsWith("LGSP ") || raw === "LGM UG" || raw === "RR" || raw === "HR" || raw === "UG" || raw === "RR UG") {
    return "LGSP";
  }
  return null;
}

// Normalisasi kode Project / Pit timbangan (RR, HR, RR UG)
function normProjectCode(v) {
  const raw = String(v ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!raw) return null;
  if (raw === "UG" || raw === "RR UG" || raw === "RIVER REEF UG" || raw === "DT UG") return "RR UG";
  if (raw === "HR" || raw === "HILL REEF" || raw === "PB01") return "HR";
  if (raw === "RR" || raw === "RIVER REEF" || raw === "PA01") return "RR";
  return null;
}

// Tentukan kode Project dari baris entries/stockpile (selaras dengan resolvePitCode di frontend)
function resolveProjectCode(r) {
  if (!r) return "RR";
  const explicit = normProjectCode(r.project);
  if (explicit) return explicit;
  const intPit = normVal(r.int_pit);
  const pitCode = normVal(r.pit_code);
  const loc = normVal(r.location);
  const ore = normVal(r.oreline || r.oreline_name || r.oreline_id);

  if (loc.includes("ug") || /^prr-/i.test(ore)) return "RR UG";
  if (intPit === "rr" || pitCode === "pa01" || loc.includes("river reef") || /(^|[_\s-])rr([_\s-]|$)/.test(ore)) return "RR";
  if (intPit === "hr" || pitCode === "pb01" || loc.includes("hill reef") || /(^|[_\s-])hr([_\s-]|$)/.test(ore)) return "HR";
  return normProjectCode(r.int_pit || r.pit_code || r.location) || "RR";
}

// Auto-create, migrasi, & seed tabel master truck_types (termasuk kolom Truck Factor) dan trucks di database smart_ore
async function ensureTruckMasterSchema(pool) {
  let hadFactorCols = false;
  try {
    const colCheck = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'truck_types' AND column_name = 'tf_oxide'`
    );
    hadFactorCols = colCheck.rows.length > 0;
  } catch (_) {}

  const ddl = [
    `CREATE TABLE IF NOT EXISTS truck_types (
       code text PRIMARY KEY,
       hauler_name text NOT NULL,
       wb_class text,
       aliases text[] NOT NULL DEFAULT '{}',
       tf_oxide numeric(8,2),
       tf_transisi numeric(8,2),
       tf_transisi_2 numeric(8,2),
       tf_transisi_ug numeric(8,2),
       tf_fresh numeric(8,2),
       tf_fresh_2 numeric(8,2),
       tf_reclaim numeric(8,2)
     )`,
    ...TRUCK_FACTOR_COLUMNS.map((fc) => `ALTER TABLE truck_types ADD COLUMN IF NOT EXISTS ${fc.col} numeric(8,2)`),
    `CREATE TABLE IF NOT EXISTS trucks (
       id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       truck_type_code text NOT NULL REFERENCES truck_types(code) ON DELETE CASCADE,
       truck_no text NOT NULL,
       is_active boolean NOT NULL DEFAULT true,
       UNIQUE (truck_type_code, truck_no)
     )`,
    `CREATE INDEX IF NOT EXISTS idx_trucks_type ON trucks (truck_type_code)`,
    `CREATE INDEX IF NOT EXISTS idx_trucks_no ON trucks (truck_no)`,
  ];
  for (const sql of ddl) {
    try {
      await pool.query(sql);
    } catch (e) {
      console.error("Inisialisasi tabel master truk gagal:", e.message);
      return;
    }
  }
  try {
    const ttCnt = (await pool.query("SELECT count(*)::int AS n FROM truck_types")).rows[0].n;
    if (ttCnt === 0) {
      for (const t of DEFAULT_TRUCK_TYPES) {
        await pool.query(
          `INSERT INTO truck_types (
             code, hauler_name, wb_class, aliases,
             tf_oxide, tf_transisi, tf_transisi_2, tf_transisi_ug, tf_fresh, tf_fresh_2, tf_reclaim
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (code) DO NOTHING`,
          [
            t.code, t.hauler_name, t.wb_class, t.aliases,
            t.tf_oxide, t.tf_transisi, t.tf_transisi_2, t.tf_transisi_ug, t.tf_fresh, t.tf_fresh_2, t.tf_reclaim,
          ]
        );
      }
    }

    await pool.query(
      `UPDATE truck_types
       SET wb_class = '20T',
           aliases = CASE WHEN code = 'DT UG' THEN array_remove(aliases, 'DT 20T') ELSE aliases END
       WHERE (code = 'DT AKM' AND wb_class = 'DT AKM')
          OR (code = 'DT FEED' AND wb_class = 'DT FEED')
          OR (code = 'DT UG' AND (wb_class = 'DT 20T' OR 'DT 20T' = ANY(aliases)))`
    );
    await pool.query("DELETE FROM truck_types WHERE code = 'DT MUD' OR wb_class = '65T'");

    // Migrasi otomatis data dari tabel lama truck_factors (jika masih ada), lalu hapus tabel truck_factors
    const legacyCheck = await pool.query("SELECT to_regclass('public.truck_factors') AS tbl");
    const hasLegacyTable = Boolean(legacyCheck.rows[0] && legacyCheck.rows[0].tbl);
    if (hasLegacyTable) {
      const legacyRows = (await pool.query("SELECT truck_type_code, material, factor FROM truck_factors")).rows;
      for (const row of legacyRows) {
        const fc = TRUCK_FACTOR_COLUMNS.find((c) => normVal(c.material) === normVal(row.material));
        if (!fc || row.factor == null) continue;
        await pool.query(
          `UPDATE truck_types SET ${fc.col} = COALESCE(${fc.col}, $1) WHERE code = $2`,
          [row.factor, row.truck_type_code]
        );
      }
      await pool.query("DROP TABLE IF EXISTS truck_factors");
    }

    // Jika baru pertama kali menambah kolom tf_* ke database lama, isi nilai default yang masih kosong
    if (!hadFactorCols && ttCnt > 0) {
      for (const t of DEFAULT_TRUCK_TYPES) {
        await pool.query(
          `UPDATE truck_types SET
             tf_oxide       = COALESCE(tf_oxide, $2),
             tf_transisi    = COALESCE(tf_transisi, $3),
             tf_transisi_2  = COALESCE(tf_transisi_2, $4),
             tf_transisi_ug = COALESCE(tf_transisi_ug, $5),
             tf_fresh       = COALESCE(tf_fresh, $6),
             tf_fresh_2     = COALESCE(tf_fresh_2, $7),
             tf_reclaim     = COALESCE(tf_reclaim, $8)
           WHERE code = $1`,
          [
            t.code,
            t.tf_oxide, t.tf_transisi, t.tf_transisi_2, t.tf_transisi_ug, t.tf_fresh, t.tf_fresh_2, t.tf_reclaim,
          ]
        );
      }
    }

    const trCnt = (await pool.query("SELECT count(*)::int AS n FROM trucks")).rows[0].n;
    if (trCnt === 0) {
      for (const u of DEFAULT_TRUCKS) {
        await pool.query(
          `INSERT INTO trucks (truck_type_code, truck_no)
           VALUES ($1, $2)
           ON CONFLICT (truck_type_code, truck_no) DO NOTHING`,
          [u.truck_type_code, u.truck_no]
        );
      }
    }
  } catch (e) {
    console.error("Seed/migrasi data master truk gagal:", e.message);
  }
}

// Baca tabel master truck_types & trucks dari PostgreSQL untuk dipakai saat upload CSV & validasi tahap 2
async function loadTruckMaster(client) {
  try {
    const [ttRes, trRes] = await Promise.all([
      client.query("select code, hauler_name, wb_class, aliases from truck_types order by code"),
      client.query("select truck_type_code, truck_no from trucks where is_active = true order by truck_type_code, id"),
    ]);
    if (ttRes.rows.length) {
      return buildTruckMasterIndex(ttRes.rows, trRes.rows);
    }
  } catch (e) {
    console.warn("Gagal membaca master truk dari DB, memakai fallback default:", e.message);
  }
  return DEFAULT_TRUCK_MASTER;
}

module.exports = {
  normVal,
  normTN,
  disp,
  compactKey,
  normShift,
  isDirectLgspOrRim,
  normSurveyScope,
  normProjectCode,
  resolveProjectCode,
  TRUCK_FACTOR_COLUMNS,
  DEFAULT_TRUCK_TYPES,
  DEFAULT_TRUCKS,
  DEFAULT_TRUCK_FACTORS,
  DEFAULT_TRUCK_MASTER,
  truckTypesToFactorList,
  buildTruckMasterIndex,
  canonicalTruckType,
  resolveTruckType,
  ensureTruckMasterSchema,
  loadTruckMaster,
};
