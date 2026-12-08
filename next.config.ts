import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";

const nextConfig: NextConfig = {};

// withWorkflow mengaktifkan direktif "use workflow" / "use step" dan
// mendaftarkan endpoint internal di /.well-known/workflow/.
export default withWorkflow(nextConfig);
