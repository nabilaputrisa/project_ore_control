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
  weighbridge: "e.id, e.entry_date::text as entry_date, e.shift, e.truck_type, e.truck_no, e.netto_kg, coalesce(e.raw->>'remarks', '') as remarks, e.saved_at::text as saved_at, e.status, e.error_report",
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
       updated_at timestamptz DEFAULT now()
     )`,
    `ALTER TABLE lgsp_weekly_surveys ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'LGSP'`,
    `ALTER TABLE lgsp_weekly_surveys ALTER COLUMN scope SET DEFAULT 'LGSP'`,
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
      return;
    }
  }
}

async function start() {
  // Pastikan tabel master truck_types (termasuk Truck Factor), trucks, dan lgsp_weekly_surveys tersedia otomatis
  await ensureTruckMasterSchema(pool);
  await ensureLgspSurveySchema(pool);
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

  // Upload CSV/XLSX Weighbridge (per tanggal, otomatis melindungi tanggal yang sudah 100% MATCH)
  app.post("/api/weighbridge/upload", express.raw({ type: () => true, limit: "30mb" }), wrap(async (req, res) => {
    const truckMaster = await loadTruckMaster(pool);
    const targetDate = req.query.date ? String(req.query.date).trim() : null;
    const { ok, bad } = parseWeighbridgeBuffer(req.body, truckMaster, { targetDate });

    const c = await pool.connect();
    let insertedCount = 0;
    let protectedDates = [];
    try {
      await c.query("begin");
      const allDates = [...new Set(ok.map((r) => r[0]))];

      const wbStatusRows = (await c.query(
        `select entry_date::text as entry_date,
                bool_and(status = 'MATCH') as all_wb_match
         from weighbridge
         where entry_date = any($1::date[])
         group by entry_date`,
        [allDates]
      )).rows;
      const stkStatusRows = (await c.query(
        `select entry_date::text as entry_date,
                bool_and(status = 'MATCH') as all_stk_match
         from stockpile_entries
         where entry_date = any($1::date[])
           and coalesce(lower(destination), '') not like '%lgsp%'
           and coalesce(lower(destination), '') not like '%rim%'
         group by entry_date`,
        [allDates]
      )).rows;
      const stkMatchMap = new Map(stkStatusRows.map((r) => [r.entry_date, Boolean(r.all_stk_match)]));
      const protectedSet = new Set(
        wbStatusRows
          .filter((r) => r.all_wb_match && stkMatchMap.get(r.entry_date) === true)
          .map((r) => r.entry_date)
      );
      protectedDates = [...protectedSet].sort();

      const rowsToSave = ok.filter((r) => !protectedSet.has(r[0]));
      const datesToReplace = [...new Set(rowsToSave.map((r) => r[0]))];

      if (rowsToSave.length) {
        await c.query("delete from weighbridge where entry_date = any($1::date[])", [datesToReplace]);

        const b = (await c.query("insert into weighbridge_uploads(file_name,row_count) values($1,$2) returning id", [String(req.query.name || "upload"), rowsToSave.length])).rows[0].id;
        const batchIds = rowsToSave.map(() => b);
        const dates = rowsToSave.map((r) => r[0]);
        const shifts = rowsToSave.map((r) => r[1]);
        const truckTypes = rowsToSave.map((r) => r[2]);
        const truckNos = rowsToSave.map((r) => r[3]);
        const nettos = rowsToSave.map((r) => r[4]);
        const raws = rowsToSave.map((r) => r[5]);
        await c.query(
          `insert into weighbridge(batch_id,entry_date,shift,truck_type,truck_no,netto_kg,raw)
           select * from unnest($1::bigint[], $2::date[], $3::text[], $4::text[], $5::text[], $6::numeric[], $7::jsonb[])`,
          [batchIds, dates, shifts, truckTypes, truckNos, nettos, raws]
        );
        insertedCount = rowsToSave.length;
      }
      await c.query("commit");
    } catch (e) { await c.query("rollback"); throw e; } finally { c.release(); }
    res.json({
      masuk: insertedCount,
      dilewati: bad.length,
      contoh_dilewati: bad.slice(0, 5),
      tanggal_terlindungi: protectedDates,
    });
  }));

  app.get("/api/weighbridge/uploads", wrap(async (req, res) => res.json(await q("select id, file_name, row_count, uploaded_at::text as uploaded_at from weighbridge_uploads order by id desc limit 50"))));
  app.delete("/api/weighbridge/uploads/:id", wrap(async (req, res) => { await q("delete from weighbridge_uploads where id=$1", [req.params.id]); res.json({ ok: true }); }));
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

  // Survey Periode LGSP (Gabungan) & RIM (Rentang Tanggal Custom) untuk Adjustment Final
  app.get("/api/lgsp-surveys", wrap(async (req, res) => {
    const scopeFilter = req.query.scope ? normSurveyScope(req.query.scope) : null;
    if (req.query.scope && !scopeFilter) throw new Error("Scope survey tidak valid");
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

    let rows;
    if (editId != null) {
      rows = await q(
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
                   coalesce(nullif(trim(scope), ''), 'LGSP RR') as scope,
                   week_start::text as week_start,
                   week_end::text as week_end,
                   volume::float as volume,
                   density::float as density,
                   survey_tonnage::float as survey_tonnage,
                   prev_stock_tonnage::float as prev_stock_tonnage,
                   diff_tonnage::float as diff_tonnage,
                   updated_at::text as updated_at`,
        [scope, startDate, endDate, volume, density, surveyTonnage, prevStock, diffTonnage, editId]
      );
    }

    if (!rows || !rows.length) {
      rows = await q(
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
                   coalesce(nullif(trim(scope), ''), 'LGSP RR') as scope,
                   week_start::text as week_start,
                   week_end::text as week_end,
                   volume::float as volume,
                   density::float as density,
                   survey_tonnage::float as survey_tonnage,
                   prev_stock_tonnage::float as prev_stock_tonnage,
                   diff_tonnage::float as diff_tonnage,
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
