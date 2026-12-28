import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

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

const CSS_BUNDLE_ORDER = ["tokens.css", "styles.css", "motion.css", "theme-override.css"];
const EXTRA_CSS_FILES = ["intro.css", "student-gz06.css"];

const FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
  '<rect width="32" height="32" rx="6" fill="#070404"/>' +
  '<path d="M8 8h16v4H12v3h10v3H12v2h12v4H8z" fill="#FF3D00"/>' +
  "</svg>";

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

function computeStaticAssetHashes() {
  const assetHashes = new Map();
  for (const file of walkFiles(PUBLIC_STATIC)) {
    if (!/\.(css|js)$/.test(file)) continue;
    const rel = path.relative(PUBLIC_STATIC, file).replaceAll("\\", "/");
    const webPath = `/static/${rel}`;
    const digest = crypto.createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 10);
    assetHashes.set(webPath, digest);
  }
  return assetHashes;
}

function rewriteHtmlAssetRefs(html, assetHashes) {
  return html.replace(/<(?:link|script)\b[^>]*>/gi, (tag) =>
    tag.replace(
      /\b(href|src)=(["'])(\/static\/[^"'?#]+\.(?:css|js))(?:\?[^"']*)?\2/gi,
      (attrMatch, attr, quote, webPath) => {
        const fileHash = assetHashes.get(webPath);
        return fileHash ? `${attr}=${quote}${webPath}?v=${fileHash}${quote}` : attrMatch;
      }
    )
  );
}

async function build() {
  if (existsSync(PUBLIC)) {
    rmSync(PUBLIC, { recursive: true, force: true });
  }
  mkdirSync(path.join(PUBLIC_STATIC, "css"), { recursive: true });
  mkdirSync(path.join(PUBLIC_STATIC, "js"), { recursive: true });
  mkdirSync(path.join(PUBLIC_STATIC, "vendor"), { recursive: true });

  // 1. Copy HTML pages + favicon
  for (const page of HTML_PAGES) {
    cpSync(path.join(FRONTEND, page), path.join(PUBLIC, page));
  }
  writeFileSync(path.join(PUBLIC, "favicon.ico"), FAVICON_SVG, "utf8");

  // 2. Build single combined & minified CSS bundle -> both frontend/css/app.min.css and public/static/css/app.min.css
  const combinedCss = CSS_BUNDLE_ORDER.map((name) =>
    readFileSync(path.join(FRONTEND, "css", name), "utf8")
  ).join("\n");
  const minBundle = await transform(combinedCss, { loader: "css", minify: true });
  writeFileSync(path.join(FRONTEND, "css", "app.min.css"), minBundle.code, "utf8");
  writeFileSync(path.join(PUBLIC_STATIC, "css", "app.min.css"), minBundle.code, "utf8");

  // Emit only page-scoped standalone CSS files (tokens/styles/motion/theme-override are already inside app.min.css)
  for (const name of EXTRA_CSS_FILES) {
    const srcCss = path.join(FRONTEND, "css", name);
    if (!existsSync(srcCss)) continue;
    const raw = readFileSync(srcCss, "utf8");
    const min = await transform(raw, { loader: "css", minify: true });
    writeFileSync(path.join(PUBLIC_STATIC, "css", name), min.code, "utf8");
  }

  // 3. Minify every JS module under frontend/js/** into public/static/js/** (preserving ESM structure)
  const jsFiles = walkFiles(path.join(FRONTEND, "js")).filter((f) => f.endsWith(".js"));
  let rawJsBytes = 0;
  let minJsBytes = 0;
  for (const srcFile of jsFiles) {
    const rel = path.relative(path.join(FRONTEND, "js"), srcFile);
    const outFile = path.join(PUBLIC_STATIC, "js", rel);
    mkdirSync(path.dirname(outFile), { recursive: true });
    const raw = readFileSync(srcFile, "utf8");
    rawJsBytes += Buffer.byteLength(raw, "utf8");
    const min = await transform(raw, {
      loader: "js",
      minify: true,
      format: "esm",
      target: "es2020",
    });
    minJsBytes += Buffer.byteLength(min.code, "utf8");
    writeFileSync(outFile, min.code, "utf8");
  }

  // 4. Copy vendor ESM bundles verbatim (already minified)
  cpSync(path.join(FRONTEND, "vendor"), path.join(PUBLIC_STATIC, "vendor"), { recursive: true });

  // 5. Compute per-file SHA-256 hashes (10 hex chars) and rewrite public/*.html static asset URLs with ?v=<hash>
  const assetHashes = computeStaticAssetHashes();
  for (const page of HTML_PAGES) {
    const htmlPath = path.join(PUBLIC, page);
    const htmlRaw = readFileSync(htmlPath, "utf8");
    const htmlVersioned = rewriteHtmlAssetRefs(htmlRaw, assetHashes);
    writeFileSync(htmlPath, htmlVersioned, "utf8");
  }

  // 6. Hash emitted public/ CSS + JS + HTML + favicon for content-versioned Service Worker cache busting
  const hash = crypto.createHash("sha256");
  const hashTargets = walkFiles(PUBLIC).filter((f) => /\.(css|js|html|ico)$/.test(f));
  for (const file of hashTargets) {
    hash.update(path.relative(PUBLIC, file).replaceAll("\\", "/"));
    hash.update(readFileSync(file));
  }
  const swBuildHash = hash.digest("hex").slice(0, 12);

  const swSource = readFileSync(path.join(FRONTEND, "sw.js"), "utf8").replaceAll(
    "__SW_BUILD_HASH__",
    swBuildHash
  );
  if (swSource.includes("__SW_BUILD_HASH__")) {
    throw new Error("Failed to replace __SW_BUILD_HASH__ in frontend/sw.js");
  }
  const swMin = await transform(swSource, {
    loader: "js",
    minify: true,
    format: "iife",
    target: "es2020",
  });
  if (swMin.code.includes("__SW_BUILD_HASH__")) {
    throw new Error("public/sw.js must not contain literal __SW_BUILD_HASH__");
  }
  writeFileSync(path.join(PUBLIC, "sw.js"), swMin.code, "utf8");

  console.log(
    `Built app.min.css (${Buffer.byteLength(combinedCss, "utf8")}B -> ${Buffer.byteLength(minBundle.code, "utf8")}B), ` +
      `${jsFiles.length} JS modules (${rawJsBytes}B -> ${minJsBytes}B), ` +
      `${assetHashes.size} hashed static assets, ` +
      `sw.js (hash=${swBuildHash}, ${Buffer.byteLength(swMin.code, "utf8")}B)`
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
