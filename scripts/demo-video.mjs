// Records the demo film from a real headless browser session of ErrorBridge.
// Captions and title cards are drawn into the page. No narration.
//   node scripts/demo-video.mjs <base-url> <out-dir>
// Output: <out-dir>/frames/*.jpg and <out-dir>/frames.txt (ffmpeg concat list).
import { mkdir, writeFile, rm } from "node:fs/promises";
import { globSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const [base, outDir] = process.argv.slice(2);
const exe = globSync("D:/Contest/video/node_modules/.remotion/chrome-headless-shell/*/chrome-headless-shell-win64/chrome-headless-shell.exe")[0];
const framesDir = path.join(outDir, "frames");
await rm(framesDir, { recursive: true, force: true });
await mkdir(framesDir, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath: exe });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2, colorScheme: "light", locale: "en-US" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${base}/?lang=en`, { waitUntil: "networkidle" });
await page.waitForFunction(() => !document.getElementById("run").disabled, null, { timeout: 120000 });

await page.addStyleTag({ content: `
  #demo-cap { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 9000; max-width: 1240px; width: max-content;
    background: rgb(20 32 28 / .93); color: #f1f5f3; font: 500 23px/1.4 "Segoe UI", system-ui, sans-serif; padding: 12px 26px; border-radius: 10px;
    box-shadow: 0 10px 30px rgb(0 0 0 / .22); transition: opacity .25s ease; text-align: center; }
  #demo-cap:empty { opacity: 0; }
  #demo-card { position: fixed; inset: 0; z-index: 9500; background: #0f1a17; color: #eef3f1; display: flex; flex-direction: column; justify-content: center;
    padding: 0 150px; font-family: "Atkinson Next", "Segoe UI", system-ui, sans-serif; transition: opacity .45s ease; }
  #demo-card h1 { font-size: 86px; letter-spacing: -0.03em; margin: 0 0 18px; font-weight: 700; line-height: 1.05; }
  #demo-card h1 em { font-style: normal; color: #5cc6a8; }
  #demo-card p { font-size: 32px; color: #b6c4be; margin: 0 0 14px; max-width: 1200px; line-height: 1.4; }
  #demo-card .msg { font: 28px/1.4 "Atkinson Mono", Consolas, monospace; color: #ffd2cc; background: #23302c; border-left: 5px solid #ff8f84; border-radius: 8px; padding: 16px 22px; margin: 10px 0 26px; max-width: 1200px; }
  #demo-card ul { font-size: 30px; color: #d6e0dc; line-height: 1.65; margin: 10px 0 0; padding-left: 30px; }
  #demo-ptr { position: fixed; z-index: 9200; width: 26px; height: 26px; border-radius: 50%; background: rgb(14 107 87 / .25); border: 2.5px solid #0e6b57;
    transform: translate(-50%, -50%); pointer-events: none; transition: left .6s cubic-bezier(.2,.8,.2,1), top .6s cubic-bezier(.2,.8,.2,1); left: 800px; top: 450px; }
` });
await page.evaluate(() => {
  document.body.append(Object.assign(document.createElement("div"), { id: "demo-cap" }));
  document.body.append(Object.assign(document.createElement("div"), { id: "demo-ptr" }));
  document.getElementById("code").value = "";
  document.getElementById("code").dispatchEvent(new Event("input"));
});

const cdp = await ctx.newCDPSession(page);
const frames = [];
let n = 0;
cdp.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
  const file = path.join(framesDir, `f${String(n++).padStart(5, "0")}.jpg`);
  frames.push({ file, t: metadata.timestamp });
  await writeFile(file, Buffer.from(data, "base64"));
  await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });

const wait = (ms) => page.waitForTimeout(ms);
const cap = (text) => page.evaluate((t) => { document.getElementById("demo-cap").textContent = t; }, text);
async function card(html, ms) {
  await page.evaluate((h) => { const c = document.createElement("div"); c.id = "demo-card"; c.innerHTML = h; document.body.append(c); }, html);
  await wait(ms);
  await page.evaluate(() => { const c = document.getElementById("demo-card"); c.style.opacity = "0"; setTimeout(() => c.remove(), 500); });
  await wait(600);
}
async function pointTo(sel, click = false) {
  const box = await page.locator(sel).first().boundingBox();
  if (!box) return;
  await page.evaluate(({ x, y }) => { const p = document.getElementById("demo-ptr"); p.style.left = `${x}px`; p.style.top = `${y}px`; }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await wait(700);
  if (click) await page.locator(sel).first().click();
}
async function run() {
  await pointTo("#run", true);
  await page.waitForFunction(() => !document.getElementById("run").disabled && document.querySelector("#result .diag, #result .ok"), null, { timeout: 20000 });
  await wait(400);
}
async function setLang(code) {
  await pointTo("#lang");
  await page.selectOption("#lang", code);
  await wait(300);
}
async function example(i) {
  await pointTo("#examples");
  await page.selectOption("#examples", String(i));
  await wait(500);
}
const scrollResult = (sel) => page.evaluate((s) => {
  const el = document.querySelector(s); const pane = document.querySelector(".result-pane");
  pane.scrollTo({ top: el.offsetTop - pane.offsetTop - 20, behavior: "smooth" });
}, sel);

// 1. title and problem
await card('<h1>Error<em>Bridge</em></h1><p>Python error messages, explained in your language.</p><p>For students who are learning to code in English as a second language.</p>', 5500);
await card(`<p>A beginner runs their first program and sees this:</p>
  <div class="msg">TypeError: can only concatenate str (not "int") to str</div>
  <p>If English is your second language, that is two problems at once: the bug, and the words.</p>
  <p>ErrorBridge removes the second problem, so students can learn from the first.</p>`, 9500);

// 2. first error, English
await cap("Real Python 3.14 runs inside the browser with Pyodide. Your code is never sent to a server.");
await pointTo("#code", true);
await page.keyboard.type('age = 15\nprint("I am " + age + " years old")', { delay: 45 });
await wait(800);
await run();
await cap("It points at the exact line and the exact characters, then explains what happened in plain words.");
await pointTo(".diag-code mark");
await wait(4500);
await pointTo(".diag-how");
await cap("It says how to fix it, and suggests a fix as a before and after.");
await wait(4000);
await pointTo(".diag-fix .apply");
await wait(2000);
await cap("One click applies the fix and runs the program again.");
await pointTo(".diag-fix .apply", true);
await page.waitForSelector("#result .ok");
await wait(3500);
await cap("Undo puts the original code back, so the student can try fixing it by hand first.");
await pointTo("#result .ok .btn-quiet", true);
await page.waitForSelector("#result .diag");
await wait(2500);

// 3. five languages
await cap("Now the same error in Spanish.");
await setLang("es");
await wait(3500);
await cap("Chinese.");
await setLang("zh");
await wait(2800);
await cap("Korean.");
await setLang("ko");
await wait(2800);
await cap("Vietnamese.");
await setLang("vi");
await wait(3000);
await cap("The original English message stays on screen, with the hard words translated, so students also learn to read real tracebacks.");
await scrollResult(".diag-original");
await wait(1000);
await pointTo(".glossary dl");
await wait(5500);
await page.evaluate(() => document.querySelector(".result-pane").scrollTo({ top: 0, behavior: "smooth" }));

// 4. more beginner mistakes (Spanish)
await setLang("es");
await cap("It recognises 40+ beginner mistakes, not only the exception name. A colon missing after if:");
await example(1);
await run();
await wait(4500);
await cap("Quotes and brackets pasted from a document or a phone keyboard look right but are different characters:");
await example(0);
await run();
await wait(5000);
await cap("input() always returns text, so this subtraction fails. ErrorBridge explains why:");
await example(14);
await run();
await pointTo(".diag-tip");
await wait(5500);
await cap("A misspelled name gets a suggestion. Here prnt was meant to be print.");
await example(9);
await run();
await wait(4500);
await cap("Every explanation links to another broken program of the same kind, for practice.");
await scrollResult(".diag-actions");
await wait(800);
await pointTo(".practice");
await wait(3500);
await page.evaluate(() => document.querySelector(".result-pane").scrollTo({ top: 0, behavior: "smooth" }));
await cap("An endless loop does not freeze the tab. It is stopped after 5 seconds and explained.");
await example(30);
await pointTo("#run", true);
await page.waitForFunction(() => !document.getElementById("run").disabled && document.querySelector("#result .diag"), null, { timeout: 30000 });
await wait(4000);

// 5. accessibility
await cap("");
await setLang("en");
await example(13);
await run();
await cap("Accessibility: Atkinson Hyperlegible fonts, made for low-vision readers. Display options for larger text, wider spacing and high contrast.");
await pointTo(".display summary", true);
await wait(1500);
await pointTo("#opt-big", true);
await wait(2000);
await pointTo("#opt-contrast", true);
await wait(3500);
await page.click(".display summary");
await cap("Keyboard only: Ctrl + Enter runs, Tab indents. Results are announced to screen readers. Dark mode follows the system.");
await wait(5000);
await page.evaluate(() => { for (const id of ["opt-big", "opt-contrast"]) { const b = document.getElementById(id); b.checked = false; b.dispatchEvent(new Event("change")); } });
await cap("");
await wait(800);

// 6. close
await card(`<h1>Learn from the bug,<br><em>not from the English.</em></h1>
  <ul><li>Python 3.14 in the browser (Pyodide in a Web Worker): private, free, no install</li>
  <li>40+ beginner error patterns, each with a tested fix</li>
  <li>English, Spanish, Chinese, Korean, Vietnamese</li>
  <li>50 automated tests run on CPython and on Pyodide</li></ul>
  <p style="margin-top:30px">lutimize.github.io/errorbridge &nbsp;·&nbsp; github.com/lutimize/errorbridge</p>`, 9000);

await cdp.send("Page.stopScreencast");
await wait(300);
const lines = [];
for (let i = 0; i < frames.length; i++) {
  const dur = i + 1 < frames.length ? Math.max(0.001, frames[i + 1].t - frames[i].t) : 0.5;
  lines.push(`file '${frames[i].file.replace(/\\/g, "/")}'`, `duration ${dur.toFixed(4)}`);
}
lines.push(`file '${frames.at(-1).file.replace(/\\/g, "/")}'`);
await writeFile(path.join(outDir, "frames.txt"), lines.join("\n"));
console.log(JSON.stringify({ frames: frames.length, seconds: Math.round(frames.at(-1).t - frames[0].t), errors }));
await browser.close();
