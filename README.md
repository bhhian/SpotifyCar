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
