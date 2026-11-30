"use client";

import { useEffect, useId, useState, type ReactNode } from "react";

import { Button, Input, Label, cn, t, type MessageKey } from "@flagstage/ui";

type Policy = typeof import("@flagstage/auth/password-policy");

/** Safari and some managers read this to build a generated password. The rest ignore it. */
function passwordRules(policy: Policy | null) {
  const min = policy?.PASSWORD_MIN_LENGTH ?? 12;
  const max = policy?.PASSWORD_MAX_LENGTH ?? 128;
  return { passwordrules: `minlength: ${min}; maxlength: ${max};` };
}

function Mark({ met }: { met: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={cn("mt-0.5 size-4 shrink-0", met ? "text-success" : "text-muted-foreground")}
    >
      {met ? (
        <>
          <circle cx="8" cy="8" r="7" fill="currentColor" />
          <path
            d="M4.8 8.2l2.2 2.2 4.2-4.6"
            fill="none"
            stroke="white"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
    </svg>
  );
}

function Requirement({ met, children }: { met: boolean; children: ReactNode }) {
  return (
    <li
      className={cn(
        "flex items-start gap-2 text-sm",
        met ? "text-foreground" : "text-muted-foreground"
      )}
    >
      <Mark met={met} />
      <span>
        <span className="sr-only">{met ? t("password.met") : t("password.unmet")}: </span>
        {children}
      </span>
    </li>
  );
}

const SEGMENTS = 4;

function Meter({ typed, score }: { typed: boolean; score: number }) {
  const filled = typed ? Math.max(1, score) : 0;
  const tone = score >= 3 ? "bg-success" : score === 2 ? "bg-warning" : "bg-destructive";
  return (
    <div className="space-y-1.5">
      <div aria-hidden className="flex gap-1">
        {Array.from({ length: SEGMENTS }, (_, index) => (
          <span
            key={index}
            className={cn("h-1.5 flex-1 rounded-full", index < filled ? tone : "bg-border")}
          />
        ))}
      </div>
      <p aria-live="polite" className="text-xs text-muted-foreground">
        {t("password.strength")}:{" "}
        <span className="font-semibold text-foreground">
          {typed ? t(`password.score.${score}` as MessageKey) : t("password.score.empty")}
        </span>
      </p>
    </div>
  );
}

/**
 * The email, optional name, password and confirmation fields, with the live checklist, strength
 * meter and submit button for choosing a password. The browser and the server run the same policy
 * module, so the checklist ticks exactly what the server will accept. It sits inside a form whose
 * action reads the password and confirmation fields.
 */
export function PasswordFields({
  email,
  name,
  emailMode = "field",
  passwordName = "password",
  confirmName = "confirm",
  passwordLabel,
  confirmLabel,
  submitLabel,
  afterEmail
}: {
  email: string;
  /** The person's name, so the policy can keep it out of the password. */
  name?: string;
  /** "hidden" keeps the address for password managers without showing it a second time. */
  emailMode?: "field" | "hidden";
  passwordName?: string;
  confirmName?: string;
  passwordLabel: string;
  confirmLabel: string;
  submitLabel: string;
  /** Extra fields between the address and the password, such as a name. */
  afterEmail?: ReactNode;
}) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [reveal, setReveal] = useState(false);
  const [policy, setPolicy] = useState<Policy | null>(null);

  useEffect(() => {
    let live = true;
    void import("@flagstage/auth/password-policy").then((loaded) => {
      if (live) setPolicy(loaded);
    });
    return () => {
      live = false;
    };
  }, []);

  const typed = password.length > 0;
  const report = policy?.evaluatePassword(password, { email, name }) ?? null;
  const matches = typed && confirm === password;
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = Boolean(report?.ok) && matches;
  const fieldType = reveal ? "text" : "password";
  const entry = {
    autoComplete: "new-password",
    autoCapitalize: "none",
    autoCorrect: "off",
    spellCheck: false,
    required: true,
    ...passwordRules(policy)
  };

  return (
    <div className="flex flex-col gap-4">
      {emailMode === "field" ? (
        <div className="space-y-2">
          <Label htmlFor={`${id}-email`}>{t("password.email")}</Label>
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            value={email}
            readOnly
            autoComplete="username"
            aria-describedby={`${id}-email-hint`}
            className="bg-muted font-medium text-foreground"
          />
          <p id={`${id}-email-hint`} className="text-xs text-muted-foreground">
            {t("password.emailHint")}
          </p>
        </div>
      ) : (
        <input
          type="email"
          name="email"
          value={email}
          readOnly
          tabIndex={-1}
          className="sr-only"
          autoComplete="username"
          aria-label={t("profile.username")}
        />
      )}

      {afterEmail}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={`${id}-password`}>{passwordLabel}</Label>
          <button
            type="button"
            aria-pressed={reveal}
            aria-controls={`${id}-password ${id}-confirm`}
            onClick={() => setReveal((value) => !value)}
            className="rounded text-sm font-medium text-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {reveal ? t("password.hide") : t("password.show")}
          </button>
        </div>
        <Input
          id={`${id}-password`}
          name={passwordName}
          type={fieldType}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-describedby={`${id}-rules`}
          {...entry}
        />
        <Meter typed={typed} score={report?.score ?? 0} />
      </div>

      <div id={`${id}-rules`} className="space-y-2 rounded-md bg-muted/60 p-3">
        <p className="text-sm font-medium">{t("password.requirements")}</p>
        <ul aria-live="polite" className="space-y-1.5">
          <Requirement met={Boolean(report?.checks.length)}>
            {t("password.length")
              .replace("{min}", String(policy?.PASSWORD_MIN_LENGTH ?? 12))
              .replace("{max}", String(policy?.PASSWORD_MAX_LENGTH ?? 128))}
          </Requirement>
          <Requirement met={Boolean(report?.checks.context)}>{t("password.context")}</Requirement>
          <Requirement met={Boolean(report?.checks.common)}>{t("password.common")}</Requirement>
          <Requirement met={Boolean(report?.checks.strong)}>{t("password.strong")}</Requirement>
          <Requirement met={matches}>{t("password.match")}</Requirement>
        </ul>
        <p className="text-xs text-muted-foreground">{t("password.guidance")}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${id}-confirm`}>{confirmLabel}</Label>
        <Input
          id={`${id}-confirm`}
          name={confirmName}
          type={fieldType}
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          aria-invalid={mismatch}
          aria-describedby={mismatch ? `${id}-mismatch` : undefined}
          {...entry}
        />
        <p
          id={`${id}-mismatch`}
          aria-live="polite"
          className={cn("text-sm text-destructive", mismatch ? "" : "sr-only")}
        >
          {mismatch ? t("password.mismatch") : ""}
        </p>
      </div>

      <div className="space-y-2">
        <Button type="submit" size="lg" className="w-full" disabled={!ready}>
          {submitLabel}
        </Button>
        {ready ? null : (
          <p className="text-center text-xs text-muted-foreground">{t("password.submitHint")}</p>
        )}
      </div>
    </div>
  );
}
