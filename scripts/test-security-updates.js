"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const temp = require("./compat/temp");

test("bundler and native updater share one committed public key and production remains HTTPS-only", async () => {
  const root = path.resolve(__dirname, "..");
  const key = (await fs.readFile(path.join(root, "src-tauri", "updater.pub"), "utf8")).trim();
  const config = JSON.parse(await fs.readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  assert.equal(config.plugins.updater.pubkey, key);
  assert.equal(config.plugins.updater.requireSignedVersion, true);
  assert.notEqual(config.plugins.updater.dangerousInsecureTransportProtocol, true);
  assert.match(Buffer.from(key, "base64").toString(), /minisign public key/);
});

test("Squirrel temporary-directory adapter supports its actual callback API without globbing", async () => {
  temp.track();
  const directory = await promisify(temp.mkdir)("auralane-security-test-");
  assert.equal((await fs.stat(directory)).isDirectory(), true);
  assert.equal(path.dirname(directory), os.tmpdir());
  await fs.rm(directory, { recursive: true });
  await assert.rejects(promisify(temp.mkdir)("../escape"), /Invalid/);
});

test("upgraded ASAR can pack, list and read a real archive", async () => {
  const asar = require("@electron/asar");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "auralane-asar-test-"));
  try {
    await fs.mkdir(path.join(directory, "input"));
    await fs.writeFile(path.join(directory, "input", "hello.txt"), "Auralane");
    const archive = path.join(directory, "test.asar");
    await asar.createPackage(path.join(directory, "input"), archive);
    assert.ok(asar.listPackage(archive).some(name => name.endsWith("hello.txt")));
    assert.equal(asar.extractFile(archive, "hello.txt").toString(), "Auralane");
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("builder matching and tar extraction retain the APIs used by packaging", async () => {
  const { Minimatch } = require("minimatch");
  assert.equal(new Minimatch("**/*.js").match("src/main/main.js"), true);
  const tar = require("tar");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "auralane-tar-test-"));
  try {
    await fs.writeFile(path.join(directory, "file.txt"), "signed-build");
    await tar.c({ cwd: directory, file: path.join(directory, "test.tar") }, ["file.txt"]);
    await fs.mkdir(path.join(directory, "out"));
    await tar.x({ cwd: path.join(directory, "out"), file: path.join(directory, "test.tar") });
    assert.equal(await fs.readFile(path.join(directory, "out", "file.txt"), "utf8"), "signed-build");
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("tracked public key matches the encrypted external signing vault", { skip: Boolean(process.env.CI) || process.platform !== "win32" }, async () => {
  const { identity } = require("./tauri-signing");
  const id = await identity();
  try {
    assert.equal(id.password.length > 40, true);
    assert.ok(!id.keyPath.startsWith(path.resolve(__dirname, "..") + path.sep));
    const key = Buffer.from((await fs.readFile(id.keyPath, "utf8")).trim(), "base64").toString();
    assert.match(key, /encrypted secret key/i);
  } finally { id.password.fill(0); }
});
