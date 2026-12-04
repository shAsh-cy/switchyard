import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconButton } from "./Button.tsx";

export interface BottomSheetProps {
  readonly open: boolean;
  /** Called when the sheet asks to close: Escape, the close button, or a tap on the scrim. */
  readonly onClose: () => void;
  readonly title: string;
  readonly children: ReactNode;
}

/**
 * A modal sheet. On narrow screens it rises from the bottom edge, full
 * width; from 640 px it is a centred dialog. Built on <dialog> with
 * showModal, so focus moves into it, the page behind is inert, and Escape
 * closes it; focus returns to the element that opened it.
 */
export function BottomSheet({ open, onClose, title, children }: BottomSheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (d === null) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    // The click handler only catches taps on the scrim (the dialog box itself, outside its content);
    // keyboard users close the sheet with Escape or the close button.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      className="ui-sheet"
      aria-labelledby={titleId}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ui-sheet-grip" aria-hidden="true" />
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <h2 id={titleId} className="text-md font-semibold">{title}</h2>
        <IconButton icon="close" label="Close" onClick={onClose} tooltip={false} />
      </div>
      <div className="px-4 pt-2 pb-4">{children}</div>
    </dialog>
  );
}
