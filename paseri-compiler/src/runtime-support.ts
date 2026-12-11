import process from 'node:process';

interface Runtime {
    readonly name: 'Node' | 'Deno' | 'Bun';
    readonly version: string;
}

// The first release of each runtime that runs the documented commands. Earlier ones lack the module hooks, run a
// TypeScript build script only with a flag (Node before 22.18), treat the TypeScript a plugin returns as JavaScript
// (Bun), or hang once a hook is registered (Deno 2.8.0 to 2.8.2).
const MINIMUM_VERSIONS: Readonly<Record<Runtime['name'], string>> = { Node: '22.18.0', Deno: '2.8.3', Bun: '1.2.22' };

const SCRIPT_PATH = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// Files from installed packages get no labels, the same as with the Vite plugin. These files are in a node_modules
// folder or, without one, in the npm cache of Deno (`<DENO_DIR>/npm/<registry>/<package>/<version>/`) or of Bun
// (`<cache>/<package>@<version>@@@<n>/`).
const DEPENDENCY_PATH =
    /\/node_modules\/|\/npm\/[^/]+\/(?:@[^/]+\/)?[^/]+\/\d+\.\d+\.\d+[^/]*\/|\/[^/]+@\d+\.\d+\.\d+[^/]*@@@\d+\//;

// The files Bun hands to the register module, by file path. It must leave out installed packages too: once an onLoad
// callback has a file, Bun no longer loads it its own way, which breaks some packages.
const BUN_LOAD_FILTER: RegExp =
    /^(?!.*[\\/](?:node_modules|[^\\/]+@\d+\.\d+\.\d+[^\\/]*@@@\d+)[\\/]).*\.(?:[cm]?[jt]s|[jt]sx)$/;

function isLabelledFile(url: string): boolean {
    if (!url.startsWith('file:')) {
        return false;
    }
    const { pathname } = new URL(url);
    return SCRIPT_PATH.test(pathname) && !DEPENDENCY_PATH.test(pathname);
}

// The loader Bun picks itself, so a file the register module hands back is read as it would be without it. Bun reads
// `.js` as JSX.
function bunLoader(path: string): 'js' | 'jsx' | 'ts' | 'tsx' {
    if (path.endsWith('.tsx')) {
        return 'tsx';
    }
    if (/\.[cm]?ts$/.test(path)) {
        return 'ts';
    }
    if (/\.[cm]js$/.test(path)) {
        return 'js';
    }
    return 'jsx';
}

function versionNumbers(version: string): number[] {
    return version.split('.', 3).map((part) => Number.parseInt(part, 10));
}

function isAtLeast(version: string, minimum: string): boolean {
    const actual = versionNumbers(version);
    const required = versionNumbers(minimum);
    for (const [index, part] of required.entries()) {
        const actualPart = actual[index] ?? 0;
        if (actualPart !== part) {
            return actualPart > part;
        }
    }
    return true;
}

function stringProperty(value: unknown, key: string): string | undefined {
    if (typeof value !== 'object' || value === null) {
        return undefined;
    }
    const property: unknown = Reflect.get(value, key);
    return typeof property === 'string' ? property : undefined;
}

// Bun and Deno also report a Node version, for compatibility, so they are told apart first.
function currentRuntime(): Runtime {
    const bunVersion = stringProperty(Reflect.get(globalThis, 'Bun'), 'version');
    if (bunVersion !== undefined) {
        return { name: 'Bun', version: bunVersion };
    }
    const deno: unknown = Reflect.get(globalThis, 'Deno');
    const denoVersion = stringProperty(
        typeof deno === 'object' && deno !== null ? Reflect.get(deno, 'version') : undefined,
        'deno',
    );
    if (denoVersion !== undefined) {
        return { name: 'Deno', version: denoVersion };
    }
    return { name: 'Node', version: process.versions.node };
}

function unsupportedRuntimeMessage(runtime: Runtime): string | undefined {
    const minimum = MINIMUM_VERSIONS[runtime.name];
    if (isAtLeast(runtime.version, minimum)) {
        return undefined;
    }
    return `@paseri/compiler/register needs ${runtime.name} ${minimum} or later, and this is ${runtime.name} ${runtime.version}.`;
}

export { BUN_LOAD_FILTER, bunLoader, currentRuntime, isLabelledFile, type Runtime, unsupportedRuntimeMessage };
