// Auf Nachrichten reagieren (Emoji) und sie zitieren. Protokoll, Rechte und
// Ablage prueft circle/test/chat.js, hier geht es um die Oberflaeche.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, login, logout, createUser, waitAppReady, zeigeAnsicht } = require("./helpers/relay");
const { EXTERNAL } = require("./test-env");

test.skip(EXTERNAL, "braucht den circle-Container aus global-setup.js");
test.setTimeout(90000);

async function entsperrt(browser, user) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await login(page, user.username, user.password);
  await waitAppReady(page);
  await zeigeAnsicht(page, "chat");
  await page.fill("#chat-unlock-pw", user.password);
  await page.click("#chat-unlock-go");
  await page.locator("#chat-unlock[hidden]").waitFor({ state: "attached", timeout: 20000 });
  return page;
}

const nachricht = (page, text) => page.locator(".chat-msg", { has: page.locator(".chat-bubble > .chat-text", { hasText: text }) });
async function schreibe(page, text) {
  await page.fill("#chat-input", text);
  await page.click("#chat-send");
  await expect(nachricht(page, text).last()).not.toHaveClass(/chat-msg-pending/);
}

test("reagieren und zitieren", async ({ browser, page }) => {
  await loginAsAdmin(page);
  const [anna, ben] = [await createUser(page), await createUser(page)];
  await logout(page);
  const A = await entsperrt(browser, anna), B = await entsperrt(browser, ben);
  await A.click("#chat-new");
  await A.locator("#dlg-chat .chat-pick-row", { hasText: ben.display }).click();
  await A.click("#dlg-chat button[type=submit]");
  await expect(A.locator("#chat-title-name")).toHaveText(ben.display);
  await schreibe(A, "Kinoabend am Freitag?");
  await B.locator(".chat-row").first().click();

  // Schnell-Emoji: steht bei beiden, bei Ben als seine
  const film = nachricht(B, "Kinoabend");
  await film.locator(".chat-bubble").click();
  await film.locator(".chat-schnell [data-reaktion='👍']").click();
  await expect(film.locator(".chat-reaktion-meine")).toHaveText("👍");
  const beiAnna = nachricht(A, "Kinoabend").locator(".chat-reaktion");
  await expect(beiAnna).toHaveText("👍");
  await expect(beiAnna).toHaveAttribute("data-tip", ben.display);

  // Aus der grossen Auswahl: ersetzt die erste
  await film.locator(".chat-bubble").click();
  await film.locator(".chat-schnell-mehr").click();
  await B.locator("#chat-reaktion-panel .emoji-btn", { hasText: "🎉" }).click();
  await expect(B.locator("#chat-reaktion-panel")).toBeHidden();
  await expect(beiAnna).toHaveText("🎉");

  // Anna schliesst sich an, dann nimmt Ben seine zurueck
  await beiAnna.click();
  await expect(film.locator(".chat-reaktion")).toHaveText("🎉2");
  await film.locator(".chat-reaktion").click();
  await expect(film.locator(".chat-reaktion")).toHaveText("🎉");
  await expect(film.locator(".chat-reaktion-meine")).toHaveCount(0);

  // Zitieren: Escape verwirft, sonst haengt es an der naechsten Nachricht
  const zitieren = async () => {
    await film.locator(".chat-bubble").click();
    await film.locator("[data-act=quote]").click();
    await expect(B.locator("#chat-zitat")).toContainText("Kinoabend am Freitag?");
  };
  await zitieren();
  await B.keyboard.press("Escape");
  await expect(B.locator("#chat-zitat")).toBeHidden();
  await zitieren();
  await schreibe(B, "Bin dabei");
  await expect(B.locator("#chat-zitat")).toBeHidden();
  const zitat = nachricht(A, "Bin dabei").locator(".chat-zitat");
  await expect(zitat).toContainText("Kinoabend am Freitag?");

  // Weit weg: nach dem Neuladen ist das Original nicht im geladenen Stueck
  for (let i = 0; i < 65; i++) {
    await B.fill("#chat-input", `Zeile ${i}`);
    await B.click("#chat-send");
    if (i % 10 === 9) await expect(nachricht(B, `Zeile ${i}`)).not.toHaveClass(/chat-msg-pending/);
  }
  await zitieren();
  await schreibe(B, "Noch einmal dazu");
  await A.reload();
  await waitAppReady(A);
  await zeigeAnsicht(A, "chat");
  await A.locator(".chat-row").first().click();
  const fern = nachricht(A, "Noch einmal dazu").locator(".chat-zitat");
  await expect(fern).toContainText("Kinoabend am Freitag?");
  await expect(nachricht(A, "Kinoabend")).toHaveCount(0);
  await fern.click();
  await expect(nachricht(A, "Kinoabend")).toBeInViewport();
  await expect(nachricht(A, "Kinoabend").locator(".chat-reaktion")).toHaveText("🎉");

  // Geloescht: auch aus dem Zitat und mit den Reaktionen
  await nachricht(A, "Kinoabend").locator(".chat-bubble").click();
  await A.locator("[data-act=delete]").click();
  await A.locator("dialog[open] button").last().click();
  await expect(nachricht(B, "Noch einmal dazu").locator(".chat-zitat")).not.toContainText("Kinoabend");
  await expect(B.locator(".chat-reaktion")).toHaveCount(0);
  await A.context().close(); await B.context().close();
});
