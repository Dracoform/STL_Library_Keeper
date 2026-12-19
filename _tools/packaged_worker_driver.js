// Packaged worker offline functional driver.
//
// Runs INSIDE the packaged application's bundled Electron runtime
// (ELECTRON_RUN_AS_NODE=1, spawned by _tools/test_packaged_worker.js) and
// requires the ORIGINALS WORKER FROM THE PACKAGED APPLICATION PAYLOAD
// (app.asar.unpacked). Any unpacked dependency missing from the payload —
// the defect that broke the macOS acceptance run (MODULE_NOT_FOUND:
// ./unzip-resolver at commit a5277bc) — fails right here.
//
// Exercises the worker offline with synthetic fixtures (no live MMF
// credentials, no network): a metadata transfer, a synthetic signed-archive
// payload, and ZIP verification through the packaged resolver chain.

"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");

// The payload must be ABSOLUTE: a relative path would be interpreted by
// require() as a module specifier ("Cannot find module 'dist/…'").
const payload = process.env.MMF_PACKAGED_PAYLOAD
    ? path.resolve(process.env.MMF_PACKAGED_PAYLOAD)
    : null;
if (!payload || !fs.existsSync(payload)) {
    throw new Error(`MMF_PACKAGED_PAYLOAD (app.asar.unpacked directory) not set or missing: ${process.env.MMF_PACKAGED_PAYLOAD}`);
}
const fixtureZip = process.env.MMF_WORKER_FIXTURE;
if (!fixtureZip || !fs.existsSync(fixtureZip)) throw new Error("MMF_WORKER_FIXTURE (synthetic ZIP) not set");

// These requires are the point of the test: they resolve against the
// UNPACKED payload, so every transitive worker dependency must be present
// there.
const { runOriginals, ORIGINALS_DIRECTORY } = require(path.join(payload, "electron", "mmf-originals.js"));
const { verifyOriginalZip } = require(path.join(payload, "electron", "originals-zip.js"));

const archiveBytes = fs.readFileSync(fixtureZip);
const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "packaged-worker-ws-")));
const metadata = {
    id: 42,
    name: "Packaged Worker Fixture",
    is_bought: true,
    files: {
        items: [{
            filename: "Packaged Fixture.zip",
            size: archiveBytes.length,
            download_url: "https://dlcc.myminifactory.com/fixtures/packaged-worker.zip?exp=1&sig=offline-test"
        }]
    }
};

function reply(body) {
    return Object.assign(Readable.from([body]), { statusCode: 200, headers: {} });
}

// Offline transfer: no network. Serves the synthetic metadata and writes the
// synthetic archive payload straight to the requested output path.
async function offlineTransfer(options) {
    if (options.purpose === "metadata") {
        return {
            status: 200, challenge: "", hops: 0, route: "metadata",
            metadata, sources: metadata.files.items.map((item) => item.download_url)
        };
    }
    fs.writeFileSync(options.output, archiveBytes);
    return { status: 200, challenge: "", hops: 0, route: "signed-archive" };
}

(async () => {
    const outcome = { status: await runOriginals({
        root: workspace,
        models: ["42"],
        scope: "a".repeat(64),
        cookie: "PHPSESSID=packaged-test-php; cf_clearance=packaged-test-edge"
    }, { transfer: offlineTransfer, pace: async () => {} }) };
    console.log(`[packaged-worker-driver] runOriginals outcome: ${JSON.stringify(outcome)}`);
    if (outcome.status !== true) throw new Error("runOriginals did not complete: the synthetic model was not published");

    const store = path.join(workspace, ORIGINALS_DIRECTORY);
    const receipts = fs.readdirSync(store).filter((name) => name.startsWith("model-") && name.endsWith(".json"));
    if (receipts.length !== 1) throw new Error(`expected exactly one receipt, found: ${receipts.join(", ")}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(store, receipts[0]), "utf8"));
    if (receipt.modelId !== "42" || !Array.isArray(receipt.files) || receipt.files.length !== 1) {
        throw new Error(`unexpected receipt: ${JSON.stringify(receipt).slice(0, 200)}`);
    }
    const archivePath = path.join(store, receipt.directory, receipt.files[0].file);

    // ZIP verification through the PACKAGED resolver chain (unzip-resolver.js
    // + the vendored or system unzip executable).
    if (!await verifyOriginalZip(archivePath)) {
        throw new Error(`verifyOriginalZip failed for the packaged payload: ${archivePath}`);
    }
    console.log(`[packaged-worker-driver] OK: receipt published, ZIP verified through the packaged payload (${archivePath})`);
})().catch((error) => {
    console.error(`[packaged-worker-driver] FAIL: ${error && error.stack ? error.stack : error}`);
    process.exit(1);
});