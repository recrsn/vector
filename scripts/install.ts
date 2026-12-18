// Install the packaged release for this user and run it as a background service.
// File: ~/.local/share/vector/vector (the web app is inside it), command: ~/.local/bin/vector.
import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const dist = resolve(import.meta.dir, "..", "dist");
if (!existsSync(join(dist, "vector"))) {
  console.error("No package found. Run `bun run package` first.");
  process.exit(1);
}

const home = join(homedir(), ".local", "share", "vector");
const binDir = join(homedir(), ".local", "bin");
mkdirSync(home, { recursive: true });
mkdirSync(binDir, { recursive: true });

// Replace the old release in place; the database lives in ~/.local/state and is untouched.
rmSync(join(home, "web"), { recursive: true, force: true }); // Releases before the web app moved into the binary.
rmSync(join(home, "vector"), { force: true });
cpSync(join(dist, "vector"), join(home, "vector"));

const link = join(binDir, "vector");
rmSync(link, { force: true });
symlinkSync(join(home, "vector"), link);

await $`${join(home, "vector")} service install ${process.argv.slice(2)}`;
