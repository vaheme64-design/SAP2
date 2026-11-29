import React from 'react';

export type FioriErrorBoundaryScope = 'app' | 'module' | 'widget';

export interface FioriErrorBoundaryProps {
  /** Isolation level: global application, individual module, or dashboard/secondary widget */
  scope?: FioriErrorBoundaryScope;
  /** Human-readable Persian label for the isolated area */
  moduleName?: string;
  /** When this key changes (e.g., route tab/sub-tab change), the boundary automatically resets */
  resetKey?: string | number;
  /** Optional callback triggered when the user clicks Retry */
  onRetry?: () => void;
  /** Optional callback triggered when the user chooses Return to Dashboard */
  onGoHome?: () => void;
  /** Optional diagnostic callback (never shown directly to end users) */
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
  children?: React.ReactNode;
}

interface FioriErrorBoundaryState {
  hasError: boolean;
  incidentCode: string;
  retryCounter: number;
}

function buildIncidentCode(): string {
  try {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    return `KPIMS-${hh}${mm}${ss}`;
  } catch {
    return 'KPIMS-ERR';
  }
}

/**
 * SAP Fiori Horizon Error Boundary
 *
 * Isolates rendering and lifecycle crashes at application, module, or widget level.
 * - Uses strictly self-contained markup/inline SVGs so fallback rendering cannot trigger recursive errors.
 * - Keeps raw stack traces and infrastructure details out of the operator UI while logging structured
 *   diagnostics via console.error for engineering investigation.
 */
export class FioriErrorBoundary extends React.Component<
  FioriErrorBoundaryProps,
  FioriErrorBoundaryState
> {
  constructor(props: FioriErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      incidentCode: '',
      retryCounter: 0,
    };
  }

  static getDerivedStateFromError(): Partial<FioriErrorBoundaryState> {
    return {
      hasError: true,
      incidentCode: buildIncidentCode(),
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    try {
      const scope = this.props.scope ?? 'module';
      const moduleName = this.props.moduleName ?? 'بخش نامشخص';
      console.error('[KPIMS ErrorBoundary]', {
        scope,
        moduleName,
        incidentCode: this.state.incidentCode || buildIncidentCode(),
        message: error?.message || String(error),
        error,
        componentStack: errorInfo?.componentStack,
      });
    } catch {
      // Never allow diagnostic logging itself to throw
    }

    if (typeof this.props.onError === 'function') {
      try {
        this.props.onError(error, errorInfo);
      } catch {
        // Guard against throwing observer callbacks
      }
    }
  }

  componentDidUpdate(prevProps: FioriErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({
        hasError: false,
        incidentCode: '',
      });
    }
  }

  private handleRetry = (): void => {
    this.setState(prev => ({
      hasError: false,
      incidentCode: '',
      retryCounter: prev.retryCounter + 1,
    }));

    if (typeof this.props.onRetry === 'function') {
      try {
        this.props.onRetry();
      } catch {
        // Keep recovery safe
      }
    }
  };

  private handleGoHome = (): void => {
    this.setState(prev => ({
      hasError: false,
      incidentCode: '',
      retryCounter: prev.retryCounter + 1,
    }));

    if (typeof this.props.onGoHome === 'function') {
      try {
        this.props.onGoHome();
        return;
      } catch {
        // Fallback to safe hash navigation
      }
    }

    if (typeof window !== 'undefined') {
      try {
        window.location.hash = '#/dashboard';
      } catch {
        // Ignore navigation errors in restricted contexts
      }
    }
  };

  private handleReloadPage = (): void => {
    if (typeof window !== 'undefined') {
      try {
        window.location.hash = '#/dashboard';
        window.location.reload();
      } catch {
        // Ignore reload failures
      }
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      if (this.state.retryCounter === 0) {
        return this.props.children;
      }
      return <React.Fragment key={this.state.retryCounter}>{this.props.children}</React.Fragment>;
    }

    const scope: FioriErrorBoundaryScope = this.props.scope ?? 'module';
    const areaLabel = this.props.moduleName || 'این بخش';
    const isWidget = scope === 'widget';
    const isApp = scope === 'app';

    const titleText = isApp
      ? 'خطای غیرمنتظره در بارگذاری سامانه KPIMS'
      : isWidget
      ? `خطا در نمایش ${areaLabel}`
      : `خطای غیرمنتظره در نمایش ${areaLabel}`;

    const descriptionText = isApp
      ? 'در پردازش رابط کاربری سامانه خطایی رخ داده است. اطلاعات ثبت‌شده شما در پایگاه داده محفوظ است. می‌توانید دوباره تلاش کنید یا به داشبورد اصلی بازگردید.'
      : isWidget
      ? 'در بارگذاری این پنل خطایی رخ داد. سایر بخش‌های داشبورد و سامانه بدون اختلال در دسترس هستند.'
      : 'در نمایش این ماژول خطایی رخ داده است. داده‌های عملیاتی شما محفوظ است و سایر بخش‌های سامانه از طریق منوی کناری در دسترس هستند.';

    const alertIcon = (
      <svg
        width={isWidget ? '18' : '22'}
        height={isWidget ? '18' : '22'}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="shrink-0"
      >
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    );

    const card = (
      <div
        role="alert"
        aria-live="assertive"
        dir="rtl"
        data-error-boundary-scope={scope}
        data-error-boundary-fallback="true"
        className={`bg-[var(--fiori-bg-surface,#ffffff)] border border-[var(--fiori-negative-border,#ff8888)] rounded-[var(--fiori-radius-md,8px)] shadow-sm text-right ${
          isWidget ? 'p-3.5' : isApp ? 'p-6 max-w-lg w-full' : 'p-5 max-w-2xl mx-auto my-6'
        }`}
      >
        <div className="flex items-start gap-3">
          <div
            className={`rounded-[var(--fiori-radius-sm,4px)] bg-[var(--fiori-negative-bg,#ffebeb)] text-[var(--fiori-negative,#bb0000)] border border-[var(--fiori-negative-border,#ff8888)] flex items-center justify-center shrink-0 ${
              isWidget ? 'w-8 h-8' : 'w-10 h-10'
            }`}
          >
            {alertIcon}
          </div>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                className={`font-semibold text-[var(--fiori-text-primary,#1d2d3e)] ${
                  isWidget ? 'text-xs' : 'text-sm'
                }`}
              >
                {titleText}
              </h2>
              {this.state.incidentCode && (
                <span
                  dir="ltr"
                  className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--fiori-bg-subtle,#f5f6f7)] text-[var(--fiori-text-secondary,#556b82)] border border-[var(--fiori-border-default,#d9dfe5)]"
                >
                  {this.state.incidentCode}
                </span>
              )}
            </div>

            <p
              className={`text-[var(--fiori-text-secondary,#556b82)] leading-relaxed ${
                isWidget ? 'text-[11px]' : 'text-xs'
              }`}
            >
              {descriptionText}
            </p>

            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={this.handleRetry}
                data-error-boundary-action="retry"
                className="sap-btn-emphasized px-3.5 py-1.5 text-xs font-semibold cursor-pointer inline-flex items-center gap-1.5"
              >
                <span>تلاش مجدد</span>
              </button>

              {!isWidget && (
                <button
                  type="button"
                  onClick={this.handleGoHome}
                  data-error-boundary-action="home"
                  className="sap-btn-standard px-3.5 py-1.5 text-xs font-medium cursor-pointer inline-flex items-center gap-1.5"
                >
                  <span>بازگشت به داشبورد اصلی</span>
                </button>
              )}

              {isApp && (
                <button
                  type="button"
                  onClick={this.handleReloadPage}
                  data-error-boundary-action="reload"
                  className="sap-btn-standard px-3.5 py-1.5 text-xs font-medium cursor-pointer inline-flex items-center gap-1.5"
                >
                  <span>بارگذاری مجدد صفحه</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );

    if (isApp) {
      return (
        <div
          dir="rtl"
          className="min-h-screen w-full bg-[var(--fiori-bg-canvas,#f5f6f7)] flex items-center justify-center p-4"
        >
          {card}
        </div>
      );
    }

    return card;
  }
}

export default FioriErrorBoundary;
