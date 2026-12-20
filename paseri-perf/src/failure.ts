class ExpectedFailure extends Error {}

class HttpStatusError extends Error {}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function printFailure(error: unknown, print: (value: unknown) => void): void {
    print(error instanceof ExpectedFailure ? error.message : error);
}

// One line for a log: a failed command's message puts the command first and its stderr on the lines after.
function errorReason(error: unknown): string {
    return messageOf(error)
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line !== '')
        .join('; ');
}

export { ExpectedFailure, errorReason, HttpStatusError, messageOf, printFailure };
