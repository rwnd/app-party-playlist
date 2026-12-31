import type { Session } from "./types";

export function fmtDuration(ms: number | null): string {
  if (!ms) return "";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Today's date in the viewer's timezone, as yyyy-mm-dd. */
export function todayLocal(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export const PHASE_LABEL: Record<Session["phase"], string> = {
  lobby: "Collecting songs",
  playing: "Guessing time",
  finished: "Finished",
};
