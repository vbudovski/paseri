import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

const CLOSE_TERMINAL = `
import os, pty, select, sys, time

ready_file, ready_lines, command = sys.argv[1], int(sys.argv[2]), sys.argv[3:]
pid, terminal = pty.fork()
if pid == 0:
    os.execv(command[0], command)

def count_lines():
    try:
        with open(ready_file) as handle:
            return len([line for line in handle if line.strip()])
    except FileNotFoundError:
        return 0

deadline = time.time() + 60
while count_lines() < ready_lines and time.time() < deadline:
    if select.select([terminal], [], [], 0.05)[0]:
        try:
            os.read(terminal, 4096)
        except OSError:
            break
time.sleep(0.3)
os.close(terminal)
deadline = time.time() + 30
while time.time() < deadline:
    finished, status = os.waitpid(pid, os.WNOHANG)
    if finished:
        print(os.waitstatus_to_exitcode(status))
        sys.exit(0)
    time.sleep(0.05)
os.kill(pid, 9)
os.waitpid(pid, 0)
print('timeout')
`;

const TYPE_AT_PROMPT = `
import os, pty, select, sys, time

folder, command_line, ready_file, ready_lines = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
pid, terminal = pty.fork()
if pid == 0:
    os.chdir(folder)
    os.execvpe('zsh', ['zsh', '-f', '-i'], dict(os.environ, PS1='$ '))

def read_some():
    if select.select([terminal], [], [], 0.05)[0]:
        try:
            return os.read(terminal, 4096)
        except OSError:
            return b''
    return b''

def count_lines():
    try:
        with open(ready_file) as handle:
            return len([line for line in handle if line.strip()])
    except FileNotFoundError:
        return 0

seen = b''
deadline = time.time() + 10
while b'$ ' not in seen and time.time() < deadline:
    seen += read_some()
os.write(terminal, (command_line + '\\n').encode())
deadline = time.time() + 60
while count_lines() < ready_lines and time.time() < deadline:
    read_some()
time.sleep(0.3)
os.close(terminal)
deadline = time.time() + 10
while time.time() < deadline:
    finished, status = os.waitpid(pid, os.WNOHANG)
    if finished:
        sys.exit(0)
    time.sleep(0.05)
os.kill(pid, 9)
os.waitpid(pid, 0)
`;

/**
 * Types a command at the prompt of an interactive zsh on a terminal of its own, as a person would, and closes the
 * terminal once `readyFile` has `readyLines` lines. Returns once the shell has gone; the command may still be running.
 */
async function typeThenCloseTerminal(
    folder: string,
    commandLine: string,
    readyFile: string,
    readyLines: number,
): Promise<void> {
    await runFile('python3', ['-I', '-c', TYPE_AT_PROMPT, folder, commandLine, readyFile, String(readyLines)]);
}

/**
 * Runs a command on a terminal of its own and closes the terminal once `readyFile` has `readyLines` lines.
 * Returns how the command ended: its exit code, minus the signal's number if a signal ended it, or `timeout`.
 */
async function closeTerminalWhenReady(
    readyFile: string,
    readyLines: number,
    command: readonly string[],
): Promise<string> {
    const { stdout } = await runFile('python3', [
        '-I',
        '-c',
        CLOSE_TERMINAL,
        readyFile,
        String(readyLines),
        ...command,
    ]);
    return stdout.trim();
}

export { closeTerminalWhenReady, typeThenCloseTerminal };
