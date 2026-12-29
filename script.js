document.documentElement.classList.add("js");

// The agents, in tabs.
(function () {
  var list = document.querySelector(".tabs");
  var tabs = Array.prototype.slice.call(list.children);
  function pick(tab) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    });
  }
  tabs.forEach(function (tab, i) {
    document.getElementById(tab.getAttribute("aria-controls")).setAttribute("role", "tabpanel");
    tab.addEventListener("click", function () { pick(tab); });
    tab.addEventListener("keydown", function (e) {
      var step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      var next = tabs[(i + step + tabs.length) % tabs.length];
      pick(next); next.focus();
    });
  });
  list.hidden = false;
  pick(tabs[0]);
})();

document.querySelectorAll(".copy").forEach(function (button) {
  button.hidden = false;
  button.addEventListener("click", function () {
    var code = button.parentNode.querySelector("code");
    function say(text) { button.textContent = text; setTimeout(function () { button.textContent = "Copy"; }, 1800); }
    function byHand() {
      var sel = getSelection(), range = document.createRange(), ok = false;
      range.selectNodeContents(code); sel.removeAllRanges(); sel.addRange(range);
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      if (ok) sel.removeAllRanges();
      say(ok ? "Copied" : "Press ⌘C");
    }
    if (navigator.clipboard) navigator.clipboard.writeText(code.textContent).then(function () { say("Copied"); }, byHand); else byHand();
  });
});

// The score plays once, and again when asked.
(function () {
  var score = document.querySelector(".score"), again = document.querySelector(".again");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  function play() { score.classList.remove("play"); void score.offsetWidth; score.classList.add("play"); }
  score.querySelector(".now").addEventListener("animationend", function () { score.classList.remove("play"); });
  again.hidden = false;
  again.addEventListener("click", play);
  play();
})();
