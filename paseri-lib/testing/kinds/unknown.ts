import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import { junk } from '../junk.ts';
import type { KindModule } from '../kind.ts';
import {
    acceptsOnly,
    builtIns,
    classNames,
    numbers,
    objects,
    otherPrimitives,
    sampleOf,
    strings,
    temporals,
} from '../value-classes.ts';

type UnknownSpec = { readonly kind: 'unknown' };

const unknownKind: KindModule<UnknownSpec> = {
    specs: () => fc.constant({ kind: 'unknown' }),
    children: () => [],
    build: () => p.unknown(),
    arbitraryInput: () => junk,
    acceptedClasses: () => classNames,
    validInput: () => unchanged(sampleOf(classNames)),
    verdicts: [
        {
            spec: { kind: 'unknown' },
            verdicts: acceptsOnly([...numbers, ...strings, ...otherPrimitives, ...objects, ...builtIns, ...temporals]),
        },
    ],
};

export { type UnknownSpec, unknownKind };
