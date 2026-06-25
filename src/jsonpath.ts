// Minimal JSON dot-path accessor used to rewrite values inside a JSON request body.
// Supports object keys and array indices, e.g. "a.b[0].c".

export type PathToken = string | number;

/** Tokenize a path like "user.address.city" or "items[2].id". */
export function parsePath(path: string): PathToken[] {
  const tokens: PathToken[] = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path)) !== null) {
    if (m[1] !== undefined) tokens.push(m[1]);
    else tokens.push(parseInt(m[2], 10));
  }
  return tokens;
}

/**
 * Set a value at a dot-path inside `root`, creating intermediate
 * objects/arrays as needed. Mutates `root` in place.
 */
export function setByPath(root: Record<string | number, unknown>, path: string, value: unknown): void {
  const tokens = parsePath(path);
  if (tokens.length === 0) return;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let cursor: any = root;
  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i];
    const nextTok = tokens[i + 1];
    if (cursor[tok] == null || typeof cursor[tok] !== "object") {
      cursor[tok] = typeof nextTok === "number" ? [] : {};
    }
    cursor = cursor[tok];
  }
  cursor[tokens[tokens.length - 1]] = value;
}

/** Read a value at a dot-path, or undefined if any segment is missing. */
export function getByPath(root: Record<string | number, unknown>, path: string): unknown {
  const tokens = parsePath(path);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let cursor: any = root;
  for (const tok of tokens) {
    if (cursor == null || typeof cursor !== "object") return undefined;
    cursor = cursor[tok];
  }
  return cursor;
}
