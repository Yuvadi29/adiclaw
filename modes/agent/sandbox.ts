import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export interface SandboxSettings {
    /** Whether commands may use the network. */
    network: boolean;
}

/** Credentials that commands in a project have no reason to read. */
const HIDDEN = [".ssh", ".aws", ".gnupg", ".adiclaw", ".kube", ".docker", ".netrc", ".config/gcloud", ".config/gh"];
/** Package caches, without which installs fail. */
const CACHES = [".bun/install/cache", ".npm", ".cache", "Library/Caches"];

function existing(paths: string[]): string[] {
    return paths.filter((p) => fs.existsSync(p)).map((p) => fs.realpathSync(p));
}

function locations(root: string) {
    const home = homedir();
    const realRoot = fs.realpathSync(root);
    return {
        root: realRoot,
        writable: existing([tmpdir(), "/tmp", ...CACHES.map((p) => path.join(home, p))]),
        hidden: existing(HIDDEN.map((p) => path.join(home, p))),
        // Git runs these on its own, so a command could use them to act later, outside the sandbox
        readOnly: [".git/hooks", ".git/config"].map((p) => path.join(realRoot, p)),
    };
}

/** Command line for macOS. Paths are passed as parameters, never spliced into the profile. */
export function seatbeltArgs(command: string, root: string, { network }: SandboxSettings): string[] {
    const { root: realRoot, writable, hidden, readOnly } = locations(root);
    const params: string[] = [];
    const param = (value: string) => {
        params.push("-D", `P${params.length / 2}=${value}`);
        return `(param "P${params.length / 2 - 1}")`;
    };
    const subpaths = (paths: string[]) => paths.map((p) => `(subpath ${param(p)})`).join(" ");

    // The last matching rule wins
    const profile = [
        "(version 1)",
        "(allow default)",
        "(deny file-write*)",
        `(allow file-write* ${subpaths([realRoot, ...writable])})`,
        '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/fd/"))',
        `(deny file-write* ${subpaths(readOnly)})`,
        ...(hidden.length ? [`(deny file-read* file-write* ${subpaths(hidden)})`] : []),
        // Either could start a program that is not in the sandbox
        '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript"))',
        "(deny appleevent-send)",
        ...(network ? [] : ["(deny network*)"]),
    ].join("\n");
    return [...params, "-p", profile, "/bin/bash", "-c", command];
}

/** Command line for Linux. */
export function bubblewrapArgs(command: string, root: string, { network }: SandboxSettings): string[] {
    const { root: realRoot, writable, hidden, readOnly } = locations(root);
    // Only something that exists can be mounted read-only
    const git = path.join(realRoot, ".git");
    if (fs.statSync(git, { throwIfNoEntry: false })?.isDirectory()) fs.mkdirSync(path.join(git, "hooks"), { recursive: true });
    const bind = (flag: string, paths: string[]) => paths.flatMap((p) => [flag, p, p]);
    return [
        "--ro-bind", "/", "/",
        "--dev", "/dev",
        ...bind("--bind", [...writable, realRoot]),
        ...bind("--ro-bind", existing(readOnly)),
        ...hidden.flatMap((p) => (fs.statSync(p).isDirectory() ? ["--tmpfs", p] : ["--ro-bind", "/dev/null", p])),
        ...(network ? [] : ["--unshare-net"]),
        "--die-with-parent", "--new-session",
        "--chdir", realRoot,
        "--", "bash", "-c", command,
    ];
}

/** Program and arguments that run a command in the sandbox. Throws where there is none, so nothing runs unprotected. */
export function sandboxCommand(command: string, root: string, sandbox: SandboxSettings): { program: string; args: string[] } {
    const program = process.platform === "darwin" ? "/usr/bin/sandbox-exec" : Bun.which("bwrap");
    if (process.platform === "darwin" && fs.existsSync(program!)) {
        return { program: program!, args: seatbeltArgs(command, root, sandbox) };
    }
    if (process.platform === "linux" && program) {
        return { program, args: bubblewrapArgs(command, root, sandbox) };
    }
    const hint = process.platform === "linux" ? "Install bubblewrap" : "It is not supported on this system";
    throw new Error(`The sandbox is on but not available. ${hint}, or remove "sandbox" from ~/.adiclaw/config.json.`);
}
