import { cp, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, "node_modules", "pdfjs-dist");
const destination = join(root, "dist", "vendor", "pdfjs");
await mkdir(destination, { recursive: true });
for (const name of ["pdf.min.mjs", "pdf.worker.min.mjs"])
  await cp(join(source, "build", name), join(destination, name));
await cp(join(source, "LICENSE"), join(destination, "LICENSE"));
for (const name of ["cmaps", "standard_fonts", "wasm"])
  await cp(join(source, name), join(destination, name), { recursive: true });
