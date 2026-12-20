
// SPDX-License-Identifier: MIT

import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { theme } from "../theme";

/** Tone of the dialog: `danger` for irreversible writes, `warning` for caution. */
export type ConfirmationDialogVariant = "danger" | "warning";

/**
 * How the user has to acknowledge the action before Confirm unlocks.
 *
 * - `checkbox` — tick a confirmation box.
 * - `keyword` — type the configured confirmation keyword.
 * - `none` — no gate; the dialog is informational.
 */
export type ConfirmationMode = "checkbox" | "keyword" | "none";

/** Default keyword used by the keyword confirmation mode. */
export const DEFAULT_CONFIRMATION_KEYWORD = "CONFIRM";

export interface ConfirmationDialogProps {
  /** Whether the dialog is mounted. Nothing renders while this is false. */
  open: boolean;

  /** Called by Cancel, the backdrop, and Escape. */
  onClose: () => void;

  /** Called by Confirm once the confirmation gate has been satisfied. */
  onConfirm: () => void;

  /** Heading, wired to the dialog through aria-labelledby. */
  title: string;

  /** Body copy, wired to the dialog through aria-describedby. */
  description?: React.ReactNode;

  /** Extra content rendered between the description and the confirmation gate. */
  children?: React.ReactNode;

  /** Label of the confirming button. @default 'Confirm' */
  confirmLabel?: string;

  /** Label of the dismissing button. @default 'Cancel' */
  cancelLabel?: string;

  /** Label shown on Confirm while busy. @default 'Working…' */
  busyLabel?: string;

  /** Tone of the dialog and confirming button. @default 'danger' */
  variant?: ConfirmationDialogVariant;

  /** Which acknowledgement gate guards the Confirm button. @default 'checkbox' */
  confirmationMode?: ConfirmationMode;

  /**
   * Word the user must type in keyword mode.
   * Comparison ignores case and surrounding whitespace.
   */
  confirmationKeyword?: string;

  /** Text of the confirmation checkbox. */
  confirmationLabel?: string;

  /** Label above the keyword field in keyword mode. */
  keywordLabel?: string;

  /**
   * Marks an in-flight transaction.
   * Confirm and Cancel are disabled, and Escape stops closing the dialog.
   */
  busy?: boolean;

  /** Close when the backdrop is clicked. @default true */
  closeOnBackdropClick?: boolean;

  /** Close when Escape is pressed. @default true */
  closeOnEscape?: boolean;

  /** Portal host; defaults to document.body. */
  portalContainer?: HTMLElement | null;

  /** Optional container CSS class. */
  className?: string;

  /** Optional container style, merged last so it wins over defaults. */
  style?: React.CSSProperties;
}

/** Internal props shared by the exported shell and mounted dialog body. */
interface ConfirmationDialogBodyProps
  extends Omit<ConfirmationDialogProps, "open" | "portalContainer"> {
  /** Resolved portal host. */
  container: HTMLElement;
}

const BACKDROP_STYLE: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  backgroundColor: "rgba(17, 24, 39, 0.55)",
  zIndex: 1000,
  boxSizing: "border-box",
};

const PANEL_BASE_STYLE: React.CSSProperties = {
  width: "100%",
  maxWidth: 440,
  display: "flex",
  flexDirection: "column",
  gap: 12,
  padding: 20,
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: theme.border,
  borderRadius: 12,
  backgroundColor: theme.surface,
  color: theme.text,
  fontFamily: "inherit",
  boxShadow: `0 20px 45px ${theme.shadow}`,
  boxSizing: "border-box",
};

const VARIANT_PANEL_STYLES: Record<
  ConfirmationDialogVariant,
  React.CSSProperties
> = {
  danger: {
    borderColor: theme.dangerBorder,
  },
  warning: {
    borderColor: theme.warningBorder,
  },
};

const VARIANT_ACCENT_STYLES: Record<
  ConfirmationDialogVariant,
  React.CSSProperties
> = {
  danger: {
    color: theme.danger,
  },
  warning: {
    color: theme.warningText,
  },
};

const TITLE_STYLE: React.CSSProperties = {
  margin: 0,
  fontSize: 17,
  fontWeight: 700,
  lineHeight: 1.3,
};

const DESCRIPTION_STYLE: React.CSSProperties = {
  margin: 0,
  fontSize: 14,
  lineHeight: 1.5,
  color: theme.neutralText,
};

const BODY_STYLE: React.CSSProperties = {
  fontSize: 13,
  lineHeight: 1.5,
  color: theme.neutralText,
};

const WARNING_ICON_STYLE: React.CSSProperties = {
  fontSize: 24,
  lineHeight: 1,
};

const CHECKBOX_ROW_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  gap: 8,
  padding: "10px 12px",
  border: `1px solid ${theme.border}`,
  borderRadius: 8,
  backgroundColor: theme.neutralBackground,
  fontSize: 13,
  lineHeight: 1.4,
  cursor: "pointer",
};

const CHECKBOX_STYLE: React.CSSProperties = {
  margin: 2,
  accentColor: theme.danger,
  cursor: "pointer",
};

const KEYWORD_FIELD_STYLE: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
};

const KEYWORD_LABEL_STYLE: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: theme.neutralText,
};

const KEYWORD_INPUT_BASE_STYLE: React.CSSProperties = {
  width: "100%",
  padding: "8px 12px",
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: theme.border,
  borderRadius: 6,
  backgroundColor: theme.surface,
  color: theme.text,
  fontFamily: "inherit",
  fontSize: 14,
  boxSizing: "border-box",
};

const KEYWORD_INPUT_FOCUS_STYLE: React.CSSProperties = {
  outline: "none",
  borderColor: theme.focus,
  boxShadow: `0 0 0 2px ${theme.focusRing}`,
};

const ACTIONS_STYLE: React.CSSProperties = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 8,
  marginTop: 4,
};

const BUTTON_BASE_STYLE: React.CSSProperties = {
  padding: "9px 16px",
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: theme.border,
  borderRadius: 6,
  fontFamily: "inherit",
  fontSize: 14,
  fontWeight: 500,
  cursor: "pointer",
  boxSizing: "border-box",
  transition: "box-shadow 0.15s, border-color 0.15s, opacity 0.15s",
};

const CANCEL_BUTTON_STYLE: React.CSSProperties = {
  ...BUTTON_BASE_STYLE,
  backgroundColor: theme.surface,
  borderColor: theme.border,
  color: theme.text,
};

const VARIANT_CONFIRM_STYLES: Record<
  ConfirmationDialogVariant,
  React.CSSProperties
> = {
  danger: {
    backgroundColor: theme.danger,
    borderColor: theme.danger,
    color: theme.surface,
  },
  warning: {
    backgroundColor: theme.warningText,
    borderColor: theme.warningText,
    color: theme.surface,
  },
};

const BUTTON_DISABLED_STYLE: React.CSSProperties = {
  opacity: 0.5,
  cursor: "not-allowed",
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** Returns all focusable elements within the supplied container. */
function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  );
}

/** Resolves the portal host, defaulting to document.body. */
function resolvePortalContainer(
  portalContainer: HTMLElement | null | undefined,
): HTMLElement | null {
  if (portalContainer != null) {
    return portalContainer;
  }

  if (typeof document === "undefined") {
    return null;
  }

  return document.body;
}

/** Determines whether a React node contains renderable content. */
function hasContent(node: React.ReactNode): boolean {
  if (
    node === null ||
    node === undefined ||
    node === false ||
    node === ""
  ) {
    return false;
  }

  if (Array.isArray(node)) {
    return node.some(hasContent);
  }

  return true;
}

/**
 * Public confirmation dialog component.
 *
 * Keeps the portal lifecycle separate from the dialog body so hooks
 * are only executed while the dialog is mounted.
 */
export const ConfirmationDialog: React.FC<ConfirmationDialogProps> = ({
  open,
  portalContainer,
  ...props
}) => {
  const container = resolvePortalContainer(portalContainer);

  if (!open || container === null) {
    return null;
  }

  return (
    <ConfirmationDialogBody
      {...props}
      container={container}
    />
  );
};

const ConfirmationDialogBody: React.FC<ConfirmationDialogBodyProps> = ({
  onClose,
  onConfirm,
  title,
  description,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  busyLabel = "Working…",
  variant = "danger",
  confirmationMode = "checkbox",
  confirmationKeyword = DEFAULT_CONFIRMATION_KEYWORD,
  confirmationLabel = "I understand this action cannot be undone.",
  keywordLabel,
  busy = false,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  container,
  className,
  style,
}) => {
  const titleId = useId();
  const descriptionId = useId();
  const keywordFieldId = useId();

  const panelRef = useRef<HTMLDivElement | null>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  const [focusedControl, setFocusedControl] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [typedKeyword, setTypedKeyword] = useState("");

  // Keep the latest callback available to the keyboard listener.
  onCloseRef.current = onClose;

  // Capture the previously focused element and manage body scrolling.
  useEffect(() => {
    const activeElement = document.activeElement;

    restoreFocusRef.current =
      activeElement instanceof HTMLElement ? activeElement : null;

    panelRef.current?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;

      restoreFocusRef.current?.focus();
      restoreFocusRef.current = null;
    };
  }, []);

  // Handle Escape without allowing stale onClose callbacks.
  useEffect(() => {
    if (!closeOnEscape || busy) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }

      event.preventDefault();
      onCloseRef.current();
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeOnEscape, busy]);

  // Resolve the required confirmation keyword.
  const expectedKeyword = (
    confirmationKeyword || DEFAULT_CONFIRMATION_KEYWORD
  ).trim();

  const keywordSatisfied =
    expectedKeyword.length > 0 &&
    typedKeyword.trim().toLowerCase() ===
      expectedKeyword.toLowerCase();

  // Evaluate the selected confirmation gate.
  const gateSatisfied =
    confirmationMode === "none"
      ? true
      : confirmationMode === "keyword"
        ? keywordSatisfied
        : acknowledged;

  const canConfirm = gateSatisfied && !busy;

  // Determine which body sections should be rendered.
  const showDescription = hasContent(description);
  const showBody = showDescription || hasContent(children);

  const bodyNode = showBody ? (
    <div
      data-testid="confirmation-dialog-body"
      style={BODY_STYLE}
    >
      {showDescription ? (
        <div
          data-testid="confirmation-dialog-description"
          id={descriptionId}
          style={DESCRIPTION_STYLE}
        >
          {description}
        </div>
      ) : null}

      {children}
    </div>
  ) : null;

  // Close the dialog only when the actual backdrop is clicked.
  const handleBackdropClick = (
    event: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (event.target !== event.currentTarget) {
      return;
    }

    if (!closeOnBackdropClick || busy) {
      return;
    }

    onClose();
  };

  // Keep keyboard focus inside the modal while it is open.
  const handlePanelKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
  ) => {
    if (event.key !== "Tab") {
      return;
    }

    const panel = panelRef.current;

    if (!panel) {
      return;
    }

    const focusable = getFocusableElements(panel);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (first === undefined || last === undefined) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const active = document.activeElement;

    if (!active || !panel.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }

    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
      return;
    }

    if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleCancel = () => {
    if (busy) {
      return;
    }

    onClose();
  };

  const handleConfirm = () => {
    if (!canConfirm) {
      return;
    }

    onConfirm();
  };

  // Track focus for visual feedback.
  const focusHandlers = (key: string) => ({
    onFocus: () => setFocusedControl(key),
    onBlur: () =>
      setFocusedControl((previous) =>
        previous === key ? null : previous,
      ),
  });

  const confirmStyle: React.CSSProperties = {
    ...BUTTON_BASE_STYLE,
    ...VARIANT_CONFIRM_STYLES[variant],
    ...(focusedControl === "confirm" && canConfirm
      ? {
          boxShadow: `0 0 0 3px ${theme.dangerFocusRing}`,
        }
      : {}),
    ...(!canConfirm ? BUTTON_DISABLED_STYLE : {}),
  };

  const cancelStyle: React.CSSProperties = {
    ...CANCEL_BUTTON_STYLE,
    ...(focusedControl === "cancel" && !busy
      ? {
          borderColor: theme.focus,
          boxShadow: `0 0 0 2px ${theme.focusRing}`,
        }
      : {}),
    ...(busy ? BUTTON_DISABLED_STYLE : {}),
  };

  return createPortal(
    <div
      data-testid="confirmation-dialog-backdrop"
      style={BACKDROP_STYLE}
      onClick={handleBackdropClick}
    >
      <div
        ref={panelRef}
        data-testid="confirmation-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={showDescription ? descriptionId : undefined}
        tabIndex={-1}
        className={className}
        style={{
          ...PANEL_BASE_STYLE,
          ...VARIANT_PANEL_STYLES[variant],
          ...style,
        }}
        onKeyDown={handlePanelKeyDown}
      >
        <span
          aria-hidden="true"
          data-testid="confirmation-dialog-icon"
          style={{
            ...WARNING_ICON_STYLE,
            ...VARIANT_ACCENT_STYLES[variant],
          }}
        >
          ⚠
        </span>

        <h2
          id={titleId}
          data-testid="confirmation-dialog-title"
          style={TITLE_STYLE}
        >
          {title}
        </h2>

        {bodyNode}

        {confirmationMode === "checkbox" ? (
          <label
            data-testid="confirmation-dialog-checkbox-label"
            style={{
              ...CHECKBOX_ROW_STYLE,
              ...(focusedControl === "checkbox"
                ? {
                    borderColor: theme.focus,
                    boxShadow: `0 0 0 2px ${theme.focusRing}`,
                  }
                : {}),
            }}
          >
            <input
              type="checkbox"
              data-testid="confirmation-dialog-checkbox"
              checked={acknowledged}
              onChange={(event) =>
                setAcknowledged(event.target.checked)
              }
              style={CHECKBOX_STYLE}
              {...focusHandlers("checkbox")}
            />

            <span>{confirmationLabel}</span>
          </label>
        ) : null}

        {confirmationMode === "keyword" ? (
          <div
            data-testid="confirmation-dialog-keyword-field"
            style={KEYWORD_FIELD_STYLE}
          >
            <label
              htmlFor={keywordFieldId}
              style={KEYWORD_LABEL_STYLE}
            >
              {keywordLabel ??
                `Type ${expectedKeyword} to confirm this action.`}
            </label>

            <input
              id={keywordFieldId}
              type="text"
              data-testid="confirmation-dialog-keyword-input"
              value={typedKeyword}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) =>
                setTypedKeyword(event.target.value)
              }
              style={{
                ...KEYWORD_INPUT_BASE_STYLE,
                ...(focusedControl === "keyword"
                  ? KEYWORD_INPUT_FOCUS_STYLE
                  : {}),
              }}
              {...focusHandlers("keyword")}
            />
          </div>
        ) : null}

        <div
          data-testid="confirmation-dialog-actions"
          style={ACTIONS_STYLE}
        >
          <button
            type="button"
            data-testid="confirmation-dialog-cancel"
            disabled={busy}
            onClick={handleCancel}
            style={cancelStyle}
            {...focusHandlers("cancel")}
          >
            {cancelLabel}
          </button>

          <button
            type="button"
            data-testid="confirmation-dialog-confirm"
            disabled={!canConfirm}
            onClick={handleConfirm}
            style={confirmStyle}
            {...focusHandlers("confirm")}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    container,
  );
};
