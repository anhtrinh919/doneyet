import type { ComponentChildren } from "preact";

type Props = {
  children: ComponentChildren;
  onClose: () => void;
};

/** A small, reusable modal bottom sheet. Its contents provide the heading and actions. */
export function Sheet({ children, onClose }: Props) {
  return (
    <div class="sheet-overlay" role="presentation">
      <button type="button" class="sheet-backdrop" aria-label="Close" onClick={onClose} />
      <section class="sheet" role="dialog" aria-modal="true">
        <div class="sheet-handle" aria-hidden="true" />
        {children}
      </section>
    </div>
  );
}
