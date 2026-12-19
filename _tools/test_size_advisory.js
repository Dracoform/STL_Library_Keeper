// Regression tests for the advisory-only metadata size policy (Phase 9).
//
// Archival principle: STL Library Keeper preserves the original files the
// source platform delivered. The authoritative backup is what MMF actually
// delivers, not what its database claims it should deliver. Metadata size
// discrepancies must therefore never reject a download, never impose
// transfer-length limits, and never invalidate existing backups.
//
// Retained (and tested): genuine HTTP transport completeness (empty body,
// truncated body vs the server's own declared length), HTML-response
// detection, the independent storage budget, and receipt-based reuse
// verified through the recorded SHA-256.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");

const { saveAsset } = require("../electron/mmf-download");
const { runOriginals, ORIGINALS_DIRECTORY } = require("../electron/mmf-originals");

function scratch(t, label) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `size-advisory-${label}-`)));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function fakeResponse(body, headers = {}) {
    return Object.assign(Readable.from(body ? [body] : []), { headers });
}

async function saveBody(t, body, headers, asset) {
    const dir = scratch(t, "save");
    const output = path.join(dir, "asset.bin");
    await saveAsset(fakeResponse(body, headers), output, asset);
    return { bytes: fs.statSync(output).size, content: fs.readFileSync(output) };
}

async function expectAssetError(t, body, headers, asset, code, messagePart) {
    const dir = scratch(t, "reject");
    const output = path.join(dir, "asset.bin");
    await assert.rejects(
        saveAsset(fakeResponse(body, headers), output, asset),
        (error) => {
            assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
            if (messagePart) assert.match(error.message, new RegExp(messagePart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
            return true;
        }
    );
}

// ---- saveAsset: metadata sizes are advisory -------------------------------

test("a delivered file larger than the advertised metadata size is accepted", async (t) => {
    const body = Buffer.alloc(4096, 0x41);
    const out = await saveBody(t, body, {}, { expectedBytes: 10, maxBytes: 1 << 20 });
    assert.equal(out.bytes, body.length, "the original delivered bytes must be preserved");
    assert.deepEqual(out.content, body);
});

test("a delivered file smaller than the advertised metadata size is accepted", async (t) => {
    const body = Buffer.from("tiny mesh");
    const out = await saveBody(t, body, {}, { expectedBytes: 1 << 20, maxBytes: 1 << 20 });
    assert.equal(out.bytes, body.length);
    assert.deepEqual(out.content, body);
});

test("missing metadata size does not block the download", async (t) => {
    const body = Buffer.from("no declared size");
    const out = await saveBody(t, body, {}, { expectedBytes: null, maxBytes: 1 << 20 });
    assert.equal(out.bytes, body.length);
});

test("a metadata size that contradicts the server-declared length is advisory, not fatal", async (t) => {
    const body = Buffer.alloc(2048, 0x42);
    const out = await saveBody(t, body, { "content-length": String(body.length) }, { expectedBytes: 7, maxBytes: 1 << 20 });
    assert.equal(out.bytes, body.length);
});

test("a truncated transfer against the server-declared length is rejected with byte counts", async (t) => {
    const body = Buffer.alloc(50, 0x43);
    await expectAssetError(
        t, body, { "content-length": "100" }, { expectedBytes: null, maxBytes: 1 << 20 },
        "MMF_ASSET_LENGTH", "server-declared 100 B, received 50 B"
    );
});

test("an empty body is rejected even without a declared length", async (t) => {
    await expectAssetError(
        t, Buffer.alloc(0), {}, { expectedBytes: null, maxBytes: 1 << 20 },
        "MMF_ASSET_LENGTH", "received 0 B"
    );
});

test("a transfer exceeding the independent storage budget is rejected", async (t) => {
    const body = Buffer.alloc(2048, 0x44);
    await expectAssetError(
        t, body, {}, { expectedBytes: null, maxBytes: 1024 },
        "MMF_ASSET_LENGTH", "storage budget"
    );
});

test("a server-declared length beyond the storage budget is rejected before download", async (t) => {
    await expectAssetError(
        t, Buffer.alloc(16, 0x45), { "content-length": String(1 << 21) }, { expectedBytes: null, maxBytes: 1024 },
        "MMF_ASSET_LENGTH", "storage budget"
    );
});

test("HTML responses masquerading as assets are rejected", async (t) => {
    await expectAssetError(
        t, Buffer.from("<!doctype html><html><body>login</body></html>"), { "content-type": "text/html" },
        { expectedBytes: null, maxBytes: 1 << 20 },
        "MMF_ASSET_HTML", "content-type text/html"
    );
    // HTML body without an HTML content-type (server mislabeling).
    await expectAssetError(
        t, Buffer.from("<html><body>rate limited</body></html>"), {},
        { expectedBytes: null, maxBytes: 1 << 20 },
        "MMF_ASSET_HTML", "HTML response"
    );
});

// ---- runOriginals: discrepancies publish, reuse survives size changes -----

const SCOPE = "b".repeat(64);
const COOKIE = "PHPSESSID=size-advisory-php; cf_clearance=size-advisory-edge";

function fixtureModel(id, name, declared, payloadLength, urlName) {
    const payload = Buffer.alloc(payloadLength, 0x50);
    return {
        payload,
        metadata: {
            id: Number(id), name, is_bought: true,
            files: { items: [{
                filename: urlName,
                // Declared size is deliberately wrong for discrepancy models.
                size: declared,
                download_url: `https://dlcc.myminifactory.com/fixtures/size-advisory-${id}.bin?exp=1&sig=offline`
            }] }
        }
    };
}

function makeTransfer(models) {
    let fileTransfers = 0;
    const transfer = async (options) => {
        if (options.purpose === "metadata") {
            const id = /objects\/(\d+)/.exec(options.url)[1];
            const model = models[id];
            return { status: 200, challenge: "", hops: 0, route: "metadata",
                metadata: model.metadata, sources: model.metadata.files.items.map((i) => i.download_url) };
        }
        fileTransfers += 1;
        const id = /size-advisory-(\d+)\.bin/.exec(options.url)[1];
        fs.writeFileSync(options.output, models[id].payload);
        return { status: 200, challenge: "", hops: 0, route: "signed-archive" };
    };
    return { transfer, fileCount: () => fileTransfers };
}

function receiptFor(root, modelId) {
    const store = path.join(root, ORIGINALS_DIRECTORY);
    const receipt = fs.readdirSync(store).find((name) => name.startsWith(`model-${modelId}-`) && name.endsWith(".json"));
    assert.ok(receipt, `receipt for model ${modelId} must exist`);
    const parsed = JSON.parse(fs.readFileSync(path.join(store, receipt), "utf8"));
    const file = parsed.files[0];
    const assetPath = path.join(store, ".objects", parsed.object, file.file);
    return { receipt: parsed, file, assetPath };
}

test("runOriginals publishes models larger, smaller and without an advertised size", async (t) => {
    const root = scratch(t, "run");
    const models = {
        101: fixtureModel("101", "Larger Than Advertised", 10, 5000, "larger-mesh.stl"),
        102: fixtureModel("102", "Smaller Than Advertised", 1 << 20, 9, "smaller-mesh.stl"),
        103: fixtureModel("103", "Size Unknown", null, 123, "unknown-mesh.stl")
    };
    const { transfer, fileCount } = makeTransfer(models);
    // runOriginals resolves to `complete` (true when every model published).
    const complete = await runOriginals({ root, models: Object.keys(models), scope: SCOPE, cookie: COOKIE }, { transfer, pace: async () => {} });
    assert.equal(complete, true, "all three models must publish");

    for (const [id, model] of Object.entries(models)) {
        const { file, assetPath } = receiptFor(root, id);
        assert.equal(file.bytes, model.payload.length, "the receipt must record the ACTUAL delivered size");
        assert.equal(fs.statSync(assetPath).size, model.payload.length, "the delivered bytes must be preserved unmodified");
    }
    assert.equal(fileCount(), 3, "one file transfer per model");
});

test("receipt-based reuse succeeds despite metadata size discrepancies and changes", async (t) => {
    const root = scratch(t, "reuse");
    const models = {
        201: fixtureModel("201", "Reuse Fixture", 10, 750, "reuse-mesh.stl")
    };
    const first = makeTransfer(models);
    await runOriginals({ root, models: ["201"], scope: SCOPE, cookie: COOKIE }, { transfer: first.transfer, pace: async () => {} });
    assert.equal(first.fileCount(), 1, "first run transfers the file once");

    // Second run: the platform has "corrected" the advertised size — the
    // existing backup must still be reused (no new transfer), verified via
    // the recorded SHA-256.
    const corrected = JSON.parse(JSON.stringify(models[201].metadata));
    corrected.files.items[0].size = 12345678;
    models[201].metadata = corrected;
    const second = makeTransfer(models);
    const reused = await runOriginals({ root, models: ["201"], scope: SCOPE, cookie: COOKIE }, { transfer: second.transfer, pace: async () => {} });
    assert.equal(reused, true);
    assert.equal(second.fileCount(), 0, "an existing backup must be reused, not re-downloaded, on a metadata size change");

    // The receipt is untouched and the backup bytes are intact.
    const { file, assetPath } = receiptFor(root, "201");
    assert.equal(file.bytes, models[201].payload.length);
    assert.equal(fs.statSync(assetPath).size, models[201].payload.length);
});
