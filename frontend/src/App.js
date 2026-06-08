import React, { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';

const API = 'http://localhost:3001';

function StatusBadge({ status }) {
  const cfg = {
    idle:     { color: '#64748b', dot: '#94a3b8', label: 'Idle' },
    starting: { color: '#f59e0b', dot: '#fbbf24', label: 'Starting…' },
    running:  { color: '#10b981', dot: '#34d399', label: 'Live' },
    stopping: { color: '#f97316', dot: '#fb923c', label: 'Stopping…' },
    error:    { color: '#ef4444', dot: '#f87171', label: 'Error' },
  }[status] || { color: '#64748b', dot: '#94a3b8', label: status };

  return (
    <span className="status-badge" style={{ color: cfg.color, borderColor: cfg.color + '40', background: cfg.color + '12' }}>
      <span className="status-dot" style={{ background: cfg.dot, boxShadow: status === 'running' ? `0 0 6px ${cfg.dot}` : 'none' }} />
      {cfg.label}
    </span>
  );
}

function VncFrame({ wsPort }) {
  const [loaded, setLoaded] = useState(false);
  const src = `http://localhost:${wsPort}/vnc.html?autoconnect=1&reconnect=1&password=&resize=scale`;
  return (
    <div className="vnc-frame-wrap">
      {!loaded && (
        <div className="vnc-loading">
          <span className="spin large">⟳</span>
          <p>Connecting to browser stream…</p>
          <small>Opening noVNC on port {wsPort}</small>
        </div>
      )}
      <iframe
        src={src}
        title="Remote Browser"
        className="vnc-frame"
        style={{ opacity: loaded ? 1 : 0 }}
        onLoad={() => setLoaded(true)}
        allow="clipboard-read; clipboard-write"
      />
    </div>
  );
}

function ScreenshotViewer({ active }) {
  const [src, setSrc] = useState(null);
  const [err, setErr] = useState(false);
  const timerRef = useRef(null);

  const poll = useCallback(async () => {
    try {
      const r = await fetch(`${API}/api/browser/screenshot?t=${Date.now()}`);
      if (!r.ok) throw new Error();
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      setSrc(prev => { if (prev) URL.revokeObjectURL(prev); return url; });
      setErr(false);
    } catch { setErr(true); }
  }, []);

  useEffect(() => {
    if (!active) { setSrc(null); setErr(false); clearInterval(timerRef.current); return; }
    poll();
    timerRef.current = setInterval(poll, 600);
    return () => clearInterval(timerRef.current);
  }, [active, poll]);

  if (err && !src) return (
    <div className="vnc-loading">
      <span style={{ fontSize: 28 }}>📷</span>
      <p>Screenshot not ready yet…</p>
      <small>Container may still be starting</small>
    </div>
  );
  if (!src) return <div className="vnc-loading"><span className="spin large">⟳</span></div>;
  return <img src={src} alt="browser" className="screenshot-img" />;
}

// ── Docker status banner ──────────────────────────────────────────────────────
function DockerBanner({ dockerStatus }) {
  if (!dockerStatus || dockerStatus.ok) return null;
  return (
    <div className="docker-banner">
      <span className="docker-banner-icon">🐳</span>
      <div>
        <div className="docker-banner-title">Docker not reachable</div>
        <div className="docker-banner-msg">{dockerStatus.hint}</div>
        {dockerStatus.error && (
          <div className="docker-banner-err">{dockerStatus.error}</div>
        )}
      </div>
    </div>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────
export default function App() {
  const [status, setStatus]           = useState('idle');
  const [containerInfo, setContainerInfo] = useState(null);
  const [urlInput, setUrlInput]       = useState('https://www.google.com');
  const [log, setLog]                 = useState([]);
  const [viewMode, setViewMode]       = useState('vnc');
  const [dockerStatus, setDockerStatus] = useState(null); // null = unchecked

  const addLog = useCallback((msg, type = 'info') => {
    setLog(prev => [...prev.slice(-49), { msg, type, time: new Date().toLocaleTimeString() }]);
  }, []);

  const parseJsonResponse = useCallback(async (response) => {
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (err) {
      const e = new Error(`Invalid JSON response: ${text}`);
      e.responseText = text;
      e.status = response.status;
      throw e;
    }
  }, []);

  // Check Docker + container status on mount and every 5s
  useEffect(() => {
    let mounted = true;
    const check = async () => {
      if (!mounted) return;
      try {
        // Check Docker health
        const hr = await fetch(`${API}/health`);
        if (hr.ok) {
          const hd = await parseJsonResponse(hr);
          if (mounted) setDockerStatus(hd?.docker || { ok: false, hint: 'Invalid health response', error: 'No docker status' });
        }
      } catch {
        // Backend itself unreachable
        if (mounted) setDockerStatus({ ok: false, hint: 'Backend not running. Run: cd backend && npm start', error: 'fetch failed' });
      }

      try {
        const r = await fetch(`${API}/api/browser/status`);
        if (!r.ok || !mounted) return;
        const d = await parseJsonResponse(r);
        if (!d) return;
        setStatus(prev => {
          if (prev === 'starting' || prev === 'stopping') return prev;
          if (d.running) { setContainerInfo(d); return 'running'; }
          if (!d.running && prev === 'running') { setContainerInfo(null); return 'idle'; }
          return prev;
        });
      } catch {}
    };

    check();
    const id = setInterval(check, 5000);
    return () => { mounted = false; clearInterval(id); };
  }, []);

  const handleStart = async () => {
    setStatus('starting');
    addLog('Requesting Docker container…');
    try {
      const r = await fetch(`${API}/api/browser/start`, { method: 'POST' });
      const d = await parseJsonResponse(r);

      if (!r.ok) {
        const msg = d?.error || d?.message || `HTTP ${r.status}`;
        addLog(msg, 'error');
        setDockerStatus(prev => ({
          ...prev,
          ok: false,
          hint: msg,
        }));
        setStatus('error');
        setTimeout(() => setStatus('idle'), 5000);
        return;
      }

      if (!d?.success) {
        const msg = d?.error || 'Unknown error';
        addLog(msg, 'error');
        setStatus('error');
        setTimeout(() => setStatus('idle'), 5000);
        return;
      }

      setContainerInfo(d);
      setStatus('running');
      addLog(`Container ${d.containerId} started`, 'success');
      addLog(`VNC :${d.vncPort}  |  WS :${d.wsPort}`, 'success');
    } catch (err) {
      addLog(`Fetch error: ${err.message}`, 'error');
      setStatus('error');
      setTimeout(() => setStatus('idle'), 5000);
    }
  };

  const handleStop = async () => {
    setStatus('stopping');
    addLog('Stopping container…');
    try { await fetch(`${API}/api/browser/stop`, { method: 'POST' }); } catch {}
    setContainerInfo(null);
    setStatus('idle');
    addLog('Stopped.', 'info');
  };

  const handleNavigate = async (e) => {
    if (e?.preventDefault) e.preventDefault();
    if (!containerInfo || !urlInput.trim()) return;
    addLog(`→ ${urlInput.trim()}`);
    try {
      const r = await fetch(`${API}/api/browser/navigate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: urlInput.trim() }),
      });
      const d = await parseJsonResponse(r);
      if (!r.ok) {
        addLog(`Nav error: ${d?.error || `HTTP ${r.status}`}`, 'error');
        return;
      }
      if (!d?.success) {
        addLog(`Nav error: ${d?.error || 'Unknown error'}`, 'error');
        return;
      }
      addLog('Navigate sent.', 'success');
    } catch (err) {
      addLog(`Nav error: ${err.message}`, 'error');
    }
  };

  const isRunning = status === 'running';
  const isBusy    = status === 'starting' || status === 'stopping';
  const dockerOk  = dockerStatus?.ok !== false;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-icon">⬡</span>
          <div>
            <div className="brand-name">RemoteBrowser</div>
            <div className="brand-sub">BLD Assignment</div>
          </div>
        </div>

        {/* Docker status indicator */}
        <div className={`docker-indicator ${dockerOk ? 'ok' : 'fail'}`}>
          <span className="docker-dot" />
          <span>{dockerOk ? 'Docker connected' : 'Docker unreachable'}</span>
        </div>

        <div className="section-label">Container</div>
        <div className="control-card">
          <StatusBadge status={status} />
          {containerInfo && (
            <div className="meta-grid">
              <span className="meta-key">ID</span>  <span className="meta-val mono">{containerInfo.containerId}</span>
              <span className="meta-key">VNC</span> <span className="meta-val mono">:{containerInfo.vncPort}</span>
              <span className="meta-key">WS</span>  <span className="meta-val mono">:{containerInfo.wsPort}</span>
            </div>
          )}
          <div className="btn-row">
            {!isRunning ? (
              <button className="btn btn-start" onClick={handleStart} disabled={isBusy}>
                {status === 'starting' ? <><span className="spin">⟳</span> Starting…</> : '▶ Start Browser'}
              </button>
            ) : (
              <button className="btn btn-stop" onClick={handleStop} disabled={isBusy}>
                {status === 'stopping' ? <><span className="spin">⟳</span> Stopping…</> : '■ Stop'}
              </button>
            )}
          </div>
        </div>

        {isRunning && (
          <>
            <div className="section-label">Navigate</div>
            <div className="nav-form">
              <input
                className="url-input"
                value={urlInput}
                onChange={e => setUrlInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleNavigate()}
                placeholder="https://…"
              />
              <button className="btn btn-go" onClick={handleNavigate}>Go →</button>
            </div>

            <div className="section-label">View Mode</div>
            <div className="mode-toggle">
              <button className={`mode-btn ${viewMode === 'vnc' ? 'active' : ''}`} onClick={() => setViewMode('vnc')}>noVNC</button>
              <button className={`mode-btn ${viewMode === 'screenshot' ? 'active' : ''}`} onClick={() => setViewMode('screenshot')}>Screenshot</button>
            </div>
          </>
        )}

        <div className="section-label">Stack</div>
        <div className="arch-card">
          <div className="arch-row"><span className="arch-tag ui">UI</span> React + noVNC iframe</div>
          <div className="arch-arrow">↕ WebSocket :{containerInfo?.wsPort || 6080}</div>
          <div className="arch-row"><span className="arch-tag api">API</span> Node.js + Dockerode</div>
          <div className="arch-arrow">↕ docker.sock</div>
          <div className="arch-row"><span className="arch-tag docker">🐳</span> Chromium + x11vnc</div>
        </div>

        <div className="section-label">Log</div>
        <div className="log-panel">
          {log.length === 0 && <div className="log-empty">No events yet.</div>}
          {[...log].reverse().map((l, i) => (
            <div key={i} className={`log-line log-${l.type}`}>
              <span className="log-time">{l.time}</span>
              <span>{l.msg}</span>
            </div>
          ))}
        </div>
      </aside>

      <main className="viewer">
        {!isRunning ? (
          <div className="idle-screen">
            {/* Docker error banner */}
            <DockerBanner dockerStatus={dockerStatus} />

            <div className="idle-icon">⬡</div>
            <h2 className="idle-title">Remote Browser Control</h2>
            <p className="idle-desc">
              Spin up Chromium inside Docker and control it<br />
              from your browser — click, scroll, type in real time.
            </p>
            <button
              className="btn btn-start btn-lg"
              onClick={handleStart}
              disabled={isBusy}
            >
              {status === 'starting'
                ? <><span className="spin">⟳</span> Starting container…</>
                : status === 'error' ? '↺ Retry' : '▶ Start Browser'}
            </button>

            {!dockerOk && (
              <div className="setup-steps">
                <div className="setup-title">Quick fix checklist</div>
                <div className="setup-step"><span className="step-num">1</span> Open <b>Docker Desktop</b> and wait for the whale icon to stop animating</div>
                <div className="setup-step"><span className="step-num">2</span> In a terminal run: <code>docker ps</code> — should list containers, not error</div>
                <div className="setup-step"><span className="step-num">3</span> If using <b>Colima</b>: <code>colima start</code></div>
                <div className="setup-step"><span className="step-num">4</span> Click <b>Start Browser</b> again</div>
              </div>
            )}

            <div className="stack-pills">
              {['Docker', 'Node.js', 'React', 'noVNC', 'x11vnc', 'Xvfb', 'websockify'].map(t => (
                <span key={t} className="pill">{t}</span>
              ))}
            </div>
          </div>
        ) : (
          <div className="vnc-wrapper">
            <div className="vnc-topbar">
              <span className="vnc-url-display">
                {viewMode === 'vnc'
                  ? `http://localhost:${containerInfo?.wsPort}/vnc.html`
                  : 'Screenshot polling mode'}
              </span>
              <StatusBadge status="running" />
            </div>
            {viewMode === 'vnc'
              ? <VncFrame wsPort={containerInfo?.wsPort} />
              : <ScreenshotViewer active={isRunning} />}
          </div>
        )}
      </main>
    </div>
  );
}
