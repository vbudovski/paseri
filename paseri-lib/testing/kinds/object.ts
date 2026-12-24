import fc from 'fast-check';
import { faultyObject, validFields, validObject } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { type Field, fieldInputs, fieldsOf, type Mode, mode, objectInput } from '../object-input.ts';
import { objectSchema } from '../object-schema.ts';
import { acceptsOnly } from '../value-classes.ts';

type ObjectSpec = { readonly kind: 'object'; readonly mode: Mode; readonly fields: readonly Field[] };

const objectKind: KindModule<ObjectSpec> = {
    specs: (children) => fc.record({ kind: fc.constant('object'), mode, fields: fieldsOf(children) }),
    children: ({ fields }) => fields.map(([, field]) => field),
    build: ({ fields, mode: objectMode }, nested) => objectSchema(fields, objectMode, nested),
    arbitraryInput: ({ fields }, nested, style) => objectInput(fieldInputs(fields, nested), style),
    acceptedClasses: () => ['plainObject', 'nullPrototypeObject'],
    validInput: ({ fields, mode: objectMode }, nested) => {
        const valid = validFields(fields, nested);
        return valid === undefined ? undefined : validObject(valid, objectMode, nested);
    },
    faultyInput: ({ fields, mode: objectMode }, nested) => faultyObject(fields, [], objectMode, nested),
    // An instance of a class, or an object that hides its constructor, is not a plain object.
    verdicts: [
        {
            spec: {
                kind: 'object',
                mode: 'passthrough',
                fields: [['foo', { kind: 'optional', inner: { kind: 'unknown' } }]],
            },
            verdicts: acceptsOnly(['plainObject', 'nullPrototypeObject']),
        },
    ],
};

export { type ObjectSpec, objectKind };
