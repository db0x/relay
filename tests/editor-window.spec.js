// Dokumente oeffnen, ohne Relay zu verlassen.
//
// Ein Klick auf einen Dateinamen ist keine Vollbild-Navigation: die Editor-
// Seite /edit/... laeuft in einem iframe in der Ansicht "Dokument" zwischen
// Kopf- und Fusszeile (js/files/editor-view.js). Kopfleiste, Chat und
// Benachrichtigungen bleiben dabei stehen; ein Knopf "Dokument" in der
// Kopfleiste holt es zurueck, solange es offen ist.
//
// WICHTIG fuer diese Suite: Euro-Office selbst ist hier NICHT erreichbar — der
// Wegwerf-Container laeuft ohne DocumentServer. Die Tests pruefen deshalb
// genau das, was UNS gehoert: dass die Ansicht aufgeht, die Seite bleibt, der
// iframe auf die richtige Adresse zeigt, das Schliessen speichern laesst und
// die Berechtigung stimmt. Ob der Editor darin hochkommt, ist Sache des
// DocumentServers und wird von Hand im echten Stack geprueft.
const { execFileSync } = require("child_process");
const { test, expect } = require("@playwright/test");
const {
  ADMIN, login, logout, loginAsAdmin, createUser, uniqueName, waitAppReady, uploadFile, fileRow,
  openMenuDialog, createNote, openNote, oeffneMenue, zeigeAnsicht,
} = require("./helpers/relay");
const { BASE_URL, CONTAINER, EXTERNAL } = require("./test-env");

// Eine Datei anlegen und in der Dokument-Ansicht oeffnen. Rueckgabe: ihr Name.
async function oeffneDokument(page) {
  const name = `${uniqueName("dok")}.docx`;
  await uploadFile(page, name);
  await waitAppReady(page);
  await fileRow(page, name).locator("a.fname").click();
  await expect(page.locator("#editor-win")).toBeVisible();
  return name;
}

// Die Voltage-Bruecke nachstellen, BEVOR ein Skript der Seite laeuft — genau so
// steht sie in der echten App bereit (additionalArguments erreichen den Preload
// vor dem ersten Skript). `antwort` ist, was die Runtime melden wuerde.
async function stelleVoltageNach(page, antwort) {
  await page.addInitScript((ok) => {
    window.__voltageAufrufe = [];
    window.voltage = {
      runtime: "relay",
      openDocumentWindow: function (url) {
        window.__voltageAufrufe.push(url);
        return Promise.resolve(ok);
      },
    };
  }, antwort);
}

test.describe("PDFs in der Voltage-Runtime", () => {
  // In der App gibt es einen echten Fenstermanager. Ein PDF gehoert dann in ein
  // echtes Fenster (eine zweite Instanz des AppImage), nicht in die
  // Dokument-Ansicht von Relay. Im Browser aendert sich nichts.
  test("ein PDF geht an die Runtime statt in die Dokument-Ansicht", async ({ page }) => {
    await stelleVoltageNach(page, true);
    await loginAsAdmin(page);
    const name = `${uniqueName("schau")}.pdf`;
    await uploadFile(page, name);
    await waitAppReady(page);

    await fileRow(page, name).locator("a.fname").click();

    // Die Runtime hat die Adresse bekommen ...
    await expect.poll(() => page.evaluate(() => window.__voltageAufrufe)).toEqual([
      `${BASE_URL}/edit/${ADMIN.username}/${name}`,
    ]);
    // ... und die Dokument-Ansicht ist NICHT aufgegangen
    await expect(page.locator("#editor-win")).toBeHidden();
    await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");
    expect(page.url()).not.toContain("/edit/");
  });

  test("ein PDF aus der Bibliothek geht genauso auf wie ein eigenes", async ({ page }) => {
    test.skip(EXTERNAL, "legt die Bibliothek im eigenen Container an");
    await stelleVoltageNach(page, true);
    await loginAsAdmin(page);
    const user = await createUser(page);
    await logout(page);
    const ordner = uniqueName("Heft");
    execFileSync("docker", ["exec", CONTAINER, "sh", "-c",
      `mkdir -p /data/library/${ordner} && echo x > "/data/library/${ordner}/Über uns.pdf" && node -e '`
      + `require("/app/library").setGrants("${user.username}", [{ folder: "${ordner}", label: "" }])'`]);
    await login(page, user.username, user.password);
    await page.goto(`/?p=lib:${ordner}`);
    await waitAppReady(page);
    await fileRow(page, "Über uns.pdf").locator("a.fname").click();

    // Voltage nimmt nur Adressen unter /edit/ an (mayOpenDocumentWindow)
    const pfad = `${ordner}/${encodeURIComponent("Über uns.pdf")}`;
    await expect.poll(() => page.evaluate(() => window.__voltageAufrufe)).toEqual([`${BASE_URL}/edit/~lib/${pfad}`]);
    await expect(page.locator("#editor-win")).toBeHidden();
    // neue und fruehere Adresse zeigen das Dokument, ohne Recht keine von beiden
    for (const weg of ["edit/~lib", "lib/edit"]) {
      const r = await page.request.get(`/${weg}/${pfad}`);
      expect(r.status(), weg).toBe(200);
      expect(await r.text(), weg).toContain('"mode":"view"');
      expect((await page.request.get(`/${weg}/Fremd/x.pdf`)).status(), weg).toBe(404);
    }
  });

  test("auch ein bearbeitbares Dokument wird der Runtime angeboten", async ({ page }) => {
    // Nicht nur PDFs: welche Dateiarten ein eigenes Fenster bekommen, steht in
    // der Runtime (dort ist je Art eine Anwendung hinterlegt), nicht hier. Relay
    // bietet alles an, was der DocumentServer oeffnet, und richtet sich nach der
    // Antwort. Es bleibt dabei bei EINEM offenen Dokument — entweder dort oder
    // hier, nie beides.
    await stelleVoltageNach(page, true);
    await loginAsAdmin(page);
    const name = `${uniqueName("brief")}.docx`;
    await uploadFile(page, name);
    await waitAppReady(page);

    await fileRow(page, name).locator("a.fname").click();

    await expect.poll(() => page.evaluate(() => window.__voltageAufrufe)).toEqual([
      `${BASE_URL}/edit/${ADMIN.username}/${name}`,
    ]);
    await expect(page.locator("#editor-win")).toBeHidden();
  });

  test("ohne Zuordnung fuer diese Dateiart bleibt es in der Dokument-Ansicht",
    async ({ page }) => {
      // Der Normalfall einer unkonfigurierten App: die Runtime kennt fuer diese
      // Art keine Anwendung und antwortet "nein". Dann verhaelt sich relay wie
      // im Browser — Dokumente herausreichen ist eine bewusste Einstellung.
      await stelleVoltageNach(page, false);
      await loginAsAdmin(page);
      const name = `${uniqueName("tabelle")}.xlsx`;
      await uploadFile(page, name);
      await waitAppReady(page);

      await fileRow(page, name).locator("a.fname").click();

      await expect(page.locator("#editor-win")).toBeVisible();
      expect((await page.evaluate(() => window.__voltageAufrufe)).length).toBe(1);
    });

  test("meldet die Runtime, dass sie nichts starten konnte, oeffnet es doch in Relay",
    async ({ page }) => {
      // Entwicklungsstart ohne AppImage: openDocumentWindow antwortet false. Ein
      // Klick darf dann nicht ins Leere laufen.
      await stelleVoltageNach(page, false);
      await loginAsAdmin(page);
      const name = `${uniqueName("fallback")}.pdf`;
      await uploadFile(page, name);
      await waitAppReady(page);

      await fileRow(page, name).locator("a.fname").click();

      await expect(page.locator("#editor-win")).toBeVisible();
      expect((await page.evaluate(() => window.__voltageAufrufe)).length).toBe(1);
    });

  test("ohne Runtime bleibt alles beim Alten", async ({ page }) => {
    // Derselbe Klick im normalen Browser: kein window.voltage, Dokument-Ansicht
    // wie immer.
    await loginAsAdmin(page);
    const name = `${uniqueName("browser")}.pdf`;
    await uploadFile(page, name);
    await waitAppReady(page);

    expect(await page.evaluate(() => typeof window.voltage)).toBe("undefined");
    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
  });
});

// Notiz als PDF (Knopf im Notizdialog): die Adresse endet auf .md.pdf, damit
// Relays Weiche und Voltages Zuordnung (beide nach der Endung) sie als PDF
// erkennen. Frueher endete sie auf .md — in Voltage ging sie dann mit "in
// neuem Tab" per window.open in ein neues Electron-Fenster statt an die PDF-App.
test.describe("Notiz als PDF", () => {
  async function notizOeffnen(page) {
    await loginAsAdmin(page);
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    await waitAppReady(page);
    const titel = uniqueName("Export");
    await createNote(page, titel);
    await openNote(page, titel);
    await expect(page.locator("#note-pdf")).toBeVisible();
    return u;
  }

  test("in Voltage geht der Export an die Runtime — auch mit „in neuem Tab“", async ({ page, context }) => {
    await stelleVoltageNach(page, true);
    const u = await notizOeffnen(page);
    await page.locator("#dlg-note .dialog-x").click();
    await page.evaluate(() => { document.documentElement.dataset.docTab = "1"; });
    const tabs = [];
    context.on("page", (p) => tabs.push(p));
    const titel = await page.locator(".note-open:visible").first().getAttribute("data-label");
    await openNote(page, titel);
    await page.click("#note-pdf");

    await expect.poll(() => page.evaluate(() => window.__voltageAufrufe.length)).toBe(1);
    const url = (await page.evaluate(() => window.__voltageAufrufe))[0];
    expect(url.startsWith(`${BASE_URL}/edit/notepdf/${u.username}/`)).toBe(true);
    expect(url).toMatch(/\.md\.pdf$/);
    // kein neues Fenster, keine eingebettete Ansicht
    expect(tabs).toHaveLength(0);
    await expect(page.locator("#editor-win")).toBeHidden();
  });

  test("der Server nimmt die Adresse mit und ohne .pdf an", async ({ page }) => {
    const u = await notizOeffnen(page);
    const rel = await page.locator(".note-open:visible").first().getAttribute("data-rel");
    const pfad = `/edit/notepdf/${u.username}/${rel.split("/").map(encodeURIComponent).join("/")}`;
    // Ohne DocumentServer scheitert die Umwandlung — aber nicht am Pfad (404)
    expect((await page.request.get(pfad + ".pdf", { maxRedirects: 0 })).status()).not.toBe(404);
    expect((await page.request.get(pfad, { maxRedirects: 0 })).status()).not.toBe(404);
    expect((await page.request.get(pfad + "x.pdf", { maxRedirects: 0 })).status()).toBe(404);
  });
});

test.describe("Dokument-Ansicht", () => {
  test("ein Klick auf das Dokument oeffnet die Ansicht statt die Seite zu wechseln",
    async ({ page }) => {
      await loginAsAdmin(page);
      const name = `${uniqueName("win")}.docx`;
      await uploadFile(page, name);
      await waitAppReady(page);

      // Ohne Dokument ist die Ansicht nicht zu sehen und ihr Knopf weg —
      // es gaebe nichts zurueckzuholen.
      await expect(page.locator("#editor-win")).toBeHidden();
      await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");

      const vorher = page.url();
      await fileRow(page, name).locator("a.fname").click();

      await expect(page.locator("#editor-win")).toBeVisible();
      // Der eigentliche Punkt: die Anwendung steht noch (die Dateien sind nur
      // eine andere Ansicht, nicht weg)
      expect(page.url()).toBe(vorher);
      await expect(page.locator("table.files")).toBeAttached();
      await expect(page.locator("#page")).toBeHidden();
      await expect(page.locator("#editor-win-title")).toHaveText(name);
      // Jetzt gibt es etwas zurueckzuholen
      await expect(page.locator("#editor-toggle")).not.toHaveAttribute("hidden");
      // Der iframe zeigt auf die unveraenderte Editor-Seite
      await expect(page.locator("#editor-win-frame"))
        .toHaveAttribute("src", new RegExp(`/edit/${ADMIN.username}/${name}$`));
      // ... und der Notausgang "eigener Tab" auf dieselbe Adresse
      await expect(page.locator("#editor-win-newtab"))
        .toHaveAttribute("href", new RegExp(`/edit/${ADMIN.username}/${name}$`));
    });

  test("der Umschalter traegt Symbol und Namen des Dokuments", async ({ page }) => {
    // Er steht fuer DAS DOKUMENT, nicht fuer die Anwendung — ein PDF soll wie
    // ein PDF aussehen. Dieselbe Zuordnung wie in der Dateiliste, ueber die
    // Route /fileicon/<endung> (mimeicons.js). Sobald es mehrere Dokumente
    // gibt, ist genau das der Unterschied zwischen den Eintraegen.
    await loginAsAdmin(page);
    const name = `${uniqueName("sym")}.pptx`;
    await uploadFile(page, name);
    await waitAppReady(page);

    const symbol = page.locator("#editor-toggle img");
    // vorher: das neutrale Anwendungssymbol
    await expect(symbol).toHaveAttribute("src", /euro-office\.svg$/);

    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    await expect(symbol).toHaveAttribute("src", /\/fileicon\/pptx$/);
    await expect(page.locator("#editor-toggle")).toHaveAttribute("title", name);
    await expect(page.locator("#editor-toggle-text")).toHaveText(name);
    // ... und es laedt auch wirklich
    await expect.poll(() => symbol.evaluate((i) => i.complete && i.naturalWidth > 0)).toBe(true);

    // nach dem Schliessen zurueck auf neutral, damit beim naechsten Oeffnen
    // nicht kurz das Symbol des VORIGEN Dokuments steht
    await page.click("#editor-win-close");
    await expect(page.locator("#editor-win")).toBeHidden();
    await expect(symbol).toHaveAttribute("src", /euro-office\.svg$/);
    await expect(page.locator("#page")).toBeVisible(); // zurueck in den Dateien
  });

  test("Schliessen laesst speichern und kappt die Editor-Sitzung", async ({ page }) => {
    // Reisst man den iframe einfach heraus, endet die Sitzung zum
    // DocumentServer abrupt und die letzten Aenderungen koennen verloren
    // gehen. Darum vorher forcesave — hier wird geprueft, DASS es passiert.
    await loginAsAdmin(page);
    await oeffneDokument(page);

    const gerufen = [];
    page.on("request", (r) => {
      if (r.url().includes("/forcesave/")) gerufen.push(r.method());
    });
    await page.click("#editor-win-close");

    await expect(page.locator("#editor-win")).toBeHidden();
    expect(gerufen).toContain("POST");
    // about:blank statt der Editor-Adresse: sonst liefe die Sitzung weiter
    await expect(page.locator("#editor-win-frame")).toHaveAttribute("src", "about:blank");
    // und der Umschalter verschwindet wieder
    await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");
  });

  test("eine andere Ansicht laesst das Dokument OFFEN, der Knopf holt es zurueck",
    async ({ page }) => {
      // Der Unterschied zum Schliessen: die Sitzung zum DocumentServer laeuft
      // weiter, der iframe behaelt seine Adresse. Nur so ist der Wechsel
      // billig genug, um ihn beilaeufig zu benutzen.
      await loginAsAdmin(page);
      const name = await oeffneDokument(page);

      const gerufen = [];
      page.on("request", (r) => { if (r.url().includes("/forcesave/")) gerufen.push(r.method()); });
      await zeigeAnsicht(page, "page");

      await expect(page.locator("#editor-win")).toBeHidden();
      await expect(page.locator("#page")).toBeVisible();
      expect(gerufen).toEqual([]);            // NICHT gespeichert — nichts endet
      await expect(page.locator("#editor-toggle")).not.toHaveAttribute("hidden");
      await expect(page.locator("#editor-win-frame"))
        .toHaveAttribute("src", new RegExp(`/edit/${ADMIN.username}/${name}$`));

      await zeigeAnsicht(page, "editor-win");
      await expect(page.locator("#editor-win")).toBeVisible();
    });

  test("„Eigener Tab“ schliesst die eingebettete Ansicht", async ({ page, context }) => {
    // Sonst waere das Dokument zweimal offen: im Tab und eingebettet. Der
    // Browser oeffnet den Tab selbst (Link mit target=_blank), danach
    // speichert die Einbettung und geht zurueck in die Dateien.
    await loginAsAdmin(page);
    const name = await oeffneDokument(page);
    const gerufen = [];
    page.on("request", (r) => { if (r.url().includes("/forcesave/")) gerufen.push(r.method()); });

    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      page.click("#editor-win-newtab"),
    ]);
    await expect(page.locator("#editor-win")).toBeHidden();
    await expect(page.locator("#page")).toBeVisible();
    await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");
    await expect(page.locator("#editor-win-frame")).toHaveAttribute("src", "about:blank");
    expect(gerufen).toContain("POST");
    await tab.waitForLoadState("domcontentloaded").catch(() => {});
    expect(tab.url()).toContain(`/edit/${ADMIN.username}/${name}`);
    await tab.close();
  });

  test("die Bedienelemente lassen sich vergroessern, die Stufe wird gemerkt",
    async ({ page }) => {
      // ?z=<stufe> reist zur Editor-Seite; die laedt Euro-Office mit groesseren
      // Leisten (routes/editor.js: bedienZoom). Gemerkt je Geraet.
      await loginAsAdmin(page);
      const name = await oeffneDokument(page);
      const wert = page.locator("#editor-zoom-wert");
      await expect(wert).toHaveText("100 %");
      await expect(page.locator("#editor-zoom-kleiner")).toBeDisabled();

      await page.click("#editor-zoom-groesser");
      await expect(wert).toHaveText("110 %");
      await expect(page.locator("#editor-win-frame"))
        .toHaveAttribute("src", new RegExp(`/edit/${ADMIN.username}/${name}\\?z=110$`));
      expect(await page.evaluate(() => localStorage.getItem("relay-editor-zoom"))).toBe("110");

      // zurueck auf 100 — dann ohne Marke
      await page.click("#editor-zoom-kleiner");
      await expect(wert).toHaveText("100 %");
      await expect(page.locator("#editor-win-frame"))
        .toHaveAttribute("src", new RegExp(`/edit/${ADMIN.username}/${name}$`));
    });

  test("Formate ohne Editor zeigen eine Dateiansicht mit Herunterladen", async ({ page }) => {
    // zip & Co.: statt "Not Found" eine schlichte Seite in derselben Ansicht.
    // Nichts zu speichern, also beim Schliessen auch kein forcesave.
    await loginAsAdmin(page);
    const name = `${uniqueName("archiv")}.zip`;
    await uploadFile(page, name, "PK-nicht-wirklich-zip");
    await waitAppReady(page);
    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    // keine Vergroesserung — die Seite hat keine Leisten
    await expect(page.locator("#editor-win .editor-zoom")).toBeHidden();

    const seite = page.frameLocator("#editor-win-frame");
    await expect(seite.locator(".datei-name")).toHaveText(name);
    await expect(seite.locator(".datei-knopf"))
      .toHaveAttribute("href", new RegExp(`/download/${ADMIN.username}/${name}$`));

    const gerufen = [];
    page.on("request", (r) => { if (r.url().includes("/forcesave/")) gerufen.push(r.method()); });
    await page.click("#editor-win-close");
    await expect(page.locator("#editor-win")).toBeHidden();
    expect(gerufen).toEqual([]);
  });

  test("ein neu angelegtes Dokument geht ebenfalls in der Ansicht auf", async ({ page }) => {
    // /create leitete frueher direkt auf die Editor-Vollseite um — genau der
    // Sprung aus der Anwendung, den wir loswerden wollten. Jetzt kommt die
    // Marke ?open= zurueck, die editor-view.js auswertet und wieder wegraeumt.
    await loginAsAdmin(page);
    await waitAppReady(page);
    const name = uniqueName("neu");
    await oeffneMenue(page);
    await page.click('#app-panel [data-create="docx"]');
    await expect(page.locator("#dlg-create")).toBeVisible();
    await page.fill("#dlg-create input[name=name]", name);
    await Promise.all([page.waitForNavigation(), page.click("#dlg-create .dialog-submit")]);
    await waitAppReady(page);

    await expect(page.locator("#editor-win")).toBeVisible();
    await expect(page.locator("#editor-win-frame"))
      .toHaveAttribute("src", new RegExp(`/edit/${ADMIN.username}/${name}\\.docx$`));
    // Die Marke darf nicht in der Adresse haengenbleiben, sonst ginge der
    // Editor bei jedem Zurueck erneut auf
    expect(page.url()).not.toContain("open=");
  });

  test("?neu= oeffnet den Anlegen-Dialog und legt ganzseitig los", async ({ page }) => {
    // Der Einstieg fuer eine Voltage-App, die genau einen Dateityp betreut und
    // OHNE Datei gestartet wurde: dort ist "neue Datei dieser Art" die einzige
    // sinnvolle Absicht. Sie landet danach NICHT in Relay mit der
    // Dokument-Ansicht darin, sondern ganzseitig im Editor.
    await loginAsAdmin(page);
    await page.goto("/?neu=xlsx");
    await waitAppReady(page);

    await expect(page.locator("#dlg-create")).toBeVisible();
    await expect(page.locator("#dlg-create-ext")).toHaveValue("xlsx");
    await expect(page.locator("#dlg-create-title")).toHaveText("Neue Tabelle");
    // Die Marke ist aus der Adresse genommen — ein Neuladen darf den Dialog
    // nicht erneut aufreissen.
    expect(page.url()).not.toContain("neu=");

    const name = uniqueName("frisch");
    await page.fill("#dlg-create input[name=name]", name);
    await Promise.all([page.waitForNavigation(), page.click("#dlg-create .dialog-submit")]);
    expect(page.url()).toMatch(new RegExp(`/edit/${ADMIN.username}/${name}\\.xlsx$`));
  });

  test("eine frisch angelegte Datei geht an dieselbe Stelle wie eine angeklickte",
    async ({ page }) => {
      // Nach dem Anlegen kommt ?open= zurueck. Das lief frueher an der Runtime
      // vorbei direkt in die Dokument-Ansicht — die neue Datei landete also
      // woanders als dieselbe Datei einen Klick spaeter. Eine Schleife kann
      // daraus nicht werden: ?open= entsteht nur im Redirect von /create, und
      // die Anwendung, die daraufhin startet, bekommt /edit/... ohne die Marke.
      await stelleVoltageNach(page, true);
      await loginAsAdmin(page);
      await waitAppReady(page);

      const name = uniqueName("frischdoc");
      await oeffneMenue(page);
      await page.click('#app-panel [data-create="docx"]');
      await page.fill("#dlg-create input[name=name]", name);
      await Promise.all([page.waitForNavigation(), page.click("#dlg-create .dialog-submit")]);
      await waitAppReady(page);

      // ABSOLUT, nicht nur "enthaelt /edit/...": die Runtime prueft die Adresse gegen
      // die Basis ihrer App und weist einen blossen Pfad ab. Genau daran scheiterte
      // die frisch angelegte Datei, waehrend ein Klick funktionierte — der eine
      // Aufrufer liefert a.href, der andere baute aus BASE_URL, und das ist ein Pfad.
      await expect.poll(() => page.evaluate(() => window.__voltageAufrufe)).toEqual([
        `${BASE_URL}/edit/${ADMIN.username}/${name}.docx`,
      ]);
      await expect(page.locator("#editor-win")).toBeHidden();
      expect(page.url()).not.toContain("open=");
    });

  test("ohne ?neu= bleibt es beim bisherigen Weg in die Liste", async ({ page }) => {
    // Im Browser aendert sich nichts: "+ Neu" legt an und oeffnet in der
    // Dokument-Ansicht, wie bisher.
    await loginAsAdmin(page);
    await waitAppReady(page);
    const name = uniqueName("normal");
    await oeffneMenue(page);
    await page.click('#app-panel [data-create="docx"]');
    await expect(page.locator("#dlg-create-ganzseitig")).toHaveValue("");
    await page.fill("#dlg-create input[name=name]", name);
    await Promise.all([page.waitForNavigation(), page.click("#dlg-create .dialog-submit")]);
    expect(page.url()).not.toContain("/edit/");
  });

  test("ein unbekanntes ?neu= tut gar nichts", async ({ page }) => {
    // Relay kann nur anlegen, wofuer es eine Vorlage hat (backend/blank/).
    // Ein PDF gehoert nicht dazu — der Dialog bleibt zu statt leer aufzugehen.
    await loginAsAdmin(page);
    await page.goto("/?neu=pdf");
    await waitAppReady(page);
    await expect(page.locator("#dlg-create")).toBeHidden();
  });

  test("ein Deep-Link ueberlebt die Anmeldung", async ({ page, browser }) => {
    // Beim ERSTEN Start steht die Anmeldung noch aus. Ging die Query dabei
    // verloren, landete man auf der Dateiliste statt im Anlegen-Dialog.
    const ctx = await browser.newContext();
    const frisch = await ctx.newPage();
    await frisch.goto("/?neu=docx");
    expect(frisch.url()).toContain("/login");
    expect(decodeURIComponent(frisch.url())).toContain("neu=docx");
    await ctx.close();
  });

  test("forcesave gilt nur fuer wen, der die Datei bearbeiten darf", async ({ page, browser }) => {
    // Ohne Pruefung koennte jeder Angemeldete das Speichern fremder Sitzungen
    // ausloesen. Die Route sagt nur, WER anfragt — ob der auch an DIESE Datei
    // darf, muss sie selbst nachsehen.
    await loginAsAdmin(page);
    const fremd = await createUser(page, { display: "Ohne Zugriff" });
    const name = `${uniqueName("geheim")}.docx`;
    await uploadFile(page, name);

    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await login(p, fremd.username, fremd.password);
    const status = await p.evaluate(async (u) => {
      const csrf = document.querySelector('meta[name="csrf-token"]').content;
      const r = await fetch(`/forcesave/${u.owner}/${u.name}`, {
        method: "POST", headers: { "X-CSRF-Token": csrf }, credentials: "same-origin",
      });
      return r.status;
    }, { owner: ADMIN.username, name });
    expect(status).toBe(403);
    await ctx.close();
  });

  test("Strg+Klick bleibt der Weg in einen eigenen Tab", async ({ page, context }) => {
    // Der Klick-Handler faengt NUR den einfachen Linksklick ab — wer bewusst
    // einen neuen Tab will, soll ihn bekommen.
    await loginAsAdmin(page);
    const name = `${uniqueName("tab")}.docx`;
    await uploadFile(page, name);
    await waitAppReady(page);

    // Beobachter GANZ am Ende der Kette: der Handler von relay haengt am
    // document, ein Lauscher am window laeuft danach und sieht deshalb, ob
    // jemand den Klick an sich genommen hat (preventDefault).
    await page.evaluate(() => {
      window.__strgKlick = null;
      window.addEventListener("click", (e) => {
        const a = e.target.closest && e.target.closest("a.fname");
        if (a) window.__strgKlick = { verhindert: e.defaultPrevented, ziel: a.href };
      });
    });

    await fileRow(page, name).locator("a.fname").click({ modifiers: ["ControlOrMeta"] });

    // Geprueft wird zuerst, was UNS gehoert: der Klick ist ungehindert beim
    // Browser angekommen, und zwar mit der Editor-Adresse als Ziel.
    const klick = await page.evaluate(() => window.__strgKlick);
    expect(klick, "der Klick hat den Beobachter erreicht").not.toBeNull();
    expect(klick.verhindert, "relay darf den Strg-Klick nicht abfangen").toBe(false);
    expect(klick.ziel).toContain(`/edit/${ADMIN.username}/${name}`);
    // ... und die Dokument-Ansicht ist NICHT aufgegangen
    await expect(page.locator("#editor-win")).toBeHidden();

    // HIER ENDEN DIE ZUSAGEN — bewusst. Ob der Browser aus dem freigegebenen
    // Klick einen Tab macht, wann er ihn oeffnet und ob er ihn ueberhaupt
    // navigiert, ist SEINE Sache. Unsere ist allein, ihn nicht abzufangen,
    // und das steht vollstaendig oben.
    //
    // Der Weg hierher ging ueber zwei Anlaeufe, die beide dasselbe falsch
    // machten: erst wurde auf die ADRESSE des neuen Tabs gewartet (blieb auf
    // dem CI-Runner auf "about:blank" stehen), dann nur noch auf seine
    // EXISTENZ — und auch die kam dort nicht binnen 10 s zustande
    // (`Expected: 2, Received: 1`). Beide Male war nichts an Relay kaputt:
    // samtliche Pruefungen davor waren gruen, es scheiterte jedes Mal an
    // Chromium auf einem geteilten Runner.
    //
    // Eine Zusage, die mal gilt und mal nicht, ist keine Zusage — sie macht
    // die Suite zum Wuerfelspiel und kostet mehr Vertrauen, als sie Deckung
    // bringt. Verloren geht dabei nichts: faenge Relay den Strg-Klick doch ab,
    // schluege `verhindert` an; ginge die Adresse verloren, `ziel`; oeffnete
    // Relay seine Dokument-Ansicht, der Test auf #editor-win; und verschluckte
    // es das Ereignis ganz, bliebe der Beobachter null.
    //
    // Aufgeraeumt wird trotzdem: wenn ein Tab aufgegangen IST, darf er nicht
    // in den naechsten Test hineinragen.
    for (const p of context.pages()) if (p !== page) await p.close();
  });

  test("Relay laesst sich nur von Relay selbst einbetten", async ({ page }) => {
    // Die Voraussetzung fuer die Dokument-Ansicht: frame-ancestors 'self'.
    // 'none' verbot auch das Einbetten durch uns selbst, '*' waere eine
    // offene Tuer fuer Clickjacking.
    await loginAsAdmin(page);
    const h = (await page.request.get(`${BASE_URL}/`)).headers();
    expect(h["content-security-policy"]).toContain("frame-ancestors 'self'");
    expect(h["x-frame-options"]).toBe("SAMEORIGIN");
  });
});

// Konto-Einstellung "Dokumente in neuem Tab" (Konto-Dialog, js/core/doktab.js).
// Ist sie an, geht alles, was Euro-Office oeffnet, in einem neuen Browser-Tab
// auf statt in der Ansicht "Dokument" — auch ein frisch angelegtes Dokument.
// Die Wahl haengt am KONTO: darum jeweils ein eigener Nutzer, damit der
// geteilte Admin nicht mit "an" in die uebrigen Tests laeuft.
test.describe("Dokumente in neuem Tab (Konto-Einstellung)", () => {
  async function eigenerNutzer(page) {
    await loginAsAdmin(page);
    const u = await createUser(page);
    await logout(page);
    await login(page, u.username, u.password);
    await waitAppReady(page);
    return u;
  }

  // Schalter im Konto-Dialog umlegen; er speichert sofort (POST /doc-tab).
  async function neuerTab(page, an) {
    await openMenuDialog(page, "dlg-account");
    const schalter = page.locator("#acc-doc-tab");
    if ((await schalter.isChecked()) !== an) {
      const antwort = page.waitForResponse((r) => r.url().endsWith("/doc-tab"));
      await page.click('label[for="acc-doc-tab"]');
      expect((await antwort).status()).toBe(204);
    }
    await expect(schalter).toBeChecked({ checked: an });
    await page.keyboard.press("Escape");
    await expect(page.locator("#dlg-account")).toBeHidden();
  }

  test("Vorgabe ist aus: der Schalter steht im Konto-Dialog, nicht im Profilmenue", async ({ page }) => {
    await eigenerNutzer(page);
    await expect(page.locator("html")).toHaveAttribute("data-doc-tab", "0");
    await page.click("#notif-btn");
    await expect(page.locator(".profil-abschnitt", { hasText: "Dokumente" })).toHaveCount(0);
    await page.click('[data-dialog="dlg-account"]');
    await expect(page.locator("#dlg-account")).toBeVisible();
    await expect(page.locator("#acc-doc-tab")).not.toBeChecked();
    await expect(page.locator("#acc-doc-tab-hinweis")).toBeVisible();
  });

  test("an: die Wahl ueberlebt das Neuladen, ein Klick oeffnet einen neuen Tab", async ({ page, context }) => {
    const u = await eigenerNutzer(page);
    const name = `${uniqueName("tab")}.docx`;
    await uploadFile(page, name);
    await neuerTab(page, true);
    await expect(page.locator("html")).toHaveAttribute("data-doc-tab", "1");

    // gespeichert, nicht nur umgemalt
    await page.reload();
    await waitAppReady(page);
    await expect(page.locator("html")).toHaveAttribute("data-doc-tab", "1");
    await expect(page.locator("#acc-doc-tab")).toBeChecked();

    const vorher = page.url();
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      fileRow(page, name).locator("a.fname").click(),
    ]);
    await tab.waitForLoadState("domcontentloaded");
    expect(new URL(tab.url()).pathname).toBe(`/edit/${u.username}/${name}`);
    // Relay bleibt, wo es war — keine eingebettete Ansicht daneben
    expect(page.url()).toBe(vorher);
    await expect(page.locator("#editor-win")).toBeHidden();
    await expect(page.locator("#editor-toggle")).toHaveAttribute("hidden", "");
    await tab.close();
  });

  test("an: ein neu angelegtes Dokument geht im neuen Tab auf, die Liste zeigt es", async ({ page, context }) => {
    const u = await eigenerNutzer(page);
    await neuerTab(page, true);
    const name = uniqueName("frisch");
    await oeffneMenue(page);
    await page.click('#app-panel [data-create="docx"]');
    await expect(page.locator("#dlg-create")).toBeVisible();
    await page.fill("#dlg-create-name", name);
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      page.click("#dlg-create .dialog-submit"),
    ]);
    await tab.waitForLoadState("domcontentloaded");
    expect(new URL(tab.url()).pathname).toBe(`/edit/${u.username}/${name}.docx`);
    // diese Seite bleibt stehen, der Dialog ist zu und fuer das naechste Mal
    // wieder im Ausgangszustand (kein target=_blank, kein ganzseitig)
    await expect(page.locator("#dlg-create")).toBeHidden();
    await expect(page.locator('#dlg-create form[action$="/create"]')).not.toHaveAttribute("target", /.+/);
    await expect(page.locator("#dlg-create-ganzseitig")).toHaveValue("");
    await expect(page.locator("#editor-win")).toBeHidden();
    // die neue Datei kommt ueber den Abgleich der Liste von selbst
    await tab.close();
    await page.bringToFront();
    await expect(fileRow(page, `${name}.docx`)).toBeVisible({ timeout: 15000 });
  });

  test("an: Formate ohne Euro-Office bleiben in Relay", async ({ page, context }) => {
    await eigenerNutzer(page);
    await neuerTab(page, true);
    const name = `${uniqueName("archiv")}.zip`;
    await uploadFile(page, name, "PK-nicht-wirklich-zip");
    let neu = false;
    context.on("page", () => { neu = true; });
    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    expect(neu).toBe(false);
  });

  test("aus: wieder abgeschaltet, oeffnet es wie gewohnt eingebettet", async ({ page, context }) => {
    await eigenerNutzer(page);
    const name = `${uniqueName("zurueck")}.docx`;
    await uploadFile(page, name);
    await neuerTab(page, true);
    await neuerTab(page, false);
    let neu = false;
    context.on("page", () => { neu = true; });
    await fileRow(page, name).locator("a.fname").click();
    await expect(page.locator("#editor-win")).toBeVisible();
    expect(neu).toBe(false);
  });

  test("/doc-tab nimmt nur 0 oder 1 und nur mit Anmeldung", async ({ page, playwright }) => {
    await eigenerNutzer(page);
    const csrf = await page.locator('meta[name="csrf-token"]').getAttribute("content");
    const falsch = await page.request.post(`${BASE_URL}/doc-tab`, {
      form: { an: "vielleicht" }, headers: { "X-CSRF-Token": csrf },
    });
    expect(falsch.status()).toBe(400);
    const anon = await playwright.request.newContext({ baseURL: BASE_URL });
    const ohne = await anon.post("/doc-tab", { form: { an: "1" }, maxRedirects: 0 });
    expect([302, 403]).toContain(ohne.status());
    await anon.dispose();
  });
});
