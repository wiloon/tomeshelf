// Throwaway #219: isolate multicol geometry, clipping and RTL direction.
// Run from web: node prototypes/readiumcss-pagination.cjs
// The built reader and its E2E suite cover the production DOM and navigation.
const { chromium } = require("@playwright/test");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const samples = [
  ["reader", "one"],
  ["semantics", "poetry"],
  ["semantics", "common"],
  ["semantics", "long"],
];

async function run() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
  });
  console.log("Chromium", browser.version());
  try {
    for (const [book, documentName] of samples) {
      const epub = path.join(__dirname, "../../testdata/books", book + ".epub");
      const html = execFileSync(
        "unzip",
        ["-p", epub, "OEBPS/text/" + documentName + ".xhtml"],
        { encoding: "utf8" },
      );
      const body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/)[1];
      for (const width of [375, 1280]) {
        const pageWidth = width === 375 ? 343 : 608;
        const spread = width === 375 ? pageWidth : 2 * pageWidth + 24;
        const page = await browser.newPage({
          viewport: { width, height: 800 },
        });
        await page.setContent(`<style>
          article { width: ${spread}px; height: 600px; column-width: ${pageWidth}px;
            column-gap: 24px; column-fill: auto; overflow: hidden; font: 18px/1.6 Georgia;
            position: relative; margin: auto; }
          img { max-width: 100%; max-height: 600px; break-inside: avoid; }
          pre, table { overflow: auto; max-width: 100%; }
          p { margin: 1em 0; } h1, h2 { break-after: avoid; } body { margin: 0; }
          </style><main><article id="tomeshelf-content">${body}</article></main>`);
        const measures = await page.evaluate(
          ({ pageWidth, spread }) => {
            const article = document.querySelector("article");
            function measure() {
              article.scrollLeft = 0;
              const origin = article.getBoundingClientRect();
              const walker = document.createTreeWalker(
                article,
                NodeFilter.SHOW_TEXT,
              );
              const lines = [];
              const start = performance.now();
              for (
                let node = walker.nextNode();
                node;
                node = walker.nextNode()
              ) {
                if (!node.textContent.trim()) continue;
                const range = document.createRange();
                range.selectNodeContents(node);
                for (const rect of range.getClientRects()) {
                  lines.push(
                    [
                      rect.left - origin.left,
                      rect.top - origin.top,
                      rect.width,
                      rect.height,
                    ].map(Math.round),
                  );
                }
              }
              const scanMs = performance.now() - start;
              article.scrollLeft = pageWidth + 24;
              const turn = article.scrollLeft;
              article.scrollLeft = 0;
              article.lastElementChild?.scrollIntoView({
                block: "nearest",
                inline: "nearest",
              });
              const jump = article.scrollLeft;
              article.scrollLeft = 0;
              return {
                lines: lines.length,
                geometry: JSON.stringify(lines),
                scrollWidth: article.scrollWidth,
                turn,
                jump,
                scanMs,
                text: article.textContent,
              };
            }
            const base = measure();
            // ReadiumCSS-after v2.0.5 root multicol declarations on the article.
            article.style.setProperty("--RS__colWidth", pageWidth + "px");
            article.style.setProperty(
              "--RS__colCount",
              spread === pageWidth ? "1" : "2",
            );
            article.style.setProperty("--RS__colGap", "24px");
            Object.assign(article.style, {
              columnWidth: "var(--RS__colWidth)",
              columnCount: "var(--RS__colCount)",
              columnGap: "var(--RS__colGap)",
              columnFill: "auto",
            });
            const adapted = measure();
            article.style.overflow = "clip";
            const clipped = measure();
            article.style.overflow = "hidden";
            article.style.direction = "rtl";
            const rtl = measure();
            Object.assign(article.style, {
              direction: "ltr",
              columnWidth: "auto",
              columnCount: "auto",
              height: "auto",
              overflow: "visible",
            });
            const scroll = measure();
            return {
              baseline: {
                lines: base.lines,
                scrollWidth: base.scrollWidth,
                turn: base.turn,
                jump: base.jump,
                scanMs: base.scanMs,
              },
              adapted: {
                equalGeometry: base.geometry === adapted.geometry,
                equalText: base.text === adapted.text,
                turn: adapted.turn,
                jump: adapted.jump,
                scanMs: adapted.scanMs,
              },
              clip: { turn: clipped.turn, jump: clipped.jump },
              rtl: { positiveTurn: rtl.turn, jump: rtl.jump },
              scroll: { width: scroll.scrollWidth, turn: scroll.turn },
            };
          },
          { pageWidth, spread },
        );
        console.log(
          JSON.stringify({
            sample: book + "/" + documentName,
            width,
            ...measures,
          }),
        );
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
