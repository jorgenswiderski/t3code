// Turns the source of an ES module or CommonJS file into a plain function. Node keeps every ES
// module it ever imported, and has no way to let one go; a function is freed once nothing uses it.
//
// An ES module becomes a generator. Its first step hoists the functions and says what the module
// exports, as linking does; its second runs the code. Lines stay where they were, so an error
// names the right one.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- modules are read as Node reads them.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the format of a file follows its extension.
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import * as Acorn from "acorn";
import * as EslintScope from "eslint-scope";

/** What a compiled file reaches the rest of its load through. */
export interface ModuleLinks {
  /** The namespaces of what it imports, in the order of `CompiledModule.requests`. */
  readonly imported: Array<Record<string, unknown>>;
  readonly meta: ImportMeta;
  /** Every function of the file holds these links, so its compiled code is kept while one is used. */
  readonly compiled: unknown;
  readonly import: (specifier: unknown, options?: ImportCallOptions) => Promise<unknown>;
  /** Told each export with how to read it now, since an exported variable can change. */
  readonly exports: (exported: Record<string, () => unknown>) => void;
  /** Holds the value of `export default <expression>`, once that has run. */
  default?: { readonly default: unknown };
}

export interface ModuleRequest {
  readonly specifier: string;
  readonly attributes: Record<string, string>;
  /** The names it takes from that module, with where, to refuse one that is not there. */
  readonly names: Array<{ readonly name: string; readonly at: number }>;
  /** `export * from`: every name but the default is exported again. */
  star: boolean;
}

export type CompiledModule =
  | {
      readonly format: "module";
      readonly requests: ReadonlyArray<ModuleRequest>;
      readonly start: (links: ModuleLinks) => Generator<void> | AsyncGenerator<void>;
    }
  | {
      readonly format: "commonjs";
      readonly run: (
        links: Pick<ModuleLinks, "import">,
        exports: unknown,
        require: NodeJS.Require,
        module: NodeJS.Module,
        filename: string,
        dirname: string,
      ) => void;
    };

// The one name a compiled file has that its author did not write.
const LINKS = "__t3_workflow_module";
const DEFAULT = "__t3_workflow_default";

/** `error`, naming its place the way Node does for a file that does not parse. */
export const placeError = (error: Error, url: string, source: string, at: number): Error => {
  const before = source.slice(0, at).split(/\r\n|[\n\r\u2028\u2029]/);
  const text = source.split(/\r\n|[\n\r\u2028\u2029]/)[before.length - 1] ?? "";
  error.stack = `${url}:${before.length}\n${text}\n${" ".repeat(before.at(-1)?.length ?? 0)}^\n\n${error.stack ?? error.message}`;
  return error;
};

const parse = (source: string, sourceType: "module" | "commonjs") =>
  Acorn.parse(source, {
    ecmaVersion: "latest",
    sourceType,
    ranges: true,
    allowHashBang: true,
  });

type Edit = { readonly start: number; readonly end: number; readonly text: string };

/** `text` with nothing left but its line breaks. */
const lineBreaks = (text: string) => text.replace(/[^\n\r\u2028\u2029]/g, "");
/** Where the last of the leading `count` words and signs of `text` ends, past any comments. */
const endOfTokens = (text: string, count: number) => {
  const tokens = Acorn.tokenizer(text, { ecmaVersion: "latest" });
  let end = 0;
  for (let read = 0; read < count; read++) end = tokens.getToken().end;
  return end;
};

const applied = (source: string, edits: ReadonlyArray<Edit>) => {
  let result = "";
  let at = 0;
  for (const edit of edits.toSorted(
    (left, right) => left.start - right.start || left.end - right.end,
  )) {
    // Inside a statement that is replaced as a whole.
    if (edit.start < at) continue;
    result += source.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return result + source.slice(at);
};

const isNode = (value: unknown): value is Acorn.AnyNode =>
  typeof value === "object" && value !== null && typeof (value as Acorn.Node).type === "string";

/** Visits every node with its parent, and whether it runs as the file itself does. */
const walk = (
  node: Acorn.AnyNode,
  visit: (node: Acorn.AnyNode, parent: Acorn.AnyNode | undefined, topLevel: boolean) => void,
  parent?: Acorn.AnyNode,
  topLevel = true,
) => {
  visit(node, parent, topLevel);
  const inside =
    topLevel &&
    node.type !== "FunctionDeclaration" &&
    node.type !== "FunctionExpression" &&
    node.type !== "ArrowFunctionExpression";
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) walk(child, visit, node, inside);
    }
  }
};

const nameOf = (node: Acorn.Identifier | Acorn.Literal) =>
  node.type === "Identifier" ? node.name : String(node.value);

/** What `import(…)` and `import.meta` become, in either format. */
const hostEdits = (node: Acorn.AnyNode): ReadonlyArray<Edit> =>
  node.type === "ImportExpression"
    ? [{ start: node.start, end: node.start + "import".length, text: `${LINKS}.import` }]
    : node.type === "MetaProperty" && node.meta.name === "import"
      ? [{ start: node.start, end: node.end, text: `${LINKS}.meta` }]
      : [];

/** `source`, whose first line follows `before`, as the body of a function of `parameters`. */
const compiled = (
  url: string,
  parameters: ReadonlyArray<string>,
  before: string,
  source: string,
  after: string,
): unknown =>
  NodeVM.compileFunction(
    // A `#!` line is a comment only at the very start of a file.
    `${before}${source.replace(/^#!/, "//")}${after}`,
    [...parameters],
    { filename: url, columnOffset: -before.length },
  );

const compileCommonJs = (url: string, source: string, program: Acorn.Program): CompiledModule => {
  const edits: Array<Edit> = [];
  walk(program, (node) => edits.push(...hostEdits(node)));
  return {
    format: "commonjs",
    run: compiled(
      url,
      [LINKS, "exports", "require", "module", "__filename", "__dirname"],
      "",
      applied(source, edits),
      "",
    ) as Extract<CompiledModule, { format: "commonjs" }>["run"],
  };
};

const compileModule = (url: string, source: string, program: Acorn.Program): CompiledModule => {
  const edits: Array<Edit> = [];
  const requests: Array<ModuleRequest> = [];
  const requested = new Map<string, number>();
  /** Where in `imported` the module of an `import` or `export … from` is. */
  const request = (
    node: Acorn.ImportDeclaration | Acorn.ExportNamedDeclaration | Acorn.ExportAllDeclaration,
  ) => {
    const specifier = String(node.source?.value);
    const attributes = Object.fromEntries(
      (node.attributes ?? []).map((attribute) => [
        nameOf(attribute.key),
        String(attribute.value.value),
      ]),
    );
    const key = JSON.stringify([specifier, attributes]);
    const known = requested.get(key);
    if (known !== undefined) return known;
    requested.set(key, requests.length);
    return requests.push({ specifier, attributes, names: [], star: false }) - 1;
  };
  const read = (from: number, name: string) =>
    `${LINKS}.imported[${from}][${JSON.stringify(name)}]`;
  // A semicolon, or the lines around the statement could join into one expression.
  const drop = (node: Acorn.Node) =>
    edits.push({
      start: node.start,
      end: node.end,
      text: `;${source.slice(node.start + 1, node.end).replace(/[^\n\r\u2028\u2029]/g, " ")}`,
    });

  // What a file imports runs in the order it is written, whether by `import` or `export … from`.
  for (const statement of program.body) {
    if ("source" in statement && statement.source) request(statement);
  }

  /** Each name an `import` declares, with what it reads instead. */
  const importedAs = new Map<string, string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = request(statement);
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        importedAs.set(specifier.local.name, `${LINKS}.imported[${from}]`);
        continue;
      }
      const name = specifier.type === "ImportSpecifier" ? nameOf(specifier.imported) : "default";
      requests[from]?.names.push({ name, at: specifier.start });
      importedAs.set(specifier.local.name, read(from, name));
    }
    drop(statement);
  }

  const exported = new Map<string, string>();
  let setup = "";
  const exportLocal = (name: string, local: string) =>
    exported.set(name, importedAs.get(local) ?? local);
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      const from = request(statement);
      const target = requests[from];
      if (statement.exported) {
        exported.set(nameOf(statement.exported), `${LINKS}.imported[${from}]`);
      } else if (target !== undefined) target.star = true;
      drop(statement);
    } else if (statement.type === "ExportNamedDeclaration") {
      const { declaration } = statement;
      if (declaration) {
        edits.push({
          start: statement.start,
          end: declaration.start,
          text: lineBreaks(source.slice(statement.start, declaration.start)),
        });
        // `export` goes, and what it declares stays: every name in it, however it is destructured.
        for (const name of declaredNames(declaration)) exportLocal(name, name);
        continue;
      }
      const from = statement.source ? request(statement) : undefined;
      for (const specifier of statement.specifiers) {
        const local = nameOf(specifier.local);
        if (from === undefined) {
          exportLocal(nameOf(specifier.exported), local);
          continue;
        }
        requests[from]?.names.push({ name: local, at: specifier.start });
        exported.set(nameOf(specifier.exported), read(from, local));
      }
      drop(statement);
    } else if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      const before = source.slice(statement.start, declaration.start);
      const named =
        (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") &&
        declaration.id
          ? declaration.id.name
          : undefined;
      if (named !== undefined || declaration.type === "FunctionDeclaration") {
        edits.push({ start: statement.start, end: declaration.start, text: lineBreaks(before) });
        exportLocal("default", named ?? DEFAULT);
        if (named !== undefined || declaration.type !== "FunctionDeclaration") continue;
        // `async`, `function` and `*`.
        const words = 1 + Number(declaration.async) + Number(declaration.generator);
        const at = declaration.start + endOfTokens(source.slice(declaration.start), words);
        edits.push({ start: at, end: at, text: ` ${DEFAULT} ` });
        setup = `Object.defineProperty(${DEFAULT}, "name", { value: "default" }); `;
        continue;
      }
      const exportDefault = endOfTokens(before, 2);
      // As a property called `default`, a function or class without a name gets that one. What
      // follows `default` stays: a bracket around the value is not part of the value.
      edits.push({
        start: statement.start,
        end: declaration.start,
        text: `${LINKS}.default = { default: ${lineBreaks(before.slice(0, exportDefault))}${before.slice(exportDefault)}`,
      });
      const end = source[statement.end - 1] === ";" ? statement.end - 1 : statement.end;
      edits.push({ start: end, end, text: " };" });
      exported.set("default", `${LINKS}.default.default`);
    }
  }

  let awaits = false;
  const shorthand = new Set<number>();
  const called = new Set<number>();
  const opening = new Set<number>();
  walk(program, (node, parent, topLevel) => {
    edits.push(...hostEdits(node));
    if (
      topLevel &&
      (node.type === "AwaitExpression" ||
        (node.type === "ForOfStatement" && node.await) ||
        (node.type === "VariableDeclaration" && node.kind === "await using"))
    ) {
      awaits = true;
    }
    if (node.type === "Property" && node.shorthand) shorthand.add(node.value.start);
    const callee =
      node.type === "CallExpression"
        ? node.callee
        : node.type === "TaggedTemplateExpression"
          ? node.tag
          : undefined;
    if (callee?.type === "Identifier") called.add(callee.start);
    if (
      node.type === "ExpressionStatement" &&
      (parent?.type === "Program" ||
        parent?.type === "BlockStatement" ||
        parent?.type === "StaticBlock" ||
        parent?.type === "SwitchCase")
    ) {
      opening.add(node.start);
    }
  });

  // An imported name is read from its module each time, so a change to it is seen here too.
  const scopes = EslintScope.analyze(program as Parameters<typeof EslintScope.analyze>[0], {
    ecmaVersion: 2026,
    sourceType: "module",
    ignoreEval: true,
    childVisitorKeys: { ImportExpression: ["source", "options"] },
  });
  for (const variable of scopes.globalScope?.childScopes[0]?.variables ?? []) {
    const instead = importedAs.get(variable.name);
    if (instead === undefined) continue;
    for (const { identifier } of variable.references) {
      const { start, end } = identifier as unknown as Acorn.Node;
      // Called as `module.name()`, the function would get the module as its `this`. The bracket
      // that avoids it could continue the line above, hence the semicolon.
      const value = called.has(start) ? `${opening.has(start) ? ";" : ""}(0, ${instead})` : instead;
      edits.push({
        start,
        end,
        text: shorthand.has(start) ? `${variable.name}: ${value}` : value,
      });
    }
  }

  const getters = [...exported].map(([name, value]) => `[${JSON.stringify(name)}]: () => ${value}`);
  const make = compiled(
    url,
    [LINKS],
    `"use strict"; return ${awaits ? "async " : ""}function* () { ${LINKS}.exports({ ${getters.join(", ")} }); ${setup}yield; `,
    applied(source, edits),
    "\n}",
  ) as (links: ModuleLinks) => () => Generator<void> | AsyncGenerator<void>;
  return { format: "module", requests, start: (links) => make(links).call(undefined) };
};

const declaredNames = (node: Acorn.AnyNode | null): ReadonlyArray<string> => {
  switch (node?.type) {
    case "Identifier":
      return [node.name];
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return declaredNames(node.id);
    case "VariableDeclaration":
      return node.declarations.flatMap((declarator) => declaredNames(declarator.id));
    case "ObjectPattern":
      return node.properties.flatMap((property) =>
        declaredNames(property.type === "Property" ? property.value : property.argument),
      );
    case "ArrayPattern":
      return node.elements.flatMap(declaredNames);
    case "RestElement":
      return declaredNames(node.argument);
    case "AssignmentPattern":
      return declaredNames(node.left);
    default:
      return [];
  }
};

/** Which of the two a file is by its extension or its package, if either says. */
export const formatOf = (file: string): "module" | "commonjs" | undefined => {
  const extension = NodePath.extname(file);
  if (extension === ".mts" || extension === ".mjs") return "module";
  if (extension === ".cts" || extension === ".cjs") return "commonjs";
  for (let folder = NodePath.dirname(file); ; folder = NodePath.dirname(folder)) {
    const manifest = NodePath.join(folder, "package.json");
    if (NodeFS.existsSync(manifest)) {
      const { type } = JSON.parse(NodeFS.readFileSync(manifest, "utf8")) as {
        readonly type?: unknown;
      };
      return type === "module" || type === "commonjs" ? type : undefined;
    }
    if (folder === NodePath.dirname(folder)) return undefined;
  }
};

export const compile = (
  file: string,
  url: string,
  contents: string,
  format: ReturnType<typeof formatOf>,
): CompiledModule => {
  const written = contents.replace(/^\uFEFF/, "");
  // Types become spaces, so everything else stays at its line and column.
  const source = /\.[cm]?ts$/.test(file)
    ? NodeModule.stripTypeScriptTypes(written, { sourceUrl: url }).replace(
        /\n\n\/\/# sourceURL=.*$/,
        "",
      )
    : written;
  let commonJs: Acorn.Program | undefined;
  if (format !== "module") {
    try {
      commonJs = parse(source, "commonjs");
    } catch (error) {
      // With nothing to say which it is, a file that only parses as an ES module is one.
      if (format === "commonjs") throw syntaxError(error, url, source);
    }
  }
  if (commonJs !== undefined) return compileCommonJs(url, source, commonJs);
  let program: Acorn.Program;
  try {
    program = parse(source, "module");
  } catch (error) {
    throw syntaxError(error, url, source);
  }
  return compileModule(url, source, program);
};

const syntaxError = (error: unknown, url: string, source: string) => {
  if (!(error instanceof SyntaxError) || !("pos" in error)) return error;
  return placeError(
    new SyntaxError(error.message.replace(/ \(\d+:\d+\)$/, "")),
    url,
    source,
    Number(error.pos),
  );
};
