import { upstream } from '@opsiforce/external-service-sdk';

import type { Manifest } from '../service.types.ts';

export const api = upstream<Manifest>({
  name: 'api',
  api: 'The upstream API and its version, as its docs name them',
  url: 'https://api.example.com',
  credentials: ({ userConfiguration }) => ({
    headers: { authorization: `Bearer ${userConfiguration?.apiToken.reveal() ?? ''}` },
  }),
});

// When the upstream signs people in with OAuth 2, the userForm holds an oauth field in place of apiToken,
// and the Service form holds the client it names (references/manifest.md, "Signing in at the provider"):
//
//   { "key": "account", "type": "oauth", "label": "Your account", "required": true,
//     "authorizeUrl": "authorizeUrl", "tokenUrl": "tokenUrl", "clientId": "clientId", "clientSecret": "clientSecret",
//     "scopes": ["read"], "accountLabel": { "pointer": "/email", "userinfoUrl": "userinfoUrl" } }
//
// Its value arrives with a current access token:
//
//   headers: { authorization: `Bearer ${userConfiguration?.account.accessToken.reveal() ?? ''}` },
