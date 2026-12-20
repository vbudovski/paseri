import { join } from 'node:path';
import type { EntryPoint, InputKind } from '../cases/_definition.ts';
import type { PerfCase } from './cases.ts';

const INPUT_FIELDS = {
    valid: 'valid',
    'extra-keys': 'extraKeys',
    invalid: 'invalid',
    'invalid-early': 'invalidEarly',
} as const;

const CALLS = {
    safeParse: '(value) => schema.safeParse(value)',
    parse: '(value) => schema.parse(value)',
    is: '(value) => schema.is(value)',
    standard: "(value) => schema['~standard'].validate(value)",
} as const;

const ACCEPTED_INPUTS: ReadonlySet<InputKind> = new Set(['valid', 'extra-keys']);

// A schema that accepts an invalid input, or rejects a valid one, would be timed on the wrong path.
function resultCheck(entry: EntryPoint, input: InputKind): string {
    const accepted = ACCEPTED_INPUTS.has(input);
    const mismatch = accepted
        ? `expected the ${input} input to be accepted, but it was rejected`
        : `expected the ${input} input to be rejected, but it was accepted`;
    if (entry === 'parse' && accepted) {
        return `try {
        call(input);
    } catch (error) {
        return \`${mismatch}: \${error instanceof Error ? error.message : String(error)}\`;
    }
    return undefined;`;
    }
    if (entry === 'parse') {
        return `try {
        call(input);
    } catch {
        return undefined;
    }
    return ${JSON.stringify(mismatch)};`;
    }
    const result = {
        safeParse: `call(input).ok !== ${accepted}`,
        is: `call(input) !== ${accepted}`,
        standard: `(call(input).issues === undefined) !== ${accepted}`,
    }[entry];
    return `if (${result}) {
        return ${JSON.stringify(mismatch)};
    }
    return undefined;`;
}

function entryFileName(caseId: string): string {
    return `${caseId.replaceAll('/', '__')}.ts`;
}

function entryPath(installFolder: string, caseId: string): string {
    return join(installFolder, 'entries', entryFileName(caseId));
}

function entrySource(perfCase: PerfCase): string {
    const compiled = perfCase.target === 'compiled';
    const generatedImport = compiled
        ? `import { ${perfCase.moduleName} } from '../generated/${perfCase.moduleName}.gen.ts';\n`
        : '';
    const schemaExpression = compiled ? perfCase.moduleName : 'definition.schema()';

    return `import { measureCall } from '../harness/measure.ts';
import { definitions } from '../cases/${perfCase.group}.ts';
import { findDefinition } from '../cases/_definition.ts';
${generatedImport}
function main() {
    const definition = findDefinition(definitions, ${JSON.stringify(perfCase.group)}, ${JSON.stringify(perfCase.definitionName)});
    const input = definition.inputs.${INPUT_FIELDS[perfCase.input]};
    const schema = ${schemaExpression};
    const call = ${CALLS[perfCase.entry]};
    const mismatch = checkResult(call, input);
    if (mismatch !== undefined) {
        console.error(mismatch);
        process.exitCode = 1;
        return;
    }
    console.log(JSON.stringify(measureCall(input, call)));
}

function checkResult(call, input) {
    ${resultCheck(perfCase.entry, perfCase.input)}
}

try {
    main();
} catch (error) {
    console.error(error);
    process.exitCode = 1;
}
`;
}

export { entryFileName, entryPath, entrySource };
