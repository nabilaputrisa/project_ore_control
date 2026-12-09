(function () {
  if (sessionStorage.getItem("oc_role")) {
    location.replace("/");
    return;
  }

  var roleChoice = document.getElementById("roleChoice");
  var admForm = document.getElementById("admForm");
  var aEm = document.getElementById("aEm");
  var aPw = document.getElementById("aPw");
  var aErr = document.getElementById("aErr");
  var aBtn = document.getElementById("aBtn");

  function loginMsg(err) {
    var m = String((err && err.message) || "").toLowerCase();
    if (m.includes("invalid") || m.includes("credential") || m.includes("401")) return "Username atau password salah.";
    if (m.includes("fetch") || m.includes("network")) return "Tidak ada koneksi ke server. Coba lagi.";
    return "Login gagal: " + ((err && err.message) || "Terjadi kesalahan");
  }

  // 1. Operator: auto masuk tanpa password
  document.getElementById("opBtn").onclick = async function () {
    if (typeof db !== "undefined" && db && db.auth) {
      try { await db.auth.signOut(); } catch (e) {}
    }
    sessionStorage.setItem("oc_role", "operator");
    location.replace("/");
  };

  // 2. Buka form Admin
  document.getElementById("showAdmBtn").onclick = function () {
    roleChoice.hidden = true;
    admForm.hidden = false;
    aEm.focus();
  };

  document.getElementById("backBtn").onclick = function () {
    admForm.hidden = true;
    roleChoice.hidden = false;
    aErr.textContent = "";
    aPw.value = "";
  };

  // 3. Admin: cek username & password ke database (admin1 / admin2)
  async function doLogin() {
    var username = String(aEm.value || "").trim();
    var password = aPw.value;

    if (!username && !password) { aErr.textContent = "Isi username dan password."; return; }
    if (!username) { aErr.textContent = "Username belum diisi."; return; }
    if (!password) { aErr.textContent = "Password belum diisi."; return; }
    if (typeof db === "undefined" || !db || !db.auth) { aErr.textContent = "Tidak terhubung ke database."; return; }

    aBtn.disabled = true;
    aErr.textContent = "Memeriksa…";

    try {
      var res = await db.auth.signInWithPassword({ email: username, password: password });
      if (res.error) {
        aErr.textContent = loginMsg(res.error);
        aBtn.disabled = false;
        return;
      }
      sessionStorage.setItem("oc_role", "admin");
      location.replace("/"); // Ubah ke "/admin" jika ingin langsung masuk halaman Admin
    } catch (e) {
      aErr.textContent = loginMsg(e);
      aBtn.disabled = false;
    }
  }

  aBtn.onclick = doLogin;
  aPw.addEventListener("keydown", function (e) {
    if (e.key === "Enter") doLogin();
  });
})();