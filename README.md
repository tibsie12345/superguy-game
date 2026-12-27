# SuperGuy

## Start the game server

Install Node.js 18 or newer, keep `server.js` and `skybolt-arena.html` in the same folder, then run:

```sh
npm start
```

Open `http://localhost:3000`. To let friends join over the internet, host this folder on a Node.js server with a public address, then share that address and the lobby code. For a public deployment, put the server behind HTTPS and keep `leaderboard.json` beside `server.js`; that file stores the scores.

Lobby codes are temporary and support up to four players. The leaderboard is saved on the server.

## Owner cheat

To enable the owner-only cheat, set `SUPERGUY_CHEAT_CODE` in the server's private environment settings. Do not put its value in the game HTML or a public repository. Enter the code in the lobby-code field to get 100 coins and unlock all heroes. Rex then has double damage, double jump, flight, and a superattack.

For a local Linux/macOS terminal, start the server with `SUPERGUY_CHEAT_CODE='your-private-code' npm start`. On a hosting provider, add the variable in its private environment-variable settings. Without it, the cheat remains disabled.

## Deploy on Render

The included `render.yaml` configures a free Node.js web service. Connect this repository to Render and deploy it as a Blueprint. Set `SUPERGUY_CHEAT_CODE` only in Render's private environment settings. The free service may sleep when idle, and its local leaderboard file can reset after a restart or redeploy.
