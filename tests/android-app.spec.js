// circle fuer Android (backend/routes/androidapp.js): der Menuepunkt erscheint
// nur auf Android, liefert die APK und vergleicht die gemeldete Version.
const { execFileSync } = require("child_process");
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, login, logout, createUser } = require("./helpers/relay");
const { CONTAINER, EXTERNAL } = require("./test-env");

const PUNKT = "#profil-android-app";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const imContainer = (sh) => execFileSync("docker", ["exec", CONTAINER, "sh", "-c", sh]);

test.describe("Android-App im Profilmenue", () => {
  test.skip(EXTERNAL, "legt eine APK in den Wegwerf-Container");

  test.beforeAll(() => {
    imContainer(`mkdir -p /data/state/app && cd /data/state/app && echo apk > circle.apk
      echo '{"elements":[{"versionCode":2,"versionName":"0.2.0"}]}' > output-metadata.json`);
  });
  test.afterAll(() => { imContainer("rm -rf /data/state/app"); });

  test("am Rechner kein Menuepunkt", async ({ page }) => {
    await loginAsAdmin(page);
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    await expect(page.locator(PUNKT)).toHaveCount(0);
  });

  test("ohne Anmeldung keine APK", async ({ request }) => {
    const r = await request.get("/app/circle.apk", { maxRedirects: 0 });
    expect(r.status()).toBe(302);
    expect(r.headers().location).toContain("/login?next=");
  });

  test.describe("auf Android", () => {
    test.use({ userAgent: ANDROID });

    test("Download, dann Update verfuegbar, dann aktuell", async ({ page, browser, baseURL }) => {
      await loginAsAdmin(page);
      await expect(page.locator(PUNKT)).toHaveCount(0); // Admins haben keinen Chat
      const u = await createUser(page);
      await logout(page);
      await login(page, u.username, u.password);
      await expect(page.locator(PUNKT)).toContainText("0.2.0");
      await expect(page.locator(".profil-app-neu")).toHaveCount(0);

      const apk = await page.request.get("/app/circle.apk");
      expect(apk.headers()["content-type"]).toBe("application/vnd.android.package-archive");
      expect(apk.headers()["content-disposition"]).toContain("circle-0.2.0.apk");

      // Die App hat ihre eigene Sitzung
      const app = await browser.newContext({ baseURL, extraHTTPHeaders: { "X-Relay-Zone": "lan" } });
      const appSeite = await app.newPage();
      await login(appSeite, u.username, u.password);
      const melde = (v) => app.request.get("/app/version", { headers: { "X-Circle-App": v, "X-Relay-Zone": "lan" } });

      expect(await (await melde("1 0.1.0")).json()).toEqual({ code: 2, name: "0.2.0" });
      await page.reload();
      await expect(page.locator(".profil-app-neu")).toContainText("0.1.0 → 0.2.0");

      await melde("2 0.2.0");
      await page.reload();
      await expect(page.locator(".profil-app-neu")).toHaveCount(0);
      await expect(page.locator(PUNKT)).toContainText("0.2.0");

      // Abgemeldete App: die Angabe ist weg
      await appSeite.goto("/logout");
      await app.close();
      await page.reload();
      await expect(page.locator(PUNKT)).toContainText("Version 0.2.0");
    });
  });
});
