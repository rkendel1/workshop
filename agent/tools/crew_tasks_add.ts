import { feltkitCapability } from "@feltdb/feltkit/eve";
import capabilities from "../lib/feltkit-capabilities.json" with { type: "json" };

export default feltkitCapability(capabilities["crew.tasks.add"], {
  prompt: (input) => `Add the task "${String(input.title)}" to the plan?`,
});
