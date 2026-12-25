// Kopfleiste: Relay-Icon mit Namen, Suche, Avatar. Hinter dem Icon liegt links
// das Seitenmenue mit den Ansichten (Dateien | Board | Media | Chat | Dokument)
// und "Neu", hinter dem Avatar rechts das Profil (js/core/seitenmenue.js).
//
// Zwischen Kopf- und Fusszeile ist immer genau EINE Ansicht zu sehen
// (js/core/ansichten.js); gestartet wird immer in den Dateien. "Neu" traegt
// dieselben Haken wie frueher das Anwendungs-Menue (data-create bzw. .note-new).
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, waitAppReady, zeigeAnsicht, oeffneMenue, uniqueName, createUser, logout, login } = require("./helpers/relay");

const PANEL = "#app-panel";

test.describe("Kopfleiste", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await waitAppReady(page);
  });

  test("das Icon ist der Menueknopf, als Link (Strg-Klick) fuehrt es zur Uebersicht", async ({ page }) => {
    await expect(page.locator("a.navbar-brand")).toHaveAttribute("role", "button");
    await expect(page.locator("a.navbar-brand")).toHaveAttribute("href", /\/$/);
    await expect(page.locator("a.navbar-brand img")).toHaveCount(1);
  });

  test("Relay startet in den Dateien, genau eine Ansicht ist zu sehen", async ({ page }) => {
    await expect(page.locator("#page")).toBeVisible();
    await expect(page.locator("#page-toggle")).toHaveAttribute("aria-current", "page");
    const sichtbar = await page.locator("#ansichten > .ansicht:visible").count();
    expect(sichtbar).toBe(1);
    // ohne offenes Dokument gibt es keinen Dokument-Knopf
    await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");
  });

  test("die Knoepfe schalten die Ansicht, Alt+Ziffer ebenso", async ({ page }) => {
    await zeigeAnsicht(page, "board");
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
    await oeffneMenue(page);
    await expect(page.locator(PANEL)).toBeVisible();
    await expect(page.locator(`${PANEL} .menu-item`))
      .toHaveText(["Textdokument", "Tabelle", "Präsentation", "Notiz", "Textdatei"]);
    // jedes mit Icon, und die Icons laden wirklich
    const kaputt = await page.locator(`${PANEL} .menu-item img`)
      .evaluateAll((els) => els.filter((e) => !(e.complete && e.naturalWidth > 0)).length);
    expect(kaputt).toBe(0);
  });

  test("„Tabelle“ oeffnet den Anlegen-Dialog und schliesst das Menue", async ({ page }) => {
    await oeffneMenue(page);
    await page.click(`${PANEL} [data-create="xlsx"]`);
    await expect(page.locator("#dlg-create")).toBeVisible();
    await expect(page.locator("#dlg-create-title")).toHaveText("Neue Tabelle");
    await expect(page.locator("#dlg-create-ext")).toHaveValue("xlsx");
    await expect(page.locator(PANEL)).toBeHidden();
  });

  test("„Notiz“ oeffnet den Notiz-Dialog und schliesst das Menue", async ({ page }) => {
    await oeffneMenue(page);
    await page.click(`${PANEL} .note-new`);
    await expect(page.locator("#dlg-note")).toBeVisible();
    await expect(page.locator("#dlg-note-title")).toHaveText("Neue Notiz");
    await expect(page.locator(PANEL)).toBeHidden();
  });
});

// Beide Schubladen gibt es auf jeder Breite — Telefon wie Rechner
for (const [name, width, height] of [["Telefon", 390, 780], ["Rechner", 1280, 720]]) {
  test.describe(`Seitenmenues (${name})`, () => {
    const MENUE = "#seitenmenue", ICON = "a.navbar-brand";
    const PROFIL = "#notif-panel", AVATAR = "#notif-btn";

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
      await loginAsAdmin(page);
      await waitAppReady(page);
    });

    // [Aussenkante, oben, Hoehe] der ruhenden Schublade
    const lage = (page, sel, rechts) => expect.poll(async () => {
      const b = await page.locator(sel).boundingBox();
      return b && [Math.round(rechts ? b.x + b.width : b.x), Math.round(b.y), Math.round(b.height)];
    });

    test("oben stehen nur Icon, Suche und Avatar", async ({ page }) => {
      for (const sel of [ICON, "#app-search", AVATAR]) await expect(page.locator(sel)).toBeVisible();
      for (const sel of [MENUE, PROFIL, "#page-toggle", PANEL]) await expect(page.locator(sel)).toBeHidden();
      await expect(page.locator(`${ICON} span`)).toBeVisible({ visible: width >= 768 });
    });

    test("links: das Icon oeffnet es, eine Wahl schaltet um und schliesst es", async ({ page }) => {
      await page.click(ICON);
      await lage(page, MENUE).toEqual([0, 0, height]);
      await expect(page.locator(ICON)).toHaveAttribute("aria-expanded", "true");
      await page.click(`${MENUE} .relay-seitenmenue-titel`); // daneben getippt: bleibt offen
      await expect(page.locator(MENUE)).toBeVisible();
      await page.click("#board-toggle");
      await expect(page.locator("#board")).toBeVisible();
      await expect(page.locator(MENUE)).toBeHidden();

      await page.click(ICON);
      await page.click(`${MENUE} .note-new`);
      await expect(page.locator("#dlg-note")).toBeVisible();
      await expect(page.locator(MENUE)).toBeHidden();
    });

    test("rechts: der Avatar oeffnet das Profil, ein Eintrag schliesst es", async ({ page }) => {
      await page.click(AVATAR);
      await lage(page, PROFIL, true).toEqual([width, 0, height]);
      await page.click('[data-dialog="dlg-account"]');
      await expect(page.locator("#dlg-account")).toBeVisible();
      await expect(page.locator(PROFIL)).toBeHidden();
    });

    for (const [seite, sel, knopf, kreuz, daneben] of [
      ["links", MENUE, ICON, "#seitenmenue-zu", width - 15],
      ["rechts", PROFIL, AVATAR, "#profil-zu", 15],
    ]) {
      test(`${seite}: Escape, Klick daneben und das Kreuz schliessen`, async ({ page }) => {
        const wege = [
          () => page.keyboard.press("Escape"),
          () => page.mouse.click(daneben, 500),
          () => page.click(kreuz),
        ];
        for (const schliessen of wege) {
          await page.click(knopf);
          await expect(page.locator(sel)).toBeVisible();
          await schliessen();
          await expect(page.locator(sel)).toBeHidden();
          await expect(page.locator(knopf)).toBeFocused();
        }
      });
    }
  });
}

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
