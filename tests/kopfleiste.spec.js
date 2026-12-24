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

// Unter 992px (Bootstrap lg) bleiben oben nur Icon, Suche und Avatar; Ansichten
// und "Neu" liegen im Seitenmenue hinter dem Icon (js/core/seitenmenue.js).
test.describe("Seitenmenue", () => {
  const MENUE = "#seitenmenue";
  const ICON = "a.navbar-brand";

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await loginAsAdmin(page);
    await waitAppReady(page);
  });

  test("oben stehen Icon, Suche und Avatar, der Name erst ab 768px", async ({ page }) => {
    for (const sel of [ICON, "#app-search", "#notif-btn"]) await expect(page.locator(sel)).toBeVisible();
    for (const sel of [MENUE, "#page-toggle", "#board-toggle", BTN]) await expect(page.locator(sel)).toBeHidden();
    await expect(page.locator(`${ICON} span`)).toBeHidden();

    await page.setViewportSize({ width: 800, height: 780 });
    await expect(page.locator(`${ICON} span`)).toBeVisible();
    for (const sel of [MENUE, "#page-toggle", BTN]) await expect(page.locator(sel)).toBeHidden();

    // breit genug: alles wieder in der Leiste, das Icon ist wieder ein Link
    await page.setViewportSize({ width: 1100, height: 780 });
    for (const sel of ["#page-toggle", "#board-toggle", BTN]) await expect(page.locator(sel)).toBeVisible();
    await expect(page.locator(ICON)).not.toHaveAttribute("role", "button");
    await page.click(BTN);
    await expect(page.locator(PANEL)).toBeVisible();
  });

  test("das Icon oeffnet es, eine Wahl schaltet um und schliesst es", async ({ page }) => {
    await page.click(ICON);
    await expect(page.locator(MENUE)).toBeVisible();
    await expect(page.locator(ICON)).toHaveAttribute("aria-expanded", "true");
    await page.click(`${MENUE} .relay-seitenmenue-titel`); // daneben getippt: bleibt offen
    await expect(page.locator(PANEL)).toBeVisible();
    await page.click("#board-toggle");
    await expect(page.locator("#board")).toBeVisible();
    await expect(page.locator(MENUE)).toBeHidden();

    await page.click(ICON);
    await page.click(`${MENUE} .note-new`);
    await expect(page.locator("#dlg-note")).toBeVisible();
    await expect(page.locator(MENUE)).toBeHidden();
  });

  test("Escape, Klick daneben und das Kreuz schliessen es", async ({ page }) => {
    const wege = [
      () => page.keyboard.press("Escape"),
      () => page.mouse.click(375, 500),
      () => page.click("#seitenmenue-zu"),
    ];
    for (const schliessen of wege) {
      await page.click(ICON);
      await expect(page.locator(MENUE)).toBeVisible();
      await schliessen();
      await expect(page.locator(MENUE)).toBeHidden();
      await expect(page.locator(ICON)).toBeFocused();
    }
  });
});

// Das Profil ist schmal das Gegenstueck: dieselbe Schublade, von rechts.
test.describe("Profil als Schublade", () => {
  const PROFIL = "#notif-panel";
  const AVATAR = "#notif-btn";

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await loginAsAdmin(page);
    await waitAppReady(page);
  });

  test("schmal fuellt es die Hoehe am rechten Rand, breit klappt es unter dem Avatar auf", async ({ page }) => {
    await page.click(AVATAR);
    await expect.poll(async () => {
      const b = await page.locator(PROFIL).boundingBox();
      return b && [Math.round(b.y), Math.round(b.height), Math.round(b.x + b.width)];
    }).toEqual([0, 780, 390]);

    await page.setViewportSize({ width: 1100, height: 780 });
    await expect(page.locator(PROFIL)).toBeHidden();
    await page.click(AVATAR);
    await expect(page.locator(PROFIL)).toBeVisible();
    await expect(page.locator("#profil-zu")).toBeHidden();
    expect((await page.locator(PROFIL).boundingBox()).y).toBeGreaterThan(30);
  });

  test("Escape, Klick daneben und das Kreuz schliessen es, ein Eintrag auch", async ({ page }) => {
    const wege = [
      () => page.keyboard.press("Escape"),
      () => page.mouse.click(15, 500),
      () => page.click("#profil-zu"),
    ];
    for (const schliessen of wege) {
      await page.click(AVATAR);
      await expect(page.locator(PROFIL)).toBeVisible();
      await schliessen();
      await expect(page.locator(PROFIL)).toBeHidden();
      await expect(page.locator(AVATAR)).toBeFocused();
    }
    await page.click(AVATAR);
    await page.click('[data-dialog="dlg-account"]');
    await expect(page.locator("#dlg-account")).toBeVisible();
    await expect(page.locator(PROFIL)).toBeHidden();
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
