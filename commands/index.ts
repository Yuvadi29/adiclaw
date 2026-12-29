import { registry } from "./registry";

export { registry };


// Built-in commands
import { helpCommand } from "./help";
import { exitCommand } from "./exit";
import { clearCommand } from "./clear";
import { statusCommand } from "./status";
import { modelCommand } from "./model";
import { inferenceCommand } from "./inference";

// Mode commands
import { agentCommand } from "./agent";
import { askCommand } from "./ask";
import { planCommand } from "./plan";
import { youtubeCommand } from "./youtube";
import { undoCommand } from "./undo";
import { saveCommand } from "./save";
import { thinkCommand } from "./think";
import { compactCommand } from "./compact";
import { contextCommand } from "./context";
import { resumeCommand } from "./resume";
import { mcpCommand } from "./mcp";

registry.register(helpCommand);
registry.register(modelCommand);
registry.register(inferenceCommand);
registry.register(youtubeCommand);
registry.register(agentCommand);
registry.register(askCommand);
registry.register(planCommand);
registry.register(resumeCommand);
registry.register(compactCommand);
registry.register(contextCommand);
registry.register(undoCommand);
registry.register(saveCommand);
registry.register(thinkCommand);
registry.register(mcpCommand);
registry.register(statusCommand);
registry.register(clearCommand);
registry.register(exitCommand);