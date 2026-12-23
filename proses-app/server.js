// ============================================================================
// [UPDATE] server.js — Entry Point & API Router Aplikasi Pengolahan Data
// Logika terpisah per proses ke folder lib/:
// - lib/truckMaster.js    (Master Tipe Truk, Unit Truk & Library Truck Factor)
// - lib/csvWeighbridge.js (Pembaca CSV/XLSX 4 kolom + Netto dengan if-empty break)
// - lib/validation.js     (Mesin Validasi Tahap 1 & Tahap 2)
// ============================================================================

require("dotenv").config();
const express = require("express");
const { Pool } = require("pg");

const {
  DEFAULT_TRUCK_TYPES,
  DEFAULT_TRUCKS,
  DEFAULT_TRUCK_FACTORS,
  truckTypesToFactorList,
  buildTruckMasterIndex,
  canonicalTruckType,
  resolveTruckType,
  normShift,
  normSurveyScope,
  normProjectCode,
  resolveProjectCode,
  ensureTruckMasterSchema,
  loadTruckMaster,
} = require("./lib/truckMaster");
const {
  toDate,
  toNumber,
  extractWeighbridgeRowsUntilEmpty,
  parseWeighbridgeBuffer,
} = require("./lib/csvWeighbridge");
const { validateStage1, validateStage2 } = require("./lib/validation");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = (s, v) => pool.query(s, v).then((r) => r.rows);

const COLS = {
  entries: "e.id, e.entry_date::text as entry_date, e.shift, e.entry_time::text as entry_time, e.oreline_id, o.name as oreline, o.location, o.pit_code, o.int_pit, o.elevation, o.no_oreline, o.month as oreline_month, o.source, o.ore_spotter, e.truck_type, e.truck_no, e.material, e.destination, e.digger, e.operator, e.is_late, e.saved_at::text as saved_at, e.status, e.error_report",
  stockpile_entries: "e.id, e.entry_date::text as entry_date, e.shift, e.entry_time::text as entry_time, e.oreline_id, o.name as oreline, o.location, o.pit_code, o.int_pit, o.elevation, o.no_oreline, o.month as oreline_month, e.truck_type, e.truck_no, e.material, e.destination, e.ore_checker, e.is_late, e.saved_at::text as saved_at, e.status, e.error_report",
  weighbridge: "e.id, coalesce(nullif(trim(e.project), ''), 'RR') as project, e.entry_date::text as entry_date, e.shift, e.truck_type, e.truck_no, e.netto_kg, coalesce(e.raw->>'remarks', '') as remarks, e.saved_at::text as saved_at, e.status, e.error_report",
};

const dmtOf = (wmt, p) => (process.env.DMT_MODE === "multiply" ? (wmt * p) / 100 : wmt * (1 - p / 100));

function formatUtcDate(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDateStrict(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim().slice(0, 10));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return formatUtcDate(dt);
}

// Hitung rentang minggu Senin s.d. Minggu dari tanggal YYYY-MM-DD (UTC-safe)
function getMonSunWeekRange(dateStr) {
  const iso = parseIsoDateStrict(dateStr);
  if (!iso) return null;
  const [y, mo, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const day = dt.getUTCDay(); // 0=Minggu, 1=Senin, ..., 6=Sabtu
  const diffToMon = day === 0 ? -6 : 1 - day;
  const mon = new Date(Date.UTC(y, mo - 1, d + diffToMon));
  const sun = new Date(Date.UTC(y, mo - 1, d + diffToMon + 6));
  return { week_start: formatUtcDate(mon), week_end: formatUtcDate(sun) };
}

let hasLgspTfCol = false;

async function ensureLgspSurveySchema(dbPool) {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS lgsp_weekly_surveys (
       id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       scope text NOT NULL DEFAULT 'LGSP',
       week_start date NOT NULL,
       week_end date NOT NULL,
       volume numeric(14,4) NOT NULL,
       density numeric(10,4) NOT NULL,
       survey_tonnage numeric(14,4) NOT NULL,
       prev_stock_tonnage numeric(14,4) NOT NULL DEFAULT 0,
       diff_tonnage numeric(14,4) NOT NULL,
       truck_factors jsonb,
       updated_at timestamptz DEFAULT now()
     )`,
    `ALTER TABLE lgsp_weekly_surveys ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'LGSP'`,
    `ALTER TABLE lgsp_weekly_surveys ALTER COLUMN scope SET DEFAULT 'LGSP'`,
    `ALTER TABLE lgsp_weekly_surveys ADD COLUMN IF NOT EXISTS truck_factors jsonb`,
    `UPDATE lgsp_weekly_surveys a
     SET scope = 'LGSP'
     WHERE (a.scope IS NULL OR trim(a.scope) = '' OR a.scope IN ('LGSP RR', 'LGSP HR', 'LGSP UG'))
       AND NOT EXISTS (
         SELECT 1 FROM lgsp_weekly_surveys b
         WHERE b.scope = 'LGSP' AND b.week_start = a.week_start AND b.id <> a.id
       )`,
    `ALTER TABLE lgsp_weekly_surveys DROP CONSTRAINT IF EXISTS lgsp_weekly_surveys_week_start_key`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_lgsp_weekly_surveys_scope_start ON lgsp_weekly_surveys (scope, week_start)`,
  ];
  for (const sql of stmts) {
    try {
      await dbPool.query(sql);
    } catch (e) {
      console.error("Inisialisasi tabel lgsp_weekly_surveys gagal:", e.message);
    }
  }
  try {
    const chk = await dbPool.query(
      `select 1 from information_schema.columns
       where table_schema = current_schema() and table_name = 'lgsp_weekly_surveys' and column_name = 'truck_factors'`
    );
    hasLgspTfCol = chk.rows.length > 0;
  } catch (_) {}
}

async function ensureRompadMcSchema(dbPool) {
  try {
    await dbPool.query(
      `CREATE TABLE IF NOT EXISTS rompad_mc_settings (
         id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
         bucket text NOT NULL,
         month_ym text NOT NULL,
         mc_pct numeric(6,3) NOT NULL DEFAULT 4 CHECK (mc_pct >= 0 AND mc_pct <= 100),
         truck_factors jsonb,
         updated_at timestamptz DEFAULT now(),
         UNIQUE (bucket, month_ym)
       )`
    );
  } catch (e) {
    console.error("Inisialisasi tabel rompad_mc_settings gagal:", e.message);
  }
}

function normRompadBucketServer(v) {
  const raw = String(v || "").trim().toUpperCase().replace(/\s+/g, " ");
  if (raw === "RR UG MUD" || raw === "UG MUD") return "RR UG MUD";
  if (raw === "RR UG ORE" || raw === "UG ORE" || raw === "RR UG" || raw === "UG") return "RR UG ORE";
  if (raw === "HR" || raw === "HILL REEF") return "HR";
  if (raw === "RR" || raw === "RIVER REEF") return "RR";
  return null;
}

async function getCurrentTruckFactorSnapshot(dbPool) {
  try {
    const ttRows = (
      await dbPool.query(
        `select code,
                tf_oxide::float as tf_oxide,
                tf_transisi::float as tf_transisi,
                tf_transisi_2::float as tf_transisi_2,
                tf_transisi_ug::float as tf_transisi_ug,
                tf_fresh::float as tf_fresh,
                tf_fresh_2::float as tf_fresh_2,
                tf_reclaim::float as tf_reclaim
         from truck_types`
      )
    ).rows;
    return truckTypesToFactorList(ttRows);
  } catch (_) {
    return DEFAULT_TRUCK_FACTORS;
  }
}

function sanitizeTruckFactorSnapshot(rawList) {
  if (!Array.isArray(rawList)) return null;
  const cleaned = rawList
    .map((x) => ({
      truck_type_code: String(x && x.truck_type_code || "").trim(),
      material: String(x && x.material || "").trim(),
      factor: x && x.factor != null && Number.isFinite(Number(x.factor)) ? Number(x.factor) : null,
    }))
    .filter((x) => x.truck_type_code && x.material && x.factor != null);
  return cleaned.length ? cleaned : null;
}

function detectProjectFromFileName(fileName, parsedRows = []) {
  const fn = String(fileName || "").toUpperCase();
  if (/RR[\s_-]*UG|RIVER[\s_-]*REEF[\s_-]*UG|UNDERGROUND|\bUG\b/.test(fn)) return "RR UG";
  if (/HILL[\s_-]*REEF|\bHR\b|\bPB01\b/.test(fn)) return "HR";
  if (/RIVER[\s_-]*REEF|\bRR\b|\bPA01\b/.test(fn)) return "RR";
  if (Array.isArray(parsedRows) && parsedRows.length) {
    const ugCount = parsedRows.filter((r) => String(r[2] || "").toUpperCase() === "DT UG" || /^UT/i.test(String(r[3] || ""))).length;
    if (ugCount > parsedRows.length / 2) return "RR UG";
  }
  return null;
}

async function resolveUploadProject(client, reqProject, fileName, parsedRows) {
  const fromQuery = normProjectCode(reqProject);
  const fromNameOrRows = detectProjectFromFileName(fileName, parsedRows);
  if (fromNameOrRows) return fromNameOrRows;
  if (fromQuery) return fromQuery;

  // Fallback: cocokkan (entry_date, truck_no) terhadap stockpile_entries agar file tanpa nama pit tetap terdeteksi akurat
  const dates = [...new Set(parsedRows.map((r) => r[0]))];
  if (dates.length) {
    const normTn = (v) => String(v || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
    const wbKeys = new Set(parsedRows.map((r) => `${r[0]}|${normTn(r[3])}`));
    const stkRows = (
      await client.query(
        `select s.entry_date::text as entry_date, s.truck_no,
                o.location, o.pit_code, o.int_pit, o.name as oreline
         from stockpile_entries s
         left join orelines o on o.id = s.oreline_id
         where s.entry_date = any($1::date[])
           and coalesce(lower(s.destination), '') not like '%lgsp%'
           and coalesce(lower(s.destination), '') not like '%rim%'`,
        [dates]
      )
    ).rows;
    const votes = { RR: 0, HR: 0, "RR UG": 0 };
    for (const r of stkRows) {
      if (!wbKeys.has(`${r.entry_date}|${normTn(r.truck_no)}`)) continue;
      const p = resolveProjectCode(r);
      if (votes[p] != null) votes[p] += 1;
    }
    const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > 0) return best[0];
  }
  return "RR";
}

let hasWbProjectCol = false;
let hasWbuProjectCol = false;

const wbProjExpr = (alias = "") => {
  const p = alias ? `${alias}.` : "";
  return hasWbProjectCol
    ? `coalesce(nullif(trim(${p}project), ''), nullif(trim(${p}raw->>'project'), ''), 'RR')`
    : `coalesce(nullif(trim(${p}raw->>'project'), ''), 'RR')`;
};

async function ensureWeighbridgeProjectSchema(dbPool) {
  const checkCol = async (tbl) => {
    const r = await dbPool.query(
      `select 1 from information_schema.columns
       where table_schema = current_schema() and table_name = $1 and column_name = 'project'`,
      [tbl]
    );
    return r.rows.length > 0;
  };
  for (const tbl of ["weighbridge_uploads", "weighbridge"]) {
    try {
      if (!(await checkCol(tbl))) {
        await dbPool.query(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS project text NOT NULL DEFAULT 'RR'`);
      }
    } catch (e) {
      console.warn(`Kolom ${tbl}.project belum dapat ditambahkan otomatis (${e.message}); memakai fallback raw->>'project'.`);
    }
  }
  try {
    hasWbuProjectCol = await checkCol("weighbridge_uploads");
    hasWbProjectCol = await checkCol("weighbridge");
  } catch (_) {}
}

async function start() {
  // Pastikan tabel master truck_types (termasuk Truck Factor), trucks, lgsp_weekly_surveys, dan kolom project weighbridge tersedia otomatis
  await ensureTruckMasterSchema(pool);
  await ensureLgspSurveySchema(pool);
  await ensureRompadMcSchema(pool);
  await ensureWeighbridgeProjectSchema(pool);
  COLS.weighbridge = `e.id, ${wbProjExpr("e")} as project, e.entry_date::text as entry_date, e.shift, e.truck_type, e.truck_no, e.netto_kg, coalesce(e.raw->>'remarks', '') as remarks, e.saved_at::text as saved_at, e.status, e.error_report`;
  const app = express();
  const wrap = (f) => (req, res) => Promise.resolve(f(req, res)).catch((e) => res.status(400).json({ error: { message: e.message } }));
  app.use(express.static(__dirname + "/public"));
  app.use(express.json());

  // Master Truk & Truck Factor (dibaca dari 1 tabel terpadu truck_types + relasi 1:N ke trucks)
  app.get("/api/truck-master", wrap(async (req, res) => {
    try {
      const [truckTypes, trucks] = await Promise.all([
        q(`select code, hauler_name, wb_class, aliases,
                  tf_oxide::float as tf_oxide,
                  tf_transisi::float as tf_transisi,
                  tf_transisi_2::float as tf_transisi_2,
                  tf_transisi_ug::float as tf_transisi_ug,
                  tf_fresh::float as tf_fresh,
                  tf_fresh_2::float as tf_fresh_2,
                  tf_reclaim::float as tf_reclaim
           from truck_types
           order by case code when 'VOL' then 1 when 'CAT' then 2 when 'DT AKM' then 3 when 'DT FEED' then 4 when 'DT UG' then 5 when 'Wheel Loader' then 6 else 99 end, code`),
        q("select id, truck_type_code, truck_no, is_active from trucks where is_active = true order by truck_type_code, id"),
      ]);
      const truckFactors = truckTypesToFactorList(truckTypes);
      res.json({ truckTypes, trucks, truckFactors });
    } catch (e) {
      res.json({
        truckTypes: DEFAULT_TRUCK_TYPES,
        trucks: DEFAULT_TRUCKS,
        truckFactors: DEFAULT_TRUCK_FACTORS,
      });
    }
  }));

  // Data Mentah & Ringkasan
  app.get("/api/summary", wrap(async (req, res) => {
    const o = {};
    for (const t of Object.keys(COLS)) o[t] = await q(`select status, count(*)::int as n from ${t} group by 1`);
    res.json(o);
  }));

  app.get("/api/orelines", wrap(async (req, res) => {
    res.json(await q("select id, name, location, pit_code, int_pit, elevation, no_oreline, month, source, ore_spotter, created_at::text as created_at from orelines order by created_at desc, id desc"));
  }));

  app.get("/api/data/:t", wrap(async (req, res) => {
    const t = req.params.t;
    if (!COLS[t]) throw new Error("Tabel tidak valid");
    const w = [], v = [];
    if (req.query.date) { v.push(req.query.date); w.push(`e.entry_date = $${v.length}`); }
    if (req.query.status) { v.push(req.query.status); w.push(`e.status = $${v.length}`); }
    const lim = Math.min(parseInt(req.query.limit, 10) || 50000, 100000);
    const j = t === "weighbridge" ? "" : "left join orelines o on o.id = e.oreline_id";
    res.json(await q(`select ${COLS[t]} from ${t} e ${j} ${w.length ? "where " + w.join(" and ") : ""} order by e.entry_date desc, e.saved_at desc, e.id desc limit ${lim}`, v));
  }));

  // Upload CSV/XLSX Weighbridge (semua baris di file per pit RR/HR/RR UG, otomatis melindungi tanggal yang sudah 100% MATCH pada pit tersebut)
  app.post("/api/weighbridge/upload", express.raw({ type: () => true, limit: "30mb" }), wrap(async (req, res) => {
    const truckMaster = await loadTruckMaster(pool);
    const fileName = String(req.query.name || "upload");
    const { ok, bad } = parseWeighbridgeBuffer(req.body, truckMaster);
    const c = await pool.connect();
    let project = "RR";
    let insertedCount = 0;
    let protectedDates = [];
    try {
      await c.query("begin");
      project = await resolveUploadProject(c, req.query.project, fileName, ok);
      const allDates = [...new Set(ok.map((r) => r[0]))];

      const wbStatusRows = (await c.query(
        `select entry_date::text as entry_date,
                bool_and(status = 'MATCH') as all_wb_match
         from weighbridge
         where entry_date = any($1::date[])
           and ${wbProjExpr()} = $2
         group by entry_date`,
        [allDates, project]
      )).rows;
      const stkRawRows = (await c.query(
        `select s.entry_date::text as entry_date,
                s.status,
                o.location, o.pit_code, o.int_pit, o.name as oreline
         from stockpile_entries s
         left join orelines o on o.id = s.oreline_id
         where s.entry_date = any($1::date[])
           and coalesce(lower(s.destination), '') not like '%lgsp%'
           and coalesce(lower(s.destination), '') not like '%rim%'`,
        [allDates]
      )).rows;
      const stkByDate = new Map();
      for (const r of stkRawRows) {
        if (resolveProjectCode(r) !== project) continue;
        if (!stkByDate.has(r.entry_date)) stkByDate.set(r.entry_date, true);
        if (r.status !== "MATCH") stkByDate.set(r.entry_date, false);
      }
      const protectedSet = new Set(
        wbStatusRows
          .filter((r) => r.all_wb_match && stkByDate.get(r.entry_date) === true)
          .map((r) => r.entry_date)
      );
      protectedDates = [...protectedSet].sort();

      const rowsToSave = ok.filter((r) => !protectedSet.has(r[0]));
      const datesToReplace = [...new Set(rowsToSave.map((r) => r[0]))];

      if (rowsToSave.length) {
        await c.query(
          `delete from weighbridge
           where entry_date = any($1::date[])
             and ${wbProjExpr()} = $2`,
          [datesToReplace, project]
        );
        await c.query(
          `delete from weighbridge_uploads u
           where not exists (select 1 from weighbridge w where w.batch_id = u.id)`
        );

        const b = hasWbuProjectCol
          ? (
              await c.query(
                "insert into weighbridge_uploads(project,file_name,row_count) values($1,$2,$3) returning id",
                [project, fileName, rowsToSave.length]
              )
            ).rows[0].id
          : (
              await c.query(
                "insert into weighbridge_uploads(file_name,row_count) values($1,$2) returning id",
                [fileName, rowsToSave.length]
              )
            ).rows[0].id;
        const batchIds = rowsToSave.map(() => b);
        const projects = rowsToSave.map(() => project);
        const dates = rowsToSave.map((r) => r[0]);
        const shifts = rowsToSave.map((r) => r[1]);
        const truckTypes = rowsToSave.map((r) => r[2]);
        const truckNos = rowsToSave.map((r) => r[3]);
        const nettos = rowsToSave.map((r) => r[4]);
        const raws = rowsToSave.map((r) => {
          try {
            const obj = typeof r[5] === "string" ? JSON.parse(r[5]) : (r[5] || {});
            obj.project = project;
            return JSON.stringify(obj);
          } catch (_) {
            return JSON.stringify({ project });
          }
        });
        if (hasWbProjectCol) {
          await c.query(
            `insert into weighbridge(batch_id,project,entry_date,shift,truck_type,truck_no,netto_kg,raw)
             select * from unnest($1::bigint[], $2::text[], $3::date[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::jsonb[])`,
            [batchIds, projects, dates, shifts, truckTypes, truckNos, nettos, raws]
          );
        } else {
          await c.query(
            `insert into weighbridge(batch_id,entry_date,shift,truck_type,truck_no,netto_kg,raw)
             select * from unnest($1::bigint[], $2::date[], $3::text[], $4::text[], $5::text[], $6::numeric[], $7::jsonb[])`,
            [batchIds, dates, shifts, truckTypes, truckNos, nettos, raws]
          );
        }
        insertedCount = rowsToSave.length;
      }
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({
      project,
      masuk: insertedCount,
      dilewati: bad.length,
      contoh_dilewati: bad.slice(0, 5),
      tanggal_terlindungi: protectedDates,
    });
  }));

  app.get("/api/weighbridge/uploads", wrap(async (req, res) => {
    const batchProjSql = hasWbuProjectCol
      ? `coalesce(nullif(trim(u.project), ''), max(nullif(trim(w.raw->>'project'), '')), '')`
      : `coalesce(max(nullif(trim(w.raw->>'project'), '')), '')`;
    const [batches, orphans] = await Promise.all([
      q(
        `select u.id,
                ${batchProjSql} as project,
                u.file_name,
                u.row_count,
                count(w.id)::int as active_rows,
                min(w.entry_date)::text as min_date,
                max(w.entry_date)::text as max_date,
                count(distinct w.entry_date)::int as date_count,
                array_agg(distinct extract(year from w.entry_date)::int order by extract(year from w.entry_date)::int desc) as years,
                array_agg(distinct extract(month from w.entry_date)::int order by extract(month from w.entry_date)::int) as months,
                u.uploaded_at::text as uploaded_at
         from weighbridge_uploads u
         left join weighbridge w on w.batch_id = u.id
         group by u.id
         having count(w.id) > 0
         order by u.id desc
         limit 200`
      ),
      q(
        `select ${wbProjExpr()} as project,
                count(*)::int as active_rows,
                min(entry_date)::text as min_date,
                max(entry_date)::text as max_date,
                count(distinct entry_date)::int as date_count,
                array_agg(distinct extract(year from entry_date)::int order by extract(year from entry_date)::int desc) as years,
                array_agg(distinct extract(month from entry_date)::int order by extract(month from entry_date)::int) as months,
                max(saved_at)::text as uploaded_at
         from weighbridge
         where batch_id is null
         group by 1`
      ),
    ]);
    const list = batches.map((b) => ({
      ...b,
      project: normProjectCode(b.project) || detectProjectFromFileName(b.file_name) || "RR",
    }));
    for (const orp of orphans) {
      if (orp.active_rows > 0) {
        const proj = normProjectCode(orp.project) || "RR";
        list.push({
          id: 0,
          project: proj,
          file_name: `(Data lama ${proj} tanpa info file)`,
          row_count: orp.active_rows,
          active_rows: orp.active_rows,
          min_date: orp.min_date,
          max_date: orp.max_date,
          date_count: orp.date_count,
          years: orp.years || [],
          months: orp.months || [],
          uploaded_at: orp.uploaded_at,
        });
      }
    }
    res.json(list);
  }));

  app.post("/api/weighbridge/uploads/delete-many", wrap(async (req, res) => {
    const rawIds = Array.isArray(req.body && req.body.ids) ? req.body.ids : [];
    const ids = [...new Set(rawIds.map(Number).filter((n) => Number.isInteger(n) && n >= 0))];
    if (!ids.length) throw new Error("Tidak ada file yang dipilih untuk dihapus");
    const c = await pool.connect();
    try {
      await c.query("begin");
      const realIds = ids.filter((id) => id > 0);
      if (realIds.length) {
        await c.query("delete from weighbridge_uploads where id = any($1::bigint[])", [realIds]);
      }
      if (ids.includes(0)) {
        const orphanProj = normProjectCode(req.body && req.body.orphan_project);
        if (orphanProj) {
          await c.query(`delete from weighbridge where batch_id is null and ${wbProjExpr()} = $1`, [orphanProj]);
        } else {
          await c.query("delete from weighbridge where batch_id is null");
        }
      }
      await validateStage2(c);
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({ ok: true, deleted_count: ids.length });
  }));

  app.delete("/api/weighbridge/uploads/:id", wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 0) throw new Error("ID file backup tidak valid");
    const c = await pool.connect();
    try {
      await c.query("begin");
      if (id === 0) {
        const orphanProj = normProjectCode(req.query.project);
        if (orphanProj) {
          await c.query(`delete from weighbridge where batch_id is null and ${wbProjExpr()} = $1`, [orphanProj]);
        } else {
          await c.query("delete from weighbridge where batch_id is null");
        }
      } else {
        await c.query("delete from weighbridge_uploads where id = $1", [id]);
      }
      await validateStage2(c);
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({ ok: true, id });
  }));
  app.delete("/api/weighbridge", wrap(async (req, res) => {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("delete from weighbridge");
      await c.query("delete from weighbridge_uploads");
      await validateStage2(c);
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({ ok: true });
  }));

  // Validasi Tahap 1 & Tahap 2
  app.post("/api/validate", wrap(async (req, res) => {
    const c = await pool.connect();
    try { await c.query("begin"); await validateStage1(c); await validateStage2(c); await c.query("commit"); }
    catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({ ok: true });
  }));

  // Adjustment Presets & Runs
  app.get("/api/presets", wrap(async (req, res) => res.json((await q("select pct::float as pct from adjust_presets order by pct")).map((r) => r.pct))));
  app.post("/api/presets", wrap(async (req, res) => {
    const p = Number(req.body.pct);
    if (!(p > 0 && p <= 15)) throw new Error("Persen harus lebih dari 0 dan maksimal 15");
    await q("insert into adjust_presets(pct) values($1) on conflict do nothing", [p]);
    res.json({ ok: true });
  }));
  app.delete("/api/presets/:pct", wrap(async (req, res) => { await q("delete from adjust_presets where pct=$1", [req.params.pct]); res.json({ ok: true }); }));

  app.post("/api/adjust", wrap(async (req, res) => {
    const { pct, from, to, save } = req.body, p = Number(pct);
    if (!(p >= 0 && p <= 15)) throw new Error("Persen harus 0 sampai 15");
    if (!from || !to) throw new Error("Isi tanggal dari dan sampai");
    const rows = (await q("select entry_date::text as entry_date, shift, truck_type, (sum(netto_kg)/1000)::float as wmt from weighbridge where status='MATCH' and netto_kg is not null and entry_date between $1 and $2 group by 1,2,3 order by 1,2,3", [from, to]))
      .map((r) => ({ ...r, pct: p, dmt: dmtOf(r.wmt, p) }));
    if (save) for (const r of rows) await q("insert into adjustment_runs(entry_date,shift,truck_type,pct,wmt,dmt,created_by) values($1,$2,$3,$4,$5,$6,$7)", [r.entry_date, r.shift, r.truck_type, p, r.wmt, r.dmt, "tim data"]);
    res.json(rows);
  }));
  app.get("/api/adjust", wrap(async (req, res) => res.json(await q("select entry_date::text as entry_date, shift, truck_type, pct::float as pct, wmt::float as wmt, dmt::float as dmt, created_by, created_at::text as created_at from adjustment_runs order by id desc limit 200"))));

  // Pengaturan Moisture Content (MC%) ROMPAD per (Bucket, Bulan) + Snapshot Truck Factor
  app.get("/api/rompad-mc", wrap(async (req, res) => {
    const rows = await q(
      `select id, bucket, month_ym, mc_pct::float as mc_pct, truck_factors, updated_at::text as updated_at
       from rompad_mc_settings
       order by bucket, month_ym desc`
    );
    res.json(rows);
  }));

  app.post("/api/rompad-mc", wrap(async (req, res) => {
    const bucket = normRompadBucketServer(req.body && req.body.bucket);
    if (!bucket) throw new Error("Bucket ROMPAD tidak valid (gunakan RR, HR, RR UG ORE, atau RR UG MUD)");
    const rawYm = String((req.body && req.body.month_ym) || "DEFAULT").trim().toUpperCase();
    const monthYm = rawYm === "DEFAULT" ? "DEFAULT" : /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : null;
    if (!monthYm) throw new Error("Format bulan tidak valid (gunakan YYYY-MM atau DEFAULT)");
    const mcPct = Number(req.body && req.body.mc_pct);
    if (!Number.isFinite(mcPct) || mcPct < 0 || mcPct > 100) {
      throw new Error("Nilai MC% harus berupa angka antara 0 sampai 100");
    }
    const tfSnap = sanitizeTruckFactorSnapshot(req.body && req.body.truck_factors) || (await getCurrentTruckFactorSnapshot(pool));
    const rows = await q(
      `insert into rompad_mc_settings (bucket, month_ym, mc_pct, truck_factors, updated_at)
       values ($1, $2, $3, $4::jsonb, now())
       on conflict (bucket, month_ym) do update set
         mc_pct = excluded.mc_pct,
         truck_factors = excluded.truck_factors,
         updated_at = now()
       returning id, bucket, month_ym, mc_pct::float as mc_pct, truck_factors, updated_at::text as updated_at`,
      [bucket, monthYm, mcPct, JSON.stringify(tfSnap)]
    );
    res.json(rows[0]);
  }));

  app.delete("/api/rompad-mc", wrap(async (req, res) => {
    const bucket = normRompadBucketServer(req.query && req.query.bucket);
    if (!bucket) throw new Error("Bucket ROMPAD tidak valid");
    const rawYm = String((req.query && req.query.month_ym) || "DEFAULT").trim().toUpperCase();
    const monthYm = rawYm === "DEFAULT" ? "DEFAULT" : /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : null;
    if (!monthYm) throw new Error("Format bulan tidak valid");
    await q("delete from rompad_mc_settings where bucket = $1 and month_ym = $2", [bucket, monthYm]);
    res.json({ ok: true, bucket, month_ym: monthYm });
  }));

  // Survey Periode LGSP (Gabungan) & RIM (Rentang Tanggal Custom) untuk Adjustment Final
  app.get("/api/lgsp-surveys", wrap(async (req, res) => {
    const scopeFilter = req.query.scope ? normSurveyScope(req.query.scope) : null;
    if (req.query.scope && !scopeFilter) throw new Error("Scope survey tidak valid");
    const tfSelect = hasLgspTfCol ? "truck_factors," : "null::jsonb as truck_factors,";
    const rows = await q(
      `select id,
              case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end as scope,
              week_start::text as week_start,
              week_end::text as week_end,
              volume::float as volume,
              density::float as density,
              survey_tonnage::float as survey_tonnage,
              prev_stock_tonnage::float as prev_stock_tonnage,
              diff_tonnage::float as diff_tonnage,
              ${tfSelect}
              updated_at::text as updated_at
       from lgsp_weekly_surveys
       ${scopeFilter ? "where (case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end) = $1" : ""}
       order by week_start desc`,
      scopeFilter ? [scopeFilter] : []
    );
    res.json(rows);
  }));

  app.post("/api/lgsp-surveys", wrap(async (req, res) => {
    const scope = normSurveyScope(req.body.scope);
    if (!scope) throw new Error("Scope survey tidak valid (gunakan LGSP atau RIM)");

    const startDate = parseIsoDateStrict(req.body.week_start || req.body.date_from);
    const endDate = parseIsoDateStrict(req.body.week_end || req.body.date_to);
    if (!startDate || !endDate) {
      throw new Error("Isi Dari Tanggal dan Sampai Tanggal dengan format YYYY-MM-DD yang valid");
    }
    if (startDate > endDate) {
      throw new Error("Dari Tanggal tidak boleh lebih besar dari Sampai Tanggal");
    }

    const editId = req.body.id != null && req.body.id !== "" ? Number(req.body.id) : null;
    if (editId != null && !Number.isInteger(editId)) {
      throw new Error("ID survey tidak valid");
    }

    const volume = Number(req.body.volume);
    const density = Number(req.body.density);
    const prevStock = req.body.prev_stock_tonnage === "" || req.body.prev_stock_tonnage == null
      ? 0
      : Number(req.body.prev_stock_tonnage);

    if (!Number.isFinite(volume) || volume < 0) throw new Error("Volume harus berupa angka >= 0");
    if (!Number.isFinite(density) || density <= 0) throw new Error("Density harus berupa angka > 0");
    if (!Number.isFinite(prevStock) || prevStock < 0) throw new Error("Stock tonase sebelumnya harus berupa angka >= 0");

    // Pastikan tidak ada bentrok rentang tanggal dengan periode survey lain pada scope yang sama
    const overlaps = await q(
      `select id, week_start::text as week_start, week_end::text as week_end
       from lgsp_weekly_surveys
       where (case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end) = $4
         and week_start <= $2::date
         and week_end >= $1::date
         and ($3::bigint is null or id <> $3::bigint)
         and ($3::bigint is not null or week_start <> $1::date)
       limit 1`,
      [startDate, endDate, editId, scope]
    );
    if (overlaps.length) {
      const ov = overlaps[0];
      throw new Error(`Rentang tanggal bentrok dengan survey ${scope} tersimpan (${ov.week_start} s/d ${ov.week_end}). Edit atau hapus periode tersebut terlebih dahulu.`);
    }

    const surveyTonnage = volume * density;
    const diffTonnage = surveyTonnage - prevStock;
    const tfSnap = hasLgspTfCol
      ? (sanitizeTruckFactorSnapshot(req.body && req.body.truck_factors) || (await getCurrentTruckFactorSnapshot(pool)))
      : null;

    let rows;
    if (editId != null) {
      rows = hasLgspTfCol
        ? await q(
            `update lgsp_weekly_surveys
             set scope = $1,
                 week_start = $2,
                 week_end = $3,
                 volume = $4,
                 density = $5,
                 survey_tonnage = $6,
                 prev_stock_tonnage = $7,
                 diff_tonnage = $8,
                 truck_factors = $9::jsonb,
                 updated_at = now()
             where id = $10
             returning id,
                       case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end as scope,
                       week_start::text as week_start,
                       week_end::text as week_end,
                       volume::float as volume,
                       density::float as density,
                       survey_tonnage::float as survey_tonnage,
                       prev_stock_tonnage::float as prev_stock_tonnage,
                       diff_tonnage::float as diff_tonnage,
                       truck_factors,
                       updated_at::text as updated_at`,
            [scope, startDate, endDate, volume, density, surveyTonnage, prevStock, diffTonnage, JSON.stringify(tfSnap), editId]
          )
        : await q(
            `update lgsp_weekly_surveys
             set scope = $1,
                 week_start = $2,
                 week_end = $3,
                 volume = $4,
                 density = $5,
                 survey_tonnage = $6,
                 prev_stock_tonnage = $7,
                 diff_tonnage = $8,
                 updated_at = now()
             where id = $9
             returning id,
                       case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end as scope,
                       week_start::text as week_start,
                       week_end::text as week_end,
                       volume::float as volume,
                       density::float as density,
                       survey_tonnage::float as survey_tonnage,
                       prev_stock_tonnage::float as prev_stock_tonnage,
                       diff_tonnage::float as diff_tonnage,
                       null::jsonb as truck_factors,
                       updated_at::text as updated_at`,
            [scope, startDate, endDate, volume, density, surveyTonnage, prevStock, diffTonnage, editId]
          );
    }

    if (!rows || !rows.length) {
      rows = hasLgspTfCol
        ? await q(
            `insert into lgsp_weekly_surveys (scope, week_start, week_end, volume, density, survey_tonnage, prev_stock_tonnage, diff_tonnage, truck_factors, updated_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now())
             on conflict (scope, week_start) do update set
               week_end = excluded.week_end,
               volume = excluded.volume,
               density = excluded.density,
               survey_tonnage = excluded.survey_tonnage,
               prev_stock_tonnage = excluded.prev_stock_tonnage,
               diff_tonnage = excluded.diff_tonnage,
               truck_factors = excluded.truck_factors,
               updated_at = now()
             returning id,
                       case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end as scope,
                       week_start::text as week_start,
                       week_end::text as week_end,
                       volume::float as volume,
                       density::float as density,
                       survey_tonnage::float as survey_tonnage,
                       prev_stock_tonnage::float as prev_stock_tonnage,
                       diff_tonnage::float as diff_tonnage,
                       truck_factors,
                       updated_at::text as updated_at`,
            [scope, startDate, endDate, volume, density, surveyTonnage, prevStock, diffTonnage, JSON.stringify(tfSnap)]
          )
        : await q(
            `insert into lgsp_weekly_surveys (scope, week_start, week_end, volume, density, survey_tonnage, prev_stock_tonnage, diff_tonnage, updated_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, now())
             on conflict (scope, week_start) do update set
               week_end = excluded.week_end,
               volume = excluded.volume,
               density = excluded.density,
               survey_tonnage = excluded.survey_tonnage,
               prev_stock_tonnage = excluded.prev_stock_tonnage,
               diff_tonnage = excluded.diff_tonnage,
               updated_at = now()
             returning id,
                       case when upper(trim(coalesce(scope, ''))) = 'RIM' then 'RIM' else 'LGSP' end as scope,
                       week_start::text as week_start,
                       week_end::text as week_end,
                       volume::float as volume,
                       density::float as density,
                       survey_tonnage::float as survey_tonnage,
                       prev_stock_tonnage::float as prev_stock_tonnage,
                       diff_tonnage::float as diff_tonnage,
                       null::jsonb as truck_factors,
                       updated_at::text as updated_at`,
            [scope, startDate, endDate, volume, density, surveyTonnage, prevStock, diffTonnage]
          );
    }
    res.json(rows[0]);
  }));

  app.delete("/api/lgsp-surveys/:key", wrap(async (req, res) => {
    const rawKey = String(req.params.key || "").trim();
    if (/^\d+$/.test(rawKey)) {
      await q("delete from lgsp_weekly_surveys where id = $1", [Number(rawKey)]);
      return res.json({ ok: true, id: Number(rawKey) });
    }
    const iso = parseIsoDateStrict(rawKey);
    if (!iso) throw new Error("ID atau tanggal survey tidak valid");
    await q("delete from lgsp_weekly_surveys where week_start = $1", [iso]);
    res.json({ ok: true, week_start: iso });
  }));

  app.listen(process.env.PORT || 4000, () => console.log("Pengolahan Data jalan di port " + (process.env.PORT || 4000)));
}

if (require.main === module) start();
module.exports = {
  parseWeighbridgeBuffer,
  extractWeighbridgeRowsUntilEmpty,
  buildTruckMasterIndex,
  resolveTruckType,
  toDate,
  toNumber,
  canonicalTruckType,
  normShift,
  validateStage2,
  getMonSunWeekRange,
  ensureTruckMasterSchema: () => ensureTruckMasterSchema(pool),
};
