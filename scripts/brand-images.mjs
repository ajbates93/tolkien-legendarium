// Renders the PNG brand images from the logo: public/og.png (social card), apple-touch-icon.png and favicon-32.png.
// Run with: node scripts/brand-images.mjs   (needs Playwright's Chromium, and the @fontsource packages installed)
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const font = (pkg, file) => "data:font/woff2;base64," + readFileSync(require.resolve(`${pkg}/files/${file}`)).toString("base64");
const icon = readFileSync(new URL("../public/favicon.svg", import.meta.url), "utf8");
const STAR = "M0,-10L2.6,-2.6 10,0 2.6,2.6 0,10 -2.6,2.6 -10,0 -2.6,-2.6Z";
const STAR_SMALL = "M0,-8L2.1,-2.1 8,0 2.1,2.1 0,8 -2.1,2.1 -8,0 -2.1,-2.1Z";
const leaf = (x) => `<path d="${STAR}" transform="translate(${x} 70)"/>`;
const leafSmall = (x) => `<path d="${STAR_SMALL}" transform="translate(${x} 52)"/>`;
const mark = `<svg viewBox="0 0 200 200" width="330" height="330">
  <g fill="none" stroke="#F3F1FB" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M100,172V46M40,100V124H160V100M22,82V100H58V82M142,82V100H178V82M76,64V84H124V64M100,172C92,172 84,176 76,186M100,172C108,172 116,176 124,186M100,172V188"/>
  </g>
  <g fill="#A9ABFF">${[22, 58, 142, 178].map(leaf).join("")}${[76, 124].map(leafSmall).join("")}</g>
  <path d="M0,-16L4,-4 16,0 4,4 0,16 -4,4 -16,0 -4,-4Z" transform="translate(100 28)" fill="#F5B83D"/>
</svg>`;

const og = `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Marcellus;src:url(${font("@fontsource/marcellus", "marcellus-latin-400-normal.woff2")})}
@font-face{font-family:Inter;src:url(${font("@fontsource/inter", "inter-latin-400-normal.woff2")})}
body{margin:0;width:1200px;height:630px;background:#15183F;color:#F3F1FB;display:flex;align-items:center;gap:56px;padding:0 84px;box-sizing:border-box}
h1{font:400 76px/1.05 Marcellus,serif;margin:0 0 22px;letter-spacing:.01em}
p{font:400 28px/1.4 Inter,sans-serif;margin:0;color:#B9BBE6;max-width:600px}
</style>${mark}<div><h1>Peoples of<br>Middle-earth</h1><p>An interactive family tree of every people in Tolkien's legendarium.</p></div>`;

const browser = await chromium.launch();
const shot = async (html, width, height, file) => {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL("../public/" + file, import.meta.url).pathname, omitBackground: true });
  await page.close();
};
const tile = (size) => `<!doctype html><style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${icon}`;
await shot(og, 1200, 630, "og.png");
// iOS masks the icon itself, so give it a full-bleed ground.
await shot(tile(180).replace("<style>", "<style>html{background:#232A7A}"), 180, 180, "apple-touch-icon.png");
await shot(tile(32), 32, 32, "favicon-32.png");
await browser.close();
console.log("brand images written to public/");
