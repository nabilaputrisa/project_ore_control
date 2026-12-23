// ============================================================================
// [BARU] lib/validation.js — Mesin Validasi Tahap 1 & Tahap 2 (Database)
// - validateStage1: Lapangan vs Stockpile (8 parameter)
// - validateStage2: Stockpile ROMPAD vs Timbangan (5 parameter + master truk DB)
// ============================================================================

const {
  normVal,
  normTN,
  disp,
  normShift,
  isDirectLgspOrRim,
  normProjectCode,
  resolveProjectCode,
  resolveTruckType,
  loadTruckMaster,
} = require("./truckMaster");

const NO_SP = "Tidak ada data stockpile dengan date, shift, truck type, truck number yang sama";
const NO_WB = "Tidak ada data timbangan dengan date, shift, truck type, truck number yang sama";

function buildCountMap(rows, keyFn) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

// Stage 01a: lapangan vs stockpile (8 parameter: Date, Shift, Oreline_ID, Truck Type, Truck Number, Material, Destination, Load)
async function validateStage1(c) {
  const entRows = (await c.query(
    `select e.id, e.entry_date::text as entry_date, e.shift, e.entry_time::text as entry_time,
            e.oreline_id, o.name as oreline_name, e.truck_type, e.truck_no, e.material, e.destination
     from entries e left join orelines o on o.id = e.oreline_id
     order by e.entry_date, e.entry_time, e.id`
  )).rows;
  const stkRows = (await c.query(
    `select s.id, s.entry_date::text as entry_date, s.shift, s.entry_time::text as entry_time,
            s.oreline_id, o.name as oreline_name, s.truck_type, s.truck_no, s.material, s.destination
     from stockpile_entries s left join orelines o on o.id = s.oreline_id
     order by s.entry_date, s.entry_time, s.id`
  )).rows;

  if (!entRows.length) return;

  const key7 = (r) => [r.entry_date, normVal(r.shift), String(r.oreline_id ?? ""), normVal(r.truck_type), normTN(r.truck_no), normVal(r.material), normVal(r.destination)].join("|");
  const keyTruck = (r) => [r.entry_date, normVal(r.shift), normVal(r.truck_type), normTN(r.truck_no)].join("|");
  const keyOl = (r) => [r.entry_date, normVal(r.shift), String(r.oreline_id ?? "")].join("|");

  const lapCnt7 = buildCountMap(entRows, key7);
  const stkCnt7 = buildCountMap(stkRows, key7);
  const lapCntOl = buildCountMap(entRows, keyOl);
  const stkCntOl = buildCountMap(stkRows, keyOl);

  const usedStk = new Set();
  const resMap = new Map();

  // Pass 1: 1-to-1 match pada 7 parameter (menjamin Load ke-8 ikut diperhitungkan)
  const unmatchedEnt = [];
  for (const e of entRows) {
    const k = key7(e);
    const match = stkRows.find((s) => !usedStk.has(s.id) && key7(s) === k);
    if (match) {
      usedStk.add(match.id);
      resMap.set(e.id, { status: "MATCH", error_report: null });
    } else {
      unmatchedEnt.push(e);
    }
  }

  // Pass 2a: beda Oreline_ID / Material / Destination pada (Date, Shift, Truck Type, Truck No) sama
  const stillUnmatched = [];
  for (const e of unmatchedEnt) {
    const kt = keyTruck(e);
    const cand = stkRows.find((s) => !usedStk.has(s.id) && keyTruck(s) === kt);
    if (!cand) {
      stillUnmatched.push(e);
      continue;
    }
    usedStk.add(cand.id);
    const diffs = [];
    if (String(cand.oreline_id ?? "") !== String(e.oreline_id ?? "")) {
      diffs.push(`Oreline_ID (Lapangan: ${disp(e.oreline_name || e.oreline_id)} vs Stockpile: ${disp(cand.oreline_name || cand.oreline_id)})`);
    }
    if (normVal(cand.material) !== normVal(e.material)) {
      diffs.push(`Material (Lapangan: ${disp(e.material)} vs Stockpile: ${disp(cand.material)})`);
    }
    if (normVal(cand.destination) !== normVal(e.destination)) {
      diffs.push(`Destination (Lapangan: ${disp(e.destination)} vs Stockpile: ${disp(cand.destination)})`);
    }
    resMap.set(e.id, {
      status: "MISMATCH",
      error_report: diffs.length ? `Beda dengan stockpile pada: ${diffs.join("; ")}` : "Data tidak cocok dengan stockpile",
    });
  }

  // Pass 2b: beda Truck Type / Truck No / Material / Destination pada (Date, Shift, Oreline_ID) sama
  const finalUnmatched = [];
  for (const e of stillUnmatched) {
    const ko = keyOl(e);
    const cand = stkRows.find((s) => !usedStk.has(s.id) && keyOl(s) === ko);
    if (!cand) {
      finalUnmatched.push(e);
      continue;
    }
    usedStk.add(cand.id);
    const diffs = [];
    if (normVal(cand.truck_type) !== normVal(e.truck_type)) {
      diffs.push(`Truck Type (Lapangan: ${disp(e.truck_type)} vs Stockpile: ${disp(cand.truck_type)})`);
    }
    if (normTN(cand.truck_no) !== normTN(e.truck_no)) {
      diffs.push(`Truck Number (Lapangan: ${disp(e.truck_no)} vs Stockpile: ${disp(cand.truck_no)})`);
    }
    if (normVal(cand.material) !== normVal(e.material)) {
      diffs.push(`Material (Lapangan: ${disp(e.material)} vs Stockpile: ${disp(cand.material)})`);
    }
    if (normVal(cand.destination) !== normVal(e.destination)) {
      diffs.push(`Destination (Lapangan: ${disp(e.destination)} vs Stockpile: ${disp(cand.destination)})`);
    }
    const lc = lapCntOl.get(ko) || 0;
    const sc = stkCntOl.get(ko) || 0;
    const loadNote = lc === sc
      ? `Load Oreline_ID sama (${lc} vs ${sc})`
      : `Load Oreline_ID beda (Lapangan ${lc} vs Stockpile ${sc})`;
    resMap.set(e.id, {
      status: "MISMATCH",
      error_report: diffs.length ? `${loadNote}, beda pada: ${diffs.join("; ")}` : loadNote,
    });
  }

  // Pass 3: selisih Load atau belum ada pasangan sama sekali di Stockpile
  for (const e of finalUnmatched) {
    const k7 = key7(e);
    const ko = keyOl(e);
    const lc7 = lapCnt7.get(k7) || 0;
    const sc7 = stkCnt7.get(k7) || 0;
    const lcOl = lapCntOl.get(ko) || 0;
    const scOl = stkCntOl.get(ko) || 0;
    let msg = NO_SP;
    if (sc7 > 0 && lc7 > sc7) {
      msg = `Selisih Load: Lapangan ${lc7} load vs Stockpile ${sc7} load (kelebihan ${lc7 - sc7} load di Lapangan)`;
    } else if (scOl > 0) {
      msg = `Selisih Load Oreline_ID: Lapangan ${lcOl} load vs Stockpile ${scOl} load (tidak ada pasangan Truck ${disp(e.truck_type)} ${disp(e.truck_no)} di Stockpile)`;
    }
    resMap.set(e.id, { status: "MISMATCH", error_report: msg });
  }

  const ids = [], statuses = [], errors = [];
  for (const e of entRows) {
    const r = resMap.get(e.id);
    ids.push(e.id);
    statuses.push(r.status);
    errors.push(r.error_report);
  }
  await c.query(
    `update entries e set status = v.status, error_report = v.error_report
     from unnest($1::bigint[], $2::text[], $3::text[]) as v(id, status, error_report)
     where e.id = v.id`,
    [ids, statuses, errors]
  );
}

// Stage 01b / Stage 02: stockpile (ROMPAD) vs timbangan (dipisah per Project RR / HR / RR UG + 5 parameter: Date, Shift, Truck Type, Truck Number, Load)
async function validateStage2(c) {
  const truckMaster = await loadTruckMaster(c);
  const stkRows = (await c.query(
    `select s.id, s.entry_date::text as entry_date, s.shift, s.truck_type, s.truck_no, s.destination,
            o.location, o.pit_code, o.int_pit, o.name as oreline
     from stockpile_entries s
     left join orelines o on o.id = s.oreline_id
     order by s.entry_date, s.id`
  )).rows;

  const hasProjCol = (
    await c.query(
      `select 1 from information_schema.columns
       where table_schema = current_schema() and table_name = 'weighbridge' and column_name = 'project'`
    )
  ).rows.length > 0;
  const wbProjSql = hasProjCol
    ? `coalesce(nullif(trim(project), ''), nullif(trim(raw->>'project'), ''), 'RR')`
    : `coalesce(nullif(trim(raw->>'project'), ''), 'RR')`;

  const wbRows = (await c.query(
    `select id, ${wbProjSql} as project, entry_date::text as entry_date, shift, truck_type, truck_no
     from weighbridge
     order by entry_date, id`
  )).rows;

  const key5Stk = (r) => [
    normVal(resolveProjectCode(r)),
    r.entry_date,
    normVal(normShift(r.shift)),
    normVal(resolveTruckType(r.truck_type, r.truck_no, truckMaster)),
    normTN(r.truck_no),
  ].join("|");

  const key5Wb = (r) => [
    normVal(normProjectCode(r.project) || "RR"),
    r.entry_date,
    normVal(normShift(r.shift)),
    normVal(resolveTruckType(r.truck_type, r.truck_no, truckMaster)),
    normTN(r.truck_no),
  ].join("|");

  const rompadStk = stkRows.filter((s) => !isDirectLgspOrRim(s.destination));
  const rompadCnt = buildCountMap(rompadStk, key5Stk);
  const wbCnt = buildCountMap(wbRows, key5Wb);

  if (stkRows.length) {
    const ids = [], statuses = [], errors = [];
    for (const s of stkRows) {
      ids.push(s.id);
      if (isDirectLgspOrRim(s.destination)) {
        statuses.push("MATCH");
        errors.push(null);
        continue;
      }
      const k = key5Stk(s);
      const sc = rompadCnt.get(k) || 0;
      const wc = wbCnt.get(k) || 0;
      if (wc === 0) {
        statuses.push("MISMATCH");
        errors.push(NO_WB);
      } else if (sc === wc) {
        statuses.push("MATCH");
        errors.push(null);
      } else {
        statuses.push("MISMATCH");
        errors.push(`Selisih Load dengan timbangan: Internal ${sc} load vs Timbangan ${wc} load`);
      }
    }
    await c.query(
      `update stockpile_entries s set status = v.status, error_report = v.error_report
       from unnest($1::bigint[], $2::text[], $3::text[]) as v(id, status, error_report)
       where s.id = v.id`,
      [ids, statuses, errors]
    );
  }

  if (wbRows.length) {
    const ids = [], statuses = [], errors = [];
    for (const w of wbRows) {
      ids.push(w.id);
      const k = key5Wb(w);
      const sc = rompadCnt.get(k) || 0;
      const wc = wbCnt.get(k) || 0;
      if (sc === 0) {
        statuses.push("MISMATCH");
        errors.push(NO_SP);
      } else if (wc === sc) {
        statuses.push("MATCH");
        errors.push(null);
      } else {
        statuses.push("MISMATCH");
        errors.push(`Selisih Load dengan internal: Timbangan ${wc} load vs Internal ${sc} load`);
      }
    }
    await c.query(
      `update weighbridge w set status = v.status, error_report = v.error_report
       from unnest($1::bigint[], $2::text[], $3::text[]) as v(id, status, error_report)
       where w.id = v.id`,
      [ids, statuses, errors]
    );
  }
}

module.exports = {
  NO_SP,
  NO_WB,
  buildCountMap,
  validateStage1,
  validateStage2,
};
