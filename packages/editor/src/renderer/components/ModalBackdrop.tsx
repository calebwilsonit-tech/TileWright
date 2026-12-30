import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** Remember the opener before React commits autoFocus. Only the innermost
 * dialog owns the keyboard, including when another dialog is stacked on it. */
const stack: HTMLElement[] = [];

export function ModalBackdrop({ children, dismiss, testId }: { children: ReactNode; dismiss?: () => void; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(dismiss);
  dismissRef.current = dismiss;
  const [opener] = useState(() => document.activeElement);
  useLayoutEffect(() => {
    const root = ref.current!;
    const dialog = root.querySelector<HTMLElement>('[role=dialog], [role=alertdialog]')!;
    dialog.setAttribute('aria-modal', 'true');
    dialog.tabIndex = -1;
    stack.push(root);
    const controls = () => [...dialog.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],summary,[tabindex],[contenteditable=true]')]
      .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }));
    const keepFocus = (): void => {
      if (stack.at(-1) === root && !dialog.contains(document.activeElement)) (controls()[0] ?? dialog).focus();
    };
    const wrap = (e: KeyboardEvent): void => {
      if (stack.at(-1) !== root || e.key !== 'Tab') return;
      const items = controls();
      const first = items[0] ?? dialog;
      const last = items.at(-1) ?? dialog;
      if (!dialog.contains(document.activeElement) || document.activeElement === dialog || document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    const onEscape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && stack.at(-1) === root) {
        e.stopPropagation();
        dismissRef.current?.();
      }
    };
    keepFocus();
    document.addEventListener('focusin', keepFocus);
    document.addEventListener('keydown', wrap, true);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('focusin', keepFocus);
      document.removeEventListener('keydown', wrap, true);
      document.removeEventListener('keydown', onEscape);
      stack.splice(stack.indexOf(root), 1);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);

  return (
    <div className="modal-backdrop" ref={ref} data-testid={testId}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          dismiss?.();
        }
      }}>
      {children}
    </div>
  );
}
