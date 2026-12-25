"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { identity, cli } = require("./tauri-signing");
async function main() {
  const id = await identity();
  const root = path.resolve(__dirname, "..");
  const output = path.join(root, "dist-tauri", "update-test");
  await fs.mkdir(output, { recursive: true });
  try {
    const env = { TAURI_SIGNING_PRIVATE_KEY: await fs.readFile(id.keyPath, "utf8"), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: id.password.toString(),
      PATH: path.join(process.env.USERPROFILE, ".cargo", "bin") + path.delimiter + process.env.PATH,
      CARGO_PROFILE_RELEASE_LTO: "false", CARGO_PROFILE_RELEASE_OPT_LEVEL: "0", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16" };
    for (const version of ["1.1.0", "1.1.1"]) {
      const config = { productName: "Auralane Update Test", identifier: "com.auralane.tauri.update-test", version,
        plugins: { updater: { dangerousInsecureTransportProtocol: true, windows: { installMode: "quiet" } } },
        bundle: { windows: { nsis: { startMenuFolder: "Auralane Update Test" } } } };
      await cli(["build", "--config", "src-tauri/tauri.update.conf.json", "--features", "updater-integration-test", "--config", JSON.stringify(config), "--ci"], env);
      const source = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
      const files = (await fs.readdir(source)).filter(file => file.includes(`_${version}_`) && file.endsWith(".exe"));
      if (files.length !== 1) throw new Error("Expected exactly one versioned test installer");
      for (const suffix of ["", ".sig"]) await fs.copyFile(path.join(source, files[0] + suffix), path.join(output, version + ".exe" + suffix));
      console.log(`Isolated signed installer ${version} ready.`);
    }
  } finally { id.password.fill(0); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
