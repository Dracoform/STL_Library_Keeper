// Regression tests for the macOS ad-hoc signing afterPack hook
// (scripts/adhoc-sign-mac.js) that repaired the "damaged application"
// acceptance failure: the walk must sign nested components deepest-first and
// the outer application bundle LAST, and must do nothing on non-darwin
// platform builds.
//
// The hook invokes the real `codesign` on macOS; here a recording stub is
// placed on PATH so the traversal order and arguments are verifiable on
// every platform. The signature itself is verified by the macOS CI
// distribution-level checks (dmg/zip mount + codesign --verify).

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { spawnSync } = require("node:child_process");

const hook = require("../scripts/adhoc-sign-mac");

function scratch(t, label) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `adhoc-sign-${label}-`)));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function makeFakeBundle(root, productName, withNestedHelperFrameworks) {
    // Minimal Electron-style bundle: helper apps next to the shared
    // frameworks; the helper optionally carries its own nested framework.
    const appPath = path.join(root, `${productName}.app`);
    const frameworks = path.join(appPath, "Contents", "Frameworks");
    fs.mkdirSync(path.join(appPath, "Contents", "MacOS"), { recursive: true });
    fs.writeFileSync(path.join(appPath, "Contents", "MacOS", productName), "#!/bin/sh\n");
    fs.mkdirSync(path.join(frameworks, "Electron Framework.framework"), { recursive: true });
    fs.writeFileSync(path.join(frameworks, "libEGL.dylib"), "");
    for (const helper of ["Electron Helper (GPU).app", "Electron Helper (Renderer).app"]) {
        const helperPath = path.join(frameworks, helper);
        fs.mkdirSync(path.join(helperPath, "Contents", "MacOS"), { recursive: true });
        fs.writeFileSync(path.join(helperPath, "Contents", "MacOS", "Electron Helper"), "");
        if (withNestedHelperFrameworks) {
            fs.mkdirSync(path.join(helperPath, "Contents", "Frameworks", "Nested.framework"), { recursive: true });
        }
    }
    return appPath;
}

test("sign targets are ordered deepest-first with the outer bundle last", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adhoc-order-"));
    try {
        const appPath = makeFakeBundle(dir, "Bulk Downloader", false);
        const targets = hook.signTargets(dir, "Bulk Downloader");
        const names = targets.map((p) => path.relative(dir, p));
        assert.equal(names[names.length - 1], path.join("Bulk Downloader.app"),
            "the outer application bundle must be signed last");
        for (const name of names.slice(0, -1)) {
            assert.ok(name.includes("Frameworks"), `nested target must live under Frameworks: ${name}`);
        }
        assert.ok(names.some((n) => n.endsWith("Electron Framework.framework")),
            "the shared framework must be signed");
        assert.ok(names.some((n) => n.endsWith("libEGL.dylib")), "dylibs must be signed");
        assert.equal(names.filter((n) => n.endsWith(".app")).length, 3,
            "outer app plus two helpers must each be signed");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("nested helper frameworks are signed before their helper app", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adhoc-nested-"));
    try {
        const appPath = makeFakeBundle(dir, "Bulk Downloader", true);
        const targets = hook.signTargets(dir, "Bulk Downloader");
        const names = targets.map((p) => path.relative(dir, p));
        const helperIndex = names.findIndex((n) => n.endsWith("Electron Helper (GPU).app"));
        const nestedIndex = names.findIndex((n) => n.endsWith("Nested.framework"));
        assert.ok(helperIndex !== -1 && nestedIndex !== -1);
        assert.ok(nestedIndex < helperIndex,
            "a helper's nested framework must be signed before the helper itself");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("the hook ad-hoc-signs every target in order on darwin and nothing on other platforms", {
    skip: process.platform === "win32"
        && "the recording codesign stub is a POSIX shell script; the win32 no-op is exercised by the real Windows packaging build, which would fail if the hook invoked codesign there"
}, async (t) => {
    const dir = scratch(t, "hook");
    const stubDir = path.join(dir, "bin");
    fs.mkdirSync(stubDir);
    const calls = path.join(dir, "calls");
    // Stub `codesign` records its arguments and exits successfully.
    const stub = `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(calls)}\nexit 0\n`;
    fs.writeFileSync(path.join(stubDir, "codesign"), stub, { mode: 0o700 });

    const appOutDir = dir;
    const productName = "Bulk Downloader";
    makeFakeBundle(appOutDir, productName, false);

    // Route the hook's `codesign` invocations to the stub while the fake
    // darwin build runs.
    const originalPath = process.env.PATH;
    process.env.PATH = `${stubDir}:${originalPath}`;
    try {
        // darwin build: every target must be signed, outer bundle last.
        await hook.default({
            electronPlatformName: "darwin",
            appOutDir,
            packager: { appInfo: { productFilename: productName } }
        });
    } finally {
        process.env.PATH = originalPath;
    }
    const recorded = fs.readFileSync(calls, "utf8").split("\n").filter(Boolean);
    const expected = hook.signTargets(appOutDir, productName);
    assert.equal(recorded.length, expected.length, "every target must be signed exactly once");
    for (let i = 0; i < expected.length; i++) {
        assert.equal(recorded[i], `--force --sign ${hook.IDENTITY} ${expected[i]}`,
            `codesign invocation ${i} must match the walk order`);
    }

    // Non-darwin build: the hook must be a no-op (Windows/Linux untouched).
    fs.rmSync(calls, { force: true });
    await hook.default({
        electronPlatformName: "win32",
        appOutDir,
        packager: { appInfo: { productFilename: productName } }
    });
    assert.equal(fs.existsSync(calls), false,
        "non-darwin builds must not invoke codesign (Windows/Linux untouched)");
});
