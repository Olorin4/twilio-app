import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "./api";
import { pcm16ToFloat } from "./listenAudio.mjs";

/* Listen in on an AI call: the server relays both voices over a socket and
a worklet plays them. state is "off", "starting", "on" or "error". */
export function useListen(workspaceId, callSid) {
  const [state, setState] = useState("off");
  // What is open right now; null when off. A token tells a stale start()
  // (stopped or unmounted while it awaited) to clean up after itself.
  const session = useRef(null);
  const muted = useRef(false);

  const teardown = useCallback(() => {
    const current = session.current;
    session.current = null;
    if (!current) return;
    current.socket?.close();
    current.ctx.close().catch(() => {});
  }, []);

  const stop = useCallback(() => {
    teardown();
    setState("off");
  }, [teardown]);

  const start = useCallback(() => {
    if (session.current) return;
    // Created in the click handler, before any await, or the browser's
    // autoplay policy keeps it silent.
    let ctx;
    try {
      ctx = new AudioContext({ sampleRate: 8000 });
    } catch {
      setState("error");
      return;
    }
    const mine = { ctx, socket: null };
    session.current = mine;
    setState("starting");
    const live = () => session.current === mine;
    const fail = () => {
      if (!live()) return;
      teardown();
      setState("error");
    };

    (async () => {
      try {
        await ctx.audioWorklet.addModule("/listen-worklet.js");
        if (!live()) return;
        const response = await apiFetch(`/ai-calls/${callSid}/listen`, {
          method: "POST",
          headers: {
            "X-Workspace-Id": workspaceId,
            "Content-Type": "application/json",
          },
          body: "{}",
        });
        if (!response.ok) throw new Error();
        const { ticket } = await response.json();
        if (!live()) return;

        const node = new AudioWorkletNode(ctx, "listen-processor");
        const gain = ctx.createGain();
        gain.gain.value = muted.current ? 0 : 1;
        node.connect(gain).connect(ctx.destination);
        mine.gain = gain;
        await ctx.resume();
        if (!live()) return;

        const scheme = window.location.protocol === "https:" ? "wss" : "ws";
        const socket = new WebSocket(
          `${scheme}://${window.location.host}/ai-calls/listen?ticket=${encodeURIComponent(ticket)}`,
        );
        socket.binaryType = "arraybuffer";
        mine.socket = socket;
        socket.onopen = () => {
          if (live()) setState("on");
        };
        socket.onmessage = (event) => {
          if (!live() || !(event.data instanceof ArrayBuffer)) return;
          const samples = pcm16ToFloat(event.data);
          node.port.postMessage(samples, [samples.buffer]);
        };
        socket.onerror = fail;
        socket.onclose = (event) => {
          if (!live()) return;
          if (event.reason === "call ended") stop();
          else fail();
        };
      } catch {
        fail();
      }
    })();
  }, [workspaceId, callSid, teardown, stop]);

  const setMuted = useCallback((value) => {
    muted.current = !!value;
    const gain = session.current?.gain;
    if (gain) gain.gain.value = value ? 0 : 1;
  }, []);

  // Leaving the view, or moving to another call, ends the listening.
  useEffect(() => stop, [stop, callSid, workspaceId]);

  return useMemo(
    () => ({ state, start, stop, setMuted }),
    [state, start, stop, setMuted],
  );
}
