// Datei- und Ordnernamen in anderen Schriften (Kyrillisch, Umlaute).
//
// Hintergrund: secureFilename (backend/storage.js) liess frueher nur ASCII
// durch. Aus "Звіт.txt" wurde ein leerer Name — der Upload verschwand
// kommentarlos, ein kyrillischer Ordner liess sich gar nicht anlegen, und
// aus "Präsentation" wurde "Prasentation". Seit der ukrainischen Oberflaeche
// bleiben Buchstaben aller Schriften erhalten; Pfadtrenner, fuehrende Punkte
// und Steuerzeichen fallen weiter heraus. Zweite Falle: multer las die
// Dateinamen als Latin-1 (defParamCharset in routes/browse.js).
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, uniqueName, waitAppReady, uploadFile, fileRow,
} = require("./helpers/relay");

test.describe("Dateinamen ausserhalb von ASCII", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    const user = await createUser(page);
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
  });

  test("kyrillischer Ordner, kyrillische Datei, Umlaute: bleiben erhalten", async ({ page }) => {
    const ordner = "Документи" + uniqueName("");
    await page.locator('[data-dialog="dlg-mkdir"]').click();
    await page.fill("#dlg-mkdir input[name=name]", ordner);
    await Promise.all([
      page.waitForResponse((r) => r.url().includes("/mkdir")),
      page.click("#dlg-mkdir .dialog-submit"),
    ]);
    await waitAppReady(page);
    await page.locator("a.fname:visible", { hasText: ordner }).click();
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(ordner)));
    await waitAppReady(page);

    await uploadFile(page, "Звіт за грудень.txt", "Привіт");
    await uploadFile(page, "Präsentation.txt");
    // Leerzeichen werden wie bisher zu Unterstrichen
    await expect(fileRow(page, "Звіт_за_грудень")).toBeVisible();
    await expect(fileRow(page, "Präsentation")).toBeVisible();

    const zeile = fileRow(page, "Звіт_за_грудень");
    await zeile.locator(".row-menu-btn").click();
    const [dl] = await Promise.all([
      page.waitForEvent("download"),
      zeile.locator('a[href*="/download/"]').click(),
    ]);
    expect(dl.suggestedFilename()).toBe("Звіт_за_грудень.txt");
  });

  test("Pfad-Tricks und Steuerzeichen fallen weiter heraus", async ({ page }) => {
    // U+202E (Richtungsumkehr) wuerde "gpj.exe" als "exe.jpg" anzeigen
    await uploadFile(page, "..\u202Eböse.txt", "x");
    await expect(fileRow(page, "böse")).toBeVisible();
    const href = await fileRow(page, "böse").locator("a.fname, button.fname").first()
      .evaluate((el) => el.getAttribute("href") || el.dataset.download || "");
    expect(decodeURIComponent(href)).not.toContain("\u202E");
    expect(decodeURIComponent(href)).not.toContain("..");
  });
});
