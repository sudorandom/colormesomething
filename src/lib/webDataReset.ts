import { Capacitor } from '@capacitor/core';

export const WEB_INDEXED_DB_NAMES = [
  'squirrel-coloring-db',
  'squirrel-coloring-pngs',
  'squirrel-coloring-packs-db',
  'squirrel-coloring-render-cache-db',
] as const;

export const WEB_OPFS_DIR_NAME = 'artworks';

const IDB_DELETE_TIMEOUT_MS = 3000;

export interface ClearWebDataResult {
  clearedLocalStorage: boolean;
  clearedSessionStorage: boolean;
  deletedDatabases: string[];
  clearedOpfs: boolean;
  clearedCaches: boolean;
  errors: string[];
}

export function isWebBrowserRuntime(): boolean {
  if (import.meta.env?.MODE === 'mobile' || import.meta.env?.VITE_MOBILE_BUILD === 'true') {
    return false;
  }
  try {
    return !Capacitor.isNativePlatform();
  } catch {
    return true;
  }
}

const PUBLIC_SITE_ORIGIN = 'https://colormesomething.com';

/**
 * Resolves static subpage URLs (`/privacy/`, `/support/`) so they work in web browsers
 * (trailing-slash path hits the static page directly with 200 OK) and in Capacitor native
 * WebViews (absolute https:// URL so iOS Safari / Android Chrome opens instead of dropping
 * `target="_blank"` on local `capacitor://` URLs).
 */
export function getStaticSitePageUrl(path: '/privacy/' | '/support/'): string {
  return isWebBrowserRuntime() ? path : `${PUBLIC_SITE_ORIGIN}${path}`;
}

async function deleteIndexedDb(
  idb: IDBFactory,
  name: string,
  timeoutMs = IDB_DELETE_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      const req = idb.deleteDatabase(name);
      req.onsuccess = () => finish(true);
      req.onerror = () => finish(false);
      req.onblocked = () => {
        // Give open connections a short chance to close before timing out
      };
    } catch {
      finish(false);
    }
  });
}

interface RemovableDirHandle {
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>;
  getDirectoryHandle?: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<RemovableDirHandle & { keys?: () => AsyncIterableIterator<string> }>;
}

async function clearOpfsArtworksDir(
  getDirectory: () => Promise<unknown>,
): Promise<boolean> {
  const root = (await getDirectory()) as RemovableDirHandle;
  if (!root || typeof root.removeEntry !== 'function') {
    return false;
  }
  try {
    await root.removeEntry(WEB_OPFS_DIR_NAME, { recursive: true });
    return true;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      return true;
    }
    // Fallback for browsers that do not support { recursive: true } on removeEntry
    if (typeof root.getDirectoryHandle === 'function') {
      try {
        const dir = await root.getDirectoryHandle(WEB_OPFS_DIR_NAME, { create: false });
        if (typeof dir.keys === 'function') {
          const names: string[] = [];
          for await (const name of dir.keys()) {
            names.push(name);
          }
          for (const name of names) {
            await dir.removeEntry(name, { recursive: true }).catch(() => dir.removeEntry(name));
          }
        }
        await root.removeEntry(WEB_OPFS_DIR_NAME);
        return true;
      } catch (innerErr) {
        if (innerErr instanceof DOMException && innerErr.name === 'NotFoundError') {
          return true;
        }
        throw innerErr;
      }
    }
    throw err;
  }
}

export interface ClearWebDataDeps {
  localStorage?: Pick<Storage, 'clear'> | null;
  sessionStorage?: Pick<Storage, 'clear'> | null;
  indexedDB?: IDBFactory | null;
  getOpfsDirectory?: (() => Promise<unknown>) | null;
  caches?: Pick<CacheStorage, 'keys' | 'delete'> | null;
}

/**
 * Removes all locally stored web app data (localStorage, sessionStorage,
 * IndexedDB databases, OPFS artwork files, and Cache Storage entries).
 */
export async function clearAllWebAppData(
  deps?: ClearWebDataDeps,
): Promise<ClearWebDataResult> {
  const result: ClearWebDataResult = {
    clearedLocalStorage: false,
    clearedSessionStorage: false,
    deletedDatabases: [],
    clearedOpfs: false,
    clearedCaches: false,
    errors: [],
  };

  const ls =
    deps && 'localStorage' in deps
      ? deps.localStorage
      : typeof localStorage !== 'undefined'
        ? localStorage
        : null;
  if (ls) {
    try {
      ls.clear();
      result.clearedLocalStorage = true;
    } catch (err) {
      result.errors.push(`localStorage: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const ss =
    deps && 'sessionStorage' in deps
      ? deps.sessionStorage
      : typeof sessionStorage !== 'undefined'
        ? sessionStorage
        : null;
  if (ss) {
    try {
      ss.clear();
      result.clearedSessionStorage = true;
    } catch (err) {
      result.errors.push(`sessionStorage: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const idb =
    deps && 'indexedDB' in deps
      ? deps.indexedDB
      : typeof indexedDB !== 'undefined'
        ? indexedDB
        : null;
  if (idb) {
    const dbNames = new Set<string>(WEB_INDEXED_DB_NAMES);
    if (typeof idb.databases === 'function') {
      try {
        const discovered = await idb.databases();
        for (const info of discovered) {
          if (info.name) dbNames.add(info.name);
        }
      } catch {
        // Firefox may omit or restrict indexedDB.databases(); stick to known names
      }
    }
    await Promise.all(
      Array.from(dbNames).map(async (name) => {
        const ok = await deleteIndexedDb(idb, name);
        if (ok) {
          result.deletedDatabases.push(name);
        } else {
          result.errors.push(`IndexedDB (${name}): timed out or blocked`);
        }
      }),
    );
  }

  const getOpfsDirectory =
    deps && 'getOpfsDirectory' in deps
      ? deps.getOpfsDirectory
      : typeof navigator !== 'undefined' &&
          navigator.storage &&
          typeof navigator.storage.getDirectory === 'function'
        ? () => navigator.storage.getDirectory()
        : null;
  if (getOpfsDirectory) {
    try {
      result.clearedOpfs = await clearOpfsArtworksDir(getOpfsDirectory);
    } catch (err) {
      result.errors.push(`OPFS: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const cacheStore =
    deps && 'caches' in deps
      ? deps.caches
      : typeof caches !== 'undefined'
        ? caches
        : null;
  if (cacheStore) {
    try {
      const keys = await cacheStore.keys();
      await Promise.all(keys.map((key) => cacheStore.delete(key)));
      result.clearedCaches = true;
    } catch (err) {
      result.errors.push(`CacheStorage: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return result;
}
