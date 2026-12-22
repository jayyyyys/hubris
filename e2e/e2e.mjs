import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const BASE = "http://localhost:3111";
const results = [];
const consoleErrors = [];
const ok = (name, cond, extra = "") => { results.push({ name, pass: !!cond, extra }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  → " + extra : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({ args: [...chromium.args, "--no-sandbox"], executablePath: await chromium.executablePath(), headless: "shell" });
const page = await browser.newPage();
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push("PAGEERROR " + e.message));
await page.setViewport({ width: 1280, height: 800 });

const clickText = async (selector, text) => {
  const handles = await page.$$(selector);
  for (const h of handles) { const t = await h.evaluate((e) => e.textContent?.trim() ?? ""); if (t.includes(text)) { await h.click(); return true; } }
  return false;
};
const waitFor = async (fn, arg, timeout = 5000) => { try { await page.waitForFunction(fn, { timeout }, arg); return true; } catch { return false; } };

// 1. Signed-out screen, service worker installs and caches the shell
await page.goto(BASE, { waitUntil: "networkidle0" });
ok("signed-out screen shows the sign-in form", await page.$("#email") && await page.$("#password"));
const swReady = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active; });
ok("service worker activated", swReady);
await sleep(1500);
const cached = await page.evaluate(async () => { const keys = await caches.keys(); const out = {}; for (const k of keys) out[k] = (await (await caches.open(k)).keys()).length; return out; });
ok("shell and static assets are cached", Object.entries(cached).some(([k, n]) => k.includes("shell") && n >= 1) && Object.entries(cached).some(([k, n]) => k.includes("assets") && n >= 4), JSON.stringify(cached));
await page.screenshot({ path: "/tmp/shot-login.png" });

// 2. Go offline, reopen as the last account: the app must load from cache and work from local data
await page.evaluate(() => localStorage.setItem("notepad:last-user", JSON.stringify({ id: "e2e-user", email: "me@example.com" })));
await page.setOfflineMode(true);
await page.reload({ waitUntil: "load" });
ok("app opens offline from the cached shell", await waitFor(() => !!document.querySelector('nav[aria-label="Folders"]')));
ok("offline state is shown", await page.evaluate(() => document.body.innerText.includes("Offline")));
ok("opens on Home by default", await page.evaluate(() => document.body.innerText.includes("Active notepages")));

// 3. Create a folder
await page.click('button[aria-label="New folder"]');
await page.waitForSelector("dialog[open] input");
await page.type("dialog[open] input", "Tasks");
const inputs = await page.$$("dialog[open] input");
await inputs[1].type("✅");
await page.click('dialog[open] button[aria-label="Colour #7DB36B"]');
await clickText("dialog[open] button", "Save");
ok("new folder opens its workspace with the empty-state plus", await waitFor(() => !!document.querySelector('button[aria-label="New notepage"]') && document.querySelector("h1")?.textContent?.includes("Tasks")));
ok("folder shows in the sidebar", await page.evaluate(() => [...document.querySelectorAll('nav[aria-label="Folders"] button')].some((b) => b.textContent.includes("Tasks"))));

// 4. Create a note by tapping the plus, type with Markdown shortcuts
await page.click('div.grid button[aria-label="New notepage"]');
ok("a notepage appears with an editor", await waitFor(() => !!document.querySelector(".note-editor[contenteditable=true]")));
await sleep(200);
await page.keyboard.type("# Renew insurance");
await page.keyboard.press("Enter");
await page.keyboard.type("- call the agent");
await page.keyboard.press("Enter");
await page.keyboard.type("compare **three** quotes");
await sleep(900);
const dom = await page.evaluate(() => ({
  h1: document.querySelector(".note-editor h1")?.textContent,
  li: [...document.querySelectorAll(".note-editor li")].map((l) => l.textContent),
  strong: document.querySelector(".note-editor strong")?.textContent,
  title: document.querySelector('input[aria-label="Note title"]')?.value,
}));
ok("'# ' becomes a heading", dom.h1 === "Renew insurance", dom.h1);
ok("'- ' becomes a bullet list", dom.li.length >= 1 && dom.li[0] === "call the agent", JSON.stringify(dom.li));
ok("**bold** is converted", dom.strong === "three", dom.strong);
ok("title is suggested from the first line", dom.title === "Renew insurance", dom.title);

// manual title is not overwritten by later first-line edits
await page.focus('input[aria-label="Note title"]');
await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
await page.keyboard.type("My insurance");
await page.keyboard.press("Enter");
await sleep(300);
await page.click(".note-editor h1");
await page.keyboard.press("End");
await page.keyboard.type(" 2027");
await sleep(900);
const title2 = await page.$eval('input[aria-label="Note title"]', (e) => e.value);
ok("manually chosen title survives first-line edits", title2 === "My insurance", title2);

// 5. Status toggle and dashboard counts
await page.click('button[aria-label^="Active. Mark as completed"]');
await sleep(300);
await clickText('nav[aria-label="Folders"] button', "Home");
ok("dashboard counts come from the stored notes", await waitFor(() => document.body.innerText.includes("Completed") && /Active notepages\s*0/.test(document.body.innerText.replace(/\n/g, " ")) ));
await page.screenshot({ path: "/tmp/shot-home.png" });

// 6. Persistence: reload (still offline) restores the folder and the exact text
await clickText('nav[aria-label="Folders"] button', "Tasks");
await page.reload({ waitUntil: "load" });
ok("after reload, the last folder is restored", await waitFor(() => document.querySelector("h1")?.textContent?.includes("Tasks")));
await waitFor(() => !!document.querySelector("article.note-card .note-editor"));
await sleep(400);
const persisted = await page.evaluate(() => ({ editor: document.querySelector(".note-editor")?.textContent, title: document.querySelector('input[aria-label="Note title"]')?.value, status: document.querySelector('button[aria-pressed="true"]')?.getAttribute("aria-label") }));
ok("note text survived closing and reopening", persisted.editor?.includes("Renew insurance 2027") && persisted.editor?.includes("compare three quotes"), persisted.editor);
ok("title and completed status survived", persisted.title === "My insurance" && /Completed/.test(persisted.status ?? ""), JSON.stringify(persisted));
const ops = await page.evaluate(async () => new Promise((res) => { const r = indexedDB.open("notepad:e2e-user"); r.onsuccess = () => { const db = r.result; const c = db.transaction("outbox").objectStore("outbox").getAll(); c.onsuccess = () => res(c.result.map((o) => ({ kind: o.kind, entity: o.entity, patch: o.patch }))); }; }));
const noteOp = ops.find((o) => o.entity === "notes");
ok("changes are queued for sync, merged into one op per row", ops.length === 2 && ops.some((o) => o.entity === "folders"), JSON.stringify(ops.map((o) => o.entity)));
ok("queued note op carries the final text, custom title and status", noteOp && noteOp.patch.status === "completed" && noteOp.patch.title_is_custom === true && noteOp.patch.content_text.includes("compare three quotes"), JSON.stringify(noteOp?.patch).slice(0, 160));

// 7. Second note, trash with focus moving right, restore from Trash
await page.click('button[aria-label="New notepage"]');
await waitFor(() => document.querySelectorAll("article.note-card").length === 2);
await waitFor(() => document.activeElement?.classList.contains("note-editor"));
await page.keyboard.type("Second page");
await sleep(700);
await page.click('button[aria-label="New notepage"]');
await waitFor(() => document.querySelectorAll("article.note-card").length === 3);
await waitFor(() => document.activeElement?.classList.contains("note-editor"));
await page.keyboard.type("Third page");
await sleep(700);
await page.screenshot({ path: "/tmp/shot-desktop.png" });
const desktop = await page.evaluate(() => { const vw = innerWidth; const cards = [...document.querySelectorAll("article.note-card")].map((c) => c.getBoundingClientRect()); return { vw, visible: cards.filter((r) => r.left >= 0 && r.right <= vw).length, hOverflow: document.documentElement.scrollWidth > innerWidth }; });
ok("desktop shows several portrait notepages at once", desktop.visible >= 2, JSON.stringify(desktop));
ok("page itself never scrolls sideways", !desktop.hOverflow);

// trash the first card via its button; focus should move to the next page on the right
await page.evaluate(() => document.querySelector("article.note-card").scrollIntoView({ inline: "start" }));
await sleep(300);
const firstTitle = await page.$eval('article.note-card input[aria-label="Note title"]', (e) => e.value);
await page.click('article.note-card button[aria-label="Move note to Trash"]');
await sleep(500);
const afterTrash = await page.evaluate(() => ({ n: document.querySelectorAll("article.note-card").length, focused: document.querySelector('article.note-card[data-focused="true"] input')?.value }));
ok("trashing removes the page and focuses the next one on the right", afterTrash.n === 2 && afterTrash.focused === "Second page", JSON.stringify(afterTrash));
await clickText('nav[aria-label="Folders"] button', "Trash");
ok("trashed note is listed in Trash with days left", await waitFor((t) => document.body.innerText.includes(t) && /120 days left/.test(document.body.innerText), firstTitle));
await clickText("main button", "Restore");
await sleep(400);
ok("restore puts it back", await page.evaluate(() => document.body.innerText.includes("was restored")));
await clickText('nav[aria-label="Folders"] button', "Tasks");
ok("restored page is back in its folder", await waitFor(() => document.querySelectorAll("article.note-card").length === 3));

// permanent delete asks for confirmation
await page.click('article.note-card button[aria-label="Move note to Trash"]');
await sleep(300);
await clickText('nav[aria-label="Folders"] button', "Trash");
await waitFor(() => !!document.querySelector("main li"));
await clickText("main button", "Delete forever");
ok("permanent delete shows a confirmation", await waitFor(() => !!document.querySelector("dialog[open]")));
await clickText("dialog[open] button", "Cancel");
ok("cancelling keeps the item", await page.evaluate(() => !!document.querySelector("main li")));

// 8. Nested folders and cycle prevention through the UI
await clickText('nav[aria-label="Folders"] button', "Tasks");
await page.click('button[aria-label="New subfolder"]');
await page.waitForSelector("dialog[open] input");
await page.type("dialog[open] input", "Inbox");
await clickText("dialog[open] button", "Save");
ok("subfolder is created and opened", await waitFor(() => document.querySelector("h1")?.textContent?.includes("Inbox")));
await page.click('button[aria-label="Edit folder"]');
await clickText("dialog[open] button", "Move…");
await waitFor(() => !!document.querySelector("dialog[open] ul"));
const pickerState = await page.evaluate(() => [...document.querySelectorAll("dialog[open] ul button")].map((b) => ({ t: b.textContent.trim(), disabled: b.disabled })));
ok("a folder cannot be moved into itself in the picker", pickerState.find((b) => b.t.includes("Inbox"))?.disabled === true, JSON.stringify(pickerState));
await clickText("dialog[open] button", "Cancel");

// 9. Phone: single page fills the width, neighbours peek in, no sideways page scroll
await page.setViewport({ width: 393, height: 852, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await page.reload({ waitUntil: "load" });
await waitFor(() => !!document.querySelector('button[aria-label="Open menu"]'));
await page.click('button[aria-label="Open menu"]');
await waitFor(() => !!document.querySelector('.fixed nav[aria-label="Folders"]'));
await sleep(500);
await clickText('.fixed nav[aria-label="Folders"] button', "Tasks");
const drawerOk = await waitFor(() => document.querySelectorAll("article.note-card").length >= 2 && !document.querySelector(".fixed nav"));
ok("phone: choosing a folder in the drawer closes it and opens the workspace", drawerOk);
if (!drawerOk) { console.log("DEBUG", JSON.stringify(await page.evaluate(() => ({ text: document.body.innerText.slice(0, 400), cards: document.querySelectorAll("article.note-card").length, fixed: !!document.querySelector(".fixed nav"), h1: document.querySelector("h1")?.textContent }))) ); await page.screenshot({ path: "/tmp/shot-debug.png" }); }
await sleep(700);
const phone = await page.evaluate(() => {
  const vw = innerWidth; const cards = [...document.querySelectorAll("article.note-card")];
  const focused = document.querySelector('article.note-card[data-focused="true"]') ?? cards[0];
  const r = focused.getBoundingClientRect(); const rects = cards.map((c) => c.getBoundingClientRect());
  const neighbourPeek = rects.some((x) => x !== r && ((x.left > 0 && x.left < vw) || (x.right > 0 && x.right < vw)) );
  return { vw, cardW: Math.round(r.width), centered: Math.abs((r.left + r.width / 2) - vw / 2) < 14, neighbourPeek, hOverflow: document.documentElement.scrollWidth > vw, sidebarHidden: getComputedStyle(document.querySelector("aside")).display === "none" };
});
ok("phone: one notepage nearly fills the width and is centred", phone.cardW > phone.vw * 0.8 && phone.centered, JSON.stringify(phone));
ok("phone: neighbouring pages peek in at the edge", phone.neighbourPeek);
ok("phone: no sideways page scroll; sidebar hidden behind a menu", !phone.hOverflow && phone.sidebarHidden);
await page.screenshot({ path: "/tmp/shot-phone.png" });
await page.click('button[aria-label="Open menu"]');
ok("phone: menu opens as a drawer with the folder tree", await waitFor(() => !!document.querySelector('.fixed nav[aria-label="Folders"]')));
await page.screenshot({ path: "/tmp/shot-phone-menu.png" });

// 10. Swiping horizontally moves focus (touch scroll)
await page.keyboard.press("Escape");
await sleep(300);
const before = await page.evaluate(() => document.querySelector('article.note-card[data-focused="true"] input')?.value);
await page.evaluate(() => { const s = document.querySelector(".workspace"); s.scrollTo({ left: s.scrollLeft + s.clientWidth, behavior: "instant" }); });
await sleep(500);
const after = await page.evaluate(() => document.querySelector('article.note-card[data-focused="true"] input')?.value);
ok("scrolling the workspace changes which page is focused", before && after && before !== after, `${before} → ${after}`);

const real = consoleErrors.filter((e) => !/Failed to load resource|net::ERR|ERR_INTERNET_DISCONNECTED|supabase/i.test(e));
ok("no unexpected console errors", real.length === 0, real.slice(0, 3).join(" | "));
await browser.close();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
