import { OVERLAY_GAP, OVERLAY_MARGIN, overlayBounds } from "./overlay-geometry";

/** A short, centred edit dialog can use the empty viewport below it. Keep the trigger at its
 * original position and move its pinned footer down for the lifetime of the picker. A tall
 * panel, a small viewport, or a picker that already fits uses the ordinary collision rules. */
export function reserveDialogPickerRoom(anchor: HTMLElement | null, preferred: number) {
  const dialog = anchor?.closest<HTMLElement>("[data-picker-dialog]");
  if (!anchor || !dialog) return;
  const clear = () => {
    dialog.style.removeProperty("--picker-room");
    delete dialog.dataset.pickerExpanded;
  };
  const place = () => {
    clear();
    const r = dialog.getBoundingClientRect(),
      below = Math.max(
        0,
        overlayBounds(anchor).bottom - anchor.getBoundingClientRect().bottom - OVERLAY_GAP - OVERLAY_MARGIN,
      );
    const free = window.innerHeight - 16 - r.bottom;
    const room = Math.min(free, Math.ceil(preferred - below));
    if (room <= 0 || below + room < Math.min(160, preferred)) return;
    dialog.style.setProperty("--picker-room", room + "px");
    dialog.dataset.pickerExpanded = "";
  };
  place();
  window.addEventListener("resize", place);
  return () => {
    window.removeEventListener("resize", place);
    clear();
  };
}
