# SuperGuy

The `site` folder contains the public single-player game. The online lobby and leaderboard are not included in this version.

GitHub Actions publishes the game to GitHub Pages whenever changes are pushed to `main`.

Open game pages check for a newer deployment every 30 seconds and load it automatically when the game is between levels. An already-open tab needs one refresh to load this update checker.
