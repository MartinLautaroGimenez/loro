import { CloudLink } from "./link.ts";
import { startBridge } from "./matter.ts";
import { DEFAULT_DOMAINS, HomeAssistant } from "./ha.ts";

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

// Home Assistant (opcional): URL local + token de larga duración, solo en este env.
const haUrl = process.env.LORO_HA_URL?.trim();
const haToken = process.env.LORO_HA_TOKEN?.trim();
const ha = haUrl && haToken
  ? new HomeAssistant({
      url: haUrl,
      token: haToken,
      allowDomains: process.env.LORO_HA_DOMAINS ? process.env.LORO_HA_DOMAINS.split(",").map((d) => d.trim()).filter(Boolean) : DEFAULT_DOMAINS,
    })
  : undefined;
console.log(JSON.stringify({ at: Date.now(), kind: "ha", configured: !!ha, url: ha ? haUrl : undefined, domains: ha ? [...ha.allow] : undefined }));

const link: CloudLink = new CloudLink({
  url: cloudUrl,
  token: env("LORO_BRIDGE_TOKEN"),
  endpoints: () => bridge.endpointIds(),
  activator: bridge,
  sync: (specs) => bridge.sync(specs),
  isCommissioned: () => bridge.isCommissioned(),
  ha,
});
link.start();

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    link.stop();
    await bridge.close();
    process.exit(0);
  });
}
