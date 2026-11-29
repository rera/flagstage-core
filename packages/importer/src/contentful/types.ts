/**
 * Shapes of the Contentful Content Delivery API (CDA) responses this importer
 * reads. Only the parts the importer uses are typed.
 *
 * Entries and assets are always stored with every locale (`locale=*` on the
 * Entries endpoint, and the Sync API, which returns all locales). A field is
 * `{ [localeCode]: value }`. `resolve` in `locale.ts` picks one value.
 */

export type Link = {
  sys: { type: "Link"; linkType: "Entry" | "Asset" | "Space" | "ContentType"; id: string };
};

export type Sys = {
  id: string;
  type: string;
  createdAt?: string;
  updatedAt?: string;
  revision?: number;
  locale?: string;
  contentType?: Link;
};

export type LocalizedFields = Record<string, Record<string, unknown>>;

export type Entry = {
  sys: Sys;
  fields: LocalizedFields;
  metadata?: { tags?: Array<{ sys: { id: string } }> };
};

export type AssetFile = {
  url?: string;
  fileName?: string;
  contentType?: string;
  details?: { size?: number; image?: { width?: number; height?: number } };
};

export type Asset = {
  sys: Sys;
  fields: {
    title?: Record<string, string>;
    description?: Record<string, string>;
    file?: Record<string, AssetFile>;
  };
};

export type FieldValidation = {
  linkContentType?: string[];
  linkMimetypeGroup?: string[];
  unique?: boolean;
  in?: unknown[];
};

export type ContentTypeField = {
  id: string;
  name: string;
  type:
    | "Symbol"
    | "Text"
    | "RichText"
    | "Integer"
    | "Number"
    | "Date"
    | "Boolean"
    | "Object"
    | "Location"
    | "Link"
    | "Array"
    | "ResourceLink";
  localized?: boolean;
  required?: boolean;
  disabled?: boolean;
  omitted?: boolean;
  linkType?: "Entry" | "Asset";
  items?: { type: string; linkType?: "Entry" | "Asset"; validations?: FieldValidation[] };
  validations?: FieldValidation[];
};

export type ContentType = {
  sys: { id: string; type: "ContentType" };
  name: string;
  description?: string;
  displayField?: string;
  fields: ContentTypeField[];
};

export type Locale = {
  code: string;
  name?: string;
  default: boolean;
  fallbackCode: string | null;
};

export type CollectionResponse<T> = {
  sys: { type: "Array" };
  items: T[];
  total?: number;
  skip?: number;
  limit?: number;
  includes?: { Entry?: Entry[]; Asset?: Asset[] };
  errors?: Array<{
    sys: { id: string };
    details?: { type?: string; linkType?: string; id?: string };
  }>;
  pages?: { next?: string; prev?: string };
};

export type DeletedItem = {
  sys: { id: string; type: "DeletedEntry" | "DeletedAsset" };
};

export type SyncResponse = {
  sys: { type: "Array" };
  items: Array<Entry | Asset | DeletedItem>;
  nextPageUrl?: string;
  nextSyncUrl?: string;
};

export type RichTextMark = { type: string };

export type RichTextNode = {
  nodeType: string;
  data?: Record<string, unknown>;
  content?: RichTextNode[];
  value?: string;
  marks?: RichTextMark[];
};

export type RichTextDocument = RichTextNode & { nodeType: "document" };
