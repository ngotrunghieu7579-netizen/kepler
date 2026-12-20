import { useFrame, useThree } from "@react-three/fiber";
import { type Dispatch, useEffect, useMemo, useRef } from "react";
import type { Action } from "../../state/app-state";
import { autoMeasures, createFrameMeter, isSoftwareRenderer, pickTier } from "../quality";
import { type QualityState, quality } from "../quality-store";
import { rendererName } from "../webgl";
export function ContextWatch({ dispatch }: { dispatch: Dispatch<Action> }) {
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const el = gl.domElement;
    const lost = (event: Event) => {
      event.preventDefault();
      console.warn("[space] the WebGL context was lost; Memento shows the List until it is back.");
      dispatch({ type: "spaceStopped" });
    };
    const restored = () => dispatch({ type: "spaceRestored", show: false });
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", restored);
    return () => {
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", restored);
    };
  }, [gl, dispatch]);
  return null;
}

export const frameChain = { asked: false };

/**
 * Auto's eyes: times the frames the canvas draws anyway (the opening, a glide, input) and steps
 * the tier down when they run slow. It never asks for a frame, so an idle window still draws
 * nothing. Only while the setting is Auto, or could not be read; any change of setting starts
 * the count again. A software renderer starts Auto on Low.
 */
export function QualityMeter() {
  const meter = useMemo(createFrameMeter, []);
  const counted = useRef<QualityState["setting"]>(null);
  const gl = useThree((state) => state.gl);
  useEffect(() => {
    const name = rendererName(gl.getContext());
    if (isSoftwareRenderer(name)) {
      console.warn(`[space] software WebGL (${name}): Auto starts on Low.`);
      quality.setPicked("low");
    }
  }, [gl]);

  // Priority 0: a positive one would switch fiber's own rendering off.
  useFrame((_state, delta) => {
    const { setting, picked } = quality.get();
    if (setting !== counted.current) {
      counted.current = setting;
      meter.reset();
    }
    if (!autoMeasures(setting)) return;
    const window = meter.push(delta * 1000, frameChain.asked);
    if (window) quality.setPicked(pickTier(window, picked));
  });
  return null;
}
