import { useState } from "react";
import { api, ApiError } from "../api";

export function LoginForm({ onAuthenticated }: { onAuthenticated: (token: string) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = mode === "login" ? await api.login(email, password) : await api.register(email, password);
      onAuthenticated(result.token);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "cannot reach the server -- is it running?");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login">
      <form onSubmit={submit} className="card">
        <div>
          <div className="brand">C++ Trader</div>
          <p className="hint">{mode === "login" ? "Log in to your account" : "Create your account"}</p>
        </div>
        <label className="field">
          Email
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password{mode === "register" && " (at least 8 characters)"}
          <input
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && <div className="notice bad">{error}</div>}
        <button type="submit" disabled={submitting} className="btn primary">
          {submitting ? "..." : mode === "login" ? "Log in" : "Register"}
        </button>
        <p className="hint">
          {mode === "login" ? "No account? " : "Have an account? "}
          <button
            type="button"
            className="link"
            onClick={() => {
              setError(null);
              setMode(mode === "login" ? "register" : "login");
            }}
          >
            {mode === "login" ? "Register" : "Log in"}
          </button>
        </p>
      </form>
    </div>
  );
}
