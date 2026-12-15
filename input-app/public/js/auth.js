(function () {
  var role = sessionStorage.getItem("oc_role");
  var path = location.pathname;

  // 1. Belum login -> paksa kembali ke halaman login awal
  if (!role) {
    location.replace("/login");
    return;
  }

  // 2. Operator mencoba buka halaman Admin -> kembalikan ke Beranda
  if (
    (path === "/admin" || path === "/admin.html" || path === "/truck" || path === "/truck.html") &&
    role !== "admin"
  ) {
    location.replace("/");
    return;
  }

  function doLogout() {
    sessionStorage.removeItem("oc_role");
    if (typeof db !== "undefined" && db && db.auth && typeof db.auth.signOut === "function") {
      try {
        Promise.resolve(db.auth.signOut()).catch(function () {});
      } catch (err) {}
    }
    location.replace("/login");
  }

  function getOrCreateModal() {
    var existing = document.getElementById("logoutModal");
    if (existing) return existing;

    var mdl = document.createElement("div");
    mdl.id = "logoutModal";
    mdl.className = "mdl";
    mdl.hidden = true;
    mdl.innerHTML =
      '<div class="card mdl-card" role="dialog" aria-modal="true" aria-labelledby="logoutH">' +
        '<h3 id="logoutH">Yakin ingin keluar?</h3>' +
        '<p>Anda akan kembali ke halaman login awal.</p>' +
        '<div class="bar">' +
          '<button type="button" id="logoutNo">Tidak</button>' +
          '<button type="button" class="danger" id="logoutYes">Ya, Keluar</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(mdl);

    document.getElementById("logoutNo").onclick = function () {
      mdl.hidden = true;
    };
    document.getElementById("logoutYes").onclick = doLogout;

    // Klik area gelap di luar kartu untuk menutup modal
    mdl.onclick = function (e) {
      if (e.target === mdl) mdl.hidden = true;
    };

    return mdl;
  }

  // 3. Atur tampilan Navbar setelah halaman siap
  document.addEventListener("DOMContentLoaded", function () {
    if (role !== "admin") {
      document.querySelectorAll('nav a[href="/admin"], nav a[href="/admin.html"], nav a[href="/truck"], nav a[href="/truck.html"]').forEach(function (el) {
        el.style.display = "none";
      });
    }

    var logoutBtn = document.getElementById("logoutBtn") || document.querySelector(".actions a.login");
    if (logoutBtn) {
      logoutBtn.href = "#";
      logoutBtn.classList.remove("on");
      logoutBtn.setAttribute("aria-label", "Keluar");
      logoutBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>' +
        '<span>Keluar</span>';
    }
  });

  // 4. Klik tombol Keluar -> munculkan konfirmasi Ya / Tidak
  document.addEventListener("click", function (e) {
    var btn = e.target.closest("#logoutBtn, .actions a.login");
    if (!btn) return;

    e.preventDefault();
    var mdl = getOrCreateModal();
    mdl.hidden = false;
  });
})();