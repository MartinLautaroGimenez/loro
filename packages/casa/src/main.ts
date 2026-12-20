import { CloudLink } from "./link.ts";
import { startBridge } from "./matter.ts";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") {
    console.error(`Falta la variable ${name}.`);
    process.exit(1);
  }
  return v;
}

const cloudUrl = env("LORO_CLOUD_URL"); // ej. wss://loro.hiletsconnect.com.ar/bridge
if (!/^wss:\/\//.test(cloudUrl) && process.env.LORO_ALLOW_INSECURE !== "1") {
  console.error("LORO_CLOUD_URL tiene que empezar con wss://");
  process.exit(1);
}

const bridge = await startBridge({
  contactPulseMs: Number(env("LORO_CONTACT_PULSE_MS", "1000")),
  contactRestValue: env("LORO_CONTACT_REST", "closed") === "closed",
  buttonPressMs: Number(env("LORO_BUTTON_PRESS_MS", "200")),
}, () => link.refresh());

const link: CloudLink = new CloudLink({
  url: cloudUrl,
  token: env("LORO_BRIDGE_TOKEN"),
  endpoints: () => bridge.endpointIds(),
  activator: bridge,
  sync: (specs) => bridge.sync(specs),
  isCommissioned: () => bridge.isCommissioned(),
});
link.start();

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    link.stop();
    await bridge.close();
    process.exit(0);
  });
}
