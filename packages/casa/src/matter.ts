/**
 * Puente Matter (matter.js 0.18.2), basado en el ejemplo oficial
 * examples/device-bridge-onoff/src/BridgedDevicesNode.ts de esa versión.
 *
 * Aggregator con dos dispositivos puenteados fijos para la Fase 0:
 *  - "contacto": Contact Sensor (0x0015), cluster Boolean State.
 *  - "boton":    Generic Switch (0x000F), cluster Switch (momentáneo con release).
 *
 * La identidad y el emparejamiento quedan en el almacenamiento de matter.js
 * (--storage-path o MATTER_STORAGE_PATH; por defecto ~/.matter).
 */
import { Endpoint, Environment, ServerNode, StorageService, VendorId } from "@matter/main";
import { BridgedDeviceBasicInformationServer } from "@matter/main/behaviors/bridged-device-basic-information";
import { SwitchServer } from "@matter/main/behaviors/switch";
import { Switch } from "@matter/main/clusters/switch";
import { ContactSensorDevice } from "@matter/main/devices/contact-sensor";
import { GenericSwitchDevice } from "@matter/main/devices/generic-switch";
import { AggregatorEndpoint } from "@matter/main/endpoints/aggregator";
import { QrCode } from "@matter/main/types";
import type { EndpointName } from "@loro/protocol";

export interface PulseConfig {
  /** Cuánto dura el estado "activo" antes de volver a reposo (ms). */
  contactPulseMs: number;
  /**
   * Valor de StateValue en reposo. En Matter, para un sensor de contacto,
   * true = contacto (cerrado). Por defecto reposo = cerrado y el disparo = abrir.
   */
  contactRestValue: boolean;
  /** Cuánto se mantiene "presionado" el botón (ms). */
  buttonPressMs: number;
}

export interface Activator {
  /** Cambia el endpoint a activo y devuelve el instante (epoch ms) del cambio. */
  activate(endpoint: EndpointName): Promise<number>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Serializa disparos por endpoint: uno nuevo espera a que el anterior vuelva a reposo. */
export class SerialPulser implements Activator {
  private chains = new Map<EndpointName, Promise<unknown>>();
  constructor(
    private setActive: (endpoint: EndpointName, active: boolean) => Promise<void>,
    private holdMs: (endpoint: EndpointName) => number,
  ) {}

  activate(endpoint: EndpointName): Promise<number> {
    const prev = this.chains.get(endpoint) ?? Promise.resolve();
    let appliedAt = 0;
    let markApplied!: (t: number) => void;
    const applied = new Promise<number>((r) => (markApplied = r));
    const run = prev
      .catch(() => {})
      .then(async () => {
        await this.setActive(endpoint, true);
        appliedAt = Date.now();
        markApplied(appliedAt);
        await sleep(this.holdMs(endpoint));
        await this.setActive(endpoint, false);
      });
    this.chains.set(endpoint, run);
    // Si falla antes de aplicar, el error llega al llamador.
    return Promise.race([applied, run.then(() => appliedAt)]);
  }
}

export interface Bridge extends Activator {
  isCommissioned(): boolean;
  close(): Promise<void>;
}

export async function startBridge(pulse: PulseConfig): Promise<Bridge> {
  const environment = Environment.default;
  const storage = environment.get(StorageService);
  console.log(`Almacenamiento Matter: ${storage.location}`);

  // Valores persistidos la primera vez para que sobrevivan reinicios.
  const store = await storage.open("loro");
  const ctx = store.createContext("identity");
  const passcode = environment.vars.number("passcode") ?? (await ctx.get("passcode", 20202021));
  const discriminator = environment.vars.number("discriminator") ?? (await ctx.get("discriminator", 3840));
  const uniqueId = await ctx.get("uniqueid", `loro-${Date.now().toString(36)}`);
  await ctx.set({ passcode, discriminator, uniqueid: uniqueId });
  await store.close();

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

  const info = (name: string, suffix: string) => ({
    nodeLabel: name,
    productName: name,
    productLabel: name,
    serialNumber: `loro-${uniqueId}-${suffix}`,
    reachable: true,
  });

  const contacto = new Endpoint(ContactSensorDevice.with(BridgedDeviceBasicInformationServer), {
    id: "contacto",
    bridgedDeviceBasicInformation: info("Loro Contacto", "contacto"),
    booleanState: { stateValue: pulse.contactRestValue },
  });
  await aggregator.add(contacto);

  const boton = new Endpoint(
    GenericSwitchDevice.with(
      BridgedDeviceBasicInformationServer,
      SwitchServer.with(Switch.Feature.MomentarySwitch, Switch.Feature.MomentarySwitchRelease),
    ),
    {
      id: "boton",
      bridgedDeviceBasicInformation: info("Loro Boton", "boton"),
      switch: { numberOfPositions: 2, currentPosition: 0 },
    },
  );
  await aggregator.add(boton);

  server.lifecycle.commissioned.on(() => console.log("Puente emparejado por primera vez."));
  server.lifecycle.decommissioned.on(() => console.log("El puente quedó sin emparejar."));

  await server.start();

  if (!server.lifecycle.isCommissioned) {
    const { qrPairingCode, manualPairingCode } = server.state.commissioning.pairingCodes;
    console.log(QrCode.get(qrPairingCode));
    console.log(`QR: ${qrPairingCode}`);
    console.log(`Código manual: ${manualPairingCode}`);
  }

  const pulser = new SerialPulser(
    async (endpoint, active) => {
      if (endpoint === "contacto") {
        await contacto.set({ booleanState: { stateValue: active ? !pulse.contactRestValue : pulse.contactRestValue } });
      } else {
        await boton.set({ switch: { currentPosition: active ? 1 : 0 } });
      }
    },
    (endpoint) => (endpoint === "contacto" ? pulse.contactPulseMs : pulse.buttonPressMs),
  );

  return {
    activate: (e) => pulser.activate(e),
    isCommissioned: () => server.lifecycle.isCommissioned,
    close: () => server.close(),
  };
}
