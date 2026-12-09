#!/usr/bin/env node
/**
 * Bumps `buildNumber` (and optionally `version`) in package.json and syncs
 * iOS Xcode `CURRENT_PROJECT_VERSION` / `MARKETING_VERSION` to match.
 * Android (`android/app/build.gradle`), Fastlane, and Vite read package.json directly.
 *
 * Usage:
 *   pnpm run bump:build                  # increments buildNumber by 1
 *   pnpm run bump:build -- 590           # sets buildNumber explicitly
 *   pnpm run bump:build -- --version 1.0.2
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');
const PBXPROJ_PATH = path.join(ROOT_DIR, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');

const args = process.argv.slice(2);
let explicitBuild = null;
let explicitVersion = null;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--version' && args[i + 1]) {
    explicitVersion = args[++i].trim();
  } else if (/^\d+$/.test(arg)) {
    explicitBuild = Number(arg);
  } else {
    console.error(`Unknown argument: ${arg}`);
    process.exit(1);
  }
}

const pkgRaw = fs.readFileSync(PKG_PATH, 'utf8');
const pkg = JSON.parse(pkgRaw);
const prevBuild = Number(pkg.buildNumber);
if (!Number.isInteger(prevBuild) || prevBuild <= 0) {
  console.error(`Invalid buildNumber in package.json: ${pkg.buildNumber}`);
  process.exit(1);
}

const nextBuild = explicitBuild ?? prevBuild + 1;
if (!Number.isInteger(nextBuild) || nextBuild <= 0) {
  console.error(`Invalid target buildNumber: ${nextBuild}`);
  process.exit(1);
}

const prevVersion = String(pkg.version);
const nextVersion = explicitVersion ?? prevVersion;

pkg.version = nextVersion;
pkg.buildNumber = nextBuild;
fs.writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`);

if (fs.existsSync(PBXPROJ_PATH)) {
  const pbx = fs.readFileSync(PBXPROJ_PATH, 'utf8');
  const updatedPbx = pbx
    .replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${nextBuild};`)
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${nextVersion};`);
  fs.writeFileSync(PBXPROJ_PATH, updatedPbx);
}

console.log(`Updated store version: ${prevVersion} (${prevBuild}) -> ${nextVersion} (${nextBuild})`);
