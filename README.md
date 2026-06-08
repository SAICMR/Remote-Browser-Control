# RemoteBrowser — BLD SDE Intern Assignment

A remote browser control system: spin up a Chromium browser inside Docker, stream it to your web UI in real-time, and control it with clicks, scrolls, and typing — all from your browser.

## Demo

```
[Your Browser UI]  ←──→  [Node.js Backend]  ←──→  [Docker: Chromium + x11vnc]
     noVNC                  Docker SDK               Xvfb virtual display
  WebSocket ──────────────────────────────────────── WebSocket (port 6080)
```

---

## Prerequisites

| Tool | Why |
|------|-----|
| Docker Desktop | Runs the Chromium container |
| Node.js ≥18 | Backend server |
| npm | Package manager |

Make sure Docker is running before you start.

---

## Setup & Run

### 1. Clone / open the project
```bash
cd remote-browser
```

### 2. Start the Backend
```bash
cd backend
npm install
npm start
```
The backend starts on `http://localhost:3001`.

### 3. Start the Frontend (new terminal)
```bash
cd frontend
npm install
npm start
```
The React UI opens at `http://localhost:3000`.

### 4. Use it
1. Open `http://localhost:3000`
2. Click **▶ Start Browser**
3. The backend:
   - Builds the Docker image (first run ~2 min)
   - Spawns a container with Chromium + Xvfb + x11vnc + websockify
4. The VNC stream appears in the UI via **noVNC** over WebSocket
5. Click, type, scroll inside the embedded browser
6. Use the **Navigate** input to jump to URLs
7. Click **■ Stop** to kill the container

---

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│                     Your Browser                         │
│                                                          │
│  ┌──────────────────────────────────────────────────┐   │
│  │           React UI  (port 3000)                  │   │
│  │                                                  │   │
│  │  ┌─────────────────────────────────────────┐    │   │
│  │  │  noVNC (WebSocket VNC client)           │    │   │
│  │  │  Renders Chromium screen in <canvas>    │    │   │
│  │  │  Sends mouse/keyboard events to VNC     │    │   │
│  │  └────────────────┬────────────────────────┘    │   │
│  └───────────────────│────────────────────────────-┘   │
└──────────────────────│──────────────────────────────────┘
                       │ WebSocket (ws://localhost:6080/websockify)
                       │
┌──────────────────────│──────────────────────────────────┐
│   Docker Container   │                                  │
│                      │                                  │
│  ┌───────────────────▼───────────────────────────────┐ │
│  │  websockify (port 6080)                           │ │
│  │  WebSocket ↔ TCP bridge                           │ │
│  └───────────────────┬───────────────────────────────┘ │
│                      │ TCP (VNC protocol)               │
│  ┌───────────────────▼───────────────────────────────┐ │
│  │  x11vnc (port 5900)                               │ │
│  │  Captures :99 display, serves VNC                 │ │
│  └───────────────────┬───────────────────────────────┘ │
│                      │ X11 display :99                  │
│  ┌───────────────────▼───────────────────────────────┐ │
│  │  Xvfb  — virtual framebuffer (1280×800)           │ │
│  │  Chromium running on this display                 │ │
│  └───────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────┘
         ▲
         │ Docker SDK (dockerode)
         │
┌────────┴────────────────────────────────────────────────┐
│  Node.js Backend (port 3001)                            │
│                                                         │
│  POST /api/browser/start    — create & start container  │
│  POST /api/browser/stop     — stop & remove container   │
│  GET  /api/browser/status   — check container state     │
│  POST /api/browser/navigate — xdotool URL navigation    │
└─────────────────────────────────────────────────────────┘
```

## Key Technologies

| Layer | Tech | Purpose |
|-------|------|---------|
| Container display | **Xvfb** | Virtual X11 framebuffer (headless display) |
| Browser | **Chromium** | Runs on the virtual display |
| Screen capture | **x11vnc** | Captures X11 display, exposes VNC |
| WS bridge | **websockify** | Converts VNC TCP → WebSocket |
| VNC client | **noVNC** | Renders VNC in browser `<canvas>` |
| Container mgmt | **Dockerode** | Node.js Docker SDK |
| Control | **xdotool** | Keyboard/mouse injection into X11 |
| Backend | **Express + WS** | REST API + WebSocket server |
| Frontend | **React** | UI |

## API Reference

### `POST /api/browser/start`
Builds the Docker image (if needed) and starts a container.

**Response:**
```json
{
  "success": true,
  "containerId": "abc123def456",
  "vncPort": 5900,
  "wsPort": 6080,
  "wsUrl": "ws://localhost:6080/websockify"
}
```

### `POST /api/browser/stop`
Stops and removes the running container.

### `GET /api/browser/status`
```json
{ "running": true, "containerId": "...", "vncPort": 5900, "wsPort": 6080 }
```

### `POST /api/browser/navigate`
```json
{ "url": "https://github.com" }
```
Uses `xdotool` inside the container to focus the address bar (Ctrl+L), type the URL, and press Enter.

---

## What's Working

- [x] Docker container lifecycle (start/stop/status)
- [x] Chromium running on virtual Xvfb display inside container
- [x] x11vnc streaming the display
- [x] websockify bridging VNC to WebSocket
- [x] noVNC in the React UI for real-time screen display
- [x] Mouse clicks, scrolling, keyboard input via VNC
- [x] URL navigation via xdotool
- [x] Auto Docker image build on first run
- [x] Container auto-removed on stop

## Known Limitations / Next Steps

- **Port conflicts**: If port 5900/6080 is in use, the container won't start. Future: dynamic port allocation.
- **One container at a time**: Could be extended to a pool of browsers.
- **No auth on VNC**: Fine for local use, would need a password for any exposed deployment.
- **Navigate UX**: Could be improved with a proper address bar that reflects the current URL (would need CDP/DevTools Protocol integration).
- **Multi-tab support**: Would require Chrome DevTools Protocol (CDP) rather than x11vnc.

---

## Project Structure

```
remote-browser/
├── docker/
│   ├── Dockerfile        # Ubuntu + Chromium + x11vnc + websockify
│   └── start.sh          # Starts Xvfb → Chromium → x11vnc → websockify
├── backend/
│   ├── package.json
│   └── index.js          # Express API + Docker container management
├── frontend/
│   ├── package.json
│   ├── public/index.html
│   └── src/
│       ├── index.js
│       ├── App.js        # React UI with noVNC integration
│       └── App.css       # Terminal/industrial aesthetic
└── README.md
```
