# CatchFix SDK for Next.js

Rules: [`specs/011-sdk-js.md`](../../specs/011-sdk-js.md).

```ts
// lib/error-reporter.ts
import { createErrorReporter } from '@catchfix/sdk-js/server';

export const reporter = createErrorReporter({
  endpoint: process.env.CATCHFIX_ENDPOINT,
  apiKey: process.env.CATCHFIX_API_KEY,
  commit: process.env.VERCEL_GIT_COMMIT_SHA,
  environment: process.env.VERCEL_ENV,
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
