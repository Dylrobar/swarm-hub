import CommandCenter from "@/components/CommandCenter";
import { getAuthStatus } from "@/lib/security";
import { HUB_VERSION } from "@/lib/storage";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const auth = getAuthStatus();
  return (
    <CommandCenter
      initialAuthMode={auth.auth_mode}
      initialAuthRequired={auth.auth_required}
      version={HUB_VERSION}
    />
  );
}
