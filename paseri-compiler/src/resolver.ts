// Source-file resolution for refine/chain free identifiers.
//
// Given a callSite file URL and a list of names that the predicate captured,
// we open that file, locate each name's top-level declaration, and produce a
// list of hoist text snippets to prepend to the generated module. The
// declarations are reproduced verbatim from the user's source — JS scope
// lookups in the emitted output then bind the predicate to them.

import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SerializedCallback } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import { anchorOf } from './anchor.ts';

type DefinitionSite = NonNullable<SerializedCallback['definitionSite']>;

const PASERI_PACKAGE = '@paseri/paseri';
// `jsr:@paseri/paseri` or `npm:@paseri/paseri`, with an optional `@version`, up to its subpath.
const PASERI_REGISTRY_PREFIX = /^(?:jsr|npm):@paseri\/paseri(?:@[^/]*)?(?=\/|$)/;

interface ResolvedBindings {
    readonly hoists: readonly string[];
    readonly imports: readonly string[];
}

type ImportBinding =
    | { readonly kind: 'named'; readonly imported: string; readonly local: string; readonly moduleSpecifier: string }
    | { readonly kind: 'default'; readonly local: string; readonly moduleSpecifier: string }
    | { readonly kind: 'namespace'; readonly local: string; readonly moduleSpecifier: string };

class ResolutionError extends Error {}

const sourceFileCache = new Map<string, { readonly mtimeMs: number; readonly sourceFile: ts.SourceFile | null }>();

/**
 * Reads and parses a source file from disk. Only `file://` URLs are loaded. The parse is cached keyed by the
 * file's modification time, so a long-lived process (a vite dev/watch server) re-reads a file after it changes
 * rather than serving a stale parse.
 */
function loadSourceFile(fileUrl: string): ts.SourceFile | null {
    let url: URL;
    try {
        url = new URL(fileUrl);
    } catch {
        return null;
    }
    if (url.protocol !== 'file:') {
        return null;
    }
    let mtimeMs: number;
    try {
        mtimeMs = statSync(url).mtimeMs;
    } catch {
        // Missing or unreadable — drop any cached parse rather than serve it stale.
        sourceFileCache.delete(fileUrl);
        return null;
    }
    const cached = sourceFileCache.get(fileUrl);
    if (cached !== undefined && cached.mtimeMs === mtimeMs) {
        return cached.sourceFile;
    }
    let sourceFile: ts.SourceFile | null = null;
    try {
        const text = readFileSync(url, 'utf8');
        sourceFile = ts.createSourceFile(fileUrl, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    } catch {
        sourceFile = null;
    }
    sourceFileCache.set(fileUrl, { mtimeMs, sourceFile });
    return sourceFile;
}

/**
 * Names the path a `file://` call site decodes to: Vite writes a `%` in a folder name as it is, so the URL can decode
 * to a different path than the one on disk.
 */
function unreadableCallSite(callSiteFile: string, purpose: string): ResolutionError {
    let path: string | undefined;
    try {
        path = fileURLToPath(callSiteFile);
    } catch {
        path = undefined;
    }
    return new ResolutionError(
        path === undefined
            ? `Cannot read source file '${callSiteFile}' to ${purpose}. Only file:// URLs are supported.`
            : `Cannot read source file ${path} (decoded from '${callSiteFile}') to ${purpose}.`,
    );
}

type Declaration =
    | { readonly kind: 'const'; readonly statement: ts.VariableStatement }
    | { readonly kind: 'function'; readonly statement: ts.FunctionDeclaration }
    | { readonly kind: 'mutable'; readonly reason: string }
    | { readonly kind: 'import'; readonly binding: ImportBinding }
    | { readonly kind: 'not-found' };

/**
 * Whether a const initializer produces the same value however often it's evaluated, so re-running it in the
 * generated module is safe. A call, `new`, tagged template, or `await` in the eagerly-evaluated portion can
 * yield a different value each time (`Date.now()`, `readFileSync(...)`) — those aren't reproducible. Function
 * and arrow bodies are deferred (not run at declaration time), so their contents don't count.
 */
function initializerIsReproducible(node: ts.Node): boolean {
    let reproducible = true;
    function visit(current: ts.Node): void {
        if (!reproducible) {
            return;
        }
        if (
            ts.isArrowFunction(current) ||
            ts.isFunctionExpression(current) ||
            ts.isMethodDeclaration(current) ||
            ts.isGetAccessorDeclaration(current) ||
            ts.isSetAccessorDeclaration(current)
        ) {
            return;
        }
        if (
            ts.isCallExpression(current) ||
            ts.isNewExpression(current) ||
            ts.isTaggedTemplateExpression(current) ||
            ts.isAwaitExpression(current)
        ) {
            reproducible = false;
            return;
        }
        ts.forEachChild(current, visit);
    }
    visit(node);
    return reproducible;
}

/**
 * Locates the top-level declaration of `name` in `sourceFile` and classifies
 * it as const/function/import/mutable/not-found so the caller can decide
 * whether to inline it, re-emit an import, or surface a `ResolutionError`.
 */
function findDeclaration(sourceFile: ts.SourceFile, name: string): Declaration {
    for (const statement of sourceFile.statements) {
        if (ts.isVariableStatement(statement)) {
            const flags = statement.declarationList.flags;
            const isConst = (flags & ts.NodeFlags.Const) !== 0;
            for (const declaration of statement.declarationList.declarations) {
                if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
                    if (!isConst) {
                        return {
                            kind: 'mutable',
                            reason: `'${name}' is declared with let/var; its value can change between schema construction and compile time.`,
                        };
                    }
                    // The whole statement is hoisted and re-evaluated at generated-module load, so every
                    // declarator's initializer must be reproducible — not just the matched one.
                    for (const sibling of statement.declarationList.declarations) {
                        if (sibling.initializer !== undefined && !initializerIsReproducible(sibling.initializer)) {
                            return {
                                kind: 'mutable',
                                reason: `'${name}' comes from a const whose initializer isn't a reproducible constant (it calls a function or constructs a value); re-evaluating it in the generated module could bind a different value.`,
                            };
                        }
                    }
                    return { kind: 'const', statement };
                }
            }
            continue;
        }
        // Overload signatures have no body; the declaration with one is the function itself.
        if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body !== undefined) {
            return { kind: 'function', statement };
        }
        if (ts.isImportDeclaration(statement)) {
            const importClause = statement.importClause;
            if (importClause === undefined || importClause.phaseModifier === ts.SyntaxKind.TypeKeyword) {
                continue;
            }
            if (!ts.isStringLiteral(statement.moduleSpecifier)) {
                continue;
            }
            const moduleSpecifier = statement.moduleSpecifier.text;
            if (importClause.name?.text === name) {
                return {
                    kind: 'import',
                    binding: { kind: 'default', local: name, moduleSpecifier },
                };
            }
            const namedBindings = importClause.namedBindings;
            if (namedBindings !== undefined) {
                if (ts.isNamespaceImport(namedBindings) && namedBindings.name.text === name) {
                    return {
                        kind: 'import',
                        binding: { kind: 'namespace', local: name, moduleSpecifier },
                    };
                }
                if (ts.isNamedImports(namedBindings)) {
                    for (const element of namedBindings.elements) {
                        if (element.isTypeOnly) {
                            continue;
                        }
                        if (element.name.text === name) {
                            const imported = element.propertyName?.text ?? element.name.text;
                            return {
                                kind: 'import',
                                binding: { kind: 'named', imported, local: name, moduleSpecifier },
                            };
                        }
                    }
                }
            }
        }
    }
    return { kind: 'not-found' };
}

/**
 * Collects identifier references in `node` that aren't bound within it. A deliberately conservative subset of the
 * scope walker in paseri-lib's _callback.ts — kept separate to avoid leaking that internal into the compiler. It
 * covers the declaration forms hoisted code actually uses (consts, functions, nested functions, blocks) but skips
 * classes, catch clauses, methods/accessors, `var` hoisting, and destructured-parameter defaults. That's safe: an
 * unhandled construct only over-approximates the free set, so a missed binding surfaces as a `ResolutionError`
 * (the schema becomes `unsupported`) — never as wrong generated code.
 */
function collectFreeIdentifiersIn(node: ts.Node): Set<string> {
    const free = new Set<string>();
    const scopeStack: Set<string>[] = [new Set<string>()];

    function declare(name: string): void {
        scopeStack[scopeStack.length - 1].add(name);
    }
    function isBound(name: string): boolean {
        for (let index = scopeStack.length - 1; index >= 0; index--) {
            if (scopeStack[index].has(name)) {
                return true;
            }
        }
        return false;
    }
    function addBindingNames(name: ts.BindingName): void {
        if (ts.isIdentifier(name)) {
            declare(name.text);
            return;
        }
        for (const element of name.elements) {
            if (ts.isBindingElement(element)) {
                addBindingNames(element.name);
            }
        }
    }
    // Destructuring defaults (`{ x = DEFAULT }`, `[x = DEFAULT]`, nested) reference identifiers from the enclosing
    // scope; visit them so they're collected as free. Without this the free set is under-approximated, so a needed
    // declaration is silently not hoisted and the generated module references an undeclared binding.
    function visitBindingDefaults(name: ts.BindingName): void {
        if (ts.isIdentifier(name)) {
            return;
        }
        for (const element of name.elements) {
            if (ts.isBindingElement(element)) {
                if (element.initializer !== undefined) {
                    visit(element.initializer);
                }
                visitBindingDefaults(element.name);
            }
        }
    }
    function enterFunctionLike(functionLike: ts.FunctionLikeDeclaration | ts.ArrowFunction): void {
        scopeStack.push(new Set<string>());
        if (
            (ts.isFunctionExpression(functionLike) || ts.isFunctionDeclaration(functionLike)) &&
            functionLike.name !== undefined
        ) {
            declare(functionLike.name.text);
        }
        for (const parameter of functionLike.parameters) {
            addBindingNames(parameter.name);
            if (parameter.initializer !== undefined) {
                visit(parameter.initializer);
            }
            visitBindingDefaults(parameter.name);
        }
    }

    function visit(current: ts.Node): void {
        if (ts.isPropertyAccessExpression(current)) {
            visit(current.expression);
            return;
        }
        if (ts.isPropertyAssignment(current)) {
            if (ts.isComputedPropertyName(current.name)) {
                visit(current.name.expression);
            }
            visit(current.initializer);
            return;
        }
        if (ts.isShorthandPropertyAssignment(current)) {
            const text = current.name.text;
            if (!isBound(text)) {
                free.add(text);
            }
            return;
        }
        if (ts.isVariableDeclaration(current)) {
            addBindingNames(current.name);
            if (current.initializer !== undefined) {
                visit(current.initializer);
            }
            visitBindingDefaults(current.name);
            return;
        }
        if (ts.isFunctionDeclaration(current)) {
            if (current.name !== undefined) {
                declare(current.name.text);
            }
            enterFunctionLike(current);
            if (current.body !== undefined) {
                visit(current.body);
            }
            scopeStack.pop();
            return;
        }
        if (ts.isFunctionExpression(current) || ts.isArrowFunction(current)) {
            enterFunctionLike(current);
            if (current.body !== undefined) {
                visit(current.body);
            }
            scopeStack.pop();
            return;
        }
        if (ts.isBlock(current)) {
            scopeStack.push(new Set<string>());
            for (const statement of current.statements) {
                if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
                    declare(statement.name.text);
                }
            }
            for (const statement of current.statements) {
                visit(statement);
            }
            scopeStack.pop();
            return;
        }
        if (ts.isIdentifier(current)) {
            const text = current.text;
            if (!isBound(text)) {
                free.add(text);
            }
            return;
        }
        ts.forEachChild(current, visit);
    }

    visit(node);
    return free;
}

function overloadSignatures(sourceFile: ts.SourceFile, name: string): ts.FunctionDeclaration[] {
    return sourceFile.statements.filter(
        (statement): statement is ts.FunctionDeclaration =>
            ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body === undefined,
    );
}

function statementText(sourceFile: ts.SourceFile, statement: ts.Statement): string {
    return sourceFile.text.substring(statement.getStart(sourceFile), statement.end);
}

/**
 * Resolves an import path against the call site. Relative paths and URLs
 * become absolute URLs so the emitted module can resolve them from any
 * location (paseri-compiler writes generated code to a different directory
 * than the source). Bare specifiers pass through verbatim only when the
 * caller has explicitly trusted them via `toSource(..., { trustedBareSpecifiers })`,
 * or name `@paseri/paseri` or one of its subpaths: generated modules import
 * `@paseri/paseri/internal`, so they only run where that package resolves.
 * A `jsr:` or `npm:` specifier for it is written as the bare name, so the
 * module loads the same copy as that import.
 * Other bare specifiers throw at compile time so typos and unverified
 * packages can't silently slip into the generated output.
 */
function resolveSpecifier(specifier: string, callSiteFile: string, trustedBareSpecifiers: ReadonlySet<string>): string {
    if (
        specifier.startsWith('./') ||
        specifier.startsWith('../') ||
        specifier.startsWith('/') ||
        /^[a-z][a-z+\-.]*:\/\//i.test(specifier)
    ) {
        return new URL(specifier, callSiteFile).href;
    }
    const registryPrefix = PASERI_REGISTRY_PREFIX.exec(specifier);
    if (registryPrefix !== null) {
        return PASERI_PACKAGE + specifier.slice(registryPrefix[0].length);
    }
    if (
        trustedBareSpecifiers.has(specifier) ||
        specifier === PASERI_PACKAGE ||
        specifier.startsWith(`${PASERI_PACKAGE}/`)
    ) {
        return specifier;
    }
    throw new ResolutionError(
        `Bare module specifier '${specifier}' cannot be replicated — paseri-compiler can't verify it'll resolve where the generated module is consumed. Either inline the value into the callback's file, or pass it via toSource(..., { trustedBareSpecifiers: ['${specifier}'] }) if you've verified it.`,
    );
}

function formatImport(binding: ImportBinding, resolvedSpecifier: string): string {
    // JSON.stringify escapes the specifier into a valid string literal — a resolved path/URL can contain an
    // apostrophe (`o'brien`), which would break a hand-quoted `'...'`.
    const specifier = JSON.stringify(resolvedSpecifier);
    if (binding.kind === 'default') {
        return `import ${binding.local} from ${specifier};`;
    }
    if (binding.kind === 'namespace') {
        return `import * as ${binding.local} from ${specifier};`;
    }
    if (binding.imported === binding.local) {
        return `import { ${binding.local} } from ${specifier};`;
    }
    return `import { ${binding.imported} as ${binding.local} } from ${specifier};`;
}

type FunctionLiteral = ts.ArrowFunction | ts.FunctionExpression;

function unwrapExpression(node: ts.Expression): ts.Expression {
    let current = node;
    while (
        ts.isParenthesizedExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isTypeAssertionExpression(current)
    ) {
        current = current.expression;
    }
    return current;
}

function functionLiteralOf(node: ts.Expression | undefined): FunctionLiteral | undefined {
    if (node === undefined) {
        return undefined;
    }
    const unwrapped = unwrapExpression(node);
    return ts.isArrowFunction(unwrapped) || ts.isFunctionExpression(unwrapped) ? unwrapped : undefined;
}

function propertyNameText(name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;
}

// A function expression named after the binding or property it initialises is the same definition as that binding.
function holderName(node: FunctionLiteral): string | undefined {
    let holder: ts.Node = node.parent;
    while (
        ts.isParenthesizedExpression(holder) ||
        ts.isAsExpression(holder) ||
        ts.isSatisfiesExpression(holder) ||
        ts.isTypeAssertionExpression(holder)
    ) {
        holder = holder.parent;
    }
    if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
        return holder.name.text;
    }
    if (ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) {
        return propertyNameText(holder.name);
    }
    return undefined;
}

function isTopLevelDeclaration(
    node: ts.VariableDeclaration | ts.FunctionDeclaration,
    sourceFile: ts.SourceFile,
): boolean {
    return ts.isFunctionDeclaration(node) ? node.parent === sourceFile : node.parent.parent.parent === sourceFile;
}

function isCallee(node: ts.Node): boolean {
    return ts.isCallExpression(node.parent) && node.parent.expression === node;
}

// A reference that is only called can't be the function passed to `refine` or `chain`, so it is no other definition.
function hasValueReference(sourceFile: ts.SourceFile, localName: string): boolean {
    let found = false;
    function visit(node: ts.Node): void {
        if (found) {
            return;
        }
        if (ts.isIdentifier(node) && node.text === localName) {
            const parent = node.parent;
            const isDeclaration = ts.isImportSpecifier(parent);
            const isMemberName =
                (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node;
            found = !isDeclaration && !isMemberName && !isCallee(node);
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    return found;
}

/**
 * Counts the ways `sourceFile` could reach a function called `name` other than its top-level binding: functions,
 * methods and function-valued properties defined below top level (`local`), and imports or members of imports that
 * bring in a function of that name under another name and use it other than by calling it (`imported`).
 */
function countOtherDefinitions(sourceFile: ts.SourceFile, name: string): { local: number; imported: number } {
    const importBindings = new Set<string>();
    for (const statement of sourceFile.statements) {
        const importClause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
        if (importClause?.name !== undefined) {
            importBindings.add(importClause.name.text);
        }
        const namedBindings = importClause?.namedBindings;
        if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
            importBindings.add(namedBindings.name.text);
        } else if (namedBindings !== undefined) {
            for (const element of namedBindings.elements) {
                importBindings.add(element.name.text);
            }
        }
    }
    let local = 0;
    let imported = 0;
    function visit(node: ts.Node): void {
        if (ts.isFunctionDeclaration(node)) {
            if (node.name?.text === name && !isTopLevelDeclaration(node, sourceFile)) {
                local++;
            }
        } else if (ts.isFunctionExpression(node)) {
            if (node.name?.text === name && holderName(node) !== name) {
                local++;
            }
        } else if (ts.isVariableDeclaration(node)) {
            const isNamed = ts.isIdentifier(node.name) && node.name.text === name;
            if (
                isNamed &&
                functionLiteralOf(node.initializer) !== undefined &&
                !isTopLevelDeclaration(node, sourceFile)
            ) {
                local++;
            }
        } else if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) {
            if (propertyNameText(node.name) === name && functionLiteralOf(node.initializer) !== undefined) {
                local++;
            }
        } else if (ts.isMethodDeclaration(node)) {
            if (propertyNameText(node.name) === name) {
                local++;
            }
        } else if (ts.isImportSpecifier(node)) {
            const isRenamed = (node.propertyName ?? node.name).text === name && node.name.text !== name;
            if (isRenamed && hasValueReference(sourceFile, node.name.text)) {
                imported++;
            }
        } else if (ts.isPropertyAccessExpression(node)) {
            const object = node.expression;
            if (
                node.name.text === name &&
                ts.isIdentifier(object) &&
                importBindings.has(object.text) &&
                !isCallee(node)
            ) {
                imported++;
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    return { local, imported };
}

function addBindingNames(name: ts.BindingName, out: string[]): void {
    if (ts.isIdentifier(name)) {
        out.push(name.text);
        return;
    }
    for (const element of name.elements) {
        if (ts.isBindingElement(element)) {
            addBindingNames(element.name, out);
        }
    }
}

// Flattened like the parameter names introspection records; a TypeScript `this` parameter is erased at runtime.
function parameterNamesOf(functionLike: ts.SignatureDeclarationBase): string[] {
    const names: string[] = [];
    for (const parameter of functionLike.parameters) {
        if (!(ts.isIdentifier(parameter.name) && parameter.name.text === 'this')) {
            addBindingNames(parameter.name, names);
        }
    }
    return names;
}

// A bound function is named `bound f` and an accessor `get f`; neither can be a binding.
function isIdentifierName(text: string): boolean {
    const codePoints = Array.from(text, (character) => character.codePointAt(0) ?? 0);
    return (
        codePoints.length > 0 &&
        ts.isIdentifierStart(codePoints[0], ts.ScriptTarget.Latest) &&
        codePoints.every((codePoint) => ts.isIdentifierPart(codePoint, ts.ScriptTarget.Latest))
    );
}

function declaredFunction(declaration: Declaration, name: string): ts.SignatureDeclarationBase | undefined {
    if (declaration.kind === 'function') {
        return declaration.statement;
    }
    if (declaration.kind === 'const') {
        const declarator = declaration.statement.declarationList.declarations.find(
            (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name,
        );
        return functionLiteralOf(declarator?.initializer);
    }
    return undefined;
}

function isTopLevelVariable(node: ts.VariableDeclaration, sourceFile: ts.SourceFile): boolean {
    const list = node.parent;
    return (
        ts.isVariableDeclarationList(list) && ts.isVariableStatement(list.parent) && list.parent.parent === sourceFile
    );
}

function hasBody(node: ts.Node): node is ts.FunctionLikeDeclaration {
    return (
        (ts.isFunctionDeclaration(node) ||
            ts.isFunctionExpression(node) ||
            ts.isArrowFunction(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isConstructorDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) &&
        node.body !== undefined
    );
}

// The function that holds a declaration below top level, or else its top-level statement. That can be wider than the
// name's real scope, so no function that sees the name is missed.
function scopeOf(declaration: ts.Node, sourceFile: ts.SourceFile): ts.Node {
    let statement = declaration;
    let node = declaration.parent;
    while (node !== sourceFile) {
        if (hasBody(node)) {
            return node;
        }
        statement = node;
        node = node.parent;
    }
    return statement;
}

// Where `sourceFile` declares each name again below its top level.
function rebindingScopes(sourceFile: ts.SourceFile): Map<string, ts.Node[]> {
    const scopes = new Map<string, ts.Node[]>();
    function add(name: ts.BindingName, scope: ts.Node): void {
        const names: string[] = [];
        addBindingNames(name, names);
        for (const text of names) {
            scopes.set(text, [...(scopes.get(text) ?? []), scope]);
        }
    }
    function visit(node: ts.Node): void {
        if (ts.isVariableDeclaration(node) && !isTopLevelVariable(node, sourceFile)) {
            add(node.name, scopeOf(node, sourceFile));
        } else if (ts.isParameter(node)) {
            add(node.name, node.parent);
        } else if (
            (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
            node.parent !== sourceFile &&
            node.name !== undefined
        ) {
            add(node.name, scopeOf(node, sourceFile));
        } else if ((ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name !== undefined) {
            add(node.name, node);
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    return scopes;
}

// The functions in `sourceFile` that could be the callback: the same parameters, and a body using every name it uses.
function possibleCallbacks(
    sourceFile: ts.SourceFile,
    parameterNames: readonly string[],
    usedNames: readonly string[],
): ts.Node[] {
    const found: ts.Node[] = [];
    function visit(node: ts.Node): void {
        if (hasBody(node) && parameterNamesOf(node).join(',') === parameterNames.join(',')) {
            const identifiers = identifiersIn(node);
            if (usedNames.every((usedName) => identifiers.has(usedName))) {
                found.push(node);
            }
        }
        ts.forEachChild(node, visit);
    }
    visit(sourceFile);
    return found;
}

// The offset of a line and column from 1, or undefined when the file has no such place.
function offsetOf(
    sourceFile: ts.SourceFile,
    position: { readonly line: number; readonly column: number },
): number | undefined {
    const lineStarts = sourceFile.getLineStarts();
    const lineStart = lineStarts[position.line - 1];
    const lineEnd = lineStarts[position.line] ?? sourceFile.text.length;
    const offset = lineStart === undefined ? undefined : lineStart + position.column - 1;
    return offset !== undefined && offset < lineEnd ? offset : undefined;
}

function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
    for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
        if (current === ancestor) {
            return true;
        }
    }
    return false;
}

/**
 * Whether the callback is the top-level function `name` of `sourceFile`. Throws `ResolutionError` when it may be
 * another function of that name: one imported, defined elsewhere, or not the only one in the file.
 */
function isTopLevelCallback(
    sourceFile: ts.SourceFile,
    callSiteFile: string,
    name: string,
    parameterNames: readonly string[],
    usedNames: readonly string[],
): boolean {
    const declaration = findDeclaration(sourceFile, name);
    const others = countOtherDefinitions(sourceFile, name);
    const ambiguous = new ResolutionError(
        `Cannot compile refine/chain callback '${name}': ${callSiteFile} has more than one function named '${name}', so the compiler can't tell which one it is. Rename one of them.`,
    );
    const mayBeImported = new ResolutionError(
        `Cannot compile refine/chain callback '${name}': ${callSiteFile} also uses an imported function named '${name}', so the callback may be that one. Rename the function in that file, or compile through @paseri/vite-plugin or with @paseri/compiler/register loaded.`,
    );
    const elsewhere = new ResolutionError(
        `Cannot compile refine/chain callback '${name}': it isn't defined in ${callSiteFile}, so the names it uses can't be looked up there. Define it in that file, or compile through @paseri/vite-plugin or with @paseri/compiler/register loaded.`,
    );
    if (declaration.kind === 'import') {
        throw elsewhere;
    }
    const functionsNamed = others.local + (declaration.kind === 'not-found' ? 0 : 1);
    if (functionsNamed === 0) {
        throw elsewhere;
    }
    if (functionsNamed > 1) {
        throw ambiguous;
    }
    if (others.imported > 0) {
        throw mayBeImported;
    }
    if (declaration.kind === 'not-found') {
        return false;
    }
    const declared = declaredFunction(declaration, name);
    if (declared === undefined) {
        return false;
    }
    const identifiers = identifiersIn(declared);
    if (
        parameterNamesOf(declared).join(',') !== parameterNames.join(',') ||
        !usedNames.every((usedName) => identifiers.has(usedName))
    ) {
        throw elsewhere;
    }
    return true;
}

/**
 * Throws `ResolutionError` unless `usedNames` can be looked up at the top level of `callSiteFile`, for a callback no
 * file was recorded as defining. The file must hold a function that could be the callback: the same parameters and a
 * body using every name in `usedNames`, and for a named callback, the file's only function called `name`. Unless that
 * is the top-level function `name`, no function that could be the callback may sit where one of `usedNames` is declared
 * again.
 */
function requireCallbackDefinedIn(
    callSiteFile: string,
    name: string,
    parameterNames: readonly string[],
    usedNames: readonly string[],
): void {
    const label = isIdentifierName(name) ? ` '${name}'` : '';
    const sourceFile = loadSourceFile(callSiteFile);
    if (sourceFile === null) {
        throw unreadableCallSite(callSiteFile, `find refine/chain callback${label}`);
    }
    if (label !== '' && isTopLevelCallback(sourceFile, callSiteFile, name, parameterNames, usedNames)) {
        return;
    }
    if (possibleCallbacks(sourceFile, parameterNames, usedNames).length === 0) {
        throw new ResolutionError(
            `Cannot compile refine/chain callback${label}: the compiler can't find it in ${callSiteFile}, so it can't look up the names it uses there. Define it in that file, or declare it at the top level of its own file and compile through @paseri/vite-plugin or with @paseri/compiler/register loaded.`,
        );
    }
    requireNotRebound(sourceFile, callSiteFile, label, parameterNames, usedNames, undefined);
}

// A function that could be the callback and starts at `position` is the callback, so only the scopes around it count.
// Without one, every function that could be the callback counts.
function requireNotRebound(
    sourceFile: ts.SourceFile,
    file: string,
    label: string,
    parameterNames: readonly string[],
    usedNames: readonly string[],
    position: DefinitionSite['position'],
): void {
    const scopes = rebindingScopes(sourceFile);
    const candidates = possibleCallbacks(sourceFile, parameterNames, usedNames);
    const offset = position === undefined ? undefined : offsetOf(sourceFile, position);
    const located = candidates.filter(
        (candidate) => offset !== undefined && anchorOf(candidate, sourceFile) === offset,
    );
    const checked = located.length > 0 ? located : candidates;
    const rebound = usedNames.find((usedName) =>
        (scopes.get(usedName) ?? []).some((scope) => checked.some((candidate) => isWithin(candidate, scope))),
    );
    if (rebound === undefined) {
        return;
    }
    if (located.length > 0 && position !== undefined) {
        throw new ResolutionError(
            `Cannot compile refine/chain callback${label}: it uses '${rebound}' from a function or block around it in ${file}:${position.line}:${position.column}, and the compiler can only look names up at the top level of that file. Declare what the callback uses there.`,
        );
    }
    throw new ResolutionError(
        `Cannot compile refine/chain callback${label}: it uses '${rebound}', and ${file} declares another '${rebound}' in a function or block that may hold the callback, so the compiler can't tell which one it means. Rename one of them, or pass a function declared at the top level of that file.`,
    );
}

/**
 * Throws `ResolutionError` when the callback recorded as defined at `definitionSite` may sit where one of `usedNames` is
 * declared again, so they can't be looked up at the file's top level.
 */
function requireTopLevelNames(
    definitionSite: DefinitionSite,
    name: string,
    parameterNames: readonly string[],
    usedNames: readonly string[],
): void {
    const label = isIdentifierName(name) ? ` '${name}'` : '';
    const sourceFile = loadSourceFile(definitionSite.file);
    if (sourceFile === null) {
        throw unreadableCallSite(definitionSite.file, `find refine/chain callback${label}`);
    }
    requireNotRebound(sourceFile, definitionSite.file, label, parameterNames, usedNames, definitionSite.position);
}

function identifiersIn(node: ts.Node): Set<string> {
    const names = new Set<string>();
    function visit(child: ts.Node): void {
        if (ts.isIdentifier(child)) {
            names.add(child.text);
        }
        ts.forEachChild(child, visit);
    }
    visit(node);
    return names;
}

/**
 * Resolves each free identifier in a refine/chain predicate against the call
 * site's source file. Returns the verbatim const/function declarations to
 * hoist and the import statements to prepend to the generated module. Throws
 * `ResolutionError` when an identifier can't be reproduced (mutable binding,
 * missing declaration, untrusted bare specifier, file unreadable).
 */
function resolveBindings(
    callSiteFile: string,
    freeIdentifiers: readonly string[],
    isGlobal: (name: string) => boolean,
    trustedBareSpecifiers: ReadonlySet<string>,
    reservedIdentifiers: ReadonlySet<string>,
): ResolvedBindings {
    const unresolved = freeIdentifiers.filter((name) => !isGlobal(name));
    if (unresolved.length === 0) {
        return { hoists: [], imports: [] };
    }
    const loaded = loadSourceFile(callSiteFile);
    if (loaded === null) {
        throw unreadableCallSite(callSiteFile, `resolve free identifiers [${unresolved.join(', ')}]`);
    }
    const sourceFile: ts.SourceFile = loaded;

    const visited = new Set<string>();
    const hoistTextByStartPos = new Map<number, string>();
    const imports: string[] = [];

    function visit(name: string): void {
        if (isGlobal(name) || visited.has(name)) {
            return;
        }
        visited.add(name);
        const declaration = findDeclaration(sourceFile, name);
        if (declaration.kind === 'not-found') {
            throw new ResolutionError(
                `Cannot resolve free identifier '${name}' — no top-level declaration found in ${callSiteFile}.`,
            );
        }
        if (declaration.kind === 'mutable') {
            throw new ResolutionError(`Cannot resolve free identifier '${name}': ${declaration.reason}`);
        }
        if (reservedIdentifiers.has(name)) {
            // Hoisting this declaration (or re-emitting its import) would clash with a name the generated module
            // already binds — a runtime helper, the internal import, or an entry function. A const/import clash is a
            // hard SyntaxError; a function clash silently rebinds. Refuse to compile rather than emit broken code.
            throw new ResolutionError(
                `Cannot resolve free identifier '${name}' — it collides with a name the generated module reserves. Rename the binding in ${callSiteFile}.`,
            );
        }
        if (declaration.kind === 'import') {
            const resolvedSpecifier = resolveSpecifier(
                declaration.binding.moduleSpecifier,
                callSiteFile,
                trustedBareSpecifiers,
            );
            const importText = formatImport(declaration.binding, resolvedSpecifier);
            if (!imports.includes(importText)) {
                imports.push(importText);
            }
            return;
        }
        // Scan the ENTIRE hoisted statement, not just the matched declarator: a multi-declarator `const` is emitted
        // whole, so free identifiers in its sibling declarators must be resolved too — otherwise the generated module
        // references a binding that was never hoisted.
        for (const dependency of collectFreeIdentifiersIn(declaration.statement)) {
            visit(dependency);
        }
        const statements: ts.Statement[] =
            declaration.kind === 'function'
                ? [...overloadSignatures(sourceFile, name), declaration.statement]
                : [declaration.statement];
        for (const statement of statements) {
            hoistTextByStartPos.set(statement.getStart(sourceFile), statementText(sourceFile, statement));
        }
    }

    for (const name of unresolved) {
        visit(name);
    }

    // Preserve source order so declarations are emitted in the same sequence
    // they appear in the user's file — TDZ-correct for chains of `const`s.
    const ordered = Array.from(hoistTextByStartPos.entries())
        .sort(([a], [b]) => a - b)
        .map(([, text]) => text);
    return { hoists: ordered, imports };
}

export { ResolutionError, type ResolvedBindings, requireCallbackDefinedIn, requireTopLevelNames, resolveBindings };
