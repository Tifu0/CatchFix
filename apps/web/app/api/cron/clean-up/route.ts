import { handleCleanUp } from '../../../../src/clean-up-route.ts';
import { deleteExpiredEvents } from '../../../../src/services.ts';

export const maxDuration = 60;

export const GET = (request: Request): Promise<Response> =>
  handleCleanUp(request, { secret: process.env['CRON_SECRET'], cleanUp: deleteExpiredEvents });
