"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const semver = require("semver");

async function create({ directory, output, repository, version, productName, binary, notes = "" }) {
  if (semver.valid(version) !== version) throw new Error("Invalid release version");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error("Invalid GitHub repository");
  const files = await fs.readdir(directory);
  const expected = productName && `${productName}_${version}_x64-setup.exe`;
  const installers = files.filter(file => (!expected || file === expected) && file.endsWith(".exe") && files.includes(file + ".sig"));
  if (installers.length !== 1) throw new Error("Exactly one signed NSIS installer is required");
  if (binary) {
    const executable = await fs.readFile(binary);
    for (const prefix of [process.env.USERPROFILE, path.resolve(__dirname, "..")]) {
      if (!prefix) continue;
      for (const location of [prefix, prefix.replaceAll("\\", "/")]) {
        if (executable.includes(location) || executable.includes(Buffer.from(location, "utf16le"))) {
          throw new Error("Local build path in application binary; rebuild with path remapping before release");
        }
      }
    }
  }
  const original = path.join(directory, installers[0]), filename = `Auralane-Tauri-${version}-x64-setup.exe`;
  const signature = (await fs.readFile(original + ".sig", "utf8")).trim();
  if (!signature || signature.length > 8192) throw new Error("Missing or oversized Tauri signature");
  const bytes = await fs.readFile(original);
  await fs.mkdir(output, { recursive: true });
  await fs.copyFile(original, path.join(output, filename));
  await fs.copyFile(original + ".sig", path.join(output, filename + ".sig"));
  const manifest = { version, notes, pub_date: new Date().toISOString(), platforms: {
    "windows-x86_64": { signature, url: `https://github.com/${repository}/releases/download/tauri-v${version}/${filename}` }
  } };
  await fs.writeFile(path.join(output, "latest-tauri.json"), JSON.stringify(manifest, null, 2) + "\n");
  // Electron 1.1.0 follows the GitHub latest release, not the Tauri channel.
  // Both updaters must receive the exact same verified installer.
  const sha512 = crypto.createHash("sha512").update(bytes).digest("base64");
  const legacy = {version,files:[{url:filename,sha512,size:bytes.length}],path:filename,sha512,releaseDate:manifest.pub_date};
  await fs.writeFile(path.join(output,"latest.yml"),require("js-yaml").dump(legacy));
  await fs.writeFile(path.join(output, "SHA256SUMS.txt"), `${crypto.createHash("sha256").update(bytes).digest("hex")}  ${filename}\n`);
  return manifest;
}
if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  const { version, productName } = require("../src-tauri/tauri.conf.json");
  const notesPath = process.argv[2];
  (async () => create({ directory: path.join(root, "src-tauri/target/release/bundle/nsis"), output: path.join(root, "dist-tauri"),
    binary: path.join(root, "src-tauri/target/release/auralane-player.exe"),
    repository: "adam10000423-oss/Auralane", version, productName, notes: notesPath ? await fs.readFile(path.resolve(notesPath), "utf8") : "" }))()
    .then(manifest => console.log(`Prepared signed Tauri update ${manifest.version}; nothing was published.`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { create };
