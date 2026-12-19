// Packaging regression test for the standalone Electron workers
// (spawned with ELECTRON_RUN_AS_NODE=1 from main.js).
//
// Root cause this guards: electron/unzip-resolver.js was missing from
// build.asarUnpack while the unpacked electron/originals-zip.js requires it,
// so the packaged macOS application failed the originals pipeline with
// MODULE_NOT_FOUND (user acceptance test on commit a5277bc).
//
// The test is pure static analysis, runs on every platform, and derives the
// worker entries from main.js itself (any future `path.join(scriptRoot,
// "electron", "<name>")` worker is audited automatically): it computes the
// transitive relative-require closure of every standalone worker entry and
// fails unless every closure file matches a build.asarUnpack pattern. It
// also fails if a worker closure requires an npm package — the unpacked
// workers are single-file payload residents and node_modules is inside the
// asar.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repo = path.resolve(__dirname, "..");
const mainJs = path.join(repo, "electron", "main.js");
const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
const unpackPatterns = pkg.build.asarUnpack;
const buildFilesPatterns = pkg.build.files;

function globToRegex(g) {
    let re = "";
    for (let i = 0; i < g.length; i++) {
        const ch = g[i];
        if (ch === "*") {
            if (g[i + 1] === "*") { re += ".*"; i++; }
            else re += "[^/]*";
        } else if (ch === "?") re += "[^/]";
        else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${re}$`);
}
const unpackRegexes = unpackPatterns.map(globToRegex);
const isUnpacked = (rel) => {
    const norm = rel.split(path.sep).join("/");
    return unpackRegexes.some((re) => re.test(norm));
};
const isIncludedAtAll = (rel) => {
    const norm = rel.split(path.sep).join("/");
    return buildFilesPatterns.some((raw) => {
        if (!raw.startsWith("!") && raw !== "package.json" && raw !== "LICENSE") {
            return globToRegex(raw).test(norm) || norm.startsWith("electron/");
        }
        return false;
    });
};

function requiresOf(file) {
    const text = fs.readFileSync(file, "utf8");
    const found = [];
    const re = /require\(\s*(["'])([^"']+)\1\s*\)/g;
    let m;
    while ((m = re.exec(text))) found.push(m[2]);
    return found;
}

function resolveRelative(baseDir, specifier) {
    const resolved = path.resolve(baseDir, specifier);
    for (const candidate of [resolved, `${resolved}.js`, path.join(resolved, "index.js")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    return null;
}

// Worker entries: the standalone scripts main.js plans to execute with the
// packaged runtime (ELECTRON_RUN_AS_NODE=1). main.js builds their paths with
// path.join(scriptRoot, "electron", "<name>.js"); anything else is not a
// worker entry.
function workerEntries() {
    const text = fs.readFileSync(mainJs, "utf8");
    const entries = new Set();
    const re = /path\.join\(\s*scriptRoot\s*,\s*(["'])electron\1\s*,\s*(["'])([\w.-]+\.js)\2\s*\)/g;
    let m;
    while ((m = re.exec(text))) entries.add(path.join(repo, "electron", m[3]));
    assert.ok(entries.size > 0, "no standalone worker entries found in main.js — audit the worker plan");
    return [...entries];
}

test("every standalone worker's transitive require closure is unpacked from the asar", () => {
    const problems = [];
    for (const entry of workerEntries()) {
        const closure = new Set([entry]);
        const queue = [entry];
        while (queue.length) {
            const file = queue.shift();
            for (const spec of requiresOf(file)) {
                if (spec.startsWith(".") || spec.startsWith("/")) {
                    const resolved = resolveRelative(path.dirname(file), spec);
                    if (!resolved) {
                        problems.push(`${path.relative(repo, file)}: unresolved relative require "${spec}"`);
                        continue;
                    }
                    if (!closure.has(resolved)) {
                        closure.add(resolved);
                        queue.push(resolved);
                    }
                } else if (!spec.startsWith("node:")) {
                    problems.push(
                        `${path.relative(repo, file)}: worker closure requires npm package "${spec}" — ` +
                        "node_modules lives inside the asar and is not resolvable from an unpacked worker"
                    );
                }
            }
        }
        for (const file of closure) {
            const rel = path.relative(repo, file);
            assert.ok(isIncludedAtAll(rel), `${rel} must be part of the packaged payload at all`);
            assert.ok(
                isUnpacked(rel),
                `${rel} is required by a standalone worker (closure of ${path.relative(repo, entry)}) ` +
                "but is missing from build.asarUnpack — the packaged worker would fail with MODULE_NOT_FOUND " +
                "(root cause of the macOS acceptance failure for unzip-resolver.js)"
            );
        }
    }
    assert.deepEqual(problems, [], "worker closure audit problems");
});
