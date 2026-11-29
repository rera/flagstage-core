"use server";

import { can } from "@flagstage/core";
import {
  ContentfulApiError,
  ContentfulConfigError,
  dryRun,
  inspectSpace,
  publicFetch,
  redact,
  type DryRunReport,
  type TypeSummary
} from "@flagstage/importer";

import { contentfulSettings, type ContentfulForm } from "./contentful-import";
import { requirePrincipal } from "./guard";

export type InspectResult =
  | {
      ok: true;
      locales: Array<{ code: string; default: boolean }>;
      types: TypeSummary[];
    }
  | { ok: false; error: string };

export type DryRunResult = { ok: true; report: DryRunReport } | { ok: false; error: string };

function explain(error: unknown, token: string): string {
  if (error instanceof ContentfulApiError || error instanceof ContentfulConfigError) {
    return redact(error.message, [token]);
  }
  return "Contentful could not be read. Check the space ID, environment, and token.";
}

const NOT_ALLOWED = "You cannot add sites to this account.";

async function canAddSite(accountId: string): Promise<boolean> {
  return can(await requirePrincipal(), "site.manage", { accountId });
}

/**
 * Connects with the entered token and lists the space's content types, so the
 * form can offer them as a checklist. The token is used for this request only.
 */
export async function inspectContentfulAction(
  accountId: string,
  form: ContentfulForm
): Promise<InspectResult> {
  if (!(await canAddSite(accountId))) return { ok: false, error: NOT_ALLOWED };
  const settings = contentfulSettings({ ...form, types: "" });
  if (typeof settings === "string") return { ok: false, error: settings };
  try {
    const found = await inspectSpace(settings, form.token);
    return { ok: true, ...found };
  } catch (error) {
    return { ok: false, error: explain(error, form.token) };
  }
}

/** Reads, writes nothing. See `dryRun` in the importer. */
export async function dryRunContentfulAction(
  accountId: string,
  form: ContentfulForm,
  sourceUrl: string
): Promise<DryRunResult> {
  if (!(await canAddSite(accountId))) return { ok: false, error: NOT_ALLOWED };
  const settings = contentfulSettings(form);
  if (typeof settings === "string") return { ok: false, error: settings };
  try {
    const report = await dryRun(settings, form.token, { sourceUrl, fetchPage: publicFetch() });
    return { ok: true, report };
  } catch (error) {
    return { ok: false, error: explain(error, form.token) };
  }
}
