import { useCallback, useEffect, useRef, useState } from "react";
import { speechSupported } from "./speechNote.mjs";

const BLOCKED = "Microphone blocked. Allow it in the browser and try again.";

/* Hold-to-speak dictation with the browser's Web Speech API. press() starts
listening, release() stops it; onInterim gets the whole running text while
held, and onFinal the finished text once recognition has ended. Nothing here
sends anything. */
export function useSpeechNote({ onInterim, onFinal, onError }) {
  const supported = speechSupported(
    typeof window === "undefined" ? undefined : window,
  );
  const [holding, setHolding] = useState(false);
  const recognition = useRef(null);
  const callbacks = useRef({});
  callbacks.current = { onInterim, onFinal, onError };

  const press = useCallback(() => {
    if (recognition.current || !supported) return;
    const Recognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new Recognition();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    // Final segments in order, plus the interim tail still being worked out.
    let finals = "";
    let failed = false;
    rec.onresult = (event) => {
      finals = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal)
          finals += `${finals ? " " : ""}${piece.trim()}`;
        else interim += piece;
      }
      callbacks.current.onInterim?.(`${finals} ${interim}`.trim());
    };
    rec.onerror = (event) => {
      failed = true;
      if (
        event.error === "not-allowed" ||
        event.error === "service-not-allowed"
      ) {
        callbacks.current.onError?.(BLOCKED);
      } else if (event.error !== "aborted" && event.error !== "no-speech") {
        callbacks.current.onError?.("Couldn't hear that. Try again.");
      }
    };
    rec.onend = () => {
      recognition.current = null;
      setHolding(false);
      // Empty text tells the caller to drop the interim and keep the note.
      callbacks.current.onFinal?.(failed ? "" : finals);
    };
    recognition.current = rec;
    setHolding(true);
    try {
      rec.start();
    } catch {
      recognition.current = null;
      setHolding(false);
      callbacks.current.onFinal?.("");
    }
  }, [supported]);

  const release = useCallback(() => {
    recognition.current?.stop();
  }, []);

  // Leaving the view drops the microphone without delivering text.
  useEffect(
    () => () => {
      const rec = recognition.current;
      if (!rec) return;
      rec.onresult = rec.onerror = rec.onend = null;
      rec.abort();
    },
    [],
  );

  return { supported, holding, press, release };
}
