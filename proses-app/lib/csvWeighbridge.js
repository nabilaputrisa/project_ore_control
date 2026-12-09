// ============================================================================
// [BARU] lib/csvWeighbridge.js — Pembaca File CSV / XLSX Jembatan Timbang
// Hanya membaca 4 kolom wajib validasi (Date, Shift, Class, No.Unit) +
// 1 kolom opsional Netto (untuk tahap Adjustment), menggunakan pola loop:
//   - if not empty -> looping lanjut terus ke baris berikutnya
//   - if empty     -> berhenti (break), data dianggap selesai di baris itu
// ============================================================================

const XLSX = require("xlsx");
const { normShift, resolveTruckType, DEFAULT_TRUCK_MASTER } = require("./truckMaster");

const NORM = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const ALIAS = {
  entry_date: ["date", "tanggal", "tgl", "tgltimbang", "tanggaltimbang", "datetime", "datein", "dateout", "entrydate"],
  shift: ["shift", "sh"],
  truck_type: ["class", "trucktype", "jenistruck", "jenistruk", "tipetruck", "tipetruk", "type", "tipe", "jenis", "classunit", "unittype", "vehicletype"],
  truck_no: ["trucknumber", "trucknomor", "nomortruk", "notruk", "truckno", "nopol", "nopolisi", "unit", "nounit", "unitno", "nolambung", "lambung", "truckid", "nodt", "dt", "vehicle", "equipment"],
  netto_kg: ["netto", "net", "nettokg", "nettoorekg", "beratnetto", "netweight", "beratbersih", "berat", "tonase", "wmt", "kg"],
  remarks: ["remarks", "remark", "keterangan", "ket", "note", "notes"],
};
const MONTHS = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", mei: "05", jun: "06",
  jul: "07", aug: "08", agu: "08", sep: "09", oct: "10", okt: "10", nov: "11", dec: "12", des: "12",
};
const pad = (n) => String(n).padStart(2, "0");

function formatValidDate(year, month, day) {
  const y = Number(year), m = Number(month), d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function toDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? formatValidDate(d.y, d.m, d.d) : null;
  }
  if (v instanceof Date && !isNaN(v)) {
    return formatValidDate(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  const s = String(v).trim();
  let m;
  if ((m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:\b|[T\s])/))) {
    return formatValidDate(m[1], m[2], m[3]);
  }
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:\b|[T\s])/))) {
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    const p1 = Number(m[1]), p2 = Number(m[2]);
    return p2 > 12 && p1 <= 12 ? formatValidDate(yr, p1, p2) : formatValidDate(yr, p2, p1);
  }
  if ((m = s.match(/^(\d{1,2})[\/\-\s]([a-zA-Z]{3,})[\/\-\s](\d{2,4})(?:\b|[T\s])/))) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mon) return formatValidDate(yr, mon, m[1]);
  }
  if ((m = s.match(/^([a-zA-Z]{3,})\s+(\d{1,2}),?\s+(\d{2,4})(?:\b|[T\s])/))) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mon) return formatValidDate(yr, mon, m[2]);
  }
  return null;
}

function toNumber(v) {
  if (v == null || v === "") return NaN;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  let s = String(v).trim().replace(/[^\d.,\-]/g, "");
  if (!s) return NaN;
  const hasComma = s.includes(",");
  const hasDot = s.includes(".");
  if (hasComma && hasDot) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      s = s.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = s.split(",");
    s = parts.length === 2 && parts[1].length <= 2 ? parts.join(".") : parts.join("");
  } else if (hasDot) {
    const parts = s.split(".");
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].length >= 1)) {
      s = parts.join("");
    }
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}

function normalizeCsvBuffer(buf) {
  const head = buf.slice(0, 4096);
  const looksBinary = head[0] === 0x50 && head[1] === 0x4b || head[0] === 0xd0 && head[1] === 0xcf;
  if (looksBinary) return buf;
  const text = buf.toString("utf8").replace(/^\uFEFF/, "");
  const firstLines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  if (!firstLines.length) return buf;
  const sample = firstLines.join("\n");
  const commaCnt = (sample.match(/,/g) || []).length;
  const semiCnt = (sample.match(/;/g) || []).length;
  const tabCnt = (sample.match(/\t/g) || []).length;
  const sep = semiCnt > commaCnt && semiCnt >= firstLines.length ? ";" : tabCnt > commaCnt && tabCnt >= firstLines.length ? "\t" : null;
  if (!sep) return buf;
  const converted = text
    .split(/\r?\n/)
    .map((line) => line.split(sep).map((cell) => {
      const c = cell.trim();
      return c.includes(",") ? `"${c.replace(/"/g, '""')}"` : c;
    }).join(","))
    .join("\n");
  return Buffer.from(converted, "utf8");
}

// Fungsi baca baris CSV/XLSX khusus 4 kolom wajib validasi (Date, Shift, Class, No.Unit) + opsional Netto:
// - baris tersembunyi (hidden / AutoFilter Excel) dilewati tanpa memutus loop
// - if not empty -> looping lanjut terus ke baris berikutnya
// - if empty     -> berhenti (break), data dianggap selesai di baris tersebut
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

function parseWeighbridgeBuffer(rawBody, truckMaster = DEFAULT_TRUCK_MASTER, options = {}) {
  if (!Buffer.isBuffer(rawBody) || !rawBody.length) {
    throw new Error("File kosong atau tidak terbaca oleh server");
  }
  const head = rawBody.slice(0, 4096);
  const looksBinary = (head[0] === 0x50 && head[1] === 0x4b) || (head[0] === 0xd0 && head[1] === 0xcf);
  const buf = looksBinary ? rawBody : normalizeCsvBuffer(rawBody);
  const wb = XLSX.read(buf, { type: "buffer", raw: true, cellStyles: looksBinary });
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

  const allAliases = Object.values(ALIAS).flat();
  const findHeaderRow = (minMatches) => matrix.findIndex((row, idx) => {
    if (hiddenRows.has(idx) || !Array.isArray(row)) return false;
    const matches = row.filter((cell) => cell != null && allAliases.includes(NORM(cell)));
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
  const headEntries = rawHeads
    .map((h, idx) => ({ idx, label: String(h ?? "").trim() }))
    .filter((h) => h.label !== "");
  const heads = headEntries.map((h) => h.label);
  const colIdx = {};
  for (const [k, al] of Object.entries(ALIAS)) {
    const found = headEntries.find((h) => al.includes(NORM(h.label)));
    if (found) colIdx[k] = found;
  }

  const miss = ["entry_date", "shift", "truck_type", "truck_no"].filter((k) => !colIdx[k]);
  if (miss.length) {
    throw new Error(`Kolom wajib tidak ditemukan (${miss.join(", ")}). Kolom terbaca di file: ${heads.join(", ") || "(kosong)"}`);
  }

  const extractedRows = extractWeighbridgeRowsUntilEmpty(matrix, headerRowIdx, colIdx, hiddenRows);
  if (!extractedRows.length) throw new Error("Tidak ada baris data terlihat setelah header");

  const okAll = [], bad = [];
  for (const row of extractedRows) {
    const d = toDate(row.rawDate);
    const sh = String(row.rawShift ?? "").trim();
    const tn = String(row.rawUnit ?? "").trim().toUpperCase().replace(/\s+/g, " ");
    const tt = resolveTruckType(row.rawClass, tn, truckMaster);

    const missingFields = [];
    if (!d) missingFields.push("Date");
    if (!sh) missingFields.push("Shift");
    if (!tt) missingFields.push("Class/Truck Type");
    if (!tn) missingFields.push("No.Unit");
    if (missingFields.length) {
      bad.push(`baris ${row.rowNum} (${missingFields.join("/")} invalid)`);
      continue;
    }

    const net = row.rawNetto != null ? toNumber(row.rawNetto) : NaN;
    const remarksStr = row.rawRemarks != null ? String(row.rawRemarks).trim() : "";
    const raw4 = {
      date: row.rawDate ?? null,
      shift: row.rawShift ?? null,
      class: row.rawClass ?? null,
      no_unit: row.rawUnit ?? null,
      remarks: remarksStr || null,
    };
    okAll.push([d, normShift(sh), tt, tn, isNaN(net) ? null : net, JSON.stringify(raw4)]);
  }

  if (!okAll.length) {
    throw new Error(`Semua baris gagal diproses (${bad.length} dilewati): ${bad.slice(0, 3).join("; ")}`);
  }

  const targetDate = options && /^\d{4}-\d{2}-\d{2}$/.test(String(options.targetDate || "").trim())
    ? String(options.targetDate).trim()
    : null;
  const ok = targetDate ? okAll.filter((r) => r[0] === targetDate) : okAll;
  if (targetDate && !ok.length) {
    throw new Error(`Tidak ada data untuk tanggal ${targetDate} di baris yang terlihat pada file.`);
  }
  return { ok, bad, hiddenCount: hiddenRows.size };
}

module.exports = {
  ALIAS,
  toDate,
  toNumber,
  normalizeCsvBuffer,
  extractWeighbridgeRowsUntilEmpty,
  parseWeighbridgeBuffer,
};
