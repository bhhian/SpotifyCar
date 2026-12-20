# Car player

A simplified, big-button Spotify web UI for driving. There are no videos, and it keeps the screen awake.

## Set up (one time)
1. Go to https://developer.spotify.com/dashboard and create an app. Select "Web API" and "Web Playback SDK".
2. Add this redirect URI exactly: `http://127.0.0.1:8888/`
3. Copy the app's client ID.

## Run
```
python3 server.py
```
Open http://127.0.0.1:8888/, paste the client ID and tap **Log in with Spotify**.

## Notes
- Playing audio in the browser requires Spotify Premium. Without Premium, you can still control another device that's playing.
- To use it on a phone or car tablet, host the folder over HTTPS (for example GitHub Pages or Netlify). Add that URL as a second redirect URI in the dashboard.
- New Spotify apps start in development mode. Add your own account under User Management in the dashboard.

## Spotify design guidelines
The UI follows https://developer.spotify.com/documentation/design:
- Official white full logo (never smaller than 70 px, with an exclusion zone) on every screen that shows Spotify content, plus an OPEN SPOTIFY link back to Spotify.
- Artwork is never cropped, overlaid or covered. Corners are 4 px on small and medium screens and 8 px on large ones. Metadata is shown as provided, and tapping the title shows the full text.
- The playing view background uses a colour taken from the artwork, falling back to #191414.
- Controls that Spotify Free restricts are disabled. Tapping one shows the Premium upgrade message. The progress bar is information only.
- Podcast episodes get ±15 second seek buttons.
- Like uses Spotify's + icon and saves to the Spotify library only, with the "Added to/Removed from Liked Songs" messages.
- Spotify Free users get shuffle play and a content summary, not track picking.
- Lists are capped at 20 items and end with an OPEN SPOTIFY link.
- The explicit content badge (required in South Korea only) is not implemented.
