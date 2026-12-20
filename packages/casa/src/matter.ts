/**
 * Puente Matter (matter.js 0.18.2), basado en el ejemplo oficial
 * examples/device-bridge-onoff/src/BridgedDevicesNode.ts de esa versión.
 *
 * Aggregator con un dispositivo puenteado por cada Speaker / Routine Trigger:
 *  - kind "contact": Contact Sensor (0x0015), cluster Boolean State.
 *  - kind "button":  Generic Switch (0x000F), cluster Switch momentáneo con release.
 *
 * Los endpoints se agregan y quitan en caliente (aggregator.add / endpoint.close),
 * sin volver a emparejar. La lista se guarda en el almacenamiento de matter.js
 * y se restaura al arrancar, antes de conectar con la nube.
 */
import { Endpoint, Environment, ServerNode, StorageService, VendorId } from "@matter/main";
import { BridgedDeviceBasicInformationServer } from "@matter/main/behaviors/bridged-device-basic-information";
import { SwitchServer } from "@matter/main/behaviors/switch";
import { Switch } from "@matter/main/clusters/switch";
import { ContactSensorDevice } from "@matter/main/devices/contact-sensor";
import { GenericSwitchDevice } from "@matter/main/devices/generic-switch";
import { AggregatorEndpoint } from "@matter/main/endpoints/aggregator";
import { QrCode } from "@matter/main/types";
import type { EndpointSpec } from "@loro/protocol";

export interface PulseConfig {
  /** Cuánto dura el estado "activo" antes de volver a reposo (ms). */
  contactPulseMs: number;
  /** StateValue en reposo. En Matter, para un sensor de contacto, true = cerrado. */
  contactRestValue: boolean;
  /** Cuánto se mantiene "presionado" el botón (ms). */
  buttonPressMs: number;
}

export interface Activator {
  /** Cambia el endpoint a activo y devuelve el instante (epoch ms) del cambio. */
  activate(endpointId: string): Promise<number>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serializa disparos por endpoint: uno nuevo espera a que el anterior vuelva a reposo. */
export class SerialPulser {
  private chains = new Map<string, Promise<unknown>>();
  constructor(
    private setActive: (endpointId: string, active: boolean) => Promise<void>,
    private holdMs: (endpointId: string) => number,
  ) {}

  activate(endpointId: string): Promise<number> {
    const prev = this.chains.get(endpointId) ?? Promise.resolve();
    let appliedAt = 0;
    let markApplied!: (t: number) => void;
    const applied = new Promise<number>((r) => (markApplied = r));
    const run = prev
      .catch(() => {})
      .then(async () => {
        await this.setActive(endpointId, true);
        appliedAt = Date.now();
        markApplied(appliedAt);
        await sleep(this.holdMs(endpointId));
        await this.setActive(endpointId, false);
      });
    this.chains.set(endpointId, run);
    return Promise.race([applied, run.then(() => appliedAt)]);
  }
}

export interface Bridge extends Activator {
  isCommissioned(): boolean;
  endpointIds(): string[];
  /** Deja el puente con exactamente estos endpoints. Devuelve los ids resultantes. */
  sync(specs: EndpointSpec[]): Promise<string[]>;
  close(): Promise<void>;
}

interface Live {
  spec: EndpointSpec;
  // El tipo concreto depende del kind; se usa la forma genérica.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  endpoint: Endpoint<any>;
}

export async function startBridge(pulse: PulseConfig, onCommissionChange?: () => void): Promise<Bridge> {
  const environment = Environment.default;
  const storage = environment.get(StorageService);
  console.log(`Almacenamiento Matter: ${storage.location}`);

  const store = await storage.open("loro");
  const ctx = store.createContext("identity");
  const passcode = environment.vars.number("passcode") ?? (await ctx.get("passcode", 20202021));
  const discriminator = environment.vars.number("discriminator") ?? (await ctx.get("discriminator", 3840));
  const uniqueId = await ctx.get("uniqueid", `loro-${Date.now().toString(36)}`);
  await ctx.set({ passcode, discriminator, uniqueid: uniqueId });
  const saved = await ctx.get<EndpointSpec[]>("endpoints", []);

  const port = environment.vars.number("port") ?? 5540;

  const server = await ServerNode.create({
    id: "loro-casa",
    network: { port },
    commissioning: { passcode, discriminator },
    productDescription: { name: "Loro", deviceType: AggregatorEndpoint.deviceType },
    basicInformation: {
      vendorName: "Loro",
      // 0xFFF1 es un Vendor ID de prueba de la especificación: el puente no está certificado.
      vendorId: VendorId(0xfff1),
      nodeLabel: "Loro",
      productName: "Loro Puente",
      productLabel: "Loro Puente",
      productId: 0x8000,
      serialNumber: `loro-${uniqueId}`,
      uniqueId,
    },
  });

  const aggregator = new Endpoint(AggregatorEndpoint, { id: "aggregator" });
  await server.add(aggregator);

  const live = new Map<string, Live>();

  const info = (spec: EndpointSpec) => ({
    nodeLabel: spec.name,
    productName: spec.name,
    productLabel: spec.name,
    serialNumber: `loro-${uniqueId}-${spec.id}`.slice(0, 32),
    reachable: true,
  });

  async function addEndpoint(spec: EndpointSpec): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const endpoint: Endpoint<any> =
      spec.kind === "contact"
        ? new Endpoint(ContactSensorDevice.with(BridgedDeviceBasicInformationServer), {
            id: spec.id,
            bridgedDeviceBasicInformation: info(spec),
            booleanState: { stateValue: pulse.contactRestValue },
          })
        : new Endpoint(
            GenericSwitchDevice.with(
              BridgedDeviceBasicInformationServer,
              SwitchServer.with(Switch.Feature.MomentarySwitch, Switch.Feature.MomentarySwitchRelease),
            ),
            {
              id: spec.id,
              bridgedDeviceBasicInformation: info(spec),
              switch: { numberOfPositions: 2, currentPosition: 0 },
            },
          );
    await aggregator.add(endpoint);
    live.set(spec.id, { spec, endpoint });
  }

  for (const spec of saved) await addEndpoint(spec);

  server.lifecycle.commissioned.on(() => {
    console.log("Puente emparejado por primera vez.");
    onCommissionChange?.();
  });
  server.lifecycle.decommissioned.on(() => {
    console.log("El puente quedó sin emparejar.");
    onCommissionChange?.();
  });
  await server.start();

  if (!server.lifecycle.isCommissioned) {
    const { qrPairingCode, manualPairingCode } = server.state.commissioning.pairingCodes;
    console.log(QrCode.get(qrPairingCode));
    console.log(`QR: ${qrPairingCode}`);
    console.log(`Código manual: ${manualPairingCode}`);
  }

  const pulser = new SerialPulser(
    async (id, active) => {
      const l = live.get(id);
      if (!l) throw new Error("unknown-endpoint");
      if (l.spec.kind === "contact") {
        await l.endpoint.set({
          booleanState: { stateValue: active ? !pulse.contactRestValue : pulse.contactRestValue },
        });
      } else {
        await l.endpoint.set({ switch: { currentPosition: active ? 1 : 0 } });
      }
    },
    (id) => (live.get(id)?.spec.kind === "button" ? pulse.buttonPressMs : pulse.contactPulseMs),
  );

  let syncing = Promise.resolve<string[]>([]);

  return {
    activate: (id) => {
      if (!live.has(id)) return Promise.reject(new Error("unknown-endpoint"));
      return pulser.activate(id);
    },
    isCommissioned: () => server.lifecycle.isCommissioned,
    endpointIds: () => [...live.keys()],
    sync: (specs) => {
      syncing = syncing.then(async () => {
        const wanted = new Map(specs.map((s) => [s.id, s]));
        for (const [id, l] of live) {
          const w = wanted.get(id);
          if (!w || w.kind !== l.spec.kind) {
            await l.endpoint.close();
            live.delete(id);
          }
        }
        for (const spec of specs) {
          const l = live.get(spec.id);
          if (!l) await addEndpoint(spec);
          else if (l.spec.name !== spec.name) {
            await l.endpoint.set({ bridgedDeviceBasicInformation: { nodeLabel: spec.name } });
            l.spec = spec;
          }
        }
        await ctx.set({ endpoints: [...live.values()].map((l) => l.spec) });
        return [...live.keys()];
      });
      return syncing;
    },
    close: async () => {
      await store.close();
      await server.close();
    },
  };
}
