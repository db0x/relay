// Relay unter einem Unterpfad (BASE_PATH), wie auf dem Server hinter nginx
// (/isengard).
//
// Die uebrige Suite laeuft OHNE BASE_PATH — und genau dort faellt ein
// Frontend-Fehler beim Praefix nicht auf: "/theme" und "/isengard/theme" sind
// lokal dasselbe. So geschehen mit 0.20.0: base.js las das Praefix aus
// "a.brand", der neue Kopf hat aber "navbar-brand". BASE_URL war still leer,
// auf dem Server gingen Theme-Wechsel, Chat ("offline") und die eingebettete
// Dokument-Ansicht ins Leere, lokal war alles gruen.
//
// Darum startet diese Datei ein ZWEITES Backend aus demselben Image
// (global-setup.js hat es gebaut), diesmal mit BASE_PATH, auf eigenem Port.
// Ohne DocumentServer, ohne circle — geprueft wird nur, ob Relays Frontend
// das Praefix ueberall mitnimmt. CIRCLE_SECRET ist trotzdem gesetzt, damit
// der Chat-Code laeuft und seine Adressen (HTTP + WebSocket) mitgeprueft
// werden; dass circle selbst nicht antwortet, ist hier egal.
const { execFileSync } = require("child_process");
const { test, expect } = require("@playwright/test");
const { ADMIN, uniqueName, waitAppReady, uploadFile, fileRow, createUser, oeffneMenue } = require("./helpers/relay");
const {
  IMAGE, EXTERNAL, CIRCLE_SECRET, BASEPATH_CONTAINER, BASEPATH_PORT,
} = require("./test-env");

const PRAEFIX = "/isengard";
const URSPRUNG = `http://localhost:${BASEPATH_PORT}`;
const WURZEL = URSPRUNG + PRAEFIX;

function docker(args) {
  return execFileSync("docker", args, { stdio: "pipe", encoding: "utf8" });
}

async function warteAufLogin(timeoutMs = 60000) {
  const ende = Date.now() + timeoutMs;
  let fehler;
  while (Date.now() < ende) {
    try {
      const r = await fetch(`${WURZEL}/login`);
      if (r.ok) return;
      fehler = new Error(`HTTP ${r.status}`);
    } catch (e) { fehler = e; }
    await new Promise((r) => setTimeout(r, 300));
  }
  let log = "";
  try { log = docker(["logs", BASEPATH_CONTAINER]); } catch (_) { /* egal */ }
  throw new Error(`Backend unter ${WURZEL} nicht erreichbar: ${fehler}\n${log}`);
}

// Die Helfer in helpers/relay.js rufen "/login" mit fuehrendem Schraegstrich
// auf — das wirft das Praefix aus baseURL wieder weg. Hier also volle Adressen.
async function anmelden(page, name, passwort) {
  await page.goto(`${WURZEL}/login`);
  await page.fill("input[name=username]", name);
  await page.fill("input[name=password]", passwort);
  await Promise.all([page.waitForNavigation(), page.click("form button")]);
  await waitAppReady(page);
}

// Jede Anfrage an UNSEREN Server (HTTP und WebSocket) mitschreiben, die nicht
// unter dem Praefix liegt. Fremde Herkuenfte gibt es hier nicht.
function sammleAusreisser(page) {
  const raus = [];
  raus.sockets = 0; // wie viele WebSocket-Versuche (der Chat) es gab
  const pruefe = (adresse) => {
    const u = new URL(adresse);
    if (u.port !== String(BASEPATH_PORT)) return;
    if (u.pathname !== PRAEFIX && !u.pathname.startsWith(PRAEFIX + "/")) raus.push(u.pathname);
  };
  page.on("request", (r) => pruefe(r.url()));
  page.on("websocket", (ws) => { raus.sockets++; pruefe(ws.url()); });
  return raus;
}

test.describe("unter einem Unterpfad (BASE_PATH)", () => {
  test.skip(EXTERNAL, "braucht das von global-setup gebaute Image");

  test.beforeAll(async () => {
    test.setTimeout(90000);
    try { docker(["rm", "-f", "-v", BASEPATH_CONTAINER]); } catch (_) { /* war nicht da */ }
    docker([
      "run", "-d", "--name", BASEPATH_CONTAINER,
      "-p", `${BASEPATH_PORT}:5000`,
      "-e", `BASE_PATH=${PRAEFIX}`,
      "-e", `CIRCLE_SECRET=${CIRCLE_SECRET}`,
      "-e", "SERVER_HOST=localhost",
      "-e", "JWT_SECRET=e2e-dummy-secret-e2e-dummy-secret",
      "-e", "FILE_SECRET=e2e-dummy-secret-e2e-dummy-secret",
      "-e", "SESSION_SECRET=e2e-dummy-secret-e2e-dummy-secret",
      "-e", "ADMIN_PASSWORD=admin",
      "-e", "TRUST_PROXY=1",
      "-e", "ADMIN_LAN_ONLY=1",
      IMAGE,
    ]);
    await warteAufLogin();
  });

  test.afterAll(() => {
    if (process.env.RELAY_TEST_KEEP === "1") return;
    try { docker(["rm", "-f", "-v", BASEPATH_CONTAINER]); } catch (_) { /* egal */ }
  });

  test("das Praefix steht im Kopf und keine Anfrage verlaesst es", async ({ page }) => {
    // Ein normaler Nutzer: Admins haben keinen Chat
    await anmelden(page, ADMIN.username, ADMIN.password);
    const u = await createUser(page);
    await page.context().clearCookies();
    const raus = sammleAusreisser(page);
    await anmelden(page, u.username, u.password);
    await expect(page.locator('meta[name="relay-base"]')).toHaveAttribute("content", PRAEFIX);
    // durch die Ansichten, damit auch Board und Chat ihre Adressen benutzen
    for (const id of ["board", "chat", "page"]) {
      await oeffneMenue(page);
      await page.click(`.relay-nav [data-ansicht="${id}"]`);
      await expect(page.locator(`#${id}`)).toBeVisible();
    }
    // die Suche im Kopf fragt den Server
    const suche = page.waitForResponse((r) => r.url().includes("/search?"));
    await page.fill("#app-search", "e2e");
    await suche;
    await expect(page.locator("#app-search-out")).toBeVisible();
    // Kein "networkidle": der Chat versucht hier (ohne circle) immer wieder
    // zu verbinden, die Seite wird nie still. Es reicht, dass er es versucht
    // hat — dann ist auch seine Adresse oben mitgeprueft.
    await expect.poll(() => raus.sockets).toBeGreaterThan(0);
    expect([...raus]).toEqual([]);
  });

  test("der Theme-Wechsel erreicht den Server und ueberlebt das Neuladen", async ({ page }) => {
    await anmelden(page, ADMIN.username, ADMIN.password);
    const html = page.locator("html");
    await page.click("#notif-btn");
    const antwort = page.waitForResponse((r) => r.url().endsWith(`${PRAEFIX}/theme`));
    await page.click('[data-theme-wahl="dunkel"]');
    expect((await antwort).ok()).toBe(true);
    await page.reload();
    await waitAppReady(page);
    await expect(html).toHaveAttribute("data-bs-theme", "dark");
    // zurueck, damit die naechsten Tests hell anfangen
    await page.click("#notif-btn");
    const zurueck = page.waitForResponse((r) => r.url().endsWith(`${PRAEFIX}/theme`));
    await page.click('[data-theme-wahl="hell"]');
    expect((await zurueck).ok()).toBe(true);
  });

  test("ein Dokument oeffnet eingebettet, Relay bleibt stehen", async ({ page }) => {
    await anmelden(page, ADMIN.username, ADMIN.password);
    const name = `${uniqueName("unterpfad")}.docx`;
    await uploadFile(page, name);
    await waitAppReady(page);
    const vorher = page.url();
    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    expect(page.url()).toBe(vorher);
    // Pfad (ggf. mit Herkunft davor) MIT Praefix — nicht bloss ".../edit/..."
    await expect(page.locator("#editor-win-frame")).toHaveAttribute(
      "src", new RegExp(`^(${URSPRUNG})?${PRAEFIX}/edit/admin/${name}$`));
  });
});
