const LINE_AND_COLUMN = /:\d+:\d+$/;
const URL_WITH_AUTHORITY = /^[a-z][a-z\d+\-.]*:\/\//i;
const DRIVE_PATH = /^[a-z]:[\\/]/i;
const EVALUATED_CODE = / line \d+ > (?:eval|Function)$/;

// V8 writes `at fn (location)` or `at location`; SpiderMonkey and JavaScriptCore write `fn@location`. A location can
// itself contain parentheses, so a V8 frame is only unwrapped when it ends in one.
function frameLocation(frame: string): string | undefined {
    if (frame.startsWith('at ')) {
        const rest = frame.slice('at '.length);
        const open = rest.indexOf(' (');
        return rest.endsWith(')') && open !== -1 ? rest.slice(open + ' ('.length, -1) : rest;
    }
    const at = frame.indexOf('@');
    return at === -1 ? undefined : frame.slice(at + 1);
}

// A path that isn't a URL yet. Vite's module runner writes paths already encoded, so only `#` and `?` are escaped: they
// appear unescaped only in the raw paths Bun and CommonJS on Node write, where the URL parser would cut the path there.
function pathUrl(path: string): string {
    return new URL(path.replaceAll('#', '%23').replaceAll('?', '%3F'), 'file:///').href;
}

// Code that Vite's module runner (and so Vitest) evaluates is named by its absolute path with spaces percent-encoded,
// followed on Deno by `, <anonymous>`. SpiderMonkey names code run by eval or Function after the file that ran it,
// which doesn't contain that code.
function frameFile(line: string): string | undefined {
    const location = frameLocation(line.trim());
    if (location === undefined || !LINE_AND_COLUMN.test(location)) {
        return undefined;
    }
    const file = location.replace(LINE_AND_COLUMN, '').replace(/, <anonymous>$/, '');
    if (EVALUATED_CODE.test(file)) {
        return undefined;
    }
    if (URL_WITH_AUTHORITY.test(file)) {
        return file;
    }
    if (file.startsWith('/')) {
        return pathUrl(file);
    }
    if (DRIVE_PATH.test(file)) {
        return pathUrl(`/${file.replaceAll('\\', '/')}`);
    }
    return undefined;
}

/**
 * Returns the file of the first frame in `stack` after the frames from `selfUrl`, as a URL, or undefined when that
 * frame names no file. Later frames belong to whatever called the caller, such as Vite's module runner, so they are
 * never used.
 */
function callerFile(stack: string, selfUrl: string): string | undefined {
    let pastStart = false;
    for (const line of stack.split('\n')) {
        const file = frameFile(line);
        if (file === selfUrl) {
            pastStart = true;
        } else if (pastStart) {
            return file;
        }
    }
    return undefined;
}

export { callerFile };
