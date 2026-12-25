"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const vault = path.join(process.env.APPDATA || "", "Auralane", "Signing");
const publicFile = path.join(root, "src-tauri", "updater.pub");

function child(command, args, options = {}, input) {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { cwd: root, windowsHide: true, ...options });
    let output = "";
    proc.stdout?.on("data", chunk => { output += chunk; });
    proc.stderr?.on("data", () => {});
    proc.on("error", () => reject(new Error("Signing helper could not start")));
    proc.on("exit", code => code === 0 ? resolve(output.trim()) : reject(new Error(`Signing helper failed (${code}); no secret output was logged`)));
    proc.stdin?.end(input);
  });
}

async function dpapi(value, decrypt = false) {
  const script = `Add-Type -AssemblyName System.Security
  $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  $result = [Security.Cryptography.ProtectedData]::${decrypt ? "Unprotect" : "Protect"}($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
  [Console]::Out.Write([Convert]::ToBase64String($result))`;
  return Buffer.from(await child("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["pipe", "pipe", "pipe"] }, value.toString("base64")), "base64");
}

async function cli(args, env = {}, quiet = false) {
  // Native CLI runs in a child, but arguments/passwords arrive through stdin, never its command line.
  return child(process.execPath, [__filename, "--internal-cli"], { env: { ...process.env, ...env }, stdio: ["pipe", quiet ? "pipe" : "inherit", quiet ? "pipe" : "inherit"] }, JSON.stringify(args));
}

async function initialize() {
  if (process.platform !== "win32" || !process.env.APPDATA) throw new Error("Windows CurrentUser DPAPI is required");
  if (path.resolve(vault).startsWith(root + path.sep)) throw new Error("Signing vault must be outside the repository");
  await fs.mkdir(vault, { recursive: true });
  const keyPath = path.join(vault, "updater.key");
  if (await fs.stat(keyPath).then(() => true, () => false)) {
    const existing = await identity(); existing.password.fill(0);
    console.log("Existing signing identity validated; no key was replaced."); return;
  }
  if (await fs.stat(publicFile).then(() => true, () => false)) throw new Error("Public key exists but private vault is missing; restore it instead of rotating silently");
  const password = crypto.randomBytes(48);
  const wrapped = await dpapi(Buffer.from(password.toString("base64")));
  await fs.writeFile(path.join(vault, "password.dpapi"), wrapped, { flag: "wx" });
  try {
    await cli(["signer", "generate", "--ci", "--write-keys", keyPath, "--password", password.toString("base64")], {}, true);
    await fs.copyFile(keyPath + ".pub", publicFile, require("node:fs").constants.COPYFILE_EXCL);
    const created = await identity(); created.password.fill(0);
    console.log("Created encrypted signing key outside the repository and installed its public key. Password is CurrentUser-DPAPI protected.");
  } finally { password.fill(0); }
}

async function identity() {
  const keyPath = path.join(vault, "updater.key");
  const expected = (await fs.readFile(publicFile, "utf8")).trim();
  const actual = (await fs.readFile(keyPath + ".pub", "utf8")).trim();
  if (!expected || expected !== actual) throw new Error("Local signing identity does not match the repository public key");
  const password = await dpapi(await fs.readFile(path.join(vault, "password.dpapi")), true);
  return { keyPath, pubkey: expected, password };
}

async function run() {
  const [action, ...args] = process.argv.slice(2);
  if (action === "--internal-cli") {
    let input = ""; for await (const chunk of process.stdin) input += chunk;
    await require("@tauri-apps/cli/main").run(JSON.parse(input), "tauri"); return;
  }
  if (action === "init") return initialize();
  const id = await identity();
  try {
    if (action === "status") {
      console.log(JSON.stringify({ configured: true, vault, publicKeyFingerprint: crypto.createHash("sha256").update(id.pubkey).digest("hex") })); return;
    }
    const env = { TAURI_SIGNING_PRIVATE_KEY: await fs.readFile(id.keyPath, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: id.password.toString(),
      AURALANE_UPDATER_PUBLIC_KEY: id.pubkey, PATH: path.join(process.env.USERPROFILE, ".cargo", "bin") + path.delimiter + process.env.PATH };
    if (action === "build") {
      // Panic locations in release binaries can otherwise contain the builder's home directory.
      const flags = process.env.CARGO_ENCODED_RUSTFLAGS?.split("\x1f") ?? process.env.RUSTFLAGS?.split(/\s+/) ?? [];
      env.CARGO_ENCODED_RUSTFLAGS = [
        ...flags.filter(Boolean),
        `--remap-path-prefix=${process.env.USERPROFILE}=/builder`,
        `--remap-path-prefix=${root}=/src/auralane`
      ].join("\x1f");
      await cli(["build", "--config", "src-tauri/tauri.update.conf.json", ...args], env);
    }
    else if (action === "sign" && args.length === 2) await cli(["signer", "sign", "--app-version", args[0], args[1]], env, true);
    else throw new Error("Usage: node scripts/tauri-signing.js init|status|build [Tauri flags]|sign <version> <file>");
  } finally { id.password.fill(0); }
}
if (require.main === module) run().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { identity, cli };
