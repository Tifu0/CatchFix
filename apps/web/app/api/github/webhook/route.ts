import { after } from 'next/server';
import { handleGitHubWebhook } from '../../../../src/github-webhook.ts';
import { closePullRequest, inBackground, receiveResult } from '../../../../src/services.ts';

/** Copying a repository for the first time takes a while. */
export const maxDuration = 300;

export const POST = (request: Request): Promise<Response> =>
  handleGitHubWebhook(request, {
    secret: process.env['GITHUB_WEBHOOK_SECRET'],
    mirror: process.env['MIRROR_REPOSITORY'],
    later: (task) => after(() => inBackground(task)),
    onSessionResult: receiveResult,
    onPullRequestClosed: closePullRequest,
  });
