# Lasha Night

**A real-time multiplayer card game for friends, played on a 3D table right in the browser.**

### ▶ Play it live: **[lashagames.onrender.com](https://lashagames.onrender.com)**

Create a room, send the 4-letter code or invite link to your friends, and play on any device: phone, tablet or computer. No sign-up and no install.

> The live site runs on Render's free tier, so the first visit after a quiet spell can take up to a minute while the server wakes up.

---

## Highlights

- **Real-time multiplayer for 2–10 players.** Rooms with short join codes and shareable invite links, built on WebSockets (Socket.IO).
- **Drop-in reconnection.** Reload the page or lose your connection mid-game and you rejoin your seat with your hand intact.
- **Server-authoritative rules.** The server owns the deck and every hand. Each player only receives their own cards, so nobody can peek or cheat from the browser.
- **3D table in Three.js.** Cards fly, flip and land on a glowing crimson table with faceted ruby lighting, reflections and rings of light. Action cards rise off the pile as holograms.
- **House rules that make it fun:**
  - **Stacking:** answer a +2 with a +2 (or a +4 with a +4) and pass the growing total on.
  - **7 swaps** your hand with a player you choose. **0 rotates** every hand one seat along.
  - **Jump-In:** play an identical card out of turn to steal the turn.
  - Your last-card call happens automatically, and anyone can catch a player who skips it.
- **Paced for fairness.** The server waits for each card's animation to finish before it accepts the next move, so fast players can't pile moves on top of each other.
- **Feels good on mobile.** Touch-friendly controls, landscape fullscreen, haptic feedback, sound effects and quick emoji reactions.

## Tech stack

| Layer | What it uses |
| --- | --- |
| Server | Node.js, Express, Socket.IO |
| Game logic | Plain JavaScript (ES modules), no framework, fully unit tested |
| Client | One HTML file: vanilla JavaScript, Canvas 2D and Three.js |
| Tests | Node's built-in test runner (`node --test`) |
| Hosting | Render |

## How it works

```
server/game.js     Pure game rules: deck, turns, stacking, swaps, Jump-In, pacing.
                   No networking, so every rule can be tested on its own.
server/index.js    Rooms, players and Socket.IO events. Sends each player a
                   private view of the game after every move.
public/index.html  The whole client: lobby, 3D table, animations, sound.
```

Each move is a socket event (`play`, `draw`, `color`, `swap`, …). The server checks it against the rules, updates the game and broadcasts a fresh view to every player. The client only animates what changed between two views, so every player sees the same game.

## Run it locally

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start        # http://localhost:3000
npm test         # run the game-rule tests
```

To play on the same Wi-Fi, open `http://<your-computer-ip>:3000` on each device. One player creates a room and the others join with its code.

## Sign-in and leaderboard

Players can sign in with Discord or Google. Every finished game counts for each signed-in player, and the winner gets a win on the leaderboard. A sign-in button appears only when its keys are set as environment variables:

| Variable | What it is |
| --- | --- |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | From an app at discord.com/developers. Add the redirect `https://<your-site>/auth/discord/callback`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From an OAuth client (Web application) in Google Cloud Console. Add the redirect `https://<your-site>/auth/google/callback`. |
| `SESSION_SECRET` | Any long random string. It keeps players signed in across restarts. |
| `PUBLIC_URL` | Optional, e.g. `https://lashagames.onrender.com`. Used to build the redirect addresses. |
| `DATABASE_URL` | Optional Postgres connection string. Without it, wins are saved to `server/data/leaderboard.json`. That's fine locally, but hosts like Render wipe that file on every deploy. |

## Credits

- Sound effects: [Casino Audio by Kenney](https://kenney.nl), CC0 licence.
- 3D rendering: [Three.js](https://threejs.org).

---

Built by **Lasha Zhizhiashvili**.
