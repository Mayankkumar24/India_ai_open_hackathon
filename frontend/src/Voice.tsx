import { useRef, useState, useEffect } from "react";
import { Mic, Square, Volume2, LoaderCircle } from "lucide-react";
import type { Turn } from "./Chat";
const auth = () => ({ Authorization: "Bearer " + sessionStorage.token });
async function voice(endpoint: string, body: BodyInit, type: string) {
  const res = await fetch("/api/voice/" + endpoint, {
    method: "POST",
    body,
    headers: { ...auth(), "Content-Type": type },
    signal: AbortSignal.timeout(22000),
  });
  if (!res.ok)
    throw Error(
      (await res.json().catch(() => null))?.error?.replaceAll("_", " ") ||
        "Voice service unavailable",
    );
  return res;
}
export function RecordVoice({
  sarvam,
  write,
  fail,
}: {
  sarvam: boolean;
  write: (s: string) => void;
  fail: (s: string) => void;
}) {
  const [stage, set] = useState("");
  const stop = useRef<() => void>(() => {});
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      stop.current();
    },
    [],
  );
  async function start() {
    if (stage === "recording") {
      stop.current();
      return;
    }
    fail("");
    try {
      if (!sarvam) {
        const Speech =
          (window as any).SpeechRecognition ||
          (window as any).webkitSpeechRecognition;
        if (!Speech)
          throw Error(
            "Browser voice input unavailable. Set SARVAM_API_KEY on the backend or type instead.",
          );
        const rec = new Speech();
        rec.lang = "en-IN";
        rec.onresult = (e: any) => write(e.results[0][0].transcript);
        rec.onend = () => set("");
        rec.onerror = () =>
          fail("Check microphone access or type your request.");
        stop.current = () => rec.stop();
        rec.start();
        set("recording");
        return;
      }
      set("starting");
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error("Use HTTPS or localhost with microphone permission.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const release = () => stream.getTracks().forEach((t) => t.stop());
      if (!alive.current) {
        release();
        return;
      }
      try {
        const rec = new MediaRecorder(stream),
          parts: Blob[] = [];
        rec.ondataavailable = (e) => {
          if (e.data.size) parts.push(e.data);
        };
        stop.current = () => {
          if (rec.state !== "inactive") rec.stop();
          release();
        };
        rec.onstop = async () => {
          clearTimeout(timer);
          release();
          if (!alive.current) return;
          set("transcribing");
          try {
            const type = (rec.mimeType || parts[0]?.type || "audio/webm").split(
              ";",
            )[0];
            const data = await (
              await voice("listen", new Blob(parts, { type }), type)
            ).json();
            if (data.text.length > 300) throw Error("Try a shorter recording.");
            if (alive.current) write(data.text);
          } catch (e) {
            fail((e as Error).message);
          } finally {
            set("");
          }
        };
        rec.start();
        set("recording");
        const timer = setTimeout(() => stop.current(), 25000);
      } catch (e) {
        release();
        throw e;
      }
    } catch (e) {
      set("");
      fail((e as Error).message);
    }
  }
  const recording = stage === "recording";
  return (
    <button
      type="button"
      aria-label={recording ? "Stop recording" : "Voice input"}
      title={
        sarvam
          ? "Record with Sarvam · review before sending"
          : "Browser voice input"
      }
      className={recording ? "recording" : ""}
      disabled={!!stage && !recording}
      onClick={start}
    >
      {recording ? (
        <>
          <Square size={15} fill="currentColor" />
          Stop
        </>
      ) : stage ? (
        <LoaderCircle className="spin" size={19} />
      ) : (
        <Mic size={21} />
      )}
    </button>
  );
}
export function Speak({
  turn,
  sarvam,
  fail,
}: {
  turn: Turn;
  sarvam: boolean;
  fail: (s: string) => void;
}) {
  const [playing, set] = useState(false);
  const cancel = useRef(() => {});
  useEffect(() => () => cancel.current(), [turn.text]);
  async function play() {
    if (playing) {
      cancel.current();
      return;
    }
    const cart = turn.preview?.cart;
    const text = (
      (cart && !turn.answer.includes("Your cart has")
        ? cart.items.map((d) => d.quantity + " " + d.name).join(", ") +
          ". Total " +
          cart.total +
          " rupees. "
        : "") + turn.answer
    ).slice(0, 1200);
    const language =
      /[\u0900-\u097f]|kaunsa|taiyaar|chahiye|karun|doon|aapko|\bhai\b|\bkya\b/i.test(
        text,
      )
        ? "hi-IN"
        : "en-IN";
    set(true);
    fail("");
    let stopped = false;
    cancel.current = () => {
      stopped = true;
      set(false);
    };
    try {
      if (!sarvam) {
        if (!window.speechSynthesis)
          throw Error("Speech playback unavailable in this browser.");
        const speech = new SpeechSynthesisUtterance(text);
        speech.lang = language;
        speech.onend = () => set(false);
        speech.onerror = () => set(false);
        cancel.current = () => {
          speechSynthesis.cancel();
          set(false);
        };
        speechSynthesis.speak(speech);
        return;
      }
      const audio = await (
        await voice(
          "speak",
          JSON.stringify({ text, language }),
          "application/json",
        )
      ).blob();
      if (stopped) return;
      const url = URL.createObjectURL(audio),
        player = new Audio(url);
      cancel.current = () => {
        player.pause();
        URL.revokeObjectURL(url);
        set(false);
      };
      player.onended = cancel.current;
      player.onerror = cancel.current;
      await player.play();
    } catch (e) {
      cancel.current();
      fail((e as Error).message);
    }
  }
  return (
    <button className="listen" onClick={play}>
      <Volume2 size={15} />
      {playing ? "Stop audio" : sarvam ? "Listen · Sarvam" : "Listen · Browser"}
    </button>
  );
}
