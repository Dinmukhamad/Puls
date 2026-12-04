import { useEffect, useRef, useState } from "react";
import { AccessLink as Link } from "../components/AccessLink";
import { Button } from "../components/ui";
import type { MiniCity } from "./miniCity/miniCityScene";
import { START_LOTS, layoutLots, miniCityHint } from "./miniCity/miniCityLogic";
import "./miniCity.css";

const TOTAL = layoutLots().length;

/**
 * «Мой мини-город» at the top of the operator's home screen: a small island that grows a building for
 * every turn the operator gives it (pages/miniCity). A toy: nothing is saved. The 3D scene loads only
 * once the card is on screen; without WebGL the card stays, with the way to the big city.
 */
export function MiniCityCard() {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const city = useRef<MiniCity | null>(null);
  const [state, setState] = useState<"waiting" | "loading" | "ready" | "failed">("waiting");
  const [built, setBuilt] = useState(START_LOTS);

  useEffect(() => {
    const host = stage.current, target = canvas.current;
    if (!host || !target) return;
    const abort = new AbortController();
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      setState("loading");
      import("./miniCity/miniCityScene")
        .then(({ createMiniCity }) => createMiniCity(target, {
          reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          onBuilt: (count) => { if (!abort.signal.aborted) setBuilt(count); },
          signal: abort.signal,
        }))
        .then((made) => {
          if (abort.signal.aborted) { made.dispose(); return; }
          city.current = made;
          setState("ready");
        })
        .catch(() => { if (!abort.signal.aborted) setState("failed"); });
    };
    // Load the scene only when the card is (nearly) on screen.
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { seen.disconnect(); start(); } }, { rootMargin: "120px" });
    seen.observe(host);
    return () => {
      abort.abort();
      seen.disconnect();
      city.current?.dispose();
      city.current = null;
    };
  }, []);

  const done = built >= TOTAL;
  return <section className="mini-city" aria-labelledby="mini-city-title">
    <div className="mini-city__text">
      <span className="mini-city__eyebrow">Ваш остров</span>
      <h2 id="mini-city-title">Мой мини-город</h2>
      <p>{state === "failed" ? "3D-город не открылся на этом устройстве. Большой «Мой город» — по ссылке ниже." : miniCityHint(built, TOTAL)}</p>
      {state !== "failed" && <div className="mini-city__meter" role="progressbar" aria-label="Построено зданий" aria-valuemin={0} aria-valuemax={TOTAL} aria-valuenow={built}>
        <span style={{ width: `${(built / TOTAL) * 100}%` }} />
      </div>}
      {state !== "failed" && <p className="mini-city__count">{done ? "Все " : "Построено "}<strong>{built}</strong>{done ? " зданий стоят" : ` из ${TOTAL} зданий`}</p>}
      <div className="mini-city__actions">
        {state === "ready" && built > START_LOTS && <Button size="s" onClick={() => city.current?.reset()}>Начать заново</Button>}
        <Link hideWhenDenied className="btn btn--secondary btn--s" to="/training/city">Открыть «Мой город»</Link>
      </div>
    </div>
    <div className={`mini-city__stage is-${state}`} ref={stage}>
      <canvas ref={canvas} tabIndex={state === "ready" ? 0 : -1} aria-label="Мини-город. Крутите мышью, пальцем или стрелками влево и вправо: с каждым поворотом вырастает здание." />
      {(state === "waiting" || state === "loading") && <div className="mini-city__placeholder" aria-hidden="true"><span /></div>}
      {state === "ready" && built <= START_LOTS && <span className="mini-city__hint" aria-hidden="true">⟲ Покрутите меня</span>}
    </div>
  </section>;
}
