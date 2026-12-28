# The ChurnGrid app at HubSpot

HubSpot only lets an app of its own kind into an account. Each installation of ChurnGrid has one, made from this folder. It is written from HubSpot's public documentation and **has not been uploaded to a real account yet**. [docs/HUBSPOT.md](../docs/HUBSPOT.md) says what is still to be tried.

You need a HubSpot account that may make apps, and HubSpot's own command line tool, signed in to that account. [HubSpot's guide to the tool](https://developers.hubspot.com/docs/developer-tooling/local-development/hubspot-cli/project-commands) lists its commands.

1. In `src/app/app-hsmeta.json` and `src/app/workflow-actions/evaluate-hsmeta.json`, replace `https://churngrid.example` with the address where people open ChurnGrid. HubSpot has to reach that address from the internet to have a record scored.
2. In this folder, run `hs project upload`.
3. In HubSpot, go to Development, Projects, `churngrid`, choose the app, and open its Auth tab. Copy the client ID and the client secret.
4. The file says `private`, so only accounts on a list of yours can add the app. Put the accounts on that list in HubSpot.
5. Give the ID and the secret to ChurnGrid as `CHURNGRID_HUBSPOT_ID` and `CHURNGRID_HUBSPOT_SECRET`, two more of the settings that `infra/compose.yml` reads, and start it again.

Then an Owner or an Admin can open HubSpot in a workspace and press "Connect HubSpot".

The permissions in the file have to be the same as those that ChurnGrid asks for, or HubSpot refuses. A test compares them.
