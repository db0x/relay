// Kopfleiste: Logo, Ansichten (Dateien | Board | Chat | Dokument), Suche,
// "+ Neu" und das Profilmenue.
//
// Relay hat keine Fenster mehr. Zwischen Kopf- und Fusszeile ist immer genau
// EINE Ansicht zu sehen (js/core/ansichten.js); gestartet wird immer in den
// Dateien. "+ Neu" traegt dieselben Haken wie frueher das Anwendungs-Menue
// (data-create bzw. .note-new) und laeuft ueber deren Handler.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, waitAppReady, uniqueName, createUser, logout, login } = require("./helpers/relay");

const BTN = "#app-menu-btn";
const PANEL = "#app-panel";

test.describe("Kopfleiste", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await waitAppReady(page);
  });

  test("Logo und Name fuehren zur Uebersicht", async ({ page }) => {
    await expect(page.locator("a.navbar-brand")).toHaveAttribute("href", /\/$/);
    await expect(page.locator("a.navbar-brand img")).toHaveCount(1);
  });

  test("Relay startet in den Dateien, genau eine Ansicht ist zu sehen", async ({ page }) => {
    await expect(page.locator("#page")).toBeVisible();
    await expect(page.locator("#page-toggle")).toHaveAttribute("aria-current", "page");
    const sichtbar = await page.locator("#ansichten > .ansicht:visible").count();
    expect(sichtbar).toBe(1);
    // ohne offenes Dokument gibt es keinen Dokument-Knopf
    await expect(page.locator("#editor-toggle")).toBeHidden();
  });

  test("die Knoepfe schalten die Ansicht, Alt+Ziffer ebenso", async ({ page }) => {
    await page.click("#board-toggle");
    await expect(page.locator("#board")).toBeVisible();
    await expect(page.locator("#page")).toBeHidden();
    await expect(page.locator("body")).toHaveAttribute("data-ansicht", "board");

    await page.keyboard.press("Alt+1");
    await expect(page.locator("#page")).toBeVisible();
    await expect(page.locator("#board")).toBeHidden();
    await page.keyboard.press("Alt+2");
    await expect(page.locator("#board")).toBeVisible();
  });
});

test.describe("„+ Neu“", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await waitAppReady(page);
  });

  test("es bietet die drei Dokumentarten, Notiz und Textdatei an", async ({ page }) => {
    await expect(page.locator(PANEL)).toBeHidden();
    await page.click(BTN);
    await expect(page.locator(PANEL)).toBeVisible();
    await expect(page.locator(BTN)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(`${PANEL} .menu-item`))
      .toHaveText(["Textdokument", "Tabelle", "Präsentation", "Notiz", "Textdatei"]);
    // jedes mit Icon, und die Icons laden wirklich
    const kaputt = await page.locator(`${PANEL} .menu-item img`)
      .evaluateAll((els) => els.filter((e) => !(e.complete && e.naturalWidth > 0)).length);
    expect(kaputt).toBe(0);
  });

  test("es schliesst wie die uebrigen Menues", async ({ page }) => {
    await page.click(BTN);
    await expect(page.locator(PANEL)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(PANEL)).toBeHidden();

    await page.click(BTN);
    await expect(page.locator(PANEL)).toBeVisible();
    await page.mouse.click(640, 640); // irgendwo daneben
    await expect(page.locator(PANEL)).toBeHidden();
  });

  test("„Tabelle“ oeffnet den Anlegen-Dialog und schliesst das Menue", async ({ page }) => {
    await page.click(BTN);
    await page.click(`${PANEL} [data-create="xlsx"]`);
    await expect(page.locator("#dlg-create")).toBeVisible();
    await expect(page.locator("#dlg-create-title")).toHaveText("Neue Tabelle");
    await expect(page.locator("#dlg-create-ext")).toHaveValue("xlsx");
    await expect(page.locator(PANEL)).toBeHidden();
  });

  test("„Notiz“ oeffnet den Notiz-Dialog und schliesst das Menue", async ({ page }) => {
    await page.click(BTN);
    await page.click(`${PANEL} .note-new`);
    await expect(page.locator("#dlg-note")).toBeVisible();
    await expect(page.locator("#dlg-note-title")).toHaveText("Neue Notiz");
    await expect(page.locator(PANEL)).toBeHidden();
  });
});

test.describe("Darstellung (Profilmenue)", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  // Die Wahl haengt am KONTO (POST /theme) — darum ein eigener Nutzer, damit
  // der geteilte Admin nicht dunkel in die anderen Tests laeuft.
  test("Hell/Dunkel/System schaltet sofort und ueberlebt das Neuladen", async ({ page }) => {
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    await waitAppReady(page);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-relay-theme", "system");

    await page.click("#notif-btn");
    await page.click('[data-theme-wahl="dunkel"]');
    await expect(html).toHaveAttribute("data-bs-theme", "dark");
    await expect(page.locator('[data-theme-wahl="dunkel"]')).toHaveAttribute("aria-checked", "true");
    // gespeichert, nicht nur umgemalt
    await expect.poll(async () => {
      const r = await page.request.get("/");
      return (await r.text()).includes('data-relay-theme="dunkel"');
    }).toBe(true);

    await page.reload();
    await waitAppReady(page);
    await expect(html).toHaveAttribute("data-bs-theme", "dark");

    await page.click("#notif-btn");
    await page.click('[data-theme-wahl="hell"]');
    await expect(html).toHaveAttribute("data-bs-theme", "light");
  });

  test("„System“ folgt dem Betriebssystem", async ({ browser, page }) => {
    const u = await createUser(page);
    const ctx = await browser.newContext({ colorScheme: "dark" });
    const p = await ctx.newPage();
    await login(p, u.username, u.password);
    await waitAppReady(p);
    await expect(p.locator("html")).toHaveAttribute("data-relay-theme", "system");
    await expect(p.locator("html")).toHaveAttribute("data-bs-theme", "dark");
    await p.emulateMedia({ colorScheme: "light" });
    await expect(p.locator("html")).toHaveAttribute("data-bs-theme", "light");
    await ctx.close();
  });

  test("ein ungueltiger Wert wird abgewiesen", async ({ page }) => {
    const { csrfToken } = require("./helpers/relay");
    const res = await page.request.post("/theme", {
      form: { theme: "neon" },
      headers: { "X-CSRF-Token": await csrfToken(page) },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(400);
  });
});
