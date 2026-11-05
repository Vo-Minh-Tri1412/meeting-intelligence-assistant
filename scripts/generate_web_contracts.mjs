// Resolve the generator from the web package rather than a global install.
import { createRequire } from "node:module";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "apps/frontend/package.json"));
const { compile } = require("json-schema-to-typescript");
const schemaPath = path.join(root, "packages/contracts/generated/json_schema/transcript.schema.json");
const destination = path.join(root, "apps/frontend/src/shared/contracts.generated.ts");
const schema = JSON.parse(await readFile(schemaPath, "utf8"));
const output = await compile(schema, "TranscriptSegment", {
  bannerComment: "/* Generated from the shared Python contract. Do not edit manually. */",
  additionalProperties: false,
});
if (process.argv.includes("--check")) {
  let existing;
  try { existing = await readFile(destination, "utf8"); }
  catch { throw new Error("Generated web contract is missing. Run contracts:generate."); }
  if (existing !== output) throw new Error("Generated web contract is stale. Run contracts:generate.");
  process.stdout.write("Web contract is up to date.\n");
} else {
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, output, "utf8");
  process.stdout.write("Generated web contract.\n");
}
