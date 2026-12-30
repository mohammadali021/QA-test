export type NotificationTone = "info" | "success" | "error";

export interface AppNotification {
  id: string;
  text: string;
  tone: NotificationTone;
  at: number;
  read: boolean;
}

export function detectTone(message: string): NotificationTone {
  if (/خطا|ناموفق|شکست|منقضی|الزامی|Failed|Error|fail/i.test(message)) return "error";
  if (/✓|موفق|ذخیره شد|دریافت شد|حذف شد|لغو شد|کپی شد|ثبت شد/i.test(message)) return "success";
  return "info";
}

export function formatNotificationTime(at: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - at) / 1000));
  if (diffSec < 10) return "همین الان";
  if (diffSec < 60) return `${diffSec} ثانیه پیش`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} دقیقه پیش`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} ساعت پیش`;
  return new Date(at).toLocaleString("fa-IR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
