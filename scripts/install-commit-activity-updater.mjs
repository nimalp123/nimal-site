import { execFileSync } from "node:child_process";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("The activity updater uses macOS launchd.");

const root = fileURLToPath(new URL("../", import.meta.url));
const updater = resolve(root, "scripts/sync-commit-activity.mjs");
const label = "com.nimalp123.commitmaxxing";
const target = resolve(homedir(), "Library/LaunchAgents", `${label}.plist`);
const logs = resolve(root, "artifacts");
const domain = `gui/${process.getuid()}`;
const service = `${domain}/${label}`;
const escapeXml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function stop() {
  try {
    execFileSync("/bin/launchctl", ["print", service], { stdio: "ignore" });
  } catch {
    return;
  }
  execFileSync("/bin/launchctl", ["bootout", service], { stdio: "inherit" });
}

if (process.argv.includes("--uninstall")) {
  stop();
  await unlink(target).catch((error) => { if (error.code !== "ENOENT") throw error; });
} else {
  await mkdir(dirname(target), { recursive: true });
  await mkdir(logs, { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>WorkingDirectory</key><string>${escapeXml(root)}</string>
  <key>ProgramArguments</key><array>
    <string>${escapeXml(process.execPath)}</string>
    <string>${escapeXml(updater)}</string>
    <string>--publish</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${escapeXml(`${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`)}</string>
  </dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${escapeXml(resolve(logs, "commit-activity.log"))}</string>
  <key>StandardErrorPath</key><string>${escapeXml(resolve(logs, "commit-activity-error.log"))}</string>
</dict></plist>
`;
  const pending = resolve(logs, `${label}.plist`);
  await writeFile(pending, plist, { mode: 0o600 });
  execFileSync("/usr/bin/plutil", ["-lint", pending], { stdio: "inherit" });
  stop();
  await writeFile(target, plist, { mode: 0o600 });
  execFileSync("/bin/launchctl", ["bootstrap", domain, target], { stdio: "inherit" });
  console.log("Installed the hourly Commitmaxxing updater.");
}
