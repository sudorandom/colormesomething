declare const __APP_VERSION__: string | undefined;

/**
 * Returns the build-time application version (git tag or short commit hash).
 */
export function getAppVersion(): string {
  if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim().length > 0) {
    return __APP_VERSION__.trim();
  }
  return 'dev';
}
