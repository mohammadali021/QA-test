import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  detectTone,
  type AppNotification,
  type NotificationTone,
} from "../lib/notifications";

const MAX_ITEMS = 40;

interface NotificationContextValue {
  items: AppNotification[];
  unreadCount: number;
  push: (text: string, tone?: NotificationTone) => void;
  markAllRead: () => void;
  clearAll: () => void;
  remove: (id: string) => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<AppNotification[]>([]);

  const push = useCallback((text: string, tone?: NotificationTone) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    setItems((prev) => {
      const last = prev[0];
      if (last && last.text === trimmed && Date.now() - last.at < 800) {
        return prev;
      }
      const next: AppNotification = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        text: trimmed,
        tone: tone ?? detectTone(trimmed),
        at: Date.now(),
        read: false,
      };
      return [next, ...prev].slice(0, MAX_ITEMS);
    });
  }, []);

  const markAllRead = useCallback(() => {
    setItems((prev) => prev.map((item) => (item.read ? item : { ...item, read: true })));
  }, []);

  const clearAll = useCallback(() => setItems([]), []);

  const remove = useCallback((id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const unreadCount = useMemo(() => items.filter((item) => !item.read).length, [items]);

  const value = useMemo(
    () => ({ items, unreadCount, push, markAllRead, clearAll, remove }),
    [items, unreadCount, push, markAllRead, clearAll, remove],
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error("useNotifications باید داخل NotificationProvider باشد");
  }
  return ctx;
}
