// A default export on purpose: the fixture checks that a default import survives Vite's import rewriting.
export default function isPositive(value: number): boolean {
    return value > 0;
}
