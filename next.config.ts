import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const nextConfig: NextConfig = {};

// withWorkflow compiles "use workflow" / "use step" functions into durable
// workflow + step bundles. Without it the directives are inert strings and the
// research run would just be a normal (non-durable) async function.
export default withWorkflow(nextConfig);
