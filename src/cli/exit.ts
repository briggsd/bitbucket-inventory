// Exit codes per D-07.
// 0 = complete scan, no fetch failures
// 1 = scan completed but one or more repos fetch_failed
// 2 = scan aborted before completion (MCP handshake fail, disk full, etc.)
// 64 = usage error (invalid flags)

export const EXIT_OK = 0;
export const EXIT_FETCH_FAILED = 1;
export const EXIT_ABORTED = 2;
export const EXIT_USAGE = 64;
