import { describe, expect, it } from "vitest";
import { PendingStore } from "../src/pending.ts";

describe("mensajes pendientes", () => {
  it("se consumen una sola vez", () => {
    const s = new PendingStore();
    s.put("cocina", { text: "hola" });
    expect(s.takeForDevice("echo-1").msg?.text).toBe("hola");
    expect(s.takeForDevice("echo-1").msg).toBeUndefined();
  });

  it("vencen a los 30 segundos", () => {
    let t = 1_000_000;
    const s = new PendingStore(() => t);
    s.put("cocina", { text: "hola" });
    t += 30_000;
    expect(s.takeForDevice("echo-1").msg).toBeUndefined();
  });

  it("el emparejamiento inicial asocia el Echo con su Speaker", () => {
    const s = new PendingStore();
    s.put("cocina", { text: "a" });
    expect(s.takeForDevice("echo-cocina").pairedNow).toBe("cocina");
    s.put("living", { text: "b" });
    // El Echo de la cocina no puede llevarse el mensaje del living.
    expect(s.takeForDevice("echo-cocina").msg).toBeUndefined();
    expect(s.takeForDevice("echo-living").msg?.text).toBe("b");
    expect(s.speakerFor("echo-living")).toBe("living");
  });

  it("dos anuncios simultáneos en Echos emparejados no se cruzan", () => {
    const s = new PendingStore();
    s.put("cocina", { text: "c0" }); s.takeForDevice("echo-cocina");
    s.put("living", { text: "l0" }); s.takeForDevice("echo-living");
    s.put("cocina", { text: "para cocina" });
    s.put("living", { text: "para living" });
    expect(s.takeForDevice("echo-living").msg?.text).toBe("para living");
    expect(s.takeForDevice("echo-cocina").msg?.text).toBe("para cocina");
  });

  it("con dos mensajes de Speakers sin emparejar no adivina", () => {
    const s = new PendingStore();
    s.put("cocina", { text: "a" });
    s.put("living", { text: "b" });
    expect(s.takeForDevice("echo-nuevo").msg).toBeUndefined();
    expect(s.speakerFor("echo-nuevo")).toBeUndefined();
  });

  it("cancel solo borra el mismo mensaje", () => {
    const s = new PendingStore();
    const a = s.put("cocina", { text: "a" });
    s.put("cocina", { text: "b" });
    s.cancel(a);
    expect(s.takeForDevice("echo").msg?.text).toBe("b");
  });

  it("sin deviceId no entrega nada", () => {
    const s = new PendingStore();
    s.put("cocina", { text: "a" });
    expect(s.takeForDevice(undefined).msg).toBeUndefined();
  });
});
