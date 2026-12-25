// Der Messenger circle hinter Relay.
//
// circle laeuft als eigener Container (global-setup.js startet ihn neben dem
// Backend) und ist nur ueber Relays Proxy unter /circle/ erreichbar
// (backend/circle.js). Relay ist die Identitaet: wer in Relay angemeldet ist,
// ist es auch in circle; die Nachrichten verschluesselt der Browser mit einem
// Schluessel, der am Relay-Passwort haengt.
//
// Die Oberflaeche ist Relays eigene (backend/public/js/chat/*); circle ist nur
// noch Server. Geprueft wird, was UNS gehoert: der Zugang (nur mit
// Relay-Sitzung, keine fremden Kopfzeilen, keine fremde Herkunft fuer den
// WebSocket), das Chat-Fenster mit Zaehler und "gelesen erst beim Hinsehen",
// und dass ein Passwortwechsel und das Abmelden den Schluessel richtig
// behandeln.
// circles eigene Logik testet circle selbst (circle/test, im Image).
const http = require("http");
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, waitAppReady, desktopAufraeumen, zeigeAnsicht,
} = require("./helpers/relay");
const { BASE_URL, EXTERNAL } = require("./test-env");

test.skip(EXTERNAL, "braucht den circle-Container aus global-setup.js");

// Entsperren: beim ersten Mal entsteht der Schluessel, danach wird er geoeffnet.
async function entsperren(page, passwort) {
  await page.locator("#chat-unlock:not([hidden])").waitFor();
  await page.fill("#chat-unlock-pw", passwort);
  await page.click("#chat-unlock-go");
  await page.locator("#chat-unlock[hidden]").waitFor({ state: "attached", timeout: 20000 });
}

// Angemeldet in einem eigenen Browser-Kontext, Chat-Ansicht offen und entsperrt
async function neuerKontext(browser, user) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, user.username, user.password);
  await waitAppReady(page);
  await chatAuf(page);
  await entsperren(page, user.password);
  return { ctx, page };
}

// Zwei frische Nutzer — jeder Test seine eigenen, damit kein Verlauf und
// kein Schluessel aus einem anderen Test mitspielt.
async function zweiNutzer(page) {
  await loginAsAdmin(page);
  const anna = await createUser(page);
  const ben = await createUser(page);
  await logout(page);
  return { anna, ben };
}

// In die Ansicht "Chat" wechseln (Relay startet immer in den Dateien)
async function chatAuf(page) {
  if (!(await page.locator("#chat").isVisible())) await zeigeAnsicht(page, "chat");
  await expect(page.locator("#chat")).toBeVisible();
}

// Neuer Chat zu zweit mit `mit` (Anzeigename)
async function neuerChat(page, mit) {
  await page.click("#chat-new");
  await page.locator("#dlg-chat .chat-pick-row", { hasText: mit }).click();
  await page.click("#dlg-chat button[type=submit]");
  await expect(page.locator("#chat-title-name")).toHaveText(mit);
}

async function schreiben(page, text) {
  await page.fill("#chat-input", text);
  await page.click("#chat-send");
  await expect(page.locator(".chat-msg-mine .chat-text", { hasText: text })).toBeVisible();
}

function zaehler(page) {
  return page.locator("#chat-toggle .view-badge");
}

test.describe("circle: Zugang", () => {
  test("ohne Relay-Sitzung kein Messenger", async ({ request }) => {
    const seite = await request.get("/circle/", {
      headers: { Accept: "text/html" }, maxRedirects: 0,
    });
    expect(seite.status()).toBe(302);
    expect(seite.headers()["location"]).toContain("/login?next=");
    expect((await request.get("/circle/api/auth/me")).status()).toBe(401);
  });

  test("fremde X-Circle-Kopfzeilen machen niemanden zu jemand anderem", async ({ page }) => {
    await loginAsAdmin(page);
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    const res = await page.request.get("/circle/api/auth/me", {
      headers: { "X-Circle-User": "admin", "X-Circle-Secret": "geraten" },
    });
    expect(res.status()).toBe(200);
    const ich = await res.json();
    expect(ich.display).toBe(u.display);
    expect(ich.handle).toMatch(/^[2-9A-HJ-NP-Z]{6}$/);
  });

  test("der WebSocket nimmt keine fremde Herkunft an", async ({ page }) => {
    await loginAsAdmin(page);
    const cookie = (await page.context().cookies())
      .map((c) => `${c.name}=${c.value}`).join("; ");
    const versuch = (origin) => new Promise((resolve, reject) => {
      const url = new URL("/circle/", BASE_URL); // circle nimmt den WebSocket auf seiner Wurzel an
      const req = http.request(url, {
        headers: {
          Connection: "Upgrade", Upgrade: "websocket", Origin: origin, Cookie: cookie,
          // Der Admin darf nur aus dem LAN (ADMIN_LAN_ONLY, global-setup.js);
          // Playwright schickt die Zone von selbst, die rohe Anfrage hier nicht.
          "X-Relay-Zone": "lan",
          "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
        },
      });
      req.on("upgrade", (res, socket) => { socket.destroy(); resolve(res.statusCode); });
      req.on("response", (res) => { res.resume(); resolve(res.statusCode); });
      req.on("error", reject);
      req.end();
    });
    expect(await versuch("http://boese.example")).toBe(403);
    expect(await versuch(new URL(BASE_URL).origin)).toBe(101);
  });
});

test.describe("circle: Chat-Ansicht", () => {
  test("Admins sind im Chat nicht zu sehen und haben selbst keinen", async ({ browser, page }) => {
    const { anna, ben } = await zweiNutzer(page);
    await loginAsAdmin(page);
    await expect(page.locator("#chat-toggle")).toHaveCount(0);
    await expect(page.locator("#chat")).toHaveCount(0);
    const { ctx, page: A } = await neuerKontext(browser, anna);
    await A.click("#chat-new");
    await expect(A.locator("#dlg-chat .chat-pick-row", { hasText: ben.display })).toBeVisible();
    await expect(A.locator("#dlg-chat .chat-pick-row", { hasText: /admin/i })).toHaveCount(0);
    await ctx.close();
  });

  test("zwei Nutzer schreiben sich — Zaehler am Knopf, Haken, gelesen erst beim Hinsehen",
    async ({ browser, page }) => {
      const { anna, ben } = await zweiNutzer(page);

      const A = await neuerKontext(browser, anna);
      const B = await neuerKontext(browser, ben);

      // Anna beginnt das Gespraech, Ben liest es entschluesselt
      await neuerChat(A.page, ben.display);
      await schreiben(A.page, "Hallo Ben");
      await B.page.locator(".chat-row").first().click();
      await expect(B.page.locator(".chat-msg-theirs .chat-text")).toHaveText("Hallo Ben");
      await expect(A.page.locator(".chat-msg-mine .chat-haken-read")).toHaveCount(1);

      // Anna wechselt in die Dateien; Bens Antwort darf NICHT als gelesen gelten
      await zeigeAnsicht(A.page, "page");
      await expect(A.page.locator("#chat")).toBeHidden();
      await schreiben(B.page, "Hallo Anna");
      await expect(zaehler(A.page)).toHaveText("1");
      await A.page.waitForTimeout(1500);
      await expect(zaehler(A.page), "ungesehen bleibt es ungelesen").toHaveText("1");
      // angekommen (zwei Haken), aber nicht gelesen (nicht gruen)
      await expect(B.page.locator(".chat-msg-mine .chat-haken-got")).toHaveCount(1);
      await expect(B.page.locator(".chat-msg-mine .chat-haken-read")).toHaveCount(0);

      // zurueck in den Chat = hinsehen
      await zeigeAnsicht(A.page, "chat");
      await expect(A.page.locator(".chat-msg-theirs .chat-text").last()).toHaveText("Hallo Anna");
      await expect(zaehler(A.page)).toHaveAttribute("hidden", "");
      await expect(B.page.locator(".chat-msg-mine .chat-haken-read")).toHaveCount(1);

      // Beide sehen denselben Sicherheitscode
      const code = async (p) => {
        await p.click("#chat-title");
        const el = p.locator("#dlg-chat .chat-safety");
        await expect(el).toHaveText(/\d{4} \d{4} \d{4}/);
        const t = await el.textContent();
        await p.keyboard.press("Escape");
        return t;
      };
      expect(await code(A.page)).toBe(await code(B.page));

      await A.ctx.close(); await B.ctx.close();
    });

  test("schmales Fenster zeigt Liste ODER Gespraech", async ({ browser, page }) => {
    const { anna, ben } = await zweiNutzer(page);
    const A = await neuerKontext(browser, anna);
    await neuerChat(A.page, ben.display);
    await schreiben(A.page, "auf dem Telefon");
    await A.ctx.close();

    const ctx = await browser.newContext({ viewport: { width: 390, height: 780 } });
    const tel = await ctx.newPage();
    await login(tel, anna.username, anna.password);
    await waitAppReady(tel);
    await chatAuf(tel);
    await entsperren(tel, anna.password);
    await expect(tel.locator(".chat-side")).toBeVisible();
    await expect(tel.locator(".chat-main")).toBeHidden();
    await tel.locator(".chat-row").first().click();
    await expect(tel.locator(".chat-main")).toBeVisible();
    await expect(tel.locator(".chat-side")).toBeHidden();
    await expect(tel.locator(".chat-msg-mine .chat-text")).toHaveText("auf dem Telefon");
    await tel.click("#chat-back");
    await expect(tel.locator(".chat-side")).toBeVisible();
    await ctx.close();
  });

  test("Passwortwechsel nimmt den Schluessel mit — der Verlauf bleibt lesbar",
    async ({ browser, page }) => {
      const { anna, ben } = await zweiNutzer(page);

      const B = await neuerKontext(browser, ben);
      const A = await neuerKontext(browser, anna);
      await neuerChat(A.page, ben.display);
      await schreiben(A.page, "vor dem Wechsel");

      // Wechsel im Konto-Dialog. js/account/circle-key.js packt den Schluessel
      // im Browser um, Relay reicht ihn an circle weiter.
      const vorher = await (await A.page.request.get("/circle/api/auth/key")).json();
      await desktopAufraeumen(A.page);
      const neu = "Neues-Passwort-Chat-7";
      // Ueber requestSubmit statt Klicks: der Abschnitt im Dialog ist
      // eingeklappt; entscheidend ist das submit-Ereignis, an dem der Haken haengt.
      await Promise.all([
        A.page.waitForNavigation(),
        A.page.evaluate(([alt, pw]) => {
          const f = document.getElementById("pw-form");
          f.old.value = alt; f.new1.value = pw; f.new2.value = pw;
          f.requestSubmit();
        }, [anna.password, neu]),
      ]);
      const nachher = await (await A.page.request.get("/circle/api/auth/key")).json();
      expect(nachher.e2e.pub, "derselbe Schluessel").toBe(vorher.e2e.pub);
      expect(nachher.e2e.salt, "neu verpackt").not.toBe(vorher.e2e.salt);

      // Neues Geraet: das NEUE Passwort oeffnet den alten Verlauf
      const A2 = await neuerKontext(browser, { ...anna, password: neu });
      await A2.page.locator(".chat-row").first().click();
      await expect(A2.page.locator(".chat-msg-mine .chat-text")).toHaveText("vor dem Wechsel");

      await A.ctx.close(); await A2.ctx.close(); await B.ctx.close();
    });

  test("Abmelden in Relay nimmt Schluessel und Service Worker vom Geraet",
    async ({ browser, page }) => {
      const { anna } = await zweiNutzer(page);
      const A = await neuerKontext(browser, anna);
      const rest = () => A.page.evaluate(async () => ({
        dbs: (await indexedDB.databases()).map((d) => d.name),
        sw: (await navigator.serviceWorker.getRegistrations()).length,
      }));
      await expect.poll(async () => (await rest()).sw).toBe(1);
      expect((await rest()).dbs).toContain("circle-e2e");

      await A.page.goto("/logout");
      await expect(A.page).toHaveURL(/\/login\?bye=1$/);
      await expect.poll(async () => (await rest()).dbs).not.toContain("circle-e2e");
      await expect.poll(async () => (await rest()).sw).toBe(0);
      await A.ctx.close();
    });
});
