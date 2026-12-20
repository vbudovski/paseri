import * as semver from 'semver';
import { ExpectedFailure } from './failure.ts';

// RegExp.escape arrived in Node 24. Older Node loads the runner but throws only once a report has a failure to show.
const MINIMUM_NODE_VERSION = '24.0.0';

/** Stops with the floor in the message when the running Node is older than the suite supports. */
function requireSupportedNode(version: string): void {
    if (semver.lt(version, MINIMUM_NODE_VERSION)) {
        throw new ExpectedFailure(
            `This is Node ${version}, and paseri-perf needs Node ${MINIMUM_NODE_VERSION} or later. ` +
                'Put a newer Node first on PATH.',
        );
    }
}

export { requireSupportedNode };
