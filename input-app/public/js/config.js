// ===== DAFTAR PILIHAN FORM (hanya DATA + fungsi pilihan) =====
// Jangan taruh kode yang menyentuh elemen halaman di file ini: config.js dipakai
// bersama oleh halaman input, stockpile, dan admin. Kode halaman ada di input.js / stockpile.js / admin.js.

const rng = (hi, lo) => Array.from({ length: (hi - lo) / 250 + 1 }, (_, i) => String(hi - i * 250));

const AKM = "9027 9029 9032 9044 9045 9046 9041 9042 9077 9020".split(" ").map((n) => `DT ${n} LIN`)
  .concat("39 40 41 42 43 46 47 48 49 50 51 52 53 54 55 60 61 62 63 64 65 66 67 68 69".split(" ").map((n) => `DT ${n} AKM`));

const CONFIG = {
  locations: ["River Reef", "Hill Reef", "River Reef UG"],
  intPits: ["rr", "hr"],
  
  // Pit Code -> daftar Elevation (boleh juga diketik bebas di form)
  pits: { 
    pa01: rng(40000, 25500), 
    pb01: rng(56000, 41500) 
  },
  
  // Location -> Pit Code dan Int Pit (terkunci). Lokasi UG: pakai Heading Name.
  locationRule: { 
    "River Reef": { pit: "pa01", int: "rr" }, 
    "Hill Reef": { pit: "pb01", int: "hr" } 
  },
  
  months: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sept", "oct", "nov", "dec"],
  shifts: ["DS", "NS"],
  
  truckTypes: {
    VOL: "9173 9174 9175 9176 9177 9178 9181 9182 9183 9192 9193 9194".split(" ").map((n) => "TD " + n),
    CAT: "9051 9052 9055 9058 9073 9074 9075 9076 9077 9210 9211 9212 9213 9231 9232 9233 9234".split(" ").map((n) => "TD " + n),
    "DT AKM": AKM, 
    "DT FEED": AKM,
    "DT UG": "UT1008MUG UT1009MUG UT1012MUG UT1013MUG UT1014MUG UT1015MUG UT1016MUG".split(" "),
  },
  
  diggers: "None,EX 03,EX 19,EX 20,EX 24,BR 02,BR 38,BR 39,EX 9105,EX 9101,EX 9103,EX 9102,EX 9221,EX 9220,EX 7097,EX 9226".split(","),
  materials: ["Oxide", "Transisi", "Transisi 2", "Transisi UG", "Fresh", "Fresh 2", "Reclaim"],
  
  // Huruf Destination di database mengikuti Location oreline: "F1" -> "F1 A"
  destSub: { 
    A: "River Reef", 
    B: "Hill Reef", 
    C: "River Reef UG_Dev", 
    D: "River Reef UG_STP" 
  },
  
  lateMinutes: 30,
};

const DEST = ["F1", "F2", "F3", "F4", "F5", "F6", "LGSP", "LGM UG", "RIM"];

// ===== KELOLA PILIHAN (tabel options + tabel master truck_types & trucks di database) =====
// [UPDATE] GET & SET mendukung key "truckTypes" & "pitCodes" sebagai daftar array tanpa menimpa objek CONFIG.truckTypes / CONFIG.pits
const GET = (k) =>
  k === "dest" ? DEST :
  k === "truckTypes" ? Object.keys(CONFIG.truckTypes) :
  k === "pitCodes" ? Object.keys(CONFIG.pits) :
  k.startsWith("truck:") ? CONFIG.truckTypes[k.slice(6)] :
  k.startsWith("elev:") ? CONFIG.pits[k.slice(5)] :
  CONFIG[k];

const SET = (k, a) => {
  if (k === "dest") DEST.splice(0, DEST.length, ...a);
  else if (k === "truckTypes") {
    const next = {};
    a.forEach((code) => { next[code] = Array.isArray(CONFIG.truckTypes[code]) ? CONFIG.truckTypes[code] : []; });
    CONFIG.truckTypes = next;
  } else if (k === "pitCodes") {
    const next = {};
    a.forEach((code) => { next[code] = Array.isArray(CONFIG.pits[code]) ? CONFIG.pits[code] : []; });
    CONFIG.pits = next;
  } else if (k.startsWith("truck:")) CONFIG.truckTypes[k.slice(6)] = a;
  else if (k.startsWith("elev:")) CONFIG.pits[k.slice(5)] = a;
  else CONFIG[k] = a;
};

const listKeys = () => [
  "locations", "intPits", "materials", "diggers", "dest",
  ...Object.keys(CONFIG.truckTypes).map((k) => "truck:" + k), 
  ...Object.keys(CONFIG.pits).map((k) => "elev:" + k)
];

const LBL = { 
  locations: "Location", 
  intPits: "Int Pit", 
  materials: "Material", 
  diggers: "Digger", 
  dest: "Destination" 
};

const lname = (k) => 
  LBL[k] || (k.startsWith("truck:") ? "Truck No – " + k.slice(6) : "Elevation – " + k.slice(5));

function fill(id, a) { 
  const e = $(id); 
  if (!e) return; 
  const v = e.value; 
  e.innerHTML = opts(a); 
  e.value = v; 
}

function refreshLists() {
  fill("rLoc", CONFIG.locations); 
  fill("rPit", Object.keys(CONFIG.pits)); 
  fill("rInt", CONFIG.intPits);
  
  if (typeof setEl === "function") setEl();
  
  fill("eTT", Object.keys(CONFIG.truckTypes)); 
  fill("eTN", CONFIG.truckTypes[val("eTT")] || []);
  fill("eMat", CONFIG.materials); 
  fill("eDest", DEST); 
  fill("eDig", CONFIG.diggers);
}

// [UPDATE] Terapkan truckTypes & pitCodes lebih dulu sebelum truck:* & elev:* agar sinkron rapi dengan tabel trucks
async function loadOptions() {
  if (!db) return;
  const { data, error } = await db.from("options").select("list_key,value").order("sort").order("id");
  if (error) { 
    console.error(error); 
    return; 
  }
  const g = {};
  data.forEach((r) => (g[r.list_key] ||= []).push(r.value));
  const entries = Object.entries(g).sort(([a], [b]) => {
    const rank = (k) => (k === "truckTypes" || k === "pitCodes" ? 0 : 1);
    return rank(a) - rank(b);
  });
  entries.forEach(([k, a]) => SET(k, a));
  refreshLists();
}