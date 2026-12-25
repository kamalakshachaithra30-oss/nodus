import * as FileSystem from "expo-file-system";

const MAX_MEM_ENTRIES = 200;
const memCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

export function avatarCacheKey(url: string): string {
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = ((hash << 5) - hash + url.charCodeAt(i)) | 0;
  }
  return `av_${Math.abs(hash).toString(36)}.img`;
}

function setMemCache(url: string, localUri: string): void {
  if (memCache.has(url)) memCache.delete(url);
  memCache.set(url, localUri);
  if (memCache.size > MAX_MEM_ENTRIES) {
    const oldest = memCache.keys().next().value;
    if (oldest) memCache.delete(oldest);
  }
}

/**
 * Downloads and caches a real remote `avatarUrl` inside `cacheDirectory/avatars/`
 * with bounded LRU memory caching and in-flight request deduplication.
 */
export async function getCachedAvatarUri(remoteUrl: string | null | undefined): Promise<string | null> {
  if (!remoteUrl || !remoteUrl.startsWith("http")) return null;
  const cached = memCache.get(remoteUrl);
  if (cached) {
    // Refresh recency order
    setMemCache(remoteUrl, cached);
    return cached;
  }

  const existing = inFlight.get(remoteUrl);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const base = FileSystem.cacheDirectory;
      if (!base) return remoteUrl;
      const dir = `${base}avatars/`;
      const dest = `${dir}${avatarCacheKey(remoteUrl)}`;
      const info = await FileSystem.getInfoAsync(dest);
      if (info.exists) {
        setMemCache(remoteUrl, dest);
        return dest;
      }
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
      const dl = await FileSystem.downloadAsync(remoteUrl, dest);
      if (dl.status >= 200 && dl.status < 300) {
        setMemCache(remoteUrl, dl.uri);
        return dl.uri;
      }
      return remoteUrl;
    } catch {
      return remoteUrl;
    } finally {
      inFlight.delete(remoteUrl);
    }
  })();

  inFlight.set(remoteUrl, task);
  return task;
}

export async function invalidateAvatarCache(remoteUrl?: string): Promise<void> {
  if (remoteUrl) {
    memCache.delete(remoteUrl);
    if (FileSystem.cacheDirectory) {
      const dest = `${FileSystem.cacheDirectory}avatars/${avatarCacheKey(remoteUrl)}`;
      await FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
    }
    return;
  }
  memCache.clear();
  if (FileSystem.cacheDirectory) {
    await FileSystem.deleteAsync(`${FileSystem.cacheDirectory}avatars/`, { idempotent: true }).catch(() => {});
  }
}

export async function pruneAvatarDiskCache(maxFiles = 200): Promise<number> {
  if (!FileSystem.cacheDirectory) return 0;
  const dir = `${FileSystem.cacheDirectory}avatars/`;
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) return 0;
    const files = await FileSystem.readDirectoryAsync(dir);
    if (files.length <= maxFiles) return 0;
    const meta = await Promise.all(
      files.map(async (name) => {
        const path = `${dir}${name}`;
        const fi = await FileSystem.getInfoAsync(path);
        return { path, mtime: fi.exists && fi.modificationTime ? fi.modificationTime : 0 };
      })
    );
    meta.sort((a, b) => a.mtime - b.mtime);
    const toRemove = meta.slice(0, meta.length - maxFiles);
    await Promise.all(toRemove.map((f) => FileSystem.deleteAsync(f.path, { idempotent: true })));
    return toRemove.length;
  } catch {
    return 0;
  }
}
