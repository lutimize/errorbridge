// Gallery screenshots for the Devpost page.
//   node scripts/shots.mjs <base-url> <out-dir>
import { globSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const [base, outDir] = process.argv.slice(2);
await mkdir(outDir, { recursive: true });
const exe = globSync("D:/Contest/video/node_modules/.remotion/chrome-headless-shell/*/chrome-headless-shell-win64/chrome-headless-shell.exe")[0];
const browser = await chromium.launch({ headless: true, executablePath: exe });

async function shot(name, { lang, example, width = 1500, height = 1000, scheme = "light", mobile = false, setup }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: mobile ? 3 : 1.6, colorScheme: scheme, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  await page.goto(`${base}/?lang=${lang}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => !document.getElementById("run").disabled, null, { timeout: 120000 });
  await page.selectOption("#examples", String(example));
  await page.click("#run");
  await page.waitForSelector("#result .diag", { timeout: 20000 });
  if (setup) await setup(page);
  await page.evaluate(() => document.activeElement.blur());
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, name) });
  await ctx.close();
}

await shot("1_thumbnail_es.png", { lang: "es", example: 13 });
await shot("2_missing_colon_ko.png", { lang: "ko", example: 1 });
await shot("3_glossary_vi_dark.png", { lang: "vi", example: 22, scheme: "dark",
  setup: (p) => p.evaluate(() => { const pane = document.querySelector(".result-pane"); const el = document.querySelector(".diag-fix:not([hidden]), .diag-original"); pane.scrollTop = el.offsetTop - pane.offsetTop - 200; }) });
await shot("4_display_options_zh.png", { lang: "zh", example: 16,
  setup: async (p) => { await p.click(".display summary"); await p.check("#opt-big"); await p.check("#opt-contrast"); await p.click(".display summary"); } });
await shot("5_mobile_en.png", { lang: "en", example: 9, width: 390, height: 844, mobile: true,
  setup: (p) => p.evaluate(() => document.querySelector(".result-pane").scrollIntoView()) });
await browser.close();
console.log("ok");
