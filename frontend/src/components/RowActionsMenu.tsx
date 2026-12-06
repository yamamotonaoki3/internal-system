import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "./Button";

type MenuAction = {
  label: string;
  ariaLabel?: string;
  disabled?: boolean;
  onSelect: () => void;
};

type Props = {
  label: string;
  actions: readonly MenuAction[];
  busy?: boolean;
  buttonRef?: (button: HTMLButtonElement | null) => void;
};

export function RowActionsMenu({ label, actions, busy, buttonRef }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    function onPointerDown(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !rootRef.current?.contains(event.target)
      )
        setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
    ];
    const current = buttons.findIndex(
      (button) => button === document.activeElement,
    );
    let next = current + (event.key === "ArrowUp" ? -1 : 1);
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = buttons.length - 1;
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Button
        ref={(button) => {
          triggerRef.current = button;
          buttonRef?.(button);
        }}
        variant="ghost"
        disabled={busy}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        …
      </Button>
      {open && (
        <ul
          ref={menuRef}
          id={id}
          role="menu"
          aria-label={label}
          className="absolute right-0 z-10 mt-1 w-48 rounded-md border border-border bg-surface p-1 shadow-float"
          onKeyDown={onKeyDown}
        >
          {actions.map((action) => (
            <li key={action.label} role="none">
              <Button
                variant="ghost"
                role="menuitem"
                aria-label={action.ariaLabel}
                aria-disabled={busy || action.disabled || undefined}
                onClick={() => {
                  if (busy || action.disabled) return;
                  close();
                  action.onSelect();
                }}
              >
                {action.label}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
