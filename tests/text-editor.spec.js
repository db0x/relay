// Text-Editor (js/files/text-editor.js, routes/text.js): json, txt & Co.
// oeffnen in einem eigenen Dialog statt in Euro-Office oder als "keine
// Vorschau". Geprueft wird vor allem, dass Relay die Datei nicht mehr
// veraendert, als der Nutzer es tut (Zeilenenden, Kodierung), und dass nichts
// Getipptes still verschwindet.
const fs = require("fs");
const { test, expect } = require("@playwright/test");
const {
  login, logout, loginAsAdmin, createUser, uniqueName, waitAppReady, uploadFile, fileRow,
  shareFile, createNote, oeffneMenue,
} = require("./helpers/relay");
const { BASE_URL } = require("./test-env");

const dlg = (page) => page.locator("#dlg-text");
const inhalt = (page) => page.evaluate(() =>
  document.querySelector("#dlg-text .CodeMirror").CodeMirror.getValue());

async function oeffne(page, name) {
  await waitAppReady(page);
  await fileRow(page, name).locator(".fname").click();
  await expect(dlg(page)).toBeVisible();
}
async function tippe(page, text) {
  await page.locator("#dlg-text .CodeMirror").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}
async function bytes(page, owner, name) {
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page.evaluate((u) => { location.href = u; }, `/download/${owner}/${name}`),
  ]);
  return fs.readFileSync(await dl.path());
}

test.describe("Text-Editor", () => {
  let u;
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
  });

  test("json, txt, yaml, py und Dockerfile oeffnen darin", async ({ page }) => {
    for (const name of ["a.json", "b.txt", "c.yaml", "d.py", "Dockerfile"]) {
      await uploadFile(page, name, `inhalt von ${name}`);
      await oeffne(page, name);
      await expect(page.locator("#text-title")).toHaveText(name);
      expect(await inhalt(page)).toBe(`inhalt von ${name}`);
      await expect(page.locator("#editor-win")).toBeHidden();
      await page.locator("#text-close").click();
      await expect(dlg(page)).toBeHidden();
    }
  });

  test("Tabellen (csv) und Notizen (md) behalten ihren Editor", async ({ page }) => {
    await uploadFile(page, "werte.csv", "a;b");
    await waitAppReady(page);
    await fileRow(page, "werte.csv").locator(".fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    await expect(dlg(page)).toBeHidden();
    await page.goto("/");
    await createNote(page, "Bleibt Notiz");
    await expect(dlg(page)).toBeHidden();
    // auch nicht am Dialog vorbei: Notizen haben Metadaten und ihren Weg
    await uploadFile(page, "lose.md", "# x");
    const r = await page.request.get(`${BASE_URL}/text/${u.username}/lose.md`);
    expect(r.status()).toBe(404);
  });

  test("Strg+S speichert, der Dialog bleibt offen", async ({ page }) => {
    await uploadFile(page, "k.json", '{"a": 1}');
    await oeffne(page, "k.json");
    await expect(page.locator("#text-save")).toBeDisabled();
    await tippe(page, "\nmehr");
    await expect(page.locator("#text-save")).toBeEnabled();
    await page.keyboard.press("Control+s");
    await expect(page.locator("#text-status")).toHaveText("Gespeichert");
    await expect(dlg(page)).toBeVisible();
    await expect(page.locator("#text-save")).toBeDisabled();
    // zweites Speichern in derselben Sitzung: der Stand zieht mit
    await tippe(page, "!");
    await page.locator("#text-save").click();
    await expect(page.locator("#text-status")).toHaveText("Gespeichert");
    expect((await bytes(page, u.username, "k.json")).toString()).toBe('{"a": 1}\nmehr!');
  });

  test("Zeilenenden, BOM und Windows-1252 bleiben erhalten", async ({ page }) => {
    const faelle = {
      "crlf.ini": [Buffer.from("[a]\r\nb=1\r\n"), Buffer.from("[a]\r\nb=1\r\nx")],
      "bom.txt": [Buffer.from("\ufeffHallo"), Buffer.from("\ufeffHallox")],
      "win.txt": [Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80]),
        Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x80, 0x78])],
    };
    for (const [name, [vorher, nachher]] of Object.entries(faelle)) {
      await uploadFile(page, name, vorher);
      await oeffne(page, name);
      if (name === "win.txt") expect(await inhalt(page)).toBe("Grüße €");
      await tippe(page, "x");
      await page.locator("#text-save").click();
      await expect(page.locator("#text-status")).toHaveText("Gespeichert");
      expect(await bytes(page, u.username, name)).toEqual(nachher);
      await page.locator("#text-close").click();
    }
  });

  test("Schliessen mit ungespeichertem Text fragt nach", async ({ page }) => {
    await uploadFile(page, "offen.txt", "alt");
    await oeffne(page, "offen.txt");
    await tippe(page, " neu");
    await page.keyboard.press("Escape");
    await expect(page.locator("#dlg-confirm")).toBeVisible();
    await page.locator("#dlg-confirm-cancel").click();
    await expect(dlg(page)).toBeVisible();
    expect(await inhalt(page)).toBe("alt neu");
    await page.locator("#text-close").click();
    await page.locator("#dlg-confirm-ok").click();
    await expect(dlg(page)).toBeHidden();
    expect((await bytes(page, u.username, "offen.txt")).toString()).toBe("alt");
  });

  test("hat inzwischen jemand anders gespeichert, wird nicht still ueberschrieben", async ({ page }) => {
    await uploadFile(page, "zwei.txt", "eins");
    await oeffne(page, "zwei.txt");
    await tippe(page, " ich");
    const da = await (await page.request.get(`${BASE_URL}/text/${u.username}/zwei.txt`)).json();
    const r = await page.request.post(`${BASE_URL}/text/${u.username}/zwei.txt`, {
      headers: { "X-CSRF-Token": await page.getAttribute('meta[name="csrf-token"]', "content") },
      data: { text: "fremd", stand: da.stand },
    });
    expect(r.status()).toBe(200);
    await page.locator("#text-save").click();
    await expect(page.locator("#text-status")).toContainText("von anderer Stelle geändert");
    expect((await bytes(page, u.username, "zwei.txt")).toString()).toBe("fremd");
    await page.locator("#text-save").click(); // jetzt mit Absicht
    await expect(page.locator("#text-status")).toHaveText("Gespeichert");
    expect((await bytes(page, u.username, "zwei.txt")).toString()).toBe("eins ich");
  });

  test("Freigabe nur zum Lesen: ansehen ja, speichern nein; ohne Freigabe nichts", async ({ page }) => {
    await logout(page);
    await loginAsAdmin(page);
    const leser = await createUser(page);
    const fremder = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    const name = `${uniqueName("les")}.json`;
    await uploadFile(page, name, "{}");
    await shareFile(page, name, leser.username, "view");
    await logout(page);

    await login(page, leser.username, leser.password);
    await oeffne(page, name);
    await expect(page.locator("#text-save")).toBeHidden();
    await expect(page.locator("#text-info")).toContainText("Nur Lesen");
    const url = `${BASE_URL}/text/${u.username}/${name}`;
    const senden = async () => (await page.request.post(url, {
      headers: { "X-CSRF-Token": await page.getAttribute('meta[name="csrf-token"]', "content") },
      data: { text: "x", stand: "" },
    })).status();
    expect(await senden()).toBe(403);
    await page.locator("#text-close").click();
    await logout(page);

    await login(page, fremder.username, fremder.password);
    expect((await page.request.get(url)).status()).toBe(404);
    expect(await senden()).toBe(404);
  });

  test("Binaeres mit Text-Endung faellt auf die Dateiansicht zurueck", async ({ page }) => {
    await uploadFile(page, "falsch.json", Buffer.from([1, 0, 2, 0]));
    await waitAppReady(page);
    await fileRow(page, "falsch.json").locator(".fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    await expect(dlg(page)).toBeHidden();
  });

  test("Neue Textdatei: mit eigener Endung und als .txt", async ({ page }) => {
    for (const [eingabe, name] of [["config.json", "config.json"], ["merkzettel", "merkzettel.txt"]]) {
      await page.goto("/");
      await waitAppReady(page);
      await oeffneMenue(page);
      await page.click('#app-panel [data-create="txt"]');
      await expect(page.locator("#dlg-create-lang")).toBeHidden();
      await page.fill("#dlg-create-name", eingabe);
      await page.locator("#dlg-create .dialog-submit").click();
      await expect(dlg(page)).toBeVisible();
      await expect(page.locator("#text-title")).toHaveText(name);
      expect(await inhalt(page)).toBe("");
    }
    // Tabulator rueckt in einer leeren Datei mit Leerzeichen ein (YAML!)
    await tippe(page, "a:");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("b: 1");
    expect(await inhalt(page)).toBe("a:\n  b: 1");
  });

  test("ein Suchtreffer oeffnet genauso", async ({ page }) => {
    await uploadFile(page, "suchmich.xml", "<a/>");
    await waitAppReady(page);
    await page.fill("#app-search", "suchmich");
    await page.locator("#app-search-results .app-hit").first().click();
    await expect(dlg(page)).toBeVisible();
    await expect(page.locator("#text-title")).toHaveText("suchmich.xml");
  });
});
