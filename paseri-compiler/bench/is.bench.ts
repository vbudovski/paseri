import * as p from '@paseri/paseri';
import { compileSchema } from './_harness.ts';

const { bench } = Deno;

const numbersSchema = p.array(p.number());
const strictSchema = p.object({ id: p.number(), name: p.string(), active: p.boolean() });
const refineStripSchema = p
    .object({ values: p.array(p.number()) })
    .strip()
    .refine((value) => value.values.length > 0, { code: 'empty' });

const numbersValid = Array.from({ length: 10_000 }, (_, index) => index);
const numbersInvalidFirst = ['0', ...numbersValid.slice(1)];
const numbersInvalidEverywhere = numbersValid.map((value) => String(value));
const strictWithUnknownKeys = { id: 1, name: 'Ada', active: true, extra: 'unknown' };
const refineStripValid = { values: numbersValid };
const refineStripInvalidEverywhere = { values: numbersInvalidEverywhere };

// Every result feeds the sink, which is read once at exit, so no call's result is left unused.
let sink = 0;

const compiledNumbers = await compileSchema(numbersSchema, 'Numbers');
const compiledStrict = await compileSchema(strictSchema, 'Strict');
const compiledRefineStrip = await compileSchema(refineStripSchema, 'RefineStrip');

bench('Paseri (AOT) is', { group: 'is valid', baseline: true }, () => {
    sink += Number(compiledNumbers.is(numbersValid));
});
bench('Paseri (AOT) safeParse', { group: 'is valid' }, () => {
    sink += Number(compiledNumbers.safeParse(numbersValid).ok);
});
bench('Paseri is', { group: 'is valid' }, () => {
    sink += Number(numbersSchema.is(numbersValid));
});

bench('Paseri (AOT) is', { group: 'is invalid first element', baseline: true }, () => {
    sink += Number(compiledNumbers.is(numbersInvalidFirst));
});
bench('Paseri (AOT) safeParse', { group: 'is invalid first element' }, () => {
    sink += Number(compiledNumbers.safeParse(numbersInvalidFirst).ok);
});
bench('Paseri is', { group: 'is invalid first element' }, () => {
    sink += Number(numbersSchema.is(numbersInvalidFirst));
});

bench('Paseri (AOT) is', { group: 'is invalid everywhere', baseline: true }, () => {
    sink += Number(compiledNumbers.is(numbersInvalidEverywhere));
});
bench('Paseri (AOT) safeParse', { group: 'is invalid everywhere' }, () => {
    sink += Number(compiledNumbers.safeParse(numbersInvalidEverywhere).ok);
});
bench('Paseri is', { group: 'is invalid everywhere' }, () => {
    sink += Number(numbersSchema.is(numbersInvalidEverywhere));
});

bench('Paseri (AOT) is', { group: 'is strict with unknown keys', baseline: true }, () => {
    sink += Number(compiledStrict.is(strictWithUnknownKeys));
});
bench('Paseri (AOT) safeParse', { group: 'is strict with unknown keys' }, () => {
    sink += Number(compiledStrict.safeParse(strictWithUnknownKeys).ok);
});
bench('Paseri is', { group: 'is strict with unknown keys' }, () => {
    sink += Number(strictSchema.is(strictWithUnknownKeys));
});

bench('Paseri (AOT) is', { group: 'is refine over strip (valid)', baseline: true }, () => {
    sink += Number(compiledRefineStrip.is(refineStripValid));
});
bench('Paseri (AOT) safeParse', { group: 'is refine over strip (valid)' }, () => {
    sink += Number(compiledRefineStrip.safeParse(refineStripValid).ok);
});
bench('Paseri is', { group: 'is refine over strip (valid)' }, () => {
    sink += Number(refineStripSchema.is(refineStripValid));
});

bench('Paseri (AOT) is', { group: 'is refine over strip (invalid everywhere)', baseline: true }, () => {
    sink += Number(compiledRefineStrip.is(refineStripInvalidEverywhere));
});
bench('Paseri (AOT) safeParse', { group: 'is refine over strip (invalid everywhere)' }, () => {
    sink += Number(compiledRefineStrip.safeParse(refineStripInvalidEverywhere).ok);
});
bench('Paseri is', { group: 'is refine over strip (invalid everywhere)' }, () => {
    sink += Number(refineStripSchema.is(refineStripInvalidEverywhere));
});

addEventListener('unload', () => {
    if (sink < 0) {
        console.log(sink);
    }
});
