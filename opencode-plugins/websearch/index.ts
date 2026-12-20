import type { Plugin } from '@opencode/plugin';

import { WEBSEARCH_PLUGIN_ID, registerWebSearch } from './search.ts';

export default {
  id: WEBSEARCH_PLUGIN_ID,
  setup: (ctx) =>
    registerWebSearch({
      env: process.env,
      transform: (callback) => ctx.websearch.transform(callback),
    }),
} satisfies Plugin.Plugin;
