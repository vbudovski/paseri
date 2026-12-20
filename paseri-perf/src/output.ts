function ignore(): void {}

/**
 * Opens stdout and stderr now and ignores their write errors, so a closed terminal cannot stop the cleanup.
 */
function tolerateClosedOutput(): void {
    // Node opens each stream on first use, and on macOS that open blocks for good once the terminal has closed.
    // After that, writes fail with EIO, or EPIPE for a pipe, and an unhandled stream error would end the process.
    process.stdout.on('error', ignore);
    process.stderr.on('error', ignore);
}

export { tolerateClosedOutput };
