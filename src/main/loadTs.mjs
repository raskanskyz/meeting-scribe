import fs from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

/** Run a main-process .ts file as CommonJS with `mocks` standing in for its
 *  imports (node: modules stay real), so tests execute the product code itself
 *  without Electron. Imports not in `mocks` read as an empty module. */
export function loadTs(file, mocks, globals = {}) {
  const source = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, {
    module, exports: module.exports, Buffer, console, setInterval, clearInterval, setTimeout, clearTimeout,
    ...globals,
    require: (id) => (id.startsWith("node:") ? require(id) : mocks[id] ?? {}),
  });
  return module.exports;
}
