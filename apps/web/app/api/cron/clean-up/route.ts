import { after } from 'next/server';
import { handleCleanUp } from '../../../../src/clean-up-route.ts';
import { deleteExpiredEvents, inBackground, launchAllRepairs } from '../../../../src/services.ts';

export const maxDuration = 300;

export const GET = (request: Request): Promise<Response> =>
  handleCleanUp(request, {
    secret: process.env['CRON_SECRET'],
    async cleanUp() {
      after(() => inBackground(launchAllRepairs));
      await deleteExpiredEvents();
    },
  });
