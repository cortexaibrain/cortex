// Lock check. The secret (BRAIN_SECRET) is accepted two ways:
//   /mcp/<secret>                       for apps that can only take a URL (ChatGPT, Claude connectors)
//   /mcp + Authorization: Bearer <secret>  for apps that can send headers
// Both are compared in constant time, on SHA-256 digests so length is not leaked.

export const MIN_SECRET_LENGTH = 32;

const encoder = new TextEncoder();

const sha256 = async (s: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s)));

const constantTimeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
};

export const secretConfigured = (expected: string | undefined): expected is string =>
  typeof expected === "string" && expected.length >= MIN_SECRET_LENGTH;

/** True only if the server has a usable secret and `presented` equals it. */
export const secretMatches = async (presented: string | null, expected: string | undefined): Promise<boolean> => {
  if (!secretConfigured(expected) || presented === null || presented.length === 0) return false;
  const [a, b] = await Promise.all([sha256(presented), sha256(expected)]);
  return constantTimeEqual(a, b);
};

export const bearerFrom = (req: Request): string | null => {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return m?.[1] ?? null;
};

/** Secret from /mcp/<secret> (URL-decoded), or null if the path has another shape. */
export const pathSecretFrom = (pathname: string): string | null => {
  const m = /^\/mcp\/([^/]+)\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
};
