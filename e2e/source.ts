import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const storage = process.env.FS_STORAGE_DIR ?? "/tmp/flagstage-e2e-storage";

type Manifest = {
  blobs: string;
  files: Record<string, { hash: string; size: number }>;
};

export type SnapshotSource = {
  has(path: string): boolean;
  read(path: string): string;
  /** Change one file the way an edit would: a new blob and a new manifest entry. */
  rewrite(path: string, change: (text: string) => string): void;
};

function blobFile(blobs: string, hash: string): string {
  return join(storage, blobs, hash.slice(0, 2), hash);
}

/** The editor source of one snapshot, which the app stores as a manifest over shared blobs. */
export function snapshotSource(siteId: string, snapshotId: string): SnapshotSource | null {
  const manifestPath = join(storage, "snapshots", siteId, snapshotId, ".flagstage", "source.json");
  if (!existsSync(manifestPath)) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
  return {
    has: (path) => Object.hasOwn(manifest.files, path),
    read(path) {
      const entry = manifest.files[path];
      if (!entry) throw new Error(`${path} is not in the snapshot`);
      return readFileSync(blobFile(manifest.blobs, entry.hash), "utf8");
    },
    rewrite(path, change) {
      const entry = manifest.files[path];
      if (!entry) throw new Error(`${path} is not in the snapshot`);
      const next = change(readFileSync(blobFile(manifest.blobs, entry.hash), "utf8"));
      const hash = createHash("sha256").update(next).digest("hex");
      const target = blobFile(manifest.blobs, hash);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, next);
      manifest.files[path] = { hash, size: Buffer.byteLength(next) };
      writeFileSync(manifestPath, JSON.stringify(manifest));
    }
  };
}

/** Every snapshot of a site that has a source manifest. */
export function siteSnapshots(siteId: string): SnapshotSource[] {
  const root = join(storage, "snapshots", siteId);
  return readdirSync(root).flatMap((id) => {
    const source = snapshotSource(siteId, id);
    return source ? [source] : [];
  });
}
