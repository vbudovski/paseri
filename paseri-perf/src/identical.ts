import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import type { PerfCase } from './cases.ts';
import { isCode } from './guards.ts';
import type { Side } from './schedule.ts';

type TypeScriptApi = typeof import('@typescript/typescript6');

interface ImportedCodeIdentity {
    readonly library: boolean;
    readonly internal: boolean;
}

const LIBRARY_BUILD = 'dist/npm/paseri-lib';
const INTERNAL_ENTRY = `${LIBRARY_BUILD}/src/internal/index.js`;
const INTROSPECT_PREFIX = 'src/introspect/';
const SOURCE_PATTERN = /^([^/]+)\/src\/(.+)\.ts$/;
const IMPORT_IDENTITY = new Map<string, keyof ImportedCodeIdentity>([
    ['@paseri/paseri', 'library'],
    ['@paseri/paseri/internal', 'internal'],
]);

function isTypeScriptApi(value: unknown): value is TypeScriptApi {
    return (
        typeof value === 'object' &&
        value !== null &&
        'createSourceFile' in value &&
        typeof value.createSourceFile === 'function' &&
        'createPrinter' in value &&
        typeof value.createPrinter === 'function' &&
        'preProcessFile' in value &&
        typeof value.preProcessFile === 'function'
    );
}

function loadTypeScript(installFolder: string): TypeScriptApi {
    const loaded: unknown = createRequire(join(installFolder, 'package.json'))('@typescript/typescript6');
    if (!isTypeScriptApi(loaded)) {
        throw new Error(`@typescript/typescript6 in ${installFolder} does not expose the expected API`);
    }
    return loaded;
}

function normalizeJavaScript(source: string, typescript: TypeScriptApi): string {
    const sourceFile = typescript.createSourceFile(
        'file.js',
        source,
        typescript.ScriptTarget.Latest,
        false,
        typescript.ScriptKind.JS,
    );
    return typescript.createPrinter({ removeComments: true }).printFile(sourceFile);
}

function builtJavaScriptPath(sourcePath: string): string | undefined {
    if (sourcePath.endsWith('.d.ts')) {
        return undefined;
    }
    const match = SOURCE_PATTERN.exec(sourcePath);
    if (match === null) {
        return undefined;
    }
    return `dist/npm/${match[1]}/src/${match[2]}.js`;
}

async function readNormalized(path: string, typescript: TypeScriptApi): Promise<string | undefined> {
    let source: string;
    try {
        source = await readFile(path, 'utf8');
    } catch (error) {
        if (isCode(error, 'ENOENT')) {
            return undefined;
        }
        throw error;
    }
    return normalizeJavaScript(source, typescript);
}

async function filesWithChangedJavaScript(
    sourcePaths: readonly string[],
    baseWorktree: string,
    headWorktree: string,
    typescript: TypeScriptApi,
): Promise<string[]> {
    const changed: string[] = [];
    for (const sourcePath of sourcePaths) {
        const built = builtJavaScriptPath(sourcePath);
        if (built === undefined) {
            continue;
        }
        const [baseJavaScript, headJavaScript] = await Promise.all([
            readNormalized(join(baseWorktree, built), typescript),
            readNormalized(join(headWorktree, built), typescript),
        ]);
        if (baseJavaScript !== headJavaScript) {
            changed.push(sourcePath);
        }
    }
    return changed;
}

async function listJavaScriptFiles(folder: string): Promise<string[]> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true });
    return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)));
}

async function filesAreIdentical(
    relativePaths: readonly string[],
    baseFolder: string,
    headFolder: string,
    typescript: TypeScriptApi,
): Promise<boolean> {
    for (const path of relativePaths) {
        const [baseJavaScript, headJavaScript] = await Promise.all([
            readNormalized(join(baseFolder, path), typescript),
            readNormalized(join(headFolder, path), typescript),
        ]);
        if (baseJavaScript === undefined || baseJavaScript !== headJavaScript) {
            return false;
        }
    }
    return true;
}

async function libraryIsIdentical(
    baseWorktree: string,
    headWorktree: string,
    typescript: TypeScriptApi,
): Promise<boolean> {
    const baseFolder = join(baseWorktree, LIBRARY_BUILD);
    const headFolder = join(headWorktree, LIBRARY_BUILD);
    const [baseFiles, headFiles] = await Promise.all([
        listJavaScriptFiles(baseFolder),
        listJavaScriptFiles(headFolder),
    ]);
    const paths = [...new Set([...baseFiles, ...headFiles])].filter((path) => !path.startsWith(INTROSPECT_PREFIX));
    return filesAreIdentical(paths, baseFolder, headFolder, typescript);
}

async function importClosure(entryFile: string, typescript: TypeScriptApi): Promise<string[]> {
    const visited = new Set<string>();
    const pending = [resolve(entryFile)];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
        if (visited.has(file)) {
            continue;
        }
        visited.add(file);
        const source = await readFile(file, 'utf8');
        for (const { fileName } of typescript.preProcessFile(source, true, true).importedFiles) {
            if ((fileName.startsWith('./') || fileName.startsWith('../')) && fileName.endsWith('.js')) {
                pending.push(resolve(dirname(file), fileName));
            }
        }
    }
    return [...visited].sort();
}

async function internalClosureIsIdentical(
    baseWorktree: string,
    headWorktree: string,
    typescript: TypeScriptApi,
): Promise<boolean> {
    const [baseEntryJavaScript, headEntryJavaScript] = await Promise.all([
        readNormalized(join(baseWorktree, INTERNAL_ENTRY), typescript),
        readNormalized(join(headWorktree, INTERNAL_ENTRY), typescript),
    ]);
    if (baseEntryJavaScript === undefined || headEntryJavaScript === undefined) {
        return false;
    }
    const [baseClosure, headClosure] = await Promise.all([
        importClosure(join(baseWorktree, INTERNAL_ENTRY), typescript),
        importClosure(join(headWorktree, INTERNAL_ENTRY), typescript),
    ]);
    const baseRelative = baseClosure.map((path) => relative(baseWorktree, path));
    const headRelative = headClosure.map((path) => relative(headWorktree, path));
    const paths = [...new Set([...baseRelative, ...headRelative])];
    return filesAreIdentical(paths, baseWorktree, headWorktree, typescript);
}

async function readOptional(path: string): Promise<string | undefined> {
    return readFile(path, 'utf8').catch(() => undefined);
}

function compiledModuleIsIdentical(
    baseSource: string | undefined,
    headSource: string,
    identity: ImportedCodeIdentity,
    typescript: TypeScriptApi,
): boolean {
    if (baseSource !== headSource) {
        return false;
    }
    return typescript.preProcessFile(headSource, true, true).importedFiles.every(({ fileName }) => {
        const key = IMPORT_IDENTITY.get(fileName);
        return key !== undefined && identity[key];
    });
}

async function identicalCaseIds(
    cases: readonly PerfCase[],
    worktrees: Readonly<Record<Side, string>>,
    installs: Readonly<Record<Side, string>>,
    typescript: TypeScriptApi,
): Promise<Set<string>> {
    const [library, internal] = await Promise.all([
        libraryIsIdentical(worktrees.base, worktrees.head, typescript),
        internalClosureIsIdentical(worktrees.base, worktrees.head, typescript),
    ]);
    const identical = new Set<string>();
    for (const perfCase of cases) {
        if (perfCase.target === 'runtime') {
            if (library) {
                identical.add(perfCase.id);
            }
            continue;
        }
        const file = join('generated', `${perfCase.moduleName}.gen.ts`);
        const [baseSource, headSource] = await Promise.all([
            readOptional(join(installs.base, file)),
            readOptional(join(installs.head, file)),
        ]);
        if (
            headSource !== undefined &&
            compiledModuleIsIdentical(baseSource, headSource, { library, internal }, typescript)
        ) {
            identical.add(perfCase.id);
        }
    }
    return identical;
}

export {
    builtJavaScriptPath,
    compiledModuleIsIdentical,
    filesWithChangedJavaScript,
    type ImportedCodeIdentity,
    identicalCaseIds,
    importClosure,
    internalClosureIsIdentical,
    libraryIsIdentical,
    loadTypeScript,
    normalizeJavaScript,
    type TypeScriptApi,
};
