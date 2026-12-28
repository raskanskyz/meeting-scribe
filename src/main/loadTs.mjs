import fs from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);

/** Run a main-process .ts file as CommonJS with `mocks` standing in for its
 *  imports (a node: module stays real unless `mocks` names it), so tests
 *  execute the product code itself without Electron. Other imports not in
 *  `mocks` read as an empty module. */
export function loadTs(file, mocks, globals = {}) {
  const source = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(js, {
    module, exports: module.exports, Buffer, console, AbortController, setInterval, clearInterval, setTimeout, clearTimeout,
    ...globals,
    require: (id) => mocks[id] ?? (id.startsWith("node:") ? require(id) : {}),
  });
  return module.exports;
}
