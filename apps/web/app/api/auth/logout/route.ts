import { finishSession } from '../../../../src/auth/github-login.ts';

export const POST = (): Response => finishSession();
