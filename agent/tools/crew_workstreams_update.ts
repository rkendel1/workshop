import { feltkitCapability } from "@feltdb/feltkit/eve";
import capabilities from "../lib/feltkit-capabilities.json" with { type: "json" };

export default feltkitCapability(capabilities["crew.workstreams.update"], {
  prompt: (input) => `Mark the workstream ${String(input.status)}? ${String(input.note ?? "")}`.trim(),
});
