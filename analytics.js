/* Visitor counts with GoatCounter: no cookies, nothing personal stored.
   Off until CODE is set to the club's GoatCounter site code (the "phi" in
   phi.goatcounter.com). Pages and a few actions are counted:
   Join, podcast episodes, and the robots (see phiCount in bench3d.js). */
(function () {
  "use strict";
  var CODE = "phi-hw";
  var seen = {};
  // count an action once per page view, so a drag or a wave is one count, not hundreds
  window.phiCount = function (name) {
    if (seen[name]) return;
    seen[name] = true;
    if (window.goatcounter && window.goatcounter.count) window.goatcounter.count({ path: name, title: name, event: true });
  };
  if (!CODE || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return;
  var s = document.createElement("script");
  s.async = true;
  s.src = "https://gc.zgo.at/count.js";
  s.setAttribute("data-goatcounter", "https://" + CODE + ".goatcounter.com/count");
  document.head.appendChild(s);
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("[data-count]");
    if (a) window.phiCount(a.getAttribute("data-count"));
  }, true);
})();
