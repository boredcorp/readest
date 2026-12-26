import { NextRequest, NextResponse } from 'next/server';

const allowedOrigins = [
  'https://web.readest.com',
  'https://storybored.localhost',
  'https://admin.storybored.localhost',
  'https://reader.storybored.localhost',
  'https://tauri.localhost',
  'http://tauri.localhost',
  'tauri://localhost',
];

const corsOptions = {
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Max-Age': '86400',
};

// These inherited integrations are outside StoryBored's Reader beta.
const disabledApiFamilies = [
  '/api/ai',
  '/api/apple',
  '/api/deepl',
  '/api/google',
  '/api/hardcover',
  '/api/kosync',
  '/api/metadata',
  '/api/opds',
  '/api/tts',
];

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (
    disabledApiFamilies.some((family) => pathname === family || pathname.startsWith(`${family}/`))
  ) {
    return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const isApi = pathname.startsWith('/api/');

  if (isApi) {
    const origin = request.headers.get('origin') ?? '';
    const isAllowedOrigin = allowedOrigins.includes(origin);

    if (request.method === 'OPTIONS') {
      const preflightHeaders = new Headers({
        ...corsOptions,
        ...(isAllowedOrigin && { 'Access-Control-Allow-Origin': origin }),
      });

      return new NextResponse(null, {
        status: 200,
        headers: preflightHeaders,
      });
    }

    const response = NextResponse.next();

    if (isAllowedOrigin) {
      response.headers.set('Access-Control-Allow-Origin', origin);
    }

    Object.entries(corsOptions).forEach(([key, value]) => {
      response.headers.set(key, value);
    });

    return response;
  }

  // Turso's WASM worker pool requires a cross-origin-isolated document.
  const response = NextResponse.next();
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  response.headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json).*)'],
};
