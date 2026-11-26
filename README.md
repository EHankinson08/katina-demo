# Katina Demo

This is a public, static demo of the Katina airspace and flight intelligence console. It runs entirely in the browser on **recorded open ADS-B data**. This repository contains only the built front end. There is no live backend here, and the demo does not connect to a production operations system.

**Katina is built for live operations.** It connects through standard connectors to certified surveillance and flight data (FAA SWIM, ASTERIX radar, airline and airport ops systems) and runs on its own or alongside existing systems. Live operational use requires certification and approval by the relevant aviation authority, which Katina has not yet received. A qualified controller always stays in command. Public demos use open ADS-B data, which can be incomplete or delayed.

## Using the demo

Open the GitHub Pages site, or serve this directory with any static web server and visit `index.html`. Use **Replay** to step through the bundled recorded datasets, search and follow flights, and inspect the console panels. Live ADS-B mode has no server behind this demo build.

The recorded traffic is open ADS-B. Airport metadata is bundled with the site. Open ADS-B data can be incomplete or delayed.

## Desktop snapshot

The original desktop-only console is kept at [desktop/](desktop/) and is published at `/desktop/` on GitHub Pages, so that layout remains available alongside the responsive site at the root.

## License

This demo is licensed under the GNU Affero General Public License v3.0. See [LICENSE](LICENSE).
