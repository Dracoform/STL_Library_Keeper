// Packaged worker offline functional driver.
//
// Runs INSIDE the packaged application's bundled Electron runtime
// (ELECTRON_RUN_AS_NODE=1, spawned by _tools/run_packaged_worker_test.js) and
// requires the ORIGINALS WORKER FROM THE PACKAGED APPLICATION PAYLOAD
// (app.asar.unpacked). Any unpacked dependency missing from the payload —
// the defect that broke the macOS acceptance run (MODULE_NOT_FOUND:
// ./unzip-resolver at commit a5277bc) — fails right here.
//
// Exercises the worker offline with synthetic fixtures (no live MMF
// credentials, no network):
//   Phase A: metadata + signed-archive transfer + receipt publication +
//            ZIP verification through the packaged resolver chain.
//   Phase B: advisory-only metadata size policy end-to-end — models whose
//            delivered files are larger, smaller, or lack an advertised
//            size must publish; receipt-based reuse must survive a
//            metadata size correction without re-downloading.
//   Phase C: packaged transport-verification behavior — truncated
//            transfers and HTML responses must fail with machine-readable
//            reasons and byte counts (no credentials or URLs).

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
const { saveAsset } = require(path.join(payload, "electron", "mmf-download.js"));

const archiveBytes = fs.readFileSync(fixtureZip);
const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "packaged-worker-ws-")));

function fakeResponse(body, headers = {}) {
    return Object.assign(Readable.from(body ? [body] : []), { headers });
}

const models = {
    42: {
        payload: archiveBytes,
        metadata: {
            id: 42, name: "Packaged Worker Fixture", is_bought: true,
            files: { items: [{
                filename: "Packaged Fixture.zip",
                size: archiveBytes.length, // accurate: exercises ZIP verification
                download_url: "https://dlcc.myminifactory.com/fixtures/packaged-worker-42.zip?exp=1&sig=offline-test"
            }] }
        }
    },
    43: {
        payload: Buffer.alloc(4096, 0x4c),
        metadata: {
            id: 43, name: "Larger Than Advertised", is_bought: true,
            files: { items: [{
                filename: "larger-mesh.stl",
                size: 10, // deliberately wrong (delivered 4096 B)
                download_url: "https://dlcc.myminifactory.com/fixtures/packaged-worker-43.bin?exp=1&sig=offline-test"
            }] }
        }
    },
    44: {
        payload: Buffer.from("tiny mesh"),
        metadata: {
            id: 44, name: "Smaller Than Advertised", is_bought: true,
            files: { items: [{
                filename: "smaller-mesh.stl",
                size: 1 << 20, // deliberately wrong (delivered 9 B)
                download_url: "https://dlcc.myminifactory.com/fixtures/packaged-worker-44.bin?exp=1&sig=offline-test"
            }] }
        }
    },
    45: {
        payload: Buffer.from("no declared size"),
        metadata: {
            id: 45, name: "Size Unknown", is_bought: true,
            files: { items: [{
                filename: "unknown-mesh.stl",
                size: null, // no advertised size at all
                download_url: "https://dlcc.myminifactory.com/fixtures/packaged-worker-45.bin?exp=1&sig=offline-test"
            }] }
        }
    }
};

// Offline transfer: no network. Serves the synthetic metadata and writes the
// synthetic payloads straight to the requested output path.
async function offlineTransfer(options) {
    if (options.purpose === "metadata") {
        const id = /objects\/(\d+)/.exec(options.url)[1];
        const model = models[id];
        return { status: 200, challenge: "", hops: 0, route: "metadata",
            metadata: model.metadata, sources: model.metadata.files.items.map((i) => i.download_url) };
    }
    const id = /packaged-worker-(\d+)\.(?:zip|bin)/.exec(options.url)[1];
    fs.writeFileSync(options.output, models[id].payload);
    return { status: 200, challenge: "", hops: 0, route: "signed-archive" };
}

function receiptFor(modelId) {
    const store = path.join(workspace, ORIGINALS_DIRECTORY);
    const receiptName = fs.readdirSync(store)
        .find((name) => name.startsWith(`model-${modelId}-`) && name.endsWith(".json"));
    if (!receiptName) throw new Error(`no receipt for model ${modelId}`);
    const receipt = JSON.parse(fs.readFileSync(path.join(store, receiptName), "utf8"));
    const file = receipt.files[0];
    return { receipt, file, assetPath: path.join(store, ".objects", receipt.object, file.file) };
}

async function expectAssetError(code, body, headers, asset, messagePart) {
    const output = path.join(workspace, `phase-c-${code}-${Math.random().toString(36).slice(2, 8)}.bin`);
    try {
        await saveAsset(fakeResponse(body, headers), output, asset);
    } catch (error) {
        if (error.code !== code) {
            throw new Error(`expected ${code}, got ${error.code}: ${error.message}`);
        }
        if (messagePart && !error.message.includes(messagePart)) {
            throw new Error(`expected "${messagePart}" in: ${error.message}`);
        }
        return;
    }
    throw new Error(`expected ${code}, but the asset was accepted`);
}

(async () => {
    // Phase A + B: one offline run, four models (accurate size, larger than
    // advertised, smaller than advertised, no advertised size).
    const outcome = { status: await runOriginals({
        root: workspace,
        models: Object.keys(models),
        scope: "a".repeat(64),
        cookie: "PHPSESSID=packaged-test-php; cf_clearance=packaged-test-edge"
    }, { transfer: offlineTransfer, pace: async () => {} }) };
    console.log(`[packaged-worker-driver] runOriginals outcome: ${JSON.stringify(outcome)}`);
    if (outcome.status !== true) throw new Error("runOriginals did not complete: not all models published");

    for (const [id, model] of Object.entries(models)) {
        const { file, assetPath } = receiptFor(id);
        if (file.bytes !== model.payload.length) {
            throw new Error(`model ${id}: receipt records ${file.bytes} B, delivered ${model.payload.length} B`);
        }
        if (fs.statSync(assetPath).size !== model.payload.length) {
            throw new Error(`model ${id}: delivered bytes were modified on disk`);
        }
    }
    console.log("[packaged-worker-driver] OK: size-advisory matrix published (accurate, larger, smaller, missing advertised size)");

    // Reuse after a metadata size correction: zero new file transfers.
    models[43].metadata.files.items[0].size = 12345678;
    let reuseTransfers = 0;
    const countingTransfer = async (options) => {
        if (options.purpose !== "metadata") reuseTransfers += 1;
        return offlineTransfer(options);
    };
    const reused = await runOriginals({
        root: workspace,
        models: Object.keys(models),
        scope: "a".repeat(64),
        cookie: "PHPSESSID=packaged-test-php; cf_clearance=packaged-test-edge"
    }, { transfer: countingTransfer, pace: async () => {} });
    if (reused !== true) throw new Error("reuse run did not complete");
    if (reuseTransfers !== 0) throw new Error(`reuse run re-downloaded ${reuseTransfers} file(s) despite existing receipts`);
    console.log("[packaged-worker-driver] OK: receipts reused without re-downloading after a metadata size correction");

    // Phase A centerpiece: ZIP verification through the PACKAGED resolver chain.
    const { assetPath } = receiptFor("42");
    if (!await verifyOriginalZip(assetPath)) {
        throw new Error(`verifyOriginalZip failed for the packaged payload: ${assetPath}`);
    }
    console.log(`[packaged-worker-driver] OK: receipt published, ZIP verified through the packaged payload (${assetPath})`);

    // Phase C: transport verification against the PACKAGED mmf-download.
    await expectAssetError("MMF_ASSET_LENGTH", Buffer.alloc(50, 0x53),
        { "content-length": "100" }, { expectedBytes: null, maxBytes: 1 << 20 },
        "server-declared 100 B, received 50 B (truncated transfer)");
    await expectAssetError("MMF_ASSET_LENGTH", Buffer.alloc(0),
        {}, { expectedBytes: null, maxBytes: 1 << 20 }, "received 0 B");
    await expectAssetError("MMF_ASSET_HTML",
        Buffer.from("<!doctype html><html><body>login</body></html>"),
        { "content-type": "text/html" }, { expectedBytes: null, maxBytes: 1 << 20 },
        "MMF_ASSET_HTML");
    // And the advisory case through saveAsset: delivered 4096 B vs advertised 10.
    const advisoryOut = path.join(workspace, "phase-c-advisory.bin");
    const advisoryBody = Buffer.alloc(4096, 0x4c);
    await saveAsset(fakeResponse(advisoryBody, {}), advisoryOut, { expectedBytes: 10, maxBytes: 1 << 20 });
    if (fs.statSync(advisoryOut).size !== advisoryBody.length) {
        throw new Error("the advisory size case modified the delivered bytes");
    }
    console.log("[packaged-worker-driver] OK: truncated/empty/HTML transports rejected with machine-readable reasons; advisory sizes accepted");
})().catch((error) => {
    console.error(`[packaged-worker-driver] FAIL: ${error && error.stack ? error.stack : error}`);
    process.exit(1);
});