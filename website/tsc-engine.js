/* Teacher Sha Speaking Club: kecil sahaja, bercakap dengan sistem tempahan (booking engine).
   Tiada rahsia di sini. Semua harga dan bayaran disemak di server, bukan di pelayar. */
(function () {
  "use strict";
  var ENGINE = String(window.TSC_ENGINE || "").replace(/\/+$/, "");
  var M = ["Januari", "Februari", "Mac", "April", "Mei", "Jun", "Julai", "Ogos", "September", "Oktober", "November", "Disember"];
  var D = ["Ahad", "Isnin", "Selasa", "Rabu", "Khamis", "Jumaat", "Sabtu"];

  function parts(s) { return new Date(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))); }
  function fmt(s) { var d = parts(s); return D[d.getUTCDay()] + ", " + d.getUTCDate() + " " + M[d.getUTCMonth()] + " " + d.getUTCFullYear(); }
  function compact(s) { return s.replace(/-/g, ""); }
  function rm(n) { n = Number(n); return "RM" + (n % 1 ? n.toFixed(2) : n); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  function request(path, opts) {
    if (!ENGINE || /YOUR-ENGINE/.test(ENGINE)) return Promise.resolve({ ok: false, error: "NOT_CONNECTED" });
    return fetch(ENGINE + path, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: "SERVER_ERROR" }; });
    }, function () { return { ok: false, error: "NETWORK" }; });
  }

  var MESSAGES = {
    FULL: "Maaf, bulan yang dipilih sudah penuh (maksimum 10 orang). Sila pilih bulan lain.",
    BLOCK_CLOSED: "Maaf, tempahan untuk bulan itu sudah ditutup kerana kelas pertamanya telah bermula.",
    NO_COHORT: "Kohort ini sudah bermula. Kohort baharu akan diumumkan tidak lama lagi.",
    ALREADY_BOOKED: "Anda sudah mempunyai tempahan untuk bulan ini.",
    INVALID_PACKAGE: "Pakej atau bulan mula tidak sah. Sila pilih semula.",
    INVALID_DATE: "Bulan mula tidak sah. Sila muat semula halaman.",
    INVALID_INPUT: "Sila semak nama, e-mel dan nombor telefon anda.",
    INVALID_CODE: "Kod rujukan tidak dijumpai. Semak semula atau kosongkan.",
    SELF_REFERRAL: "Anda tidak boleh guna kod rujukan sendiri.",
    CODE_NOT_ELIGIBLE: "Kod rujukan hanya untuk pelajar baharu (tempahan pertama).",
    RATE_LIMIT: "Terlalu banyak cubaan. Sila cuba lagi dalam sejam.",
    NETWORK: "Tiada sambungan internet. Sila cuba lagi.",
    NOT_CONNECTED: "Sistem tempahan belum disambungkan. Sila WhatsApp Teacher untuk mendaftar.",
    SERVER_ERROR: "Maaf, ada masalah teknikal. Sila cuba lagi sebentar lagi atau WhatsApp Teacher."
  };

  window.TSC = {
    engine: ENGINE, fmt: fmt, compact: compact, rm: rm, esc: esc, parts: parts,
    message: function (code) { return MESSAGES[code] || MESSAGES.SERVER_ERROR; },
    availability: function () { return request("/api/public/availability"); },
    createBooking: function (data) {
      return request("/api/public/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    },
    getBooking: function (ref) { return request("/api/public/bookings/" + encodeURIComponent(ref)); },
    checkCode: function (code) { return request("/api/public/referral?code=" + encodeURIComponent(code)); }
  };
})();
