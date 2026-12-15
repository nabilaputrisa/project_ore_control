// ===== HALAMAN ADMIN PILIHAN & OPERATOR (Login PostgreSQL Lokal) =====
(function () {
  "use strict";

  let isAdmin = false;
  let activeKey = "";
  let custom = [];

  const LAPANGAN = [
    { key: "locations",  label: "Location" },
    { key: "pitCodes",   label: "Pit Code",   childPrefix: "elev:",  childTitle: "Elevation per Pit Code" },
    { key: "intPits",    label: "Int Pit" },
    { key: "orelines",   label: "No Oreline" },
    { key: "months",     label: "Month" },
    { key: "shifts",     label: "Shift" },
    { key: "truckTypes", label: "Truck Type", childPrefix: "truck:", childTitle: "Truck No per Truck Type" },
    { key: "materials",  label: "Material" },
    { key: "dest",       label: "Destination" },
    { key: "diggers",    label: "Digger" },
  ];

  const STOCKPILE = [
    { key: "shifts",     label: "Shift" },
    { key: "truckTypes", label: "Truck Type", childPrefix: "truck:", childTitle: "Truck No per Truck Type" },
    { key: "materials",  label: "Material" },
    { key: "dest",       label: "Destination" },
  ];

  const BUILTIN = { lapangan: LAPANGAN, stockpile: STOCKPILE };

  const DEFAULTS = {
    orelines: Array.from({ length: 50 }, (_, i) => String(i + 1)),
  };

  const el = (id) => document.getElementById(id);
  const say = (t) => { const m = el("lMsg"); if (m) m.textContent = t; };
  const cat = () => (el("formCategory") ? el("formCategory").value : "lapangan");
  const escH = (s) => (typeof esc === "function" ? esc(s) : String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])));

  function items(k) {
    try {
      const a = typeof GET === "function" ? GET(k) : [];
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }

  function allKeys() {
    try { return typeof listKeys === "function" ? listKeys() : []; } catch (e) { return []; }
  }

  function loadCustom() {
    custom = items("_lists").map((s) => { try { return JSON.parse(s); } catch (e) { return null; } }).filter(Boolean);
  }

  const parents = () => [...(BUILTIN[cat()] || []), ...custom.filter((c) => c.cat === cat())];
  const getParent = () => parents().find((p) => p.key === el("lSel").value);

  function nameOf(k) {
    const own = custom.find((c) => c.key === k);
    if (own) return own.label;
    for (const c of custom) {
      if (c.childPrefix && k.startsWith(c.childPrefix)) return `${c.childLabel} – ${k.slice(c.childPrefix.length)}`;
    }
    return typeof lname === "function" ? lname(k) : k;
  }

  async function persist(k, a) {
    if (typeof db === "undefined" || !db) return typeof NOCONN !== "undefined" ? NOCONN : "Tidak terhubung ke database.";
    let r = await db.from("options").delete().eq("list_key", k);
    if (!r.error && a.length) {
      r = await db.from("options").insert(a.map((value, i) => ({ list_key: k, value, sort: i })));
    }
    if (r.error) return r.error.message;
    if (typeof SET === "function") SET(k, a);
    return null;
  }

  // ---------- Render Daftar Pilihan ----------
  function renderLists() {
    const s = el("lSel");
    if (!s || !el("formCategory")) return;

    loadCustom();

    const opts = parents().map((p) => ({ key: p.key, name: p.label }));
    const v = s.value;
    s.innerHTML = opts.map((o) => `<option value="${escH(o.key)}">${escH(o.name)}</option>`).join("");
    s.value = opts.some((o) => o.key === v) ? v : (opts[0] ? opts[0].key : "");

    const nb = document.querySelector(".newbox");
    if (nb) nb.hidden = true;

    onParentChange();
  }

  function onParentChange() {
    activeKey = el("lSel").value;
    renderChildren(getParent());
    updateTextarea();
  }

  function renderChildren(p) {
    const card = el("cardAnak");
    if (!card) return;
    if (!p || !p.childPrefix) { card.hidden = true; return; }

    const fromList = items(p.key).map((n) => p.childPrefix + n);
    const fromKeys = allKeys().filter((k) => k.startsWith(p.childPrefix));
    const keys = [...new Set([...fromList, ...fromKeys])];

    el("judulAnak").textContent = p.childTitle;
    el("isiAnak").innerHTML = keys.length
      ? keys.map((k) => `<button type="button" class="chip${k === activeKey ? " aktif" : ""}" data-key="${escH(k)}">${escH(nameOf(k))}</button>`).join("")
      : '<small>Belum ada item. Tambahkan lewat kolom di bawah.</small>';
    card.hidden = false;
  }

  function updateTextarea() {
    const t = el("lTxt");
    if (!t) return;
    const list = activeKey ? items(activeKey) : [];
    const fill = list.length ? list : (DEFAULTS[activeKey] || []);
    t.value = fill.join("\n");
    if (!list.length && fill.length) say("Isi default ditampilkan. Klik Simpan pilihan untuk menyimpannya.");
  }

  function bindPanel() {
    const catEl = el("formCategory");
    if (catEl) catEl.onchange = () => renderLists();

    const sel = el("lSel");
    if (sel) sel.onchange = sel.oninput = () => onParentChange();

    const anak = el("isiAnak");
    if (anak) {
      anak.addEventListener("click", (e) => {
        const btn = e.target.closest(".chip");
        if (!btn) return;
        activeKey = btn.dataset.key;
        renderChildren(getParent());
        updateTextarea();
        say("");
      });
    }

    const save = el("lSave");
    if (save) {
      save.onclick = async () => {
        const k = activeKey;
        if (!k) { say("Tidak ada daftar yang dipilih."); return; }
        const a = [...new Set(el("lTxt").value.split("\n").map((x) => x.trim()).filter(Boolean))];
        if (!a.length) { say("Minimal 1 pilihan."); return; }

        const err = await persist(k, a);
        if (err) { say("✗ " + err); return; }

        if (typeof refreshLists === "function") refreshLists();
        const keep = activeKey;
        const parentKey = el("lSel").value;
        renderLists();
        el("lSel").value = parentKey;
        activeKey = keep;
        renderChildren(getParent());
        updateTextarea();
        say(`✓ Berhasil menyimpan ${a.length} pilihan`);
      };
    }

    async function addItem(inputEl) {
      const name = (inputEl.value || "").trim();
      if (!name) { say("Nama belum diisi."); return; }

      const p = getParent();
      if (!p || !p.childPrefix) {
        say("Pilih daftar yang punya sub-daftar dulu (mis. Truck Type).");
        return;
      }

      const k = p.childPrefix + name;
      const parentItems = items(p.key);
      if (!parentItems.includes(name)) {
        const err = await persist(p.key, [...parentItems, name]);
        if (err) { say("✗ " + err); return; }
      }

      if (!items(k).length && typeof SET === "function") SET(k, []);
      if (typeof refreshLists === "function") refreshLists();

      const parentKey = el("lSel").value;
      renderLists();
      el("lSel").value = parentKey;
      activeKey = k;
      renderChildren(getParent());
      updateTextarea();

      inputEl.value = "";
      say("✓ Item dibuat. Isi pilihannya di bawah, lalu klik Simpan pilihan.");
    }

    const add = el("nOk");
    if (add) add.onclick = () => addItem(el("nName"));

    const addAnak = el("nAnakOk");
    if (addAnak) addAnak.onclick = () => addItem(el("nAnak"));
    const inAnak = el("nAnak");
    if (inAnak) inAnak.onkeydown = (e) => { if (e.key === "Enter") addItem(inAnak); };

    const chk = el("nListAnak");
    if (chk) chk.onchange = () => { const w = el("nAnakWrap"); if (w) w.hidden = !chk.checked; };

    const nl = el("nListOk");
    if (nl) {
      nl.onclick = async () => {
        const label = (el("nList").value || "").trim();
        if (!label) { say("Nama daftar belum diisi."); return; }
        const punya = !!(chk && chk.checked);
        const childLabel = ((el("nListAnakNama") || {}).value || "").trim();
        if (punya && !childLabel) { say("Nama sub-daftar belum diisi."); return; }

        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        if (!slug) { say("Nama daftar tidak valid."); return; }
        const key = "c_" + slug;

        loadCustom();
        const dupe = custom.some((c) => c.key === key) ||
          parents().some((p) => p.label.toLowerCase() === label.toLowerCase());
        if (dupe) { say("Daftar dengan nama itu sudah ada."); return; }

        const entry = { key, label, cat: cat() };
        if (punya) {
          entry.childPrefix = key + ":";
          entry.childLabel = childLabel;
          entry.childTitle = `${childLabel} per ${label}`;
        }

        const err = await persist("_lists", [...custom.map((c) => JSON.stringify(c)), JSON.stringify(entry)]);
        if (err) { say("✗ " + err); return; }

        if (typeof refreshLists === "function") refreshLists();
        renderLists();
        el("lSel").value = key;
        onParentChange();

        el("nList").value = "";
        if (el("nListAnakNama")) el("nListAnakNama").value = "";
        if (chk) { chk.checked = false; el("nAnakWrap").hidden = true; }
        say(punya
          ? `✓ Daftar "${label}" dibuat. Tambahkan ${childLabel} lewat kolom di card, lalu isi pilihannya.`
          : `✓ Daftar "${label}" dibuat. Isi pilihannya di bawah, lalu klik Simpan pilihan.`);
      };
    }

    const del = el("lDel");
    if (del) {
      del.onclick = async () => {
        const k = activeKey;
        if (!k) return;
        const ok = await ocConfirm({
          title: "Hapus Daftar Pilihan?",
          message: `Seluruh isi daftar "${nameOf(k)}" akan dihapus dari database.`,
          confirmText: "Ya, Hapus",
          danger: true,
        });
        if (!ok) return;

        async function wipe(key) {
          if (typeof db !== "undefined" && db) await db.from("options").delete().eq("list_key", key);
          try { localStorage.removeItem(key); } catch (e) {}
          if (typeof SET === "function") SET(key, []);
        }

        const cp = custom.find((c) => c.key === k);
        if (cp) {
          if (cp.childPrefix) {
            for (const ck of allKeys().filter((x) => x.startsWith(cp.childPrefix))) await wipe(ck);
          }
          await wipe(k);
          const err = await persist("_lists", custom.filter((c) => c.key !== k).map((c) => JSON.stringify(c)));
          if (err) { say("✗ " + err); return; }
        } else {
          await wipe(k);
          const p = getParent();
          if (p && p.childPrefix && k.startsWith(p.childPrefix)) {
            const nm = k.slice(p.childPrefix.length);
            await persist(p.key, items(p.key).filter((x) => x !== nm));
          }
        }

        if (typeof refreshLists === "function") refreshLists();
        const parentKey = el("lSel").value;
        renderLists();
        el("lSel").value = parentKey;
        onParentChange();
        say("✓ Daftar berhasil dihapus");
      };
    }
  }

  // ---------- Kelola Operator Lapangan & Ore Checker (pakai db.from agar otomatis bawa oc_token) ----------
  function initPersonDateSelects() {
    const dEl = el("newOpDay");
    const mEl = el("newOpMonth");
    const yEl = el("newOpYear");
    if (!dEl || !mEl || !yEl) return;

    const now = new Date();
    const curY = now.getFullYear();
    const curM = String(now.getMonth() + 1).padStart(2, "0");
    const curD = String(now.getDate()).padStart(2, "0");

    const bulan = [
      "Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];

    dEl.innerHTML = Array.from({ length: 31 }, (_, i) => {
      const v = String(i + 1).padStart(2, "0");
      return `<option value="${v}">${v}</option>`;
    }).join("");

    mEl.innerHTML = bulan.map((nama, i) => {
      const v = String(i + 1).padStart(2, "0");
      return `<option value="${v}">${nama}</option>`;
    }).join("");

    const years = [];
    for (let y = curY - 5; y <= curY + 1; y++) {
      years.push(`<option value="${y}">${y}</option>`);
    }
    yEl.innerHTML = years.join("");

    dEl.value = curD;
    mEl.value = curM;
    yEl.value = String(curY);
  }

  function formatRegDate(val) {
    if (!val) return "";
    const raw = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const [y, m, d] = raw.split("-");
      return `${d}/${m}/${y}`;
    }
    const dt = new Date(raw);
    if (!isNaN(dt)) {
      return `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
    }
    return raw.slice(0, 10);
  }

  async function loadPersonList() {
    const boxLap = el("opListLap");
    const boxSp = el("opListSp");
    if (!boxLap && !boxSp) return;
    try {
      const [r1, r2] = await Promise.all([
        db.from("operators").select("*").order("name"),
        db.from("ore_checkers").select("*").order("name"),
      ]);

      const renderTable = (rows, tbl) => {
        if (!Array.isArray(rows) || !rows.length) {
          return '<small>Belum ada nama terdaftar.</small>';
        }
        const body = rows.map((r, idx) => {
          let surname = r.surname || "";
          let nickname = r.nickname || "";
          if (!surname && !nickname && r.name) {
            const m = /^(.+?)\s*\((.+)\)$/.exec(String(r.name).trim());
            if (m) {
              nickname = m[1].trim();
              surname = m[2].trim();
            } else {
              nickname = String(r.name).trim();
            }
          }
          const tgl = formatRegDate(r.registered_date) || "-";
          return (
            `<tr>` +
              `<td>${idx + 1}</td>` +
              `<td>${escH(tgl)}</td>` +
              `<td>${escH(surname || "-")}</td>` +
              `<td>${escH(nickname || "-")}</td>` +
              `<td style="white-space:nowrap">` +
                `<button type="button" class="ic del" data-del-tbl="${tbl}" data-del-id="${escH(r.id)}" title="Hapus" aria-label="Hapus"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg></button>` +
              `</td>` +
            `</tr>`
          );
        }).join("");

        return (
          `<div class="tblwrap">` +
            `<table class="tbl">` +
              `<thead>` +
                `<tr>` +
                  `<th>No</th>` +
                  `<th>Tanggal Daftar</th>` +
                  `<th>Sure Name</th>` +
                  `<th>Nickname</th>` +
                  `<th>Aksi</th>` +
                `</tr>` +
              `</thead>` +
              `<tbody>${body}</tbody>` +
            `</table>` +
          `</div>`
        );
      };

      if (boxLap) boxLap.innerHTML = renderTable(r1.data || [], "operators");
      if (boxSp) boxSp.innerHTML = renderTable(r2.data || [], "ore_checkers");
    } catch (e) {
      if (el("opMsg")) el("opMsg").textContent = "✗ Gagal memuat daftar nama.";
    }
  }

  function bindPersonPanel() {
    initPersonDateSelects();

    if (el("addOpBtn")) {
      el("addOpBtn").onclick = async () => {
        const tbl = el("opTarget") ? el("opTarget").value : "operators";
        const surEl = el("newOpSurname");
        const nickEl = el("newOpNickname");
        const msg = el("opMsg");

        const surname = ((surEl && surEl.value) || "").trim();
        const nickname = ((nickEl && nickEl.value) || "").trim();
        const day = el("newOpDay") ? el("newOpDay").value : "";
        const month = el("newOpMonth") ? el("newOpMonth").value : "";
        const year = el("newOpYear") ? el("newOpYear").value : "";

        if (!surname) { msg.textContent = "Surname belum diisi."; return; }
        if (!nickname) { msg.textContent = "Nickname belum diisi."; return; }

        // Validasi tanggal kalender (mis. cegah 31 Februari)
        const testDate = new Date(Number(year), Number(month) - 1, Number(day));
        if (
          testDate.getFullYear() !== Number(year) ||
          testDate.getMonth() !== Number(month) - 1 ||
          testDate.getDate() !== Number(day)
        ) {
          msg.textContent = "Tanggal tidak valid.";
          return;
        }

        const registered_date = `${year}-${month}-${day}`;
        const name = `${nickname} (${surname})`;

        const { error } = await db.from(tbl).insert({
          name,
          surname,
          nickname,
          registered_date,
        });
        if (error) {
          msg.textContent = "✗ " + error.message;
          return;
        }

        if (surEl) surEl.value = "";
        if (nickEl) nickEl.value = "";
        msg.textContent = `✓ "${name}" ditambahkan.`;
        loadPersonList();
      };
    }

    ["opListLap", "opListSp"].forEach((id) => {
      const box = el(id);
      if (!box) return;
      box.addEventListener("click", async (e) => {
        const btn = e.target.closest("[data-del-id]");
        if (!btn) return;
        const row = btn.closest(".ol-row");
        const label = row && row.querySelector("b") ? row.querySelector("b").textContent.trim() : "nama ini";
        const ok = await ocConfirm({
          title: "Hapus Nama Personel?",
          message: `Hapus "${label}" dari daftar?`,
          confirmText: "Ya, Hapus",
          danger: true,
        });
        if (!ok) return;

        const { error } = await db.from(btn.dataset.delTbl).delete().eq("id", btn.dataset.delId);
        if (error) {
          if (el("opMsg")) el("opMsg").textContent = "✗ " + error.message;
          return;
        }
        loadPersonList();
      });
    });
  }

  // ---------- Auth ----------
  async function syncAndRenderLists() {
    if (typeof loadOptions === "function") {
      try { await loadOptions(); } catch (e) { console.error("loadOptions:", e); }
    }
    try { renderLists(); } catch (e) { console.error("renderLists:", e); }
  }

  async function checkAuth() {
    if (typeof db === "undefined" || !db || !db.auth) return;
    const { data } = await db.auth.getSession();
    isAdmin = !!(data && data.session);

    if (!isAdmin) {
      sessionStorage.removeItem("oc_role");
      location.replace("/login");
      return;
    }

    await syncAndRenderLists();

    const admEl = el("adm");
    if (admEl) admEl.hidden = false;

    loadPersonList();
  }

  // ---------- Init ----------
  try { bindPanel(); } catch (e) { console.error("bindPanel:", e); }
  try { bindPersonPanel(); } catch (e) { console.error("bindPersonPanel:", e); }

  window.addEventListener("pageshow", (e) => {
    if (e.persisted && isAdmin) {
      syncAndRenderLists();
      loadPersonList();
    }
  });

  checkAuth();
})();