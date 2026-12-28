import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { importFresh } from "./definitionModules.ts";
import { WorkflowDefinitionsLoadError } from "./WorkflowRuntime.ts";

/** The files in a folder of their own, and a fresh import of its `main.ts`. */
const folder = Effect.fn("folder")(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem
    .makeTempDirectoryScoped({ prefix: "t3-definition-modules-" })
    .pipe(Effect.flatMap(fileSystem.realPath));
  const write = Effect.fn("write")(function* (name: string, source: string) {
    yield* fileSystem.makeDirectory(path.dirname(path.join(directory, name)), { recursive: true });
    yield* fileSystem.writeFileString(path.join(directory, name), source);
  });
  yield* Effect.forEach(Object.entries(files), ([name, source]) => write(name, source));
  const imports = new Set<string>();
  return {
    write,
    imports: () => [...imports].map((file) => path.relative(directory, file)).toSorted(),
    load: Effect.tryPromise({
      try: () => importFresh(path.join(directory, "main.ts"), imports),
      catch: (cause) => new WorkflowDefinitionsLoadError({ module: "main.ts", cause }),
    }),
  };
});

// The loader rewrites imports and exports itself, so what the language promises of them is not a given.
it.effect("imports and exports mean what they do in Node", () =>
  Effect.gen(function* () {
    const { load, write, imports } = yield* folder({
      "main.ts": `import { basename } from "node:path"
import type { Shape } from "./types.ts"
import unnamed, { count, bump, self, tag, Kind, "a b" as odd, first, rest } from "./lib/forms.ts"
import * as all from "./lib/all.ts"
import { even } from "./lib/even.ts"
import value from "./lib/value.ts"
import legacy, { named } from "./lib/legacy.cjs"
import { named as passedOn } from "./lib/barrel.ts"
import data from "./lib/data.json" with { type: "json" }
const before = count
bump()
self()
const shadowed = ((count: number) => ({ count }))(10)
const late = await import("./lib/late.ts")
let refused = ""
try { (count as number) = 5 } catch (error) { refused = (error as Error).name }
export { count as again } from "./lib/forms.ts"
export const seen: Shape = {
  live: [before, count, { count }.count, shadowed.count],
  this: [self(), self?.(), tag\`x\`, new Kind().self()],
  names: [unnamed(), unnamed.name, odd, first, rest, value, late.default, late.waited],
  star: [Object.keys(all), all.inner.p],
  others: [legacy(), named, passedOn, data.n, basename(import.meta.filename), refused, even(10)],
}
`,
      "types.ts": `export type Shape = Record<string, ReadonlyArray<unknown>>;\n`,
      "lib/forms.ts": `export let count: number = 1
export const bump = () => { count += 1 }
export function self(this: unknown) { return this === undefined }
export function tag(this: unknown, strings: TemplateStringsArray) { return [this === undefined, strings[0]] }
export class Kind { self() { return this instanceof Kind } }
const odd = "odd"
export { odd as "a b" }
export const { first, list: [, ...rest] } = { first: "f", list: [1, 2, 3] }
export default function /* no name */ () { return "unnamed" /* here */ }
`,
      "lib/all.ts": `export * from "./p.ts";\nexport * as inner from "./p.ts";\nexport const q = "mine";\n`,
      "lib/p.ts": `export const p = "p", q = "theirs";\nexport default "not passed on";\n`,
      "lib/even.ts": `import { odd } from "./odd.ts";\nexport function even(n: number): boolean { return n === 0 || odd(n - 1); }\n`,
      "lib/odd.ts": `import { even } from "./even.ts";\nexport const hoisted = even(0);\nexport function odd(n: number): boolean { return n !== 0 && even(n - 1); }\n`,
      "lib/value.ts": `export default /* why */ (\n  "bracketed"\n);\n`,
      "lib/late.ts": `export const waited = await Promise.resolve("waited");\nexport default "late";\n`,
      "lib/legacy.cjs": `module.exports = () => "called";\nmodule.exports.named = require("node:path").basename(__filename);\n`,
      "lib/barrel.ts": `export * from "./legacy.cjs";\n`,
      "lib/data.json": `{ "n": 1 }`,
    });
    const loaded = yield* load;
    assert.deepStrictEqual(loaded.seen, {
      live: [1, 2, 2, 10],
      this: [true, true, [true, "x"], true],
      names: ["unnamed", "default", "odd", "f", [2, 3], "bracketed", "late", "waited"],
      star: [["inner", "p", "q"], "p"],
      others: ["called", "legacy.cjs", "legacy.cjs", 1, "main.ts", "TypeError", true],
    });
    assert.equal(loaded.again, 2);
    assert.includeMembers(imports(), ["lib/late.ts", "lib/odd.ts", "lib/data.json"]);

    // Every load runs every file again, with what it says now.
    yield* write("lib/data.json", `{ "n": 2 }`);
    yield* write("lib/p.ts", `export const p = "new", q = "theirs";\n`);
    const again = (yield* load).seen as Record<string, ReadonlyArray<unknown>>;
    assert.deepStrictEqual(again.live, [1, 2, 2, 10]);
    assert.deepStrictEqual([again.star?.[1], again.others?.[3]], ["new", 2]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("an error names the file and line it comes from", () =>
  Effect.gen(function* () {
    const { load, write } = yield* folder({
      "main.ts": `import type { A } from "./types.ts";
import {
  fail,
} from "./helper.ts";

const a: A = 1;
fail(a);
`,
      "helper.ts": `import { a } from "./a.ts";\n\nexport const fail = (n: number) => {\n  a(n);\n};\n`,
      "a.ts": `export const a = (n: number) => { throw new Error("no " + n); };\n`,
    });
    const placeOf = Effect.map(Effect.flip(load), ({ cause }) =>
      [...((cause as Error).stack ?? "").matchAll(/\/(\w+\.ts):(\d+)/g)]
        .filter(([, name]) => name !== "definitionModules.ts")
        .map(([, name, line]) => `${name}:${line}`),
    );
    assert.deepStrictEqual((yield* placeOf).slice(0, 3), ["a.ts:1", "helper.ts:4", "main.ts:7"]);
    yield* write("helper.ts", `export const other = 1;\n`);
    assert.equal((yield* placeOf)[0], "main.ts:3");
    yield* write("helper.ts", `export const other = 1;\n\nexport const fail = ;\n`);
    assert.equal((yield* placeOf)[0], "helper.ts:3");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
