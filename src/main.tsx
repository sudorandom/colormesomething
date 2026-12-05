import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Coloring app error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: '100dvh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '14px',
            padding: '24px',
            background: 'var(--desk-bg, #f4f3ef)',
            color: 'var(--ink, #1c1c1e)',
            fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif',
            textAlign: 'center',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '1.25rem' }}>Something went wrong</h1>
          <p style={{ margin: 0, color: 'var(--ink-muted, #636366)', maxWidth: '340px' }}>
            Your saved drawings are still safe on this device. Tap below to reload the canvas.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              height: '40px',
              padding: '0 20px',
              borderRadius: '999px',
              border: 'none',
              background: 'var(--ink, #1c1c1e)',
              color: 'var(--ink-on-solid, #ffffff)',
              fontSize: '0.92rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Reload Coloring
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
);
