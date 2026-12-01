import {
  MAX_PUBLIC_FETCH_BYTES,
  PublicFetchTooLarge,
  isPrivateAddress,
  publicFetch as guardedFetch,
  type PublicFetchOptions
} from "@flagstage/core";

import { CRAWLER_USER_AGENT } from "./discover";
import type { PageFetch } from "./types";

export { MAX_PUBLIC_FETCH_BYTES, PublicFetchTooLarge, isPrivateAddress };

export type { PublicFetchOptions };

/** The crawler's page fetch, with the shared public-address checks. */
export function publicFetch(options: PublicFetchOptions = {}): PageFetch {
  return guardedFetch({ userAgent: CRAWLER_USER_AGENT, ...options });
}
