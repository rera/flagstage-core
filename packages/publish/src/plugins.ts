import { findConfigFile, loadFileConfig } from "@flagstage/config";
import { loadConfiguredPlugins } from "@flagstage/plugins";

let pending: Promise<string[]> | null = null;

/**
 * Register the plugin modules the site config lists, once per process.
 * Importing, building, and the admin pages call it before they read the
 * plugin registry. It does nothing when there is no config file.
 */
export function ensurePlugins(): Promise<string[]> {
  if (!pending) {
    pending = (async () => {
      const productPath = findConfigFile();
      if (!productPath) return [];
      return loadConfiguredPlugins({ product: loadFileConfig(productPath), productPath });
    })();
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}
