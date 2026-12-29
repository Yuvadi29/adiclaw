import type { google as GoogleApis } from "googleapis";

/** `googleapis` takes about a second to import, so load it on first use. */
export function loadGoogle(): typeof GoogleApis {
  return require("googleapis").google;
}
