import { useEffect, useState } from "react";
import { api, type PlatformUser } from "../api";
import { ConfirmDialog } from "./AppDialog";
import IconActionButton from "./IconActionButton";
import { IconKey, IconTrash } from "./NavIcons";
import StatusBanner from "./StatusBanner";

interface Props {
  currentUserId: number;
}

export default function UsersPanel({ currentUserId }: Props) {
  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [passwordUserId, setPasswordUserId] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ id: number; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = async () => {
    try {
      setUsers(await api.listUsers());
    } catch (e) {
      setMessage(String(e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreate = async () => {
    if (!username.trim() || !password) {
      setMessage("نام کاربری و رمز عبور الزامی است");
      return;
    }
    setLoading(true);
    setMessage("");
    try {
      const res = await api.createUser(username.trim(), password);
      setMessage(res.message);
      setUsername("");
      setPassword("");
      await load();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number, name: string) => {
    setPendingDelete({ id, name });
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setMessage("");
    setDeleting(true);
    try {
      const res = await api.deleteUser(pendingDelete.id);
      setMessage(res.message);
      if (passwordUserId === pendingDelete.id) {
        setPasswordUserId(null);
        setNewPassword("");
      }
      setPendingDelete(null);
      await load();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setDeleting(false);
    }
  };

  const openPasswordForm = (userId: number) => {
    if (passwordUserId === userId) {
      setPasswordUserId(null);
      setNewPassword("");
      return;
    }
    setPasswordUserId(userId);
    setNewPassword("");
  };

  const handlePasswordSave = async (user: PlatformUser) => {
    if (!newPassword) {
      setMessage("رمز عبور جدید را وارد کنید");
      return;
    }
    setPasswordLoading(true);
    setMessage("");
    try {
      const res = await api.setUserPassword(user.id, newPassword);
      setMessage(res.message);
      setPasswordUserId(null);
      setNewPassword("");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setPasswordLoading(false);
    }
  };

  return (
    <div className="card">
      <p className="mb-4 text-sm text-slate-400">
        کاربران عادی می‌توانند وارد سامانه شوند؛ تنظیمات و گزارش‌ها برای هر کاربر جدا ذخیره می‌شود.
      </p>

      <div className="mb-6 grid gap-3 md:grid-cols-3">
        <input
          className="input"
          placeholder="نام کاربری جدید"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <input
          type="password"
          className="input"
          placeholder="رمز عبور"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button className="btn-primary" onClick={handleCreate} disabled={loading}>
          {loading ? "..." : "ایجاد کاربر"}
        </button>
      </div>

      {message ? <StatusBanner message={message} onDismiss={() => setMessage("")} /> : null}

      <div className="space-y-2">
        {users.map((u) => {
          const editingPassword = passwordUserId === u.id;
          return (
            <div
              key={u.id}
              className="rounded-xl border border-white/5 bg-slate-900/50 px-4 py-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium text-white">{u.username}</span>
                  {u.id === currentUserId && (
                    <span className="mr-2 badge bg-shahab-500/20 text-shahab-100">شما</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <IconActionButton
                    title={editingPassword ? "بستن" : "تغییر رمز عبور"}
                    onClick={() => openPasswordForm(u.id)}
                  >
                    <IconKey className="h-4 w-4" />
                  </IconActionButton>
                  {u.id !== currentUserId && (
                    <IconActionButton
                      title="حذف کاربر"
                      variant="danger"
                      onClick={() => handleDelete(u.id, u.username)}
                    >
                      <IconTrash className="h-4 w-4" />
                    </IconActionButton>
                  )}
                </div>
              </div>

              {editingPassword && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/5 pt-3">
                  <input
                    type="password"
                    className="input min-w-[12rem] flex-1 text-sm"
                    placeholder="رمز عبور جدید"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handlePasswordSave(u);
                    }}
                  />
                  <button
                    type="button"
                    className="btn-primary text-sm"
                    disabled={passwordLoading}
                    onClick={() => void handlePasswordSave(u)}
                  >
                    {passwordLoading ? "..." : "ذخیره رمز"}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="حذف کاربر"
        description={
          pendingDelete ? (
            <>
              کاربر{" "}
              <span className="font-semibold text-[color:var(--app-fg)]">«{pendingDelete.name}»</span>{" "}
              حذف شود؟
            </>
          ) : null
        }
        confirmLabel="حذف"
        busy={deleting}
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
