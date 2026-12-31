import { registerOTel } from "@vercel/otel";

export function register(): void {
  registerOTel({
    serviceName:
      process.env.OTEL_SERVICE_NAME ||
      process.env.VERCEL_PROJECT_NAME ||
      "swarm-v2-vercel-hub",
  });
}
