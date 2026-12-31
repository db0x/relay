// Statusmeldungen unten mittig: nach 2,5s ausblenden und aus dem Layout
// nehmen (der Fade dauert .4s, danach display:none -> keine Klick-Sperre).
export function initFlash() {
  var flashTray = document.getElementById("flash-tray");
  if (!flashTray) return;
  setTimeout(function () {
    flashTray.classList.add("flash-hide");
    flashTray.addEventListener("transitionend", function () {
      flashTray.hidden = true;
    }, { once: true });
  }, 2500);
}
