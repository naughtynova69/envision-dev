import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND = path.join(ROOT, "frontend");
const PUBLIC = path.join(ROOT, "public");
const PUBLIC_STATIC = path.join(PUBLIC, "static");

const HTML_PAGES = [
  "index.html",
  "home.html",
  "signup.html",
  "student.html",
  "volunteer.html",
  "admin.html",
  "reset.html",
];

const STATIC_DIRS = ["css", "js", "vendor"];

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="6" fill="#050507"/>' +
  '<path d="M8 8h16v4H12v3h10v3H12v2h12v4H8z" fill="#CCFF00"/>' +
  "</svg>";

if (existsSync(PUBLIC)) {
  rmSync(PUBLIC, { recursive: true, force: true });
}
mkdirSync(PUBLIC_STATIC, { recursive: true });

for (const page of HTML_PAGES) {
  cpSync(path.join(FRONTEND, page), path.join(PUBLIC, page));
}

for (const dir of STATIC_DIRS) {
  const src = path.join(FRONTEND, dir);
  if (existsSync(src)) {
    cpSync(src, path.join(PUBLIC_STATIC, dir), { recursive: true });
  }
}

writeFileSync(path.join(PUBLIC, "favicon.ico"), FAVICON_SVG, "utf8");
console.log(`Synced ${HTML_PAGES.length} HTML pages, ${STATIC_DIRS.join("/")} -> public/static/, and public/favicon.ico`);
