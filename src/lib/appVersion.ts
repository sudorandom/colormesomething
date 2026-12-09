declare const __APP_VERSION__: string | undefined;
declare const __APP_COMMIT__: string | undefined;
declare const __APP_PACKAGE_VERSION__: string | undefined;
declare const __APP_BUILD_NUMBER__: string | undefined;

const GITHUB_COMMIT_BASE_URL = 'https://github.com/sudorandom/colormesomething/commit';
const PURE_HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const DESCRIBE_SHA_RE = /-g([0-9a-f]{7,40})(?:-dirty)?$/i;
const BUILD_NUMBER_RE = /^\d+$/;

/**
 * Returns the build-time application version (git tag or short commit hash).
 */
export function getAppVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim().length > 0) {
    return __APP_VERSION__.trim();
  }
  return 'dev';
}

/**
 * Returns the build-time short git commit hash when available.
 */
export function getAppCommit(): string | null {
  if (typeof __APP_COMMIT__ === 'string' && PURE_HEX_SHA_RE.test(__APP_COMMIT__.trim())) {
    return __APP_COMMIT__.trim().toLowerCase();
  }
  return null;
}

/**
 * Returns the shared store build number (CFBundleVersion / versionCode) when injected at build time.
 */
export function getAppBuildNumber(): string | null {
  if (typeof __APP_BUILD_NUMBER__ === 'string' && BUILD_NUMBER_RE.test(__APP_BUILD_NUMBER__.trim())) {
    return __APP_BUILD_NUMBER__.trim();
  }
  return null;
}

function getAppPackageVersion(): string | null {
  if (typeof __APP_PACKAGE_VERSION__ === 'string' && __APP_PACKAGE_VERSION__.trim().length > 0) {
    return __APP_PACKAGE_VERSION__.trim();
  }
  return null;
}

export interface AppVersionDisplay {
  label: string;
  commit: string | null;
  commitUrl: string | null;
  buildNumber: string | null;
}

/**
 * Formats a concise human-readable build identifier (version, store build number when set,
 * and short commit hash) and links to the corresponding GitHub commit when a hex SHA is present.
 */
export function formatAppVersionDisplay(
  version = getAppVersion(),
  commit = getAppCommit(),
  packageVersion = getAppPackageVersion(),
  buildNumber = getAppBuildNumber(),
): AppVersionDisplay {
  const cleanVersion = version.trim() || 'dev';
  const cleanPkg = packageVersion?.trim().replace(/^v/i, '') || null;
  const cleanBuild =
    buildNumber && BUILD_NUMBER_RE.test(buildNumber.trim()) ? buildNumber.trim() : null;

  let resolvedCommit: string | null =
    commit && PURE_HEX_SHA_RE.test(commit.trim()) ? commit.trim().toLowerCase() : null;

  if (!resolvedCommit) {
    const describedMatch = cleanVersion.match(DESCRIBE_SHA_RE);
    if (describedMatch) {
      resolvedCommit = describedMatch[1].toLowerCase();
    } else if (PURE_HEX_SHA_RE.test(cleanVersion)) {
      resolvedCommit = cleanVersion.toLowerCase();
    }
  }

  let label = cleanVersion;
  if (PURE_HEX_SHA_RE.test(cleanVersion)) {
    const shortSha = cleanVersion.toLowerCase();
    if (cleanPkg && cleanBuild) {
      label = `v${cleanPkg} (${cleanBuild}) · ${shortSha}`;
    } else if (cleanPkg) {
      label = `v${cleanPkg} (${shortSha})`;
    } else if (cleanBuild) {
      label = `${shortSha} · build ${cleanBuild}`;
    } else {
      label = shortSha;
    }
  } else if (
    resolvedCommit &&
    !cleanVersion.toLowerCase().includes(resolvedCommit.slice(0, 7))
  ) {
    const shortSha = resolvedCommit.slice(0, 7);
    label = cleanBuild
      ? `${cleanVersion} (${cleanBuild}) · ${shortSha}`
      : `${cleanVersion} (${shortSha})`;
  } else if (cleanBuild) {
    label = DESCRIBE_SHA_RE.test(cleanVersion)
      ? `${cleanVersion} · build ${cleanBuild}`
      : `${cleanVersion} (${cleanBuild})`;
  }

  return {
    label,
    commit: resolvedCommit,
    commitUrl: resolvedCommit ? `${GITHUB_COMMIT_BASE_URL}/${resolvedCommit}` : null,
    buildNumber: cleanBuild,
  };
}
