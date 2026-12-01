"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import {
  PAGE_TYPES,
  PLACEMENTS,
  TAG_CONSENT,
  TAG_TIMING,
  type PageType
} from "@flagstage/plugins/tags-rules";
import { Badge, Button, Input, Label, Textarea, cn, fieldClass } from "@flagstage/ui";

import { highlightJs, type CodeToken } from "./highlight-js";
import {
  EMPTY_TAG,
  draftFrom,
  draftIssues,
  idFromName,
  settingsFrom,
  type ConditionDraft,
  type DraftIssues,
  type TagDraft
} from "./tags-editor-model";

const TOKEN_CLASS: Record<CodeToken["kind"], string> = {
  plain: "",
  comment: "italic text-muted-foreground",
  string: "text-emerald-700 dark:text-emerald-400",
  number: "text-amber-700 dark:text-amber-400",
  keyword: "text-violet-700 dark:text-violet-400"
};

const CONSENT_LABEL: Record<string, string> = {
  functional: "Functional",
  analytics: "Analytics",
  marketing: "Marketing"
};
const TIMING_LABEL: Record<string, string> = {
  load: "When the page loads",
  idle: "When the browser is idle"
};
const PLACEMENT_LABEL: Record<string, string> = {
  head: "End of the head",
  "body-open": "Start of the body",
  "body-end": "End of the body"
};
const PAGE_TYPE_LABEL: Record<PageType, string> = {
  home: "Home page",
  article: "Articles",
  page: "Other pages"
};

/** A code box that colors what is typed. The text is the textarea's own; the colored copy sits behind it. */
function CodeBox({
  id,
  value,
  onChange,
  disabled,
  invalid,
  describedBy
}: {
  id: string;
  value: string;
  onChange(value: string): void;
  disabled: boolean;
  invalid: boolean;
  describedBy?: string;
}) {
  const colored = useRef<HTMLPreElement>(null);
  const shared =
    "m-0 w-full whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere]";
  return (
    <div
      className={cn(
        "relative rounded-md border border-input focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
        invalid && "border-destructive",
        disabled && "opacity-50"
      )}
    >
      <pre
        ref={colored}
        aria-hidden
        className={cn(shared, "pointer-events-none absolute inset-0 overflow-hidden")}
      >
        {highlightJs(value).map((token, index) => (
          <span key={index} className={TOKEN_CLASS[token.kind]}>
            {token.text}
          </span>
        ))}
        {"\n"}
      </pre>
      <textarea
        id={id}
        value={value}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (colored.current) colored.current.scrollTop = event.currentTarget.scrollTop;
        }}
        className={cn(
          shared,
          "relative block min-h-36 resize-y overflow-auto bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/25 disabled:cursor-not-allowed"
        )}
      />
    </div>
  );
}

function Message({ id, children }: { id: string; children?: string }) {
  return children ? (
    <p id={id} className="text-xs text-destructive">
      {children}
    </p>
  ) : null;
}

function Labelled({
  id,
  label,
  hint,
  error,
  children
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !error ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <Message id={`${id}-error`}>{error}</Message>
    </div>
  );
}

function Select({
  id,
  value,
  onChange,
  disabled,
  options
}: {
  id: string;
  value: string;
  onChange(value: string): void;
  disabled: boolean;
  options: Array<[string, string]>;
}) {
  return (
    <select
      id={id}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={fieldClass}
    >
      {options.map(([option, label]) => (
        <option key={option} value={option}>
          {label}
        </option>
      ))}
    </select>
  );
}

function Conditions({
  prefix,
  title,
  value,
  onChange,
  disabled,
  issues
}: {
  prefix: string;
  title: string;
  value: ConditionDraft;
  onChange(next: ConditionDraft): void;
  disabled: boolean;
  issues: { paths?: string; hosts?: string };
}) {
  const lines = (name: "paths" | "hosts" | "collections", label: string, hint: string) => (
    <Labelled
      id={`${prefix}-${name}`}
      label={label}
      hint={hint}
      {...(name !== "collections" && issues[name] ? { error: issues[name] } : {})}
    >
      <Textarea
        id={`${prefix}-${name}`}
        rows={2}
        value={value[name]}
        disabled={disabled}
        spellCheck={false}
        aria-invalid={name !== "collections" && Boolean(issues[name])}
        aria-describedby={
          name !== "collections" && issues[name] ? `${prefix}-${name}-error` : undefined
        }
        className="min-h-16 font-mono text-xs"
        onChange={(event) => onChange({ ...value, [name]: event.target.value })}
      />
    </Labelled>
  );
  return (
    <fieldset className="grid gap-3 rounded-md border border-border p-3">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {lines("paths", "Paths", "One per line, such as /pricing or /blog/*.")}
      {lines("hosts", "Hosts", "One per line, such as www.example.com or *.example.com.")}
      <div className="space-y-1.5">
        <span className="text-sm font-medium">Page types</span>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {PAGE_TYPES.map((type) => (
            <label key={type} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4"
                disabled={disabled}
                checked={value.pageTypes.includes(type)}
                onChange={(event) =>
                  onChange({
                    ...value,
                    pageTypes: event.target.checked
                      ? [...value.pageTypes, type]
                      : value.pageTypes.filter((item) => item !== type)
                  })
                }
              />
              {PAGE_TYPE_LABEL[type]}
            </label>
          ))}
        </div>
      </div>
      {lines("collections", "Sections", "One per line, such as news.")}
    </fieldset>
  );
}

function TagCard({
  index,
  draft,
  issues,
  show,
  disabled,
  onChange,
  onRemove
}: {
  index: number;
  draft: TagDraft;
  issues: DraftIssues;
  show: boolean;
  disabled: boolean;
  onChange(next: TagDraft): void;
  onRemove(): void;
}) {
  const base = useId();
  const id = (name: string) => `${base}-${name}`;
  const shown = (name: keyof DraftIssues) => (show ? issues[name] : undefined);
  const set = (patch: Partial<TagDraft>) => onChange({ ...draft, ...patch, edited: true });
  const attrs = Object.keys((draft.extra.attrs ?? {}) as object);
  const field = (name: keyof DraftIssues) => ({
    "aria-invalid": Boolean(shown(name)),
    "aria-describedby": shown(name) ? `${id(name)}-error` : undefined
  });
  return (
    <fieldset className="grid gap-4 rounded-[10px] border border-border bg-card px-4 py-4 shadow-sm">
      <legend className="flex items-center gap-2 px-1 text-sm font-semibold">
        {`Tag ${index + 1}${draft.name || draft.id ? `: ${draft.name || draft.id}` : ""}`}
        {draft.enabled ? null : <Badge variant="warning">Off</Badge>}
      </legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <Labelled id={id("name")} label="Name" hint="Shown in this list.">
          <Input
            id={id("name")}
            value={draft.name}
            disabled={disabled}
            autoComplete="off"
            onChange={(event) =>
              set({
                name: event.target.value,
                ...(draft.idEdited ? {} : { id: idFromName(event.target.value) })
              })
            }
          />
        </Labelled>
        <Labelled
          id={id("id")}
          label="Tag ID"
          hint="Lowercase letters, digits, and dashes."
          {...(shown("id") ? { error: shown("id") } : {})}
        >
          <Input
            id={id("id")}
            value={draft.id}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            {...field("id")}
            onChange={(event) => set({ id: event.target.value, idEdited: true })}
          />
        </Labelled>
      </div>
      <label className="flex items-center gap-3 text-sm">
        <input
          type="checkbox"
          className="size-4"
          disabled={disabled}
          checked={draft.enabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        <span>
          Turn this tag on
          <span className="block text-xs text-muted-foreground">
            A tag that is off is kept here and never runs.
          </span>
        </span>
      </label>
      <Labelled id={id("kind")} label="What it loads">
        <Select
          id={id("kind")}
          value={draft.kind}
          disabled={disabled}
          onChange={(kind) => set({ kind: kind === "inline" ? "inline" : "src" })}
          options={[
            ["src", "A script address"],
            ["inline", "Inline code"]
          ]}
        />
      </Labelled>
      {draft.kind === "src" ? (
        <Labelled
          id={id("src")}
          label="Script address"
          hint="The full https:// address of the script."
          {...(shown("src") ? { error: shown("src") } : {})}
        >
          <Input
            id={id("src")}
            type="url"
            value={draft.src}
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            {...field("src")}
            onChange={(event) => set({ src: event.target.value })}
          />
        </Labelled>
      ) : (
        <Labelled
          id={id("inline")}
          label="Inline code"
          hint="JavaScript that runs once the tag may. Do not include <script> tags."
          {...(shown("inline") ? { error: shown("inline") } : {})}
        >
          <CodeBox
            id={id("inline")}
            value={draft.inline}
            disabled={disabled}
            invalid={Boolean(shown("inline"))}
            describedBy={shown("inline") ? `${id("inline")}-error` : undefined}
            onChange={(inline) => set({ inline })}
          />
        </Labelled>
      )}
      {attrs.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Script attributes kept from the import: {attrs.join(", ")}.
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Labelled
          id={id("consent")}
          label="Consent category"
          hint="The visitor must agree to it first."
        >
          <Select
            id={id("consent")}
            value={draft.consent}
            disabled={disabled}
            onChange={(consent) => set({ consent })}
            options={TAG_CONSENT.map((value) => [value, CONSENT_LABEL[value] ?? value])}
          />
        </Labelled>
        <Labelled id={id("when")} label="Timing">
          <Select
            id={id("when")}
            value={draft.when}
            disabled={disabled}
            onChange={(when) => set({ when })}
            options={TAG_TIMING.map((value) => [value, TIMING_LABEL[value] ?? value])}
          />
        </Labelled>
        <Labelled id={id("placement")} label="Placement">
          <Select
            id={id("placement")}
            value={draft.placement}
            disabled={disabled}
            onChange={(placement) => set({ placement })}
            options={PLACEMENTS.map((value) => [value, PLACEMENT_LABEL[value] ?? value])}
          />
        </Labelled>
        <Labelled
          id={id("order")}
          label="Order"
          hint="Lower runs first."
          {...(shown("order") ? { error: shown("order") } : {})}
        >
          <Input
            id={id("order")}
            type="number"
            step={1}
            value={draft.order}
            disabled={disabled}
            {...field("order")}
            onChange={(event) => set({ order: event.target.value })}
          />
        </Labelled>
      </div>
      <details className="rounded-md border border-border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">Where it runs</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          With nothing here, the tag runs on every page. It runs on a page that matches every list
          that has entries in the first box, and on none that match an entry in the second.
        </p>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <Conditions
            prefix={id("include")}
            title="Run only on"
            value={draft.include}
            disabled={disabled}
            issues={{
              ...(shown("includePaths") ? { paths: shown("includePaths") } : {}),
              ...(shown("includeHosts") ? { hosts: shown("includeHosts") } : {})
            }}
            onChange={(include) => set({ include })}
          />
          <Conditions
            prefix={id("exclude")}
            title="Never run on"
            value={draft.exclude}
            disabled={disabled}
            issues={{
              ...(shown("excludePaths") ? { paths: shown("excludePaths") } : {}),
              ...(shown("excludeHosts") ? { hosts: shown("excludeHosts") } : {})
            }}
            onChange={(exclude) => set({ exclude })}
          />
        </div>
      </details>
      {disabled ? null : (
        <div>
          <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
            Remove tag
          </Button>
        </div>
      )}
    </fieldset>
  );
}

/**
 * The form for a site's custom tags. It posts the tags as JSON in a hidden
 * field named `name`, so the page's one Save button stores them with the rest
 * of the settings, and it holds the Save back while a field is not valid.
 */
export function TagsEditor({
  name,
  tags,
  disabled
}: {
  name: string;
  tags: unknown[];
  disabled: boolean;
}) {
  const counter = useRef(0);
  const nextKey = () => `tag-${(counter.current += 1)}`;
  const [drafts, setDrafts] = useState<TagDraft[]>(() =>
    tags.map((tag) => draftFrom(tag, nextKey()))
  );
  const [attempted, setAttempted] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const issues = draftIssues(drafts);
  const invalid = issues.some((entry) => Object.keys(entry).length > 0);
  const latest = useRef({ invalid });
  latest.current = { invalid };

  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    const guard = (event: Event) => {
      if (!latest.current.invalid) return;
      event.preventDefault();
      setAttempted(true);
      requestAnimationFrame(() => {
        root.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
    };
    form.addEventListener("submit", guard);
    return () => form.removeEventListener("submit", guard);
  }, []);

  return (
    <div ref={root} className="grid gap-4">
      <div>
        <h2 className="text-sm font-medium">Custom tags</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Chat widgets, popups, and other scripts. Each runs after the visitor agrees to its
          category. Scripts found when a site is imported start off, so you can review each one.
        </p>
      </div>
      <input type="hidden" name={name} value={JSON.stringify(settingsFrom(drafts))} />
      {drafts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No custom tags yet.</p>
      ) : null}
      {drafts.map((draft, index) => (
        <TagCard
          key={draft.key}
          index={index}
          draft={draft}
          issues={issues[index] ?? {}}
          show={attempted || draft.edited}
          disabled={disabled}
          onChange={(next) =>
            setDrafts(drafts.map((item) => (item.key === draft.key ? next : item)))
          }
          onRemove={() => setDrafts(drafts.filter((item) => item.key !== draft.key))}
        />
      ))}
      {attempted && invalid ? (
        <p role="alert" className="text-sm text-destructive">
          Fix the highlighted fields before you save.
        </p>
      ) : null}
      {disabled ? null : (
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setDrafts([...drafts, { ...EMPTY_TAG, key: nextKey() }])}
          >
            Add a custom tag
          </Button>
        </div>
      )}
    </div>
  );
}
