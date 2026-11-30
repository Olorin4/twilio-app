/* Typed text and spoken text joined into one note: both trimmed, one space
between, cut to max so a long dictation can't overflow the note box. */
export function joinNote(typed, spoken, max = 1000) {
  const joined = [typed, spoken]
    .map((part) => (part || "").trim())
    .filter(Boolean)
    .join(" ");
  return joined.slice(0, max);
}

/* Whether this browser has speech recognition (Chrome and Safari prefix it). */
export function speechSupported(win) {
  return !!(win && (win.SpeechRecognition || win.webkitSpeechRecognition));
}
