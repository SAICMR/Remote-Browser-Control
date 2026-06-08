# Troubleshooting

## "Failed to fetch" in the UI

The frontend can't reach the backend. Fix:
1. Make sure backend is running: `cd backend && npm start`
2. Check it's on port 3001: open http://localhost:3001/health
3. CORS: the backend has `cors()` enabled for all origins — should be fine locally

## "Internal Server Error" on Start

Check the backend terminal output. Common causes:

### Docker not running
```
Error: connect ENOENT /var/run/docker.sock
```
→ Start Docker Desktop and wait for it to fully load.

### Port already in use
```
Error: bind: address already in use :::5900
```
→ The backend now auto-finds free ports, but if you have another VNC server running on 5900, 
   it will pick a different port. Check the log panel in the UI for the actual ports used.

### Old container stuck
```
Error: Conflict. The container name "/remote-browser-..." is already in use
```
→ Run: `docker rm -f $(docker ps -aq --filter name=remote-browser)` then retry.

### Image build failed
The first run builds the Docker image (~2 min). If it fails:
```bash
cd docker
docker build -t remote-browser-chromium .
```
Check for network errors — the build needs to `apt-get install` packages.

## VNC iframe shows blank / won't load

1. Switch to **Screenshot** mode in the sidebar to verify the browser IS running
2. Check that port 6080 is accessible: open http://localhost:6080/vnc.html directly
3. If that page loads but iframe doesn't, it may be a browser security policy blocking 
   iframe loads from localhost. Use Chrome (not Safari) for best results.

## Navigate button does nothing

`xdotool` runs inside the container. If Chromium isn't focused it may not work.
Try clicking inside the VNC viewer first, then using the Navigate bar.

## "scrot: command not found" in screenshot mode

The updated Dockerfile includes `scrot`. If you built the image before this fix:
```bash
docker rmi remote-browser-chromium
```
Then restart — it will rebuild with scrot included.

## Completely reset everything

```bash
# Stop all remote-browser containers
docker rm -f $(docker ps -aq --filter name=remote-browser) 2>/dev/null

# Delete the image (forces rebuild)  
docker rmi remote-browser-chromium 2>/dev/null

# Restart backend
cd backend && npm start
```
