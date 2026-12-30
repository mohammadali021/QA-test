import { useEffect, useMemo, useRef, useState } from "react";
import { buildPlaywrightVideoSrc } from "../api";

interface Props {
  videoUrl: string | null;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export default function PlaywrightVideoPlayer({ videoUrl }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const src = useMemo(() => buildPlaywrightVideoSrc(videoUrl), [videoUrl]);

  useEffect(() => {
    setError("");
    setReady(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  if (!videoUrl) return null;

  const seekTo = (value: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = value;
    setCurrentTime(value);
  };

  return (
    <div className="mt-4 rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/10 dark:bg-black/20">
      <p className="mb-3 text-sm font-medium text-slate-700 dark:text-white">ویدیوی آخرین لاگین Playwright</p>
      {error && <p className="mb-2 text-sm text-rose-600 dark:text-rose-300">{error}</p>}
      {!ready && !error && <p className="text-sm text-slate-500">در حال بارگذاری ویدیو...</p>}
      {src && (
        <>
          <video
            key={src}
            ref={videoRef}
            className="w-full max-h-[420px] rounded-lg bg-slate-900"
            src={src}
            playsInline
            preload="auto"
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              setDuration(video.duration || 0);
              setReady(true);
            }}
            onTimeUpdate={(event) => {
              setCurrentTime(event.currentTarget.currentTime);
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onError={() => setError("خطا در پخش ویدیو — فایل را دوباره بارگذاری کنید")}
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn-secondary text-xs"
              onClick={() => {
                const video = videoRef.current;
                if (!video) return;
                if (video.paused) void video.play();
                else video.pause();
              }}
              disabled={!ready}
            >
              {playing ? "توقف" : "پخش"}
            </button>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-300">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={Math.min(currentTime, duration || 0)}
              disabled={!ready || duration <= 0}
              className="min-w-[180px] flex-1 accent-emerald-400"
              onChange={(event) => seekTo(Number(event.target.value))}
              onInput={(event) => seekTo(Number(event.currentTarget.value))}
            />
          </div>
        </>
      )}
    </div>
  );
}
