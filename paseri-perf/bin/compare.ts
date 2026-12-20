import { fileURLToPath } from 'node:url';
import { parseArguments } from '../src/arguments.ts';
import { compare } from '../src/compare.ts';
import { printFailure } from '../src/failure.ts';
import { tolerateClosedOutput } from '../src/output.ts';
import { requireSupportedNode } from '../src/supported-node.ts';
import { ITERATIONS } from '../src/verdict.ts';

tolerateClosedOutput();
try {
    requireSupportedNode(process.versions.node);
    await compare({
        ...parseArguments(process.argv.slice(2)),
        repositoryRoot: fileURLToPath(new URL('../../', import.meta.url)),
        iterations: ITERATIONS,
        includeIdentical: false,
        log: (line) => console.log(line),
    });
} catch (error) {
    printFailure(error, console.error);
    process.exitCode = 1;
}
