"use client";

import { Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ASPECT_SIZE, clipAt, clipDuration, clipStarts, frameCentre, joinOverlaps, overlaySegments, overlaySvg, placeCutaways, timelineDuration, type Clip, type Timeline } from "@cutpilot/core/edit";
import { fileUrl, tc } from "@/lib/client";
import { usePlayhead, type Playhead } from "@/lib/playhead";

type Slot = { box: HTMLDivElement; video: HTMLVideoElement; img: HTMLImageElement };

/** Point an element at a file, only when it changes. */
function load(el: HTMLMediaElement | HTMLImageElement, path: string) {
  if (el.dataset.path === path) return;
  el.dataset.path = path;
  el.src = fileUrl(path);
}

/** Place a picture in the frame the way the renderer crops it. All values are percentages of the frame. */
function place(el: HTMLElement, sw: number, sh: number, dst: number, c: Clip, at: number) {
  const src = sw && sh ? sw / sh : dst;
  let [w, h, x] = [100, 100, 0];
  if (src > dst * 1.01) {
    w = (src / dst) * 100;
    x = Math.min(0, Math.max(100 - w, 50 - frameCentre(c, at) * w));
  } else if (c.kind === "video" && src < dst / 1.3) {
    w = (src / dst) * 100;
    x = (100 - w) / 2;
  } else h = (dst / src) * 100;
  const zoom = (c.zoom ?? 1) * (c.kind === "image" && c.kenBurns ? 1 + 0.12 * (at / clipDuration(c)) : 1);
  Object.assign(el.style, { width: `${w}%`, height: `${h}%`, left: `${x}%`, top: `${(100 - h) / 2}%`, transform: zoom > 1 ? `scale(${zoom.toFixed(4)})` : "", transformOrigin: `${(((50 - x) / w) * 100).toFixed(2)}% 35%` });
}

/**
 * Plays the edit itself, straight from the source files: two stacked players take turns so the next clip is
 * already waiting at its first frame, and captions are drawn with the renderer's own code.
 */
export function Viewer({ timeline: t, playhead, safe, note }: { timeline: Timeline; playhead: Playhead; safe: boolean; note?: string | null }) {
  const picture = useRef<HTMLDivElement>(null);
  const voice = useRef<HTMLAudioElement>(null);
  const music = useRef<HTMLAudioElement>(null);
  const cap = useRef<HTMLImageElement>(null);
  const [broken, setBroken] = useState(false);

  const plan = useMemo(() => {
    const total = timelineDuration(t);
    return { t, total, starts: clipStarts(t), overlaps: joinOverlaps(t), cutaways: placeCutaways(t), overlays: overlaySegments(t, total) };
  }, [t]);
  const live = useRef(plan);
  live.current = plan;

  useEffect(() => {
    const root = picture.current!;
    const slots = [...root.querySelectorAll<HTMLDivElement>("[data-slot]")].map((box): Slot => ({ box, video: box.querySelector("video")!, img: box.querySelector("img")! }));
    const over = slots.pop()!;
    let frame = 0;
    let clock = performance.now();
    let seen = -1;
    let shownPlan: unknown = null;
    let shownOverlay = "";
    let wasPlaying = false;

    const start = (el: HTMLMediaElement) => void (el.paused && el.play().catch(() => {}));
    /** Keep a media element at `at`. While playing it runs free and is only corrected when it drifts. */
    const follow = (el: HTMLMediaElement, at: number, playing: boolean, slack = 0.25) => {
      if (Math.abs(el.currentTime - at) > (playing ? slack : 0.015)) el.currentTime = at;
      if (playing) start(el);
      else if (!el.paused) el.pause();
    };
    const showClip = (s: Slot, i: number, time: number, playing: boolean, opacity: number) => {
      const p = live.current;
      const c = p.t.clips[i];
      if (!c) {
        s.box.style.opacity = "0";
        s.video.pause();
        return;
      }
      const { width, height } = ASPECT_SIZE[p.t.aspect];
      const local = Math.min(clipDuration(c), Math.max(0, time - p.starts[i]));
      const el = c.kind === "video" ? s.video : s.img;
      const other = c.kind === "video" ? s.img : s.video;
      other.style.display = "none";
      el.style.display = "";
      load(el, c.src);
      if (c.kind === "video") {
        const d = s.video.duration || Infinity;
        follow(s.video, c.loop && d < Infinity ? (c.in + local) % d : c.in + local, playing);
        s.video.loop = !!c.loop;
        s.video.muted = !!c.muted;
        s.video.volume = Math.min(1, (c.ambience ?? 1) * (c.gain ?? 1) * (playing ? opacity : 1));
        place(el, s.video.videoWidth, s.video.videoHeight, width / height, c, local);
      } else {
        s.video.pause();
        place(el, s.img.naturalWidth, s.img.naturalHeight, width / height, c, local);
      }
      s.box.style.opacity = String(opacity);
      s.box.style.zIndex = opacity < 1 ? "1" : "0";
    };

    const draw = (time: number, playing: boolean) => {
      const p = live.current;
      const now = clipAt(p.t, time);
      if (!now) return;
      const i = now.index;
      const into = time - p.starts[i];
      const mixing = p.overlaps[i] > 0 && into < p.overlaps[i];
      showClip(slots[i % 2], i, time, playing, mixing ? Math.max(0.001, into / p.overlaps[i]) : 1);
      if (mixing) showClip(slots[(i + 1) % 2], i - 1, time, playing, 1);
      else {
        // The other player waits on the next clip's first frame.
        const next = p.t.clips[i + 1] ? i + 1 : -1;
        if (next < 0) slots[(i + 1) % 2].box.style.opacity = "0";
        else showClip(slots[(i + 1) % 2], next, p.starts[next], false, 0);
      }

      const k = p.cutaways.find((x) => time >= x.start && time < x.end);
      over.box.style.display = k ? "" : "none";
      if (k) showOver(k, time, playing);
      else if (!over.video.paused) over.video.pause();

      const v = voice.current!;
      if (now.clip.audioSrc) {
        load(v, now.clip.audioSrc);
        v.volume = Math.min(1, now.clip.gain ?? 1);
        if (now.at < (v.duration || Infinity)) follow(v, now.at, playing);
        else v.pause();
      } else v.pause();

      const m = music.current!;
      if (p.t.music) {
        load(m, p.t.music.src);
        const talking = p.t.music.duck !== false && now.clip.words.some((w) => now.at > w.start - 0.2 && now.at < w.end + 0.4);
        m.volume = Math.min(1, p.t.music.volume * (talking ? 0.4 : 1));
        follow(m, time % (m.duration || Infinity), playing, 0.4);
      } else m.pause();

      const o = p.overlays.find((x) => time >= x.start && time < x.end);
      const key = o && (o.state.title || o.state.chunk) ? `${p.t.aspect}|${p.t.captions.style}|${o.key}` : "";
      if (key !== shownOverlay) {
        shownOverlay = key;
        cap.current!.style.display = key ? "" : "none";
        if (key) cap.current!.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(overlaySvg(o!.state, p.t))}`;
      }
    };
    const showOver = (k: (typeof plan)["cutaways"][number], time: number, playing: boolean) => {
      const { width, height } = ASPECT_SIZE[live.current.t.aspect];
      const el = k.kind === "video" ? over.video : over.img;
      (k.kind === "video" ? over.img : over.video).style.display = "none";
      el.style.display = "";
      load(el, k.src);
      if (k.kind === "video") follow(over.video, k.in + time - k.start, playing);
      const [w, h] = k.kind === "video" ? [over.video.videoWidth, over.video.videoHeight] : [over.img.naturalWidth, over.img.naturalHeight];
      place(el, w, h, width / height, { id: k.id, kind: k.kind === "image" ? "image" : "video", src: k.src, in: 0, out: 1, words: [], cx: 0.5 } as Clip, 0);
    };

    const loop = (ts: number) => {
      frame = requestAnimationFrame(loop);
      const p = live.current;
      const { playing } = playhead;
      const moved = playhead.seeks !== seen || shownPlan !== p;
      if (playing) {
        if (!wasPlaying || moved) clock = ts;
        let time = playhead.time;
        const now = clipAt(p.t, time);
        const v = now && slots[now.index % 2].video;
        const end = now ? p.starts[now.index] + clipDuration(now.clip) : 0;
        // The playing file is the clock, so sound never stutters. Stills and loops run on the wall clock.
        if (now && v && now.clip.kind === "video" && !now.clip.loop && !moved && wasPlaying) {
          const pos = p.starts[now.index] + v.currentTime - now.clip.in;
          if (v.readyState >= 3 && !v.seeking && Math.abs(pos - time) < 0.5) time = Math.max(time, pos);
          if (v.ended || time > end - 0.012) time = end + 0.001;
        } else time += Math.min(0.1, (ts - clock) / 1000);
        clock = ts;
        if (time >= p.total - 0.02) {
          playhead.play(false);
          time = p.total - 0.04;
        }
        playhead.tick(time);
        draw(time, playhead.playing);
      } else if (moved || wasPlaying) {
        if (playhead.time > p.total) playhead.time = Math.max(0, p.total - 0.04);
        draw(playhead.time, false);
      }
      wasPlaying = playing;
      seen = playhead.seeks;
      shownPlan = p;
    };
    frame = requestAnimationFrame(loop);
    // A picture only knows its size once loaded.
    const redraw = () => !playhead.playing && draw(playhead.time, false);
    const failed = (e: Event) => (e.target as HTMLElement).dataset.path && setBroken(true);
    const media = [...root.querySelectorAll("video, [data-slot] img")];
    for (const m of media) {
      m.addEventListener("loadedmetadata", redraw);
      m.addEventListener("load", redraw);
      m.addEventListener("error", failed);
    }
    return () => {
      cancelAnimationFrame(frame);
      playhead.playing = false;
      for (const m of media) {
        m.removeEventListener("loadedmetadata", redraw);
        m.removeEventListener("load", redraw);
        m.removeEventListener("error", failed);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playhead]);

  const { width, height } = ASPECT_SIZE[t.aspect];
  return (
    <div className="stage">
      <div ref={picture} className="picture" style={{ "--ar": width / height } as React.CSSProperties}>
        {[0, 1, 2].map((s) => (
          <div key={s} data-slot className="slot" style={{ zIndex: s === 2 ? 2 : 0 }}>
            <video playsInline preload="auto" />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt="" />
          </div>
        ))}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={cap} alt="" className="over" style={{ zIndex: 3, display: "none" }} />
        {safe && <div className="safe" style={{ zIndex: 4, inset: t.aspect === "9:16" ? "8% 6% 18%" : "5%" }} />}
        {note && <div className="tag" style={{ zIndex: 4, left: 10 }}>{note}</div>}
      </div>
      {broken && <p className="tag bad" style={{ zIndex: 5, top: "auto", bottom: 10 }}>This browser cannot play one of the source files. Exports are not affected.</p>}
      <audio ref={voice} preload="auto" />
      <audio ref={music} preload="auto" loop />
    </div>
  );
}

export function Transport({ timeline, playhead, children }: { timeline: Timeline; playhead: Playhead; children?: React.ReactNode }) {
  const playing = usePlayhead(playhead, (p) => p.playing);
  const time = usePlayhead(playhead, (p) => tc(p.time));
  const cuts = clipStarts(timeline);
  const total = timelineDuration(timeline);
  const jump = (dir: 1 | -1) => playhead.seek(dir > 0 ? (cuts.find((c) => c > playhead.time + 0.02) ?? total) : (cuts.filter((c) => c < playhead.time - 0.05).pop() ?? 0));
  return (
    <div className="transport">
      <span className="clock">{time} <span className="dim">/ {tc(total)}</span></span>
      <div className="keys">
        <button className="btn sm bare icon" aria-label="Previous cut" title="Previous cut (Up)" onClick={() => jump(-1)}><SkipBack size={17} /></button>
        <button className="btn sm bare icon" aria-label="One frame back" title="One frame back (Left)" onClick={() => playhead.seek(playhead.time - 1 / 30)}><StepBack size={17} /></button>
        <button className="play" aria-label={playing ? "Pause" : "Play"} title="Play or pause (Space)" onClick={() => (!playing && playhead.time > total - 0.1 && playhead.seek(0), playhead.play())}>{playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}</button>
        <button className="btn sm bare icon" aria-label="One frame forward" title="One frame forward (Right)" onClick={() => playhead.seek(Math.min(total, playhead.time + 1 / 30))}><StepForward size={17} /></button>
        <button className="btn sm bare icon" aria-label="Next cut" title="Next cut (Down)" onClick={() => jump(1)}><SkipForward size={17} /></button>
      </div>
      <div className="end">{children}</div>
    </div>
  );
}
