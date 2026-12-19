// electron-builder afterPack hook: ad-hoc codesigning for macOS development
// builds, in the correct nested order.
//
// Why this hook exists (root cause of the macOS "damaged application"
// acceptance failure at commit 52073b0, CI run 50474574546): the workflow set
// CSC_IDENTITY_AUTO_DISCOVERY=false, so electron-builder SKIPPED macOS code
// signing entirely ("skipped macOS application code signing reason=…"). The
// packaged binary still carried the Electron team's embedded signature from
// node_modules/electron/dist while Contents/_CodeSignature/ was never
// generated, so the signature referenced resources that did not exist:
//   "code has no resources but signature indicates they must be present"
// and Gatekeeper reported the application as damaged.
//
// The fix replaces that stale signature with a valid ad-hoc signature
// (codesign --sign -). Ad-hoc signing repairs bundle integrity only; it is
// NOT equivalent to Developer ID signing or notarization and Gatekeeper will
// still prompt on first launch. See docs/CROSS_PLATFORM_PROGRESS.md.
//
// Signing order (deepest first), matching what @electron/osx-sign does:
//   1. every framework and dylib in the outer Frameworks directory,
//   2. each helper .app (its own binary; helpers reference the shared
//      Electron Framework rather than bundling one),
//   3. the outer application bundle last.
// No hardened runtime, no entitlements: ad-hoc development builds run with
// Electron's app-level sandbox and context isolation intact; hardened
// runtime is an OS-level gate meaningful only with Developer ID signing.
//
// Non-darwin platform builds return immediately — Windows and Linux
// packaging is untouched.

"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const IDENTITY = "-"; // codesign ad-hoc identity

function codesign(target) {
    console.log(`[adhoc-sign-mac] codesign --force --sign ${IDENTITY} ${target}`);
    execFileSync("codesign", ["--force", "--sign", IDENTITY, target], { stdio: "inherit" });
}

// Returns the sign targets for one .app bundle, deepest components first:
// every framework/dylib in Contents/Frameworks, then that bundle itself.
function bundleSignTargets(appPath) {
    const targets = [];
    const frameworksDir = path.join(appPath, "Contents", "Frameworks");
    if (fs.existsSync(frameworksDir)) {
        for (const entry of fs.readdirSync(frameworksDir).sort()) {
            const full = path.join(frameworksDir, entry);
            if (entry.endsWith(".app")) {
                // A nested helper bundle: its nested frameworks first.
                targets.push(...bundleSignTargets(full));
            } else if (entry.endsWith(".framework") || entry.endsWith(".dylib")) {
                targets.push(full);
            }
        }
    }
    targets.push(appPath);
    return targets;
}

function signTargets(appOutDir, productFilename) {
    return bundleSignTargets(path.join(appOutDir, `${productFilename}.app`));
}

async function default_000afterPack(context) {
    if (context.electronPlatformName !== "darwin") return;
    const targets = signTargets(context.appOutDir, context.packager.appInfo.productFilename);
    if (targets.length === 0) {
        throw new Error("[adhoc-sign-mac] no packaged .app bundle found to sign");
    }
    for (const target of targets) codesign(target);
    console.log(`[adhoc-sign-mac] signed ${targets.length} target(s) ad-hoc`);
}

module.exports = { default: default_000afterPack, bundleSignTargets, signTargets, IDENTITY };
