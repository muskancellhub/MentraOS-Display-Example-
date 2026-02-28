# MentraOS-Display-Example-App

### Install MentraOS on your phone

MentraOS install links: [mentra.glass/install](https://mentra.glass/install)

### (Easiest way to get started) Set up ngrok

1. `brew install ngrok`

2. Make an ngrok account

3. [Use ngrok to make a static address/URL](https://dashboard.ngrok.com/)

### Register your App with MentraOS

1. Navigate to [console.mentra.glass](https://console.mentra.glass/)

2. Click "Sign In", and log in with the same account you're using for MentraOS

3. Click "Create App"

4. Set a unique package name like `com.yourName.yourAppName`

5. For "Public URL", enter your Ngrok's static URL

6. In the edit app screen, add the microphone permission

### Get your App running!

1. [Install bun](https://bun.sh/docs/installation)

2. Create a new repo from this template using the `Use this template` dropdown in the upper right or the following command: `gh repo create --template Mentra-Community/MentraOS-Cloud-Example-App`

    ![Create repo from template](https://github.com/user-attachments/assets/c10e14e8-2dc5-4dfa-adac-dd334c1b73a5)

3. Clone your new repo locally: `git clone <your-repo-url>`

4. cd into your repo, then type `bun install`

5. Set up your environment variables:
   * Create a `.env` file in the root directory by copying the example: `cp .env.example .env`
   * Edit the `.env` file with your app details:
     ```
     PORT=8080
     PACKAGE_NAME=com.yourName.yourAppName
     MENTRAOS_API_KEY=your_api_key_from_console
     ```
   * Make sure the `PACKAGE_NAME` matches what you registered in the MentraOS Console
   * Get your `API_KEY` from the MentraOS Developer Console

6. Run your app with `bun run dev`

7. To expose your app to the internet (and thus MentraOS) with ngrok, run: `ngrok http --url=<YOUR_NGROK_URL_HERE> 8080`
    * `8080` is the port. It must match what is in the app config.


### Next Steps

Check out the full documentation at [docs.mentra.glass](https://docs.mentra.glass/core-concepts)

#### Subscribing to events

You can listen for transcriptions, translations, and other events within the onSession function.

## PlotTwist G1 Leaderboard HUD Bridge

This app now includes a WebSocket bridge so your game backend can push phase/points/rank updates directly to Even Realities G1 glasses.

### Frontend presentation demo

For presentation-only mode (no Mentra credentials required), run:

- `bun run demo`

Then open:

- `http://localhost:8080/demo/`

This page is a polished mock of the glasses HUD and includes:

- manual state controls (phase, timer, points, rank, leaderboard),
- toast/event flashes,
- auto-play storyline for demos,
- optional live bridge mode listening on `ws://localhost:8787`.

If you want the full app + bridge + demo on one server, run `bun run dev` instead.

### Bridge endpoint

- URL: `ws://<your-server-host>:8787`
- Env override: set `BRIDGE_PORT` in `.env` (default: `8787`)

### Event envelope

Send JSON messages in this shape:

```json
{
  "sessionId": "abc123",
  "playerId": "p42",
  "eventSeq": 901,
  "ts": "2026-02-28T12:34:56Z",
  "type": "status_update",
  "payload": {}
}
```

`sessionId` is preferred for exact routing. If omitted, `playerId` is used. If both are omitted, the update broadcasts to all active sessions.

### Supported event types

- `status_update`
- `score_update`
- `leaderboard_update`
- `toast`
- `connection_state`
- `heartbeat`

### Example: phase + timer + score/rank

```json
{
  "sessionId": "abc123",
  "type": "status_update",
  "payload": {
    "phase": "submit",
    "secondsRemaining": 18,
    "points": 120,
    "rank": 2,
    "leaderboard": [
      { "playerId": "p7", "name": "Sam", "score": 180, "rank": 1 },
      { "playerId": "p42", "name": "You", "score": 120, "rank": 2, "isSelf": true },
      { "playerId": "p5", "name": "Ari", "score": 100, "rank": 3 }
    ]
  }
}
```

### Example: round result toast

```json
{
  "sessionId": "abc123",
  "type": "toast",
  "payload": {
    "message": "+40 PTS",
    "durationMs": 2000
  }
}
```

### HUD behavior implemented

- Primary line: `PHASE • TIME` (or `OFFLINE`)
- Secondary line: points/rank or lobby/results/final text
- Tertiary line: toast, stale marker `SYNC...` after 5s inactivity, or top-3 leaderboard snapshot
- Countdown updates at 1Hz on device
- Toast auto-dismisses in 1.5-2.5s
