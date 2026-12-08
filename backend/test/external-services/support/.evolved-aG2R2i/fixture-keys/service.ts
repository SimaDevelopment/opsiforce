import { defineService } from '@opsiforce/external-service-sdk';

export default defineService({ manifest: {"sdk":2,"displayName":"Fixture Keys","description":"A pretend messaging service with numbers in a list, generated secrets and save hooks.","inbound":true,"serviceForm":[{"key":"apiToken","type":"secret","label":"API token","required":true},{"key":"signingSecret","type":"secret","label":"Signing secret","generate":{"bytes":32}},{"key":"channels","type":"list","label":"Channels","maxItems":3,"item":[{"key":"label","type":"text","label":"Label","required":true},{"key":"token","type":"secret","label":"Token","required":true},{"key":"webhookSecret","type":"secret","label":"Webhook secret","generate":{"bytes":16}},{"key":"inboxKey","type":"text","label":"Inbox key","generate":{"length":8,"alphabet":"digits","unique":true}}]}],"projectForm":[{"key":"channel","type":"select","label":"Channel","options":{"serviceConfiguration":"channels","labelKey":"label"},"required":true},{"key":"watched","type":"multiselect","label":"Watched channels","options":{"serviceConfiguration":"channels","labelKey":"label"}},{"key":"localPart","type":"text","label":"Address","generate":{"length":16,"alphabet":"lowercaseAlphanumeric","unique":true}},{"key":"rooms","type":"list","label":"Rooms","item":[{"key":"room","type":"select","label":"Room","required":true,"options":[{"value":"red","label":"Red room"},{"value":"blue","label":"Blue room"}]},{"key":"channel","type":"select","label":"Channel","options":{"serviceConfiguration":"channels","labelKey":"label"}}]},{"key":"greeting","type":"text","label":"Greeting"}],"events":{"message.received":{"title":"Message received","description":"A message arrived at the Project's address."}}}, routes: [],
  hooks: {
    onProjectConfigurationSaved: ({ previous, current }, ctx) => {
      globalThis[Symbol.for('opsiforce.test.fixture-keys.hooks')]?.set(`hooks/project/${ctx.caller.projectEnvironmentId}`, {
        previous: previous ?? null,
        currentChannel: current?.channel ?? null,
      });
    },
  }, });
