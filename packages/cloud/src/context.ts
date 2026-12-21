import type { Assistant } from "./alexa/assistant.ts";
import type { Actions } from "./services/actions.ts";
import type { Scheduler } from "./services/scheduler.ts";
import type { Media } from "./services/media.ts";
import type { BridgeHub } from "./bridge.ts";
import type { Db } from "./db/pool.ts";
import type { EventLog } from "./eventlog.ts";
import type { FlowEngine } from "./flows/engine.ts";
import type { Messages } from "./services/messages.ts";
import type { Registry } from "./services/registry.ts";
import type { HomeAssistant } from "./services/homeassistant.ts";

export interface Ctx {
  db: Db;
  log: EventLog;
  bridge: BridgeHub;
  registry: Registry;
  messages: Messages;
  flows: FlowEngine;
  assistant: Assistant;
  actions: Actions;
  scheduler: Scheduler;
  media: Media;
  ha: HomeAssistant;
}
