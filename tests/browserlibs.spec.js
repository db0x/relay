// Die Bibliotheken im Browser (backend/browserlibs): kommen beim Image-Bau aus
// einer Lockfile, ein Update tauscht sie also ohne Blick auf die Oberflaeche.
// Hier steht, was dabei nicht kaputtgehen darf.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, waitAppReady } = require("./helpers/relay");

test.describe("Browser-Bibliotheken", () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto("/");
    await waitAppReady(page);
  });

  test("alle sind geladen", async ({ page }) => {
    // Steht nur mit Media-Ansicht im Kopf (views/partials/head.ejs); die Datei
    // selbst muss es immer geben — media.js fiele sonst still auf die
    // System-Leiste zurueck.
    await page.addScriptTag({ url: "/static/vendor/overlayscrollbars.min.js" });
    const da = await page.evaluate(() => ({
      bootstrap: !!window.bootstrap?.Dropdown,
      codemirror: !!window.CodeMirror?.fromTextArea,
      markdownModus: !!window.CodeMirror?.modes.markdown,
      xmlModus: !!window.CodeMirror?.modes.xml,
      coloris: typeof window.Coloris === "function",
      marked: typeof window.marked?.parse === "function",
      dompurify: !!window.DOMPurify?.isSupported,
      hljs: typeof window.hljs?.highlightElement === "function",
      overlayscrollbars: !!window.OverlayScrollbarsGlobal?.OverlayScrollbars,
    }));
    expect(Object.entries(da).filter(([, ok]) => !ok).map(([n]) => n)).toEqual([]);
  });

  // Freigegebene Notizen schreibt jemand anderes: was darin an HTML steht,
  // darf im Browser des Lesers nichts ausfuehren.
  test("Vorschau entfernt Skripte, behaelt Formatierung", async ({ page }) => {
    const html = await page.evaluate(async () => {
      const pfad = document.querySelector('script[type="module"][src*="/js/index.js"]').src;
      const { renderMarkdown } = await import(new URL("notes/markdown.js", pfad).href);
      return renderMarkdown([
        "# Titel", "**fett** und `code`", "- [x] erledigt", "",
        "|a|b|\n|-|-|\n|1|2|", "",
        "[boese](javascript:alert(1)) [gut](https://example.org)", "",
        '<img src="x" onerror="alert(1)">', "",
        "<script>alert(1)</script>", "",
        '<iframe src="https://example.org"></iframe>', "",
        '<svg><style><img src=x onerror=alert(1)></style></svg>', "",
        '<a href="data:text/html,<script>alert(1)</script>">d</a>',
      ].join("\n"));
    });
    expect(html).not.toMatch(/<script|<iframe|onerror|javascript:|data:text/i);
    expect(html).toContain("<h1>Titel</h1>");
    expect(html).toContain("<strong>fett</strong>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<table>");
    expect(html).toContain('href="https://example.org"');
  });
});
