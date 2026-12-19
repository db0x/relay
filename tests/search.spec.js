// Suche mit Autovervollstaendigung im Feld der Kopfleiste (js/search.js).
//
// Gesucht wird in den ANZEIGENAMEN aller Dokumente, die der Anfragende sehen
// darf: eigene (ueber alle Ordner hinweg) plus die ihm freigegebenen. Der
// wichtigste Test hier ist der letzte in der ersten Gruppe — die Suche darf
// kein Fenster zu fremden Dateien aufstossen.
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uniqueName, uploadFile, createNote,
  shareFile, waitAppReady, expectFlash,
} = require("./helpers/relay");
const { BASE_URL } = require("./test-env");

const FELD = "#app-search";
const LISTE = "#app-search-results";
const TREFFER = `${LISTE} .app-hit`;

// Suchen und warten, bis die Treffer (oder "Nichts gefunden") im Kasten
// unter dem Feld stehen. Die Antwort kommt nach einem kurzen Entprellen.
async function suche(page, q) {
  await page.fill(FELD, q);
  await page.waitForResponse((r) => r.url().includes("/search?q="));
  await expect(page.locator("#app-search-out")).toBeVisible();
}

const labels = (page) =>
  page.locator(`${TREFFER} .app-hit-label`).allTextContents();

test.describe("Suche", () => {
  let user, doc, note;

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    doc = "Reisekosten" + uniqueName("");
    await uploadFile(page, doc + ".docx");
    await waitAppReady(page);
  });

  test("das Feld sitzt in der Kopfleiste, mit Lupe, und „/“ springt hinein",
    async ({ page }) => {
      await expect(page.locator(`.relay-kopf ${FELD}`)).toBeVisible();
      // Lupe im Feld — echte Datei, kein toter Symlink
      const icon = page.locator(".relay-suche-icon");
      await expect(icon).toHaveAttribute("src", /search\.svg/);
      expect(await icon.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true);
      // Tastenkuerzel "/" setzt den Fokus, solange man nicht woanders tippt
      await page.locator("body").click({ position: { x: 5, y: 300 } });
      await page.keyboard.press("/");
      await expect(page.locator(FELD)).toBeFocused();
      await expect(page.locator(FELD)).toHaveValue("");
    });

  test("sie findet eigene Dokumente ueber einen Teil des Titels", async ({ page }) => {
    await suche(page, "reisekost");
    expect(await labels(page)).toContain(doc + ".docx");
  });

  test("Umlaute sind egal", async ({ page }) => {
    // Der Anzeigename einer Notiz darf Umlaute tragen (er steht in note_meta,
    // nicht im Dateinamen) — "grosse" muss "Große" finden.
    note = "Große Überraschung " + uniqueName("");
    await createNote(page, note);
    await waitAppReady(page);
    await suche(page, "grosse uberraschung");
    expect(await labels(page)).toContain(note);
  });

  test("freigegebene Dokumente stehen mit dem Besitzer dabei",
    async ({ page, browser }) => {
      const geteilt = "Gemeinsam" + uniqueName("") + ".docx";
      const ctx = await browser.newContext({ baseURL: BASE_URL });
      const owner = await ctx.newPage();
      await loginAsAdmin(owner);
      await uploadFile(owner, geteilt);
      await waitAppReady(owner);
      await owner.reload();
      await waitAppReady(owner);
      await shareFile(owner, geteilt, user.username, "view");
      await expectFlash(owner, "freigegeben");
      await ctx.close();

      await page.reload();
      await waitAppReady(page);
      await suche(page, "gemeinsam");
      expect(await labels(page)).toContain(geteilt);
      // Hinweis rechts nennt den Besitzer (bei eigenen steht dort der Ordner)
      await expect(page.locator(`${TREFFER} .app-hit-hint`).first()).toHaveText("Admin");
    });

  test("fremde Dateien OHNE Freigabe taucht sie nicht auf", async ({ page, browser }) => {
    // Der eigentliche Sicherheitsfall: die Suche darf nur zeigen, was
    // ohnehin sichtbar waere.
    const geheim = "Streng" + uniqueName("") + ".docx";
    const ctx = await browser.newContext({ baseURL: BASE_URL });
    const owner = await ctx.newPage();
    await loginAsAdmin(owner);
    await uploadFile(owner, geheim);
    await ctx.close();

    await suche(page, "streng");
    expect(await labels(page)).toEqual([]);
    // auch direkt am Endpunkt vorbei nicht
    const res = await page.request.get(`/search?q=${encodeURIComponent("streng")}`);
    expect(await res.json()).toEqual([]);
  });

  test("ohne Anmeldung antwortet der Endpunkt nicht", async ({ browser }) => {
    const ctx = await browser.newContext({ baseURL: BASE_URL });
    const anon = await ctx.newPage();
    const res = await anon.request.get("/search?q=a", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toContain("/login");
    await ctx.close();
  });
});

test.describe("Suche — Bedienung", () => {
  let user, note;

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    note = "Suchnotiz " + uniqueName("");
    await createNote(page, note);
    await waitAppReady(page);
  });

  test("eine gefundene Notiz oeffnet im Notiz-Dialog, nicht im Editor",
    async ({ page }) => {
      // Die Treffer tragen dieselben Haken wie die Zeilen der Dateiliste —
      // eine Notiz ist ein .note-open-Knopf und laeuft ueber deren Handler.
      await suche(page, "suchnotiz");
      const treffer = page.locator(TREFFER).first();
      await expect(treffer).toHaveClass(/note-open/);
      await treffer.click();
      await expect(page.locator("#dlg-note")).toBeVisible();
      await expect(page.locator("#dlg-note-title")).toHaveText(note);
      // der Trefferkasten darf nicht ueber dem Dialog stehenbleiben
      await expect(page.locator("#app-search-out")).toBeHidden();
      await expect(page.locator(FELD)).toHaveValue("");
      expect(page.url()).not.toContain("/edit/");
    });

  test("Pfeiltaste und Enter oeffnen den gewaehlten Treffer", async ({ page }) => {
    await suche(page, "suchnotiz");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator(".app-hit-active")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.locator("#dlg-note")).toBeVisible();
  });

  test("ohne Treffer erscheint ein Hinweis statt einer leeren Liste",
    async ({ page }) => {
      await suche(page, "gibtesnichtxyz");
      await expect(page.locator(LISTE)).toBeHidden();
      await expect(page.locator("#app-search-empty")).toBeVisible();
    });

  test("Escape raeumt erst die Suche, dann gibt es den Fokus ab", async ({ page }) => {
    await suche(page, "suchnotiz");
    await expect(page.locator(TREFFER).first()).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.locator("#app-search-out")).toBeHidden();
    await expect(page.locator(FELD)).toHaveValue("");
    await expect(page.locator(FELD)).toBeFocused(); // Feld bleibt aktiv

    await page.keyboard.press("Escape");
    await expect(page.locator(FELD)).not.toBeFocused();
  });

  test("Klick daneben schliesst den Kasten, zurueck ins Feld zeigt ihn wieder",
    async ({ page }) => {
      await suche(page, "suchnotiz");
      await page.locator("#page").click({ position: { x: 20, y: 20 } });
      await expect(page.locator("#app-search-out")).toBeHidden();
      await page.locator(FELD).focus();
      await expect(page.locator("#app-search-out")).toBeVisible();
    });
});

test.describe("Suche — lange Trefferliste", () => {
  let user, stamm;

  test.beforeEach(async ({ page }) => {
    test.slow(); // mehrere Uploads
    await loginAsAdmin(page);
    user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    // kleines Fenster: der Trefferkasten ist auf 60vh gedeckelt, so laeuft
    // die Liste schon mit wenigen Treffern ueber
    await page.setViewportSize({ width: 1200, height: 300 });
    await waitAppReady(page);
    stamm = "Reise" + uniqueName("");
    for (let i = 1; i <= 6; i++) {
      await uploadFile(page, `${stamm}-${i}.docx`);
      await waitAppReady(page);
    }
  });

  test("im Trefferkasten scrollen schliesst ihn NICHT", async ({ page }) => {
    // Regression: core/dialogs.js schloss bei JEDEM Scrollen alle Menues
    // (damit sich die fixen Zeilenmenues nicht von ihrer Zeile loesen) — damit
    // war eine lange Trefferliste praktisch nicht bedienbar.
    await suche(page, stamm.toLowerCase());
    const out = page.locator("#app-search-out");
    const box = await out.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 200);

    await expect(out).toBeVisible();
    await expect.poll(() => out.evaluate((el) => Math.round(el.scrollTop))).toBeGreaterThan(0);
  });

  test("das Zeilenmenue schliesst beim Scrollen weiterhin", async ({ page }) => {
    // Gegenprobe zur Ausnahme oben: ausserhalb eines Menues gilt die alte
    // Regel unveraendert, sonst haengte ein fixes Zeilenmenue in der Luft.
    const row = page.locator("table.files tbody tr").first();
    await row.locator(".row-menu-btn").click();
    await expect(page.locator(".row-menu-panel:not([hidden])")).toHaveCount(1);

    // gerollt wird der Bereich zwischen Kopf- und Fusszeile (#ansichten)
    const f = await page.locator("#ansichten").boundingBox();
    await page.mouse.move(f.x + f.width / 2, f.y + f.height / 2);
    await page.mouse.wheel(0, 250);
    await expect(page.locator(".row-menu-panel:not([hidden])")).toHaveCount(0);
  });
});
