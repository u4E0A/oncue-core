import { useEffect, useState, type FormEvent } from "react";
import { api, ApiProblemError, setStoredToken } from "../lib/api";
import { useUIStore } from "../store/uiStore";

interface AuthScreenProps {
  onAuthenticated: () => void;
}

export function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const { pushToast } = useUIStore();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("invite");
    if (code) {
      setInviteCode(code);
      setMode("register");
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "login") {
        const res = await api.login(username.trim(), password);
        setStoredToken(res.session_token);
      } else {
        const res = await api.register({
          username: username.trim(),
          display_name: displayName.trim() || username.trim(),
          password,
          email: email.trim() || undefined,
          invite_code: inviteCode.trim() || undefined,
        });
        setStoredToken(res.session_token);
        if (res.invite_claimed) {
          pushToast({
            message: `已接受邀请加入团队，并自动认领 ${res.invite_claimed.reclaimed_tasks} 条待认领任务`,
            tone: "success",
          });
        }
      }
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiProblemError) {
        setError(err.detail);
      } else {
        setError("请求失败，请检查账号信息");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F7F7F8] px-4">
      <div className="w-full max-w-sm rounded-2xl border border-[#EAEAEF] bg-white p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2.5">
          <span className="h-3.5 w-3.5 rounded-full bg-[#4F46E5]" />
          <span className="text-base font-semibold tracking-tight text-[#18181B]">OnCue</span>
          <span className="ml-auto text-xs text-[#71717A]">排期与协作工作台</span>
        </div>

        <div className="mb-4 flex rounded-xl bg-[#F4F4F5] p-1 text-xs font-medium">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
            }}
            className={`flex-1 rounded-lg py-1.5 transition-colors ${
              mode === "login" ? "bg-white text-[#18181B] shadow-2xs" : "text-[#71717A]"
            }`}
          >
            登录账号
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
            }}
            className={`flex-1 rounded-lg py-1.5 transition-colors ${
              mode === "register" ? "bg-white text-[#18181B] shadow-2xs" : "text-[#71717A]"
            }`}
          >
            注册新成员
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3 text-xs">
          <label className="text-[#52525B]">
            {mode === "login" ? "用户名或邮箱" : "用户名"}
            <input
              required
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例如 linxi"
              className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
            />
          </label>

          {mode === "register" && (
            <>
              <label className="text-[#52525B]">
                显示昵称
                <input
                  required
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="例如 林希"
                  className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
                />
              </label>
              <label className="text-[#52525B]">
                邮箱（选填）
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
                />
              </label>
            </>
          )}

          <label className="text-[#52525B]">
            密码
            <input
              required
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 6 位"
              className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-sm text-[#18181B] outline-none focus:border-[#4F46E5]"
            />
          </label>

          {mode === "register" && (
            <label className="text-[#52525B]">
              团队邀请码（选填）
              <input
                type="text"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="如收到认领链接或邀请码请填写"
                className="mt-1 w-full rounded-lg border border-[#EAEAEF] px-3 py-2 text-xs text-[#18181B] outline-none focus:border-[#4F46E5]"
              />
            </label>
          )}

          {error && (
            <div className="rounded-lg bg-[#FEF2F2] px-3 py-2 text-xs text-[#DC2626]">{error}</div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="mt-1 rounded-lg bg-[#18181B] py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {submitting ? "处理中…" : mode === "login" ? "进入工作台" : "创建账号并进入"}
          </button>
        </form>
      </div>
    </div>
  );
}
