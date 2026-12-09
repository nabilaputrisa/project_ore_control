// ============================================================================
// [BARU] js/main.js — Loader Halaman Partial, Navigasi, Badge, Tema & Inisialisasi
// ============================================================================

const PAGE_PARTIALS = [
  "pages/data-mentah.html",
  "pages/validasi1.html",
  "pages/validasi2.html",
  "pages/adjustment.html",
  "pages/adjustment-sementara.html",
  "pages/adjustment-final.html",
  "pages/adjustment-summary.html",
  "pages/lainnya.html",
];

let pagesLoaded = false;
let pendingInitialPage = "data";

async function loadPagePartials() {
  const container = document.getElementById("pages-container");
  if (!container) return;

  const htmlChunks = await Promise.all(
    PAGE_PARTIALS.map(async (url) => {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error(`Gagal memuat ${url} (HTTP ${res.status})`);
      return res.text();
    })
  );

  container.innerHTML = htmlChunks.join("\n");
  pagesLoaded = true;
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

  if (typeof updateAdjustmentBadgesOnly === "function") {
    updateAdjustmentBadgesOnly();
  }
}

function switchPage(pageId) {
  if (!pagesLoaded) {
    pendingInitialPage = pageId;
    return;
  }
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
  if (pageId === "ore-inventory") renderOreInventoryPage();
  if (pageId === "adjustment") renderAdjustmentOverview();
  if (pageId === "adjustment-sementara") renderAdjustmentSementaraPage();
  if (pageId === "adjustment-final") renderAdjustmentFinalPage();
  if (pageId === "adjustment-summary") renderAdjustmentSummaryPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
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
  if (currentActivePage === "adjustment") renderAdjustmentOverview();
  if (currentActivePage === "adjustment-sementara") renderAdjustmentSementaraPage();
  if (currentActivePage === "adjustment-final") renderAdjustmentFinalPage();
  if (currentActivePage === "adjustment-summary") renderAdjustmentSummaryPage();
  if (currentActivePage === "ore-inventory") renderOreInventoryPage();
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

document.addEventListener("DOMContentLoaded", async () => {
  let savedTheme = "light";
  try { savedTheme = localStorage.getItem("proses_theme") || "light"; } catch (_) {}
  applyTheme(savedTheme);

  try {
    await loadPagePartials();
  } catch (err) {
    console.error("Gagal memuat partial halaman:", err);
    const container = document.getElementById("pages-container");
    if (container) {
      container.innerHTML = `<div class="card-box p-6 text-red">Gagal memuat tampilan halaman: ${err.message}. Pastikan aplikasi dijalankan melalui server Express (bukan dibuka langsung via file://).</div>`;
    }
    return;
  }

  const monthSel = document.getElementById("global-month");
  if (monthSel) monthSel.value = "ALL";
  switchRawTab("lapangan");
  switchPage(pendingInitialPage || "data");
  if ((pendingInitialPage || "data") !== "data") {
    loadDataFromServer();
  }

  setInterval(() => {
    if (document.visibilityState === "visible" && !isSyncing) {
      loadDataFromServer();
    }
  }, 20000);
});
