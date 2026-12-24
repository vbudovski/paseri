// Wraps `safeParse`, `parse` and `is` of Schema.prototype so every call also runs the AOT-compiled entry and asserts
// the two results match. Skips schemas that can't AOT-compile (no validator means no parity check); other compile/eval
// failures surface as test errors.

import { PaseriError, Schema } from '@paseri/paseri';
import type { IR, IRGraph } from '@paseri/paseri/introspect';
import '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import { blankSourceFile } from 'ts-blank-space';
import { ResolutionError } from './resolver.ts';
import { durationUnits } from './state.ts';
import { toSource } from './toSource.ts';

// Pre-warmed module cache populated at aot-shadow load time via top-level `await`, so subsequent compiles look up
// these URLs synchronously. Add new entries here if a new test file imports from a URL the generated parity
// validator will reproduce.
const PASERI_LIB_INDEX_URL = new URL('../../paseri-lib/src/index.ts', import.meta.url).href;
// Fixture that resolver.test.ts references from refine predicates, so its imports are reproduced in generated modules.
const IMPORT_FIXTURES_URL = new URL('./_import-fixtures.ts', import.meta.url).href;
const moduleCache = new Map<string, unknown>([
    [PASERI_LIB_INDEX_URL, await import(PASERI_LIB_INDEX_URL)],
    [IMPORT_FIXTURES_URL, await import(IMPORT_FIXTURES_URL)],
    // Generated validators import the result/message contract from this subpath (keyed by the bare specifier the
    // generated `import` uses, which `bindImports` looks up verbatim).
    ['@paseri/paseri/internal', await import('@paseri/paseri/internal')],
    // Trusted by default, so callbacks may reference it (e.g. `p.ok` in a chain transformer).
    ['@paseri/paseri', await import('@paseri/paseri')],
    ['@paseri/paseri/locales', await import('@paseri/paseri/locales')],
]);

interface ParityParseResult {
    readonly ok: boolean;
    readonly value?: unknown;
    readonly issue?: unknown;
}

type CompiledValidator = (value: unknown, options?: { maxDepth?: number }) => ParityParseResult;

function containsUnsupported(ir: IR): boolean {
    if (ir.kind === 'unsupported') {
        return true;
    }
    switch (ir.kind) {
        case 'array':
        case 'set':
        case 'record':
            return containsUnsupported(ir.element);
        case 'map':
            return containsUnsupported(ir.key) || containsUnsupported(ir.value);
        case 'tuple':
            return ir.elements.some(containsUnsupported);
        case 'object':
            return Object.values(ir.fields).some(containsUnsupported);
        case 'union':
            return ir.members.some(containsUnsupported);
        case 'optional':
        case 'nullable':
        case 'default':
        case 'refine':
            return containsUnsupported(ir.inner);
        case 'chain':
            return containsUnsupported(ir.from) || containsUnsupported(ir.to);
        // `ref` is intentionally omitted: its target lives in `graph.named` and is walked separately by
        // `graphContainsUnsupported`, so recursing here would force an unresolved-reference lookup we don't have.
        default:
            return false;
    }
}

function graphContainsUnsupported(graph: IRGraph): boolean {
    if (containsUnsupported(graph.entry)) {
        return true;
    }
    return Object.values(graph.named).some(containsUnsupported);
}

type ThrowingValidator = (value: unknown, options?: { maxDepth?: number }) => unknown;

type CompiledIs = (value: unknown, options?: { maxDepth?: number }) => boolean;

// The generated module's exported `${name}` object surface, used by `compileStandardSync` to parity-check the
// emitted Standard Schema adapter and the `safeParse`/`parse`/`is` methods against the runtime schema.
interface CompiledStandard {
    readonly '~standard': {
        validate(
            value: unknown,
            options?: { libraryOptions?: { locale?: unknown } },
        ): { value?: unknown; issues?: unknown };
    };
    readonly safeParse: CompiledValidator;
    readonly parse: ThrowingValidator;
    readonly is: CompiledIs;
}

interface CompiledModule {
    readonly safeParse: CompiledValidator;
    readonly parse: ThrowingValidator;
    readonly is: CompiledIs;
    readonly standard: CompiledStandard;
}

// Two-level cache: `compiledCache` short-circuits repeat parses of the same schema object; `compiledByKey` pools
// compiled modules across structurally identical schemas (keyed by IR), so a schema rebuilt inside a fast-check
// property compiles once per distinct shape rather than once per iteration.
const compiledCache = new WeakMap<object, CompiledModule | null>();
const compiledByKey = new Map<string, CompiledModule | null>();

interface ResolvedImport {
    readonly localName: string;
    readonly value: unknown;
}

/**
 * Walks a source file's import declarations and pairs each binding with its pre-warmed module from `moduleCache`.
 * Returns `null` if any URL isn't cached, so the caller can treat the schema as an honest skip.
 */
function bindImports(sourceFile: ts.SourceFile): ResolvedImport[] | null {
    const result: ResolvedImport[] = [];
    for (const statement of sourceFile.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
            continue;
        }
        const url = statement.moduleSpecifier.text;
        const moduleNamespace = moduleCache.get(url) as (Record<string, unknown> & { default?: unknown }) | undefined;
        if (moduleNamespace === undefined) {
            return null;
        }
        const importClause = statement.importClause;
        if (importClause === undefined || importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
            continue;
        }
        if (importClause.name !== undefined) {
            result.push({ localName: importClause.name.text, value: moduleNamespace.default });
        }
        const namedBindings = importClause.namedBindings;
        if (namedBindings !== undefined) {
            if (ts.isNamespaceImport(namedBindings)) {
                result.push({ localName: namedBindings.name.text, value: moduleNamespace });
            } else if (ts.isNamedImports(namedBindings)) {
                for (const element of namedBindings.elements) {
                    if (element.isTypeOnly) {
                        continue;
                    }
                    const imported = element.propertyName?.text ?? element.name.text;
                    result.push({ localName: element.name.text, value: moduleNamespace[imported] });
                }
            }
        }
    }
    return result;
}

/**
 * Strips ES `import` declarations and `export` modifiers from `source` so the remainder can be wrapped in a
 * `new Function(...)` body. Operates on AST source ranges rather than a text regex, so an `export …` substring inside
 * a string-literal default — e.g. `.default('export function evil(){}')` — is left untouched.
 */
function stripModuleSyntax(source: string, sourceFile: ts.SourceFile): string {
    const ranges: { start: number; end: number }[] = [];
    for (const statement of sourceFile.statements) {
        if (ts.isImportDeclaration(statement)) {
            ranges.push({ start: statement.getStart(sourceFile), end: statement.end });
            continue;
        }
        // `export { _schema as Name }` is a statement, not an export *modifier*, so drop the whole thing —
        // the eval reads the validators by their internal names, not via the module export.
        if (ts.isExportDeclaration(statement)) {
            ranges.push({ start: statement.getStart(sourceFile), end: statement.end });
            continue;
        }
        const exportModifier = ts.canHaveModifiers(statement)
            ? ts.getModifiers(statement)?.find((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
            : undefined;
        if (exportModifier !== undefined) {
            ranges.push({ start: exportModifier.getStart(sourceFile), end: exportModifier.end });
        }
    }
    ranges.sort((a, b) => b.start - a.start);
    let result = source;
    for (const { start, end } of ranges) {
        result = result.slice(0, start) + result.slice(end);
    }
    return result;
}

/**
 * Structural cache key for a graph. `toSource` is a pure function of the graph, so equal keys mean byte-identical
 * modules that can share one compile — and `JSON.stringify` is far cheaper than deriving the key from `toSource`
 * output. bigint, dates, Temporal values and the numbers JSON can't hold (NaN, ±Infinity, -0) get a tagged encoding.
 * Returns `null` when the graph holds a value JSON can't represent faithfully (symbol/function/`undefined`, or a
 * `Set`/`Map`/`RegExp` default that stringifies to `{}` and so collides with any other of its kind) so the caller
 * compiles per instance rather than risk a key collision.
 */
function irCacheKey(graph: IRGraph): string | null {
    let faithful = true;
    const key = JSON.stringify(graph, function (this: Record<string, unknown>, name, value) {
        // `value` is already the text of a date or Temporal value.
        const original = this[name];
        if (original instanceof Temporal.Duration) {
            return `duration@:${durationUnits.map((unit) => original[unit])}`;
        }
        if (typeof value === 'string' && typeof original === 'object') {
            return `${Object.prototype.toString.call(original)}@:${value}`;
        }
        if (typeof value === 'bigint') {
            return `bigint@:${value}`;
        }
        if (typeof value === 'number' && !Number.isFinite(value)) {
            return `number@:${value}`;
        }
        if (Object.is(value, -0)) {
            return 'number@:-0';
        }
        if (
            typeof value === 'symbol' ||
            typeof value === 'function' ||
            value === undefined ||
            value instanceof Set ||
            value instanceof Map ||
            value instanceof RegExp
        ) {
            faithful = false;
        }
        return value;
    });
    return faithful ? key : null;
}

/**
 * Compiles a graph into its generated entries (`safeParse`, the throwing `parse`, `is`), evaluated via
 * `new Function(...)` rather than `import(data:...)`, because the patched `safeParse` and `is` run synchronously and
 * can't `await` a dynamic import. Returns `null` when the graph can't AOT-compile.
 */
function compileFromGraph(graph: IRGraph): CompiledModule | null {
    if (graphContainsUnsupported(graph)) {
        return null;
    }
    let source: string;
    try {
        source = toSource(graph, { name: 'Shadow' });
    } catch (error) {
        if (error instanceof ResolutionError) {
            return null;
        }
        throw error;
    }
    const parsedSource = ts.createSourceFile('_shadow.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const resolvedImports = bindImports(parsedSource);
    if (resolvedImports === null) {
        return null;
    }
    // `blankSourceFile` erases types in place on the already-parsed AST, far cheaper than `ts.transpileModule`'s
    // re-parse + transform/print. Its output is position-identical to the input, so the import/export ranges
    // `stripModuleSyntax` reads from `parsedSource` stay valid on the blanked text. Only erasable syntax is
    // handled; the emitter emits nothing else, so the `transpileModule` fallback is purely defensive.
    let unsupportedSyntax = false;
    const blanked = blankSourceFile(parsedSource, () => {
        unsupportedSyntax = true;
    });
    const transpiled = unsupportedSyntax
        ? ts.transpileModule(stripModuleSyntax(source, parsedSource), {
              compilerOptions: { target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext },
          }).outputText
        : stripModuleSyntax(blanked, parsedSource);
    const argNames = resolvedImports.map((entry) => entry.localName);
    const argValues = resolvedImports.map((entry) => entry.value);
    // `'use strict'` so the body matches the real generated module (an always-strict ES module) — without it a
    // `new Function` body runs sloppy, where a free-called refine/chain callback would see `globalThis` as `this`
    // instead of `undefined`, a divergence from both the runtime and the real AOT output.
    const factory = new Function(
        ...argNames,
        `'use strict';\n${transpiled}\nreturn { safeParse: safeParseShadow, parse: parseShadow, is: _isShadow, standard: _schema };`,
    );
    return factory(...argValues) as CompiledModule;
}

/**
 * Resolves the compiled module for a schema, caching the decision both per schema object and per IR shape (so
 * structurally identical schemas built at different call sites compile once). Returns `null` (cached) when the schema
 * can't AOT-compile, so subsequent parses short-circuit.
 */
function compileModule(schema: Schema<unknown>): CompiledModule | null {
    const cached = compiledCache.get(schema);
    if (cached !== undefined) {
        return cached;
    }
    const graph = schema.toIR();
    const key = irCacheKey(graph);
    if (key !== null) {
        const pooled = compiledByKey.get(key);
        if (pooled !== undefined) {
            compiledCache.set(schema, pooled);
            return pooled;
        }
    }
    const compiled = compileFromGraph(graph);
    if (key !== null) {
        compiledByKey.set(key, compiled);
    }
    compiledCache.set(schema, compiled);
    return compiled;
}

/** The generated `safeParse` entry, or `null` when the schema can't AOT-compile. Drives the parity patch. */
function compileSync(schema: Schema<unknown>): CompiledValidator | null {
    return compileModule(schema)?.safeParse ?? null;
}

/** The generated throwing `parse` entry, or `null` when the schema can't AOT-compile. */
function compileThrowingSync(schema: Schema<unknown>): ThrowingValidator | null {
    return compileModule(schema)?.parse ?? null;
}

/** The generated `is` entry, or `null` when the schema can't AOT-compile. Drives the `is` parity patch. */
function compileIsSync(schema: Schema<unknown>): CompiledIs | null {
    return compileModule(schema)?.is ?? null;
}

/** The generated `${name}` Standard Schema object (with its `safeParse`/`parse`/`is` methods), or `null` when the
 * schema can't AOT-compile. For the Standard Schema parity test, not the prototype patch. */
function compileStandardSync(schema: Schema<unknown>): CompiledStandard | null {
    return compileModule(schema)?.standard ?? null;
}

function deepEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
        return true;
    }
    if (a === null || b === null) {
        return false;
    }
    if (typeof a !== 'object' || typeof b !== 'object') {
        return false;
    }
    const aIsArray = Array.isArray(a);
    const bIsArray = Array.isArray(b);
    if (aIsArray !== bIsArray) {
        return false;
    }
    if (aIsArray && bIsArray) {
        if (a.length !== b.length) {
            return false;
        }
        return a.every((item, index) => deepEqual(item, b[index]));
    }
    // Set/Map parsers return new collections on the modified-element path, so reference equality (Object.is above)
    // doesn't fire; compare contents in iteration order (runtime and AOT both build from the input in input order).
    const aIsSet = a instanceof Set;
    const bIsSet = b instanceof Set;
    if (aIsSet !== bIsSet) {
        return false;
    }
    if (aIsSet && bIsSet) {
        if (a.size !== b.size) {
            return false;
        }
        const otherItems = [...b];
        return [...a].every((item, index) => deepEqual(item, otherItems[index]));
    }
    const aIsMap = a instanceof Map;
    const bIsMap = b instanceof Map;
    if (aIsMap !== bIsMap) {
        return false;
    }
    if (aIsMap && bIsMap) {
        if (a.size !== b.size) {
            return false;
        }
        const otherEntries = [...b];
        return [...a].every(([key, value], index) => {
            const [otherKey, otherValue] = otherEntries[index];
            return deepEqual(key, otherKey) && deepEqual(value, otherValue);
        });
    }
    // Dates and Temporal values hold their content in internal slots, not in keys.
    if (a instanceof Date || b instanceof Date) {
        return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime());
    }
    const [aTag, bTag] = [Object.prototype.toString.call(a), Object.prototype.toString.call(b)];
    if (aTag.startsWith('[object Temporal.') || bTag.startsWith('[object Temporal.')) {
        if (a instanceof Temporal.Duration && b instanceof Temporal.Duration) {
            // 1000 milliseconds and 1 second have the same text.
            return durationUnits.every((unit) => a[unit] === b[unit]);
        }
        return aTag === bTag && String(a) === String(b);
    }
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    if (aKeys.length !== bKeys.length) {
        return false;
    }
    return aKeys.every((key) => Object.hasOwn(bRecord, key) && deepEqual(aRecord[key], bRecord[key]));
}

// Sibling error order is NOT part of paseri's contract: the issue tree's `join` shape only reflects the order issues
// were accumulated (runtime: input-iteration order; AOT: schema order), and neither is a documented guarantee. Compare
// the SET of leaf errors (each keyed by its path + full leaf content), not the tree's exact shape. Genuine divergences
// still fail: a missing/extra error, wrong path, wrong code/leaf field, or a precedence difference like length-vs-element
// (a different leaf set, not a reordering).
//
// This lives apart from `deepEqual` on purpose. (1) `deepEqual` is also the value comparator, and order-insensitivity
// is wrong for values — a validated value shaped like an issue node (`{ type: 'join', left, right }`) must still
// compare strictly. (2) A literal "sort then compare" would need a serialisation sort key, which drops symbol-valued
// object keys (paseri supports symbol fields); matching via `deepEqual` per leaf handles symbols correctly.
function issuesEquivalent(a: unknown, b: unknown): boolean {
    const leaves = (node: unknown): { path: PropertyKey[]; leaf: unknown }[] => {
        const out: { path: PropertyKey[]; leaf: unknown }[] = [];
        const walk = (current: unknown, path: PropertyKey[]): void => {
            if (typeof current === 'object' && current !== null) {
                const typed = current as {
                    type?: unknown;
                    left?: unknown;
                    right?: unknown;
                    key?: PropertyKey;
                    child?: unknown;
                };
                if (typed.type === 'join') {
                    walk(typed.left, path);
                    walk(typed.right, path);
                    return;
                }
                if (typed.type === 'nest') {
                    walk(typed.child, [...path, typed.key as PropertyKey]);
                    return;
                }
            }
            out.push({ path, leaf: current });
        };
        walk(node, []);
        return out;
    };
    const flatA = leaves(a);
    const flatB = leaves(b);
    if (flatA.length !== flatB.length) {
        return false;
    }
    const remaining = [...flatB];
    for (const itemA of flatA) {
        const index = remaining.findIndex(
            (itemB) => deepEqual(itemA.path, itemB.path) && deepEqual(itemA.leaf, itemB.leaf),
        );
        if (index === -1) {
            return false;
        }
        remaining.splice(index, 1);
    }
    return true;
}

function describe(root: unknown): string {
    try {
        return JSON.stringify(root, (_key, value) => (typeof value === 'bigint' ? `${value}n` : value));
    } catch {
        return String(root);
    }
}

function divergenceError(
    schema: Schema<unknown>,
    reason: string,
    input: unknown,
    runtime: unknown,
    aot: unknown,
): Error {
    return new Error(
        `AOT parity divergence on ${schema.constructor.name} (${reason}); input=${describe(input)}\nruntime=${describe(runtime)}\nAOT=${describe(aot)}`,
    );
}

/**
 * Throws if the runtime and AOT results disagree on `ok`, the produced value (when both ok), or the issue (when both
 * failed). Caller is the patched `safeParse`; the exception surfaces in the test that triggered the parse.
 */
function assertParity(
    schema: Schema<unknown>,
    runtimeResult: ParityParseResult,
    aotResult: ParityParseResult,
    value: unknown,
): void {
    if (runtimeResult.ok !== aotResult.ok) {
        throw new Error(
            `AOT parity divergence on ${schema.constructor.name} (ok mismatch): runtime.ok=${runtimeResult.ok}, aot.ok=${aotResult.ok}; input=${describe(value)}`,
        );
    }
    if (runtimeResult.ok) {
        if (!deepEqual(runtimeResult.value, aotResult.value)) {
            throw divergenceError(schema, 'value mismatch', value, runtimeResult.value, aotResult.value);
        }
    } else if (!issuesEquivalent(runtimeResult.issue, aotResult.issue)) {
        throw divergenceError(schema, 'issue mismatch', value, runtimeResult.issue, aotResult.issue);
    }
}

type ParseOptions = Parameters<Schema<unknown>['safeParse']>[1];
type Entry = (value: unknown, options?: ParseOptions) => unknown;
/** Runs the runtime entry and the compiled one, and throws if they differ. */
type Shadow = (schema: Schema<unknown>, runtime: Entry, value: unknown, options?: ParseOptions) => unknown;

const shadowSafeParse: Shadow = (schema, runtime, value, options) => {
    const runtimeResult = runtime(value, options);
    const compiled = compileSync(schema);
    if (compiled !== null) {
        assertParity(schema, runtimeResult as ParityParseResult, compiled(value, options), value);
    }
    return runtimeResult;
};

/** Calls a throwing `parse`. An error that is not about the value, such as a bad `maxDepth`, is still thrown. */
function parseResult(
    parse: Entry,
    value: unknown,
    options?: ParseOptions,
): ParityParseResult & { error?: PaseriError } {
    try {
        return { ok: true, value: parse(value, options) };
    } catch (error) {
        if (error instanceof PaseriError) {
            // `_issue` is private. The messages do not have every property of an issue.
            return { ok: false, issue: (error as unknown as { _issue: unknown })._issue, error };
        }
        throw error;
    }
}

const shadowParse: Shadow = (schema, runtime, value, options) => {
    const runtimeResult = parseResult(runtime, value, options);
    const compiled = compileThrowingSync(schema);
    if (compiled !== null) {
        assertParity(schema, runtimeResult, parseResult(compiled, value, options), value);
    }
    if (runtimeResult.ok) {
        return runtimeResult.value;
    }
    throw runtimeResult.error;
};

const shadowIs: Shadow = (schema, runtime, value, options) => {
    const runtimeResult = runtime(value, options);
    const compiled = compileIsSync(schema);
    if (compiled !== null) {
        const aotResult = compiled(value, options);
        if (aotResult !== runtimeResult) {
            throw divergenceError(schema, 'is mismatch', value, runtimeResult, aotResult);
        }
    }
    return runtimeResult;
};

// Each entry is a getter returning a function bound to its schema, so the wrapper replaces the getter. Wrappers are
// cached per schema, so the patched getter keeps returning the same function, as the runtime one does. Read from
// anything but a schema (the prototype, a spy library's descriptor), the runtime getter returns one function that
// takes `this` at call time, and the wrapper does the same.
function shadowEntry(name: 'safeParse' | 'parse' | 'is', shadow: Shadow): void {
    const descriptor = Object.getOwnPropertyDescriptor(Schema.prototype, name);
    const runtimeGetter = descriptor?.get;
    if (runtimeGetter === undefined) {
        throw new Error(`aot-shadow expects Schema.prototype.${name} to be a getter`);
    }
    const unboundRuntime: Entry = runtimeGetter.call(Schema.prototype);
    const unboundShadowed = function (this: Schema<unknown>, value: unknown, options?: ParseOptions): unknown {
        return shadow(this, unboundRuntime.bind(this), value, options);
    };
    const shadowedEntries = new WeakMap<object, Entry>();
    Object.defineProperty(Schema.prototype, name, {
        ...descriptor,
        get(this: Schema<unknown>): Entry {
            const cached = shadowedEntries.get(this);
            if (cached !== undefined) {
                return cached;
            }
            const runtime: Entry = runtimeGetter.call(this);
            if (runtime === unboundRuntime) {
                return unboundShadowed;
            }
            const shadowed: Entry = (value, options) => shadow(this, runtime, value, options);
            shadowedEntries.set(this, shadowed);
            return shadowed;
        },
    });
}

shadowEntry('safeParse', shadowSafeParse);
shadowEntry('parse', shadowParse);
shadowEntry('is', shadowIs);

// Exposed for tests that must invoke the AOT validator directly — e.g. asserting it throws on an invalid maxDepth,
// which the patched safeParse above can't show because the runtime call throws first.
export {
    type CompiledIs,
    type CompiledStandard,
    type CompiledValidator,
    compileIsSync,
    compileStandardSync,
    compileSync,
    compileThrowingSync,
};
