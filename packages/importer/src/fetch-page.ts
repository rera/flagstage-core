import { MAX_HOSTED_MEDIA_BYTES } from "./media";
import { publicFetch } from "./public-fetch";

export const defaultFetch = publicFetch();

const MEDIA_TIMEOUT_MS = 60_000;

/**
 * Downloads media from other hosts. It allows the larger video and audio size,
 * and the asset step applies the smaller limit to everything else once it
 * knows what the response is.
 */
export const defaultMediaFetch = publicFetch({
  maxBytes: MAX_HOSTED_MEDIA_BYTES,
  timeoutMs: MEDIA_TIMEOUT_MS,
  accept: "image/*,video/*,audio/*,font/*,*/*;q=0.5"
});
