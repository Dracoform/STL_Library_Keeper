// Phase 9 identity lock: the product rebranding must not drift the
// identifiers that carry compatibility or installer guarantees.
//
// Preserved by design (asserted here so a future rename cannot silently
// break them):
// - the Electron appId (com.mmfbulkdownloader.app) — Keychain/credential and
//   installer identity depend on it;
// - the npm package name (mmf-bulk-downloader-desktop) — the Linux
//   executable and deb package identity;
// - the explicit application data directory (MyMiniFactoryBulkDownloader) —
//   settings, credentials, download history and backup receipts live there;
//   it must NOT follow the product rename, which is why no data migration
//   is needed;
// - the new product identity and acceptance-candidate version.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repo = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
const mainJs = fs.readFileSync(path.join(repo, "electron", "main.js"), "utf8");

test("application id, package name and data directory stay stable across the rebranding", () => {
    assert.equal(pkg.build.appId, "com.mmfbulkdownloader.app",
        "the Electron appId (credential/Keychain and installer identity) must not change");
    assert.equal(pkg.name, "mmf-bulk-downloader-desktop",
        "the npm name (Linux executable and deb package identity) must not change");
    assert.match(mainJs, /const APP_STORAGE_DIR = "MyMiniFactoryBulkDownloader";/,
        "settings, credentials, download history and receipts live under this " +
        "explicit data directory; it must not follow the product rename");
    // The userData override must still be present so the default
    // (productName-derived) path is never used for storage.
    assert.match(mainJs, /app\.setPath\("userData", userDataPath\);/,
        "userData must keep pointing at the explicit stable data directory");
});

test("product identity and acceptance candidate", () => {
    assert.equal(pkg.build.productName, "STL Library Keeper");
    assert.equal(pkg.version, "2.1.0-beta.3");
    assert.match(pkg.description, /Your collection\. Your files\. Your backup\./);
    // The GUI presents the new name.
    const indexHtml = fs.readFileSync(path.join(repo, "gui", "index.html"), "utf8");
    assert.match(indexHtml, /<title>STL Library Keeper<\/title>/);
    assert.match(indexHtml, /STL Library Keeper <span id="appVersion"/);
    assert.match(indexHtml, /Your collection\. Your files\. Your backup\./);
    // The main-process window title matches.
    assert.match(mainJs, /title: "STL Library Keeper"/);
});
