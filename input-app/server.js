require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 16) {
  console.error("Isi JWT_SECRET (minimal 16 karakter) di file .env");
  process.exit(1);
}

// Buat akun admin:  node server.js --admin username passwordnya
if (process.argv[2] === "--admin") {
  const uname = String(process.argv[3] || "").trim().toLowerCase(), pw = process.argv[4];
  if (!uname || !pw) { console.error("Pakai: node server.js --admin <username> <password>"); process.exit(1); }
  bcrypt.hash(pw, 10)
    .then((h) => pool.query(
      "insert into users(email,password_hash,role) values($1,$2,'admin') on conflict (email) do update set password_hash=$2",
      [uname, h]))
    .then(() => { console.log("Admin siap:", uname); process.exit(0); })
    .catch((e) => { console.error(e.message); process.exit(1); });
} else start();

// [BARU] Daftar pilihan awal (seed) untuk tabel options agar langsung terisi lengkap di pgAdmin
const DEFAULT_OPTIONS_SEED = {
  locations: ["River Reef", "Hill Reef", "River Reef UG"],
  intPits: ["rr", "hr"],
  months: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sept", "oct", "nov", "dec"],
  shifts: ["DS", "NS"],
  materials: ["Oxide", "Transisi", "Transisi 2", "Transisi UG", "Fresh", "Fresh 2", "Reclaim"],
  dest: ["F1", "F2", "F3", "F4", "F5", "F6", "LGSP", "LGM UG", "RIM"],
  diggers: "None,EX 03,EX 19,EX 20,EX 24,BR 02,BR 38,BR 39,EX 9105,EX 9101,EX 9103,EX 9102,EX 9221,EX 9220,EX 7097,EX 9226".split(","),
};

// [UPDATE] Master awal truck_types (termasuk kolom Truck Factor) & trucks (sinkron dengan schema.sql dan proses-app)
const DEFAULT_TRUCK_TYPES_SEED = [
  { code: "VOL", hauler_name: "ADT VOLVO", wb_class: "60T", aliases: ["VOL", "ADT VOL", "ADT VOLVO", "60T", "ADT 60T"], tf_oxide: null, tf_transisi: 50.22, tf_transisi_2: null, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null },
  { code: "CAT", hauler_name: "ADT CAT", wb_class: "40T", aliases: ["CAT", "ADT CAT", "40T", "ADT 40T"], tf_oxide: null, tf_transisi: 37.21, tf_transisi_2: 32.0, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null },
  { code: "DT AKM", hauler_name: "DT AKM", wb_class: "20T", aliases: ["DT AKM", "AKM"], tf_oxide: 15.0, tf_transisi: 21.0, tf_transisi_2: 21.0, tf_transisi_ug: null, tf_fresh: 25.0, tf_fresh_2: 21.0, tf_reclaim: null },
  { code: "DT FEED", hauler_name: "DT FEED", wb_class: "20T", aliases: ["DT FEED", "FEED"], tf_oxide: null, tf_transisi: 20.0, tf_transisi_2: 20.0, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null },
  { code: "DT UG", hauler_name: "UT/DT UG", wb_class: "20T", aliases: ["DT UG", "DT UG/UT", "UT/DT UG", "DT UT", "UG/UT", "UG", "20T"], tf_oxide: null, tf_transisi: 20.0, tf_transisi_2: null, tf_transisi_ug: null, tf_fresh: null, tf_fresh_2: null, tf_reclaim: null },
  { code: "Wheel Loader", hauler_name: "Wheel Loader", wb_class: null, aliases: ["WHEEL LOADER", "WL"], tf_oxide: null, tf_transisi: 5.7, tf_transisi_2: 5.7, tf_transisi_ug: null, tf_fresh: 6.0, tf_fresh_2: 5.7, tf_reclaim: null },
];

const DEFAULT_AKM_UNITS = [
  "DT 9027 LIN", "DT 9029 LIN", "DT 9032 LIN", "DT 9044 LIN", "DT 9045 LIN",
  "DT 9046 LIN", "DT 9041 LIN", "DT 9042 LIN", "DT 9077 LIN", "DT 9020 LIN",
  "DT 39 AKM", "DT 40 AKM", "DT 41 AKM", "DT 42 AKM", "DT 43 AKM",
  "DT 46 AKM", "DT 47 AKM", "DT 48 AKM", "DT 49 AKM", "DT 50 AKM",
  "DT 51 AKM", "DT 52 AKM", "DT 53 AKM", "DT 54 AKM", "DT 55 AKM",
  "DT 60 AKM", "DT 61 AKM", "DT 62 AKM", "DT 63 AKM", "DT 64 AKM",
  "DT 65 AKM", "DT 66 AKM", "DT 67 AKM", "DT 68 AKM", "DT 69 AKM",
];

const DEFAULT_TRUCKS_SEED = [
  ...["TD 9173", "TD 9174", "TD 9175", "TD 9176", "TD 9177", "TD 9178", "TD 9181", "TD 9182", "TD 9183", "TD 9192", "TD 9193", "TD 9194"].map((n) => ["VOL", n]),
  ...["TD 9051", "TD 9052", "TD 9055", "TD 9058", "TD 9073", "TD 9074", "TD 9075", "TD 9076", "TD 9077", "TD 9210", "TD 9211", "TD 9212", "TD 9213", "TD 9231", "TD 9232", "TD 9233", "TD 9234"].map((n) => ["CAT", n]),
  ...["UT1008MUG", "UT1009MUG", "UT1012MUG", "UT1013MUG", "UT1014MUG", "UT1015MUG", "UT1016MUG"].map((n) => ["DT UG", n]),
  ...DEFAULT_AKM_UNITS.map((n) => ["DT AKM", n]),
  ...DEFAULT_AKM_UNITS.map((n) => ["DT FEED", n]),
];

const TRUCK_FACTOR_COLUMNS = [
  { col: "tf_oxide", material: "Oxide" },
  { col: "tf_transisi", material: "Transisi" },
  { col: "tf_transisi_2", material: "Transisi 2" },
  { col: "tf_transisi_ug", material: "Transisi UG" },
  { col: "tf_fresh", material: "Fresh" },
  { col: "tf_fresh_2", material: "Fresh 2" },
  { col: "tf_reclaim", material: "Reclaim" },
];

async function ensureSchema() {
  let hadFactorCols = false;
  try {
    const colCheck = await pool.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'truck_types' AND column_name = 'tf_oxide'`
    );
    hadFactorCols = colCheck.rows.length > 0;
  } catch (_) {}

  const tables = [
    "CREATE TABLE IF NOT EXISTS operators (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL)",
    "CREATE TABLE IF NOT EXISTS ore_checkers (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL)",
    // [UPDATE] Pastikan tabel master truck_types (termasuk kolom Truck Factor) & trucks tersedia
    `CREATE TABLE IF NOT EXISTS truck_types (
      code text PRIMARY KEY, hauler_name text NOT NULL, wb_class text, aliases text[] NOT NULL DEFAULT '{}',
      tf_oxide numeric(8,2), tf_transisi numeric(8,2), tf_transisi_2 numeric(8,2), tf_transisi_ug numeric(8,2),
      tf_fresh numeric(8,2), tf_fresh_2 numeric(8,2), tf_reclaim numeric(8,2)
    )`,
    "CREATE TABLE IF NOT EXISTS trucks (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, truck_type_code text NOT NULL REFERENCES truck_types(code) ON DELETE CASCADE, truck_no text NOT NULL, is_active boolean NOT NULL DEFAULT true, UNIQUE (truck_type_code, truck_no))",
  ];
  const columns = [
    ["operators", "surname", "text"],
    ["operators", "nickname", "text"],
    ["operators", "registered_date", "date"],
    ["ore_checkers", "surname", "text"],
    ["ore_checkers", "nickname", "text"],
    ["ore_checkers", "registered_date", "date"],
    ["stockpile_entries", "ore_checker", "text"],
    ["truck_types", "tf_oxide", "numeric(8,2)"],
    ["truck_types", "tf_transisi", "numeric(8,2)"],
    ["truck_types", "tf_transisi_2", "numeric(8,2)"],
    ["truck_types", "tf_transisi_ug", "numeric(8,2)"],
    ["truck_types", "tf_fresh", "numeric(8,2)"],
    ["truck_types", "tf_fresh_2", "numeric(8,2)"],
    ["truck_types", "tf_reclaim", "numeric(8,2)"],
  ];

  for (const sql of tables) {
    try {
      await pool.query(sql);
    } catch (e) {
      console.error("Migrasi DB gagal:", sql, "->", e.message);
    }
  }

  // Cek kolom lebih dulu agar ALTER TABLE tidak dijalankan ulang saat tabel dimiliki role lain (mis. postgres)
  for (const [table, col, type] of columns) {
    try {
      const { rows } = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, col]
      );
      if (rows.length) continue;
      await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${col} ${type}`);
    } catch (e) {
      console.error(
        `Migrasi DB gagal (${table}.${col}): ${e.message}. Jalankan schema.sql di pgAdmin jika kolom belum ada.`
      );
    }
  }

  // [UPDATE] Seed otomatis truck_types & trucks hanya jika tabel masih kosong (agar editan/hapus Admin tidak tertimpa)
  try {
    const ttCnt = (await pool.query("SELECT count(*)::int AS n FROM truck_types")).rows[0].n;
    if (ttCnt === 0) {
      for (const t of DEFAULT_TRUCK_TYPES_SEED) {
        await pool.query(
          `INSERT INTO truck_types (
             code, hauler_name, wb_class, aliases,
             tf_oxide, tf_transisi, tf_transisi_2, tf_transisi_ug, tf_fresh, tf_fresh_2, tf_reclaim
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (code) DO NOTHING`,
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
    if (legacyCheck.rows[0] && legacyCheck.rows[0].tbl) {
      const legacyRows = (await pool.query("SELECT truck_type_code, material, factor FROM truck_factors")).rows;
      for (const row of legacyRows) {
        const fc = TRUCK_FACTOR_COLUMNS.find((c) => c.material.toLowerCase() === String(row.material || "").trim().toLowerCase());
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
      for (const t of DEFAULT_TRUCK_TYPES_SEED) {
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
      for (const [code, no] of DEFAULT_TRUCKS_SEED) {
        await pool.query(
          "INSERT INTO trucks (truck_type_code, truck_no) VALUES ($1, $2) ON CONFLICT (truck_type_code, truck_no) DO NOTHING",
          [code, no]
        );
      }
    }
  } catch (e) {
    console.error("Seed master truk di input-app gagal:", e.message);
  }

  // [BARU] Seed awal tabel options hanya untuk kategori yang belum memiliki baris (tidak menimpa editan Admin)
  try {
    const existingKeys = new Set(
      (await pool.query("SELECT DISTINCT list_key FROM options")).rows.map((r) => r.list_key)
    );
    for (const [key, list] of Object.entries(DEFAULT_OPTIONS_SEED)) {
      if (existingKeys.has(key)) continue;
      for (let i = 0; i < list.length; i++) {
        await pool.query(
          "INSERT INTO options (list_key, value, sort) VALUES ($1, $2, $3) ON CONFLICT (list_key, value) DO NOTHING",
          [key, list[i], i]
        );
      }
    }
  } catch (e) {
    console.error("Seed awal options gagal:", e.message);
  }
}

async function start() {
  await ensureSchema();

  // pub = boleh tanpa login (lapangan), admin = wajib login admin
  const T = {
    orelines: { cols: ["name", "location", "pit_code", "int_pit", "elevation", "no_oreline", "month", "source", "ore_spotter"], get: "pub", post: "pub", put: "pub", delete: "pub", order: "e.created_at" },
    entries: { cols: ["oreline_id", "entry_date", "shift", "entry_time", "truck_type", "truck_no", "material", "destination", "digger", "operator", "is_late"], get: "pub", post: "pub", put: "pub", delete: "pub", order: "e.saved_at desc" },
    stockpile_entries: { cols: ["oreline_id", "entry_date", "shift", "entry_time", "truck_type", "truck_no", "material", "destination", "ore_checker", "is_late"], get: "pub", post: "pub", put: "admin", delete: "admin", order: "e.saved_at desc" },
    options: { cols: ["list_key", "value", "sort"], get: "pub", post: "admin", put: "admin", delete: "admin", order: "e.sort, e.id" },
    // [UPDATE] Akses langsung tabel master truck_types (termasuk Truck Factor) & trucks di input-app
    truck_types: { cols: ["code", "hauler_name", "wb_class", "aliases", "tf_oxide", "tf_transisi", "tf_transisi_2", "tf_transisi_ug", "tf_fresh", "tf_fresh_2", "tf_reclaim"], get: "pub", post: "admin", put: "admin", delete: "admin", order: "e.code" },
    trucks: { cols: ["truck_type_code", "truck_no", "is_active"], get: "pub", post: "admin", put: "admin", delete: "admin", order: "e.truck_type_code, e.id" },
    operators: { cols: ["name", "surname", "nickname", "registered_date"], get: "pub", post: "admin", put: "admin", delete: "admin", order: "e.name" },
    ore_checkers: { cols: ["name", "surname", "nickname", "registered_date"], get: "pub", post: "admin", put: "admin", delete: "admin", order: "e.name" },
  };
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((req, res, next) => { console.log("REQ", req.method, req.url); next(); });
  app.use(express.static(__dirname + "/public", { extensions: ["html"] }));

  const wrap = (f) => (req, res) =>
    f(req, res).catch((e) => res.status(400).json({ error: { code: e.code, message: e.message } }));
  const user = (req) => { try { return jwt.verify((req.headers.authorization || "").slice(7), SECRET); } catch (e) { return null; } };

  // Login memakai username (disimpan di kolom "email", isinya teks bebas)
  app.post("/api/login", wrap(async (req, res) => {
    const { email, username, password } = req.body || {};
    const uname = String(username || email || "").trim().toLowerCase();
    const r = await pool.query("select * from users where role='admin' and email=$1", [uname]);
    const u = r.rows[0];
    if (!u || !(await bcrypt.compare(String(password || ""), u.password_hash)))
      return res.status(401).json({ error: { message: "Username atau password salah" } });
    res.json({ token: jwt.sign({ sub: u.id, role: u.role }, SECRET, { expiresIn: "12h" }) });
  }));

  app.get("/api/me", (req, res) =>
    user(req) ? res.json({ ok: true }) : res.status(401).json({ error: { message: "Belum login" } }));

  app.get("/api/_ver", (req, res) => res.json({ ver: "v5", file: __filename, pid: process.pid }));

  // [BARU] Endpoint khusus Kelola Data Truk (Admin): Tipe Truk + Truck Factor (1 tabel truck_types) & Unit Truk (trucks)
  const requireAdmin = (req, res) => {
    if ((user(req) || {}).role !== "admin") {
      res.status(401).json({ error: { message: "Login admin diperlukan" } });
      return false;
    }
    return true;
  };
  const parseFactorInput = (val, label) => {
    if (val === "" || val === null || val === undefined) return null;
    const n = Number(String(val).trim().replace(",", "."));
    if (!Number.isFinite(n) || n < 0) throw new Error(`Nilai Truck Factor ${label} harus berupa angka >= 0 atau kosong`);
    return Math.round(n * 100) / 100;
  };
  const parseAliasesInput = (raw, code, haulerName, wbClass) => {
    let arr = [];
    if (Array.isArray(raw)) arr = raw.map((x) => String(x || "").trim()).filter(Boolean);
    else if (typeof raw === "string") arr = raw.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
    if (!arr.length) arr = [code, haulerName, wbClass].map((x) => String(x || "").trim()).filter(Boolean);
    return [...new Set(arr)];
  };
  const TRUCK_TYPE_SELECT_COLS = `code, hauler_name, wb_class, aliases,
    tf_oxide::float as tf_oxide,
    tf_transisi::float as tf_transisi,
    tf_transisi_2::float as tf_transisi_2,
    tf_transisi_ug::float as tf_transisi_ug,
    tf_fresh::float as tf_fresh,
    tf_fresh_2::float as tf_fresh_2,
    tf_reclaim::float as tf_reclaim`;

  app.get("/api/truck-master", wrap(async (req, res) => {
    const [ttRes, trRes] = await Promise.all([
      pool.query(
        `select ${TRUCK_TYPE_SELECT_COLS} from truck_types
         order by case code when 'VOL' then 1 when 'CAT' then 2 when 'DT AKM' then 3 when 'DT FEED' then 4 when 'DT UG' then 5 when 'Wheel Loader' then 6 else 99 end, code`
      ),
      pool.query("select id, truck_type_code, truck_no, is_active from trucks order by truck_type_code, id"),
    ]);
    res.json({ truckTypes: ttRes.rows, trucks: trRes.rows });
  }));

  app.post("/api/truck-types", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = req.body || {};
    const code = String(body.code || "").trim();
    const haulerName = String(body.hauler_name || code).trim();
    const wbClass = String(body.wb_class || "").trim() || null;
    if (!code) throw new Error("Kode Tipe Truk wajib diisi");
    if (!haulerName) throw new Error("Nama Hauler wajib diisi");

    const aliases = parseAliasesInput(body.aliases, code, haulerName, wbClass);
    const factorVals = TRUCK_FACTOR_COLUMNS.map((fc) => parseFactorInput(body[fc.col], fc.material));

    const dup = await pool.query("select code from truck_types where lower(code) = lower($1)", [code]);
    if (dup.rows.length) throw new Error(`Kode Tipe Truk "${code}" sudah terdaftar`);

    const r = await pool.query(
      `insert into truck_types (
         code, hauler_name, wb_class, aliases,
         tf_oxide, tf_transisi, tf_transisi_2, tf_transisi_ug, tf_fresh, tf_fresh_2, tf_reclaim
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       returning ${TRUCK_TYPE_SELECT_COLS}`,
      [code, haulerName, wbClass, aliases, ...factorVals]
    );
    res.status(201).json(r.rows[0]);
  }));

  app.put("/api/truck-types/:code", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const code = String(req.params.code || "").trim();
    const body = req.body || {};
    const haulerName = String(body.hauler_name || "").trim();
    const wbClass = String(body.wb_class || "").trim() || null;
    if (!code) throw new Error("Kode Tipe Truk tidak valid");
    if (!haulerName) throw new Error("Nama Hauler wajib diisi");

    const aliases = parseAliasesInput(body.aliases, code, haulerName, wbClass);
    const factorVals = TRUCK_FACTOR_COLUMNS.map((fc) => parseFactorInput(body[fc.col], fc.material));

    const r = await pool.query(
      `update truck_types set
         hauler_name = $2,
         wb_class = $3,
         aliases = $4,
         tf_oxide = $5,
         tf_transisi = $6,
         tf_transisi_2 = $7,
         tf_transisi_ug = $8,
         tf_fresh = $9,
         tf_fresh_2 = $10,
         tf_reclaim = $11
       where code = $1
       returning ${TRUCK_TYPE_SELECT_COLS}`,
      [code, haulerName, wbClass, aliases, ...factorVals]
    );
    if (!r.rows.length) throw new Error(`Tipe Truk "${code}" tidak ditemukan`);
    res.json(r.rows[0]);
  }));

  app.delete("/api/truck-types/:code", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const code = String(req.params.code || "").trim();
    if (!code) throw new Error("Kode Tipe Truk tidak valid");
    const r = await pool.query("delete from truck_types where code = $1 returning code", [code]);
    if (!r.rows.length) throw new Error(`Tipe Truk "${code}" tidak ditemukan`);
    res.json({ ok: true, code });
  }));

  app.post("/api/trucks", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const body = req.body || {};
    const truckTypeCode = String(body.truck_type_code || "").trim();
    const truckNo = String(body.truck_no || "").trim();
    const isActive = body.is_active === undefined ? true : Boolean(body.is_active);
    if (!truckTypeCode) throw new Error("Tipe Truk wajib dipilih");
    if (!truckNo) throw new Error("Nomor Unit Truk wajib diisi");

    const parent = await pool.query("select code from truck_types where code = $1", [truckTypeCode]);
    if (!parent.rows.length) throw new Error(`Tipe Truk "${truckTypeCode}" belum terdaftar`);

    const r = await pool.query(
      `insert into trucks (truck_type_code, truck_no, is_active)
       values ($1, $2, $3)
       returning id, truck_type_code, truck_no, is_active`,
      [truckTypeCode, truckNo, isActive]
    );
    res.status(201).json(r.rows[0]);
  }));

  app.put("/api/trucks/:id", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new Error("ID unit truk tidak valid");
    const body = req.body || {};
    const truckTypeCode = String(body.truck_type_code || "").trim();
    const truckNo = String(body.truck_no || "").trim();
    const isActive = body.is_active === undefined ? true : Boolean(body.is_active);
    if (!truckTypeCode) throw new Error("Tipe Truk wajib dipilih");
    if (!truckNo) throw new Error("Nomor Unit Truk wajib diisi");

    const r = await pool.query(
      `update trucks set truck_type_code = $2, truck_no = $3, is_active = $4
       where id = $1
       returning id, truck_type_code, truck_no, is_active`,
      [id, truckTypeCode, truckNo, isActive]
    );
    if (!r.rows.length) throw new Error("Unit truk tidak ditemukan");
    res.json(r.rows[0]);
  }));

  app.delete("/api/trucks/:id", wrap(async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new Error("ID unit truk tidak valid");
    const r = await pool.query("delete from trucks where id = $1 returning id", [id]);
    if (!r.rows.length) throw new Error("Unit truk tidak ditemukan");
    res.json({ ok: true, id });
  }));

  // Dua bentuk alamat: /api/entries?f.id=12  dan  /api/entries/12
  app.all(["/api/:t", "/api/:t/:id"], wrap(async (req, res) => {
    const t = req.params.t, cfg = T[t], m = req.method.toLowerCase();
    if (!cfg || !cfg[m]) return res.status(404).json({ error: { message: "Tidak ditemukan" } });

    // Pengecekan izin admin: kecualikan tabel publik utama
    const isPublicTable = (t === "orelines" || t === "entries" || t === "stockpile_entries");
    if (cfg[m] === "admin" && !isPublicTable && (user(req) || {}).role !== "admin")
      return res.status(401).json({ error: { message: "Login admin diperlukan" } });

    const where = [], vals = [];
    if (req.params.id) {                       // id dari alamat /api/:t/:id
      vals.push(String(req.params.id));
      where.push(`e.id = $${vals.length}`);
    }
    for (const [k, v] of Object.entries(req.query)) {
      if (!k.startsWith("f.")) continue;
      const c = k.slice(2);
      if (c !== "id" && !cfg.cols.includes(c)) throw new Error("Kolom filter tidak valid: " + c);
      vals.push(String(v));
      where.push(`e.${c} = $${vals.length}`);
    }
    const W = where.length ? " where " + where.join(" and ") : "";

    if (m === "get") {
      // [UPDATE] GET /api/options menyertakan data Truck Type & Truck No langsung dari tabel master truck_types & trucks
      if (t === "options" && !req.params.id) {
        const filterKey = req.query["f.list_key"];
        const [optRows, ttRows, trRows] = await Promise.all([
          pool.query(`select e.* from options e${W} order by ${cfg.order}`, vals).then((r) => r.rows),
          pool.query(`select tt.code from truck_types tt
                      where tt.code <> 'Wheel Loader'
                      order by case tt.code when 'VOL' then 1 when 'CAT' then 2 when 'DT AKM' then 3 when 'DT FEED' then 4 when 'DT UG' then 5 else 99 end, tt.code`).then((r) => r.rows).catch(() => []),
          pool.query("select truck_type_code, truck_no from trucks where is_active = true order by truck_type_code, id").then((r) => r.rows).catch(() => []),
        ]);
        const nonTruckOpts = optRows.filter((r) => r.list_key !== "truckTypes" && !String(r.list_key || "").startsWith("truck:"));
        const virtualTruckOpts = [];
        ttRows.forEach((tt, idx) => {
          virtualTruckOpts.push({ list_key: "truckTypes", value: tt.code, sort: idx });
        });
        const perTypeIdx = new Map();
        trRows.forEach((tr) => {
          const i = perTypeIdx.get(tr.truck_type_code) || 0;
          perTypeIdx.set(tr.truck_type_code, i + 1);
          virtualTruckOpts.push({ list_key: "truck:" + tr.truck_type_code, value: tr.truck_no, sort: i });
        });
        const merged = [...nonTruckOpts, ...virtualTruckOpts];
        return res.json(filterKey ? merged.filter((r) => r.list_key === String(filterKey)) : merged);
      }

      const lim = Math.min(parseInt(req.query.limit) || 1000, 1000);
      const sql = t === "entries"
        ? `select e.*, json_build_object('name', o.name) as orelines from entries e join orelines o on o.id = e.oreline_id${W} order by ${cfg.order} limit ${lim}`
        : `select e.* from ${t} e${W} order by ${cfg.order}`;
      return res.json((await pool.query(sql, vals)).rows);
    }

    if (m === "post") {
      const rows = [].concat(req.body);
      const client = await pool.connect();
      try {
        await client.query("begin");
        for (const r of rows) {
          // [BARU] Sinkronkan simpan Admin untuk truckTypes & truck:* langsung ke tabel master truck_types & trucks
          if (t === "options" && r && r.list_key === "truckTypes") {
            const code = String(r.value || "").trim();
            if (code) {
              await client.query(
                `insert into truck_types(code, hauler_name, wb_class, aliases)
                 values($1, $1, $1, array[$1])
                 on conflict (code) do nothing`,
                [code]
              );
            }
            continue;
          }
          if (t === "options" && r && String(r.list_key || "").startsWith("truck:")) {
            const code = String(r.list_key).slice(6).trim();
            const unitNo = String(r.value || "").trim();
            if (code && unitNo) {
              await client.query(
                `insert into truck_types(code, hauler_name, wb_class, aliases)
                 values($1, $1, $1, array[$1])
                 on conflict (code) do nothing`,
                [code]
              );
              await client.query(
                `insert into trucks(truck_type_code, truck_no, is_active)
                 values($1, $2, true)
                 on conflict (truck_type_code, truck_no) do update set is_active = true`,
                [code, unitNo]
              );
            }
            continue;
          }

          const ks = cfg.cols.filter((c) => r[c] !== undefined);
          if (!ks.length) throw new Error("Data kosong");

          if (t === "orelines") {
            const checkDup = await client.query(
              "select id from orelines where name = $1 and month = $2",
              [r.name, r.month]
            );
            if (checkDup.rows.length > 0) {
              throw new Error(`Nama oreline "${r.name}" sudah terdaftar untuk bulan ini!`);
            }
          }

          const cleanVals = ks.map((c) => {
            if ((c === "digger" || c === "operator") && (r[c] === "" || r[c] === undefined)) {
              return null;
            }
            return r[c];
          });

          await client.query(
            `insert into ${t}(${ks.join(",")}) values(${ks.map((_, i) => "$" + (i + 1)).join(",")})`,
            cleanVals
          );
        }
        await client.query("commit");
      } catch (e) {
        await client.query("rollback").catch(() => {});
        throw e;
      } finally { client.release(); }
      return res.status(201).json({ ok: true });
    }

    // Ubah data (PUT)
    if (m === "put") {
      if (!where.length) throw new Error("Filter ID wajib untuk update");
      const r = req.body || {};
      const ks = cfg.cols.filter((c) => r[c] !== undefined);
      if (!ks.length) throw new Error("Data update kosong");

      // nama oreline yang sama di bulan yang sama tetap ditolak (selain dirinya sendiri)
      if (t === "orelines" && r.name !== undefined && r.month !== undefined) {
        const id = req.params.id || req.query["f.id"];
        const dup = await pool.query(
          "select id from orelines where name = $1 and month = $2 and id::text <> $3",
          [r.name, r.month, String(id)]
        );
        if (dup.rows.length) throw new Error(`Nama oreline "${r.name}" sudah terdaftar untuk bulan ini!`);
      }

      const setVals = ks.map((c) =>
        (c === "digger" || c === "operator") && r[c] === "" ? null : r[c]);
      const sets = ks.map((c, i) => `${c} = $${i + 1}`).join(", ");
      // nomor parameter WHERE digeser setelah parameter SET
      const shifted = where.map((w) => w.replace(/\$(\d+)/g, (_, n) => "$" + (+n + ks.length)));
      await pool.query(
        `update ${t} e set ${sets} where ${shifted.join(" and ")}`,
        [...setVals, ...vals]
      );
      return res.json({ ok: true });
    }

    if (m !== "delete") return res.status(405).json({ error: { message: "Metode tidak didukung" } });
    if (!where.length) throw new Error("Filter wajib untuk hapus");

    // [BARU] Sinkronkan hapus daftar truck:* di Admin ke tabel master trucks (tanpa merusak FK truck_types)
    if (t === "options" && req.query["f.list_key"]) {
      const lk = String(req.query["f.list_key"]);
      if (lk === "truckTypes") {
        await pool.query("delete from options where list_key = 'truckTypes'");
        return res.json({ ok: true });
      }
      if (lk.startsWith("truck:")) {
        const code = lk.slice(6).trim();
        await pool.query("delete from trucks where truck_type_code = $1", [code]);
        await pool.query("delete from options where list_key = $1", [lk]);
        return res.json({ ok: true });
      }
    }

    await pool.query(`delete from ${t} e${W}`, vals);
    res.json({ ok: true });
  }));

  const PORT = process.env.PORT || 3500;
  app.listen(PORT, () => console.log("Ore Control jalan di port " + PORT + " (server v4)"));
}