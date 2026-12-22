import { defineService } from '@opsiforce/external-service-sdk';

import manifest from './service.json';
import type { Manifest } from './service.types.ts';

const seen = ((globalThis as Record<symbol, unknown>)[Symbol.for('opsiforce.test.fixture-diary')] ??= {
  fail: false,
  hooks: [],
  calls: [],
}) as { fail: boolean; hooks: unknown[]; calls: unknown[] };

export default defineService<Manifest>({
  manifest,
  routes: [],
  options: {
    yourNotebooks: (draft, ctx) => {
      seen.calls.push({ user: ctx.user, form: draft.form, token: draft.values.apiToken });
      return [{ value: 'work', label: `Work notebook of ${ctx.user}` }];
    },
  },
  buttons: {
    testToken: (draft, ctx) => {
      const token = draft.values.apiToken as { reveal(): string } | undefined;
      seen.calls.push({ user: ctx.user, form: draft.form, token: token?.reveal() ?? null });
      return { message: token ? 'Your token works' : 'Type your token first', level: token ? 'success' : 'warning' };
    },
  },
  hooks: {
    onUserConfigurationSaved: ({ previous, current }, ctx) => {
      seen.hooks.push({
        caller: ctx.caller,
        previous: previous?.apiToken?.reveal() ?? null,
        current: current?.apiToken?.reveal() ?? null,
      });
      if (seen.fail) throw new Error('The diary refused the webhook.');
    },
  },
});
