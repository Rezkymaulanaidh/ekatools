// Zero-dependency static build: copies src/ into dist/.
// `FAIL_BUILD=1` makes the build exit non-zero so deploy failure handling can be exercised.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

if (process.env.FAIL_BUILD === "1") {
  console.error("build: simulated build failure (FAIL_BUILD=1)");
  process.exit(1);
}

const root = join(import.meta.dir, "..");
const src = join(root, "src", "index.html");
const out = join(root, "dist", "index.html");
if (!existsSync(src)) {
  console.error(`build: missing source ${src}`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });
copyFileSync(src, out);
console.log(`build: wrote ${out}`);
