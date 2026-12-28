import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

export function ReaderDialog({
  dialog,
  title,
  onClose,
  children,
}: {
  dialog: RefObject<HTMLDialogElement | null>;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return createPortal(
    <dialog
      ref={dialog}
      aria-label={title}
      onClose={onClose}
      className="m-auto max-h-[80vh] w-full max-w-md overflow-y-auto bg-(--page-bg) p-4 text-(--page-fg) shadow-xl backdrop:bg-black/40"
    >
      <div className="flex justify-between gap-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button
          type="button"
          className="underline"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  );
}
