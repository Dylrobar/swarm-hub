import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Swarm v2 Unified Cloud Hub",
  description:
    "Unified command center for Agent Swarm, OpenRouter + DeepSeek MCP Bridge, Domain Intel, NodeMesh C2 Edge, Cloudflare Flagship, Neon Postgres, Vercel Queues, Workflows, and Firecracker Sandboxes.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body>
        {children}
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
