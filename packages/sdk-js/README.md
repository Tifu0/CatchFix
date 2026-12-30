# CatchFix SDK for Next.js

Rules: [`specs/011-sdk-js.md`](https://github.com/Tifu0/CatchFix/blob/main/specs/011-sdk-js.md).

Install the file that `pnpm pack:sdk` leaves in `packages/sdk-js/dist`, committed in the project that
uses it.

```ts
// lib/error-reporter.ts
import { createErrorReporter } from '@catchfix/sdk-js/server';

export const reporter = createErrorReporter({
  endpoint: process.env.CATCHFIX_ENDPOINT,
  apiKey: process.env.CATCHFIX_API_KEY,
  commit: process.env.VERCEL_GIT_COMMIT_SHA,
  environment: process.env.VERCEL_ENV,
  pages: JSON.parse(process.env.CATCHFIX_PAGES ?? '[]'),
  isAuthenticated: async (headers) => (await verifySession(headers)) !== null, // your own check
});

// instrumentation.ts
export const onRequestError = reporter.onRequestError;

// app/api/catchfix/route.ts
export const POST = reporter.handleBrowserReport;

// instrumentation-client.ts
import { startErrorReporting } from '@catchfix/sdk-js/browser';
startErrorReporting();

// Every error.tsx and global-error.tsx, inside useEffect
captureException(error);
```

To know on which page a browser error happened, list the routes in `next.config.ts`. Only the matching
route is sent, such as `/orders/[id]`, never the address.

```ts
import { readPages } from '@catchfix/sdk-js/pages';

env: { CATCHFIX_PAGES: JSON.stringify(readPages('app')) }, // or 'src/app'
```

To read minified errors, generate the source maps in `next.config.ts` and publish them after the
build with `next build && catchfix-source-maps`. It deletes the public maps.

```ts
productionBrowserSourceMaps: true,
experimental: { serverSourceMaps: true },
```
