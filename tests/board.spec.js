// Notiz-Board: eigene Ansicht (Kopfleiste -> Board) mit drei Status-Spalten.
// Ziehen einer Notiz in eine andere Spalte setzt ihren Bearbeitungsstand,
// ebenso das Kontextmenue (Rechtsklick) an einer Karte.
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uniqueName, createNote,
  shareFile, waitAppReady, expectFlash, zeigeAnsicht, openNote, confirmDialog,
} = require("./helpers/relay");
const { BASE_URL } = require("./test-env");
const { makePng } = require("./helpers/png");

const BOARD = "#board";
const TOGGLE = "#board-toggle";
const col = (status) => `.board-col[data-status="${status}"]`;
const card = (title) => `.board-card[data-label="${title}"]`;

// Karte in eine andere Spalte ziehen (Pointer-Events, wie im echten Gebrauch)
async function dragCardTo(page, title, status) {
  const from = await page.locator(card(title)).boundingBox();
  const to = await page.locator(`${col(status)} .board-drop`).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // in Schritten, damit die Bewegung als Ziehen erkannt wird (Schwelle 4px)
  await page.mouse.move(to.x + to.width / 2, to.y + 40, { steps: 12 });
  await page.mouse.up();
}

// In die Ansicht "Board" wechseln (idempotent)
async function openBoard(page) {
  await zeigeAnsicht(page, "board");
}

// In welcher Spalte liegt die Karte gerade?
function columnOf(page, title) {
  return page.locator(card(title)).evaluate((el) => el.closest(".board-col").dataset.status);
}

test.describe("Notiz-Board", () => {
  let user;

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
  });

  test("ist eine eigene Ansicht, umschaltbar ueber die Kopfleiste", async ({ page }) => {
    // Relay startet in den Dateien; das Board ist eine Ansicht daneben
    await expect(page.locator(BOARD)).toBeHidden();
    await expect(page.locator("#page")).toBeVisible();

    await zeigeAnsicht(page, "board");
    await expect(page.locator(BOARD)).toBeVisible();
    await expect(page.locator("#page")).toBeHidden();
    await expect(page.locator(TOGGLE)).toHaveAttribute("aria-current", "page");
    // drei Spalten in der erwarteten Reihenfolge
    await expect(page.locator(".board-col")).toHaveCount(3);
    await expect(page.locator(".board-col-title")).toHaveText(["Offen", "In Arbeit", "Erledigt"]);

    await zeigeAnsicht(page, "page");
    await expect(page.locator(BOARD)).toBeHidden();
    await expect(page.locator(TOGGLE)).not.toHaveAttribute("aria-current", "page");
  });

  test("„Neue Notiz“ im Kopf des Boards oeffnet den Notiz-Dialog", async ({ page }) => {
    await openBoard(page);
    await page.click("#board .note-new");
    await expect(page.locator("#dlg-note")).toBeVisible();
  });

  test("neue Notizen landen in der Spalte „Offen“", async ({ page }) => {
    const title = "Brd " + uniqueName("n");
    await createNote(page, title);
    await openBoard(page);
    await expect(page.locator(card(title))).toBeVisible();
    expect(await columnOf(page, title)).toBe("open");
  });

  test("auch Notizen OHNE ToDo stehen auf dem Board", async ({ page }) => {
    // der Bearbeitungsstand haengt nicht am ToDo-Schalter
    const title = "Ohne ToDo " + uniqueName("n");
    await createNote(page, title, { todo: false });
    await openBoard(page);
    await expect(page.locator(card(title))).toBeVisible();
  });

  test("Ziehen in eine andere Spalte aendert den Status dauerhaft", async ({ page }) => {
    const title = "Zieh " + uniqueName("n");
    await createNote(page, title);
    await openBoard(page);
    expect(await columnOf(page, title)).toBe("open");

    await dragCardTo(page, title, "wip");
    expect(await columnOf(page, title)).toBe("wip");
    await expect(page.locator(card(title))).toHaveAttribute("data-status", "wip");

    // wirklich gespeichert, nicht nur verschoben
    await page.reload();
    await waitAppReady(page);
    expect(await columnOf(page, title)).toBe("wip");
  });

  test("Ziehen nach „Erledigt“ setzt den Haken auf die Karte", async ({ page }) => {
    const title = "Fertig " + uniqueName("n");
    await createNote(page, title);
    await openBoard(page);
    await dragCardTo(page, title, "closed");
    expect(await columnOf(page, title)).toBe("closed");
    await expect(page.locator(card(title))).toHaveClass(/note-desk-done/);
    // Erledigt wird als Haken-Overlay gezeigt, NICHT mehr ueber Transparenz
    const optik = await page.locator(card(title)).evaluate((el) => ({
      haken: getComputedStyle(el.querySelector(".note-ico-wrap"), "::before").display,
      deckkraft: getComputedStyle(el).opacity,
    }));
    expect(optik.haken).toBe("block");
    expect(optik.deckkraft).toBe("1");
  });

  test("die Spaltenzaehler stimmen nach dem Ziehen", async ({ page }) => {
    const title = "Zaehl " + uniqueName("n");
    await createNote(page, title);
    await openBoard(page);
    const openCount = page.locator(`${col("open")} .board-col-count`);
    const wipCount = page.locator(`${col("wip")} .board-col-count`);
    await expect(openCount).toHaveText("1");
    await expect(wipCount).toHaveText("0");

    await dragCardTo(page, title, "wip");
    await expect(openCount).toHaveText("0");
    await expect(wipCount).toHaveText("1");
  });

  test("Rechtsklick auf eine Karte wechselt den Status dauerhaft", async ({ page }) => {
    const title = "Menue " + uniqueName("n");
    await createNote(page, title, { todo: true });
    await openBoard(page);

    await page.locator(card(title)).click({ button: "right" });
    await expect(page.locator("#note-status-menu")).toBeVisible();
    await page.locator('#note-status-menu [data-status="wip"]').click();
    await expect(page.locator(card(title))).toHaveAttribute("data-status", "wip");
    expect(await columnOf(page, title)).toBe("wip");

    await page.reload();
    await waitAppReady(page);
    await openBoard(page);
    expect(await columnOf(page, title)).toBe("wip");
  });

  test("Klick auf eine Karte oeffnet die Notiz", async ({ page }) => {
    const title = "Oeffne " + uniqueName("n");
    await createNote(page, title);
    await openBoard(page);
    await page.locator(card(title)).click();
    await expect(page.locator("#dlg-note")).toBeVisible();
    await expect(page.locator("#dlg-note-title")).toHaveText(title);
  });

  test("Speichern und Loeschen im Board fuehren zurueck ins Board", async ({ page }) => {
    // Formular-POST mit Weiterleitung laedt die Seite neu — die gemerkte
    // Ansicht (js/core/ansichten.js) fuehrt zurueck ins Board
    const title = uniqueName("Boardnotiz");
    await openBoard(page);
    await page.locator("#board .note-new").click();
    await page.click(".CodeMirror");
    await page.keyboard.press("Control+A");
    await page.keyboard.type(`# ${title}\n\nInhalt.`);
    await Promise.all([page.waitForNavigation(), page.click("#note-save")]);
    await expect(page.locator(BOARD)).toBeVisible();
    await expect(page.locator(card(title))).toBeVisible();

    await openNote(page, title);
    await page.click("#note-edit");
    await page.click(".CodeMirror");
    await page.keyboard.press("End");
    await page.keyboard.type(" Nachtrag.");
    await Promise.all([page.waitForNavigation(), page.click("#note-save")]);
    await expect(page.locator(BOARD)).toBeVisible();

    await openNote(page, title);
    await page.click("#note-delete");
    await confirmDialog(page);
    await expect(page.locator(BOARD)).toBeVisible();
    await expect(page.locator(card(title))).toHaveCount(0);
  });

  test("Netz zeigt die Verweise der Notizen, Unverknuepftes in der Leiste", async ({ page }) => {
    const ziel = uniqueName("Ziel"), quelle = uniqueName("Quelle"), allein = uniqueName("Allein");
    await createNote(page, ziel);
    await createNote(page, allein);
    await openBoard(page);
    const rel = await page.locator(card(ziel)).getAttribute("data-rel");
    // Verweis wie ihn die @-Erwaehnung schreibt: [Titel](relay/<besitzer>/<pfad>)
    await page.locator("#board .note-new").click();
    await page.click(".CodeMirror");
    await page.keyboard.press("Control+A");
    await page.keyboard.insertText(`# ${quelle}\n\nsiehe [${ziel}](relay/${user.username}/${rel})`);
    await Promise.all([page.waitForNavigation(), page.click("#note-save")]);

    await page.click('[data-board-modus="netz"]');
    await expect(page.locator(".board-cols")).toBeHidden();
    const netz = page.locator("#board-netz");
    await expect(netz.locator(".board-netz-lage .bn-knoten", { hasText: ziel })).toBeVisible();
    await expect(netz.locator(".board-netz-lage .bn-knoten", { hasText: quelle })).toBeVisible();
    await expect(netz.locator(".bn-kante")).toHaveCount(1);
    await expect(netz.locator(".board-netz-allein .bn-knoten", { hasText: allein })).toBeVisible();

    // Zoom: "+" vergroessert, "Einpassen" stellt den Ausgangsmassstab wieder her
    const massstab = () => page.locator(".board-netz-buehne")
      .evaluate((e) => Number((e.style.transform.match(/scale\(([\d.]+)\)/) || [])[1]));
    const start = await massstab();
    await page.click('[data-zoom="ein"]');
    expect(await massstab()).toBeGreaterThan(start);
    await page.click('[data-zoom="fit"]');
    expect(await massstab()).toBeCloseTo(start, 5);

    // Wahl der Darstellung ueberlebt das Neuladen
    await page.reload();
    await waitAppReady(page);
    await expect(netz).toBeVisible();

    // Klick auf einen Knoten oeffnet die Notiz
    await netz.locator(".bn-knoten", { hasText: quelle }).click();
    await expect(page.locator("#dlg-note")).toBeVisible();
    await page.locator("#dlg-note .dialog-x").click();

    await page.click('[data-board-modus="spalten"]');
    await expect(page.locator(".board-cols")).toBeVisible();
    await expect(netz).toBeHidden();
  });

  test("Netz zeigt verlinkte Dokumente und Bilder als Blaetter", async ({ page }) => {
    const titel = uniqueName("Bauantrag");
    const doc = uniqueName("angebot") + ".docx", bild = uniqueName("plan") + ".png";
    await Promise.all([page.waitForNavigation(), page.locator(".upload-form input[type=file]")
      .setInputFiles({ name: doc, mimeType: "application/octet-stream", buffer: Buffer.from("x") })]);
    await Promise.all([page.waitForNavigation(), page.locator(".upload-form input[type=file]")
      .setInputFiles({ name: bild, mimeType: "image/png", buffer: makePng() })]);
    await openBoard(page);
    await page.locator("#board .note-new").click();
    await page.click(".CodeMirror");
    await page.keyboard.press("Control+A");
    const v = (r) => `relay/${user.username}/${r}`;
    // ein Verweis auf eine Datei, die es nicht gibt, darf nicht auftauchen
    await page.keyboard.insertText(`# ${titel}\n\n[A](${v(doc)}) ![P](${v(bild)}) [weg](${v("gibtsnicht.pdf")})`);
    await Promise.all([page.waitForNavigation(), page.click("#note-save")]);

    await page.click('[data-board-modus="netz"]');
    const netz = page.locator("#board-netz");
    await expect(netz.locator(".bn-datei")).toHaveCount(2);
    await expect(netz.locator(".bn-kante-datei")).toHaveCount(2);
    // Dokumente sind echte Links in die Dokument-Ansicht …
    await expect(netz.locator("a.bn-datei", { hasText: doc })).toHaveAttribute("href", /\/edit\//);
    // … Bilder oeffnen den Bild-Dialog
    await netz.locator(".bn-datei", { hasText: bild }).click();
    await expect(page.locator("#dlg-image")).toBeVisible();
  });

  test("F5 bleibt in der Ansicht; neuer Tab und neue Anmeldung starten in den Dateien", async ({ page, context }) => {
    // gemerkt wird je Tab (sessionStorage, js/core/ansichten.js)
    await openBoard(page);
    await page.reload();
    await waitAppReady(page);
    await expect(page.locator(BOARD)).toBeVisible();
    await expect(page.locator("#page")).toBeHidden();

    const tab = await context.newPage();
    await tab.goto(BASE_URL + "/");
    await waitAppReady(tab);
    await expect(tab.locator("#page")).toBeVisible();
    await tab.close();

    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator("#page")).toBeVisible();
    await expect(page.locator(BOARD)).toBeHidden();
  });

  test("nur-lesend freigegebene Notizen sind nicht ziehbar", async ({ page, browser }) => {
    const title = "Fremd " + uniqueName("n");
    await createNote(page, title);

    // zweiten Nutzer anlegen und die Notiz NUR ZUM LESEN freigeben
    const ctx0 = await browser.newContext({ baseURL: BASE_URL });
    const admin = await ctx0.newPage();
    await loginAsAdmin(admin);
    const reader = await createUser(admin);
    await ctx0.close();
    await page.reload(); // Empfaenger steht erst nach dem Neuladen zur Auswahl
    await waitAppReady(page);
    await shareFile(page, title, reader.username, "view");
    await expectFlash(page, "freigegeben");

    const ctx = await browser.newContext({ baseURL: BASE_URL });
    const other = await ctx.newPage();
    await login(other, reader.username, reader.password);
    await waitAppReady(other);

    await openBoard(other);
    const foreign = other.locator(card(title));
    await expect(foreign).toBeVisible();               // sichtbar …
    await expect(foreign).toHaveClass(/board-card-fixed/); // … aber festgesetzt
    await dragCardTo(other, title, "wip");
    expect(await columnOf(other, title)).toBe("open"); // unveraendert
    await ctx.close();
  });

  test("„Nur eigene Notizen“ blendet Fremdes aus und zaehlt richtig", async ({ page, browser }) => {
    test.slow(); // zweiter Kontext, Freigabe, mehrere Neuladen
    const mine = "Meins " + uniqueName("n");
    await createNote(page, mine);
    await openBoard(page);
    // ohne Freigaben haette der Filter nichts zu tun -> er wird gar nicht erst
    // gerendert
    await expect(page.locator("#board-own-only")).toHaveCount(0);

    // der Admin gibt uns eine seiner Notizen frei
    const ctx0 = await browser.newContext({ baseURL: BASE_URL });
    const admin = await ctx0.newPage();
    await loginAsAdmin(admin);
    const shared = "Geteilt " + uniqueName("n");
    await createNote(admin, shared);
    await admin.reload(); // Empfaenger steht erst nach dem Neuladen zur Auswahl
    await waitAppReady(admin);
    await shareFile(admin, shared, user.username);
    await expectFlash(admin, "freigegeben");
    await ctx0.close();

    await page.reload();
    await waitAppReady(page);
    await openBoard(page);
    const openCount = page.locator(`${col("open")} .board-col-count`);
    await expect(page.locator(card(shared))).toBeVisible();
    await expect(openCount).toHaveText("2");

    // Filter an: die fremde Karte verschwindet, der Zaehler zieht nach
    await page.locator("#board-own-only").click();
    await expect(page.locator(card(shared))).toBeHidden();
    await expect(page.locator(card(mine))).toBeVisible();
    await expect(openCount).toHaveText("1");

    // Zustand ueberlebt das Neuladen (localStorage, eigener Schluessel)
    await page.reload();
    await waitAppReady(page);
    await openBoard(page);
    await expect(page.locator("#board-own-only")).toBeChecked();
    await expect(page.locator(card(shared))).toBeHidden();
    await expect(openCount).toHaveText("1");

    // Und der Grenzfall: zieht man die eigene Karte weg, ist „Offen“ SICHTBAR
    // leer, obwohl dort noch eine ausgeblendete fremde Karte liegt — der
    // Platzhalter muss trotzdem erscheinen.
    await dragCardTo(page, mine, "wip");
    await expect(openCount).toHaveText("0");
    await expect(page.locator(`${col("open")} .board-empty`)).toBeVisible();
  });
});
