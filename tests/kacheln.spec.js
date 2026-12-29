// Kachelansicht in "Dateien": Umschalter je Ordner gemerkt, Vorschau fuer PDFs
// und Bilder (backend/vorschau.js), Symbol fuer alles, was sich nicht zeichnen laesst.
const { execFileSync } = require("child_process");
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uploadFile, fileRow, waitAppReady, uniqueName, postForm,
} = require("./helpers/relay");
const { CONTAINER, EXTERNAL } = require("./test-env");
const { makePng } = require("./helpers/png");

// Kleinstes PDF mit etwas Text; die Querverweistabelle baut pdftoppm selbst nach
function makePdf(text) {
  const inhalt = `BT /F1 40 Tf 60 740 Td (${text}) Tj ET`;
  return Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length ${inhalt.length}>>stream
${inhalt}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`);
}

const geladen = (img) => expect.poll(() =>
  img.evaluate((el) => (el.complete ? el.naturalWidth : 0)), { timeout: 15000 }).toBeGreaterThan(0);

test("Kacheln: Vorschau, Rueckfall, je Ordner gemerkt, nur mit Zugriff", async ({ page }) => {
  await loginAsAdmin(page);
  const eins = await createUser(page);
  const zwei = await createUser(page);
  await logout(page);
  await login(page, eins.username, eins.password);
  await waitAppReady(page);

  // Ohne Dateien gibt es nichts umzuschalten
  await expect(page.locator(".ansicht-wahl")).toHaveCount(0);
  await uploadFile(page, "brief.pdf", makePdf("Hallo"));
  await uploadFile(page, "kaputt.pdf", "kein PDF");
  await uploadFile(page, "foto.png", makePng(120, 80));
  await uploadFile(page, "liste.txt", "Milch");
  await waitAppReady(page);
  await expect(page.locator(".kachel-vorschau")).toHaveCount(0);

  await page.locator('.ansicht-wahl a[href*="ansicht=kacheln"]').click();
  await expect(page.locator("table.files.kacheln")).toBeVisible();
  const bild = (name) => fileRow(page, name).locator(".ficon");
  await geladen(bild("brief.pdf"));
  await geladen(bild("foto.png"));
  await expect(bild("brief.pdf")).toHaveClass(/kachel-vorschau/);
  await expect(bild("kaputt.pdf")).toHaveAttribute("src", /img\/pdf\.svg/);
  await expect(bild("liste.txt")).not.toHaveClass(/kachel-vorschau/);

  const adresse = await bild("brief.pdf").getAttribute("src");
  const antwort = await page.request.get(adresse);
  expect(antwort.headers()["content-type"]).toBe("image/webp");
  expect((await page.request.get(`/vorschau/${eins.username}/liste.txt`)).status()).toBe(404);

  // Ein Klick auf das Bild oeffnet, was der Name oeffnet
  await bild("foto.png").click();
  await expect(page.locator("#dlg-image")).toBeVisible();
  await page.keyboard.press("Escape");

  // Gemerkt fuer diesen Ordner, auch ohne den Zusatz in der Adresse
  await page.goto("/");
  await waitAppReady(page);
  await expect(page.locator("table.files.kacheln")).toBeVisible();

  // Ersetzt: neue Adresse, neues Bild. Geloescht: kein Bild mehr.
  await uploadFile(page, "brief.pdf", makePdf("Etwas ganz anderes"));
  await waitAppReady(page);
  const neu = await bild("brief.pdf").getAttribute("src");
  expect(neu).not.toBe(adresse);
  expect((await (await page.request.get(neu)).body()).equals(await antwort.body())).toBe(false);

  await logout(page);
  await login(page, zwei.username, zwei.password);
  await waitAppReady(page);
  expect((await page.request.get(neu)).status()).toBe(404);
  await logout(page);

  await login(page, eins.username, eins.password);
  await waitAppReady(page);
  await page.locator('.ansicht-wahl a[href*="ansicht=liste"]').click();
  await expect(page.locator("table.files.kacheln")).toHaveCount(0);
  await expect(page.locator("table.files")).toBeVisible();
});

// Hier wird in den Wegwerf-Container geschaut: die Umgebung hat keine
// Bibliothek, und ob ein Bild auf der Platte liegen bleibt, sieht man von
// aussen nicht.
test("Kacheln: Bibliothek nur mit Leserecht, geloeschte Dateien lassen kein Bild zurueck", async ({ page }) => {
  test.skip(EXTERNAL, "braucht den eigenen Container");
  const drin = (befehl, input) =>
    execFileSync("docker", ["exec", "-i", CONTAINER, "sh", "-c", befehl], { input, encoding: "utf8" }).trim();

  await loginAsAdmin(page);
  const nutzer = await createUser(page);
  await logout(page);
  const frei = uniqueName("Doku"), zu = uniqueName("Geheim");
  drin(`mkdir -p /data/library/${frei} /data/library/${zu}`);
  drin(`cat > "/data/library/${frei}/Über uns (alt).pdf"`, makePdf("Bibliothek"));
  drin(`cat > /data/library/${zu}/x.pdf`, makePdf("Geheim"));
  drin(`node -e 'require("/app/library").setGrants("${nutzer.username}", [{ folder: "${frei}", label: "" }])'`);

  await login(page, nutzer.username, nutzer.password);
  await waitAppReady(page);
  await page.goto(`/?p=lib:${frei}&ansicht=kacheln`);
  await geladen(page.locator(".kachel-vorschau"));
  await expect(page.locator(".ansicht-wahl")).toBeVisible();
  await expect(page.locator(".upload-form")).toBeHidden();
  for (const weg of [`${zu}/x.pdf`, `${frei}/..%2F${zu}%2Fx.pdf`]) {
    expect((await page.request.get(`/lib/vorschau/${weg}`)).status(), weg).toBe(404);
  }

  await page.goto("/");
  await uploadFile(page, "weg.png", makePng(50, 50));
  await page.goto("/?ansicht=kacheln");
  await geladen(fileRow(page, "weg.png").locator(".ficon"));
  const bilder = () => drin(`ls /data/scratch/.vorschau/${nutzer.username} | wc -l`);
  expect(bilder()).toBe("1");
  await postForm(page, `/delete/${nutzer.username}/weg.png`, {});
  expect(bilder()).toBe("0");
});
