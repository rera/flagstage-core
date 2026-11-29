import { join } from "node:path";

import { buildLocalSite, root } from "./site.js";

const appOrigin = process.env.FLAGSTAGE_APP_ORIGIN ?? "https://app.example.com";
const siteId = process.env.FLAGSTAGE_SITE_ID ?? "local-site";
const outputDir = join(root, "out");

const result = await buildLocalSite(outputDir, { siteId, appOrigin });
console.log(`built ${result.files} files into ${outputDir}`);
