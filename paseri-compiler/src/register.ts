/**
 * Records where each `refine` and `chain` callback is defined as modules load, as `@paseri/vite-plugin` does, so
 * `toSource` can compile callbacks passed by name without Vite. Load it before any schema module:
 *
 * ```shell
 * node --import @paseri/compiler/register build.ts
 * deno run --preload @paseri/compiler/register build.ts
 * bun --preload @paseri/compiler/register build.ts
 * ```
 *
 * Needs Node 22.18, Deno 2.8.3 or Bun 1.2.22, or later. Callbacks in installed packages aren't recorded.
 *
 * @module
 */
import { readFileSync } from 'node:fs';
import module from 'node:module';
import { pathToFileURL } from 'node:url';
import { recordCallbackSources } from './record.ts';
import {
    BUN_LOAD_FILTER,
    bunLoader,
    currentRuntime,
    isLabelledFile,
    unsupportedRuntimeMessage,
} from './runtime-support.ts';

const SCRIPT_FORMATS: ReadonlySet<string> = new Set(['module', 'commonjs', 'module-typescript', 'commonjs-typescript']);

interface BunPluginBuilder {
    onLoad(
        options: { readonly filter: RegExp },
        callback: (args: { readonly path: string }) => { contents: string; loader: string },
    ): void;
}

interface BunRuntime {
    plugin(options: { readonly name: string; readonly setup: (build: BunPluginBuilder) => void }): void;
}

function isBunRuntime(value: unknown): value is BunRuntime {
    return typeof value === 'object' && value !== null && typeof Reflect.get(value, 'plugin') === 'function';
}

function decode(source: unknown): string | undefined {
    if (typeof source === 'string') {
        return source;
    }
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
        return new TextDecoder().decode(source);
    }
    return undefined;
}

const unsupported = unsupportedRuntimeMessage(currentRuntime());
if (unsupported !== undefined) {
    throw new Error(unsupported);
}

const bun: unknown = Reflect.get(globalThis, 'Bun');
if (isBunRuntime(bun)) {
    bun.plugin({
        name: 'paseri-callback-labels',
        setup(build) {
            // Synchronous, as Bun can't require() a module whose onLoad is async.
            build.onLoad({ filter: BUN_LOAD_FILTER }, ({ path }) => {
                const code = readFileSync(path, 'utf8');
                const typescript = /\.[cm]?tsx?$/.test(path);
                const url = pathToFileURL(path).href;
                const labelled = isLabelledFile(url) ? recordCallbackSources(url, code, { typescript }) : undefined;
                return { contents: labelled ?? code, loader: bunLoader(path) };
            });
        },
    });
} else {
    module.registerHooks({
        load(url, context, nextLoad) {
            const result = nextLoad(url, context);
            // Deno reports no format, and hands over its type-stripped JavaScript.
            const format = result.format ?? undefined;
            const code = decode(result.source);
            if (!isLabelledFile(url) || (format !== undefined && !SCRIPT_FORMATS.has(format)) || code === undefined) {
                return result;
            }
            const labelled = recordCallbackSources(url, code, { typescript: format?.endsWith('-typescript') ?? false });
            return labelled === undefined ? result : { ...result, source: labelled };
        },
    });
}
