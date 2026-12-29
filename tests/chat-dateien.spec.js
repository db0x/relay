// Dateien im Chat: verschluesselt im Browser, als Kopie bei jedem, der sie
// lesen darf (documents/<nutzer>/.chat), sichtbar nur mit Chat-Schluessel.
//
// Geprueft wird der ganze Weg ueber die Oberflaeche und die Grenzen des
// Servers. Was circle dabei tut (Zustellen, Wegraeumen, Gruppen, Ablauf),
// testet circle/test/chat.js; die Verschluesselung selbst circle/test/e2e.js.
const { execFileSync } = require("child_process");
const fs = require("fs");
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, login, logout, createUser, waitAppReady, zeigeAnsicht } = require("./helpers/relay");
const { CONTAINER, EXTERNAL } = require("./test-env");

test.skip(EXTERNAL, "braucht den circle-Container aus global-setup.js");
test.setTimeout(60000);

// 2x2 Punkte, rot
const BILD = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64");
const datei = (name, inhalt) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(inhalt) });

async function kontext(browser, user, { entsperren = true } = {}) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, user.username, user.password);
  await waitAppReady(page);
  if (entsperren) {
    await zeigeAnsicht(page, "chat");
    await page.fill("#chat-unlock-pw", user.password);
    await page.click("#chat-unlock-go");
    await page.locator("#chat-unlock[hidden]").waitFor({ state: "attached", timeout: 20000 });
  }
  return page;
}

async function senden(page, ...dateien) {
  await page.setInputFiles("#chat-file", dateien);
  await expect(page.locator(".chat-anhang-stueck")).toHaveCount(dateien.length);
  await page.click("#chat-send");
  await expect(page.locator("#chat-anhang")).toBeHidden();
}

/** Die Geheimtexte eines Nutzers auf der Platte. */
function abgelegt(username) {
  return execFileSync("docker", ["exec", CONTAINER, "sh", "-c",
    `find / -path "*/${username}/.chat/*.enc" -type f 2>/dev/null; true`], { encoding: "utf8" }).split("\n").filter(Boolean);
}

test("Dateien im Chat: senden, ansehen, Ordner, loeschen", async ({ browser, page }) => {
  await loginAsAdmin(page);
  const [anna, ben, cleo] = [await createUser(page), await createUser(page), await createUser(page)];
  await logout(page);
  const A = await kontext(browser, anna), B = await kontext(browser, ben);

  await A.click("#chat-new");
  await A.locator("#dlg-chat .chat-pick-row", { hasText: ben.display }).click();
  await A.click("#dlg-chat button[type=submit]");
  await expect(A.locator("#chat-title-name")).toHaveText(ben.display);
  await senden(A, { ...datei("Foto.png", ""), buffer: BILD }, datei("Vertrag.zip", "STRENG-GEHEIM"));
  await expect(A.locator(".chat-msg-mine")).toHaveCount(2);

  // Ben sieht das Bild und laedt das andere herunter, Byte fuer Byte
  await B.locator(".chat-row").first().click();
  await expect(B.locator(".chat-msg-theirs .chat-bild img")).toBeVisible();
  const [download] = await Promise.all([B.waitForEvent("download"), B.locator(".chat-datei").click()]);
  expect(download.suggestedFilename()).toBe("Vertrag.zip");
  expect(fs.readFileSync(await download.path(), "utf8")).toBe("STRENG-GEHEIM");

  // Auf der Platte: je eine Kopie, kein Klartext, kein Name
  await expect.poll(() => abgelegt(ben.username).length).toBe(2);
  expect(abgelegt(anna.username)).toHaveLength(2);
  const klartext = execFileSync("docker", ["exec", CONTAINER, "sh", "-c",
    `grep -l STRENG-GEHEIM ${abgelegt(ben.username).join(" ")}; true`], { encoding: "utf8" });
  expect(klartext).toBe("");

  // Text zusammen mit einem Bild: eine Nachricht, der Text steht darunter
  await A.setInputFiles("#chat-file", [{ ...datei("See.png", ""), buffer: BILD }]);
  await expect(A.locator("#chat-input")).toHaveAttribute("placeholder", "Bildunterschrift hinzufügen");
  await A.fill("#chat-input", "Abends am See");
  await A.click("#chat-send");
  const see = B.locator(".chat-msg-theirs", { hasText: "Abends am See" });
  await expect(see.locator(".chat-bild + .chat-unterschrift")).toHaveText("Abends am See");
  await expect(see.locator(".chat-bild img")).toBeVisible();
  await expect(B.locator(".chat-row").first()).toContainText("📷 Abends am See");
  await expect(A.locator("#chat-input")).toHaveAttribute("placeholder", "Nachricht");
  await expect(A.locator(".chat-msg-mine")).toHaveCount(3);
  await see.locator(".chat-unterschrift").click();
  await expect(see.locator("[data-act=copy]")).toBeVisible();
  await see.locator(".chat-unterschrift").click();
  await A.locator(".chat-msg-mine", { hasText: "Abends am See" }).locator(".chat-unterschrift").click();
  await A.locator("[data-act=delete]").click();
  await A.locator("dialog[open] button").last().click();
  await expect(see).toHaveCount(0);
  await expect.poll(() => abgelegt(ben.username).length).toBe(2);

  // Wer nicht im Chat ist, bekommt auch den Geheimtext nicht; ueber die
  // Dateirouten kommt niemand heran, nicht einmal der Besitzer
  const id = abgelegt(ben.username)[0].match(/([0-9a-f]{32})\.enc$/)[1];
  const C = await kontext(browser, cleo, { entsperren: false });
  expect((await C.request.get(`/chatfiles/${id}`)).status()).toBe(404);
  expect((await B.request.get(`/chatfiles/${id}`)).status()).toBe(200);
  expect((await B.request.get(`/download/.chat/${id}.enc`)).status()).toBe(404);

  // Der Ordner "Chat" in den Dateien
  await zeigeAnsicht(A, "page");
  await A.goto("/?p=chat:");
  const zeilen = A.locator("#chat-ablage tbody tr");
  await expect(zeilen).toHaveCount(2);
  const vertrag = zeilen.filter({ hasText: "Vertrag" });
  await expect(vertrag).toContainText(ben.display);
  await vertrag.locator(".row-menu-btn").click();
  await vertrag.locator(".menu-item-danger").click();
  await A.locator("dialog[open] button").last().click();
  await expect(zeilen).toHaveCount(1);
  await expect(B.locator(".chat-datei")).toHaveCount(0);
  await expect.poll(() => abgelegt(ben.username).length).toBe(1);
  expect(abgelegt(anna.username)).toHaveLength(1);

  // Fremde Dateien: ansehen ja, loeschen nein
  await zeigeAnsicht(B, "page");
  await B.goto("/?p=chat:");
  await expect(B.locator("#chat-ablage tbody tr")).toHaveCount(1);
  await expect(B.locator("#chat-ablage .menu-item-danger")).toHaveCount(0);

  // Neues Geraet ohne Schluessel: der Ordner verraet nichts
  const A2 = await kontext(browser, anna, { entsperren: false });
  await A2.goto("/?p=chat:");
  await expect(A2.locator("#chat-ablage .chat-ablage-leer button")).toBeVisible();
  await expect(A2.locator("#chat-ablage")).not.toContainText("Foto");
  for (const p of [A, B, C, A2]) await p.context().close();
});

// Euro-Office gibt es in dieser Suite nicht; geprueft wird, was uns gehoert:
// Ansicht, Rechte, Wegraeumen beim Server und die Kopie.
test("Dokumente gehen im Editor auf, nur zum Lesen, Text im Text-Editor", async ({ browser, page }) => {
  await loginAsAdmin(page);
  const [anna, ben] = [await createUser(page), await createUser(page)];
  await logout(page);
  const A = await kontext(browser, anna), B = await kontext(browser, ben);
  await A.click("#chat-new");
  await A.locator("#dlg-chat .chat-pick-row", { hasText: ben.display }).click();
  await A.click("#dlg-chat button[type=submit]");
  await expect(A.locator("#chat-title-name")).toHaveText(ben.display);
  await senden(A, datei("Mein Angebot.pdf", "%PDF-1.4 egal"), datei("werte.json", '{"a": "GEHEIM"}'));
  await expect(A.locator(".chat-msg-mine .chat-datei")).toHaveCount(2);

  await A.locator(".chat-datei", { hasText: "Angebot" }).click();
  await expect(A.locator("#editor-win")).toBeVisible();
  const src = await A.locator("#editor-win-frame").getAttribute("src");
  expect(src).toMatch(/\/edit\/~chat\/[0-9a-f]{32}\/datei\.pdf/);
  const seite = await A.request.get(src);
  const config = JSON.parse(/id="editor-config">(.*?)<\/script>/s.exec(await seite.text())[1]);
  expect(config.document.title).toBe("Mein Angebot.pdf");
  expect(config.document.permissions.edit).toBe(false);
  expect(config.editorConfig.mode).toBe("view");
  expect(config.editorConfig.callbackUrl).toBeUndefined();
  expect((await B.request.get(src)).status()).toBe(404);

  // Die Kopie ist eine gewoehnliche Datei; eine zweite ueberschreibt sie nicht
  await A.click("#editor-win-kopie");
  await expect(A.locator("#editor-win-frame")).toHaveAttribute("src", new RegExp(`/edit/${anna.username}/Mein_Angebot\\.pdf`));
  await expect(A.locator("#editor-win-kopie")).toBeHidden();
  await zeigeAnsicht(A, "page");
  await A.goto("/?p=chat:");
  const zeile = A.locator("#chat-ablage tbody tr", { hasText: "Angebot" });
  await zeile.locator(".row-menu-btn").click();
  await zeile.locator(".menu-item", { hasText: "In meine Dateien kopieren" }).click();
  await expect(A.locator("#chat-toast")).toContainText("Mein_Angebot-2.pdf");

  // "Dokumente in neuem Tab" (Konto) gilt auch hier
  const pdf = A.locator("#chat-ablage .fname", { hasText: "Angebot" });
  await A.evaluate(() => { document.documentElement.dataset.docTab = "1"; });
  const [tab] = await Promise.all([A.context().waitForEvent("page"), pdf.click()]);
  await tab.waitForURL(/\/edit\/~chat\/[0-9a-f]{32}\/datei\.pdf/);
  await tab.close();
  await expect(A.locator("#editor-win")).toBeHidden();

  // In Voltage ein eigenes Fenster. Die Runtime nimmt nur Adressen unter <Relay>/edit/ an
  await A.evaluate(() => {
    window.voltage = { runtime: "relay", openDocumentWindow: (url) => { window.__fenster = url; return Promise.resolve(true); } };
  });
  await pdf.click();
  await expect.poll(() => A.evaluate(() => window.__fenster && new URL(window.__fenster).pathname)).toMatch(/^\/edit\/~chat\/[0-9a-f]{32}\/datei\.pdf$/);
  await expect(A.locator("#editor-win")).toBeHidden();

  // Text verlaesst den Browser nicht
  await A.locator("#chat-ablage .fname", { hasText: "werte" }).click();
  await expect(A.locator("#dlg-text")).toBeVisible();
  await expect(A.locator("#dlg-text")).toContainText("GEHEIM");
  await expect(A.locator("#text-save")).toBeHidden();
  await A.context().close(); await B.context().close();
});

test("Zu grosse Dateien gehen nicht hinaus, ein Upload ohne Nachricht erscheint nirgends", async ({ browser, page }) => {
  await loginAsAdmin(page);
  const [anna, ben] = [await createUser(page), await createUser(page)];
  await logout(page);
  const A = await kontext(browser, anna), B = await kontext(browser, ben);
  await A.click("#chat-new");
  await A.locator("#dlg-chat .chat-pick-row", { hasText: ben.display }).click();
  await A.click("#dlg-chat button[type=submit]");
  await expect(A.locator("#chat-title-name")).toHaveText(ben.display);

  const mb = Number(await A.locator("#chat").getAttribute("data-max-mb"));
  await A.setInputFiles("#chat-file", datei("riesig.bin", Buffer.alloc(mb * 1024 * 1024 + 1)));
  await expect(A.locator("#chat-toast")).toContainText("riesig.bin");
  await expect(A.locator("#chat-anhang")).toBeHidden();

  // An der Oberflaeche vorbei: der Server haelt dieselbe Grenze und verlangt ein Token
  const put = (id, groesse, mitToken = true) => A.evaluate(async ([i, n, tok]) => {
    const { schreibKopf } = await import("/static/js/core/base.js");
    const typ = { "Content-Type": "application/octet-stream" };
    const kopf = tok ? schreibKopf(typ) : typ;
    return (await fetch(`/chatfiles/${i}`, { method: "PUT", headers: kopf, body: new Uint8Array(n) }).catch(() => ({ status: 413 }))).status;
  }, [id, groesse, mitToken]);
  expect(await put("a".repeat(32), (mb + 1) * 1024 * 1024)).toBe(413);
  expect(await put("b".repeat(32), 10, false)).toBe(403);
  expect(await put("keine-kennung", 10)).toBe(404);
  expect(await put("c".repeat(32), 10)).toBe(200);
  expect((await B.request.get(`/chatfiles/${"c".repeat(32)}`)).status()).toBe(404);
  expect(abgelegt(anna.username)).toHaveLength(0);
  await A.context().close(); await B.context().close();
});
