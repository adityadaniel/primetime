import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

/**
 * Static serving for uploaded media (question stills, etc.).
 *
 * Uploads are written under `config.uploadDir` at runtime. Next.js only serves
 * files that exist in `public/` when the server boots, so runtime-written
 * uploads 404 if left to the Next request handler. The custom server in
 * `server.ts` intercepts `/uploads/*` and streams from disk instead — these
 * pure helpers carry the URL parsing and path-traversal guard so they can be
 * unit-tested without booting the server.
 */

export const UPLOAD_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/**
 * Extract the path of an `/uploads/...` request relative to the upload root,
 * or null if the URL is not an uploads request. The returned value is still
 * untrusted — pass it through {@link resolveUploadFilePath} before touching the
 * filesystem.
 */
export function matchUploadsPath(url: string | undefined): string | null {
  if (!url) return null;
  const path = url.split('?')[0];
  if (!path.startsWith('/uploads/')) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(path.slice('/uploads/'.length));
  } catch {
    return null;
  }
  if (!rel || rel.includes('\0')) return null;
  return rel;
}

/**
 * Resolve a relative uploads path against `baseDir`, refusing anything that
 * escapes it (path traversal). Returns the absolute file path, or null if the
 * request tries to break out of the upload root. `normalize()` collapses `..`
 * segments so the prefix check is meaningful.
 */
export function resolveUploadFilePath(baseDir: string, relPath: string): string | null {
  const resolved = join(baseDir, normalize(relPath));
  const baseWithSep = baseDir.endsWith(sep) ? baseDir : baseDir + sep;
  if (resolved !== baseDir && !resolved.startsWith(baseWithSep)) {
    return null;
  }
  return resolved;
}

/** Content-Type for an uploaded file by extension; octet-stream when unknown. */
export function uploadContentType(filePath: string): string {
  return UPLOAD_CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * Build the HTTP response for an `/uploads/...` request path, read from
 * `baseDir`. Used by the App Router handler at `app/uploads/[...path]`.
 *
 * `server.ts` already serves `/uploads/*` for browser requests, but the
 * `next/image` optimizer fetches local sources with an in-process request that
 * skips the custom server. Without a Next route, that request falls through to
 * Next's boot-time `public/` listing, gets a 404 for any file uploaded after
 * the server started, and `/_next/image` fails with "isn't a valid image".
 */
export async function uploadFileResponse(
  baseDir: string,
  pathname: string,
  method: 'GET' | 'HEAD' = 'GET',
): Promise<Response> {
  const rel = matchUploadsPath(pathname);
  if (rel === null) return new Response('not found', { status: 404 });
  const resolved = resolveUploadFilePath(baseDir, rel);
  if (resolved === null) return new Response('forbidden', { status: 403 });
  try {
    const st = await stat(resolved);
    if (!st.isFile()) return new Response('not found', { status: 404 });
    const headers = {
      'Content-Type': uploadContentType(resolved),
      'Content-Length': String(st.size),
      'X-Content-Type-Options': 'nosniff',
      // Filenames are random and content is immutable once written.
      'Cache-Control': 'public, max-age=31536000, immutable',
    };
    if (method === 'HEAD') return new Response(null, { status: 200, headers });
    const body = await readFile(resolved);
    return new Response(new Uint8Array(body), { status: 200, headers });
  } catch {
    return new Response('not found', { status: 404 });
  }
}
