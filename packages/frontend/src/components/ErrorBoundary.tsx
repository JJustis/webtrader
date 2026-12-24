import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** What failed: component stack or the error message is shown in the box. */
  label?: string;
}

interface State {
  error: Error | null;
}

// One thrown error anywhere in the React tree unmounts the ENTIRE page
// -- the whole app "disappears". This boundary fences each major panel:
// a crashing component renders a red error box (with the message, so it
// is diagnosable) while the rest of the dashboard keeps working.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error(`${this.props.label ?? "panel"} crashed:`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="card" style={{ borderColor: "#e5484d" }}>
          <h3>⚠ {this.props.label ?? "Panel"} failed to render</h3>
          <p style={{ color: "#e5484d", fontFamily: "monospace", whiteSpace: "pre-wrap" }}>
            {this.state.error.message}
          </p>
          <button type="button" onClick={() => this.setState({ error: null })}>Retry</button>
        </div>
      );
    }
    return this.props.children;
  }
}
