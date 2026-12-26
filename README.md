# Brain Brawls: deploy to Netlify

This folder is a complete Netlify project:

- `index.html`: the game
- `netlify/functions/scores.mjs`: the leaderboard function (served at `/api/scores`)
- `package.json`: installs `@netlify/blobs`, the Netlify storage the leaderboard uses
- `netlify.toml`: tells Netlify where the site and the function are

Make it a **new Netlify project**, separate from angellensdms.com.

## Important: drag-and-drop won't work

Netlify Drop (dragging a folder onto the dashboard) uploads files but doesn't build functions, so the leaderboard would stay off. Use one of these two ways instead.

### Option A: Netlify CLI (no GitHub needed)

1. Install Node.js 18 or newer from nodejs.org.
2. Open a terminal in this folder and run:

   ```
   npm install
   npm install -g netlify-cli
   netlify login
   netlify deploy --prod
   ```

   When it asks, choose "Create & configure a new project", pick your team and type a project name (for example brainbrawl-trivia).

3. Later updates: run `netlify deploy --prod` again.

### Option B: GitHub (deploys automatically on every push)

1. Put this folder in a new GitHub repository.
2. In Netlify: Add new project → Import an existing project → pick the repo.
3. Leave the build settings blank (`netlify.toml` covers them) and deploy.

## Checking it works

- Open `https://YOUR-SITE.netlify.app/api/scores`. You should see JSON like `{"week":"2026-W50","players":0,...}`.
- Play one match, then open the Leaderboard tab. Your name should be there.

## How it works

- Each device gets a hidden player ID. Before their first match, players claim a name. They can change it later on the Profile page.
- Names are one of a kind. "Mike", "mike", "M i k e" and "Mike!" all count as the same name, so once one player has it, nobody else can. Changing your name frees the old one. "Guest", "Admin" and a few others are blocked.
- After every match the game sends the score. The server works out the XP itself (score, plus 50 for a win or 20 for a draw).
- The server rejects scores over 160, matches finished less than 15 seconds apart, and more than 40 matches per device per hour.
- Weekly scores reset every Monday (UTC). All-time scores never reset.

## Known limits (fixed later by accounts)

- A name belongs to the device that claimed it. Clearing browser data loses the name, and it stays taken.
- Clearing browser data or switching phones starts a new player.
- There's no profanity filter on names yet.

## Live lobbies
`netlify/functions/lobby.mjs` (served at `/api/lobby`) runs live head-to-head lobbies: create, list, join by code or `?join=CODE` link, and server-timed rounds. It stores lobbies in a Netlify Blobs store called `lobbies`. No extra setup needed.

## Questions
Questions live in `q/<subject>.json`, one file per subject, and load the first time a player opens or plays that subject. The topic list and question counts are at the top of the script in `index.html` (`const TOPICS`). Upload the whole `q` folder along with `index.html` whenever questions change.
