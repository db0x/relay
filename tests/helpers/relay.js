// Gemeinsame Bausteine der E2E-Suite: Anmelden, Nutzer anlegen, Datei
// hochladen, freigeben. Bewusst ueber die echte Oberflaeche (Klicks statt
// direkter POSTs) -- die Tests sollen den Weg gehen, den auch ein Mensch geht.
// Ausnahme sind die Autorisierungs-Negativtests: die schicken absichtlich
// direkte Requests an der Oberflaeche vorbei (siehe expectStatus unten).
const { expect } = require("@playwright/test");
const { BASE_URL } = require("../test-env");

// Der Bootstrap-Admin, den app.js bei leerer Datenbank anlegt. "admin" verstoesst
// gegen die Passwortregel (backend/passwortregel.js), gilt aber trotzdem: wer
// sich mit genau dem Passwort aus ADMIN_PASSWORD anmeldet, wird nicht zum
// Wechsel gezwungen — das hat der Betreiber bewusst so gesetzt.
const ADMIN = { username: "admin", password: "admin" };

// Erfuellt die Passwortregel: 12+ Zeichen, gross/klein, Ziffer, Sonderzeichen.
const STARTPASSWORT = "Start-Passwort-42";

// Eindeutige, fuer Relay gueltige Namen (bewusst ASCII: sie dienen auch als
// Benutzernamen, und die laufen durch secureName in storage.js). Zaehler zusaetzlich zur Zeit, damit auch zwei Aufrufe in
// derselben Millisekunde verschieden bleiben.
let counter = 0;
function uniqueName(prefix) {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter}`;
}

// index.js laeuft als ES-Modul, also ERST nach dem Parsen des DOM. Das
// server-gerenderte Markup (Nutzername, Tabelle) ist vorher schon da — ein
// Klick auf einen Knopf, dessen Handler noch nicht haengt, verpufft
// wirkungslos und der Test wartet danach ewig auf ein Menue, das nie aufgeht.
// `body.app-ready` setzt index.js ganz am Ende seiner Initialisierung —
// darauf zu warten macht die Klicks verlaesslich.
async function waitAppReady(page) {
  await page.locator("body.app-ready").waitFor({ state: "attached" });
}

async function login(page, username, password) {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await Promise.all([page.waitForNavigation(), page.click("form button")]);
}

async function loginAsAdmin(page) {
  await login(page, ADMIN.username, ADMIN.password);
  await expect(page.locator("#notif-btn")).toBeVisible();
  await desktopAufraeumen(page);
}

// Nach einer Anmeldung startet Relay in der Ansicht "Dateien" — gemerkt wird
// die Ansicht nur je Tab und nur bis zum Abmelden (js/core/ansichten.js,
// js/account/circle-bye.js). Trotzdem nach jedem Admin-Login auf
// einen definierten Stand warten: Modul gebunden, Dateien zu sehen.
async function desktopAufraeumen(page) {
  await waitAppReady(page);
  await zeigeAnsicht(page, "page");
}

// Das Seitenmenue links oeffnen: Ansichten und "Neu" (js/core/seitenmenue.js).
// In Media sitzt das Relay-Icon im Kopf der Ansicht statt in der Kopfleiste.
async function oeffneMenue(page) {
  await page.locator("a.navbar-brand:visible, #media .mt-raus:visible").click();
  await expect(page.locator("#seitenmenue")).toBeVisible();
}

// Eine Ansicht ueber das Seitenmenue zeigen: "page" (Dateien), "board",
// "chat" oder "editor-win" (Dokument, nur solange eines offen ist).
async function zeigeAnsicht(page, id) {
  await waitAppReady(page);
  const knopf = page.locator(`.relay-nav [data-ansicht="${id}"]`);
  if ((await knopf.getAttribute("aria-current")) !== "page") {
    await oeffneMenue(page);
    await knopf.click();
  }
  await expect(page.locator(`#${id}`)).toBeVisible();
}

async function logout(page) {
  await page.goto("/logout");
}

// Topbar-Menue oeffnen und einen Dialog daraus starten (z.B. "dlg-users").
async function openMenuDialog(page, dialogId) {
  await waitAppReady(page);
  await page.click("#notif-btn");
  await page.click(`[data-dialog="${dialogId}"]`);
  await expect(page.locator(`#${dialogId}`)).toBeVisible();
}

// Legt einen Nutzer ueber die Nutzerverwaltung an (nur als Admin moeglich).
// Gibt {username, display, password} zurueck, damit Tests damit weiterarbeiten.
async function createUser(page, { username, display, password = STARTPASSWORT, admin = false } = {}) {
  const name = username || uniqueName("u");
  const shown = display || `Test ${name}`;
  await openMenuDialog(page, "dlg-users");
  const form = page.locator("form.user-create");
  await form.locator("input[name=username]").fill(name);
  await form.locator("input[name=display]").fill(shown);
  await form.locator("input[name=password]").fill(password);
  if (admin) await form.locator("input[name=admin]").check();
  await Promise.all([page.waitForNavigation(), form.locator("button").click()]);
  return { username: name, display: shown, password };
}

// Laedt eine Datei hoch. Inhalt ist beliebig -- die Suite prueft unsere
// Datei-/Freigabe-Logik, nicht das Office-Format (das ist Euro-Office-Sache).
// Der Datei-Input ist versteckt (ein Knopf loest ihn aus); setInputFiles
// kommt damit klar, und das change-Event schickt das Formular selbst ab.
async function uploadFile(page, filename, content = "Relay E2E") {
  await waitAppReady(page);
  await Promise.all([
    page.waitForNavigation(),
    page.locator(".upload-form input[type=file]").setInputFiles({
      name: filename,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(content),
    }),
  ]);
}

// Anwendungs-Menue am Logo oeffnen und einen Eintrag anklicken. Dort sitzen
// seit 2026-08-02 ALLE "neu"-Aktionen (frueher in den Fenster-Titelleisten):
// openApp(page, '[data-create="docx"]') bzw. openApp(page, ".note-new").
async function openApp(page, itemSelector) {
  await waitAppReady(page);
  await oeffneMenue(page);
  await page.click(`#app-panel ${itemSelector}`);
}

// Neue Notiz anlegen. Der Titel ist die erste Markdown-Zeile — daraus baut
// das Backend den Dateinamen ({uuid}-{Titel}.md), angezeigt wird nur der Titel.
// todo:true setzt zusaetzlich den ToDo-Schalter (nur dann bekommt die Notiz
// ein Icon auf dem Desktop).
async function createNote(page, title, { todo = false } = {}) {
  await openApp(page, ".note-new");
  await expect(page.locator("#dlg-note")).toBeVisible();
  // CodeMirror ersetzt die Textarea -> ueber den Editor tippen, nicht fill()
  await page.click(".CodeMirror");
  await page.keyboard.press("Control+A");
  await page.keyboard.type(`# ${title}\n\nInhalt.`);
  if (todo) await page.locator("#note-details .switch-label").click();
  await Promise.all([page.waitForNavigation(), page.click("#note-save")]);
  return title;
}

// Die Tabellenzeile zu einem Dateinamen (fuer Zeilenmenue, Badges, Sichtbarkeit).
function fileRow(page, filename) {
  return page.locator("table.files tbody tr").filter({ hasText: filename });
}

// Ein Ordner der Dateiansicht. Am Desktop stehen Ordner als Kacheln ueber der
// Tabelle (ihre Tabellenzeile ist dort ausgeblendet), am Telefon als Zeile —
// gemeint ist immer der sichtbare Eintrag.
function ordnerEintrag(page, name) {
  return page.locator(".ordner-kachel:visible, table.files tbody tr.row-dir:visible")
    .filter({ hasText: name });
}

// Die Karte einer Notiz auf dem Board (Rechtsklick-Kontextmenue, Status-Optik,
// Hover-Vorschau). Das Board ist eine eigene Ansicht — wer mit der Karte
// arbeiten will, wechselt vorher mit zeigeAnsicht(page, "board") dorthin.
function boardKarte(page, title) {
  return page.locator("#board .board-card").filter({ hasText: title });
}

// Eine Notiz oeffnen (Listenzeile ODER Board-Karte sind beide .note-open).
async function openNote(page, title) {
  await waitAppReady(page);
  // Listenzeile ODER Board-Karte — je nachdem, welche Ansicht gerade offen ist
  await page.locator(".note-open:visible").filter({ hasText: title }).first().click();
  await expect(page.locator("#dlg-note")).toBeVisible();
}

// Zeilen-Kontextmenue oeffnen und einen Eintrag anklicken.
//
// Das Panel haengt frei im Fenster (position:fixed) und geht bei JEDEM Rollen
// wieder zu (core/dialogs.js) -- sonst stuende es neben seiner Zeile. Genau
// das macht es hier heikel: Playwright rollt eine Zeile erst BEIM Klicken ins
// Bild, und das scroll-Ereignis kommt einen Frame spaeter -- also erst,
// nachdem das Menue aufgegangen ist. Es ging damit sofort wieder zu, und der
// naechste Klick wartete auf einen unsichtbaren Menuepunkt (in CI ab der
// zehnten Zeile, die nicht mehr ins Fenster passt: notifications.spec.js).
// Darum ERST rollen, dann klicken -- und nachsehen, ob es offen blieb.
async function openRowMenu(page, filename) {
  await waitAppReady(page);
  const row = fileRow(page, filename);
  const knopf = row.locator(".row-menu-btn");
  const panel = row.locator(".row-menu-panel");
  await knopf.scrollIntoViewIfNeeded();
  await expect(async () => {
    if (!(await panel.isVisible())) await knopf.click();
    // zwei Frames warten: ein nachlaufendes scroll-Ereignis wuerde das Menue
    // sonst erst NACH dieser Pruefung schliessen
    await page.evaluate(() => new Promise((fertig) => {
      requestAnimationFrame(() => requestAnimationFrame(fertig));
    }));
    await expect(panel).toBeVisible({ timeout: 250 });
  }).toPass({ timeout: 10000 });
  return row;
}

// Datei fuer einen anderen Nutzer freigeben ("edit" oder "view").
async function shareFile(page, filename, targetUsername, perm = "edit") {
  const row = await openRowMenu(page, filename);
  await row.locator('[data-dialog^="dlg-share-"]').click();
  const dlg = page.locator('dialog[id^="dlg-share-"][open]');
  await expect(dlg).toBeVisible();
  await dlg.locator("select[name=target]").selectOption(targetUsername);
  await dlg.locator("select[name=perm]").selectOption(perm);
  await Promise.all([page.waitForNavigation(), dlg.locator("button.dialog-action").click()]);
}

// Freigabe wieder entziehen. Laeuft ueber die Rueckfrage (form[data-confirm]),
// deshalb muss danach noch der gemeinsame Bestaetigungsdialog quittiert werden.
async function unshareFile(page, filename, targetDisplayName) {
  const row = await openRowMenu(page, filename);
  await row.locator('[data-dialog^="dlg-share-"]').click();
  const dlg = page.locator('dialog[id^="dlg-share-"][open]');
  await expect(dlg).toBeVisible();
  const entry = dlg.locator(".share-list li").filter({ hasText: targetDisplayName });
  await entry.locator("form.unshare-form button").click();
  await confirmDialog(page);
}

// Datei loeschen (Zeilenmenue -> Loeschen -> Rueckfrage bestaetigen).
async function deleteFile(page, filename) {
  const row = await openRowMenu(page, filename);
  await row.locator("form.del-form button").click();
  await confirmDialog(page);
}

// Der gemeinsame Bestaetigungsdialog aller form[data-confirm] (js/core/confirm.js).
async function confirmDialog(page) {
  await expect(page.locator("#dlg-confirm")).toBeVisible();
  await Promise.all([
    page.waitForNavigation(),
    page.click("#dlg-confirm-ok"),
  ]);
}

// Prueft eine Statusmeldung. Der Tray blendet sich nach 2,5s selbst aus und
// bekommt dann `hidden` -- toContainText liest textContent und funktioniert
// deshalb auch danach noch (kein Wettlauf gegen die Animation).
async function expectFlash(page, text) {
  await expect(page.locator(".flash-tray")).toContainText(text);
}

// Nachweis gegen faelschende Fremdseiten (backend/csrf.js). Jede aendernde
// Anfrage braucht ihn -- auch die, die wir hier absichtlich an der Oberflaeche
// vorbei schicken. Er steht als <meta> im Kopf jeder Seite.
async function csrfToken(page) {
  const html = await (await page.request.get("/")).text();
  const treffer = html.match(/name="csrf-token" content="([^"]+)"/)
    || html.match(/name="_csrf" value="([^"]+)"/);
  if (treffer) return treffer[1];
  // nicht angemeldet -> die Anmeldeseite traegt ihn ebenfalls
  const login = await (await page.request.get("/login")).text();
  return (login.match(/name="_csrf" value="([^"]+)"/) || [])[1] || "";
}

// Direkter Request an der Oberflaeche vorbei, mit der Session des Kontexts.
// Genau so pruefen wir die SERVER-Regel -- nicht nur den ausgeblendeten Knopf.
async function expectStatus(page, method, url, status) {
  const res = method === "post"
    ? await page.request.post(url, {
        maxRedirects: 0,
        headers: { "X-CSRF-Token": await csrfToken(page) },
      })
    : await page.request.get(url, { maxRedirects: 0 });
  expect(res.status(), `${method.toUpperCase()} ${url}`).toBe(status);
  return res;
}

// Formular-POST unter Umgehung der Oberflaeche (fuer Autorisierungstests:
// "der Knopf ist ausgeblendet -- lehnt der Server es auch selbst ab?").
//
// maxRedirects:0 ist wichtig: die Routen antworten mit Redirect auf "/", und
// wuerde der Request dem folgen, wuerde er die Statusmeldung schon selbst
// abholen -- ein anschliessendes expectFlash(page, ...) faende dann nichts mehr.
async function postForm(page, url, form) {
  return page.request.post(url, {
    form: { ...form, _csrf: await csrfToken(page) },
    maxRedirects: 0,
  });
}

module.exports = {
  STARTPASSWORT,
  ADMIN,
  uniqueName,
  login,
  loginAsAdmin,
  desktopAufraeumen,
  zeigeAnsicht, oeffneMenue,
  logout,
  openMenuDialog,
  openApp,
  createUser,
  waitAppReady,
  uploadFile,
  createNote,
  boardKarte,
  openNote,
  fileRow,
  ordnerEintrag,
  openRowMenu,
  shareFile,
  unshareFile,
  deleteFile,
  confirmDialog,
  expectFlash,
  expectStatus,
  postForm,
  csrfToken,
};
