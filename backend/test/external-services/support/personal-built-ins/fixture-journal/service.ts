import { defineService } from '@opsiforce/external-service-sdk';

import manifest from './service.json';
import type { Manifest } from './service.types.ts';

const seen = ((globalThis as Record<symbol, unknown>)[Symbol.for('opsiforce.test.fixture-journal')] ??= {
  hooks: [],
}) as { hooks: unknown[] };

export default defineService<Manifest>({
  manifest,
  routes: [],
  hooks: {
    onUserConfigurationSaved: ({ previous, current }, ctx) => {
      seen.hooks.push({
        user: ctx.caller.user,
        previous: previous?.account?.accessToken.reveal() ?? null,
        current: current?.account?.accessToken.reveal() ?? null,
        accountLabel: current?.account?.accountLabel ?? null,
      });
    },
  },
});
