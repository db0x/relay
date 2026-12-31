// Ansicht "Media": Ordner als Filme/Serien markieren, Katalog, Wiedergabestand.
//
// Media ist je Nutzer ein Schalter in der Nutzerverwaltung (Vorgabe aus) —
// die Tests schalten ihn als Admin ein, bevor sie sich als Nutzer anmelden.
//
// Die E2E-Umgebung hat keine geteilte Bibliothek — getestet wird mit EIGENEN
// Ordnern, die Zuordnung laeuft dort ueber denselben Menuepunkt. Die Videos
// sind Attrappen (ein paar Bytes mit .mp4-Endung): der Katalog liest nur die
// Namen, abgespielt wird hier nichts.
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uniqueName, waitAppReady, uploadFile,
  ordnerEintrag, zeigeAnsicht, csrfToken, postForm,
} = require("./helpers/relay");

async function neuerOrdner(page, name) {
  await page.locator('[data-dialog="dlg-mkdir"]').click();
  await page.fill("#dlg-mkdir input[name=name]", name);
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/mkdir")),
    page.click("#dlg-mkdir .dialog-submit"),
  ]);
  await waitAppReady(page);
}

async function hinein(page, name) {
  await page.locator(`a.fname:visible`, { hasText: name }).click();
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(name)));
  await waitAppReady(page);
}

// Menuepunkt "Als … in Media" am sichtbaren Ordner waehlen
async function markiere(page, ordner, kind) {
  const eintrag = ordnerEintrag(page, ordner);
  await eintrag.locator(".row-menu-btn").click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/mediathek/ordner") && r.status() === 204),
    eintrag.locator(`.media-zuordnen[data-kind="${kind}"]`).click(),
  ]);
}

async function post(page, url, form) {
  return page.request.post(url, { form: { ...form, _csrf: await csrfToken(page) }, maxRedirects: 0 });
}

test.describe("Media-Schalter in der Nutzerverwaltung", () => {
  test("Vorgabe aus: kein Knopf, keine Menuepunkte, Routen antworten 404", async ({ page }) => {
    await loginAsAdmin(page);
    const user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator('.relay-nav [data-ansicht="media"]')).toHaveCount(0);
    await expect(page.locator("#media")).toHaveCount(0);
    const ordner = uniqueName("Ohne");
    await neuerOrdner(page, ordner);
    await expect(ordnerEintrag(page, ordner).locator(".media-zuordnen")).toHaveCount(0);
    expect((await page.request.get("/mediathek/katalog")).status()).toBe(404);
    expect((await post(page, "/mediathek/ordner", { src: "own", folder: ordner, kind: "filme" })).status()).toBe(404);
  });

  test("Admin schaltet ein und wieder aus; die Liste zeigt das Abzeichen", async ({ page }) => {
    await loginAsAdmin(page);
    const user = await createUser(page);
    const zeile = page.locator("#dlg-users tr", { hasText: user.username });
    await expect(zeile.locator('form[action$="/users/media"] button')).toHaveText("Media einschalten");

    await postForm(page, "/users/media", { target: user.username, value: "1" });
    await page.goto("/");
    await waitAppReady(page);
    await expect(zeile.locator(".badge", { hasText: "Media" })).toHaveCount(1);
    await expect(zeile.locator('form[action$="/users/media"] button')).toHaveText("Media ausschalten");

    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator('.relay-nav [data-ansicht="media"]')).toHaveCount(1);
    await logout(page);

    await loginAsAdmin(page);
    await postForm(page, "/users/media", { target: user.username, value: "0" });
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator('.relay-nav [data-ansicht="media"]')).toHaveCount(0);
  });

  test("nur Admins duerfen schalten", async ({ page }) => {
    await loginAsAdmin(page);
    const user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    // Nicht-Admins werden mit Hinweis auf die Startseite geschickt —
    // entscheidend ist, dass sich NICHTS aendert
    await postForm(page, "/users/media", { target: user.username, value: "1" });
    await page.goto("/");
    await waitAppReady(page);
    await expect(page.locator('.relay-nav [data-ansicht="media"]')).toHaveCount(0);
    expect((await page.request.get("/mediathek/katalog")).status()).toBe(404);
  });
});

test.describe("Media-Ansicht", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    const user = await createUser(page);
    await postForm(page, "/users/media", { target: user.username, value: "1" });
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
  });

  test("Kopfleiste hat den Media-Knopf, ohne Ordner zeigt die Ansicht den Hinweis", async ({ page }) => {
    await expect(page.locator('.relay-nav [data-ansicht="media"]')).toHaveCount(1);
    await zeigeAnsicht(page, "media");
    await expect(page.locator("#media .mt-leer")).toContainText("Noch nichts in Media");
    await expect(page.locator("#media")).toHaveAttribute("data-bs-theme", "dark");
  });

  // Media hat keine Kopfleiste, wohl aber ihr Seitenmenue — dunkel wie Media
  test("das Relay-Icon oeffnet das Seitenmenue in Dunkel, Pfeile und Zurueck bedienen es", async ({ page }) => {
    await zeigeAnsicht(page, "media");
    const menue = page.locator("#seitenmenue"), icon = page.locator("#media .mt-raus");
    await expect(page.locator("a.navbar-brand")).toBeHidden();
    await expect(page.locator("#notif-btn")).toBeHidden();
    await icon.click();
    await expect(menue).toBeVisible();
    await expect(page.locator("#media")).toBeVisible();
    await expect(menue).toHaveAttribute("data-bs-theme", "dark");
    await page.keyboard.press("Escape");
    await expect(menue).toBeHidden();
    await expect(icon).toBeFocused();

    // Fernbedienung: OK oeffnet auf der aktiven Ansicht, Pfeile wandern
    await page.keyboard.press("Enter");
    await expect(page.locator("#media-toggle")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page.locator("#board-toggle")).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(menue).toBeHidden();
    await expect(page.locator("#media")).toBeVisible();

    await icon.click();
    await page.click("#board-toggle");
    await expect(page.locator("#board")).toBeVisible();
    await expect(menue).toBeHidden();
    // ausserhalb von Media wieder im Thema des Kontos
    await page.click("a.navbar-brand");
    await expect(menue).toBeVisible();
    await expect(menue).not.toHaveAttribute("data-bs-theme", "dark");
  });

  test("Media blendet Relays Kopf- und Fusszeile aus, die Dateien holen sie wieder", async ({ page }) => {
    await zeigeAnsicht(page, "media");
    await expect(page.locator(".relay-kopf")).toBeHidden();
    await expect(page.locator(".relay-fuss")).toBeHidden();
    await zeigeAnsicht(page, "page");
    await expect(page.locator(".relay-kopf")).toBeVisible();
    await expect(page.locator(".relay-fuss")).toBeVisible();
  });

  test("Ordner als Filme markieren: Menue zeigt die Wahl, der Film erscheint mit Jahr", async ({ page }) => {
    const ordner = uniqueName("Filme");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    // Eigene Dateinamen laufen durch secureFilename: daraus wird
    // "Der_Testfilm_1999.mp4" — das Jahr muss trotzdem erkannt werden
    await uploadFile(page, "Der Testfilm (1999).mp4", "video");
    await page.goto("/");
    await waitAppReady(page);

    await markiere(page, ordner, "filme");
    // Menue an Ort und Stelle angepasst: Haken + Entfernen
    const eintrag = ordnerEintrag(page, ordner);
    await eintrag.locator(".row-menu-btn").click();
    await expect(eintrag.locator('.media-zuordnen[data-kind="filme"]')).toHaveClass(/menu-item-active/);
    await expect(eintrag.locator('.media-zuordnen[data-kind=""]')).toContainText("Nicht mehr in Media");
    await page.keyboard.press("Escape");

    await zeigeAnsicht(page, "media");
    await page.click('#media .mt-tab[data-mt-tab="filme"]');
    const karte = page.locator('#media .mt-raster .mt-karte[aria-label="Der Testfilm (1999)"]');
    await expect(karte).toBeVisible();
    await karte.click();
    await expect(page.locator("#media .mt-hero-titel")).toHaveText("Der Testfilm");
    await expect(page.locator("#media .mt-knopf-play")).toContainText("Abspielen");
  });

  test("Serien: Unterordner = Serie, Folgen nach Staffel und Nummer sortiert", async ({ page }) => {
    const ordner = uniqueName("Serien");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    // Ordnernamen werden ebenfalls bereinigt: "Testserie 2001" -> "Testserie_2001"
    await neuerOrdner(page, "Testserie 2001");
    await hinein(page, "Testserie_2001");
    await uploadFile(page, "Testserie - S01E02 - Die Zweite.mp4", "v");
    await uploadFile(page, "Testserie - S01E01 - Die Erste.mp4", "v");
    await uploadFile(page, "Testserie - S02E01 - Neubeginn.mp4", "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "serien");

    await zeigeAnsicht(page, "media");
    await page.click('#media .mt-tab[data-mt-tab="serien"]');
    await page.locator('#media .mt-karte[aria-label="Testserie (2001)"]').click();
    await expect(page.locator("#media .mt-hero-meta")).toContainText("2 Staffeln");
    await expect(page.locator("#media .mt-folge-titel")).toHaveText(["Die Erste", "Die Zweite"]);
    await page.locator('#media .mt-staffeln .mt-chip', { hasText: "Staffel 2" }).click();
    await expect(page.locator("#media .mt-folge-titel")).toHaveText(["Neubeginn"]);
    // Escape fuehrt aus dem Detail zurueck ins Raster
    await page.keyboard.press("Escape");
    await expect(page.locator("#media .mt-raster")).toBeVisible();
  });

  test("Ordnerliste in der Ansicht: Entfernen nimmt die Titel heraus", async ({ page }) => {
    const ordner = uniqueName("Weg");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    await uploadFile(page, "Kurzfilm.mp4", "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "filme");

    await zeigeAnsicht(page, "media");
    await expect(page.locator('#media .mt-karte[aria-label="Kurzfilm"]').first()).toBeVisible();
    await page.click("#media .mt-ordner-menu .menu-btn");
    const zeile = page.locator("#mt-ordner-panel .mt-ordner-zeile", { hasText: ordner });
    await expect(zeile).toContainText("eigene Dateien");
    await zeile.locator("button").click();
    await expect(page.locator("#media .mt-leer")).toBeVisible();
  });

  test("Wiedergabestand: angefangen -> Weiterschauen, gegen Ende -> wieder weg", async ({ page }) => {
    const ordner = uniqueName("Stand");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    await uploadFile(page, "Langfilm.mp4", "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "filme");

    const item = `own:${ordner}/Langfilm.mp4`;
    expect((await post(page, "/mediathek/stand", { item, pos: "600", dauer: "3000" })).status()).toBe(204);
    let k = await (await page.request.get("/mediathek/katalog")).json();
    expect(k.weiter.map((w) => w.id)).toContain(item);
    expect(k.fortschritt[item].pos).toBe(600);

    await zeigeAnsicht(page, "media");
    await expect(page.locator("#media .mt-reihe", { hasText: "Weiterschauen" })).toBeVisible();

    expect((await post(page, "/mediathek/stand", { item, pos: "2990", dauer: "3000" })).status()).toBe(204);
    k = await (await page.request.get("/mediathek/katalog")).json();
    expect(k.weiter.map((w) => w.id)).not.toContain(item);
  });

  test("Server lehnt fremde und unsinnige Zuordnungen ab", async ({ page }) => {
    // Pfad-Tricks, unbekannte Art, Bibliothek ohne Recht, nicht vorhandener Ordner
    expect((await post(page, "/mediathek/ordner", { src: "own", folder: "../admin", kind: "filme" })).status()).toBe(400);
    expect((await post(page, "/mediathek/ordner", { src: "own", folder: "gibtsnicht", kind: "filme" })).status()).toBe(400);
    expect((await post(page, "/mediathek/ordner", { src: "lib", folder: "movies", kind: "filme" })).status()).toBe(400);
    expect((await post(page, "/mediathek/ordner", { src: "own", folder: "x", kind: "musik" })).status()).toBe(400);
    expect((await post(page, "/mediathek/ordner", { src: "fremd", folder: "x", kind: "filme" })).status()).toBe(400);
    // Stand nur mit gueltigem Schluessel
    expect((await post(page, "/mediathek/stand", { item: "irgendwas", pos: "10", dauer: "100" })).status()).toBe(400);
    // ohne CSRF-Token gar nicht erst
    const ohne = await page.request.post("/mediathek/ordner", { form: { src: "own", folder: "x", kind: "filme" }, maxRedirects: 0 });
    expect(ohne.status()).toBe(403);
  });

  test("TMDB: ohne Token aus, Bildroute nimmt nur eigene Dateinamen", async ({ page }) => {
    // Die Testumgebung hat kein TMDB_TOKEN — der Katalog sagt das, Titelkarten bleiben
    const k = await (await page.request.get("/mediathek/katalog")).json();
    expect(k.tmdb).toEqual({ aktiv: false, offen: 0, korrigieren: false });
    // nur Namen nach dem Muster <film|serie>-<id>-<p|b>.jpg, keine Pfade
    for (const name of ["..%2Fusers.db", "film-1-x.jpg", "film-abc-p.jpg", "irgendwas.jpg"]) {
      expect((await page.request.get(`/mediathek/tmdb/${name}`)).status()).toBe(404);
    }
    // gueltiger Name, aber (noch) nicht geladen
    expect((await page.request.get("/mediathek/tmdb/film-1-p.jpg")).status()).toBe(404);
    // Korrektur von Hand gibt es ohne Token gar nicht — auch nicht fuer Admins
    expect(k.tmdb.korrigieren).toBe(false);
    expect((await page.request.get("/mediathek/tmdb-suche?art=film&q=Alien")).status()).toBe(404);
    expect((await page.request.get("/mediathek/tmdb-vorschau/abc.jpg")).status()).toBe(404);
    expect((await post(page, "/mediathek/tmdb-wahl", { art: "film", titel: "Alien", tmdb: "aus" })).status()).toBe(404);
  });

  test("Fernbedienung: Pfeile, OK und Zurueck reichen fuer alles", async ({ page }) => {
    const ordner = uniqueName("Fern");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    await uploadFile(page, "Erster Film.mp4", "v");
    await uploadFile(page, "Zweiter Film.mp4", "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "filme");
    await zeigeAnsicht(page, "media");
    await expect(page.locator("#media .mt-hero")).toBeVisible();

    const fokus = () => page.evaluate(() => {
      const a = document.activeElement;
      return a ? (a.getAttribute("aria-label") || a.textContent.trim()) : "";
    });
    // erster Pfeil: Fokus landet auf "Abspielen" im Titelbild
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#media .mt-hero-folie.aktiv .mt-knopf-play")).toBeFocused();
    // runter in die Reihen, rechts weiter, OK oeffnet das Detail
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#mt-inhalt .mt-reihe .mt-karte:focus")).toHaveCount(1);
    const vorher = await fokus();
    await page.keyboard.press("ArrowRight");
    expect(await fokus()).not.toBe(vorher);
    const karte = await fokus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#media .mt-detail-kopf .mt-knopf-play")).toBeFocused();
    // Zurueck (Backspace wie eine CEC-Fernbedienung) -> wieder auf der Karte
    await page.keyboard.press("Backspace");
    await expect(page.locator("#media .mt-detail-kopf")).toHaveCount(0);
    expect(await fokus()).toBe(karte);
    // hoch bis in die Bereiche, rechts auf "Filme", OK
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowUp");
    await expect(page.locator("#media .mt-kopf :focus")).toHaveCount(1);
    await page.locator('#media .mt-tab[data-mt-tab="filme"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#media .mt-raster")).toBeVisible();
    // Zurueck aus dem Raster: erst zum Bereich im Kopf, dann auf die Startseite
    await page.locator("#media .mt-raster .mt-karte").first().focus();
    await page.keyboard.press("Escape");
    await expect(page.locator('#media .mt-tab[data-mt-tab="filme"]')).toBeFocused();
    await expect(page.locator("#media .mt-raster")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator('#media .mt-tab[data-mt-tab="start"]')).toBeFocused();
    await expect(page.locator("#media .mt-hero")).toBeVisible();
  });

  test("Fernbedienung: Zeilen merken sich ihre Karte, gehaltenes OK wirkt nur einmal", async ({ page }) => {
    const ordner = uniqueName("Zeilen");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    for (const n of ["Film A", "Film B", "Film C"]) await uploadFile(page, `${n}.mp4`, "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "filme");
    await zeigeAnsicht(page, "media");
    await expect(page.locator("#media .mt-hero")).toBeVisible();
    await page.evaluate(() => document.activeElement.blur());

    const play = page.locator("#media .mt-hero-folie.aktiv .mt-knopf-play");
    const reihe = (n) => page.locator("#mt-inhalt .mt-schiene").nth(n).locator(".mt-karte");
    // das erste OK waehlt nur aus, es loest nichts aus
    await page.keyboard.press("Enter");
    await expect(play).toBeFocused();
    await expect(page.locator("#mt-player")).toBeHidden();

    // Reihe 1, dritte Karte -> Reihe 2 beginnt vorn -> zurueck auf die dritte
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(reihe(0).nth(2)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(reihe(1).nth(0)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(reihe(0).nth(2)).toBeFocused();
    // hoch: Titelbild, dann Kopf, dort ist Schluss
    await page.keyboard.press("ArrowUp");
    await expect(play).toBeFocused();
    await page.keyboard.press("ArrowUp");
    const start = page.locator('#media .mt-tab[data-mt-tab="start"]');
    await expect(start).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(start).toBeFocused();

    // OK halten (keydown wiederholt sich) oeffnet das Detail, startet aber nicht
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(reihe(0).nth(2)).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(page.locator("#media .mt-detail-kopf .mt-knopf-play")).toBeFocused();
    await expect(page.locator("#mt-player")).toBeHidden();
    // Zurueck: Karte, dann zu Start | Filme | Serien im Kopf
    await page.keyboard.press("Backspace");
    await expect(reihe(0).nth(2)).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(start).toBeFocused();
  });

  test("Player per Taste: eigene Anzeige statt Browser-Leiste, Zurueck schliesst", async ({ page }) => {
    const ordner = uniqueName("Play");
    await neuerOrdner(page, ordner);
    await hinein(page, ordner);
    await uploadFile(page, "Tastenfilm.mp4", "v");
    await page.goto("/");
    await waitAppReady(page);
    await markiere(page, ordner, "filme");
    await zeigeAnsicht(page, "media");
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#media .mt-hero-folie.aktiv .mt-knopf-play")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#mt-player")).toBeVisible();
    await expect(page.locator("#mt-player")).toHaveClass(/mt-tasten/);
    expect(await page.locator("#mt-video").evaluate((v) => v.controls)).toBe(false);
    await page.keyboard.press("Escape");
    await expect(page.locator("#mt-player")).toBeHidden();
  });
});
