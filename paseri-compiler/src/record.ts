/**
 * Internal support for `@paseri/vite-plugin` and `@paseri/compiler/register`. NOT part of the public API: no stability
 * guarantees, do not import directly.
 *
 * @internal
 * @module
 */

// A refine/chain callback's `toString()` can't be trusted at compile time: Vite's module runner and other loaders
// rewrite references to imports before a module runs, and the function itself can't say which file defined it. So
// `recordCallbackSources` labels callbacks before the module runs, and introspect reads the labels in place of
// `toString()` and the call site.
import { Buffer } from 'node:buffer';
import { pathToFileURL } from 'node:url';
import { TraceMap, traceSegment } from '@jridgewell/trace-mapping';
import ts from '@typescript/typescript6';
import { blankSourceFile } from 'ts-blank-space';
import { anchorOf } from './anchor.ts';

// Must match the keys paseri-lib's `introspect/_callback.ts` reads.
const CALLBACK_SOURCE_KEY = 'paseri.callbackSource';
const CALLBACK_FILE_KEY = 'paseri.callbackFile';
const CALLBACK_POSITION_KEY = 'paseri.callbackPosition';
const CALLBACK_ARGUMENT_INDEX: ReadonlyMap<string, number> = new Map([
    ['refine', 0],
    ['chain', 1],
]);

interface Range {
    readonly start: number;
    readonly end: number;
}

interface Edit extends Range {
    readonly text: string;
}

// A line and column in the labelled file, both from 1.
interface Position {
    readonly line: number;
    readonly column: number;
}

/** How {@link recordCallbackSources} reads the module it labels. */
interface RecordOptions {
    /** Whether `code` is TypeScript, rather than JavaScript a loader has already stripped the types from. */
    readonly typescript: boolean;
    /**
     * Reads the source map from `code` back to the file, when the tool that transformed it hands one over rather than
     * leaving it in a `//# sourceMappingURL=` comment.
     */
    readonly sourceMap?: () => string;
}

// Type assertions, and the parentheses `as` or `satisfies` need, wrap a function without changing it.
function unwrap(expression: ts.Expression): ts.Expression {
    let current = expression;
    while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isNonNullExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

function functionLiteral(expression: ts.Expression | undefined): ts.ArrowFunction | ts.FunctionExpression | undefined {
    const node = expression === undefined ? undefined : unwrap(expression);
    return node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) ? node : undefined;
}

function inlineCallback(node: ts.Node): ts.ArrowFunction | ts.FunctionExpression | undefined {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
        return undefined;
    }
    const method = node.expression.name;
    const index = ts.isIdentifier(method) ? CALLBACK_ARGUMENT_INDEX.get(method.text) : undefined;
    return index === undefined ? undefined : functionLiteral(node.arguments[index]);
}

function hasModifier(statement: ts.Statement, kind: ts.SyntaxKind): boolean {
    return (
        ts.canHaveModifiers(statement) && (ts.getModifiers(statement) ?? []).some((modifier) => modifier.kind === kind)
    );
}

// A function declaration's text starts after any `export` and `default`, which aren't part of the function.
function declarationRange(declaration: ts.FunctionDeclaration, sourceFile: ts.SourceFile): Range {
    const modifiers = declaration.modifiers ?? [];
    const exporting = (modifier: ts.ModifierLike): boolean =>
        modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword;
    const firstKept = modifiers.find((modifier) => !exporting(modifier));
    const lastExporting = modifiers.findLast(exporting);
    let start = declaration.getStart(sourceFile);
    if (firstKept !== undefined) {
        start = firstKept.getStart(sourceFile);
    } else if (lastExporting !== undefined) {
        const scanner = ts.createScanner(
            ts.ScriptTarget.Latest,
            true,
            ts.LanguageVariant.Standard,
            sourceFile.text,
            undefined,
            lastExporting.end,
        );
        scanner.scan();
        start = scanner.getTokenStart();
    }
    return { start, end: declaration.end };
}

interface NamedFunction {
    readonly name: string;
    readonly range: Range;
    readonly node: ts.Node;
}

// `function f`, and a `const`/`let`/`var` that holds a function, whether exported or not.
function namedFunctions(statement: ts.Statement, sourceFile: ts.SourceFile): NamedFunction[] {
    if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) {
        return [];
    }
    if (ts.isFunctionDeclaration(statement)) {
        // Overload signatures have no body; the declaration with one is the function itself.
        return statement.name === undefined || statement.body === undefined
            ? []
            : [{ name: statement.name.text, range: declarationRange(statement, sourceFile), node: statement }];
    }
    if (!ts.isVariableStatement(statement)) {
        return [];
    }
    const found: NamedFunction[] = [];
    for (const declaration of statement.declarationList.declarations) {
        const literal = functionLiteral(declaration.initializer);
        if (ts.isIdentifier(declaration.name) && literal !== undefined) {
            found.push({
                name: declaration.name.text,
                range: { start: literal.getStart(sourceFile), end: literal.end },
                node: literal,
            });
        }
    }
    return found;
}

// Through `globalThis`, because the labelled module may import or declare its own `Object` or `Symbol`.
function label(target: string, text: string, file: string, position: Position | undefined): string {
    const located =
        position === undefined
            ? ''
            : `, [globalThis.Symbol.for(${JSON.stringify(CALLBACK_POSITION_KEY)})]: ` +
              `{ value: { line: ${position.line}, column: ${position.column} } }`;
    return (
        `globalThis.Object.defineProperties(${target}, { ` +
        `[globalThis.Symbol.for(${JSON.stringify(CALLBACK_SOURCE_KEY)})]: { value: ${JSON.stringify(text)} }, ` +
        `[globalThis.Symbol.for(${JSON.stringify(CALLBACK_FILE_KEY)})]: { value: ${JSON.stringify(file)} }${located} })`
    );
}

// The URL of the `//# sourceMappingURL=` comment that ends `code`, if there is one.
function sourceMappingUrl(code: string): string | undefined {
    const at = code.lastIndexOf('sourceMappingURL=');
    if (at === -1) {
        return undefined;
    }
    return /^[ \t]*\/\/[#@][ \t]*sourceMappingURL=(\S+)\s*$/.exec(code.slice(code.lastIndexOf('\n', at) + 1))?.[1];
}

// The source map a `data:` URL holds; any other URL names a file this can't read.
function inlineSourceMap(url: string): string | undefined {
    const match = /^data:application\/json(?:;charset=utf-?8)?(;base64)?,(.*)$/is.exec(url);
    if (match === null) {
        return undefined;
    }
    const [, base64, data = ''] = match;
    if (base64 === undefined) {
        return decodeURIComponent(data);
    }
    return Buffer.from(data, 'base64').toString('utf8');
}

// A map source as a URL: sources are URLs, absolute paths, or paths relative to the module.
function sourceUrl(source: string, file: string): string {
    return /^(?:\/|[A-Za-z]:[\\/])/.test(source) ? pathToFileURL(source).href : new URL(source, file).href;
}

// Where an offset in `code` sits in `file`, read through `sourceMap`. Only a mapping that starts exactly at the offset,
// from `file` itself, is taken.
function mappedLocator(
    file: string,
    sourceFile: ts.SourceFile,
    sourceMap: () => string | undefined,
): (offset: number) => Position | undefined {
    let read: { readonly map: TraceMap; readonly fromFile: readonly boolean[] } | null | undefined;
    return (offset) => {
        if (read === undefined) {
            try {
                const text = sourceMap();
                const map = text === undefined ? undefined : new TraceMap(text);
                read =
                    map === undefined
                        ? null
                        : { map, fromFile: map.resolvedSources.map((source) => sourceUrl(source, file) === file) };
            } catch {
                read = null;
            }
        }
        if (read === null) {
            return undefined;
        }
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);
        const segment = traceSegment(read.map, line, character);
        if (
            segment === null ||
            segment.length === 1 ||
            segment[0] !== character ||
            read.fromFile[segment[1]] !== true
        ) {
            return undefined;
        }
        return { line: segment[2] + 1, column: segment[3] + 1 };
    };
}

// Where an offset in `code` sits in `file`: through the module's source map when it has one, else where it is.
function locator(
    file: string,
    code: string,
    sourceFile: ts.SourceFile,
    options: RecordOptions,
): (offset: number) => Position | undefined {
    if (options.sourceMap !== undefined) {
        return mappedLocator(file, sourceFile, options.sourceMap);
    }
    const url = sourceMappingUrl(code);
    if (url !== undefined) {
        return mappedLocator(file, sourceFile, () => inlineSourceMap(url));
    }
    return (offset) => {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);
        return { line: line + 1, column: character + 1 };
    };
}

function scriptKind(file: string, typescript: boolean): ts.ScriptKind {
    const jsx = /\.[jt]sx$/.test(new URL(file).pathname);
    if (typescript) {
        return jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    }
    return jsx ? ts.ScriptKind.JSX : ts.ScriptKind.JS;
}

/**
 * Labels each inline function passed as a refine predicate or chain transformer, and each function a top-level binding
 * holds, with its type-stripped source text, `file`, and where it starts in `file`, so `toSource` can compile it
 * wherever it is used. Returns the labelled module, or undefined when it has nothing to label.
 */
function recordCallbackSources(file: string, code: string, options: RecordOptions): string | undefined {
    const sourceFile = ts.createSourceFile(
        file,
        code,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(file, options.typescript),
    );
    // Same offsets as `code`, with types replaced by spaces; a range that holds syntax ts-blank-space can't erase
    // (an enum, say) isn't labelled.
    const unerasable: Range[] = [];
    const stripped = options.typescript
        ? blankSourceFile(sourceFile, (node) => {
              unerasable.push({ start: node.getStart(sourceFile), end: node.end });
          })
        : code;
    const labellable = (range: Range): boolean =>
        !unerasable.some((other) => other.start < range.end && range.start < other.end);
    const locate = locator(file, code, sourceFile, options);
    const positionOf = (node: ts.Node): Position | undefined => {
        const anchor = anchorOf(node, sourceFile);
        return anchor === undefined ? undefined : locate(anchor);
    };

    const inline: ts.Node[] = [];
    function visit(node: ts.Node): void {
        const callback = inlineCallback(node);
        if (callback !== undefined) {
            inline.push(callback);
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    // A callback nested in another is recorded as part of the outer one's text.
    const outermost = inline.filter(
        (node) => !inline.some((other) => other !== node && other.pos <= node.pos && node.end <= other.end),
    );
    const edits: Edit[] = [];
    for (const node of outermost) {
        const start = node.getStart(sourceFile);
        const end = node.end;
        if (labellable({ start, end })) {
            const text = label(code.slice(start, end), stripped.slice(start, end), file, positionOf(node));
            edits.push({ start, end, text });
        }
    }
    // A repeated function declaration leaves its name holding the last one, so only that one is labelled.
    const lastDeclarations = new Map<string, ts.Statement>();
    for (const statement of sourceFile.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
            lastDeclarations.set(statement.name.text, statement);
        }
    }
    for (const statement of sourceFile.statements) {
        for (const { name, range, node } of namedFunctions(statement, sourceFile)) {
            const replaced = ts.isFunctionDeclaration(statement) && lastDeclarations.get(name) !== statement;
            if (labellable(range) && !replaced) {
                const text = `;${label(name, stripped.slice(range.start, range.end), file, positionOf(node))};`;
                edits.push({ start: statement.end, end: statement.end, text });
            }
        }
    }
    if (edits.length === 0) {
        return undefined;
    }
    let result = code;
    for (const { start, end, text } of edits.sort((left, right) => right.start - left.start)) {
        result = result.slice(0, start) + text + result.slice(end);
    }
    return result;
}

export { type RecordOptions, recordCallbackSources };
