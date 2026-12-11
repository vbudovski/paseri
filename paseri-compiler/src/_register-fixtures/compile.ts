// Test fixture: compiles each schema in schemas.ts and prints whether it accepts 2 and rejects 3, for register.test.ts
// to run with and without @paseri/compiler/register preloaded.
import '@paseri/paseri/introspect';
import { compileSync } from '../aot-shadow.ts';
import { schemas } from './schemas.ts';

for (const [name, schema] of Object.entries(schemas)) {
    const compiled = compileSync(schema);
    console.log(`${name}: ${compiled === null ? 'not compiled' : JSON.stringify([compiled(2).ok, compiled(3).ok])}`);
}
