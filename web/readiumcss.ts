import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

const vendor = new URL("./vendor/readiumcss/", import.meta.url);
const digest =
  "80875dbed954bd78029ffd5c42d5dcc674ec5c9f2081c8dfc1e2d6407d0a2ad5";

// The pinned default module uses only namespaces and flat style rules.
// Fail the build on unfamiliar syntax so an upgrade requires reviewing it.
export function scopeDefault(css: string): string {
  const header = css.match(/^\/\*![\s\S]*?\*\//)?.[0] ?? "";
  let remaining = css.slice(header.length).trim();
  const namespaces: string[] = [];
  while (remaining.startsWith("@namespace")) {
    const namespace = remaining.match(/^@namespace (?:\w+ )?url\("[^"\n]+"\);/);
    if (!namespace) throw new Error("Unexpected ReadiumCSS namespace");
    namespaces.push(namespace[0]);
    remaining = remaining.slice(namespace[0].length).trim();
  }
  const rules: string[] = [];
  while (remaining) {
    const rule = remaining.match(/^([^{}]+)\{([^{}]*)\}/);
    if (!rule) throw new Error("Unexpected ReadiumCSS rule");
    const selectors = rule[1].split(",").map((value) => {
      const selector = value.trim();
      if ([":root", "html", "body"].includes(selector)) return ":scope";
      if (
        !/^(?:[a-z][a-z0-9]*|:link|:visited)(?:\s*[+>]\s*[a-z][a-z0-9]*)?$/.test(
          selector,
        )
      ) {
        throw new Error(`Unexpected ReadiumCSS selector: ${selector}`);
      }
      return selector;
    });
    // No nested or document-wide rules are admitted by the flat grammar.
    rules.push(`${selectors.join(", ")}{${rule[2]}}`);
    remaining = remaining.slice(rule[0].length).trim();
  }
  return `${header}\n${namespaces.join("\n")}\n@layer readiumcss {\n@scope (#tomeshelf-content) {\n${rules.join("\n\n")}\n}\n}\n`;
}

export function readiumCSS(): Plugin {
  const css = readFileSync(new URL("ReadiumCSS-default.css", vendor), "utf8");
  if (createHash("sha256").update(css).digest("hex") !== digest) {
    throw new Error("ReadiumCSS pin changed: review the scoped adaptation");
  }
  const assets = [
    {
      fileName: "readiumcss/default.css",
      source: scopeDefault(css),
      type: "text/css",
    },
    {
      fileName: "readiumcss/LICENSE.txt",
      source: readFileSync(new URL("LICENSE.txt", vendor), "utf8"),
      type: "text/plain",
    },
  ];
  return {
    name: "scoped-readiumcss",
    transformIndexHtml(_html, context) {
      if (context.server) return;
      return [
        {
          tag: "link",
          attrs: { rel: "stylesheet", href: "/readiumcss/default.css" },
          injectTo: "head",
        },
      ];
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const asset = assets.find(({ fileName }) => req.url === `/${fileName}`);
        if (!asset) return next();
        res.setHeader("Content-Type", asset.type);
        res.end(asset.source);
      });
    },
    generateBundle() {
      for (const { fileName, source } of assets) {
        this.emitFile({ type: "asset", fileName, source });
      }
    },
  };
}
