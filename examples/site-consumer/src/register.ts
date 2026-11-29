import { registerImporter } from "@flagstage/importer";

import { acmeImporter } from "./acme-importer.js";

/** Call once at process start, before any import is detected or run. */
export function registerSitePlugins(): void {
  registerImporter(acmeImporter);
}
