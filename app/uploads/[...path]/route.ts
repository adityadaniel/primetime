import type { NextRequest } from 'next/server';
import { config as appConfig } from '@/lib/config';
import { uploadFileResponse } from '@/lib/serve-upload';

// Uploads are written at runtime, so never cache or prerender this route.
export const dynamic = 'force-dynamic';

// Serves runtime uploads to requests that go through the Next.js router. The
// main case is the `next/image` optimizer: its in-process fetch of
// `/uploads/...` skips the `/uploads/*` intercept in `server.ts`. See
// `uploadFileResponse` in lib/serve-upload.ts.
export function GET(req: NextRequest) {
  return uploadFileResponse(appConfig.uploadDir, req.nextUrl.pathname, 'GET');
}

export function HEAD(req: NextRequest) {
  return uploadFileResponse(appConfig.uploadDir, req.nextUrl.pathname, 'HEAD');
}
