import { Component, type ErrorInfo, type ReactNode } from "react";
import { t } from "../i18n";

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Workspace render error:", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="mx-auto my-8 flex max-w-md flex-col items-center gap-3 rounded-2xl border border-[#E2E8F0] bg-white p-6 text-center shadow-xs"
        >
          <div className="text-sm font-semibold text-[#0F172A]">
            {this.props.fallbackTitle || t("common.err.boundaryTitle")}
          </div>
          <p className="text-xs leading-relaxed text-[#64748B]">
            {t("common.err.boundaryDesc")}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onReset?.();
              }}
              className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC]"
            >
              {t("common.err.boundaryRetry")}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
            >
              {t("common.action.reloadPage")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
