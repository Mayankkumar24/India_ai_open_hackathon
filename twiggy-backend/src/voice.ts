import { key as sarvamKey } from "./sarvam.js";
import express from "express";
import { z } from "zod";
import { Problem, requireThat } from "./catalog.js";
export const voice = express.Router();
export function configured() {
  return Boolean(sarvamKey());
}
async function sarvam(endpoint: string, body: FormData | string) {
  const key = sarvamKey();
  requireThat(key, "SARVAM_NOT_CONFIGURED", 503);
  try {
    const r = await fetch("https://api.sarvam.ai/" + endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "api-subscription-key": key,
        ...(typeof body === "string"
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body,
      signal: AbortSignal.timeout(18000),
    });
    if (!r.ok)
      throw new Problem(
        r.status === 429
          ? "VOICE_QUOTA_EXCEEDED"
          : r.status === 401 || r.status === 403
            ? "VOICE_KEY_REJECTED"
            : "VOICE_REQUEST_FAILED",
        502,
      );
    return await r.json();
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem("VOICE_UNAVAILABLE", 502);
  }
}
voice.post(
  "/listen",
  express.raw({ type: "audio/*", limit: "3mb" }),
  async (req, res) => {
    const mime =
      req.get("Content-Type")?.split(";")[0].trim().toLowerCase() ?? "";
    requireThat(
      [
        "audio/webm",
        "audio/mp4",
        "audio/ogg",
        "audio/wav",
        "audio/mpeg",
      ].includes(mime) &&
        Buffer.isBuffer(req.body) &&
        req.body.length,
      "INVALID_AUDIO",
      400,
    );
    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(req.body)], { type: mime }),
      "voice." + (mime === "audio/mpeg" ? "mp3" : mime.slice(6)),
    );
    form.set("model", process.env.SARVAM_STT_MODEL || "saaras:v4");
    form.set("mode", "codemix");
    form.set("language_code", "unknown");
    const result = await sarvam("speech-to-text", form);
    requireThat(
      typeof result.transcript === "string" && result.transcript.trim(),
      "NO_SPEECH_DETECTED",
      422,
    );
    res
      .set("Cache-Control", "no-store")
      .json({ text: result.transcript.trim(), language: result.language_code });
  },
);
voice.post("/speak", async (req, res) => {
  const { text, language } = z
    .object({
      text: z.string().trim().min(1).max(1200),
      language: z.enum(["hi-IN", "en-IN"]).default("en-IN"),
    })
    .strict()
    .parse(req.body);
  const model = process.env.SARVAM_TTS_MODEL || "bulbul:v4-flash";
  const hindi = language === "hi-IN";
  const speaker =
    model === "bulbul:v4-flash"
      ? hindi
        ? process.env.SARVAM_TTS_HI || "aparna_hi_customer"
        : process.env.SARVAM_TTS_EN || "simran_en_customer"
      : "ritu";
  const spoken = text
    .replace(/₹([\d,]+)/g, hindi ? "$1 रुपये" : "$1 rupees")
    .replace(/×/g, " ")
    .replace(
      /Cart taiyaar hai. Order kar doon\?/gi,
      "आपका cart तैयार है। Order कर दूँ?",
    )
    .replace(
      /\b(chahiye|kaunsa|karun|batao|hai|aapko|kya|kitna|doon)\b/gi,
      (token) =>
        hindi
          ? (
              {
                chahiye: "चाहिए",
                kaunsa: "कौन सा",
                karun: "करूँ",
                batao: "बताओ",
                hai: "है",
                aapko: "आपको",
                kya: "क्या",
                kitna: "कितना",
                doon: "दूँ",
              } as Record<string, string>
            )[token.toLowerCase()]
          : token,
    );
  const result = await sarvam(
    "text-to-speech",
    JSON.stringify({
      model,
      speaker,
      pace: 0.98,
      speech_sample_rate: 24000,
      text: spoken,
      language_code: language,
      output_audio_codec: "wav",
    }),
  );
  requireThat(
    typeof result.audios?.[0] === "string" && result.audios[0].length,
    "VOICE_UNAVAILABLE",
    502,
  );
  res
    .set("Cache-Control", "no-store")
    .type("audio/wav")
    .send(Buffer.from(result.audios[0], "base64"));
});
