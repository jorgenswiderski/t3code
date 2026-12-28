// Imports a workflow file and its helpers as they are on disk now, in modules of their own that
// are freed once nothing uses what they defined. Node resolves every import, and loads packages
// and its own modules once for the whole process.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- modules are read as Node reads them.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- a CommonJS file is told its folder.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  compile,
  type CompiledModule,
  formatOf,
  type ModuleLinks,
  placeError,
} from "./definitionModuleSource.ts";

type Namespace = Record<string, unknown>;

/** Thrown out of Node's import when it resolved to a file that is loaded here instead. */
class LocalFile {
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
}

/** Packages do not change while the server runs, so they stay Node's to load. */
const isLocal = (url: string) => /^file:[^?#]*$/.test(url) && !url.includes("/node_modules/");

interface Request {
  readonly specifier: string;
  readonly parentURL: string;
  /** Only where it is, whatever it is. */
  readonly locate?: true;
}

// Shaped as an address, which Vitest hands on to Node instead of looking for it itself.
const REQUEST = "workflow://";
let resolving: NodeModule.ModuleHooks | undefined;
/** The specifier that has Node resolve `request` as the file at its `parentURL` would. */
const asNodeSpecifier = (request: Request) => {
  resolving ??= NodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith(REQUEST)) return next(specifier, context);
      const asked = JSON.parse(decodeURIComponent(specifier.slice(REQUEST.length))) as Request;
      const resolved = next(asked.specifier, { ...context, parentURL: asked.parentURL });
      if (!asked.locate && isLocal(resolved.url)) throw new LocalFile(resolved.url);
      return resolved;
    },
  });
  return `${REQUEST}${encodeURIComponent(JSON.stringify(request))}`;
};

/** Node's own import of `request`, unless that is a local file. */
const importWithNode = async (
  request: Request,
  options: ImportCallOptions,
): Promise<Namespace | LocalFile> => {
  try {
    return (await import(/* @vite-ignore */ asNodeSpecifier(request), options)) as Namespace;
  } catch (error) {
    if (error instanceof LocalFile) return error;
    throw error;
  }
};

interface LoadedModule {
  readonly url: string;
  readonly source: string;
  readonly compiled: CompiledModule;
  readonly namespace: Namespace;
  /** What it imports, in the order of the requests in its code. */
  readonly imported: Array<LoadedModule | Namespace>;
  readonly links: ModuleLinks;
  /** Runs its code, once it is linked. */
  run: () => unknown;
  /** What it waits for before its own code runs. */
  waitsFor: LoadedModule | undefined;
  /** Settles once its code has run. */
  evaluated: Promise<void> | undefined;
  done: boolean;
}

const namespaceOf = () =>
  Object.defineProperty(Object.create(null) as Namespace, Symbol.toStringTag, { value: "Module" });
const define = (namespace: Namespace, name: string, get: () => unknown) => {
  Object.defineProperty(namespace, name, { enumerable: true, configurable: true, get });
};
/** The names of a namespace come in order, however they were added. */
const sortNames = (namespace: Namespace) => {
  for (const name of Object.keys(namespace).toSorted()) {
    const property = Object.getOwnPropertyDescriptor(namespace, name);
    if (property === undefined) continue;
    delete namespace[name];
    Object.defineProperty(namespace, name, property);
  }
};

interface CompiledFile {
  readonly source: string;
  readonly format: ReturnType<typeof formatOf>;
  readonly module: CompiledModule;
}
/**
 * The code of each file as last compiled, while something still uses it. Workflow files share most
 * of their helpers, and compiling holds up the server.
 */
const compiledFiles = new Map<string, WeakRef<CompiledFile>>();
const compileFile = (path: string, url: string): CompiledFile => {
  const source = NodeFS.readFileSync(path, "utf8");
  const format = formatOf(path);
  const known = compiledFiles.get(path)?.deref();
  if (known?.source === source && known.format === format) return known;
  const file = { source, format, module: compile(path, url, source, format) };
  compiledFiles.set(path, new WeakRef(file));
  return file;
};

const CODE = /\.[cm]?[jt]s$/;
// Tells Node one loading from the next, for the kinds of file it still loads here.
let nodeLoads = 0;

/**
 * Imports `file` and every local file it imports, afresh. `imports` collects those files,
 * including ones that could not be found.
 */
export const importFresh = async (file: string, imports: Set<string>): Promise<Namespace> => {
  const modules = new Map<string, Promise<LoadedModule>>();
  const loadedModules = new Set<LoadedModule>();
  const data = new Map<string, Namespace>();
  const isLoaded = (value: LoadedModule | Namespace): value is LoadedModule =>
    loadedModules.has(value as LoadedModule);

  const request = async (
    specifier: string,
    parentURL: string,
    attributes: Record<string, string>,
  ): Promise<LoadedModule | Namespace> => {
    const options = { with: attributes };
    let resolved: Namespace | LocalFile;
    try {
      resolved = await importWithNode({ specifier, parentURL }, options);
    } catch (error) {
      // A local file not created yet: kept with the rest, so creating it reaches the rescan.
      if (/^\.{0,2}\//.test(specifier)) {
        imports.add(NodeURL.fileURLToPath(new URL(specifier, parentURL)));
      }
      throw error;
    }
    if (!(resolved instanceof LocalFile)) return resolved;
    const path = NodeURL.fileURLToPath(resolved.url);
    imports.add(path);
    if (CODE.test(path) && Object.keys(attributes).length === 0) return load(resolved.url);
    if (path.endsWith(".json") && attributes.type === "json") {
      const known = data.get(path);
      if (known !== undefined) return known;
      const namespace = namespaceOf();
      const value: unknown = parseJson(path);
      define(namespace, "default", () => value);
      data.set(path, namespace);
      return namespace;
    }
    // What is left, such as WebAssembly, Node loads or refuses.
    return (await import(
      /* @vite-ignore */ `${resolved.url}?${++nodeLoads}`,
      options
    )) as Namespace;
  };

  const load = (url: string) => {
    const known = modules.get(url);
    if (known !== undefined) return known;
    const loading = read(url);
    modules.set(url, loading);
    return loading;
  };

  const read = async (url: string): Promise<LoadedModule> => {
    const path = NodeURL.fileURLToPath(url);
    const file = compileFile(path, url);
    const { source, module: compiled } = file;
    const namespace = namespaceOf();
    const importFrom = async (specifier: unknown, options?: ImportCallOptions) => {
      const target = await request(String(specifier), url, { ...options?.with });
      if (!isLoaded(target)) return target;
      await link(target);
      await evaluate(target);
      return target.namespace;
    };
    const links: ModuleLinks = {
      imported: [],
      compiled: file,
      meta: {
        dirname: NodePath.dirname(path),
        filename: path,
        main: false,
        url,
        resolve: (specifier: string) => {
          const located = import.meta.resolve(
            asNodeSpecifier({ specifier, parentURL: url, locate: true }),
          );
          if (isLocal(located)) imports.add(NodeURL.fileURLToPath(located));
          return located;
        },
      } as ImportMeta,
      import: importFrom,
      exports: (exported) => {
        for (const [name, get] of Object.entries(exported)) define(namespace, name, get);
        sortNames(namespace);
      },
    };
    const loaded: LoadedModule = {
      url,
      source,
      compiled,
      namespace,
      imported: [],
      links,
      run: () => undefined,
      waitsFor: undefined,
      evaluated: undefined,
      done: false,
    };
    loadedModules.add(loaded);
    if (compiled.format === "commonjs") {
      loaded.run = () => {
        const module = new NodeModule.Module(path);
        module.filename = path;
        module.paths = (
          NodeModule.Module as unknown as { _nodeModulePaths: (from: string) => Array<string> }
        )._nodeModulePaths(NodePath.dirname(path));
        const require = NodeModule.createRequire(url);
        compiled.run.call(
          module.exports,
          links,
          module.exports,
          require,
          module,
          path,
          NodePath.dirname(path),
        );
        const exported: unknown = module.exports;
        if ((typeof exported === "object" && exported !== null) || typeof exported === "function") {
          for (const name of Object.keys(exported)) {
            define(namespace, name, () => (exported as Namespace)[name]);
          }
        }
        define(namespace, "default", () => exported);
        define(namespace, "module.exports", () => exported);
        sortNames(namespace);
      };
    }
    return loaded;
  };

  const linked = new Set<LoadedModule>();
  // One at a time: two imports made while the code runs can share modules.
  let linking: Promise<unknown> = Promise.resolve();
  /** Loads everything `module` imports, then lets each module say what it exports. */
  const link = (module: LoadedModule) => {
    const linkNow = async () => {
      const graph = new Set<LoadedModule>();
      try {
        await gather(module, graph);
        for (const each of graph) {
          if (each.compiled.format === "commonjs") continue;
          const body = each.compiled.start(each.links);
          for (const target of each.imported) {
            each.links.imported.push(isLoaded(target) ? target.namespace : target);
          }
          void body.next();
          each.run = () => body.next();
        }
        for (const each of graph) exportStars(each, new Set());
        for (const each of graph) checkNames(each, false);
      } catch (error) {
        // Left unlinked, so importing one of them again fails again instead of running nothing.
        for (const each of graph) {
          linked.delete(each);
          each.imported.length = 0;
          each.links.imported.length = 0;
        }
        throw error;
      }
    };
    const result = linking.then(linkNow);
    linking = result.catch(() => undefined);
    return result;
  };

  const gather = async (module: LoadedModule, graph: Set<LoadedModule>): Promise<void> => {
    if (linked.has(module)) return;
    linked.add(module);
    graph.add(module);
    if (module.compiled.format === "commonjs") return;
    for (const { specifier, attributes } of module.compiled.requests) {
      const target = await request(specifier, module.url, attributes);
      module.imported.push(target);
      if (isLoaded(target)) await gather(target, graph);
    }
  };

  /** Adds what `export * from` passes on: every name but the default that the module lacks. */
  const exportStars = (module: LoadedModule, visited: Set<LoadedModule>) => {
    if (module.compiled.format === "commonjs" || module.done || visited.has(module)) return;
    visited.add(module);
    module.compiled.requests.forEach(({ star }, at) => {
      const target = module.imported[at];
      if (!star || target === undefined) return;
      if (isLoaded(target)) exportStars(target, visited);
      const from = isLoaded(target) ? target.namespace : target;
      for (const name of Object.keys(from)) {
        if (name === "default" || name === "module.exports" || name in module.namespace) continue;
        define(module.namespace, name, () => from[name]);
      }
      sortNames(module.namespace);
    });
  };

  /** Whether what `module` exports shows only once CommonJS code has run. */
  const exportsCommonJs = (module: LoadedModule, visited = new Set<LoadedModule>()): boolean => {
    if (module.compiled.format === "commonjs") return true;
    if (visited.has(module)) return false;
    visited.add(module);
    return module.compiled.requests.some(({ star }, at) => {
      const target = module.imported[at];
      return star && target !== undefined && isLoaded(target) && exportsCommonJs(target, visited);
    });
  };

  /** Refuses an import of a name its module does not export. */
  const checkNames = (module: LoadedModule, ran: boolean) => {
    if (module.compiled.format === "commonjs") return;
    module.compiled.requests.forEach(({ specifier, names }, at) => {
      const target = module.imported[at];
      if (target === undefined) return;
      if (isLoaded(target) && (ran ? !target.done : exportsCommonJs(target))) return;
      const from = isLoaded(target) ? target.namespace : target;
      const missing = names.find(({ name }) => !(name in from));
      if (missing === undefined) return;
      throw placeError(
        new SyntaxError(
          `The requested module '${specifier}' does not provide an export named '${missing.name}'`,
        ),
        module.url,
        module.source,
        missing.at,
      );
    });
  };

  /** Whether `module` in turn waits for `other`, as when they import each other. */
  const waitsFor = (module: LoadedModule, other: LoadedModule) => {
    for (let at: LoadedModule | undefined = module; at !== undefined; at = at.waitsFor) {
      if (at === other) return true;
    }
    return false;
  };

  /** Runs `module` after everything it imports, all in one go unless a file awaits. */
  const evaluate = async (module: LoadedModule) => {
    module.evaluated ??= (async () => {
      for (const target of module.imported) {
        if (!isLoaded(target) || target.done || waitsFor(target, module)) continue;
        module.waitsFor = target;
        const evaluated = evaluate(target);
        if (!target.done) await evaluated;
      }
      module.waitsFor = undefined;
      exportStars(module, new Set());
      checkNames(module, true);
      const running = module.run();
      if (running instanceof Promise) await running;
      module.done = true;
      Object.freeze(module.namespace);
    })();
    await module.evaluated;
  };

  for (const [path, compiled] of compiledFiles) {
    if (compiled.deref() === undefined) compiledFiles.delete(path);
  }
  const url = NodeURL.pathToFileURL(NodeFS.realpathSync(file)).href;
  const entry = await load(url);
  await link(entry);
  await evaluate(entry);
  return entry.namespace;
};

const parseJson = (path: string): unknown => {
  try {
    return JSON.parse(NodeFS.readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if (error instanceof Error) error.message = `${path}: ${error.message}`;
    throw error;
  }
};
