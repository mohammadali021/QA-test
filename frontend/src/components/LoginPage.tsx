import { useState } from "react";
import BolootAcornLogo from "./BolootAcornLogo";
import ThemeToggle from "./ThemeToggle";

interface Props {
  onLogin: (username: string, password: string) => Promise<void>;
  error: string;
  loading: boolean;
}

export default function LoginPage({ onLogin, error, loading }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onLogin(username.trim(), password);
  };

  return (
    <div className="app-shell-bg relative flex min-h-screen items-center justify-center px-4">
      <div className="absolute left-4 top-4 w-40">
        <div className="card !p-2">
          <ThemeToggle expanded />
        </div>
      </div>

      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-5 flex justify-center text-shahab-600 dark:text-white/90">
            <BolootAcornLogo className="h-24 w-24 drop-shadow-[0_0_24px_rgba(14,165,233,0.2)]" />
          </div>
          <h1 className="text-2xl font-bold text-white">سامانه تست بلوط</h1>
          <p className="mt-2 text-sm text-slate-400">تست بار API — OpenAPI → k6 → Grafana</p>
        </div>

        <form onSubmit={submit} className="card space-y-4">
          <div>
            <label className="label">نام کاربری</label>
            <input
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>
          <div>
            <label className="label">رمز عبور</label>
            <input
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          {error && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
              {error}
            </p>
          )}
          <button type="submit" className="btn-primary w-full" disabled={loading}>
            {loading ? "در حال ورود..." : "ورود به سامانه"}
          </button>
        </form>
      </div>
    </div>
  );
}
