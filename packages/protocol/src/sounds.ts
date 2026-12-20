/**
 * Biblioteca de sonidos de Alexa (ASK Sound Library). Selección de la lista oficial
 * publicada por Amazon en la documentación "ASK Sound Library"; los nombres en
 * español son propios. En SSML: <audio src="soundbank://soundlibrary/<id>"/>.
 * Generado a partir de ask-soundlibrary._TTH_.json (diciembre 2026).
 */
export const SOUNDBANK_PREFIX = "soundbank://soundlibrary/";
/** Copia pública en MP3 que usa la documentación para escuchar los sonidos. */
export const SOUND_PREVIEW_BASE = "https://d3qhmae9zx9eb.cloudfront.net/";

export interface Sound {
  id: string;
  name: string;
  seconds: number;
}
export interface SoundCategory {
  id: string;
  label: string;
  sounds: Sound[];
}

export const SOUND_CATEGORIES: SoundCategory[] = [
 {
  "id": "timbres",
  "label": "Timbres",
  "sounds": [
   {
    "id": "home/amzn_sfx_doorbell_01",
    "name": "Timbre clásico",
    "seconds": 2.1
   },
   {
    "id": "home/amzn_sfx_doorbell_buzz_01",
    "name": "Timbre zumbador",
    "seconds": 2.1
   },
   {
    "id": "home/amzn_sfx_doorbell_chime_01",
    "name": "Timbre ding-dong 1",
    "seconds": 2.1
   },
   {
    "id": "home/amzn_sfx_doorbell_chime_02",
    "name": "Timbre ding-dong 2",
    "seconds": 1.9
   }
  ]
 },
 {
  "id": "campanas",
  "label": "Campanas",
  "sounds": [
   {
    "id": "alarms/chimes_and_bells/chimes_bells_01",
    "name": "Campanas 1",
    "seconds": 4.1
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_02",
    "name": "Campanas 2",
    "seconds": 3.0
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_03",
    "name": "Campanas 3",
    "seconds": 4.6
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_04",
    "name": "Campanas 4",
    "seconds": 3.8
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_05",
    "name": "Campanas 5",
    "seconds": 4.0
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_06",
    "name": "Campanas 6",
    "seconds": 3.1
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_07",
    "name": "Campanas 7",
    "seconds": 4.3
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_08",
    "name": "Campanas 8",
    "seconds": 4.4
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_09",
    "name": "Campanas 9",
    "seconds": 2.7
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_10",
    "name": "Campanas 10",
    "seconds": 3.3
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_11",
    "name": "Campanas 11",
    "seconds": 3.1
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_12",
    "name": "Campanas 12",
    "seconds": 3.4
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_13",
    "name": "Campanas 13",
    "seconds": 3.3
   },
   {
    "id": "alarms/chimes_and_bells/chimes_bells_14",
    "name": "Campanas 14",
    "seconds": 4.6
   }
  ]
 },
 {
  "id": "carillones",
  "label": "Carillones",
  "sounds": [
   {
    "id": "bell/chimes/chimes_01",
    "name": "Carillón 1",
    "seconds": 4.8
   },
   {
    "id": "bell/chimes/chimes_02",
    "name": "Carillón 2",
    "seconds": 4.4
   },
   {
    "id": "bell/chimes/chimes_03",
    "name": "Carillón 3",
    "seconds": 5.1
   },
   {
    "id": "bell/chimes/chimes_04",
    "name": "Carillón 4",
    "seconds": 5.4
   },
   {
    "id": "bell/chimes/chimes_05",
    "name": "Carillón 5",
    "seconds": 4.9
   },
   {
    "id": "bell/chimes/chimes_06",
    "name": "Carillón 6",
    "seconds": 4.4
   },
   {
    "id": "bell/chimes/chimes_07",
    "name": "Carillón 7",
    "seconds": 4.4
   },
   {
    "id": "bell/chimes/chimes_08",
    "name": "Carillón 8",
    "seconds": 4.8
   },
   {
    "id": "bell/chimes/chimes_09",
    "name": "Carillón 9",
    "seconds": 4.3
   },
   {
    "id": "bell/chimes/chimes_10",
    "name": "Carillón 10",
    "seconds": 2.8
   },
   {
    "id": "bell/chimes/chimes_11",
    "name": "Carillón 11",
    "seconds": 4.4
   },
   {
    "id": "bell/chimes/chimes_12",
    "name": "Carillón 12",
    "seconds": 4.0
   },
   {
    "id": "bell/chimes/chimes_13",
    "name": "Carillón 13",
    "seconds": 4.7
   },
   {
    "id": "bell/chimes/chimes_14",
    "name": "Carillón 14",
    "seconds": 4.0
   }
  ]
 },
 {
  "id": "golpes",
  "label": "Golpes en la puerta",
  "sounds": [
   {
    "id": "doors/doors_knocks/knocks_01",
    "name": "Golpes 1",
    "seconds": 1.2
   },
   {
    "id": "doors/doors_knocks/knocks_02",
    "name": "Golpes 2",
    "seconds": 1.2
   },
   {
    "id": "doors/doors_knocks/knocks_03",
    "name": "Golpes 3",
    "seconds": 1.7
   },
   {
    "id": "doors/doors_knocks/knocks_04",
    "name": "Golpes 4",
    "seconds": 2.5
   },
   {
    "id": "doors/doors_knocks/knocks_05",
    "name": "Golpes 5",
    "seconds": 1.5
   },
   {
    "id": "doors/doors_knocks/knocks_06",
    "name": "Golpes 6",
    "seconds": 2.4
   },
   {
    "id": "doors/doors_knocks/knocks_07",
    "name": "Golpes 7",
    "seconds": 1.4
   },
   {
    "id": "doors/doors_knocks/knocks_08",
    "name": "Golpes 8",
    "seconds": 1.9
   },
   {
    "id": "doors/doors_knocks/knocks_09",
    "name": "Golpes 9",
    "seconds": 1.0
   },
   {
    "id": "doors/doors_knocks/knocks_10",
    "name": "Golpes 10",
    "seconds": 1.3
   },
   {
    "id": "doors/doors_knocks/knocks_11",
    "name": "Golpes 11",
    "seconds": 1.0
   },
   {
    "id": "doors/doors_knocks/knocks_12",
    "name": "Golpes 12",
    "seconds": 1.4
   },
   {
    "id": "doors/doors_knocks/knocks_13",
    "name": "Golpes 13",
    "seconds": 0.7
   },
   {
    "id": "doors/doors_knocks/knocks_14",
    "name": "Golpes 14",
    "seconds": 1.2
   },
   {
    "id": "doors/doors_knocks/knocks_15",
    "name": "Golpes 15",
    "seconds": 1.3
   }
  ]
 },
 {
  "id": "bips",
  "label": "Bips y avisos",
  "sounds": [
   {
    "id": "alarms/beeps_and_bloops/bell_01",
    "name": "Bip 1",
    "seconds": 0.6
   },
   {
    "id": "alarms/beeps_and_bloops/bell_02",
    "name": "Bip 2",
    "seconds": 3.1
   },
   {
    "id": "alarms/beeps_and_bloops/bell_03",
    "name": "Bip 3",
    "seconds": 0.7
   },
   {
    "id": "alarms/beeps_and_bloops/bell_04",
    "name": "Bip 4",
    "seconds": 0.7
   },
   {
    "id": "alarms/beeps_and_bloops/bell_05",
    "name": "Bip 5",
    "seconds": 0.7
   },
   {
    "id": "alarms/beeps_and_bloops/bell_06",
    "name": "Bip 6",
    "seconds": 0.9
   },
   {
    "id": "musical/amzn_sfx_bell_med_chime_02",
    "name": "Bip 7",
    "seconds": 0.9
   },
   {
    "id": "musical/amzn_sfx_bell_short_chime_01",
    "name": "Bip 8",
    "seconds": 0.7
   },
   {
    "id": "musical/amzn_sfx_bell_short_chime_02",
    "name": "Bip 9",
    "seconds": 0.7
   },
   {
    "id": "musical/amzn_sfx_bell_short_chime_03",
    "name": "Bip 10",
    "seconds": 0.7
   },
   {
    "id": "musical/amzn_sfx_bell_timer_01",
    "name": "Bip 11",
    "seconds": 3.1
   },
   {
    "id": "transportation/amzn_sfx_bicycle_bell_ring_01",
    "name": "Bip 12",
    "seconds": 2.0
   },
   {
    "id": "alarms/beeps_and_bloops/boing_01",
    "name": "Bip 13",
    "seconds": 0.8
   },
   {
    "id": "alarms/beeps_and_bloops/boing_02",
    "name": "Bip 14",
    "seconds": 1.0
   },
   {
    "id": "alarms/beeps_and_bloops/boing_03",
    "name": "Bip 15",
    "seconds": 1.6
   },
   {
    "id": "alarms/beeps_and_bloops/buzz_01",
    "name": "Bip 16",
    "seconds": 0.5
   },
   {
    "id": "alarms/beeps_and_bloops/buzz_02",
    "name": "Bip 17",
    "seconds": 1.1
   },
   {
    "id": "alarms/beeps_and_bloops/buzz_03",
    "name": "Bip 18",
    "seconds": 2.3
   },
   {
    "id": "alarms/beeps_and_bloops/buzz_04",
    "name": "Bip 19",
    "seconds": 0.8
   },
   {
    "id": "alarms/beeps_and_bloops/buzz_05",
    "name": "Bip 20",
    "seconds": 1.0
   }
  ]
 },
 {
  "id": "chicharras",
  "label": "Chicharras",
  "sounds": [
   {
    "id": "alarms/buzzers/buzzers_01",
    "name": "Chicharra 1",
    "seconds": 3.2
   },
   {
    "id": "alarms/buzzers/buzzers_02",
    "name": "Chicharra 2",
    "seconds": 2.5
   },
   {
    "id": "alarms/buzzers/buzzers_03",
    "name": "Chicharra 3",
    "seconds": 3.2
   },
   {
    "id": "alarms/buzzers/buzzers_04",
    "name": "Chicharra 4",
    "seconds": 4.0
   },
   {
    "id": "alarms/buzzers/buzzers_05",
    "name": "Chicharra 5",
    "seconds": 2.8
   },
   {
    "id": "alarms/buzzers/buzzers_06",
    "name": "Chicharra 6",
    "seconds": 1.1
   },
   {
    "id": "alarms/buzzers/buzzers_07",
    "name": "Chicharra 7",
    "seconds": 1.8
   },
   {
    "id": "alarms/buzzers/buzzers_08",
    "name": "Chicharra 8",
    "seconds": 3.2
   },
   {
    "id": "alarms/buzzers/buzzers_09",
    "name": "Chicharra 9",
    "seconds": 1.2
   },
   {
    "id": "alarms/buzzers/buzzers_10",
    "name": "Chicharra 10",
    "seconds": 5.5
   },
   {
    "id": "alarms/buzzers/buzzers_11",
    "name": "Chicharra 11",
    "seconds": 2.1
   },
   {
    "id": "alarms/buzzers/buzzers_12",
    "name": "Chicharra 12",
    "seconds": 3.4
   },
   {
    "id": "alarms/buzzers/buzzers_13",
    "name": "Chicharra 13",
    "seconds": 2.6
   },
   {
    "id": "alarms/buzzers/buzzers_14",
    "name": "Chicharra 14",
    "seconds": 3.2
   },
   {
    "id": "alarms/buzzers/buzzers_15",
    "name": "Chicharra 15",
    "seconds": 2.2
   }
  ]
 },
 {
  "id": "bocinas",
  "label": "Bocinas",
  "sounds": [
   {
    "id": "alarms/air_horns/air_horn_01",
    "name": "Bocina 1",
    "seconds": 1.6
   },
   {
    "id": "alarms/air_horns/air_horn_02",
    "name": "Bocina 2",
    "seconds": 4.2
   },
   {
    "id": "alarms/air_horns/air_horn_03",
    "name": "Bocina 3",
    "seconds": 1.3
   },
   {
    "id": "alarms/air_horns/air_horn_04",
    "name": "Bocina 4",
    "seconds": 1.6
   },
   {
    "id": "alarms/air_horns/air_horns_01",
    "name": "Bocina 5",
    "seconds": 4.4
   },
   {
    "id": "alarms/air_horns/air_horns_02",
    "name": "Bocina 6",
    "seconds": 2.1
   },
   {
    "id": "alarms/air_horns/air_horns_03",
    "name": "Bocina 7",
    "seconds": 2.1
   },
   {
    "id": "alarms/air_horns/air_horns_04",
    "name": "Bocina 8",
    "seconds": 3.7
   },
   {
    "id": "alarms/air_horns/air_horns_05",
    "name": "Bocina 9",
    "seconds": 1.2
   },
   {
    "id": "alarms/air_horns/air_horns_06",
    "name": "Bocina 10",
    "seconds": 2.2
   },
   {
    "id": "alarms/air_horns/air_horns_07",
    "name": "Bocina 11",
    "seconds": 1.5
   },
   {
    "id": "alarms/air_horns/air_horns_08",
    "name": "Bocina 12",
    "seconds": 0.9
   },
   {
    "id": "alarms/air_horns/air_horns_09",
    "name": "Bocina 13",
    "seconds": 1.3
   }
  ]
 },
 {
  "id": "telefono",
  "label": "Teléfono",
  "sounds": [
   {
    "id": "telephones/phone_beeps/phone_beeps_01",
    "name": "Teléfono 1",
    "seconds": 10.3
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_02",
    "name": "Teléfono 2",
    "seconds": 5.6
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_03",
    "name": "Teléfono 3",
    "seconds": 4.9
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_04",
    "name": "Teléfono 4",
    "seconds": 4.1
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_05",
    "name": "Teléfono 5",
    "seconds": 3.3
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_06",
    "name": "Teléfono 6",
    "seconds": 1.2
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_07",
    "name": "Teléfono 7",
    "seconds": 2.3
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_08",
    "name": "Teléfono 8",
    "seconds": 1.1
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_09",
    "name": "Teléfono 9",
    "seconds": 2.1
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_10",
    "name": "Teléfono 10",
    "seconds": 3.5
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_11",
    "name": "Teléfono 11",
    "seconds": 3.0
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_12",
    "name": "Teléfono 12",
    "seconds": 1.7
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_13",
    "name": "Teléfono 13",
    "seconds": 4.2
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_14",
    "name": "Teléfono 14",
    "seconds": 4.7
   },
   {
    "id": "telephones/phone_beeps/phone_beeps_15",
    "name": "Teléfono 15",
    "seconds": 5.5
   }
  ]
 }
];

export const SOUNDS = new Map<string, Sound>(SOUND_CATEGORIES.flatMap((c) => c.sounds.map((s) => [s.id, s] as const)));

export function soundbankUrl(id: string): string {
  return SOUNDBANK_PREFIX + id;
}

export function soundPreviewUrl(id: string): string {
  return `${SOUND_PREVIEW_BASE}${id}.mp3`;
}
