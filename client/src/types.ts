import type { ApiResponse } from "./api";
import type { api } from "./api";

/** Full party state as returned by the getSession action. */
export type Session = ApiResponse<typeof api, "getSession">;
export type SearchResult = ApiResponse<typeof api, "searchSongs">["results"][number];
export type Song = Session["mySongs"][number];
export type Player = Session["players"][number];
