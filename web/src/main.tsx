import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { createAppRouter } from "./router";
import "./index.css";

// Vite injects the app stylesheet during its module import. Load the scoped
// styles afterwards so Tailwind's base layer precedes the Readium layer.
if (import.meta.env.DEV) {
  for (const module of ["default", "before"]) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `/readiumcss/${module}.css`;
    document.head.append(link);
  }
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("missing #root element");
}

createRoot(root).render(
  <StrictMode>
    <App router={createAppRouter()} />
  </StrictMode>,
);
