import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Runs Vector as a per-user background service:
 * a launchd agent on macOS, a systemd user unit on Linux.
 */

export const SERVICE_LABEL = "local.vector.server";
const SYSTEMD_UNIT = "vector.service";

export interface ServiceOptions {
  /** Absolute path of the command to run (the compiled vector binary). */
  command: string;
  host: string;
  port: number;
  dbPath: string;
  webDir: string | null;
  /** PATH for the service, so scouts find `claude`. */
  path: string;
}

function run(cmd: string, args: string[], allowFailure = false): { ok: boolean; out: string } {
  const res = spawnSync(cmd, args, { encoding: "utf-8" });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
  if (res.status !== 0 && !allowFailure) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${out || `exit ${res.status}`}`);
  }
  return { ok: res.status === 0, out };
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function serviceArgs(opts: ServiceOptions): string[] {
  const args = [opts.command, "serve", "--host", opts.host, "--port", String(opts.port), "--db", opts.dbPath];
  if (opts.webDir) args.push("--web-dir", opts.webDir);
  return args;
}

// ---------- macOS (launchd) ----------

const plistPath = () => join(homedir(), "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
const logPath = () => join(homedir(), "Library", "Logs", "vector", "vector.log");
const guiDomain = () => `gui/${process.getuid?.() ?? 501}`;

export function renderLaunchdPlist(opts: ServiceOptions): string {
  const args = serviceArgs(opts)
    .map((a) => `\t\t<string>${xmlEscape(a)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${SERVICE_LABEL}</string>
\t<key>ProgramArguments</key>
\t<array>
${args}
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>10</integer>
\t<key>ProcessType</key>
\t<string>Background</string>
\t<key>StandardOutPath</key>
\t<string>${xmlEscape(logPath())}</string>
\t<key>StandardErrorPath</key>
\t<string>${xmlEscape(logPath())}</string>
</dict>
</plist>
`;
}

function installLaunchd(opts: ServiceOptions): string {
  const path = plistPath();
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(dirname(logPath()), { recursive: true });
  // Replace a running copy so a reinstall picks up the new binary.
  run("launchctl", ["bootout", `${guiDomain()}/${SERVICE_LABEL}`], true);
  writeFileSync(path, renderLaunchdPlist(opts), "utf-8");
  run("launchctl", ["bootstrap", guiDomain(), path]);
  return `Installed ${path}\nLogs: ${logPath()}`;
}

function uninstallLaunchd(): string {
  run("launchctl", ["bootout", `${guiDomain()}/${SERVICE_LABEL}`], true);
  const path = plistPath();
  if (existsSync(path)) rmSync(path);
  return `Removed ${path}`;
}

function statusLaunchd(): string {
  const res = run("launchctl", ["print", `${guiDomain()}/${SERVICE_LABEL}`], true);
  if (!res.ok) return "Not installed.";
  const state = res.out.match(/^\s*state = (.+)$/m)?.[1] ?? "unknown";
  const pid = res.out.match(/^\s*pid = (\d+)$/m)?.[1];
  return `launchd ${SERVICE_LABEL}: ${state}${pid ? ` (pid ${pid})` : ""}\nLogs: ${logPath()}`;
}

// ---------- Linux (systemd --user) ----------

const unitPath = () => join(homedir(), ".config", "systemd", "user", SYSTEMD_UNIT);

function systemdQuote(arg: string): string {
  return /[\s"'\\]/.test(arg) ? `"${arg.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"` : arg;
}

export function renderSystemdUnit(opts: ServiceOptions): string {
  return `[Unit]
Description=Vector decisions and signals for agents
After=network-online.target

[Service]
Type=simple
Environment=${systemdQuote(`PATH=${opts.path}`)}
ExecStart=${serviceArgs(opts).map(systemdQuote).join(" ")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

function installSystemd(opts: ServiceOptions): string {
  const path = unitPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderSystemdUnit(opts), "utf-8");
  run("systemctl", ["--user", "daemon-reload"]);
  run("systemctl", ["--user", "enable", SYSTEMD_UNIT]);
  run("systemctl", ["--user", "restart", SYSTEMD_UNIT]);
  const linger = run("loginctl", ["show-user", process.env.USER ?? "", "--property=Linger"], true);
  const note = linger.out.includes("Linger=yes")
    ? ""
    : "\nTo keep it running after you log out, run: sudo loginctl enable-linger $USER";
  return `Installed ${path}\nLogs: journalctl --user -u ${SYSTEMD_UNIT}${note}`;
}

function uninstallSystemd(): string {
  run("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT], true);
  const path = unitPath();
  if (existsSync(path)) rmSync(path);
  run("systemctl", ["--user", "daemon-reload"], true);
  return `Removed ${path}`;
}

function statusSystemd(): string {
  const res = run("systemctl", ["--user", "is-active", SYSTEMD_UNIT], true);
  return existsSync(unitPath()) ? `systemd ${SYSTEMD_UNIT}: ${res.out}` : "Not installed.";
}

// ---------- entry ----------

function platform(): "darwin" | "linux" {
  if (process.platform === "darwin" || process.platform === "linux") return process.platform;
  throw new Error(`Background service is not supported on ${process.platform}.`);
}

export function installService(opts: ServiceOptions): string {
  return platform() === "darwin" ? installLaunchd(opts) : installSystemd(opts);
}

export function uninstallService(): string {
  return platform() === "darwin" ? uninstallLaunchd() : uninstallSystemd();
}

export function serviceStatus(): string {
  return platform() === "darwin" ? statusLaunchd() : statusSystemd();
}
