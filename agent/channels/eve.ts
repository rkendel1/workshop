import { eveChannel } from "eve/channels/eve";
import { feltkitAuth, feltkitSessionAccess } from "@feltdb/feltkit/eve";

// Only people FeltKit has signed in reach this agent, through the application (/eve/crew/…), each with their
// workspace and a work grant. There is no other way in.
export default eveChannel({ auth: [feltkitAuth()], sessionAccess: feltkitSessionAccess() });
