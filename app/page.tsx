import { ResearchApp } from "@/components/research-app";
import { MODELS, DEFAULT_SPECIALIST_MODEL, DEFAULT_SUPERVISOR_MODEL } from "@/lib/models";
import { SPECIALIST_LIST } from "@/lib/agents/specialists";
import { toolBackend } from "@/lib/aws/tools-client";

// The shell (model list, specialist roster) is static config. Only the
// research run itself is dynamic, and it streams in from the workflow.
export default function Page() {
  return (
    <ResearchApp
      models={MODELS}
      defaults={{ supervisor: DEFAULT_SUPERVISOR_MODEL, specialist: DEFAULT_SPECIALIST_MODEL }}
      specialists={SPECIALIST_LIST.map(({ key, toolName, displayName }) => ({ key, toolName, displayName }))}
      backend={toolBackend()}
    />
  );
}
