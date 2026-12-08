/**
 * Browser repro: play solo → guess → inspect reveal scorecard stacking.
 * Run: node scripts/troubleshoot-reveal.mjs
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.MAP_GUESSER_URL || "http://localhost:5174";
const OUT = join(process.cwd(), "tmp-browser");
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (msg) => {
  if (msg.type() === "error") console.log("CONSOLE ERROR:", msg.text());
});

async function shot(name) {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path, fullPage: false });
  console.log("shot:", path);
}

async function inspectReveal() {
  return page.evaluate(() => {
    const card = document.querySelector(".reveal__card");
    const map = document.querySelector(".reveal__map, .leaflet-container");
    const layer = document.querySelector(".reveal__map-layer");
    if (!card) return { ok: false, reason: "no .reveal__card in DOM" };

    const cs = getComputedStyle(card);
    const ms = map ? getComputedStyle(map) : null;
    const ls = layer ? getComputedStyle(layer) : null;
    const rect = card.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const topEl = document.elementFromPoint(centerX, centerY);

    const chain = [];
    let n = topEl;
    for (let i = 0; i < 8 && n; i++) {
      chain.push({
        tag: n.tagName,
        class: typeof n.className === "string" ? n.className.slice(0, 120) : "",
        z: getComputedStyle(n).zIndex,
        pos: getComputedStyle(n).position,
      });
      n = n.parentElement;
    }

    return {
      ok: true,
      card: {
        display: cs.display,
        visibility: cs.visibility,
        opacity: cs.opacity,
        position: cs.position,
        zIndex: cs.zIndex,
        rect: {
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
          right: rect.right,
        },
      },
      map: ms
        ? { zIndex: ms.zIndex, position: ms.position, class: map.className }
        : null,
      layer: ls
        ? { zIndex: ls.zIndex, isolation: ls.isolation, transform: ls.transform }
        : null,
      elementFromPoint: topEl
        ? {
            tag: topEl.tagName,
            class:
              typeof topEl.className === "string"
                ? topEl.className.slice(0, 160)
                : "",
            isCardOrChild: Boolean(topEl.closest(".reveal__card")),
          }
        : null,
      chain,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
}

try {
  console.log("goto", BASE);
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
  await shot("01-home");

  await page.fill('input[placeholder="Captain Cartographer"]', "Debugger");
  await page.getByRole("button", { name: "Play solo" }).click();

  await page.waitForSelector(".lobby", { timeout: 15000 });
  await shot("02-lobby");

  await page.getByRole("button", { name: "Start game" }).click();
  console.log("starting…");

  await page.waitForSelector(".round__hud, .reveal__card", {
    timeout: 120000,
  });
  await page.waitForTimeout(2500);
  await shot("03-round");

  const guessBtn = page.getByRole("button", { name: /Guess map|Hide map/i });
  if (await guessBtn.count()) {
    const label = await guessBtn.first().innerText();
    if (/Guess map/i.test(label)) await guessBtn.first().click();
  }
  await page.waitForTimeout(800);

  const mapBox = await page
    .locator(".round__guess .leaflet-container, .round__guess-map")
    .first()
    .boundingBox();
  if (!mapBox) throw new Error("guess map not found");
  await page.mouse.click(
    mapBox.x + mapBox.width * 0.55,
    mapBox.y + mapBox.height * 0.45,
  );
  await page.waitForTimeout(400);

  await page.getByRole("button", { name: /Submit guess/i }).click();
  await shot("04-guessed");

  await page.waitForSelector(".reveal__card", { timeout: 60000 });
  await page.waitForTimeout(1500);
  await shot("05-reveal");

  const info = await inspectReveal();
  console.log("REVEAL_INSPECT", JSON.stringify(info, null, 2));

  const order = await page.evaluate(() => {
    const reveal = document.querySelector(".reveal");
    if (!reveal) return null;
    return [...reveal.children].map((c) => ({
      class: c.className,
      z: getComputedStyle(c).zIndex,
      pos: getComputedStyle(c).position,
    }));
  });
  console.log("REVEAL_CHILDREN", JSON.stringify(order, null, 2));

  // Sample multiple points on the card
  const samples = await page.evaluate(() => {
    const card = document.querySelector(".reveal__card");
    if (!card) return [];
    const r = card.getBoundingClientRect();
    const points = [
      [0.1, 0.1],
      [0.5, 0.5],
      [0.5, 0.85],
      [0.2, 0.7],
    ];
    return points.map(([px, py]) => {
      const x = r.left + r.width * px;
      const y = r.top + r.height * py;
      const el = document.elementFromPoint(x, y);
      return {
        x,
        y,
        hit: el
          ? {
              tag: el.tagName,
              class:
                typeof el.className === "string" ? el.className.slice(0, 140) : "",
              inCard: Boolean(el.closest(".reveal__card")),
            }
          : null,
      };
    });
  });
  console.log("HIT_SAMPLES", JSON.stringify(samples, null, 2));
} catch (err) {
  console.error("FAIL", err);
  await shot("99-error");
  process.exitCode = 1;
} finally {
  await browser.close();
}
