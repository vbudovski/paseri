import type { EventEmitter } from 'node:events';
import { constants } from 'node:os';
import { ExpectedFailure } from './failure.ts';
import type { ExecutionHooks } from './schedule.ts';

interface Interruption {
    readonly signal: AbortSignal;
    readonly remove: () => void;
}

// The measuring process has its own process group, so the runner stops it on every signal a terminal sends.
const INTERRUPT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

function cleanupOnInterrupt(
    signals: Pick<EventEmitter, 'on' | 'off'>,
    cleanup: () => Promise<void>,
    exit: (code: number) => void,
    log: (line: string) => void,
): () => void {
    let stopping = false;
    const listeners = INTERRUPT_SIGNALS.map((signal) => [signal, () => onSignal(signal)] as const);
    // Closing a terminal sends a burst of signals. Once cleanup has started, the listeners stay until exit, so a later
    // signal can't take its default action and end the runner part-way through.
    function remove(): void {
        if (stopping) {
            return;
        }
        for (const [signal, listener] of listeners) {
            signals.off(signal, listener);
        }
    }
    function onSignal(signal: (typeof INTERRUPT_SIGNALS)[number]): void {
        if (stopping) {
            return;
        }
        stopping = true;
        log(`Received ${signal}: stopping and cleaning up. Further signals are ignored until that finishes.`);
        cleanup()
            .catch((error: unknown) => console.error(error))
            .finally(() => exit(128 + constants.signals[signal]));
    }
    for (const [signal, listener] of listeners) {
        signals.on(signal, listener);
    }
    return remove;
}

function watchInterrupt(
    signals: Pick<EventEmitter, 'on' | 'off'>,
    cleanup: () => Promise<void>,
    exit: (code: number) => void,
    log: (line: string) => void,
): Interruption {
    const controller = new AbortController();
    const remove = cleanupOnInterrupt(
        signals,
        () => {
            controller.abort(new ExpectedFailure('Interrupted'));
            return cleanup();
        },
        exit,
        log,
    );
    return { signal: controller.signal, remove };
}

function stopOnInterrupt(signal: AbortSignal, hooks: ExecutionHooks): ExecutionHooks {
    return {
        ...hooks,
        beforePair: async () => {
            signal.throwIfAborted();
            await hooks.beforePair();
            signal.throwIfAborted();
        },
    };
}

export { cleanupOnInterrupt, type Interruption, stopOnInterrupt, watchInterrupt };
