/**
 * SEC-1: a stranger's request to join a board is stored only with a way in: the board's invite link or an invite
 * (`{token}` in `POST /boards/:id/access-request`). The join page keeps the token it was opened with (when accepting
 * it did not let the person in) for this tab only, for an hour; the board's "Request access" sends it. The server checks
 * the token against THAT board, so a token for another board simply does not count.
 * sessionStorage can be missing or throw (private mode, blocked storage): then nothing is kept.
 */
const KEY = 'lanefold.boardToken';
const TTL_MS = 3_600_000;
const TOKEN_RE = /^(lj|iv|bl)_[A-Za-z0-9_-]{43}$/;

export function rememberBoardToken(token: string, now = Date.now()): void {
  if (!TOKEN_RE.test(token)) return;
  try {
    sessionStorage.setItem(KEY, JSON.stringify({token, at: now}));
  } catch {
    /* storage unavailable: the request goes without a token */
  }
}

export function boardToken(now = Date.now()): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as {token?: unknown; at?: unknown};
    if (typeof v.token !== 'string' || !TOKEN_RE.test(v.token) || typeof v.at !== 'number' || now - v.at > TTL_MS) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return v.token;
  } catch {
    return null;
  }
}
