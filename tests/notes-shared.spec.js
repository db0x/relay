// Mir freigegebene Notizen als solche erkennen.
//
// Anlass: eigene und freigegebene Notizen liegen auf dem Board nebeneinander
// und sahen bis dahin gleich aus. Zwei Kennzeichen:
//   - ein share.svg-Overlay am Icon der Board-Karte
//   - ein Badge "Freigegeben von <Name>" in der Hover-Vorschau und in der
//     Lese-Ansicht des Notiz-Dialogs (bei nur-lesenden Freigaben mit Zusatz)
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uniqueName, createNote,
  boardKarte, shareFile, waitAppReady, expectFlash,
  confirmDialog, zeigeAnsicht,
} = require("./helpers/relay");
const { BASE_URL } = require("./test-env");

// Ob am Icon des Knopfes wirklich ein Freigabe-Overlay gezeichnet wird — die
// Klasse allein sagt noch nicht, dass die CSS-Regel greift.
// Geprueft wird DISPLAY, nicht content: seit es zwei Overlays gibt (Freigabe
// unten rechts, Haken oben rechts) tragen beide Pseudo-Elemente immer ein
// content:"" und werden ueber display ein- und ausgeschaltet.
function hasOverlay(locator) {
  return locator.evaluate((el) =>
    getComputedStyle(el.querySelector(".note-ico-wrap"), "::after").display !== "none");
}

test.describe("Freigegebene Notizen kennzeichnen", () => {
  let owner, reader, mine, shared;

  // Der Besitzer legt eine ToDo-Notiz an und gibt sie frei; getestet wird aus
  // Sicht des Empfaengers, der danach auf dem Board steht.
  async function setup(page, browser, perm) {
    await loginAsAdmin(page);
    owner = await createUser(page);
    reader = await createUser(page);
    await logout(page);
    await login(page, owner.username, owner.password);
    await waitAppReady(page);

    shared = "Geteilt " + uniqueName("n");
    await createNote(page, shared, { todo: true });
    await page.reload();
    await waitAppReady(page);
    await shareFile(page, shared, reader.username, perm);
    await expectFlash(page, "freigegeben");

    const ctx = await browser.newContext({ baseURL: BASE_URL });
    const p = await ctx.newPage();
    await login(p, reader.username, reader.password);
    await waitAppReady(p);
    // eine eigene Notiz des Empfaengers als Gegenprobe
    mine = "Eigen " + uniqueName("n");
    await createNote(p, mine, { todo: true });
    await zeigeAnsicht(p, "board");
    return { ctx, page: p };
  }

  test("die Board-Karte bekommt ein Freigabe-Overlay, die eigene nicht",
    async ({ page, browser }) => {
      const { ctx, page: p } = await setup(page, browser, "edit");
      await expect(boardKarte(p, shared)).toHaveClass(/note-shared/);
      await expect(boardKarte(p, mine)).not.toHaveClass(/note-shared/);
      expect(await hasOverlay(boardKarte(p, shared))).toBe(true);
      expect(await hasOverlay(boardKarte(p, mine))).toBe(false);
      await ctx.close();
    });

  test("die Hover-Vorschau nennt, wer die Notiz freigegeben hat",
    async ({ page, browser }) => {
      const { ctx, page: p } = await setup(page, browser, "edit");
      const tip = p.locator("#note-tip");

      await boardKarte(p, shared).hover();
      await expect(tip).toHaveClass(/open/);
      await expect(tip).toContainText(`Freigegeben von ${owner.display}`);
      // Bearbeiten erlaubt -> kein Lese-Zusatz
      await expect(tip).not.toContainText("nur lesen");

      // eigene Notiz: kein Freigabe-Badge
      await p.mouse.move(5, 5);
      await expect(tip).not.toHaveClass(/open/);
      await boardKarte(p, mine).hover();
      await expect(tip).toHaveClass(/open/);
      await expect(tip).not.toContainText("Freigegeben von");
      await ctx.close();
    });

  test("nur-lesende Freigaben stehen als solche im Badge", async ({ page, browser }) => {
    const { ctx, page: p } = await setup(page, browser, "view");
    await boardKarte(p, shared).hover();
    await expect(p.locator("#note-tip")).toContainText(
      `Freigegeben von ${owner.display} · nur lesen`);

    // dasselbe Badge in der Lese-Ansicht des geoeffneten Dialogs
    await boardKarte(p, shared).click();
    await expect(p.locator("#dlg-note")).toBeVisible();
    await expect(p.locator("#note-view-summary")).toContainText(
      `Freigegeben von ${owner.display} · nur lesen`);
    await ctx.close();
  });

  test("der Besitzer selbst sieht kein Freigabe-Badge an seiner Notiz",
    async ({ page, browser }) => {
      // Gegenprobe zur Datenquelle: sharedBy haengt am Betrachter, nicht an
      // der Notiz — beim Besitzer darf es gar nicht erst mitkommen.
      const { ctx } = await setup(page, browser, "edit");
      await ctx.close();
      await page.reload();
      await zeigeAnsicht(page, "board");
      await boardKarte(page, shared).hover();
      await expect(page.locator("#note-tip")).toHaveClass(/open/);
      await expect(page.locator("#note-tip")).not.toContainText("Freigegeben von");
    });

  test("wer sie nur freigegeben bekommen hat, sieht ihn nicht — auch mit Bearbeiten-Recht",
    async ({ page, browser }) => {
      const { ctx, page: p } = await setup(page, browser, "edit");
      await p.goto("/?p=Notizen");
      await waitAppReady(p);
      // setup() hat das Board geoeffnet, und die Ansicht ist je Tab gemerkt
      await zeigeAnsicht(p, "page");

      // die eigene Notiz: Knopf da
      await p.locator("table.files .note-open").filter({ hasText: mine }).click();
      await expect(p.locator("#dlg-note")).toBeVisible();
      await expect(p.locator("#note-delete")).toBeVisible();
      await p.locator("#dlg-note .dialog-x").click();

      // die fremde Notiz: bearbeiten ja, löschen nein
      await p.goto("/");
      await zeigeAnsicht(p, "board");
      await boardKarte(p, shared).click();
      await expect(p.locator("#dlg-note")).toBeVisible();
      await expect(p.locator("#note-edit"), "Bearbeiten ist erlaubt").toBeVisible();
      await expect(p.locator("#note-delete"), "Löschen nicht").toBeHidden();
      await ctx.close();
    });

  test("Freigabe- und Erledigt-Overlay stehen in verschiedenen Ecken",
    async ({ page, browser }) => {
      // Unten rechts ist der Standardplatz — wer allein da ist, sitzt dort.
      // Kommen BEIDE zusammen, weicht der Haken nach oben rechts aus.
      // Unten links bleibt frei: dort ist die umgeknickte Ecke der Notiz.
      const { ctx, page: p } = await setup(page, browser, "edit");
      const icon = boardKarte(p, shared);
      const eigen = boardKarte(p, mine);

      // Gemessen wird die LAGE, nicht der CSS-Wert: bei positionierten
      // Pseudo-Elementen liefert getComputedStyle den benutzten Wert, ein
      // geschriebenes "auto" kommt dort nie an. Also fragen wir, in welcher
      // Haelfte des Icons die Oberkante des Overlays sitzt.
      const ecken = (el) => el.evaluate((n) => {
        const w = n.querySelector(".note-ico-wrap");
        const h = w.getBoundingClientRect().height;
        const lies = (pseudo) => {
          const c = getComputedStyle(w, pseudo);
          return { an: c.display, unten: parseFloat(c.top) > h / 2 };
        };
        return { haken: lies("::before"), freigabe: lies("::after") };
      });

      // die eigene Notiz auf erledigt -> Haken ALLEIN, also unten rechts
      await eigen.click({ button: "right" });
      await p.locator('#note-status-menu [data-status="closed"]').click();
      await expect(eigen).toHaveClass(/note-desk-done/);
      const allein = await ecken(eigen);
      expect(allein.haken.an).toBe("block");
      expect(allein.freigabe.an).toBe("none");
      expect(allein.haken.unten).toBe(true);

      await icon.click({ button: "right" });
      await p.locator('#note-status-menu [data-status="closed"]').click();
      await expect(icon).toHaveClass(/note-desk-done/);

      const beide = await ecken(icon);
      expect(beide.freigabe.an).toBe("block");
      expect(beide.haken.an).toBe("block");
      // verschiedene Ecken: die Freigabe bleibt unten, der Haken weicht hoch
      expect(beide.freigabe.unten).toBe(true);
      expect(beide.haken.unten).toBe(false);
      await ctx.close();
    });
});

test.describe("Notiz aus dem Lese-Dialog löschen", () => {
  // Der Knopf sitzt oben rechts neben "Als PDF öffnen" und "Bearbeiten".
  // Entscheidend ist, WER ihn sieht: löschen darf nur der Besitzer — eine mit
  // BEARBEITEN-Recht freigegebene Notiz gehört trotzdem einem anderen.
  test("der Besitzer sieht ihn und die Notiz ist danach weg", async ({ page }) => {
    await loginAsAdmin(page);
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    await waitAppReady(page);

    const titel = "Wegwerf " + uniqueName("n");
    await createNote(page, titel);
    await page.goto("/?p=Notizen");
    await waitAppReady(page);
    await expect(page.locator("table.files .note-open")).toHaveCount(1);

    await page.locator("table.files .note-open").first().click();
    await expect(page.locator("#dlg-note")).toBeVisible();
    await expect(page.locator("#note-delete")).toBeVisible();

    // Loeschen laeuft ueber die gemeinsame Rueckfrage (form[data-confirm])
    await page.click("#note-delete");
    await Promise.all([page.waitForNavigation(), confirmDialog(page)]);
    await waitAppReady(page);
    await expectFlash(page, "gelöscht");
    await expect(page.locator("table.files .note-open")).toHaveCount(0);
  });

});
