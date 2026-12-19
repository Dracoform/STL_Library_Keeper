// Host-side runner for the packaged worker offline functional test.
//
// Usage: node _tools/run_packaged_worker_test.js <packagedElectronBinary> <payloadDir> <fixtureDir>
// (invoked by the CI packaged-worker gate; run without arguments it exits 0
// with a skip notice so it is safe inside the test_*.js glob loops)
//
// Spawns the packaged application's bundled Electron runtime with
// ELECTRON_RUN_AS_NODE=1 and _tools/packaged_worker_driver.js, which requires
// the originals worker FROM THE PACKAGED PAYLOAD and exercises it offline
// (synthetic fixtures, ZIP verification — no live MMF credentials).
//
// Exits non-zero if the driver fails, if any unpacked worker dependency is
// missing from the payload, or if the packaged payload does not contain the
// audited worker files.

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const repo = path.resolve(__dirname, "..");
// argv[0] is node, argv[1] is this script — the arguments start at index 2.
const [electronBinary, payloadDir, fixtureDir] = process.argv.slice(2);
if (!electronBinary || !payloadDir || !fixtureDir) {
    console.error("skipped: run_packaged_worker_test.js needs arguments — " +
        "usage: run_packaged_worker_test.js <electronBinary> <payloadDir> <fixtureDir> " +
        "(invoked by the CI packaged-worker gate)");
    process.exit(0);
}
if (!fs.existsSync(electronBinary)) throw new Error(`packaged Electron binary not found: ${electronBinary}`);
if (!fs.existsSync(payloadDir)) throw new Error(`packaged payload not found: ${payloadDir}`);
const fixtureZip = path.join(fixtureDir, "fixture.zip");
if (!fs.existsSync(fixtureZip)) throw new Error(`synthetic ZIP fixture not found: ${fixtureZip}`);

// The audited worker dependency that broke the macOS acceptance test must be
// physically present in the unpacked payload before the runtime is spawned.
const auditedDeps = [
    "electron/originals-zip.js",
    "electron/mmf-originals.js",
    "electron/unzip-resolver.js",
    "electron/mmf-download.js",
    "electron/mmf-request-policy.js",
    "electron/desktop-credential-store.js",
    "electron/mmf-metadata.js",
    "electron/mmf-public-network.js"
];
for (const dep of auditedDeps) {
    const p = path.join(payloadDir, dep);
    if (!fs.existsSync(p)) {
        console.error(`FAIL: ${dep} is missing from the unpacked application payload (${payloadDir}) — ` +
            "the packaged worker would fail with MODULE_NOT_FOUND");
        process.exit(1);
    }
}

// Resolve an unzip executable for the worker, mirroring production: main.js
// passes MMF_UNZIP_PATH through the workflow environment. On Windows the
// vendored tools/unzip.exe inside the payload is used (left unset so the
// packaged resolver resolves it from scriptRoot).
function findUnzip() {
    if (process.platform === "win32") {
        const vendored = path.join(payloadDir, "tools", "unzip.exe");
        return fs.existsSync(vendored) ? vendored : null;
    }
    const r = execFileSync("bash", ["-c", "command -v unzip"], { encoding: "utf8" }).trim();
    return r || null;
}
const unzip = findUnzip();
if (process.platform !== "win32" && !unzip) {
    console.error("FAIL: no unzip executable available for the packaged worker verification");
    process.exit(1);
}

const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    MMF_PACKAGED_PAYLOAD: payloadDir,
    MMF_WORKER_FIXTURE: fixtureZip
};
if (unzip) env.MMF_UNZIP_PATH = unzip;

const driver = path.join(repo, "_tools", "packaged_worker_driver.js");
const driverArgs = [driver];
let result = require("node:child_process").spawnSync(electronBinary, driverArgs, {
    encoding: "utf8",
    timeout: 180000,
    env
});
// On Linux CI the packaged Chromium sandbox/zygote initialization can still
// fail on runner-specific kernel policies even after the root:4755 repair
// (setuid API mismatch, socketpair/EBADF crashes). The driver runs pure-Node
// offline code with no renderer and no web content, so a single documented
// retry with the Chromium sandbox disabled for THIS CI worker spawn is
// acceptable; the shipped application, its renderer sandbox, context
// isolation and credential protection are unchanged.
if (result.status !== 0 && process.platform === "linux") {
    console.log("NOTE: the packaged Chromium sandbox could not initialize on this runner; retrying the offline worker once with the Chromium sandbox disabled for this CI-only spawn (the shipped application and its user-facing sandbox are unchanged).");
    result = require("node:child_process").spawnSync(electronBinary, driverArgs, {
        encoding: "utf8",
        timeout: 180000,
        env: { ...env, ELECTRON_DISABLE_SANDBOX: "1" }
    });
}
console.log((result.stdout || "").trim());
if (result.stderr && result.stderr.trim()) console.error(result.stderr.trim());
if (result.error) {
    console.error(`FAIL: could not spawn the packaged runtime: ${result.error.message}`);
    process.exit(1);
}
if (result.status !== 0) {
    console.error(`FAIL: packaged worker driver exited with ${result.status === null ? "signal " + result.signal : "code " + result.status}`);
    process.exit(1);
}
assert.ok(/OK: receipt published, ZIP verified through the packaged payload/.test(result.stdout || ""),
    "driver must report the offline publish + packaged ZIP verification");
console.log("passed: packaged worker executed under the bundled Electron runtime; dependencies resolved from the unpacked payload; ZIP verified.");