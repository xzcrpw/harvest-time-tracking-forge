# Harvest time tracking for Jira: Forge version

This is the Jira Cloud app [Harvester Real-Time Tracking](https://github.com/takethelead/jira-harvester-plugin) (Connect key `com.strategery.jira-harvest`) migrated from Atlassian Connect to Atlassian Forge. The original is open source under the MIT licence; this port keeps that licence and credits the original authors.

Atlassian ends support for Connect on 31 January 2027. This repository shows the migration of a typical "integration" app: a panel on the Jira issue that talks to a third-party SaaS with the user's own OAuth login.

## What changed

| Connect (before) | Forge (after) | Notes |
|---|---|---|
| `webPanels` at `atl.jira.view.issue.right.context` | `jira:issueContext` with the same key | The panel stays in the issue sidebar. |
| React 16 + AUI + jQuery page served from the vendor's host | UI Kit (`@forge/react`), rendered natively by Jira | No hosting, no iframe, Atlassian design out of the box. |
| Harvest OAuth **implicit grant** in a popup, token kept in a browser cookie (`AP.cookie`) | Forge **external auth provider** `harvest` (authorization code + refresh token) | Tokens are stored and refreshed by Atlassian, never reach the browser. |
| Browser calls `api.harvestapp.com` directly with the token (CORS) | Backend resolver calls Harvest through `asUser().withProvider('harvest')` | Harvest hosts declared as egress; account choice kept in Forge KVS per user. |
| `AP.request('/rest/api/2/issue/{id}/worklog')` | `requestJira(route\`/rest/api/3/issue/${id}/worklog\`)` as the user | API v2 to v3, worklog comment in ADF; `harvester` worklog property kept. |
| `AP.flag`, `AP.resize`, `AP.jira.refreshIssuePage` | UI Kit `SectionMessage`, automatic sizing | |
| Scopes `READ`, `WRITE` | `read:jira-work`, `write:jira-work`, `storage:app` | |
| `enableLicensing: true` | Same app key via `app.connect.key`; licensing carried by the Marketplace listing | Existing installs are replaced by the Forge version. |

Features kept: start and stop a Harvest timer linked to the issue (`external_reference`), log hours for a date, see your Harvest entries for the issue, optionally write the time to Jira as a worklog, choose between several Harvest accounts.

## Set up

1. In Harvest, create an OAuth2 application (Harvest ID > Developers) with redirect URL `https://id.atlassian.com/outboundAuth/finish`.
2. Put its client ID into `manifest.yml` (`providers.auth[0].clientId`).
3. Deploy and store the secret:

```bash
npm install
forge register                      # or keep the owner's app id
forge deploy
forge providers configure           # paste the Harvest client secret
forge install --product jira --site <your-site>.atlassian.net
```

## Tested

- Manifest validated with Atlassian's own validator (`@forge/manifest`): no errors.
- Frontend and backend bundle cleanly with the current Forge packages (`@forge/react` 12, `@forge/api` 8).

## Credits

Original app: Strategery / Dignify e-com ([jira-harvester-plugin](https://github.com/takethelead/jira-harvester-plugin), MIT). Forge migration: Vladyslav Soliannikov. Harvest is a trademark of its owner; this repository is not affiliated with Harvest or Atlassian.
