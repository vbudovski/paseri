import '@paseri/paseri/introspect';
import { it } from '@std/testing/bdd';
import fc from 'fast-check';
import { propertyOptions } from '../../paseri-lib/testing/assertions.ts';
import { arbitraryCase, buildSchema } from '../../paseri-lib/testing/index.ts';
import { compileStandardSync } from './aot-shadow.ts';

it('matches the runtime for generated schemas and ordinary input', () => {
    fc.assert(
        fc.property(arbitraryCase('ordinary'), ({ spec, inputs, maxDepth }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            if (compileStandardSync(schema) === null) {
                throw new Error('schema did not AOT-compile');
            }
            const options = maxDepth === undefined ? undefined : { maxDepth };
            for (const input of inputs) {
                // The aot-shadow import also runs the compiled method for each call. It throws if the results differ.
                schema.safeParse(input, options);
                schema.is(input, options);
            }
        }),
        propertyOptions(1000),
    );
});
