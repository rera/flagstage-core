import { z } from "zod";

import { parsePluginsFile } from "../config";

export const IMAGES_PLUGIN_ID = "images";

const provider = z.object({
  host: z.string().describe("Host that resizes from a parameter, such as images.example.com."),
  param: z.string().default("w").describe("The width parameter, such as w or width.")
});

/**
 * Site-level image settings. Every site has them: with no entry in
 * `.flagstage/plugins.json` the defaults apply, and `enabled: false` on the
 * `images` entry turns the whole pipeline off.
 */
export const imageSettingsSchema = z.object({
  rehostHosts: z
    .array(z.string())
    .default([])
    .describe(
      "Hosts an import copies every file from, one per line, such as a file CDN. An import already copies the images, fonts, video, and audio that pages load from any host, so list a host here only to copy more than that, such as downloads linked from a page."
    ),
  skipHosts: z
    .array(z.string())
    .default([])
    .describe(
      "Hosts an import never copies from, one per line. Their media stays on the host. Use it for a host that must serve its own files, such as an image service that resizes for each visitor."
    ),
  providers: z
    .array(provider)
    .default([])
    .describe(
      "Image hosts that resize from a URL parameter, such as ?w=480. Images from these hosts get a srcset without being copied."
    ),
  resizer: z
    .string()
    .default("")
    .refine(
      (value) =>
        value === "" ||
        (/^(?:\/|https:\/\/)/.test(value) && value.includes("{src}") && value.includes("{width}")),
      "A resizer starts with / or https:// and contains {src} and {width}."
    )
    .describe(
      "Address of an outside image resizer for images stored in the site, such as https://img.example.com/w/{width}{src}. When set, publish uses it and does not make its own sizes. Leave empty to make sizes at publish."
    ),
  widths: z
    .array(z.number().int().min(16).max(8000))
    .default([480, 960, 1440])
    .describe("Breakpoints: widths in pixels of the sizes made for each image."),
  sizes: z
    .string()
    .default("(min-width: 960px) 960px, 100vw")
    .describe("The sizes attribute for a generated srcset."),
  eager: z
    .number()
    .int()
    .min(0)
    .max(20)
    .default(1)
    .describe(
      "How many images in the body of each page load right away. Images in the header and navigation always do, and the rest load lazily."
    ),
  quality: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(75)
    .describe(
      "Quality of the sizes made at publish, from 1 to 100. AVIF is encoded a little lower."
    ),
  formats: z
    .array(z.enum(["avif", "webp"]))
    .default(["avif", "webp"])
    .describe(
      "Modern formats made at publish, best first. The original format stays as the fallback."
    )
});

export type ImageSettings = z.output<typeof imageSettingsSchema>;
export type ImageProvider = z.output<typeof provider>;

export class ImageSettingsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageSettingsError";
  }
}

/**
 * The settings the pipeline runs with for a site, from the text of
 * `.flagstage/plugins.json`. Null when the site turned images off.
 */
export function imageSettingsFrom(configText: string | null | undefined): ImageSettings | null {
  const entry = parsePluginsFile(configText).plugins[IMAGES_PLUGIN_ID];
  if (entry?.enabled === false) return null;
  const parsed = imageSettingsSchema.safeParse(entry?.settings ?? {});
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.join(".") || "settings"}: ${issue.message}`)
    .join("; ");
  throw new ImageSettingsError(`Image settings are not valid. ${detail}`);
}
