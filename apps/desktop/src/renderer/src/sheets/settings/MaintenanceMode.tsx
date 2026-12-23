import type { AiSettings } from "@kepler/backend/protocol";
import controls from "../../components/controls.module.css";
export function MaintenanceMode({
  ai,
  id,
  saving,
  choose,
}: {
  ai: AiSettings;
  id: string;
  saving: boolean;
  choose(mode: string): void;
}) {
  return (
    <select
      className={controls.select}
      id={id}
      disabled={saving}
      value={!ai.upkeep ? "local" : ai.autonomous ? "automatic" : "assisted"}
      onChange={(event) => choose(event.target.value)}
    >
      <option value="local">Local</option>
      <option value="assisted">AI-assisted</option>
      <option value="automatic">Autonomous</option>
    </select>
  );
}
