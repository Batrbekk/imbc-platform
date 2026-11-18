import { ApiError } from "@/lib/api";

export interface NotesFreshTicket {
  epoch: number;
  recovery: boolean;
  barrier: unknown;
  meError: unknown;
}

/** Recovery may clear only the barrier that the user explicitly chose to recheck. */
export function assertNotesFreshTicket(
  ticket: NotesFreshTicket,
  current: { mounted: boolean; retired: boolean; epoch: number; barrier: unknown; meError: unknown },
) {
  if (!current.mounted || current.retired || ticket.epoch !== current.epoch)
    throw new ApiError(503, "busy", "");
  if (
    (current.barrier !== null && (!ticket.recovery || current.barrier !== ticket.barrier)) ||
    (current.meError != null && (!ticket.recovery || current.meError !== ticket.meError))
  )
    throw new ApiError(503, "busy", "");
}
