import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { formatAppError, installGlobalErrorHandlers } from './lib/errorReporter';
import { I18nProvider, translate } from './lib/i18n';
import './index.css';

installGlobalErrorHandlers();

interface ErrorBoundaryState {
  hasError: boolean;
  errorSummary: string;
  errorDetail: string;
  copied: boolean;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorSummary: '',
    errorDetail: '',
    copied: false,
  };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    const formatted = formatAppError(error);
    return {
      hasError: true,
      errorSummary: formatted.summary,
      errorDetail: formatted.detail,
      copied: false,
    };
  }

  componentDidCatch(error: unknown) {
    console.error('Coloring app error:', error);
  }

  handleCopyDetails = () => {
    const text = this.state.errorDetail || this.state.errorSummary;
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        this.setState({ copied: true });
      })
      .catch(() => {
        // Ignore clipboard errors on restricted mobile contexts
      });
  };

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
          <h1 style={{ margin: 0, fontSize: '1.25rem' }}>{translate('errorBoundary.title')}</h1>
          <p style={{ margin: 0, color: 'var(--ink-muted, #636366)', maxWidth: '340px' }}>
            {translate('errorBoundary.body')}
          </p>
          {this.state.errorSummary && (
            <pre
              style={{
                margin: 0,
                padding: '10px 12px',
                maxWidth: 'min(92vw, 420px)',
                borderRadius: '10px',
                background: 'rgba(153, 27, 27, 0.1)',
                color: '#991b1b',
                fontSize: '0.76rem',
                lineHeight: 1.4,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                textAlign: 'left',
              }}
            >
              {this.state.errorSummary}
            </pre>
          )}
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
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
              {translate('errorBoundary.reload')}
            </button>
            {this.state.errorDetail && (
              <button
                type="button"
                onClick={this.handleCopyDetails}
                style={{
                  height: '40px',
                  padding: '0 16px',
                  borderRadius: '999px',
                  border: '1px solid var(--border, rgba(0, 0, 0, 0.16))',
                  background: 'transparent',
                  color: 'var(--ink, #1c1c1e)',
                  fontSize: '0.86rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {this.state.copied
                  ? translate('common.copied')
                  : translate('errorBoundary.copyError')}
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <I18nProvider>
        <App />
      </I18nProvider>
    </AppErrorBoundary>
  </React.StrictMode>,
);
